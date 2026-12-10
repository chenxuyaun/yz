/**
 * 云章 AI 浏览器执行规划器、创作平台书签库、对话直执意图识别与安全门禁。
 * 借鉴 vercel-labs/agent-browser 与 browser-use/jev-ultrafast 的动态索引动作空间（@e1..@eN）。
 */
import { readSheet } from "read-excel-file/browser";
import { inTauri } from "../../lib/api-base";
import { readText, writeText } from "../../lib/api-files";
import { getAppInfo } from "../../lib/api-jobs";
import { saiosRpc } from "../../saios/saios-api";
import {
  extractAnalyticsFromPageOrPaste,
  extractAnalyticsFromSheetRows,
} from "../ops-analytics/ops-analytics-parser";
import { upsertOpsRecords } from "../ops-analytics/ops-analytics-store";
import { browserApi } from "./browser-api";
import type {
  BrowserActionRisk,
  BrowserAgentAction,
  BrowserAgentActionType,
  BrowserAgentStepRecord,
  BrowserBookmark,
  BrowserDownloadInfo,
  BrowserPageSnapshot,
  BrowserPauseReason,
} from "./browser-types";

export async function appendBrowserAgentLog(tag: string, detail: string): Promise<void> {
  if (!inTauri) return;
  try {
    const info = await getAppInfo();
    const root = info?.dataDir ?? "云章";
    const path = `${root}\\browser-agent.log`;
    const prev = (await readText(path)) ?? "";
    const line = `[${new Date().toISOString()}] [${tag}] ${detail.replace(/\r?\n/g, " | ").slice(0, 800)}`;
    const lines = prev ? prev.split("\n").filter(Boolean) : [];
    const next = [...lines.slice(-180), line].join("\n") + "\n";
    await writeText(path, next);
  } catch {
    // 日志写入失败不影响主流程
  }
}

const BOOKMARKS_KEY = "yuncai.browser.bookmarks.v1";

export function getAnalyticsSyncPreset(platform: "xhs" | "wechat"): {
  platform: "xhs" | "wechat";
  targetUrl: string;
  hostHint: string;
  goal: string;
  sourceLabel: string;
} {
  if (platform === "xhs") {
    return {
      platform: "xhs",
      targetUrl: "https://creator.xiaohongshu.com/statistics/data-analysis",
      hostHint: "creator.xiaohongshu.com",
      goal:
        "同步小红书全量运营数据到云章本地复盘库：观察当前页面元素，如看到「导出数据 / 导出表格 / 下载」按钮优先点击导出并在下载就绪后调用 import_downloaded_sheet 整表导入；若无导出入口或导出未触发下载，再使用 extract_ops_analytics 提取页面表格数据，完成后结束。",
      sourceLabel: "运营复盘 · 小红书 AI 自动同步",
    };
  }
  return {
    platform: "wechat",
    targetUrl: "https://mp.weixin.qq.com/",
    hostHint: "mp.weixin.qq.com",
    goal:
      "在微信公众号后台点击进入「统计 -> 内容分析 / 图文分析」（保留当前登录 token），根据页面情况自主选择点击「下载表格 / 导出 Excel」后调用 import_downloaded_sheet 整表导入，或使用 extract_ops_analytics 提取页面数据，完成后结束。",
    sourceLabel: "运营复盘 · 公众号 AI 自动同步",
  };
}

export const BUILTIN_BROWSER_BOOKMARKS: BrowserBookmark[] = [
  {
    id: "bm-xhs",
    name: "小红书创作平台",
    url: "https://creator.xiaohongshu.com/publish/publish",
    category: "图文与短视频发版",
    builtin: true,
  },
  {
    id: "bm-xhs-stats",
    name: "小红书·笔记分析",
    url: "https://creator.xiaohongshu.com/statistics/data-analysis",
    category: "运营数据回流",
    builtin: true,
  },
  {
    id: "bm-wechat",
    name: "微信公众号后台",
    url: "https://mp.weixin.qq.com/",
    category: "长文与封面发版",
    builtin: true,
  },
  {
    id: "bm-douyin",
    name: "抖音创作者中心",
    url: "https://creator.douyin.com/creator-micro/content/upload",
    category: "图文与短视频发版",
    builtin: true,
  },
  {
    id: "bm-bili",
    name: "B站创作中心",
    url: "https://member.bilibili.com/platform/upload/video/frame",
    category: "图文与短视频发版",
    builtin: true,
  },
  {
    id: "bm-zhihu",
    name: "知乎创作中心",
    url: "https://www.zhihu.com/creator",
    category: "长文与封面发版",
    builtin: true,
  },
  {
    id: "bm-qidian",
    name: "起点作家专区",
    url: "https://write.qq.com/",
    category: "网文连载发版",
    builtin: true,
  },
  {
    id: "bm-fanqie",
    name: "番茄作家专区",
    url: "https://fanqienovel.com/main/writer/",
    category: "网文连载发版",
    builtin: true,
  },
  {
    id: "bm-bing",
    name: "必应搜索",
    url: "https://www.bing.com/",
    category: "资料与灵感检索",
    builtin: true,
  },
];

export function readBrowserBookmarks(): BrowserBookmark[] {
  if (typeof localStorage === "undefined") return BUILTIN_BROWSER_BOOKMARKS;
  try {
    const raw = localStorage.getItem(BOOKMARKS_KEY);
    if (!raw) return BUILTIN_BROWSER_BOOKMARKS;
    const custom = JSON.parse(raw) as unknown;
    if (!Array.isArray(custom)) return BUILTIN_BROWSER_BOOKMARKS;
    const validCustom = custom.filter(
      (b): b is BrowserBookmark =>
        Boolean(b && typeof b === "object" && typeof (b as BrowserBookmark).url === "string" && typeof (b as BrowserBookmark).name === "string"),
    );
    return [...validCustom, ...BUILTIN_BROWSER_BOOKMARKS];
  } catch {
    return BUILTIN_BROWSER_BOOKMARKS;
  }
}

export function addCustomBookmark(name: string, url: string, category = "我的收藏"): BrowserBookmark[] {
  const cleanName = name.trim();
  const cleanUrl = url.trim();
  if (!cleanName || !cleanUrl) return readBrowserBookmarks();
  const existingCustom = readBrowserBookmarks().filter((b) => !b.builtin);
  const next: BrowserBookmark = {
    id: `bm-u-${Date.now().toString(36)}`,
    name: cleanName,
    url: cleanUrl,
    category,
    builtin: false,
  };
  const updated = [next, ...existingCustom.filter((b) => b.url !== cleanUrl)].slice(0, 40);
  if (typeof localStorage !== "undefined") {
    try {
      localStorage.setItem(BOOKMARKS_KEY, JSON.stringify(updated));
    } catch {
      // ignore
    }
  }
  return [...updated, ...BUILTIN_BROWSER_BOOKMARKS];
}

