/**
 * prompt.mjs —— 把抽好的参数写成给模型的两段提示，并校验模型返回的结构。
 *
 * 设计原则：
 *   1. 规则条数与形状由代码固定（5 明示 / 3 隐性 / 1 可变 / 3 实体），不交给模型自由发挥 ——
 *      否则同一个 seed 出来的副本在结构上就不一样了。
 *   2. 模型只负责「把骨料写成能读的东西」，不负责决定有什么。
 *   3. 校验不过就抛错，绝不把半截 JSON 塞给前端。
 */

import { rollParams } from './catalog.mjs';

/** 期望的规则条数：与产品定义一致，写死在代码里 */
export const SHAPE = { explicit: 5, implicit: 3, entities: 3 };

export const SYSTEM_PROMPT = `你是一位华语恐怖小说与「无限流 / 规则怪谈」世界的资深设定写手。
你的任务是把给定的骨料（题材、恐怖内核、难度）写成一份可以直接拿去开团的副本档案。

【规则的写法——这是最关键的部分，写不好整个副本就废了】

冲突不是把一条规则取反。以下是最常见的写坏方式，绝对禁止：
  ✗ 规则1「必须在第三个孩子处停车」+ 规则2「禁止在第三个孩子处停车」
  ✗ 规则A「工牌必须挂左胸」   + 规则B「禁止把工牌挂胸前」
这类写法是无解，不是矛盾——玩家立刻知道不可能同时遵守，也就没有任何判断可言，
恐怖感全部消失。

真正的冲突是：两条规则各自都合理、都像真的，但在某个具体情形下要求相反，
玩家必须靠观察去判断「现在适用哪一条」。做到这一点的方法：
  ✓ 用不同的条件限定它们：一条管「白天」，一条管「听见广播之后」
  ✓ 用不同的主体区分它们：一条管「你」，一条管「跟你一起进来的人」
  ✓ 用优先级的暗示让玩家能推理：一条强调「无论何时」，另一条强调「最后一条为准」
  ✓ 让冲突落在具体的动作上而不是抽象原则：不是「诚实 vs 撒谎」，而是
    「报站时必须回答」+「听见自己名字时必须沉默」

每条明示规则都要能判定真假（有明确的触发条件和可观察的后果），
但不要给出后果的解释。规则不解释自己。

【隐性规则的写法——它们必须真的带来新信息】

隐性规则的作用是「玩家一开始不知道、但能推出来的真相」。
最常见的写坏方式是把某条明示规则换了个说法再说一遍，绝对禁止：
  ✗ 明示「持有金色车票，必须等待列车熄火」
    隐性「金色车票持有者必须在熄火前留车（源自规则 1）」   ← 同一条，白写

合格的隐性规则必须比明示规则多说出一点什么，通常是这几类：
  ✓ 说出一组规则矛盾时哪条优先，或矛盾背后的原因
  ✓ 说出某个实体的真实身份 / 目的
  ✓ 说出违反某条规则的真正后果（明示只说"视为违规"，隐性说违规之后会发生什么）
  ✓ 说出环境或时间上的隐藏条件（某段时间规则失效、某个区域规则加强）

每条隐性规则末尾用括号注明它依据哪几条明示规则推出，格式如「（由规则 1、4 推出）」。

【其他要求】
- 只输出一个 JSON 对象，不要 Markdown 代码围栏，不要任何解释文字。
- 全部使用简体中文。
- 恐怖来自「规则各自合理却互相拉扯」和「违反后的后果不明」，不来自血浆和怪物外形。
- 不出现真实人名、真实品牌、真实医院学校名。
- 隐性规则不能凭空补充新设定，但也不能只是重述明示规则——它必须是"推出来的第二层"。
- 实体不要写成怪物图鉴：它的可怕之处在于「你无法确定它是不是在看你」，
  所以破绽要小、要模糊、要靠观察而不是靠战斗。

输出 JSON 结构（字段名必须完全一致）：
{
  "title": "副本名，6-12 字",
  "premise": "世界观与你的身份处境，120-200 字",
  "objective": { "main": "主线任务一句话", "hidden": "隐藏任务一句话" },
  "rules": {
    "explicit": ["5 条明示规则"],
    "implicit": ["3 条隐性规则，每条末尾用括号注明可从哪条线索推出"],
    "mutable": "1 条可变规则：说明它在什么条件下会改写，怎么改写"
  },
  "entities": [
    { "name": "实体名", "form": "外形与出现方式", "behavior": "行为模式", "tell": "识别它的破绽" }
  ],
  "clearCondition": "通关条件，可判定",
  "cost": "通关必须付出的代价",
  "mechanism": "本副本独有的玩法机制，1-3 句，要能实际执行",
  "checks": [
    { "name": "检定名", "dc": 12, "fail": "失败后果" }
  ],
  "npcs": [
    { "name": "NPC 名", "identity": "身份", "knows": "掌握什么情报", "lie": "他会说什么谎" }
  ],
  "opening": "系统投放时的开场提示，60-120 字，第二人称"
}`;

