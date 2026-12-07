#!/usr/bin/env node
/**
 * server.mjs —— horror.yuncai.site 恐怖副本生成器（服务端）
 *
 * 零第三方依赖：只用 Node 20+ 内置模块。安全设计直接沿用 /srv/jiayijian/advice-proxy.mjs
 * 那套被线上验证过的红线：
 *   1. 上游 baseURL / model / max_tokens / temperature 一律来自环境变量，绝不从请求体读
 *      —— 否则这台机器会变成任何人都能打的免费 LLM 代理（SSRF + 无限刷额度）。
 *   2. 请求体只认白名单字段：seed / theme / core / difficulty / note。
 *   3. LLM Key 不进日志，上游原始错误体不回给客户端（可能含账号信息）。
 *   4. 不发任何 CORS 头：只给同源 nginx 反代用。
 *
 * 端口：HORROR_PORT，默认 18720（避开 8791/8787/18610/18700/18888）。
 */

import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

import { THEMES, CORES, DIFFICULTIES, rollParams } from './catalog.mjs';
import { SYSTEM_PROMPT, buildUserPrompt, extractJson, validateInstance, toMarkdown } from './prompt.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = process.env.HORROR_PUBLIC_DIR || normalize(join(HERE, '..', 'public'));

const MAX_BODY_BYTES = 16 * 1024;
/**
 * 上游超时。
 *
 * 推理模型写一份完整副本要很久：实测 Agents-A1 思考 6500+ token，
 * 端到端 75-190 秒。原来定 90 秒会把「还在正常生成」误判成超时。
 * 这里放宽到 300 秒，同时 nginx 侧的 proxy_read_timeout 必须比它更大，
 * 否则用户先看到 504，而后台还在花钱。
 * 要改这个值，记得同步改 deploy/nginx-horror.conf。
 */
const UPSTREAM_TIMEOUT_MS = 300_000;
const RATE_WINDOW_MS = 60 * 60 * 1000;

/* ------------------------------------------------------------------ 配置 */

function toInt(value, dflt, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return dflt;
  return Math.min(max, Math.max(min, Math.trunc(n)));
}

function beijingDayKey(now = Date.now()) {
  return new Date(now + 8 * 3600 * 1000).toISOString().slice(0, 10);
}

function loadConfig() {
  const key = String(process.env.LLM_KEY ?? '').trim();
  const rawBase = String(process.env.LLM_BASE_URL ?? 'https://api.deepseek.com/v1').trim();
  const baseURL = rawBase.replace(/\/+$/, '');
  if (baseURL) {
    try {
      // eslint-disable-next-line no-new
      new URL(baseURL);
    } catch {
      console.error(`[horror] FATAL: LLM_BASE_URL 不是合法 URL: ${JSON.stringify(rawBase)}`);
      process.exit(1);
    }
  }
  return {
    key,
    baseURL,
    endpoint: baseURL ? `${baseURL}/chat/completions` : '',
    model: String(process.env.LLM_MODEL ?? 'deepseek-chat').trim() || 'deepseek-chat',
    port: toInt(process.env.HORROR_PORT, 18720, 1, 65535),
    dailyCap: toInt(process.env.DAILY_CAP, 200, 0, 1_000_000),
    ratePerIp: toInt(process.env.RATE_PER_IP, 20, 0, 100_000),
    /**
     * 输出 token 上限。
     *
     * 这里是 0 = 不发 max_tokens 字段，由上游按自己的默认上限处理。
     * 对推理模型（Agents-A1、DeepSeek-R1 之类）尤其重要：它们会先花几千 token
     * 思考，正文只占几百。我们自己拍一个预算，思考一多正文就被挤空
     * （finish_reason=length，content 为空）——实测 Agents-A1 思考要 6500+ token。
     *
     * 只有在明确知道上游默认值不合适时才填一个数字。
     */
    maxTokens: toInt(process.env.MAX_TOKENS, 0, 0, 200_000),
    temperature: Math.min(1.2, Math.max(0, Number(process.env.TEMPERATURE ?? 0.85) || 0.85)),
  };
}

const CFG = loadConfig();

/* ------------------------------------------------------- 限流 / 每日额度 */

const rateMap = new Map();

function sweepRateMap(now) {
  if (rateMap.size <= 5000) return;
  for (const [ip, hits] of rateMap) {
    if (hits.length === 0 || now - hits[hits.length - 1] > RATE_WINDOW_MS) rateMap.delete(ip);
  }
}

function rateAllow(ip, now = Date.now()) {
  if (CFG.ratePerIp <= 0) return true;
  sweepRateMap(now);
  let hits = rateMap.get(ip);
  if (!hits) {
    hits = [];
    rateMap.set(ip, hits);
  }
  let drop = 0;
  while (drop < hits.length && now - hits[drop] >= RATE_WINDOW_MS) drop += 1;
  if (drop > 0) hits.splice(0, drop);
  if (hits.length >= CFG.ratePerIp) return false;
  hits.push(now);
  return true;
}

