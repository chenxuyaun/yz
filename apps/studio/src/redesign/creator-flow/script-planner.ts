import { chatComplete } from "../../lib/api-chat";
import type { VideoMotion } from "../../lib/api-video";
import type { AiDirectorProfile } from "./ai-directors";
import type { CreatorPlatformId } from "./platform-presets";
import { getPlatformPreset } from "./platform-presets";
import type { CreatorStylePack } from "./style-packs";

export interface CreatorShotPlan {
  id: string;
  /** 用于生图的画面描述（具体景别+主体动作+环境，拒绝抽象词） */
  visualPrompt: string;
  /** 口播字幕/图文卡片金句（可用【关键词】触发高亮） */
  caption: string;
  /** 图文页小标题（小红书/公众号配图用） */
  cardHeading: string;
  /** 短视频单镜时长（秒，推荐 1.8–3.2） */
  durationSec: number;
  /** 短视频动感运镜 */
  motion: VideoMotion;
}

export interface PlatformCopyPack {
  xhs: { title: string; body: string; tags: string[] };
  douyin: { title: string; caption: string; tags: string[] };
  article: { title: string; body: string; tags: string[] };
}

export interface CreatorContentPlan {
  topic: string;
  selectedTitleIndex: number;
  titles: string[];
  hookText: string;
  coverTitle: string;
  coverSubtitle: string;
  coverBadge: string;
  subjectLock: string;
  /** 发布后立刻自评置顶的互动钩子话术 */
  pinnedComment: string;
  shots: CreatorShotPlan[];
  platformCopy: PlatformCopyPack;
  source: "llm" | "fallback";
}

export type VideoDurationTierId = "fast15" | "standard40" | "deep55";

export interface VideoDurationTier {
  id: VideoDurationTierId;
  label: string;
  rangeLabel: string;
  shotCount: number;
  targetTotalSec: number;
  perShotSec: number;
  captionCharRange: string;
}

export const VIDEO_DURATION_TIERS: VideoDurationTier[] = [
  {
    id: "fast15",
    label: "快节奏",
    rangeLabel: "15-20s",
    shotCount: 5,
    targetTotalSec: 18,
    perShotSec: 3.6,
    captionCharRange: "14-22",
  },
  {
    id: "standard40",
    label: "爆款快切",
    rangeLabel: "30-45s",
    shotCount: 10,
    targetTotalSec: 38,
    perShotSec: 3.8,
    captionCharRange: "16-26",
  },
  {
    id: "deep55",
    label: "深度图文",
    rangeLabel: "45-60s",
    shotCount: 12,
    targetTotalSec: 50,
    perShotSec: 4.2,
    captionCharRange: "20-30",
  },
];

export function getVideoDurationTier(id: VideoDurationTierId): VideoDurationTier {
  return VIDEO_DURATION_TIERS.find((t) => t.id === id) ?? VIDEO_DURATION_TIERS[1];
}

const DEFAULT_MOTIONS: VideoMotion[] = ["punch", "in", "kenburns", "out", "left", "right"];

function clampDuration(value: unknown, fallback: number): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.round(Math.min(9.0, Math.max(1.8, n)) * 10) / 10;
}

function normalizeMotion(value: unknown, index: number): VideoMotion {
  const raw = typeof value === "string" ? value.trim() : "";
  if (raw === "none" || raw === "in" || raw === "out" || raw === "left" || raw === "right" || raw === "punch" || raw === "kenburns") {
    return raw;
  }
  return DEFAULT_MOTIONS[index % DEFAULT_MOTIONS.length];
}