/** 由参数生成 user 提示。同样是确定性的（不含随机）。 */
export function buildUserPrompt(params, extra = {}) {
  const { seed, theme, core, difficulty } = params;
  const lines = [
    `【种子】${seed}（同一个种子必须产出同一份副本，请勿自行发明与下列骨料冲突的设定）`,
    `【题材】${theme.name}：${theme.scene}`,
    `【题材自带的钩子】${theme.hook}`,
    `【恐怖内核】${core.name}——${core.essence}`,
    `【难度】${difficulty.name}：${difficulty.tone}，容错 ${difficulty.tolerance} 次`,
  ];
  if (extra.note) lines.push(`【额外要求】${String(extra.note).slice(0, 300)}`);
  lines.push(
    '',
    `请严格按结构输出：明示规则 ${SHAPE.explicit} 条、隐性规则 ${SHAPE.implicit} 条、可变规则 1 条、实体 ${SHAPE.entities} 个、检定 2-4 条、NPC 2-3 个。`
  );
  return lines.join('\n');
}

/* -------------------------------------------------------------- 解析与校验 */

/** 模型经常包一层 ```json，先剥掉；再不行就截取第一个 { 到最后一个 } */
export function extractJson(text) {
  if (typeof text !== 'string') return null;
  let s = text.trim();
  const fence = s.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (fence) s = fence[1].trim();
  try {
    return JSON.parse(s);
  } catch {
    /* 继续尝试截取 */
  }
  const start = s.indexOf('{');
  const end = s.lastIndexOf('}');
  if (start === -1 || end <= start) return null;
  try {
    return JSON.parse(s.slice(start, end + 1));
  } catch {
    return null;
  }
}

const str = (v) => (typeof v === 'string' ? v.trim() : '');

/**
 * 模型经常自己在规则文本前面带序号（「1. 必须…」「R2：禁止…」「(3) …」），
 * 而 Markdown 导出和前端渲染都会再加一层序号，结果变成「1. 1. 必须…」。
 * 这里把开头的序号剥掉，只留规则本身。
 */
function stripLeadingIndex(text) {
  return text
    .replace(/^\s*(?:[RrQq]\s*\d+|[（(]\s*\d+\s*[）)]|\d+)\s*[.、．:：)）]?\s*/, '')
    .trim();
}

function strList(v, min, max) {
  if (!Array.isArray(v)) return null;
  const out = v.map((x) => stripLeadingIndex(str(x))).filter(Boolean);
  if (out.length < min || out.length > max) return null;
  return out;
}

/**
 * 校验并归一化。返回 { ok: true, data } 或 { ok: false, reason }。
 * 宁可报错让用户重掷，也不把缺规则条的副本当成成功。
 */
