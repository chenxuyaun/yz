/**
 * deploy.mjs —— 把 apps/horror 发布到 horror.yuncai.site。
 *
 * ⚠️ 已被取代，不要运行。
 *    2026-12-05 起 horror.yuncai.site 由 apps/dread-archive 提供服务
 *    （dread-archive.service，127.0.0.1:18730）。本脚本会把 nginx 上游改回 18720
 *    并启动已停用的 horror.service，等于把线上站点换回旧版。
 *    要更新线上站点：node apps/dread-archive/tools/deploy.mjs
 *
 * 保留这份文件是为了记录最初那次最小可用版本的部署方式。
 *
 * 与 knowledge/tools/deploy.mjs 同一套编排形状（那次线上验证过），差别只在：
 *   - 闸门是自检 + 语法检查，不是知识库健康报告
 *   - 服务是新的 systemd unit（horror.service），不复用别人的
 *   - 冒烟除了 /api/health，还要求静态首页与 CSP 头真的在
 *
 * 用法：
 *   node apps/horror/tools/deploy.mjs --dry-run     看会做什么，不碰服务器
 *   node apps/horror/tools/deploy.mjs               真部署
 *   node apps/horror/tools/deploy.mjs --skip-cert   不跑 certbot（证书已签过时）
 *
 * 前置：ssh 124 免密；服务器 sudo -n 免密；DNS A 记录已指向服务器（签证书那步需要）。
 */

import { execFileSync, spawnSync } from 'node:child_process';
import { closeSync, cpSync, mkdirSync, openSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const APP = resolve(HERE, '..');
const DRY_RUN = process.argv.includes('--dry-run');
const SKIP_CERT = process.argv.includes('--skip-cert');

const HOST = '124';
const DOMAIN = 'horror.yuncai.site';
const SSH = ['-o', 'BatchMode=yes'];
const SRV_DIR = '/srv/horror';
const WEB_DIR = '/var/www/horror';
const SERVICE = 'horror.service';
const PORT = 18720;

/**
 * 跑一个本地命令。默认 stdio: inherit —— 本机沙箱不允许用管道捕获子进程输出
 * （spawnSync + pipe 会得到 EPERM），而这里本来也不需要读它的输出，只要退出码。
 */
function sh(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { stdio: 'inherit', shell: false, ...opts });
  if (r.error) throw new Error(`${cmd} 无法启动：${r.error.message}`);
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')} 失败（exit ${r.status}）`);
  return r;
}

/**
 * 在服务器上跑一条命令并取回 stdout。
 *
 * 为什么不用 execFileSync 的 encoding 模式：本机沙箱禁止「用管道捕获子进程输出」
 * （spawnSync + pipe 直接 EPERM），所以改成把 fd 指向临时文件，跑完再读。
 * 这样既能拿到输出，也不踩沙箱的管道限制。
 */
let sshSeq = 0;
function ssh(cmd) {
  const outFile = join(os.tmpdir(), `horror-ssh-${process.pid}-${sshSeq++}.out`);
  const fd = openSync(outFile, 'w');
  let r;
  try {
    r = spawnSync('ssh', [...SSH, HOST, cmd], { stdio: ['ignore', fd, fd] });
  } finally {
    closeSync(fd);
  }
  let text = '';
  try {
    text = readFileSync(outFile, 'utf8');
  } catch {
    text = '';
  }
  rmSync(outFile, { force: true });
  if (r.error) throw new Error(`ssh 无法启动：${r.error.message}`);
  if (r.status !== 0) {
    throw new Error(`ssh 命令失败（exit ${r.status}）：${cmd.slice(0, 120)}\n${text.slice(-1200)}`);
  }
  return text;
}

function scp(local, remote, recursive = false) {
  sh('scp', [...SSH, '-q', ...(recursive ? ['-r'] : []), local, `${HOST}:${remote}`]);
}

/* ────────────────────────────────────────── 1. 闸门：本地自检 */

console.log('== [1/6] 本地自检闸门 ==');
sh(process.execPath, [join(APP, 'test', 'selftest.mjs')], { inherit: true });
for (const f of ['server/server.mjs', 'server/catalog.mjs', 'server/prompt.mjs', 'public/app.js']) {
  // --check 只做语法分析，不执行 —— 语法错在本地就拦住，别到服务器上才发现
  sh(process.execPath, ['--check', join(APP, f)]);
}
console.log('   ✓ 语法检查通过');

/* ────────────────────────────────────────── 2. 组装暂存包 */

console.log('== [2/6] 组装暂存包 ==');
const stage = join(os.tmpdir(), `horror-stage-${Date.now()}`);
rmSync(stage, { recursive: true, force: true });
for (const d of ['server', 'public', 'deploy']) mkdirSync(join(stage, d), { recursive: true });

for (const f of readdirSync(join(APP, 'server'))) {
  if (f.endsWith('.mjs')) cpSync(join(APP, 'server', f), join(stage, 'server', f));
}
for (const f of readdirSync(join(APP, 'public'))) {
  cpSync(join(APP, 'public', f), join(stage, 'public', f));
}
cpSync(join(APP, 'deploy', 'horror.service'), join(stage, 'deploy', 'horror.service'));
cpSync(join(APP, 'deploy', 'nginx-horror.conf'), join(stage, 'deploy', 'nginx-horror.conf'));
cpSync(join(APP, 'deploy', 'remote-install.sh'), join(stage, 'deploy', 'remote-install.sh'));

