import { z } from "zod";
import { parseAiJson, saiosRpc } from "../../saios-api";
import {
  getColorResource,
  HANDRAW_STYLES,
  NATURAL_COLOR_ID,
} from "../toolkit/handraw/handraw-resources";

export type SocialPlatformView = "xhs" | "wechat";

export type SocialCardThemeId =
  | "cream-journal"
  | "sketch-note"
  | "editorial"
  | "apple-memo"
  | "warm-paper"
  | "dark-tech";

export type SocialCardLayoutMode =
  | "text-only"
  | "top-image"
  | "bottom-image"
  | "full-bleed";

export type SocialCardKind = "xhs-cover" | "xhs-card" | "wechat-cover" | "wechat-inline";

export interface SocialCardItem {
  id: string;
  kind: SocialCardKind;
  badge: string;
  title: string;
  subtitle: string;
  bullets: string[];
  highlight: string;
  footer: string;
  layoutMode: SocialCardLayoutMode;
  /** 本卡专属插画意象描述（用于一键按当前 Handraw 风格生无字插画） */
  sceneHint: string;
  /** 贴入本卡的图片路径（本地上传 / 生图历史 / Handraw AI 生成结果） */
  imagePath: string | null;
  /** 若由本卡触发 AI 插画生成，记录 jobId 便于追踪 */
  imageJobId?: string | null;
}

export interface SocialTitleCandidate {
  angle: "痛点" | "数字" | "反常识" | "干货";
  text: string;
}

export interface SocialPublishPlan {
  sourceText: string;
  themeId: SocialCardThemeId;
  handrawStyleId: string;
  handrawLayoutId: string;
  handrawColorId: string;
  xhsTitleOptions: SocialTitleCandidate[];
  xhsTitle: string;
  xhsCaption: string;
  xhsTags: string[];
  xhsCards: SocialCardItem[];
  wechatTitle: string;
  wechatDigest: string;
  wechatBodyMd: string;
  wechatCover: SocialCardItem;
  wechatInlineCards: SocialCardItem[];
  /** 生成来源标记，向用户诚实说明是 AI 拆稿还是本地规则兜底 */
  planOrigin: "ai" | "local" | "manual";
  updatedAt: number;
}

export interface SocialThemeSpec {
  id: SocialCardThemeId;
  name: string;
  desc: string;
  bg: string;
  paper: string;
  ink: string;
  muted: string;
  accent: string;
  accentSoft: string;
  border: string;
  pattern: "dots" | "grid" | "lines" | "frame" | "none";
  dark?: boolean;
}

export const SOCIAL_CARD_THEMES: SocialThemeSpec[] = [
  {
    id: "cream-journal",
    name: "奶油手账",
    desc: "小红书高赞暖奶油纸感，柔和醒目",
    bg: "#F8F3E8",
    paper: "#FFFDF8",
    ink: "#231F1A",
    muted: "#6F6457",
    accent: "#D96B43",
    accentSoft: "#FCE8DF",
    border: "#E8DCC7",
    pattern: "dots",
  },
  {
    id: "sketch-note",
    name: "手绘笔记",
    desc: "手绘线框 + 荧光高亮，适合干货拆解",
    bg: "#F4F6F0",
    paper: "#FFFFFF",
    ink: "#1E2520",
    muted: "#5A6860",
    accent: "#2E7D5B",
    accentSoft: "#DCF2E8",
    border: "#C9D8CF",
    pattern: "grid",
  },
  {
    id: "editorial",
    name: "极简杂志",
    desc: "黑白克制高级感，重点一色点亮",
    bg: "#F5F5F4",
    paper: "#FFFFFF",
    ink: "#141414",
    muted: "#666666",
    accent: "#1D4ED8",
    accentSoft: "#DBEAFE",
    border: "#E2E2DF",
    pattern: "frame",
  },
  {
    id: "apple-memo",
    name: "备忘录风",
    desc: "天然亲和、小红书高收藏文字卡片",
    bg: "#FCFBF7",
    paper: "#FFFFFF",
    ink: "#1F1D18",
    muted: "#767164",
    accent: "#D99B00",
    accentSoft: "#FEF3C7",
    border: "#EFEBD9",
    pattern: "lines",
  },
  {
    id: "warm-paper",
    name: "暖纸干货",
    desc: "书页质感，长段落与公众号信息卡友好",
    bg: "#EFE8DC",
    paper: "#FAF6EE",
    ink: "#2B2118",
    muted: "#705D4B",
    accent: "#A84A28",
    accentSoft: "#F6E2D8",
    border: "#DFD3BF",
    pattern: "frame",
  },
  {
    id: "dark-tech",
    name: "暗黑极客",
    desc: "深色质感，适合 AI / 工具 / 开发实测",
    bg: "#0F1420",
    paper: "#171F31",
    ink: "#F4F7FF",
    muted: "#9AA9C7",
    accent: "#5AA9FF",
    accentSoft: "#1E3354",
    border: "#2B3955",
    pattern: "dots",
    dark: true,
  },
];