function extractJsonObject(raw: string): Record<string, unknown> | null {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)(?:```|$)/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  const start = candidate.indexOf("{");
  if (start < 0) return null;
  const end = candidate.lastIndexOf("}");
  if (end > start) {
    try {
      const parsed = JSON.parse(candidate.slice(start, end + 1));
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // fall through to truncated repair
    }
  }
  const slice = candidate.slice(start);
  const suffixes = ["}", "]}", "}]}", '"}]}', '"]}}'];
  for (let i = slice.length; i > 20; i -= 1) {
    const ch = slice[i - 1];
    if (ch === "}" || ch === "]" || ch === '"') {
      const prefix = slice.slice(0, i).replace(/,\s*$/, "");
      for (const sfx of suffixes) {
        try {
          const parsed = JSON.parse(prefix + sfx);
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
            return parsed as Record<string, unknown>;
          }
        } catch {
          // continue
        }
      }
    }
  }
  return null;
}

/**
 * 解析大模型返回的 JSON 策划稿，缺项自动补齐安全默认值，保证前端随时可编辑可渲染。
 */
export function parseCreatorPlanResponse(
  rawText: string,
  topic: string,
  shotCount: number,
  subjectLock = "",
): CreatorContentPlan | null {
  const obj = extractJsonObject(rawText);
  if (!obj) return null;

  const rawTitles = Array.isArray(obj.titles)
    ? obj.titles.map((item) => String(item ?? "").trim()).filter(Boolean)
    : [];
  const titles = rawTitles.length >= 1
    ? rawTitles.slice(0, 3)
    : [
        `别再用老办法了！${topic.slice(0, 14)}的3个关键真相`,
        `普通人做${topic.slice(0, 12)}，为什么越努力越没效果？`,
        `建议收藏：${topic.slice(0, 14)}直接抄作业版`,
      ];

  const hookText = String(obj.hookText ?? "").trim().slice(0, 36) || `先别划走！【${topic.slice(0, 10)}】真相`;
  const coverTitle = String(obj.coverTitle ?? "").trim().slice(0, 16) || topic.slice(0, 10);
  const coverSubtitle = String(obj.coverSubtitle ?? "").trim().slice(0, 24) || "看懂这几步，效率直接翻倍";
  const coverBadge = String(obj.coverBadge ?? "").trim().slice(0, 10) || "干货拆解";
  const resolvedSubject = String(obj.subjectLock ?? subjectLock).trim().slice(0, 80);
  const pinnedComment =
    String(obj.pinnedComment ?? "").trim().slice(0, 120) ||
    `你在做「${topic.slice(0, 12)}」时最卡壳的是哪一步？评论区说说，我挑大家问得最多的再出一条拆解！`;

  const rawShots = Array.isArray(obj.shots) ? obj.shots : [];
  const shots: CreatorShotPlan[] = rawShots
    .slice(0, 12)
    .map((item, index) => {
      const row = (item && typeof item === "object" ? item : {}) as Record<string, unknown>;
      return {
        id: `shot-${index + 1}`,
        visualPrompt: String(row.visualPrompt ?? "").trim() || `${topic} 的第 ${index + 1} 个具体视觉画面，主体清晰，景别明确`,
        caption: String(row.caption ?? "").trim().slice(0, 80) || `第${index + 1}步：抓住【核心重点】`,
        cardHeading: String(row.cardHeading ?? "").trim().slice(0, 18) || `要点 0${index + 1}`,
        durationSec: clampDuration(row.durationSec, index === 0 ? 4.0 : 4.6),
        motion: normalizeMotion(row.motion, index),
      };
    })
    .filter((shot) => Boolean(shot.visualPrompt));

  if (shots.length < 2) return null;

  const copyObj = (obj.platformCopy && typeof obj.platformCopy === "object"
    ? obj.platformCopy
    : {}) as Record<string, Record<string, unknown> | undefined>;

  const toTags = (value: unknown, fallback: string[]): string[] => {
    if (!Array.isArray(value)) return fallback;
    const list = value
      .map((item) => String(item ?? "").trim().replace(/^#/, ""))
      .filter(Boolean)
      .slice(0, 8);
    return list.length ? list : fallback;
  };

  const defaultBody = shots.map((s, i) => `${i + 1}. ${s.cardHeading}：${s.caption.replace(/[【】]/g, "")}`).join("\n");

  return {
    topic,
    selectedTitleIndex: 0,
    titles,
    hookText,
    coverTitle,
    coverSubtitle,
    coverBadge,
    subjectLock: resolvedSubject,
    pinnedComment,
    shots: shots.slice(0, Math.max(3, Math.min(12, shotCount))),
    platformCopy: {
      xhs: {
        title: String(copyObj.xhs?.title ?? titles[0]).trim(),
        body: String(copyObj.xhs?.body ?? `姐妹们/朋友们，今天把【${topic}】拆成一眼看懂的实操版：\n\n${defaultBody}\n\n建议先收藏，用的时候直接对照！`).trim(),
        tags: toTags(copyObj.xhs?.tags, ["干货分享", "实用技巧", "效率提升", "新手必看"]),
      },
      douyin: {
        title: String(copyObj.douyin?.title ?? titles[1] ?? titles[0]).trim(),
        caption: String(copyObj.douyin?.caption ?? `${hookText.replace(/[【】]/g, "")}！看完这 ${shots.length} 步你就懂了，记得点赞收藏。`).trim(),
        tags: toTags(copyObj.douyin?.tags, ["干货", "涨知识", "实用技巧", "热点"]),
      },
      article: {
        title: String(copyObj.article?.title ?? titles[2] ?? titles[0]).trim(),
        body: String(copyObj.article?.body ?? `关于「${topic}」，很多人做了很久却一直没起色，问题往往出在下面这 ${shots.length} 个细节：\n\n${defaultBody}\n\n把每一步落到具体动作上，效果会明显不同。你怎么看？欢迎在评论区聊聊。`).trim(),
        tags: toTags(copyObj.article?.tags, ["深度解读", "实操指南", "经验总结"]),
      },
    },
    source: "llm",
  };
}

/**
 * 离线/无模型时的确定性兜底方案，确保即使未配置对话模型也能走通整条成品流。
 */
export function buildFallbackCreatorPlan(input: {
  topic: string;
  shotCount: number;
  subjectLock?: string;
}): CreatorContentPlan {
  const topic = input.topic.trim() || "高效内容创作方法";
  const shortTopic = topic.slice(0, 14);
  const count = Math.min(12, Math.max(3, input.shotCount));

  const templates: Array<{ visual: string; caption: string; heading: string; dur: number; motion: VideoMotion }> = [
    {
      visual: `Close-up dramatic opening scene illustrating the core pain point of "${topic}", strong foreground focus, clear emotional contrast`,
      caption: `90%的人做${shortTopic}，其实在第一步就已经【踩坑了】，今天一条讲透底层逻辑`,
      heading: "为什么一直没效果",
      dur: 4.5,
      motion: "punch",
    },
    {
      visual: `Medium shot showing a clean visual comparison of wrong chaotic workflow versus structured method for "${topic}", crisp visual hierarchy`,
      caption: `别再凭感觉瞎堆素材，高手都是先锁住【核心结构】，把信息密度拉满`,
      heading: "先定结构再动手",
      dur: 4.6,
      motion: "in",
    },
    {
      visual: `Over-the-shoulder action shot demonstrating the key practical step of "${topic}", warm focused spotlight, tactile details`,
      caption: `开头前3秒必须抛一个强反差【视觉钩子】，让刷到的人手指停下来`,
      heading: "前 3 秒决定生死",
      dur: 4.8,
      motion: "kenburns",
    },
    {
      visual: `Clean stylized scene illustrating consistent visual aesthetic and organized checklist for "${topic}", balanced framing`,
      caption: `整套画面保持【风格统一】，算法才会把你识别成垂直专业号持续推流`,
      heading: "统一风格建辨识度",
      dur: 4.8,
      motion: "out",
    },
    {
      visual: `Close-up hands-on demonstration of real workflow execution and key detail check for "${topic}", natural rim lighting`,
      caption: `中段一定要给一个具体可抄的【实操动作】，观众觉得马上能用才会点收藏`,
      heading: "给可抄的实操动作",
      dur: 4.8,
      motion: "left",
    },
    {
      visual: `Wide editorial shot showing dramatic before-and-after transformation of "${topic}", clean composition, cinematic depth`,
      caption: `把前后对比直接摆上屏幕，用真实【数据与画面】说话，比空讲道理强十倍`,
      heading: "用前后对比建信任",
      dur: 4.8,
      motion: "right",
    },
    {
      visual: `Dynamic medium close-up highlighting common pitfall avoidance checklist for "${topic}", crisp contrast, modern aesthetic`,
      caption: `最容易翻车的细节是节奏拖沓，删掉所有【废话铺垫】，每四五秒切换一个新画面`,
      heading: "删废话保完播率",
      dur: 5.0,
      motion: "in",
    },
    {
      visual: `Atmospheric studio shot showing refined final outcome and confident creator reviewing work on "${topic}", warm golden hour light`,
      caption: `照着这套模板跑一遍，你会发现出片效率和【完播数据】完全不是一个量级`,
      heading: "跑通闭环看反馈",
      dur: 4.8,
      motion: "kenburns",
    },
    {
      visual: `Clean minimalist summary card environment with subtle motion cues for "${topic}", high-clarity typography space`,
      caption: `建议先把这条【点赞收藏】存起来，下一次动笔前直接对照着一条条打勾`,
      heading: "收藏对照模板",
      dur: 4.6,
      motion: "out",
    },
    {
      visual: `Uplifting finale shot showing finished results and satisfied creator outcome for "${topic}", bright hopeful lighting`,
      caption: `你在做${shortTopic}时最卡哪一步？打在【评论区】，我挑高频问题下期直接拆解`,
      heading: "评论区互动钩子",
      dur: 4.6,
      motion: "left",
    },
  ];

  const shots: CreatorShotPlan[] = Array.from({ length: count }, (_, idx) => {
    const item = templates[idx % templates.length];
    return {
      id: `shot-${idx + 1}`,
      visualPrompt: item.visual,
      caption: item.caption,
      cardHeading: item.heading,
      durationSec: item.dur,
      motion: item.motion,
    };
  });

  const summaryBody = shots.map((s, i) => `${i + 1}. ${s.cardHeading}：${s.caption.replace(/[【】]/g, "")}`).join("\n");

  return {
    topic,
    selectedTitleIndex: 0,
    titles: [
      `别再瞎忙了！${shortTopic}做到这${count}步直接起量`,
      `为什么你的${shortTopic}总没人看？真相就这${count}点`,
      `建议收藏：${shortTopic}高点击实操模板（可直接套用）`,
    ],
    hookText: `做【${shortTopic}】千万别这样！`,
    coverTitle: shortTopic.slice(0, 10),
    coverSubtitle: `${count} 步实操拆解 · 直接抄作业`,
    coverBadge: "爆款拆解",
    subjectLock: (input.subjectLock ?? "").trim(),
    pinnedComment: `你做「${shortTopic}」时最头疼的是选题、画风还是剪辑？评论区留个关键词，我下期直接出保姆级模板！`,
    shots,
    platformCopy: {
      xhs: {
        title: `别再瞎忙了！${shortTopic}做到这${count}步直接起量`,
        body: `整理了这份【${topic}】避坑实操清单，每一条都是踩坑总结出来的👇\n\n${summaryBody}\n\n觉得有用记得点赞收藏，发下一条前对照一遍！`,
        tags: ["自媒体干货", "爆款思路", "实操技巧", "流量密码"],
      },
      douyin: {
        title: `为什么你的${shortTopic}总没人看？`,
        caption: `很多人做${shortTopic}越努力越没流量，看完这${count}步马上明白问题出在哪！`,
        tags: ["干货分享", "短视频运营", "涨知识", "实用技巧"],
      },
      article: {
        title: `深度拆解：${shortTopic}为什么总做不出效果？这${count}个细节决定成败`,
        body: `最近很多人都在做「${topic}」，但发出去往往石沉大海。拆解完高流量案例后会发现，拉开差距的不是工具多复杂，而是下面这 ${count} 个关键动作：\n\n${summaryBody}\n\n把流程收口成固定模板，持续复盘优化，数据自然会起来。你在实操中卡在哪一步？欢迎评论区交流。`,
        tags: ["内容创作", "实操拆解", "经验分享"],
      },
    },
    source: "fallback",
  };
}

export async function generateCreatorContentPlan(input: {
  topic: string;
  primaryPlatform: CreatorPlatformId;
  platforms: CreatorPlatformId[];
  stylePack: CreatorStylePack;
  shotCount: number;
  subjectLock?: string;
  director?: AiDirectorProfile;
  durationTier?: VideoDurationTierId;
}): Promise<CreatorContentPlan> {
  const preset = getPlatformPreset(input.primaryPlatform);
  const platformNames = input.platforms.map((id) => getPlatformPreset(id).shortName).join("、");
  const director = input.director;
  const tier = getVideoDurationTier(input.durationTier ?? "standard40");
  const effectiveShotCount = input.shotCount || tier.shotCount;
  const perShotSec = Math.round((tier.targetTotalSec / Math.max(1, effectiveShotCount)) * 10) / 10;
  const systemPrompt = [
    director
      ? director.scriptSystemDirective
      : "你是资深抖音/小红书短视频爆款总编。",
    "只输出一个紧凑合法 JSON（不要 Markdown 代码块和多余解释）：",
    `{"titles":["痛点标题","反常识标题","干货标题"],"hookText":"前3秒钩子含【重点】","subjectLock":"简短主角外观锁定","shots":[{"visualPrompt":"concise English concrete scene (12-22 words)","caption":"中文口播含【重点】(${tier.captionCharRange}字)","cardHeading":"小标题(≤8字)","durationSec":${perShotSec},"motion":"punch"}]}`,
    `要求：目标成片总时长约 ${tier.targetTotalSec} 秒（${tier.rangeLabel}），shots 必须正好输出 ${effectiveShotCount} 条，每镜口播写够 ${tier.captionCharRange} 个中文汉字（像真人自然口播，有干货有推进，严禁只写七八个字的空口号），单镜推荐时长约 ${perShotSec} 秒，首镜 motion 为 ${director?.defaultMotion ?? "punch"}，其余从 in/out/kenburns/left/right 中选。`,
    director?.bannedCliches?.length
      ? `严禁出现以下 AI 套话词：${director.bannedCliches.join("、")}。`
      : "",
  ]
    .filter(Boolean)
    .join("\n");

  const userPrompt = [
    `选题/素材：${input.topic}`,
    `主要产出形态：${preset.name}（目标发布平台：${platformNames}）`,
    `目标视频时长：${tier.rangeLabel}（约 ${tier.targetTotalSec} 秒，共 ${effectiveShotCount} 镜）`,
    director ? `当前执导 AI 导演：${director.name}（${director.tagline}）` : "",
    `锁定视觉风格：${input.stylePack.name}（${input.stylePack.summary}）`,
    director?.visualBonusPrompt ? `导演镜头语言要求：${director.visualBonusPrompt}` : "",
    input.subjectLock?.trim() ? `固定主角/主体：${input.subjectLock.trim()}` : "固定主角/主体：请根据选题提炼一个贯穿全片的统一视觉主体（如人物外形或固定视觉元素）填到 subjectLock",
    `分镜/配图数量：${effectiveShotCount} 镜`,
    `JSON 结构示例：{"titles":["","",""],"hookText":"","coverTitle":"","coverSubtitle":"","coverBadge":"","subjectLock":"","shots":[{"visualPrompt":"","caption":"","cardHeading":"","durationSec":${perShotSec},"motion":"punch"}],"platformCopy":{"xhs":{"title":"","body":"","tags":[""]},"douyin":{"title":"","caption":"","tags":[""]},"article":{"title":"","body":"","tags":[""]}}}`,
  ]
    .filter(Boolean)
    .join("\n");

  try {
    const reply = await chatComplete(userPrompt, systemPrompt);
    if (reply?.text) {
      const parsed = parseCreatorPlanResponse(reply.text, input.topic, effectiveShotCount, input.subjectLock);
      if (parsed) return parsed;
    }
  } catch {
    // 聊天模型未配置或请求失败时自动降级为确定性模板，不阻断创作流
  }

  return buildFallbackCreatorPlan({
    topic: input.topic,
    shotCount: effectiveShotCount,
    subjectLock: input.subjectLock,
  });
}