export function deleteCustomBookmark(id: string): BrowserBookmark[] {
  const updated = readBrowserBookmarks().filter((b) => !b.builtin && b.id !== id);
  if (typeof localStorage !== "undefined") {
    try {
      localStorage.setItem(BOOKMARKS_KEY, JSON.stringify(updated));
    } catch {
      // ignore
    }
  }
  return [...updated, ...BUILTIN_BROWSER_BOOKMARKS];
}

// ── 高危动作分类（与 Rust browser_engine::classify_action_risk 对齐） ──────

const HIGH_RISK_ZH = [
  "发布", "发表", "群发", "立即发布", "确认发布", "提交发布", "正式发布",
  "投稿", "立即投稿", "发布笔记", "发布作品", "发布视频", "发布文章",
  "删除", "永久删除", "清空", "注销", "解绑",
  "支付", "立即支付", "付款", "结算", "下单", "充值", "提现",
];
const HIGH_RISK_EN = [
  "publish", "post now", "submit order", "pay now", "checkout", "delete permanently",
];

export function classifyBrowserActionRiskLocal(
  action: BrowserAgentActionType,
  targetLabel: string,
  text = "",
): BrowserActionRisk {
  const combined = `${targetLabel} ${text}`.toLowerCase();
  if (action === "click") {
    for (const kw of HIGH_RISK_ZH) {
      if (combined.includes(kw)) {
        return {
          requiresApproval: true,
          riskLevel: "high",
          reason: `命中外发/不可逆关键词「${kw}」，需由你在确认卡点击批准后再执行。`,
        };
      }
    }
    for (const kw of HIGH_RISK_EN) {
      if (combined.includes(kw)) {
        return {
          requiresApproval: true,
          riskLevel: "high",
          reason: `命中外发/不可逆关键词「${kw}」，需由你批准后再执行。`,
        };
      }
    }
  }
  return {
    requiresApproval: false,
    riskLevel: "low",
    reason: "常规浏览/填表/素材准备动作",
  };
}

// ── 对话中枢自然语言浏览器指令路由 ────────────────────────────────────────

export interface DialogueBrowserIntent {
  url: string;
  goal: string;
  platformName: string;
  autoRun: boolean;
}

const PLATFORM_HINTS: { re: RegExp; name: string; url: string }[] = [
  { re: /小红书/, name: "小红书创作平台", url: "https://creator.xiaohongshu.com/publish/publish" },
  { re: /公众号|微信后台/, name: "微信公众号后台", url: "https://mp.weixin.qq.com/" },
  { re: /抖音/, name: "抖音创作者中心", url: "https://creator.douyin.com/creator-micro/content/upload" },
  { re: /b站|哔哩哔哩|bilibili/i, name: "B站创作中心", url: "https://member.bilibili.com/platform/upload/video/frame" },
  { re: /知乎/, name: "知乎创作中心", url: "https://www.zhihu.com/creator" },
  { re: /起点/, name: "起点作家专区", url: "https://write.qq.com/" },
  { re: /番茄/, name: "番茄作家专区", url: "https://fanqienovel.com/main/writer/" },
];

/**
 * 识别用户在「对话」输入框中发出的内置浏览器指令（如「用内置浏览器打开小红书帮我填草稿」「打开浏览器去 https://...」）。
 * 只有明确提及浏览器或明确要求去某平台打开/上传/发版时才命中，避免误截普通聊天。
 */
export function detectDialogueBrowserIntent(raw: string): DialogueBrowserIntent | null {
  const text = raw.trim();
  if (!text) return null;
  const mentionsBrowser = /(内置浏览器|浏览器打开|用浏览器|打开网页|去网页|网页执行)/.test(text);
  const explicitUrl = text.match(/https?:\/\/[^\s"'<>）)]+/i)?.[0] ?? "";
  const platform = PLATFORM_HINTS.find((p) => p.re.test(text));
  const publishAction = /(发布到|发到|上传到|去.*(发布|上传|填草稿|打开后台))/.test(text);

  if (!mentionsBrowser && !(platform && publishAction)) {
    return null;
  }

  const url = explicitUrl || platform?.url || "https://www.bing.com/";
  const platformName = platform?.name || (explicitUrl ? new URL(explicitUrl).hostname : "内置浏览器");
  // 若仅是「打开某网页」则只打开页面；若包含具体操作意图（填、搜、上传、发布、提取）则自动挂起目标
  const hasActionGoal = /(帮我|搜索|搜一下|提取|抓取|填写|上传|发布|草稿|点击|登录|分析)/.test(text);
  return {
    url,
    goal: hasActionGoal ? text : "",
    platformName,
    autoRun: false, // 安全默认：带入任务目标到右侧执行台，由用户确认或点「开始执行」
  };
}

// ── 动态索引快照压缩（@e1..@eN）与 LLM 动作规划 ──────────────────────────

export function formatSnapshotForLlm(snapshot: BrowserPageSnapshot, maxElements = 85): string {
  const elems = snapshot.elements.slice(0, maxElements).map((el) => {
    const bits: string[] = [`[${el.refId}] <${el.tag}${el.inputType ? ` type=${el.inputType}` : ""}>`];
    if (el.label) bits.push(`"${el.label}"`);
    if (el.placeholder) bits.push(`placeholder="${el.placeholder}"`);
    if (el.value) bits.push(`val="${el.value}"`);
    if (el.isFileInput) bits.push("(FILE_INPUT)");
    if (el.disabled) bits.push("(DISABLED)");
    return bits.join(" ");
  });
  return [
    `当前网址: ${snapshot.url}`,
    `页面标题: ${snapshot.title}`,
    `登录提示: ${snapshot.hasLoginPrompt ? "是" : "否"} | 验证码/人机验证: ${snapshot.hasCaptchaOrVerify ? "是" : "否"}`,
    `可交互元素索引（共 ${snapshot.elements.length} 个，展示前 ${elems.length} 个）:`,
    elems.join("\n") || "（无可见交互元素）",
    `页面正文摘录:`,
    snapshot.textSummary.slice(0, 2400) || "（空白）",
  ].join("\n");
}

function extractJsonObject(raw: string): string {
  const cleaned = raw
    .trim()
    // 兼容模型只输出开头 ```json 未输出结尾 ``` 或混入思考标签的情况
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : cleaned;
  const s = candidate.indexOf("{");
  const e = candidate.lastIndexOf("}");
  if (s !== -1 && e > s) {
    return candidate.slice(s, e + 1).replace(/,\s*([}\]])/g, "$1");
  }
  return candidate;
}