export const DEFAULT_HANDRAW_STYLE_ID =
  HANDRAW_STYLES.find((s) => s.reference.includes("小红书奶油手绘"))?.id ??
  HANDRAW_STYLES[0]?.id ??
  "";

export const DEFAULT_HANDRAW_LAYOUT_ID = "SC-001";

const COLOR_CATEGORY_HEX: Record<string, { accent: string; soft: string }> = {
  经典蓝系: { accent: "#2563EB", soft: "#DBEAFE" },
  自然绿系: { accent: "#2E7D5B", soft: "#DCF2E8" },
  温暖大地: { accent: "#B4532A", soft: "#FBE5D8" },
  活力暖色: { accent: "#D96B27", soft: "#FDEBD2" },
  温柔粉紫: { accent: "#A8558F", soft: "#F8E3F2" },
  复古红棕: { accent: "#9F353A", soft: "#F9DFE1" },
  高级灰调: { accent: "#475569", soft: "#E2E8F0" },
  清新青蓝: { accent: "#0F766E", soft: "#CCFBF1" },
};

const COLOR_KEYWORD_HEX: Array<[RegExp, { accent: string; soft: string }]> = [
  [/克莱因|普鲁士|钴蓝|群青|青花|矢车菊|靛|蓝/i, { accent: "#2255C8", soft: "#DCE7FD" }],
  [/鼠尾草|抹茶|橄榄|祖母绿|松石|森|竹|绿/i, { accent: "#2E7D5B", soft: "#DCF2E8" }],
  [/陶土|焦糖|琥珀|暖橙|橘|杏|赤陶|南瓜|砖/i, { accent: "#C85A2B", soft: "#FCE5D9" }],
  [/芥末|姜黄|向日葵|柠檬|金|黄/i, { accent: "#C68B00", soft: "#FEF3C7" }],
  [/莫兰迪粉|烟粉|樱花|玫瑰|丁香|薰衣草|紫|粉/i, { accent: "#A64B8A", soft: "#F7E2F0" }],
  [/酒红|勃艮第|朱砂|珊瑚|红/i, { accent: "#B8323A", soft: "#FADFE1" }],
  [/青|薄荷|湖水|蒂芙尼/i, { accent: "#0E7C7B", soft: "#D2F4F2" }],
  [/炭|墨|燕麦|奶茶|米|咖|棕/i, { accent: "#6B5240", soft: "#EFE6DC" }],
];

export function resolveHandrawAccentColor(
  colorId: string,
  fallbackTheme: SocialThemeSpec,
): { accent: string; accentSoft: string } {
  if (!colorId || colorId === NATURAL_COLOR_ID) {
    return { accent: fallbackTheme.accent, accentSoft: fallbackTheme.accentSoft };
  }
  const color = getColorResource(colorId);
  if (!color) {
    return { accent: fallbackTheme.accent, accentSoft: fallbackTheme.accentSoft };
  }
  const byCategory = COLOR_CATEGORY_HEX[color.category];
  if (byCategory) {
    return {
      accent: byCategory.accent,
      accentSoft: fallbackTheme.dark ? fallbackTheme.accentSoft : byCategory.soft,
    };
  }
  const hay = `${color.zhName} ${color.enName} ${color.category}`;
  for (const [re, pair] of COLOR_KEYWORD_HEX) {
    if (re.test(hay)) {
      return {
        accent: pair.accent,
        accentSoft: fallbackTheme.dark ? fallbackTheme.accentSoft : pair.soft,
      };
    }
  }
  return { accent: fallbackTheme.accent, accentSoft: fallbackTheme.accentSoft };
}