export function validateInstance(raw, params) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, reason: 'not-object' };

  const title = str(raw.title);
  const premise = str(raw.premise);
  if (!title) return { ok: false, reason: 'title' };
  if (premise.length < 40) return { ok: false, reason: 'premise' };

  const objective = raw.objective && typeof raw.objective === 'object' ? raw.objective : {};
  const main = str(objective.main);
  if (!main) return { ok: false, reason: 'objective' };

  const rules = raw.rules && typeof raw.rules === 'object' ? raw.rules : {};
  const explicit = strList(rules.explicit, SHAPE.explicit, SHAPE.explicit);
  if (!explicit) return { ok: false, reason: 'rules.explicit' };
  const implicit = strList(rules.implicit, SHAPE.implicit, SHAPE.implicit);
  if (!implicit) return { ok: false, reason: 'rules.implicit' };
  const mutable = str(rules.mutable);
  if (!mutable) return { ok: false, reason: 'rules.mutable' };

  const entities = Array.isArray(raw.entities)
    ? raw.entities
        .map((e) => ({
          name: str(e?.name),
          form: str(e?.form),
          behavior: str(e?.behavior),
          tell: str(e?.tell),
        }))
        .filter((e) => e.name && e.form)
    : [];
  if (entities.length < SHAPE.entities) return { ok: false, reason: 'entities' };

  const clearCondition = str(raw.clearCondition);
  const cost = str(raw.cost);
  const mechanism = str(raw.mechanism);
  if (!clearCondition) return { ok: false, reason: 'clearCondition' };
  if (!cost) return { ok: false, reason: 'cost' };
  if (!mechanism) return { ok: false, reason: 'mechanism' };

  const checks = Array.isArray(raw.checks)
    ? raw.checks
        .map((c) => {
          const dc = Number(c?.dc);
          return {
            name: str(c?.name),
            dc: Number.isFinite(dc) ? Math.min(30, Math.max(5, Math.round(dc))) : 12,
            fail: str(c?.fail),
          };
        })
        .filter((c) => c.name)
    : [];

  const npcs = Array.isArray(raw.npcs)
    ? raw.npcs
        .map((n) => ({
          name: str(n?.name),
          identity: str(n?.identity),
          knows: str(n?.knows),
          lie: str(n?.lie),
        }))
        .filter((n) => n.name)
    : [];

  // 规则质量闸门：允许「各自合理但要求相反」，拒绝「把一条取反当第二条」。
  // 这是实测踩到的问题：模型会偷懒写 A / not-A，读者一眼看出无解，副本就废了。
  const mirrored = findMirroredRules(explicit);
  if (mirrored.length > 0) {
    return { ok: false, reason: 'rules.mirrored', mirrored };
  }

  return {
    ok: true,
    data: {
      seed: params.seed,
      theme: { id: params.theme.id, name: params.theme.name },
      core: { id: params.core.id, name: params.core.name, essence: params.core.essence },
      difficulty: { id: params.difficulty.id, name: params.difficulty.name, tolerance: params.difficulty.tolerance },
      title,
      premise,
      objective: { main, hidden: str(objective.hidden) },
      rules: { explicit, implicit, mutable },
      entities,
      clearCondition,
      cost,
      mechanism,
      checks,
      npcs,
      opening: str(raw.opening),
    },
  };
}

/**
 * 找出「直接取反」的规则对。
 *
 * 这是规则怪谈里最常见也最致命的写坏方式：把一条规则取反就当第二条。
 *   「必须在第三个孩子处停车」 vs 「禁止在第三个孩子处停车」
 * 两条同时遵守不可能，玩家立刻知道无解，恐怖感全部消失——它不构成谜题，
 * 只构成一个错误。
 *
 * 判据刻意保守（宁可漏报也不误报）：
 *   - 两条都抽掉情态词（必须/禁止/允许…）和标点后，剩下的主干高度相似
 *   - 且一条是肯定、一条是否定
 * 只在「主干几乎逐字相同」时判定，所以像
 *   「白天必须开门」/「听见广播后禁止开门」这种带不同条件限定的正常冲突不会误伤。
 */
