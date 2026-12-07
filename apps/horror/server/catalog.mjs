/**
 * catalog.mjs —— 恐怖副本的题材 / 恐怖内核 / 难度目录。
 *
 * 这份目录是「可复现生成」的骨料：同一个 seed 一定抽出同一组参数，
 * 抽出来的参数再交给模型写成完整副本。所以参数表本身必须是确定性数据，
 * 不能从模型现编——否则 seed 复现就成了一句空话。
 */

/** 题材：地点 + 时代 + 天然自带的规则场 */
export const THEMES = [
  { id: 'hospital', name: '深夜病院', scene: '停诊十年的住院部，夜里仍有输液泵在响', hook: '病历上的名字在变' },
  { id: 'school', name: '旧校舍', scene: '合并后废弃的教学楼，晚自习的下课铃每天准时响', hook: '黑板上的值日生名字每天多一个' },
  { id: 'metro', name: '末班地铁', scene: '只在凌晨 3:17 出现的一列车，报站名从没在图上见过', hook: '车厢人数比上车时多' },
  { id: 'village', name: '山村', scene: '海拔一千米的自然村，年轻人全走光但祠堂天天点灯', hook: '狗在夜里叫却不见狗' },
  { id: 'deepstation', name: '深海观测站', scene: '海面下八百米的退役观测站，广播每天播一遍潮汐', hook: '窗外的鱼群排成人形' },
  { id: 'oldflat', name: '老居民楼', scene: '待拆迁的六层筒子楼，只剩七户不肯搬', hook: '六层楼却有第七层的脚步声' },
  { id: 'park', name: '废弃游乐场', scene: '停业十九年的游乐场，摩天轮在无风的夜里缓慢转动', hook: '旋转木马走到第三个孩子就停' },
  { id: 'mall', name: '地下商场', scene: '地下一层到四层，打烊后保安巡楼只巡到三层', hook: '扶梯提示音数到四就不说话了' },
  { id: 'hotel', name: '公路旅馆', scene: '国道边的夫妻旅馆，登记簿上住客名字反复出现', hook: '房间号从 2 开始没 1' },
  { id: 'archive', name: '档案库房', scene: '市级档案馆的负二层，温湿度记录有十一年是手抄的', hook: '抽查的卷宗第二天回到原位' },
];

/** 恐怖内核：决定了规则的「为什么」，也决定代价的形状 */
export const CORES = [
  { id: 'observe', name: '观测者诅咒', essence: '被看见才算存在，被记录就会被追讨' },
  { id: 'substitute', name: '替代与顶替', essence: '每一个进来的人都在替一个走不出去的人活' },
  { id: 'memory', name: '记忆篡改', essence: '你记住的版本是被允许的那个版本' },
  { id: 'loop', name: '时间回卷', essence: '事件在重演，但每次重演的容错更小' },
  { id: 'contagion', name: '寄生同化', essence: '同化的过程是舒适的，察觉本身就是症状' },
  { id: 'spatial', name: '空间折叠', essence: '走对的路不一定到达，走错的路一定有代价' },
  { id: 'hysteria', name: '群体癔症', essence: '规则由多数的相信维持，少数人的正确是危险' },
  { id: 'retribution', name: '因果追讨', essence: '代价早就谈好了，只是账单现在才送来' },
];

/** 难度：直接约束规则的严苛度与容错次数 */
export const DIFFICULTIES = [
  { id: 'E', name: 'E 级 · 浅层', tone: '异常可见，容错三次', tolerance: 3 },
  { id: 'D', name: 'D 级 · 异常', tone: '异常需辨识，容错两次', tolerance: 2 },
  { id: 'C', name: 'C 级 · 结构性', tone: '规则之间互相牵制，容错一次', tolerance: 1 },
  { id: 'B', name: 'B 级 · 隐性', tone: '隐性规则决定生死，容错一次且代价不可逆', tolerance: 1 },
  { id: 'A', name: 'A 级 · 剥夺', tone: '开局即剥夺一项常规能力（语言 / 方向感 / 时间感）', tolerance: 1 },
  { id: 'S', name: 'S 级 · 不可解', tone: '存在无解分支，通关必须接受不可挽回的损失', tolerance: 0 },
];

/* ------------------------------------------------------------ 种子随机数 */

/** 字符串 → 32 位种子（FNV-1a），空串用时间 */
export function hashSeed(input) {
  const text = String(input ?? '').trim();
  if (!text) return (Date.now() ^ (Math.random() * 0x100000000)) >>> 0;
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/** mulberry32：确定性 PRNG，同种子同序列 */
export function makeRng(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function pick(list, rng) {
  return list[Math.floor(rng() * list.length) % list.length];
}

/**
 * 按 seed 抽一组参数。传了 themeId / coreId / difficultyId 就优先用传的，
 * 没传的那几项才由 rng 决定——这样「锁题材、随机其它」也能复现。
 *
 * 注意：三个 pick 都无条件调用，消耗的 rng 次数恒定。
 * 否则「锁了题材」会让后面的内核/难度顺移到别的值，同一个 seed 换个锁法就变一副副本，
 * 用户会以为复现坏了。
 */
export function rollParams({ seed, themeId, coreId, difficultyId }) {
  const finalSeed = String(seed ?? '').trim() || String(hashSeed(''));
  const rng = makeRng(hashSeed(finalSeed));
  const themeRoll = pick(THEMES, rng);
  const coreRoll = pick(CORES, rng);
  const difficultyRoll = pick(DIFFICULTIES, rng);
  const theme = THEMES.find((t) => t.id === themeId) || themeRoll;
  const core = CORES.find((c) => c.id === coreId) || coreRoll;
  const difficulty = DIFFICULTIES.find((d) => d.id === difficultyId) || difficultyRoll;
  return { seed: finalSeed, theme, core, difficulty };
}