const daily = { day: beijingDayKey(), used: 0 };

function dailyTake() {
  const today = beijingDayKey();
  if (daily.day !== today) {
    daily.day = today;
    daily.used = 0;
  }
  if (daily.used >= CFG.dailyCap) return false;
  daily.used += 1;
  return true;
}

/* ------------------------------------------------------------ 工具函数 */

function sendJSON(res, status, payload) {
  const buf = Buffer.from(JSON.stringify(payload), 'utf8');
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': buf.length,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(buf);
}

function clientIp(req) {
  const xff = req.headers['x-forwarded-for'];
  if (typeof xff === 'string' && xff.trim()) {
    const first = xff.split(',')[0].trim();
    if (first) return first;
  }
  return req.socket?.remoteAddress || 'unknown';
}

function maskIp(ip) {
  if (typeof ip !== 'string') return 'unknown';
  if (ip.includes(':')) return ip.split(':').slice(0, 3).join(':') + '::';
  const parts = ip.split('.');
  if (parts.length === 4) return `${parts[0]}.${parts[1]}.${parts[2]}.0`;
  return 'unknown';
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    let settled = false;
    const chunks = [];
    const fail = (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    };
    req.on('data', (chunk) => {
      if (settled) return;
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        req.destroy();
        fail(Object.assign(new Error('payload too large'), { tooLarge: true }));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks));
    });
    req.on('aborted', () => fail(new Error('request aborted')));
    req.on('error', (err) => fail(err));
  });
}

/** 只接受白名单字段，其余一律忽略；长度都截断 */
function pickParams(parsed) {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const seed = typeof parsed.seed === 'string' ? parsed.seed.trim().slice(0, 64) : '';
  const themeId = typeof parsed.theme === 'string' ? parsed.theme.trim() : '';
  const coreId = typeof parsed.core === 'string' ? parsed.core.trim() : '';
  const difficultyId = typeof parsed.difficulty === 'string' ? parsed.difficulty.trim() : '';
  const note = typeof parsed.note === 'string' ? parsed.note.trim().slice(0, 300) : '';
  // 未知名一律当没传，交给 rng 决定 —— 不让任意字符串流进提示词
  const theme = THEMES.some((t) => t.id === themeId) ? themeId : '';
  const core = CORES.some((c) => c.id === coreId) ? coreId : '';
  const difficulty = DIFFICULTIES.some((d) => d.id === difficultyId) ? difficultyId : '';
  return { seed, theme, core, difficulty, note };
}

/** 提示里只有骨料 + 用户 note（已截断）；note 明确包在定界符里，降低注入面 */
function composePrompt(params, note) {
  const user = buildUserPrompt(params, { note: note ? `<额外要求>\n${note}\n</额外要求>` : '' });
  return user;
}

/* -------------------------------------------------------------- 上游调用 */