export function findMirroredRules(rules) {
  const modal = /(必须|禁止|不得|不可|可以|允许|需要|应当|务必|严禁|不准|不要)/g;
  const filler = /(任何|所有|一切|都|均|也|还|并且|同时|的时候|情况|状态)/g;

  /** 抽出「主干」：去情态词、去虚词、去标点，只留动作与对象 */
  const norm = (s) =>
    String(s)
      .replace(modal, '')
      .replace(filler, '')
      .replace(/[，。、；：！？"'「」『』（）()【】\s]/g, '')
      .trim();

  const negatives = /(禁止|不得|不可|不准|严禁|不要)/;

  const pairs = [];
  const items = rules.map((text, i) => ({ text, i, stem: norm(text), neg: negatives.test(text) }));

  for (let a = 0; a < items.length; a++) {
    for (let b = a + 1; b < items.length; b++) {
      const A = items[a];
      const B = items[b];
      if (!A.stem || !B.stem) continue;

      // 判据一：主干几乎逐字相同（最明确的取反）
      const dist = editDistance(A.stem, B.stem);
      const base = Math.max(A.stem.length, B.stem.length);
      const similarity = base === 0 ? 1 : 1 - dist / base;

      /**
       * 判决 A：相似度极高就是镜像，不管极性。
       *
       * 这一条是补上来的——原来只认「必须 X / 禁止 X」这种极性相反的取反，
       * 结果漏掉了反义词成对的情况（实测真实输出）：
       *   「若旋转木马在第 3 个座位处停下，请立刻上车」
       *   「若旋转木马在第 3 个座位处停下，请立刻下车」
       * 相似度 0.917，但两条都没有否定词，极性相同，被旧的闸门整个跳过了。
       *
       * 0.85 是从真实样本定出来的：4 份产物里，
       * 正常副本任意两对规则的相似度都 < 0.80（好的副本最高 0.773，
       * 那对是「严禁进入」+「一旦进入严禁离开」，是有意义的陷阱不是镜像）；
       * 两个坏样本的分界分别是 0.917 和 0.957。中间留了余量。
       * 注意这条不看极性，所以阈值必须比下面那条更严。
       */
      if (similarity >= 0.85) {
        pairs.push({ a: A.i, b: B.i, similarity: Number(similarity.toFixed(2)), how: 'verbatim' });
        continue;
      }

      if (A.neg === B.neg) continue; // 极性相同且不逐字相同：不构成取反

      // 判据二：否定句的主干被肯定句「包住」。
      // 抓的是「一个具体、一个笼统」这种取反：
      //   「工牌必须挂在左胸」 vs 「工牌禁止挂在任何胸前位置」
      // 去掉「任何」后，后者的「工牌挂在胸前」是前者「工牌挂在左胸」的子串邻域，
      // 单看编辑距离只有 0.62，但语义上就是同一件事的取反。
      const longer = A.stem.length >= B.stem.length ? A.stem : B.stem;
      const shorter = A.stem.length >= B.stem.length ? B.stem : A.stem;
      const contained = shorter.length >= 3 && longer.includes(shorter);
      // 或者共享足够长的前缀（「工牌挂在」这类共同主语+动词）
      const commonPrefix = (() => {
        let k = 0;
        while (k < A.stem.length && k < B.stem.length && A.stem[k] === B.stem[k]) k++;
        return k;
      })();
      const prefixRatio = commonPrefix / Math.min(A.stem.length, B.stem.length);

      const isMirror = similarity >= 0.72 || contained || prefixRatio >= 0.6;
      if (isMirror) {
        pairs.push({
          a: A.i,
          b: B.i,
          similarity: Number(similarity.toFixed(2)),
          how: contained ? 'contained' : prefixRatio >= 0.6 ? 'prefix' : 'similar',
        });
      }
    }
  }
  return pairs;
}

/** Levenshtein 距离（两行滚动数组，规则文本很短，不用优化） */
function editDistance(x, y) {
  const m = x.length;
  const n = y.length;
  if (m === 0) return n;
  if (n === 0) return m;
  let prev = new Array(n + 1);
  let curr = new Array(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;
  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    for (let j = 1; j <= n; j++) {
      const cost = x[i - 1] === y[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    [prev, curr] = [curr, prev];
  }
  return prev[n];
}

/** 导出成可复制的 Markdown（前端「复制」按钮用同一份逻辑） */
export function toMarkdown(data) {
  const lines = [
    `# ${data.title}`,
    '',
    `> ${data.difficulty.name} ｜ ${data.theme.name} ｜ 内核：${data.core.name} ｜ 种子：\`${data.seed}\``,
    '',
    '## 背景',
    data.premise,
    '',
    '## 任务',
    `- **主线**：${data.objective.main}`,
    data.objective.hidden ? `- **隐藏**：${data.objective.hidden}` : '',
    '',
    '## 规则',
    '### 明示规则',
    ...data.rules.explicit.map((r, i) => `${i + 1}. ${r}`),
    '',
    '### 隐性规则',
    ...data.rules.implicit.map((r, i) => `${i + 1}. ${r}`),
    '',
    '### 可变规则',
    data.rules.mutable,
    '',
    '## 诡异实体',
    ...data.entities.map((e) => `### ${e.name}\n- **形态**：${e.form}\n- **行为**：${e.behavior}\n- **破绽**：${e.tell}`),
    '',
    '## 通关与代价',
    `- **通关条件**：${data.clearCondition}`,
    `- **必须付出**：${data.cost}`,
    '',
    '## 独特机制',
    data.mechanism,
  ];
  if (data.checks.length) {
    lines.push('', '## 检定');
    for (const c of data.checks) lines.push(`- **${c.name}**（DC ${c.dc}）：失败 → ${c.fail || '未说明'}`);
  }
  if (data.npcs.length) {
    lines.push('', '## NPC');
    for (const n of data.npcs) {
      lines.push(`### ${n.name}（${n.identity}）`);
      if (n.knows) lines.push(`- 知道：${n.knows}`);
      if (n.lie) lines.push(`- 会骗你：${n.lie}`);
    }
  }
  if (data.opening) lines.push('', '## 开场', data.opening);
  return lines.filter((l) => l !== undefined).join('\n');
}

export { rollParams };