/** 修复模型在 JSON 字符串中误输出的非法 Windows 反斜杠（如 C:\Users\...）或原始控制换行。 */
function repairLooseJson(jsonStr: string): string {
  let out = "";
  let inStr = false;
  let i = 0;
  while (i < jsonStr.length) {
    const ch = jsonStr[i];
    if (!inStr) {
      if (ch === '"') inStr = true;
      out += ch;
      i += 1;
      continue;
    }
    if (ch === "\\") {
      const next = jsonStr[i + 1] ?? "";
      if ('"\\/bfnrtu'.includes(next)) {
        out += ch + next;
        i += 2;
      } else {
        // 非法转义（如 \U、\a、\云）补成双反斜杠
        out += "\\\\";
        i += 1;
      }
      continue;
    }
    if (ch === "\n") {
      out += "\\n";
      i += 1;
      continue;
    }
    if (ch === "\r") {
      i += 1;
      continue;
    }
    if (ch === '"') {
      inStr = false;
    }
    out += ch;
    i += 1;
  }
  return out;
}

export function resolveDraftPlaceholders(
  action: BrowserAgentAction,
  ctx: { draftTitle?: string; draftBody?: string; attachedFiles?: string[] },
): BrowserAgentAction {
  let text = action.text;
  if (typeof text === "string") {
    if (ctx.draftTitle) {
      text = text.replace(/\{\{\s*DRAFT_TITLE\s*\}\}/g, ctx.draftTitle);
    }
    if (ctx.draftBody) {
      text = text.replace(/\{\{\s*DRAFT_BODY\s*\}\}/g, ctx.draftBody);
    }
  }
  const files =
    action.action === "upload_files" && (!action.files || action.files.length === 0) && ctx.attachedFiles?.length
      ? [...ctx.attachedFiles]
      : action.files;
  return { ...action, text, files };
}

