/**
 * app.js —— 恐怖副本生成器前端。
 *
 * 三条必须守住的：
 *   1. 所有渲染都走 DOM API / textContent，绝不用 innerHTML 拼模型返回的字符串
 *      —— 模型输出是不可信数据，拼进 innerHTML 就是一个现成的 XSS。
 *   2. 生成失败时把原因如实说出来（未配置 / 额度 / 结构不合格），不假装成功。
 *   3. 种子是唯一的复现凭证：每次生成都把实际用的种子显示出来，方便分享。
 */

const $ = (id) => document.getElementById(id);

const el = {
  seed: $('seed'),
  dice: $('dice'),
  theme: $('theme'),
  core: $('core'),
  coreHint: $('core-hint'),
  difficulty: $('difficulty'),
  diffHint: $('diff-hint'),
  note: $('note'),
  generate: $('generate'),
  status: $('status'),
  empty: $('empty'),
  output: $('output'),
  outMeta: $('out-meta'),
  sheet: $('sheet'),
  copyMd: $('copy-md'),
  downloadMd: $('download-md'),
  again: $('again'),
  health: $('health'),
};

let META = null;
let CURRENT = null; // { instance, markdown, params }
let BUSY = false;

/* ------------------------------------------------------------ 工具 */

function setStatus(text, kind = '') {
  el.status.textContent = text || '';
  el.status.className = `status${kind ? ' ' + kind : ''}`;
}

function setBusy(on) {
  BUSY = on;
  el.generate.disabled = on;
  el.generate.classList.toggle('busy', on);
  el.generate.querySelector('.btn-label').textContent = on ? '生成中…' : '生成副本';
}

/** 生成一个短的可读种子（不依赖 crypto.randomUUID 的兼容性） */
function randomSeed() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  const buf = new Uint32Array(8);
  (globalThis.crypto || {}).getRandomValues?.(buf);
  for (let i = 0; i < 8; i++) {
    const n = buf[i] ? buf[i] : Math.floor(Math.random() * 0xffffffff);
    out += alphabet[n % alphabet.length];
  }
  return out;
}

/** 建元素的小工具：避免到处写 createElement + 属性赋值 */
function h(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else node.setAttribute(k, v === true ? '' : String(v));
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    node.appendChild(typeof child === 'string' ? document.createTextNode(child) : child);
  }
  return node;
}

function clear(node) {
  while (node.firstChild) node.removeChild(node.firstChild);
}

/* ------------------------------------------------------------ 元数据 */