export function getSocialTheme(themeId: SocialCardThemeId): SocialThemeSpec {
  return SOCIAL_CARD_THEMES.find((t) => t.id === themeId) ?? SOCIAL_CARD_THEMES[0];
}

function clampText(raw: string, maxChars: number): string {
  const clean = raw.replace(/\s+/g, " ").trim();
  if (clean.length <= maxChars) return clean;
  return `${clean.slice(0, Math.max(1, maxChars - 1)).trim()}…`;
}

function splitParagraphs(raw: string): string[] {
  const normalized = raw.replace(/\r\n/g, "\n").trim();
  if (!normalized) return [];
  if (/\n-{3,}\n/.test(normalized)) {
    return normalized
      .split(/\n-{3,}\n/)
      .map((s) => s.trim())
      .filter(Boolean);
  }
  const blocks = normalized
    .split(/\n{2,}/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (blocks.length >= 2) return blocks;
  const lines = normalized
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean);
  if (lines.length >= 3) return lines;
  return normalized
    .split(/(?<=[。！？!?])\s*/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function extractBulletsFromBlock(block: string): { heading: string; bullets: string[]; highlight: string } {
  const lines = block
    .split("\n")
    .map((l) => l.replace(/^#+\s*/, "").replace(/^[-*•\d.]+\s*/, "").trim())
    .filter(Boolean);
  if (lines.length === 0) {
    return { heading: "核心要点", bullets: ["补充这一页的关键观点"], highlight: "" };
  }
  if (lines.length === 1) {
    const sentences = lines[0]
      .split(/(?<=[。！？；;!?])/)
      .map((s) => s.trim())
      .filter(Boolean);
    const heading = clampText(sentences[0]?.replace(/[。！？；;!?]$/, "") || lines[0], 16);
    const bullets = (sentences.length > 1 ? sentences.slice(1) : sentences)
      .slice(0, 4)
      .map((s) => clampText(s, 58));
    const highlight = sentences.length > 2 ? clampText(sentences[sentences.length - 1], 42) : "";
    return { heading, bullets, highlight };
  }
  const heading = clampText(lines[0], 16);
  const rest = lines.slice(1).map((l) => clampText(l, 58));
  const bullets = rest.slice(0, 4);
  const highlight = rest.length > 4 ? clampText(rest[4], 42) : "";
  return { heading, bullets, highlight };
}

function extractTagsFromText(text: string): string[] {
  const explicit = [...text.matchAll(/#([\u4e00-\u9fa5A-Za-z0-9_-]{2,14})/g)].map((m) => m[1]);
  const seeds = [
    [/AI|大模型|Agent|提示词|Claude|DeepSeek/i, "AI效率工具"],
    [/小红书|公众号|图文|排版|自媒体|涨粉/i, "自媒体干货"],
    [/工作流|效率|复盘|方法论|SOP/i, "工作流提效"],
    [/产品|设计|体验|重构|用户/i, "产品思考"],
    [/代码|开发|工程|Rust|前端|架构/i, "独立开发"],
    [/笔记|学习|成长|认知|读书/i, "个人成长"],
  ] as const;
  const matched: string[] = [...explicit];
  for (const [re, tag] of seeds) {
    if (re.test(text) && !matched.includes(tag)) matched.push(tag);
  }
  for (const fallback of ["干货分享", "实用方法", "效率提升", "今日复盘"]) {
    if (matched.length >= 6) break;
    if (!matched.includes(fallback)) matched.push(fallback);
  }
  return matched.slice(0, 8);
}

/**
 * 确定性本地拆稿引擎：无需联网也能把任意一段长文字立刻拆成
 * 「小红书 3 备选标题 + 封面 + 3~6 张卡片 + 文案标签」和「公众号封面 + 正文贴图 + 排版文章」。
 */
export function buildLocalSocialPublishPlan(
  sourceText: string,
  options?: {
    themeId?: SocialCardThemeId;
    handrawStyleId?: string;
    handrawLayoutId?: string;
    handrawColorId?: string;
  },
): SocialPublishPlan {
  const cleanSource = sourceText.trim();
  const blocks = splitParagraphs(cleanSource);
  const firstSentence =
    blocks[0]?.split(/[。\n！？!?]/).find((s) => s.trim().length > 2)?.trim() ||
    "把想法变成能直接发出去的图文";
  const coreTopic = clampText(firstSentence.replace(/^#+\s*/, ""), 14);
  const cardCount = Math.max(2, Math.min(5, blocks.length));

  const xhsTitleOptions: SocialTitleCandidate[] = [
    { angle: "痛点", text: clampText(`别再乱折腾！${coreTopic}`, 20) },
    { angle: "数字", text: clampText(`${cardCount}张图讲清：${coreTopic}`, 20) },
    { angle: "反常识", text: clampText(`原来这样做才对：${coreTopic}`, 20) },
  ];

  const coverTitle = clampText(coreTopic, 14);
  const coverSub = clampText(
    blocks[1]?.split(/[。\n]/)[0] || `一文拆透 ${cardCount} 个关键步骤，看完直接能用`,
    26,
  );

  const xhsCover: SocialCardItem = {
    id: "xhs-cover",
    kind: "xhs-cover",
    badge: "干货收藏",
    title: coverTitle,
    subtitle: coverSub,
    bullets: blocks.slice(0, 3).map((b) => clampText(b.replace(/^#+\s*/, ""), 24)),
    highlight: `共 ${cardCount + 1} 张 · 建议先收藏再看`,
    footer: "云章图文 · 滑动看拆解 →",
    layoutMode: "top-image",
    sceneHint: `围绕「${coverTitle}」创作一张清爽吸睛的手绘主题插画，构图留白充足，不含任何文字`,
    imagePath: null,
  };

  // 将所有段落合并分配到 2~5 张内容卡中
  const contentBlocks = blocks.length > 1 ? blocks : [cleanSource || "输入你的长文字或想法"];
  const chunkSize = Math.max(1, Math.ceil(contentBlocks.length / cardCount));
  const xhsBodyCards: SocialCardItem[] = [];
  for (let i = 0; i < contentBlocks.length && xhsBodyCards.length < 6; i += chunkSize) {
    const slice = contentBlocks.slice(i, i + chunkSize).join("\n");
    const { heading, bullets, highlight } = extractBulletsFromBlock(slice);
    const idx = xhsBodyCards.length + 1;
    xhsBodyCards.push({
      id: `xhs-card-${idx}`,
      kind: "xhs-card",
      badge: `PART ${String(idx).padStart(2, "0")}`,
      title: heading,
      subtitle: "",
      bullets,
      highlight,
      footer: `${String(idx + 1).padStart(2, "0")} / ${String(Math.min(6, Math.ceil(contentBlocks.length / chunkSize)) + 1).padStart(2, "0")}`,
      layoutMode: idx === 1 ? "bottom-image" : "text-only",
      sceneHint: `为「${heading}」绘制简洁手绘概念小插图，主体突出、背景干净、不含文字`,
      imagePath: null,
    });
  }

  const tags = extractTagsFromText(cleanSource);
  const xhsCaption = [
    `今天把「${coreTopic}」整理成了 ${xhsBodyCards.length + 1} 张清晰图文卡片，手机上划完就能直接用 👇`,
    "",
    ...xhsBodyCards.map((c, idx) => `📌 ${idx + 1}. ${c.title}：${c.bullets[0] ?? ""}`),
    "",
    "你平时在这一步最常卡在哪里？欢迎评论区聊聊，我可以继续补一版拆解～",
  ].join("\n");

  const wechatTitle = clampText(firstSentence.replace(/^#+\s*/, ""), 30);
  const wechatDigest = clampText(
    xhsBodyCards.map((c) => c.title).join("；") || coverSub,
    110,
  );

  const wechatCover: SocialCardItem = {
    id: "wechat-cover",
    kind: "wechat-cover",
    badge: "深度拆解",
    title: clampText(coreTopic, 14),
    subtitle: clampText(coverSub, 24),
    bullets: [],
    highlight: "",
    footer: "",
    layoutMode: "text-only",
    sceneHint: `公众号横版头条封面插画，主题「${coreTopic}」，视觉焦点集中在画面中央正方形区域，留白干净、不含文字`,
    imagePath: null,
  };

  const wechatInlineCards: SocialCardItem[] = xhsBodyCards.slice(0, 3).map((c, idx) => ({
    ...c,
    id: `wechat-inline-${idx + 1}`,
    kind: "wechat-inline",
    badge: `图 ${idx + 1} · 核心结构`,
    footer: `公众号配图 0${idx + 1}`,
    layoutMode: "text-only",
  }));

  const wechatBodyMd = [
    `# ${wechatTitle}`,
    "",
    `> ${wechatDigest}`,
    "",
    ...xhsBodyCards.flatMap((c, idx) => [
      `## ${idx + 1}. ${c.title}`,
      "",
      ...c.bullets.map((b) => `- ${b}`),
      ...(c.highlight ? ["", `> **关键结论**：${c.highlight}`] : []),
      ...(idx < wechatInlineCards.length ? ["", `*[此处插入：公众号配图 ${idx + 1} — ${c.title}]*`] : []),
      "",
    ]),
    "---",
    "",
    "如果这篇整理对你有帮助，欢迎点个「在看」或转发给同样需要的朋友。",
  ].join("\n");

  return {
    sourceText: cleanSource,
    themeId: options?.themeId ?? "cream-journal",
    handrawStyleId: options?.handrawStyleId ?? DEFAULT_HANDRAW_STYLE_ID,
    handrawLayoutId: options?.handrawLayoutId ?? DEFAULT_HANDRAW_LAYOUT_ID,
    handrawColorId: options?.handrawColorId ?? NATURAL_COLOR_ID,
    xhsTitleOptions,
    xhsTitle: xhsTitleOptions[0].text,
    xhsCaption,
    xhsTags: tags,
    xhsCards: [xhsCover, ...xhsBodyCards],
    wechatTitle,
    wechatDigest,
    wechatBodyMd,
    wechatCover,
    wechatInlineCards,
    planOrigin: "local",
    updatedAt: Date.now(),
  };
}

const aiCardSchema = z.object({
  badge: z.string().optional(),
  title: z.string().min(1),
  subtitle: z.string().optional(),
  bullets: z.array(z.string()).default([]),
  highlight: z.string().optional(),
  sceneHint: z.string().optional(),
});

const aiSocialPlanSchema = z.object({
  xhsTitleOptions: z
    .array(
      z.object({
        angle: z.string().optional(),
        text: z.string().min(1),
      }),
    )
    .min(1),
  xhsCaption: z.string().min(1),
  xhsTags: z.array(z.string()).default([]),
  xhsCover: aiCardSchema,
  xhsBodyCards: z.array(aiCardSchema).min(1).max(8),
  wechatTitle: z.string().min(1),
  wechatDigest: z.string().optional(),
  wechatBodyMd: z.string().optional(),
});

function normalizeAngle(raw?: string): SocialTitleCandidate["angle"] {
  if (raw?.includes("数")) return "数字";
  if (raw?.includes("反")) return "反常识";
  if (raw?.includes("干")) return "干货";
  return "痛点";
}

export function parseSocialPublishAiResponse(
  raw: unknown,
  sourceText: string,
  options?: {
    themeId?: SocialCardThemeId;
    handrawStyleId?: string;
    handrawLayoutId?: string;
    handrawColorId?: string;
  },
): SocialPublishPlan {
  const parsed = aiSocialPlanSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error("模型返回的拆稿 JSON 缺少必要字段");
  }
  const d = parsed.data;
  const fallback = buildLocalSocialPublishPlan(sourceText, options);

  const xhsTitleOptions: SocialTitleCandidate[] = d.xhsTitleOptions.slice(0, 4).map((item) => ({
    angle: normalizeAngle(item.angle),
    text: clampText(item.text, 20),
  }));

  const totalCount = d.xhsBodyCards.length + 1;
  const xhsCover: SocialCardItem = {
    id: "xhs-cover",
    kind: "xhs-cover",
    badge: clampText(d.xhsCover.badge || "干货收藏", 10),
    title: clampText(d.xhsCover.title, 15),
    subtitle: clampText(d.xhsCover.subtitle || "", 28),
    bullets: d.xhsCover.bullets.slice(0, 3).map((b) => clampText(b, 26)),
    highlight: clampText(d.xhsCover.highlight || `共 ${totalCount} 张 · 建议收藏`, 28),
    footer: "向左滑动查看拆解 →",
    layoutMode: "top-image",
    sceneHint:
      d.xhsCover.sceneHint?.trim() ||
      `围绕「${d.xhsCover.title}」创作手绘氛围插画，构图简洁留白多，不含文字`,
    imagePath: null,
  };

  const xhsBodyCards: SocialCardItem[] = d.xhsBodyCards.slice(0, 7).map((c, idx) => ({
    id: `xhs-card-${idx + 1}`,
    kind: "xhs-card",
    badge: clampText(c.badge || `PART ${String(idx + 1).padStart(2, "0")}`, 12),
    title: clampText(c.title, 18),
    subtitle: clampText(c.subtitle || "", 32),
    bullets: c.bullets.slice(0, 5).map((b) => clampText(b, 64)),
    highlight: clampText(c.highlight || "", 46),
    footer: `${String(idx + 2).padStart(2, "0")} / ${String(totalCount).padStart(2, "0")}`,
    layoutMode: idx === 0 ? "bottom-image" : "text-only",
    sceneHint:
      c.sceneHint?.trim() ||
      `表现「${c.title}」的极简手绘概念插图，干净背景，不含任何文字`,
    imagePath: null,
  }));

  const xhsTags = (d.xhsTags.length ? d.xhsTags : fallback.xhsTags)
    .map((t) => t.replace(/^#+/, "").trim())
    .filter(Boolean)
    .slice(0, 8);

  const wechatTitle = clampText(d.wechatTitle, 32);
  const wechatDigest = clampText(d.wechatDigest || fallback.wechatDigest, 120);

  const wechatCover: SocialCardItem = {
    id: "wechat-cover",
    kind: "wechat-cover",
    badge: clampText(d.xhsCover.badge || "深度拆解", 10),
    title: clampText(d.xhsCover.title, 14),
    subtitle: clampText(d.xhsCover.subtitle || wechatDigest, 24),
    bullets: [],
    highlight: "",
    footer: "",
    layoutMode: "text-only",
    sceneHint:
      d.xhsCover.sceneHint?.trim() ||
      `公众号 2.35:1 横版头条封面手绘插画，核心主体居中在正方形区域，不含文字`,
    imagePath: null,
  };

  const wechatInlineCards: SocialCardItem[] = xhsBodyCards.slice(0, 3).map((c, idx) => ({
    ...c,
    id: `wechat-inline-${idx + 1}`,
    kind: "wechat-inline",
    badge: `图 ${idx + 1} · ${c.title.slice(0, 8)}`,
    footer: `公众号信息卡 0${idx + 1}`,
    layoutMode: "text-only",
  }));

  const wechatBodyMd =
    d.wechatBodyMd && d.wechatBodyMd.trim().length > 40
      ? d.wechatBodyMd.trim()
      : fallback.wechatBodyMd;

  return {
    sourceText: sourceText.trim(),
    themeId: options?.themeId ?? "cream-journal",
    handrawStyleId: options?.handrawStyleId ?? DEFAULT_HANDRAW_STYLE_ID,
    handrawLayoutId: options?.handrawLayoutId ?? DEFAULT_HANDRAW_LAYOUT_ID,
    handrawColorId: options?.handrawColorId ?? NATURAL_COLOR_ID,
    xhsTitleOptions,
    xhsTitle: xhsTitleOptions[0].text,
    xhsCaption: d.xhsCaption.trim(),
    xhsTags,
    xhsCards: [xhsCover, ...xhsBodyCards],
    wechatTitle,
    wechatDigest,
    wechatBodyMd,
    wechatCover,
    wechatInlineCards,
    planOrigin: "ai",
    updatedAt: Date.now(),
  };
}

/**
 * 调用已配置文本模型把任意长文字智能拆成「小红书 + 公众号」双平台发稿方案。
 */
export async function planSocialPublishFromLongText(
  sourceText: string,
  options?: {
    themeId?: SocialCardThemeId;
    handrawStyleId?: string;
    handrawLayoutId?: string;
    handrawColorId?: string;
  },
): Promise<{ plan: SocialPublishPlan; warning?: string }> {
  const trimmed = sourceText.trim();
  if (!trimmed) {
    throw new Error("请先贴入一段文字或想法");
  }
  const system = `你是顶级小红书与微信公众号图文编辑。用户会发给你一段零散或较长的中文文字，请把它一次性拆成「小红书 3:4 套图 + 文案」和「微信公众号封面 + 排版文章」，严格只输出 JSON 对象，不要输出任何额外说明或代码块以外文字。
JSON 结构：
{
  "xhsTitleOptions": [
    {"angle":"痛点","text":"不超过20字高点击标题"},
    {"angle":"数字","text":"不超过20字数字清单标题"},
    {"angle":"反常识","text":"不超过20字反常识观点标题"}
  ],
  "xhsCaption": "小红书正文描述，短段落、克制emoji、结尾带一句互动提问，120-350字",
  "xhsTags": ["标签1","标签2","标签3","标签4","标签5","标签6"],
  "xhsCover": {
    "badge": "4字角标如干货实测",
    "title": "封面超大主标题，严格8-14字",
    "subtitle": "封面副标题，10-22字",
    "bullets": ["封面亮点1","封面亮点2"],
    "highlight": "底部引导短句",
    "sceneHint": "纯画面描述（给手绘生图用，严禁包含任何文字/字母/Logo）"
  },
  "xhsBodyCards": [
    {
      "badge": "PART 01",
      "title": "单张卡片标题，6-14字",
      "subtitle": "一句话小副标（可空）",
      "bullets": ["清晰短要点1（25-48字）","清晰短要点2","清晰短要点3"],
      "highlight": "本卡一句金句或避坑提醒（25字内）",
      "sceneHint": "适合本卡的无字手绘小插图画面描述"
    }
  ],
  "wechatTitle": "微信公众号主标题，15-30字",
  "wechatDigest": "公众号摘要框文案，40-100字",
  "wechatBodyMd": "适合微信公众号阅读的 Markdown 正文（含 ## 小标题、> 引用金句、无序列表，以及在合适段落插入 *[此处插入：公众号配图 1]* 占位提示）"
}
要求：xhsBodyCards 拆 3 到 5 张最易读；每张卡信息密度适中绝不堆砌大段文字；保留用户原文真实观点与事实，禁止胡编数据。`;

  try {
    const res = await saiosRpc<{ content: string }>("chat_complete_v2", {
      messages: [
        { role: "system", content: system },
        { role: "user", content: trimmed.slice(0, 8000) },
      ],
      maxTokens: 3200,
      temperature: 0.4,
    });
    const raw = parseAiJson<unknown>(res.content);
    return { plan: parseSocialPublishAiResponse(raw, trimmed, options) };
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    return {
      plan: buildLocalSocialPublishPlan(trimmed, options),
      warning: `AI 拆稿未返回标准结构（${reason}），已自动用本地规则先拆出初稿，你可以直接编辑或重试 AI 拆稿。`,
    };
  }
}

export function formatXhsCopyText(plan: SocialPublishPlan): string {
  const tagsLine = plan.xhsTags
    .map((t) => `#${t.replace(/^#+/, "")}`)
    .join(" ");
  return [
    `【标题】`,
    plan.xhsTitle,
    "",
    `【正文】`,
    plan.xhsCaption,
    "",
    tagsLine,
  ]
    .join("\n")
    .trim();
}

export function formatWechatMarkdown(plan: SocialPublishPlan): string {
  return [
    `<!-- 公众号标题：${plan.wechatTitle} -->`,
    `<!-- 公众号摘要：${plan.wechatDigest} -->`,
    "",
    plan.wechatBodyMd.trim(),
  ].join("\n");
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function inlineMdToHtml(raw: string, accent: string): string {
  let out = escapeHtml(raw);
  out = out.replace(
    /\*\*([^*]+)\*\*/g,
    `<strong style="color:${accent};font-weight:700;">$1</strong>`,
  );
  out = out.replace(
    /`([^`]+)`/g,
    `<code style="background:#f3f4f6;color:#111827;padding:2px 6px;border-radius:4px;font-size:13px;font-family:Consolas,monospace;">$1</code>`,
  );
  out = out.replace(
    /\*([^*]+)\*/g,
    `<em style="color:#6b7280;font-style:normal;">$1</em>`,
  );
  return out;
}

/**
 * 将 Markdown 编译为微信公众号编辑器可直接粘贴的内联样式富文本 HTML（参考 doocs/md 机制）。
 * 不含 <style> / <script>，全部使用内联 style，贴进微信公众平台草稿箱样式不丢失。
 */
export function renderWechatInlineHtml(
  md: string,
  accent = "#D96B43",
): string {
  const lines = md.replace(/\r\n/g, "\n").split("\n");
  const blocks: string[] = [];
  let listItems: string[] = [];

  const flushList = () => {
    if (listItems.length === 0) return;
    blocks.push(
      `<ul style="margin:12px 0 18px 0;padding-left:20px;color:#2c2c2c;font-size:15px;line-height:1.85;">${listItems.join("")}</ul>`,
    );
    listItems = [];
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      flushList();
      continue;
    }
    if (/^---+$/.test(line)) {
      flushList();
      blocks.push(
        `<hr style="border:none;border-top:1px solid #e5e7eb;margin:24px 0;" />`,
      );
      continue;
    }
    const h1 = line.match(/^#\s+(.+)$/);
    if (h1) {
      flushList();
      blocks.push(
        `<h1 style="margin:8px 0 18px 0;font-size:21px;font-weight:700;color:#1a1a1a;line-height:1.45;letter-spacing:0.3px;">${inlineMdToHtml(h1[1], accent)}</h1>`,
      );
      continue;
    }
    const h2 = line.match(/^##\s+(.+)$/);
    if (h2) {
      flushList();
      blocks.push(
        `<h2 style="margin:26px 0 12px 0;padding-left:10px;border-left:4px solid ${accent};font-size:17px;font-weight:700;color:#1a1a1a;line-height:1.45;">${inlineMdToHtml(h2[1], accent)}</h2>`,
      );
      continue;
    }
    const h3 = line.match(/^###\s+(.+)$/);
    if (h3) {
      flushList();
      blocks.push(
        `<h3 style="margin:18px 0 8px 0;font-size:16px;font-weight:700;color:${accent};line-height:1.5;">${inlineMdToHtml(h3[1], accent)}</h3>`,
      );
      continue;
    }
    const quote = line.match(/^>\s*(.+)$/);
    if (quote) {
      flushList();
      blocks.push(
        `<blockquote style="margin:14px 0 18px 0;padding:12px 16px;background:#faf8f5;border-left:3px solid ${accent};border-radius:6px;color:#4b5563;font-size:14.5px;line-height:1.8;">${inlineMdToHtml(quote[1], accent)}</blockquote>`,
      );
      continue;
    }
    const bullet = line.match(/^[-*•]\s+(.+)$/);
    if (bullet) {
      listItems.push(
        `<li style="margin:6px 0;">${inlineMdToHtml(bullet[1], accent)}</li>`,
      );
      continue;
    }
    flushList();
    blocks.push(
      `<p style="margin:0 0 15px 0;font-size:15.5px;color:#2c2c2c;line-height:1.85;letter-spacing:0.2px;">${inlineMdToHtml(line, accent)}</p>`,
    );
  }
  flushList();

  return `<section style="font-family:-apple-system,BlinkMacSystemFont,'PingFang SC','Microsoft YaHei',sans-serif;max-width:677px;margin:0 auto;padding:8px 4px;color:#2c2c2c;">${blocks.join("")}</section>`;
}