export function parsePlannedBrowserAction(rawContent: string): BrowserAgentAction {
  const extracted = extractJsonObject(rawContent);
  let parsed: Partial<BrowserAgentAction>;
  try {
    parsed = JSON.parse(extracted) as Partial<BrowserAgentAction>;
  } catch {
    parsed = JSON.parse(repairLooseJson(extracted)) as Partial<BrowserAgentAction>;
  }
  const allowed: BrowserAgentActionType[] = [
    "navigate",
    "click",
    "type",
    "upload_files",
    "import_downloaded_sheet",
    "extract_ops_analytics",
    "scroll",
    "wait",
    "done",
    "ask_human",
  ];
  const action = allowed.includes(parsed.action as BrowserAgentActionType)
    ? (parsed.action as BrowserAgentActionType)
    : "ask_human";
  const rawX = typeof parsed.x === "number" && Number.isFinite(parsed.x) ? parsed.x : undefined;
  const rawY = typeof parsed.y === "number" && Number.isFinite(parsed.y) ? parsed.y : undefined;
  const coordSpace = parsed.coordSpace === "viewport" ? "viewport" : "norm1000";
  const rawUrl =
    (typeof parsed.url === "string" && parsed.url.trim()) ||
    (typeof (parsed as Record<string, unknown>).targetUrl === "string" &&
      String((parsed as Record<string, unknown>).targetUrl).trim()) ||
    (typeof (parsed as Record<string, unknown>).href === "string" &&
      String((parsed as Record<string, unknown>).href).trim()) ||
    (action === "navigate"
      ? (typeof parsed.text === "string" ? parsed.text.match(/https?:\/\/[^\s"'<>）)]+/i)?.[0] : undefined) ||
        (typeof parsed.summary === "string" ? parsed.summary.match(/https?:\/\/[^\s"'<>）)]+/i)?.[0] : undefined)
      : undefined);
  return {
    action,
    refId: typeof parsed.refId === "string" ? parsed.refId.replace(/^@/, "").trim() : undefined,
    x: rawX,
    y: rawY,
    coordSpace: rawX !== undefined && rawY !== undefined ? coordSpace : undefined,
    url: rawUrl || undefined,
    text: typeof parsed.text === "string" ? parsed.text : undefined,
    clear: typeof parsed.clear === "boolean" ? parsed.clear : true,
    pressEnter: typeof parsed.pressEnter === "boolean" ? parsed.pressEnter : false,
    files: Array.isArray(parsed.files) ? parsed.files.map(String) : undefined,
    deltaY: typeof parsed.deltaY === "number" ? parsed.deltaY : undefined,
    thought: typeof parsed.thought === "string" ? parsed.thought.trim() : "",
    summary: typeof parsed.summary === "string" && parsed.summary.trim()
      ? parsed.summary.trim()
      : `执行 ${action}`,
  };
}

/**
 * 将视觉模型输出的归一化坐标（0-1000）或视口像素坐标安全换算为 CDP 视口物理点击坐标。
 */
export function resolveClickCoordinates(
  action: Pick<BrowserAgentAction, "x" | "y" | "coordSpace">,
  viewport: { width: number; height: number },
): { x: number; y: number } | null {
  if (typeof action.x !== "number" || typeof action.y !== "number") return null;
  if (!Number.isFinite(action.x) || !Number.isFinite(action.y)) return null;
  const vw = Math.max(100, viewport.width || 1280);
  const vh = Math.max(100, viewport.height || 720);
  const px = action.coordSpace === "viewport" ? action.x : (action.x / 1000) * vw;
  const py = action.coordSpace === "viewport" ? action.y : (action.y / 1000) * vh;
  return {
    x: Math.round(Math.min(vw - 2, Math.max(2, px))),
    y: Math.round(Math.min(vh - 2, Math.max(2, py))),
  };
}

/**
 * 幂等 Set-of-Mark (SoM) 标注截屏：
 * 1) 在当前视口内所有 @e1..@eN 可交互元素上临时绘制高对比编号框；
 * 2) 通过 WebView2 原生 CDP 截屏并读取逻辑视口宽高；
 * 3) finally 中立即移除全部标注层，确保后续点击与原页面 DOM 零污染。
 */
export async function captureSetOfMarkScreenshot(
  snapshot: BrowserPageSnapshot,
  tabId?: string,
): Promise<{ dataUrl: string; viewport: { width: number; height: number } }> {
  const boxes = snapshot.elements
    .filter((el) => el.width > 2 && el.height > 2)
    .slice(0, 60)
    .map((el) => ({
      id: el.refId,
      x: Math.round(el.x),
      y: Math.round(el.y),
      w: Math.round(el.width),
      h: Math.round(el.height),
    }));

  const injectScript = `(() => {
    const old = document.getElementById("__yuncai_som_layer");
    if (old) old.remove();
    const layer = document.createElement("div");
    layer.id = "__yuncai_som_layer";
    layer.style.cssText = "position:fixed;inset:0;pointer-events:none;z-index:2147483647;overflow:hidden;";
    const vw = window.innerWidth || 1280;
    const vh = window.innerHeight || 720;
    const items = ${JSON.stringify(boxes)};
    for (const b of items) {
      const left = Math.round(b.x - b.w / 2);
      const top = Math.round(b.y - b.h / 2);
      if (left + b.w < 0 || top + b.h < 0 || left > vw || top > vh) continue;
      const box = document.createElement("div");
      box.style.cssText = "position:fixed;box-sizing:border-box;border:1.5px solid #FF5533;background:rgba(255,85,51,0.06);border-radius:3px;";
      box.style.left = Math.max(0, left) + "px";
      box.style.top = Math.max(0, top) + "px";
      box.style.width = Math.max(4, Math.min(b.w, vw - Math.max(0, left))) + "px";
      box.style.height = Math.max(4, Math.min(b.h, vh - Math.max(0, top))) + "px";
      const tag = document.createElement("span");
      tag.textContent = b.id;
      tag.style.cssText = "position:absolute;left:-1px;top:-14px;background:#FF5533;color:#fff;font:700 10px/12px ui-monospace,monospace;padding:1px 3px;border-radius:2px;white-space:nowrap;";
      if (top < 16) tag.style.top = "0px";
      box.appendChild(tag);
      layer.appendChild(box);
    }
    document.documentElement.appendChild(layer);
    return { width: vw, height: vh };
  })()`;

  const cleanupScript = `(() => { const el = document.getElementById("__yuncai_som_layer"); if (el) el.remove(); return true; })()`;

  let viewport = { width: 1280, height: 720 };
  try {
    const res = await browserApi.evalJs(injectScript, tabId);
    const val = (res as { value?: { width?: number; height?: number } } | null | undefined)?.value;
    if (val?.width && val?.height) {
      viewport = { width: val.width, height: val.height };
    }
    const shot = await browserApi.screenshot(tabId, 72);
    return { dataUrl: shot.dataUrl, viewport };
  } finally {
    await browserApi.evalJs(cleanupScript, tabId).catch(() => {});
  }
}

/** 识别当前真实页面对应的平台名（支持公众号、小红书、抖音、B站、知乎、头条及任意外部网站）。 */
export function describeCurrentPagePlatform(url: string): { isRealPage: boolean; host: string; label: string } {
  const clean = (url || "").trim();
  if (!clean || /^about:|^chrome:|^edge:|^data:/i.test(clean)) {
    return { isRealPage: false, host: "", label: "空白页" };
  }
  try {
    const host = new URL(clean).hostname.toLowerCase();
    if (host.includes("mp.weixin.qq.com")) return { isRealPage: true, host, label: "微信公众号后台" };
    if (host.includes("xiaohongshu.com")) return { isRealPage: true, host, label: "小红书创作平台" };
    if (host.includes("douyin.com")) return { isRealPage: true, host, label: "抖音创作者中心" };
    if (host.includes("bilibili.com")) return { isRealPage: true, host, label: "B站创作中心" };
    if (host.includes("zhihu.com")) return { isRealPage: true, host, label: "知乎创作后台" };
    if (host.includes("toutiao.com")) return { isRealPage: true, host, label: "头条号后台" };
    return { isRealPage: true, host, label: host };
  } catch {
    return { isRealPage: false, host: "", label: "空白页" };
  }
}

/**
 * 动态目标适配：当用户在浏览器中主动关掉旧标签页、切到了另一个真实平台（例如从带入的小红书切到微信公众号后台）时，
 * 自动以当前真实打开的页面为准，不再让旧目标里的“小红书”字样诱导模型强行跳走或报缺少导航网址。
 */
export function adaptGoalForCurrentPage(goal: string, currentUrl: string): string {
  const cleanGoal = goal.trim();
  const page = describeCurrentPagePlatform(currentUrl);
  if (!page.isRealPage) return cleanGoal;

  // 若用户目标里显式写了具体 https:// 网址且就是要求跳转，保留原意
  const explicitUrlInGoal = cleanGoal.match(/https?:\/\/[^\s"'<>）)]+/i)?.[0];
  if (explicitUrlInGoal) return cleanGoal;

  const mentionedPlatform = PLATFORM_HINTS.find((p) => p.re.test(cleanGoal));
  const isStaleOtherPlatform =
    Boolean(mentionedPlatform) &&
    !currentUrl.toLowerCase().includes(new URL(mentionedPlatform!.url).hostname.replace(/^www\./, ""));

  if (!cleanGoal) {
    return `直接在当前已打开的「${page.label}」页面，根据页面元素动态规划并填入标题、正文与配图到草稿区（请人工核对后再发布）。`;
  }
  if (isStaleOtherPlatform) {
    return `用户当前已主动切换到「${page.label}（${currentUrl}）」。请忽略旧目标中的「${mentionedPlatform!.name}」，直接基于当前页面元素动态操作：将云章带入的标题、正文与配图填入当前「${page.label}」的创作/草稿编辑区（请人工核对后再发布），严禁跳转离开当前页面。`;
  }
  return `${cleanGoal}（当前已打开「${page.label}」，请直接在当前页面动态规划下一步，不要跳走离开当前网站）`;
}

export async function planNextBrowserAction(params: {
  goal: string;
  snapshot: BrowserPageSnapshot;
  attachedFiles: string[];
  draftTitle?: string;
  draftBody?: string;
  history: BrowserAgentStepRecord[];
  lastDownload?: BrowserDownloadInfo | null;
  runStartedAt?: number;
  visionMode?: boolean;
  screenshotDataUrl?: string;
  onVisionFallback?: (reason: string) => void;
}): Promise<BrowserAgentAction> {
  const effectiveGoal = adaptGoalForCurrentPage(params.goal, params.snapshot.url);
  const currentPageInfo = describeCurrentPagePlatform(params.snapshot.url);
  const isAnalyticsSyncGoal = /(import_downloaded_sheet|extract_ops_analytics|同步.*数据|拉取.*数据|导出数据|笔记分析|内容分析|图文分析)/.test(
    params.goal,
  );
  let analyticsPageStatusNote = "";
  if (isAnalyticsSyncGoal && !params.snapshot.hasLoginPrompt && !params.snapshot.hasCaptchaOrVerify) {
    const dl = params.lastDownload;
    const isFreshDl =
      Boolean(dl?.success) &&
      (!params.runStartedAt || (dl?.finishedAt ?? 0) >= params.runStartedAt - 15000);
    const alreadyImportedDl =
      Boolean(dl?.fileName) &&
      params.history.some(
        (h) => h.action === "import_downloaded_sheet" && h.detail.includes(dl!.fileName),
      );
    const precheck = await extractAnalyticsFromPageOrPaste({
      rawText: params.snapshot.textSummary || "",
      platformHint: "auto",
      source: "browser-page",
      sourceUrl: params.snapshot.url,
      allowLlmFallback: false,
    });
    const firstTitle = precheck.items[0]?.draft.title ?? "";
    const statusParts: string[] = [];
    if (dl?.success && isFreshDl) {
      statusParts.push(
        `【最新已捕获导出文件】${dl.fileName}（状态：${
          alreadyImportedDl ? "已导入完成，可直接返回 done" : "已下载就绪，待导入！请调用 action=\"import_downloaded_sheet\""
        }）`,
      );
    } else {
      statusParts.push("【最新下载状态】本次执行暂未捕获到新导出的 .xlsx/.csv 文件。");
    }
    if (precheck.items.length > 0) {
      const alreadyExtractedThisPage =
        Boolean(firstTitle) &&
        params.history.some(
          (h) => h.action === "extract_ops_analytics" && h.detail.includes(firstTitle.slice(0, 14)),
        );
      statusParts.push(
        `【当前网页可见表格参考】可识别约 ${precheck.items.length} 条记录（首条「${firstTitle.slice(0, 16)}」，${
          alreadyExtractedThisPage ? "本页已用 extract_ops_analytics 提取过" : "尚未提取"
        }）。`,
      );
    } else {
      statusParts.push("【当前网页可见表格参考】暂未识别到单篇明细数据行（可能还在首页或表格未展开）。");
    }
    analyticsPageStatusNote = `\n${statusParts.join("\n")}`;
    void appendBrowserAgentLog(
      "CONTEXT",
      `url=${params.snapshot.url} elems=${params.snapshot.elements.length} precheck=${precheck.items.length} freshDl=${isFreshDl ? dl?.fileName : "none"} imported=${alreadyImportedDl}`,
    );
  }
  const historyLines = params.history
    .slice(-8)
    .map((h) => `第${h.stepNo}步 [${h.action}/${h.status}] ${h.summary} -> ${h.detail}`)
    .join("\n");

  const assetHints: string[] = [];
  if (params.draftTitle) {
    assetHints.push(`待填标题（在 type 的 text 中可直接写 "{{DRAFT_TITLE}}" 自动代入）：${params.draftTitle}`);
  }
  if (params.draftBody) {
    assetHints.push(`待填正文（在 type 的 text 中可直接写 "{{DRAFT_BODY}}" 自动代入）：${params.draftBody.slice(0, 300)}`);
  }
  if (params.attachedFiles.length > 0) {
    const names = params.attachedFiles.map((f) => f.split(/[\\/]/).pop() || f).join("、");
    assetHints.push(`已挂载 ${params.attachedFiles.length} 个本地素材（${names}）：调用 action="upload_files" 时无需填写 files 字段，系统自动传入全部已挂载文件。`);
  }

  const useVision = Boolean(params.visionMode && params.screenshotDataUrl);
  const visionRule = useVision
    ? `\n9. 【视觉 Set-of-Mark 模式已开启】附带截图上已用红框标出 e1..eN 编号。优先使用 refId；若画面中存在未标号的图标按钮、自定义弹窗关闭按钮或 Canvas 控件，可直接返回坐标点击："action":"click","x":500,"y":320（x/y 为 0-1000 归一化画面坐标，左上角 0,0，右下角 1000,1000）。`
    : "";

  const baseMessages: { role: string; content: string }[] = [
    {
      role: "system",
      content: `你是云章内置浏览器的通用动态执行智能体，能够根据任意当前打开的网页（微信公众号后台、小红书、抖音、知乎、B站等）动态规划【下一步】原子动作。
必须直接输出一个简短合法的单行纯 JSON 对象（不要 \`\`\`json 代码块，不要额外解释，thought 不超过 20 字）：
{"thought":"简短推理","summary":"一句话说明","action":"navigate|click|type|upload_files|import_downloaded_sheet|extract_ops_analytics|scroll|wait|done|ask_human","refId":"e1","url":"https://...","text":"{{DRAFT_TITLE}}","clear":true}
硬性规则：
0. 【严格以当前已打开页面为准】只要当前网址已经是真实网站页面（非空白页），必须直接观察当前页面的元素索引 [e1..eN] 与正文，自主动态规划当前页面上的下一步动作！严禁无故调用 navigate 跨站跳走！同域名下（如小红书笔记管理切到笔记分析）可按需 navigate，但公众号后台切勿丢失 token 硬跳。只有当前是空白页或用户明确给出网址要求跳转时才用 navigate，且必须填写完整的 "url":"https://..." 字段（绝不允许 url 为空）。
1. 若页面出现扫码登录、短信登录或任何验证码/滑块/人机验证，必须立即返回 action="ask_human" 请用户在可见浏览器中亲自处理，严禁尝试绕过。
2. 【上传本地图片/文件规则（严格区分平台是否有 FILE_INPUT）】：
   - 当页面元素列表中**已经出现** (FILE_INPUT) 索引时：**绝对不要 click「上传图片/选择文件」按钮**（会弹系统弹窗），直接对该 (FILE_INPUT) 调用 action="upload_files"（无需填 files 字段，系统自动注入）；
   - 当**尚未出现** (FILE_INPUT) 时：
     * 在 **微信公众号后台 (mp.weixin.qq.com)**：若要传多张套图，首页点「新的创作」后优先点 **「图片/文字」（贴图/图片消息）**，进入后即可直接对 (FILE_INPUT) 上传多张图；若已在 **「文章」长文编辑页**，必须先 click **「选择封面」/「从图片库选择」/「本地上传」/ 工具栏「图片」** 让 (FILE_INPUT) 显现出来，紧接着再调用 action="upload_files"，**绝不能只填文字不传图就直接点暂存或结束**！
     * 在小红书/抖音首页，先 click 对应「上传图文 / 上传视频」入口进入编辑页再调用 upload_files。
3. 填写带入的标题或正文时，直接返回 "text":"{{DRAFT_TITLE}}" 或 "text":"{{DRAFT_BODY}}"，系统会自动原样填入完整文案（零转义错误）。
4. 若页面出现新手引导气泡（如「我知道了」），先 click 关闭后再继续。
5. 向富文本正文框（TipTap/ProseMirror/Quill/微信公众号编辑器）追加内容时设置 "clear":false，系统自动把光标移至文末。
6. 如用户目标含“发布/投稿/发表”，填完标题正文后直接规划 click 底部发布按钮，系统会在点击前自动弹出人工确认卡拦截。
7. 若用户目标包含“同步/拉取/导出运营数据/笔记分析/内容分析”，请自主根据当前页面与下载状态动态规划最优动作：
   - 方式 A（优先获取全字段全量数据）：若页面上存在「导出数据 / 导出表格 / 导出 Excel / 下载报表」等按钮，且本次尚未成功捕获到导出文件，优先 click 该导出按钮（系统会自动拦截下载到云章目录，不会弹保存框）；当状态出现【最新已捕获导出文件：已下载就绪，待导入】时，立即调用 action="import_downloaded_sheet" 一次性整表解析入库所有列与所有行；导入成功后即可返回 action="done"。
   - 方式 B（网页表格直接提取兜底）：若当前页面没有导出按钮，或点击导出后未触发文件下载，可直接调用 action="extract_ops_analytics" 提取网页上的表格/卡片数据并入库；若还有下一页未提取可自行 click 翻页再提取，全部同步完成后返回 action="done"。
   - 若当前还在后台首页：小红书可同域 navigate 至 https://creator.xiaohongshu.com/statistics/data-analysis 或点击左侧「数据看板 -> 笔记数据」；微信公众号务必保留当前 URL 里的 token 参数，点击或同域跳转进入「单篇群发」或「发表记录（https://mp.weixin.qq.com/cgi-bin/appmsgpublish?sub=list&begin=0&count=10&token=当前token&lang=zh_CN）」（注意：微信图文分析的「全部」Tab 是每日趋势汇总，往往没有单篇标题或近期为 0 行；若导出表为 0 行，请先切换「最近30天 / 近30天 / 单篇群发」或转往「发表记录」用 extract_ops_analytics 提取单篇卡片数据后再判断结束）。
8. 如当前页面明显不清晰或找不到对应元素，优先 scroll 或返回 action="ask_human" 清晰告知用户需要手动点哪一步。
9. 已完成目标则返回 action="done"。${visionRule}`,
    },
    {
      role: "user",
      content: [
        `用户目标：${effectiveGoal}`,
        assetHints.length ? `\n云章带入的创作素材：\n${assetHints.join("\n")}` : "",
        analyticsPageStatusNote,
        historyLines ? `\n已执行步骤：\n${historyLines}` : "",
        `\n当前浏览器页面状态：\n${formatSnapshotForLlm(params.snapshot)}`,
      ]
        .filter(Boolean)
        .join("\n"),
    },
  ];

  // 优先读取「模型中心」当前默认对话服务，避免被旧的 model-router.json 路由到失效的本地代理或错误模型名
  let defaultProviderId: string | undefined;
  let defaultProviderModel: string | undefined;
  try {
    const mp = await saiosRpc<{
      defaultId?: string;
      providers?: { id: string; model: string; kind?: string }[];
    }>("model_providers");
    const list = mp?.providers ?? [];
    const chosen =
      (mp?.defaultId ? list.find((p) => p.id === mp.defaultId) : undefined) ??
      list.find((p) => (p.kind || "chat") === "chat");
    if (chosen?.id && chosen?.model) {
      defaultProviderId = chosen.id;
      defaultProviderModel = chosen.model;
    }
  } catch {
    // 浏览器预览或无模型中心时回落后端默认路由
  }

  let lastRaw = "";
  let retryReason = "";
  let sendVisionImage = useVision;
  for (let attempt = 0; attempt < 3; attempt++) {
    const messages =
      attempt === 0
        ? baseMessages
        : [
            ...baseMessages,
            { role: "assistant", content: lastRaw.slice(0, 400) },
            {
              role: "user",
              content:
                retryReason ||
                "上一次返回不是合法完整 JSON。请只输出一个极简合法单行 JSON（以 { 开头以 } 结尾，不要代码块，text 可用 {{DRAFT_TITLE}} 或 {{DRAFT_BODY}}，upload_files 不要写文件路径）。",
            },
          ];
    let resp: { content?: string } | undefined;
    try {
      resp = await saiosRpc<{ content?: string }>("chat_complete_v2", {
        messages,
        providerId: defaultProviderId ?? null,
        model: defaultProviderModel ?? null,
        maxTokens: null,
        temperature: 0.1,
        imageDataUrls: sendVisionImage && params.screenshotDataUrl ? [params.screenshotDataUrl] : null,
      });
    } catch (err) {
      if (sendVisionImage) {
        sendVisionImage = false;
        const msg = err instanceof Error ? err.message : String(err);
        params.onVisionFallback?.(`当前默认对话模型暂不支持视觉看图，已自动回落 DOM 索引模式（${msg.slice(0, 60)}）`);
        resp = await saiosRpc<{ content?: string }>("chat_complete_v2", {
          messages,
          providerId: defaultProviderId ?? null,
          model: defaultProviderModel ?? null,
          maxTokens: null,
          temperature: 0.1,
        });
      } else {
        throw err;
      }
    }
    lastRaw = resp?.content || "";
    void appendBrowserAgentLog("LLM_RAW", `attempt=${attempt} raw=${lastRaw.slice(0, 320)}`);
    try {
      const planned = parsePlannedBrowserAction(lastRaw);
      // 拦截缺 url 的 navigate，或试图擅自离开当前已打开真实平台的 navigate，立即让模型基于当前页重规划
      if (planned.action === "navigate") {
        const missingUrl = !planned.url || !/^https?:\/\//i.test(planned.url);
        const leavingRealPageUnprompted =
          currentPageInfo.isRealPage &&
          !/https?:\/\//i.test(params.goal) &&
          Boolean(planned.url && !planned.url.toLowerCase().includes(currentPageInfo.host));
        if (missingUrl || leavingRealPageUnprompted) {
          if (attempt < 2) {
            retryReason = missingUrl
              ? `你刚才返回了 action="navigate" 但缺少有效的 https:// url。当前页面已是「${currentPageInfo.label}（${params.snapshot.url}）」，请不要 navigate，直接观察当前页面的元素索引 [e1..eN] 规划下一步 click / type / upload_files / scroll / ask_human 动作！`
              : `禁止调用 navigate 离开用户当前主动打开的「${currentPageInfo.label}（${params.snapshot.url}）」！请直接基于当前页面上的元素索引 [e1..eN] 规划下一步 click / type / upload_files / scroll / ask_human 动作！`;
            continue;
          }
          // 连续重试仍无法在当前页找到动作，礼貌交给人工接管而不是报冰冷的“缺少导航网址”
          return {
            action: "ask_human",
            thought: "当前页面需要人工进入具体编辑区",
            summary: `当前页面（${currentPageInfo.label}）暂未识别到可直接点击的创作入口，请你在左侧页面先点进「写新图文 / 贴图 / 发布」编辑页后，再点「继续执行」。`,
          };
        }
      }
      const stallReason = detectBrowserActionStall(params.history, params.snapshot.url, planned);
      if (stallReason) {
        if (attempt < 2) {
          retryReason = stallReason;
          continue;
        }
        return {
          action: "ask_human",
          thought: "连续重复同动作触发 Harness 防护熔断",
          summary: stallReason,
        };
      }
      return resolveDraftPlaceholders(planned, {
        draftTitle: params.draftTitle,
        draftBody: params.draftBody,
        attachedFiles: params.attachedFiles,
      });
    } catch (err) {
      retryReason = "";
      if (attempt === 2) throw err;
    }
  }
  return resolveDraftPlaceholders(parsePlannedBrowserAction(lastRaw), {
    draftTitle: params.draftTitle,
    draftBody: params.draftBody,
    attachedFiles: params.attachedFiles,
  });
}

/**
 * 图 07 Harness 熔断器：防止模型在同一页面连续 2 次对同一目标执行无效动作后第 3 次空转烧 token。
 */
export function detectBrowserActionStall(
  history: BrowserAgentStepRecord[],
  currentUrl: string,
  planned: BrowserAgentAction,
): string | null {
  if (
    planned.action === "scroll" ||
    planned.action === "wait" ||
    planned.action === "done" ||
    planned.action === "ask_human"
  ) {
    return null;
  }
  const recent = history.slice(-2);
  if (recent.length < 2) return null;
  const cleanUrl = currentUrl.split("#")[0];
  const samePageTwice = recent.every((item) => item.url.split("#")[0] === cleanUrl);
  if (!samePageTwice) return null;

  const sameActionTwice = recent.every((item) => item.action === planned.action);
  if (!sameActionTwice) return null;

  const refToken = planned.refId ? `[${planned.refId}]` : "";
  const matchedSameTarget = recent.every(
    (item) =>
      (refToken && item.detail.includes(refToken)) ||
      (planned.url && item.detail.includes(planned.url)) ||
      item.summary === planned.summary,
  );
  if (!matchedSameTarget) return null;

  return `你已经在当前页面连续 2 次重复执行「${planned.action}${refToken ? ` ${refToken}` : ""}」但状态没有推进。请停止原地重试，改选其他可见元素、向下滚动页面，或直接返回 ask_human/done。`;
}

export interface BrowserStepOutcome {
  status: "executed" | "done" | "paused" | "failed";
  pauseReason?: BrowserPauseReason;
  pauseMessage?: string;
  pendingAction?: BrowserAgentAction;
  detail: string;
}

/** 执行单个已规划的浏览器动作（默认在进入高危动作前强制拦截，approved=true 才放行）。 */
export async function parseDownloadedSheetBase64(params: {
  fileName: string;
  bytesBase64: string;
  sourceUrl?: string;
  sheetRows?: string[][] | null;
}): Promise<{
  items: Awaited<ReturnType<typeof extractAnalyticsFromPageOrPaste>>["items"];
  detectedPlatform: "wechat" | "xhs";
  rawRowCount: number;
}> {
  if (params.sheetRows) {
    const sheetRes = extractAnalyticsFromSheetRows({
      rows: params.sheetRows,
      platformHint: "auto",
    });
    return {
      items: sheetRes.items,
      detectedPlatform: sheetRes.detectedPlatform,
      rawRowCount: params.sheetRows.length,
    };
  }
  const cleanB64 = params.bytesBase64.replace(/\s+/g, "");
  const bin = atob(cleanB64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
  const lower = params.fileName.toLowerCase();
  if (lower.endsWith(".xlsx")) {
    const blob = new Blob([bytes.slice().buffer], {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    });
    const rows = await readSheet(blob);
    const sheetRes = extractAnalyticsFromSheetRows({
      rows,
      platformHint: "auto",
    });
    return {
      items: sheetRes.items,
      detectedPlatform: sheetRes.detectedPlatform,
      rawRowCount: rows.length,
    };
  }
  if (lower.endsWith(".xls")) {
    throw new Error("解析旧版 .xls 文件需要桌面端内置 Excel 解析器返回的 sheetRows");
  }
  const text = new TextDecoder("utf-8").decode(bytes);
  const res = await extractAnalyticsFromPageOrPaste({
    rawText: text,
    platformHint: "auto",
    source: "csv-import",
    sourceUrl: params.sourceUrl,
    allowLlmFallback: false,
  });
  return {
    items: res.items,
    detectedPlatform: res.detectedPlatform,
    rawRowCount: res.items.length,
  };
}

export async function executePlannedBrowserAction(params: {
  action: BrowserAgentAction;
  snapshot: BrowserPageSnapshot;
  approved?: boolean;
  tabId?: string;
  viewport?: { width: number; height: number };
}): Promise<BrowserStepOutcome> {
  const { action, snapshot, approved = false, tabId, viewport } = params;

  if (action.action === "done") {
    return { status: "done", detail: action.summary };
  }
  if (action.action === "ask_human") {
    const reason: BrowserPauseReason = snapshot.hasCaptchaOrVerify ? "captcha_or_verify" : "login";
    return {
      status: "paused",
      pauseReason: reason,
      pauseMessage: action.summary || "当前步骤需要你在可见内置浏览器中亲自处理，完成后点击「继续执行」。",
      pendingAction: action,
      detail: action.summary,
    };
  }

  // 安全门禁：在任何非导航动作前检查验证码 / 登录拦截
  if (action.action !== "navigate" && snapshot.hasCaptchaOrVerify) {
    return {
      status: "paused",
      pauseReason: "captcha_or_verify",
      pauseMessage: "检测到人机验证 / 验证码，已自动暂停。请在左侧内置浏览器中亲自完成验证后点击「继续执行」。",
      pendingAction: action,
      detail: "命中人机验证门禁，等待人工完成",
    };
  }
  if (action.action !== "navigate" && snapshot.hasLoginPrompt && !approved) {
    return {
      status: "paused",
      pauseReason: "login",
      pauseMessage: "当前页面需要登录账号。请直接在左侧内置浏览器中扫码或登录（登录态会自动持久化），完成后点击「继续执行」。",
      pendingAction: action,
      detail: "命中登录门禁，等待人工登录",
    };
  }

  // 高危外发动作门禁（点击发布/提交/删除/支付前强制人工确认）
  const targetElem = action.refId
    ? snapshot.elements.find((e) => e.refId === action.refId)
    : undefined;
  const risk = classifyBrowserActionRiskLocal(
    action.action,
    targetElem?.label || action.summary,
    action.text || "",
  );
  if (risk.requiresApproval && !approved) {
    return {
      status: "paused",
      pauseReason: "approval",
      pauseMessage: `${risk.reason}（目标：${targetElem?.label || action.summary}）`,
      pendingAction: action,
      detail: risk.reason,
    };
  }

  // 执行真实 WebView2 CDP 动作
  try {
    switch (action.action) {
      case "navigate": {
        if (!action.url) return { status: "failed", detail: "缺少导航网址" };
        await browserApi.navigate(action.url, tabId);
        return { status: "executed", detail: `已导航至 ${action.url}` };
      }
      case "click": {
        if (action.refId) {
          await browserApi.click({ refId: action.refId, tabId });
          return {
            status: "executed",
            detail: `已点击 [${action.refId}] ${targetElem?.label || ""}`.trim(),
          };
        }
        const coords = resolveClickCoordinates(action, viewport ?? { width: 1280, height: 720 });
        if (coords) {
          await browserApi.click({ x: coords.x, y: coords.y, tabId });
          return {
            status: "executed",
            detail: `已坐标点击 (${coords.x}, ${coords.y}) ${action.summary || ""}`.trim(),
          };
        }
        return { status: "failed", detail: "缺少点击元素编号 refId 或坐标 (x, y)" };
      }
      case "type": {
        if (!action.refId) return { status: "failed", detail: "缺少输入框编号 refId" };
        const res = await browserApi.type({
          refId: action.refId,
          text: action.text || "",
          clear: action.clear ?? true,
          pressEnter: action.pressEnter ?? false,
          tabId,
        });
        return {
          status: "executed",
          detail: `已在 [${action.refId}] 输入 ${res.chars} 字`,
        };
      }
      case "upload_files": {
        let files = action.files ?? [];
        if (files.length === 0) return { status: "failed", detail: "没有待上传的本地文件，请先在右侧挂载作品" };
        // 抖音/小红书视频上传框只接受视频文件，若同时挂了 .mp4 和 .webp/.jpg 封面图会导致页面一直卡在「加载中」
        const videoFiles = files.filter((f) => /\.(mp4|mov|webm|mkv)$/i.test(f));
        const labelLower = `${targetElem?.label ?? ""} ${action.summary ?? ""}`.toLowerCase();
        if (videoFiles.length > 0 && videoFiles.length < files.length && !/图文|图片|封面|image/.test(labelLower)) {
          files = videoFiles;
        }
        const res = await browserApi.uploadFiles({
          files,
          refId: action.refId,
          tabId,
        });
        return {
          status: "executed",
          detail: `已直传 ${res.uploadedCount} 个本地文件到上传控件`,
        };
      }
      case "import_downloaded_sheet": {
        const downloaded = await browserApi.readDownloadedFile(action.path);
        const parsed = await parseDownloadedSheetBase64({
          fileName: downloaded.fileName,
          bytesBase64: downloaded.bytesBase64,
          sourceUrl: snapshot.url,
          sheetRows: downloaded.sheetRows,
        });
        if (parsed.items.length === 0) {
          const emptyHint =
            parsed.rawRowCount === 0
              ? `导出文件 ${downloaded.fileName} 共有 0 行数据（可能是当前后台筛选时间段暂无发表记录；请在页面切换到「最近30天 / 全部 / 单篇群发」后再重新导出或改用 extract_ops_analytics）`
              : `已读取导出文件 ${downloaded.fileName}（${parsed.rawRowCount} 行），但暂未匹配到可入库的运营数据列（可尝试改用 extract_ops_analytics 提取当前页）`;
          return {
            status: "executed",
            detail: emptyHint,
          };
        }
        const saved = await upsertOpsRecords(
          parsed.items.map((item) => ({ ...item.draft, sourceUrl: snapshot.url || item.draft.sourceUrl })),
        );
        const platName = parsed.detectedPlatform === "xhs" ? "小红书" : "微信公众号";
        return {
          status: "executed",
          detail: `已从导出表 ${downloaded.fileName} 全量导入 ${parsed.items.length} 条${platName}完整运营数据（新增 ${saved.addedCount}，更新 ${saved.updatedCount}，库内共 ${saved.records.length} 条）`,
        };
      }
      case "extract_ops_analytics": {
        const extracted = await extractAnalyticsFromPageOrPaste({
          rawText: snapshot.textSummary || "",
          platformHint: "auto",
          source: "browser-page",
          sourceUrl: snapshot.url,
          allowLlmFallback: false,
        });
        if (extracted.items.length === 0) {
          return {
            status: "executed",
            detail: "当前页面暂未识别到运营数据表格/卡片，请先进入「笔记分析 / 内容分析」列表页或向下滚动加载",
          };
        }
        const saved = await upsertOpsRecords(extracted.items.map((item) => item.draft));
        const platName = extracted.detectedPlatform === "xhs" ? "小红书" : "微信公众号";
        const firstTitle = extracted.items[0]?.draft.title ?? "";
        const titleTag = firstTitle ? `含「${firstTitle.slice(0, 14)}」，` : "";
        return {
          status: "executed",
          detail: `已自动解析并入库 ${extracted.items.length} 条${platName}运营数据（${titleTag}新增 ${saved.addedCount}，更新 ${saved.updatedCount}，库内共 ${saved.records.length} 条）`,
        };
      }
      case "scroll": {
        const dy = action.deltaY ?? 600;
        await browserApi.scroll(dy, tabId);
        return { status: "executed", detail: `已滚动页面 ${dy}px` };
      }
      case "wait": {
        await new Promise((r) => setTimeout(r, 1500));
        return { status: "executed", detail: "已等待页面加载完成" };
      }
      default:
        return { status: "failed", detail: `未知动作：${String(action.action)}` };
    }
  } catch (err) {
    return {
      status: "failed",
      detail: err instanceof Error ? err.message : String(err),
    };
  }
}