async function loadMeta() {
  try {
    const res = await fetch('/api/meta', { headers: { Accept: 'application/json' } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    META = await res.json();
  } catch {
    setStatus('骨料目录加载失败，刷新试试。', 'err');
    return;
  }

  for (const t of META.themes) {
    el.theme.appendChild(h('option', { value: t.id, text: t.name }));
  }
  for (const c of META.cores) {
    el.core.appendChild(h('option', { value: c.id, text: c.name }));
  }
  for (const d of META.difficulties) {
    el.difficulty.appendChild(h('option', { value: d.id, text: d.name }));
  }
  syncHints();
}

function syncHints() {
  const core = META?.cores.find((c) => c.id === el.core.value);
  el.coreHint.textContent = core ? core.essence : '';
  const diff = META?.difficulties.find((d) => d.id === el.difficulty.value);
  el.diffHint.textContent = diff ? `${diff.tone}（容错 ${diff.tolerance} 次）` : '';
}

/* ------------------------------------------------------------ 健康检查 */

async function loadHealth() {
  try {
    const res = await fetch('/api/health', { headers: { Accept: 'application/json' } });
    const data = await res.json();
    if (!data.configured) {
      el.health.textContent = '模型通道未配置';
      el.health.className = 'bad';
      return;
    }
    el.health.textContent = `今日已用 ${data.dailyUsed}/${data.dailyCap}`;
    el.health.className = 'ok';
  } catch {
    el.health.textContent = '服务不可达';
    el.health.className = 'bad';
  }
}

/* ------------------------------------------------------------ 生成 */

const ERROR_TEXT = {
  unconfigured: '服务器还没配模型通道，先别急。',
  quota: '今天的额度用完了，明天再来。',
  ratelimit: '点太快了，等一会儿再试。',
  auth: '模型通道鉴权失败，服务器配置有问题。',
  network: '模型通道连不上或超时，重掷一次试试。',
  empty: '模型返回了空内容，重掷一次。',
  truncated: '模型把预算全花在思考上了，正文没写出来。这不是你的问题，服务器要给这个模型更多输出预算。',
  unparsable: '模型返回的不是可用的副本结构，重掷一次通常就好。',
  badinput: '请求格式有问题。',
};

async function generate() {
  if (BUSY) return;

  const seed = el.seed.value.trim() || randomSeed();
  el.seed.value = seed;

  setBusy(true);
  setStatus('正在生成，通常 15–40 秒…');
  el.generate.classList.add('busy');

  try {
    const res = await fetch('/api/generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        seed,
        theme: el.theme.value,
        core: el.core.value,
        difficulty: el.difficulty.value,
        note: el.note.value.trim(),
      }),
    });

    const data = await res.json().catch(() => null);
    if (!data) {
      setStatus(`服务器返回了无法解析的内容（HTTP ${res.status}）。`, 'err');
      return;
    }

    if (!data.ok) {
      if (data.kind === 'mirrored-rules') {
        setStatus('模型把规则写成了「一条的取反」，那样无解。服务器已经自动重试过一次，还是没躲开——换个种子或换个模型。', 'err');
      } else if (data.kind === 'malformed') {
        setStatus(`模型这次没按结构写（缺 ${data.reason}），重掷一次通常就好。`, 'warn');
      } else if (data.kind === 'truncated' && data.usage) {
        const u = data.usage;
        setStatus(
          `${ERROR_TEXT.truncated}（本次用掉 思考 ${u.reasoning ?? '?'} / 正文 ${u.completion ?? '?'} token）`,
          'err'
        );
      } else if (data.kind === 'unparsable') {
        setStatus(
          `${ERROR_TEXT.unparsable}${data.fromReasoning ? '（模型把内容写进思考过程了）' : ''}`,
          'warn'
        );
      } else if (data.kind === 'unconfigured') {
        setStatus(ERROR_TEXT.unconfigured, 'err');
      } else {
        setStatus(ERROR_TEXT[data.kind] || `生成失败：${data.kind}`, 'err');
      }
      return;
    }

    CURRENT = data;
    render(data.instance, data.params);
    setStatus('');
    loadHealth();
  } catch (err) {
    setStatus(`网络请求失败：${err?.message || err}`, 'err');
  } finally {
    setBusy(false);
  }
}

/* ------------------------------------------------------------ 渲染 */