const fileCount = readdirSync(join(stage, 'public')).length + readdirSync(join(stage, 'server')).length;
console.log(`   ${SRV_DIR}/server/*.mjs + ${SRV_DIR}/public/*（${fileCount} 个文件）`);
console.log(`   /etc/systemd/system/${SERVICE}（127.0.0.1:${PORT}）`);
console.log(`   /etc/nginx/sites-available/${DOMAIN}（80 挑战 + 443）`);
console.log(`   证书：certbot webroot /var/www/letsencrypt -d ${DOMAIN}`);

if (DRY_RUN) {
  console.log('dry-run：到此为止，未接触服务器。');
  rmSync(stage, { recursive: true, force: true });
  process.exit(0);
}

/* ────────────────────────────────────────── 3. 上传 */

console.log('== [3/6] 上传 ==');
const tgz = join(os.tmpdir(), `horror-${Date.now()}.tgz`);
sh('tar', ['-czf', tgz, '-C', stage, '.']);
ssh('rm -rf /tmp/horror-stage && mkdir -p /tmp/horror-stage');
scp(tgz, '/tmp/horror.tgz');
ssh('tar -xzf /tmp/horror.tgz -C /tmp/horror-stage');
console.log('   ✓ 已上传并解包到 /tmp/horror-stage');

/* ────────────────────────────────────────── 4. 服务器端安装 */

console.log('== [4/6] 服务器端安装 ==');
const installOut = ssh(`bash /tmp/horror-stage/deploy/remote-install.sh ${DOMAIN} ${SRV_DIR} ${WEB_DIR} ${SERVICE} ${PORT} ${SKIP_CERT ? 'skip-cert' : 'cert'}`);
console.log(installOut.trimEnd());

/* ────────────────────────────────────────── 5. 服务状态核对 */

console.log('== [5/6] 服务状态核对 ==');
const active = ssh(`systemctl is-active ${SERVICE} || true`).trim();
if (active !== 'active') throw new Error(`${SERVICE} 不是 active（实际：${active}）`);
console.log(`   ✓ ${SERVICE} 是 active`);

const localHealth = ssh(`curl -s -m 5 http://127.0.0.1:${PORT}/api/health || echo CURL_FAIL`).trim();
if (!localHealth.includes('"ok":true')) throw new Error(`本机 health 异常：${localHealth}`);
console.log(`   ✓ 回环 health：${localHealth}`);

/* ────────────────────────────────────────── 6. 公网实测 */

console.log('== [6/6] 公网实测 ==');

// DNS 没生效时整段公网探测必然全空。这不是部署失败（代码和服务都已就位），
// 所以先分辨「还没上 HTTPS」和「真出错了」，别把用户吓一跳。
const dnsReady = ssh(`getent hosts ${DOMAIN} >/dev/null && echo yes || echo no`).trim() === 'yes';
if (!dnsReady) {
  console.log(`   ! ${DOMAIN} 还没有 DNS 记录，公网探测跳过。`);
  console.log(`     DNSPod 加 A 记录 → 124.221.130.64，生效后跑：`);
  console.log(`     node apps/horror/tools/deploy.mjs`);
  console.log('\n部署完成：代码与服务已就位（只有 80 端口，等证书）。');
  rmSync(stage, { recursive: true, force: true });
  rmSync(tgz, { force: true });
  process.exit(0);
}

const probe = ssh(`
set +e
echo "--- http 跳转 ---"
curl -s -o /dev/null -w '%{http_code} -> %{redirect_url}\\n' -m 10 http://${DOMAIN}/
echo "--- https 首页 ---"
curl -s -o /dev/null -w '%{http_code}\\n' -m 10 https://${DOMAIN}/
echo "--- https health ---"
curl -s -m 10 https://${DOMAIN}/api/health
echo
echo "--- https meta ---"
curl -s -m 10 https://${DOMAIN}/api/meta | head -c 120
echo
echo "--- CSP 头 ---"
curl -sI -m 10 https://${DOMAIN}/ | grep -i 'content-security-policy' | head -1
echo "--- 证书到期 ---"
echo | openssl s_client -connect ${DOMAIN}:443 -servername ${DOMAIN} 2>/dev/null | openssl x509 -noout -enddate 2>/dev/null
echo "--- 生成的页面里有没有真实的骨料目录 ---"
curl -s -m 10 https://${DOMAIN}/api/meta | grep -c '深夜病院' || echo 0
`);
console.log(probe.trimEnd());

const httpsOk = /https 首页[\s\S]*?\b200\b/.test(probe);
if (!httpsOk) {
  console.log(`\n   ! https 首页没返回 200 —— 多半是证书还没签（只装了 80 配置）。`);
  console.log(`     DNS 已生效的话，重跑一次 deploy.mjs 就会自动签发并切到 443。`);
  console.log('\n部署完成：服务已就位，等证书。');
  rmSync(stage, { recursive: true, force: true });
  rmSync(tgz, { force: true });
  process.exit(0);
}

// 走到这里说明 HTTPS 真的通了，后面任何一项不过都是硬故障
if (!probe.includes('"ok":true')) throw new Error('公网 /api/health 异常');
if (!/301/.test(probe)) throw new Error('http 没有 301 跳 https');
if (!/content-security-policy/i.test(probe)) throw new Error('CSP 头缺失');
if (!/深夜病院/.test(probe)) throw new Error('/api/meta 没有返回骨料目录');

console.log('\n部署完成：全部实测通过。');

rmSync(stage, { recursive: true, force: true });
rmSync(tgz, { force: true });