async function callUpstream(system, user) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), UPSTREAM_TIMEOUT_MS);
  try {
    // 只在真的配了上限时才发这个字段；不配就交给上游默认值，
    // 免得我们自己拍的预算把推理模型的正文挤空。
    const body = {
      model: CFG.model,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user },
      ],
      temperature: CFG.temperature,
      stream: false,
    };
    if (CFG.maxTokens > 0) body.max_tokens = CFG.maxTokens;

    const res = await fetch(CFG.endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${CFG.key}`,
      },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });

    if (!res.ok) {
      try {
        await res.body?.cancel();
      } catch {
        /* ignore */
      }
      if (res.status === 401 || res.status === 403) return { kind: 'auth', status: res.status };
      if (res.status === 402 || res.status === 429) return { kind: 'quota', status: res.status };
      return { kind: 'network', status: res.status };
    }

    let json;
    try {
      json = await res.json();
    } catch {
      return { kind: 'empty', status: res.status };
    }

    const choice = json?.choices?.[0];
    const message = choice?.message ?? {};
    const finish = String(choice?.finish_reason ?? '');
    // content 是正常输出；reasoning_content 是推理模型（Agents-A1 / DeepSeek-R1 等）
    // 的思考过程字段。推理模型可能把 token 全花在思考上、content 留空，
    // 所以两个都要看，不能只认 content。
    const content = typeof message.content === 'string' ? message.content : '';
    const reasoning = typeof message.reasoning_content === 'string' ? message.reasoning_content : '';
    const text = content.trim() ? content : reasoning;

    if (!text.trim()) {
      // 空内容也要区分原因：撞到 length 说明是思考吃光了预算，不是通道坏了
      return {
        kind: finish === 'length' ? 'truncated' : 'empty',
        status: res.status,
        finish,
        usage: json?.usage,
      };
    }
    // 从思考过程里捞 JSON：模型写在推理里时，正文其实是空的
    const fromReasoning = !content.trim() && Boolean(reasoning.trim());
    return { ok: true, text, status: res.status, finish, fromReasoning, usage: json?.usage };
  } catch (err) {
    const aborted = err?.name === 'AbortError';
    return { kind: 'network', status: aborted ? 'timeout' : 'fetch-failed' };
  } finally {
    clearTimeout(timer);
  }
}

/* -------------------------------------------------------------- 静态文件 */

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
};

async function serveStatic(req, res, pathname) {
  // 只放行 /var/www/horror 下的普通文件；拒绝 .. 与目录穿越
  let rel = decodeURIComponent(pathname);
  if (rel === '/' || rel === '') rel = '/index.html';
  if (rel.includes('\0') || rel.split('/').some((seg) => seg === '..')) {
    sendJSON(res, 400, { ok: false, kind: 'badpath' });
    return;
  }
  const filePath = normalize(join(PUBLIC_DIR, rel));
  if (!filePath.startsWith(PUBLIC_DIR)) {
    sendJSON(res, 403, { ok: false, kind: 'forbidden' });
    return;
  }
  if (!existsSync(filePath)) {
    // SPA 兜底：非资源请求回 index.html（Hash 路由不依赖它，但直链刷新要有回应）
    if (!/\.[a-z0-9]+$/i.test(rel)) {
      const idx = join(PUBLIC_DIR, 'index.html');
      if (existsSync(idx)) return sendFile(res, idx);
    }
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('404');
    return;
  }
  return sendFile(res, filePath);
}

async function sendFile(res, filePath) {
  const ext = filePath.slice(filePath.lastIndexOf('.')).toLowerCase();
  const buf = await readFile(filePath);
  res.writeHead(200, {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Content-Length': buf.length,
    // 站点没有哈希文件名：一律不缓存，改一次立刻可见
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'same-origin',
    'X-Frame-Options': 'DENY',
    'Content-Security-Policy':
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  });
  res.end(buf);
}

/* -------------------------------------------------------------- 请求处理 */

async function handleGenerate(req, res) {
  const ip = clientIp(req);

  if (!CFG.key || !CFG.endpoint) {
    // 没有 Key 就如实说，绝不假装生成
    sendJSON(res, 200, { ok: false, kind: 'unconfigured' });
    return;
  }

  const declared = Number(req.headers['content-length']);
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
    sendJSON(res, 413, { ok: false, kind: 'badinput' });
    res.on('finish', () => req.destroy());
    return;
  }
  if (req.method !== 'POST') {
    sendJSON(res, 400, { ok: false, kind: 'badinput' });
    return;
  }

  if (!rateAllow(ip)) {
    console.error(`[horror] 429 限流 ip=${maskIp(ip)}`);
    sendJSON(res, 429, { ok: false, kind: 'ratelimit' });
    return;
  }

  let raw;
  try {
    raw = await readBody(req);
  } catch (err) {
    sendJSON(res, err?.tooLarge ? 413 : 400, { ok: false, kind: 'badinput' });
    return;
  }

  let parsed;
  try {
    parsed = JSON.parse(raw.toString('utf8'));
  } catch {
    parsed = null;
  }
  const picked = pickParams(parsed);
  if (!picked) {
    sendJSON(res, 400, { ok: false, kind: 'badinput' });
    return;
  }

  if (!dailyTake()) {
    console.error(`[horror] 每日额度用尽 day=${daily.day} cap=${CFG.dailyCap} ip=${maskIp(ip)}`);
    sendJSON(res, 200, { ok: false, kind: 'quota' });
    return;
  }

  const params = rollParams({
    seed: picked.seed,
    themeId: picked.theme,
    coreId: picked.core,
    difficultyId: picked.difficulty,
  });
  const user = composePrompt(params, picked.note);

  const started = Date.now();

  /**
   * 生成 + 校验，最多两次。
   *
   * 为什么重试：模型偶尔会把一条规则取反当第二条（详见 prompt.mjs 的 findMirroredRules），
   * 或者少写一条规则。这些是可自愈的——种子和骨料不变，再写一次通常就对了，
   * 让用户自己点重掷是把手艺活推给用户。但只重试一次：
   * 再失败就说明这个模型确实做不到，得换模型或改配置，不能无限烧钱。
   */
  let attempt = 0;
  let lastFailure = null;

  while (attempt < 2) {
    attempt += 1;
    const up = await callUpstream(SYSTEM_PROMPT, user);

    if (!up.ok) {
      console.error(
        `[horror] 上游失败 attempt=${attempt} kind=${up.kind} status=${up.status} ` +
          `finish=${up.finish ?? '-'} ip=${maskIp(ip)} ms=${Date.now() - started}`
      );
      // 鉴权 / 额度 / 超时这类问题重试也没用，直接如实回报
      const payload = { ok: false, kind: up.kind };
      if (up.kind === 'truncated' && up.usage) {
        payload.usage = {
          prompt: up.usage.prompt_tokens ?? null,
          completion: up.usage.completion_tokens ?? null,
          reasoning: up.usage.reasoning_tokens ?? null,
        };
      }
      sendJSON(res, 200, payload);
      return;
    }

    const json = extractJson(up.text);
    if (!json) {
      console.error(
        `[horror] 无法解析 JSON attempt=${attempt} fromReasoning=${up.fromReasoning} ` +
          `finish=${up.finish} len=${up.text.length} ip=${maskIp(ip)}`
      );
      lastFailure = {
        ok: false,
        kind: 'unparsable',
        fromReasoning: Boolean(up.fromReasoning),
        finish: up.finish || null,
        textLength: up.text.length,
        params: briefParams(params),
      };
      continue; // 换一次再试
    }

    const checked = validateInstance(json, params);
    if (!checked.ok) {
      console.error(
        `[horror] 结构校验失败 attempt=${attempt} reason=${checked.reason} ` +
          `ip=${maskIp(ip)} ms=${Date.now() - started}`
      );
      lastFailure = {
        ok: false,
        kind: checked.reason === 'rules.mirrored' ? 'mirrored-rules' : 'malformed',
        reason: checked.reason,
        mirrored: checked.mirrored || undefined,
        params: briefParams(params),
      };
      continue; // 换一次再试
    }

    console.log(
      `[horror] 200 ok seed=${params.seed} attempt=${attempt} ip=${maskIp(ip)} ` +
        `ms=${Date.now() - started} used=${daily.used}/${CFG.dailyCap}`
    );
    sendJSON(res, 200, {
      ok: true,
      instance: checked.data,
      markdown: toMarkdown(checked.data),
      params: briefParams(params),
      attempts: attempt,
    });
    return;
  }

  // 两次都没成：如实返回最后一次的失败原因
  console.error(`[horror] 两次尝试均失败 seed=${params.seed} ip=${maskIp(ip)} ms=${Date.now() - started}`);
  sendJSON(res, 200, lastFailure ?? { ok: false, kind: 'malformed', params: briefParams(params) });
}

function briefParams(params) {
  return {
    seed: params.seed,
    theme: params.theme.id,
    core: params.core.id,
    difficulty: params.difficulty.id,
  };
}

function handleMeta(req, res) {
  sendJSON(res, 200, {
    ok: true,
    themes: THEMES.map((t) => ({ id: t.id, name: t.name, scene: t.scene })),
    cores: CORES.map((c) => ({ id: c.id, name: c.name, essence: c.essence })),
    difficulties: DIFFICULTIES.map((d) => ({ id: d.id, name: d.name, tone: d.tone, tolerance: d.tolerance })),
  });
}

function handleHealth(req, res) {
  sendJSON(res, 200, {
    ok: true,
    configured: Boolean(CFG.key && CFG.endpoint),
    model: CFG.model,
    // 0 表示不限制（不向上游发 max_tokens）；排查模型截断问题时先看这里
    maxTokens: CFG.maxTokens > 0 ? CFG.maxTokens : 'upstream-default',
    dailyUsed: daily.used,
    dailyCap: CFG.dailyCap,
  });
}

const server = http.createServer((req, res) => {
  const path = String(req.url || '/').split('?')[0];

  if (/\/api\/generate$/.test(path)) {
    handleGenerate(req, res).catch((err) => {
      console.error(`[horror] 未捕获异常: ${String(err?.message || err)}`);
      if (!res.headersSent) sendJSON(res, 200, { ok: false, kind: 'network' });
    });
    return;
  }
  if (/\/api\/meta$/.test(path)) {
    handleMeta(req, res);
    return;
  }
  if (/\/api\/health$/.test(path)) {
    handleHealth(req, res);
    return;
  }

  serveStatic(req, res, path).catch((err) => {
    console.error(`[horror] 静态文件异常: ${String(err?.message || err)}`);
    if (!res.headersSent) {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('500');
    }
  });
});

process.on('unhandledRejection', (err) => {
  console.error(`[horror] unhandledRejection: ${String(err?.message || err)}`);
});

server.listen(CFG.port, '127.0.0.1', () => {
  console.log(
    `[horror] 监听 127.0.0.1:${CFG.port} | public=${PUBLIC_DIR} | model=${CFG.model} ` +
      `configured=${Boolean(CFG.key && CFG.endpoint)} dailyCap=${CFG.dailyCap} ratePerIp=${CFG.ratePerIp}/h | day=${daily.day}`
  );
});