function render(inst, params) {
  clear(el.sheet);

  el.sheet.appendChild(h('h2', { text: inst.title }));
  el.sheet.appendChild(
    h(
      'div',
      { class: 'sub' },
      `${inst.difficulty.name} ｜ ${inst.theme.name} ｜ 内核 ${inst.core.name} ｜ 种子 ${inst.seed}`
    )
  );

  el.sheet.appendChild(h('h3', { text: '背景' }));
  el.sheet.appendChild(h('p', { class: 'premise', text: inst.premise }));

  el.sheet.appendChild(h('h3', { text: '任务' }));
  const taskKv = h('dl', { class: 'kv' }, h('div', {}, h('dt', { text: '主线' }), h('dd', { text: inst.objective.main })));
  if (inst.objective.hidden) {
    taskKv.appendChild(h('div', {}, h('dt', { text: '隐藏' }), h('dd', { text: inst.objective.hidden })));
  }
  el.sheet.appendChild(taskKv);

  el.sheet.appendChild(h('h3', { text: '明示规则' }));
  el.sheet.appendChild(h('ol', { class: 'rule-list' }, inst.rules.explicit.map((r) => h('li', { text: r }))));

  el.sheet.appendChild(h('h3', { text: '隐性规则' }));
  el.sheet.appendChild(h('ol', { class: 'rule-list implicit' }, inst.rules.implicit.map((r) => h('li', { text: r }))));

  el.sheet.appendChild(h('h3', { text: '可变规则' }));
  el.sheet.appendChild(h('div', { class: 'rule-mutable', text: inst.rules.mutable }));

  el.sheet.appendChild(h('h3', { text: '诡异实体' }));
  el.sheet.appendChild(
    h(
      'div',
      { class: 'entity-grid' },
      inst.entities.map((e) =>
        h(
          'div',
          { class: 'entity' },
          h('h4', { text: e.name }),
          h(
            'dl',
            {},
            h('div', {}, h('dt', { text: '形态' }), h('dd', { text: e.form })),
            h('div', {}, h('dt', { text: '行为' }), h('dd', { text: e.behavior })),
            h('div', {}, h('dt', { text: '破绽' }), h('dd', { text: e.tell || '—' }))
          )
        )
      )
    )
  );

  el.sheet.appendChild(h('h3', { text: '通关与代价' }));
  el.sheet.appendChild(
    h(
      'dl',
      { class: 'kv' },
      h('div', {}, h('dt', { text: '通关条件' }), h('dd', { text: inst.clearCondition })),
      h('div', {}, h('dt', { text: '必须付出' }), h('dd', { text: inst.cost }))
    )
  );

  el.sheet.appendChild(h('h3', { text: '独特机制' }));
  el.sheet.appendChild(h('p', { text: inst.mechanism }));

  if (inst.checks?.length) {
    el.sheet.appendChild(h('h3', { text: '检定' }));
    const table = h(
      'table',
      { class: 'checks' },
      h('thead', {}, h('tr', {}, h('th', { text: '检定' }), h('th', { text: 'DC' }), h('th', { text: '失败后果' })))
    );
    const tbody = h('tbody');
    for (const c of inst.checks) {
      tbody.appendChild(
        h(
          'tr',
          {},
          h('td', { text: c.name }),
          h('td', { class: 'dc', text: String(c.dc) }),
          h('td', { text: c.fail || '—' })
        )
      );
    }
    table.appendChild(tbody);
    el.sheet.appendChild(table);
  }

  if (inst.npcs?.length) {
    el.sheet.appendChild(h('h3', { text: 'NPC' }));
    for (const n of inst.npcs) {
      const box = h('div', { class: 'npc' }, h('h4', { text: n.name }));
      if (n.identity) box.appendChild(h('div', { class: 'who', text: n.identity }));
      if (n.knows) box.appendChild(h('p', { text: `知道：${n.knows}` }));
      if (n.lie) box.appendChild(h('p', { class: 'lie', text: `会骗你：${n.lie}` }));
      el.sheet.appendChild(box);
    }
  }

  if (inst.opening) {
    el.sheet.appendChild(h('h3', { text: '开场' }));
    el.sheet.appendChild(h('div', { class: 'opening', text: inst.opening }));
  }

  el.outMeta.textContent = `${params.theme} / ${params.core} / ${params.difficulty} · seed ${params.seed}`;
  el.empty.hidden = true;
  el.output.hidden = false;
  el.output.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

/* ------------------------------------------------------------ 导出 */

async function copyMarkdown() {
  if (!CURRENT) return;
  try {
    await navigator.clipboard.writeText(CURRENT.markdown);
    setStatus('Markdown 已复制到剪贴板。');
    setTimeout(() => setStatus(''), 2500);
  } catch {
    setStatus('复制失败，浏览器不给剪贴板权限；用「下载 .md」代替。', 'warn');
  }
}

function downloadMarkdown() {
  if (!CURRENT) return;
  const safe = (CURRENT.instance.title || 'horror-instance').replace(/[\\/:*?"<>|]/g, '_');
  const blob = new Blob([CURRENT.markdown], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = h('a', { href: url, download: `${safe}-${CURRENT.params.seed}.md` });
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  setStatus('已下载。');
  setTimeout(() => setStatus(''), 2500);
}

/** 同参数重掷：种子加一个后缀，其余骨料保持不变 */
function again() {
  if (!CURRENT) return;
  const base = CURRENT.params.seed.replace(/-r\d+$/, '');
  const m = base.match(/^(.*)-r(\d+)$/);
  if (m) el.seed.value = `${m[1]}-r${Number(m[2]) + 1}`;
  else el.seed.value = `${base}-r2`;
  el.theme.value = CURRENT.params.theme;
  el.core.value = CURRENT.params.core;
  el.difficulty.value = CURRENT.params.difficulty;
  syncHints();
  generate();
}

/* ------------------------------------------------------------ 绑定 */

el.dice.addEventListener('click', () => {
  el.seed.value = randomSeed();
  el.seed.focus();
});

el.core.addEventListener('change', syncHints);
el.difficulty.addEventListener('change', syncHints);
el.generate.addEventListener('click', generate);
el.copyMd.addEventListener('click', copyMarkdown);
el.downloadMd.addEventListener('click', downloadMarkdown);
el.again.addEventListener('click', again);

// 种子里按回车直接生成，少点一次鼠标
el.seed.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    generate();
  }
});

loadMeta();
loadHealth();
