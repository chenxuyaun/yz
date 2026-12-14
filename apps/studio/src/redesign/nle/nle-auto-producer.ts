/**
 * 云章「AI 全自动多轨制片与跨工作台转工程引擎」
 *
 * 1. Voice-Master 声画对齐全自动出片（主题/文案 -> 分镜脚本 -> 逐镜 TTS 配音定轴 -> AI 生图/素材混剪 -> 四轨工程）
 * 2. 图文工坊 EditorialDeck -> 四轨可编辑工程（卡面 PNG + 逐页旁白与字幕）
 * 3. 剧集工作台 StoryDetailResponse -> 四轨可编辑工程（视频/关键帧 + 对白音频/自动补配）
 * 4. 音画节奏一键对齐（按 A1 口播段边界重算 V1 镜头时长并补偿 xfade 转场重叠）
 */
import { inTauri } from "../../lib/api-base";
import { chatComplete } from "../../lib/api-chat";
import { queryJob, submitJob } from "../../lib/api-jobs";
import type { EditorialCardPage, EditorialDeck } from "../editorial-studio/editorial-types";
import type { StoryDetailResponse, StoryShotView } from "../story-video-api";
import {
  generateNleI2vClip,
  importNleMediaFile,
  narrateNleTts,
  probeNleVideoService,
  type NleNarrateCueItem,
  type NleNarrateResponse,
} from "./nle-api";
import {
  computeV1TimelineLayout,
  createEmptyNleProject,
  makeNleId,
} from "./nle-engine";
import type {
  NleAudioClip,
  NleMediaAsset,
  NleProjectState,
  NleRatio,
  NleSubtitleCue,
  NleSubtitlePreset,
  NleTransitionKind,
  NleVideoClip,
} from "./nle-types";

export type AutoProduceVisualMode = "ai_images" | "ai_videos" | "reuse_assets";
export type AutoProduceStage = "planning" | "narrating" | "imaging" | "assembling" | "done";

export interface AutoProduceShotSpec {
  id: string;
  label: string;
  narrationText: string;
  imagePrompt: string;
  transitionAfter: NleTransitionKind;
}

export interface AutoProducePlan {
  title: string;
  ratio: NleRatio;
  subtitlePreset: NleSubtitlePreset;
  visualStylePrompt: string;
  shots: AutoProduceShotSpec[];
  usedFallback: boolean;
}

export interface AutoProduceProgress {
  stage: AutoProduceStage;
  current: number;
  total: number;
  message: string;
}

export interface AutoProduceVisualOutcome {
  shotId: string;
  status: "generated" | "reused" | "missing";
  sourcePath: string | null;
  note?: string;
}

export interface AutoProduceResult {
  project: NleProjectState;
  plan: AutoProducePlan;
  visualOutcomes: AutoProduceVisualOutcome[];
  warnings: string[];
}

export interface AutoProduceDeps {
  llmComplete?: (prompt: string, system: string) => Promise<string | null>;
  narrateTts?: (text: string, voice?: string) => Promise<NleNarrateResponse>;
  generateImage?: (
    prompt: string,
    ratio: NleRatio,
    signal?: AbortSignal,
    sourceImages?: string[],
  ) => Promise<{ ok: boolean; path?: string; error?: string }>;
  generateVideoClip?: (
    request: {
      prompt: string;
      firstFramePath?: string;
      ratio: NleRatio;
      durationSec?: number;
    },
    signal?: AbortSignal,
  ) => Promise<{ ok: boolean; path?: string; error?: string }>;
  importMedia?: (path: string) => Promise<NleMediaAsset>;
}

const ROUND3 = (n: number) => Math.round(n * 1000) / 1000;
const VALID_TRANSITIONS = new Set<NleTransitionKind>([
  "none",
  "fade",
  "slide",
  "up",
  "zoom",
  "wipe",
  "dissolve",
  "flash",
]);

function normalizeTransition(raw?: string | null, fallback: NleTransitionKind = "dissolve"): NleTransitionKind {
  const clean = (raw ?? "").trim().toLowerCase() as NleTransitionKind;
  if (VALID_TRANSITIONS.has(clean)) return clean;
  if (clean.includes("fade")) return "fade";
  if (clean.includes("wipe")) return "wipe";
  if (clean.includes("slide")) return "slide";
  if (clean.includes("zoom")) return "zoom";
  return fallback;
}

/**
 * 计算与 Rust `nle::build_nle_filter_graph` / TS `computeV1TimelineLayout` 严格消除漂移的镜头时长：
 * 当第 i 段镜头后接转场 `td` 且 `td <= min(effDur*0.45, nextEff*0.45)` 时，
 * 将第 i 段的 `clipSpanSec` 设为 `targetAdvanceSec + td`，使第 i+1 段精确落在 `cursor_i + targetAdvanceSec` 上。
 */
export function computeOverlapCompensatedSpan(
  targetAdvanceSec: number,
  nextTargetAdvanceSec: number,
  requestedTransition: NleTransitionKind,
  requestedTransitionDuration = 0.4,
): {
  clipSpanSec: number;
  transitionAfter: NleTransitionKind;
  transitionDuration: number;
} {
  const safeTarget = Math.max(0.4, ROUND3(targetAdvanceSec));
  if (
    requestedTransition === "none" ||
    safeTarget < 0.75 ||
    nextTargetAdvanceSec < 0.75
  ) {
    return {
      clipSpanSec: safeTarget,
      transitionAfter: "none",
      transitionDuration: 0.4,
    };
  }

  // 要保证 computeV1TimelineLayout 中 overlapAfter === td（不被 0.45 倍率截断），需：
  // 1) td <= (safeTarget + td) * 0.45  => td <= safeTarget * 0.818
  // 2) td <= nextTargetAdvanceSec * 0.44（留 1% 浮点安全余量）
  const maxBySelf = safeTarget * 0.65;
  const maxByNext = nextTargetAdvanceSec * 0.44;
  const safeTd = ROUND3(Math.min(requestedTransitionDuration, 2, maxBySelf, maxByNext));
  if (safeTd < 0.15) {
    return {
      clipSpanSec: safeTarget,
      transitionAfter: "none",
      transitionDuration: 0.4,
    };
  }

  return {
    clipSpanSec: ROUND3(safeTarget + safeTd),
    transitionAfter: requestedTransition,
    transitionDuration: safeTd,
  };
}

function splitScriptIntoShotTexts(rawText: string, targetShots: number): string[] {
  const clean = rawText
    .replace(/\r\n/g, "\n")
    .replace(/[ \t]+/g, " ")
    .trim();
  if (!clean) {
    return [
      "今天用一套高效的方法，把复杂问题一次讲透。",
      "很多人一开始就忽略了真正决定上限的关键细节。",
      "把核心步骤拆成可执行动作，哪怕新手也能立刻上手。",
      "收藏这条内容，下次需要时直接对照实操。",
    ];
  }

  const chunks = clean
    .split(/[\n。！？!?；;]+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 2);

  if (chunks.length >= 3) {
    // 若句子过多，邻近合并到目标镜头数附近（最多 8 镜）
    const cap = Math.max(3, Math.min(8, targetShots));
    if (chunks.length <= cap) return chunks;
    const perGroup = Math.ceil(chunks.length / cap);
    const merged: string[] = [];
    for (let i = 0; i < chunks.length; i += perGroup) {
      merged.push(chunks.slice(i, i + perGroup).join("，"));
    }
    return merged.slice(0, 8);
  }

  // 短文本按逗号或长度拆分为 4 段口播脚本
  const subParts = clean
    .split(/[，,、]+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 2);
  if (subParts.length >= 4) {
    return subParts.slice(0, Math.min(7, subParts.length));
  }

  const topicHead = clean.slice(0, 38);
  return [
    `很多人都在聊${topicHead}，但真正用对方法的人不到一成。`,
    `先说最核心的结论：围绕${topicHead}，一定要先抓关键主线。`,
    "把繁琐步骤精简成标准动作后，效率和稳定性都会明显提升。",
    `现在就可以对照这套思路试试看，欢迎在评论区聊聊你的实践结果。`,
  ];
}

export function buildFallbackAutoProducePlan(
  topicOrScript: string,
  opts?: {
    ratio?: NleRatio;
    subtitlePreset?: NleSubtitlePreset;
    targetShots?: number;
  },
): AutoProducePlan {
  const clean = topicOrScript.trim();
  const segments = splitScriptIntoShotTexts(clean, opts?.targetShots ?? 5);
  const firstLine = clean.split(/[\n。！？!?]/)[0]?.trim() || "AI 全自动短片";
  const title = firstLine.length > 24 ? `${firstLine.slice(0, 23)}…` : firstLine;

  const visualStylePrompt =
    "editorial cinematic photography, natural lighting, crisp composition, rich texture, no text, no watermark";

  const shots: AutoProduceShotSpec[] = segments.map((line, idx) => ({
    id: makeNleId("shot"),
    label: idx === 0 ? "开篇钩子" : idx === segments.length - 1 ? "总结收尾" : `分镜 ${idx + 1}`,
    narrationText: line,
    imagePrompt: `Visual scene illustrating: ${line}. ${title}. Cinematic photography, high detail, clear subject, no embedded text.`,
    transitionAfter: idx < segments.length - 1 ? "dissolve" : "none",
  }));

  return {
    title,
    ratio: opts?.ratio ?? "9:16",
    subtitlePreset: opts?.subtitlePreset ?? "douyin",
    visualStylePrompt,
    shots,
    usedFallback: true,
  };
}

/**
 * 第一阶段：调用 LLM 将主题或文稿策划为分镜配音脚本（失败自动退回确定性规则拆分）。
 */
export async function planFullAutoVideoScript(
  topicOrScript: string,
  opts?: {
    ratio?: NleRatio;
    subtitlePreset?: NleSubtitlePreset;
    targetShots?: number;
    deps?: Pick<AutoProduceDeps, "llmComplete">;
  },
): Promise<AutoProducePlan> {
  const fallback = buildFallbackAutoProducePlan(topicOrScript, opts);
  const targetCount = Math.max(3, Math.min(8, opts?.targetShots ?? 5));

  const systemPrompt = [
    "你是云章短视频编导兼画面提示词导演。",
    "把用户输入的主题或文稿拆成适合逐句配音和配图的分镜脚本，严格只输出 JSON（不要代码块）：",
    '{"title":"短片标题(<=20字)","visualStylePrompt":"统一英文视觉风格描述(不含文字水印)","shots":[{"label":"镜头短名","narrationText":"自然口语化的单镜旁白(12-45字)","imagePrompt":"对应画面英文生图提示词(具体景别/主体/光线/氛围, no text)","transitionAfter":"dissolve|fade|slide|zoom|none"}]}',
    `要求：共 ${targetCount} 个镜头；最后一镜 transitionAfter 必须为 "none"；口播连起来通顺抓人。`,
  ].join("\n");

  const userPrompt = [
    `目标画幅：${opts?.ratio ?? "9:16"}`,
    `字幕风格：${opts?.subtitlePreset ?? "douyin"}`,
    `用户主题或完整文案：\n${topicOrScript.trim() || "日常高效创作指南"}`,
  ].join("\n");

  try {
    const raw = opts?.deps?.llmComplete
      ? await opts.deps.llmComplete(userPrompt, systemPrompt)
      : (await chatComplete(userPrompt, systemPrompt, { tier: "balanced", temperature: 0.35 }))?.text ?? null;
    if (!raw) return fallback;
    const sIdx = raw.indexOf("{");
    const eIdx = raw.lastIndexOf("}");
    if (sIdx < 0 || eIdx <= sIdx) return fallback;
    const parsed = JSON.parse(raw.slice(sIdx, eIdx + 1)) as {
      title?: string;
      visualStylePrompt?: string;
      shots?: Array<{
        label?: string;
        narrationText?: string;
        imagePrompt?: string;
        transitionAfter?: string;
      }>;
    };
    if (!Array.isArray(parsed.shots) || parsed.shots.length === 0) return fallback;

    const validShots = parsed.shots
      .map((s, idx) => {
        const text = (s.narrationText ?? "").trim();
        if (!text) return null;
        return {
          id: makeNleId("shot"),
          label: (s.label ?? "").trim() || `镜头 ${idx + 1}`,
          narrationText: text,
          imagePrompt:
            (s.imagePrompt ?? "").trim() ||
            `Cinematic scene representing: ${text}, clean composition, no text, no watermark`,
          transitionAfter: normalizeTransition(s.transitionAfter, "dissolve"),
        } satisfies AutoProduceShotSpec;
      })
      .filter((s): s is AutoProduceShotSpec => s !== null)
      .slice(0, 8);

    if (validShots.length === 0) return fallback;
    validShots[validShots.length - 1].transitionAfter = "none";

    return {
      title: (parsed.title ?? "").trim() || fallback.title,
      ratio: opts?.ratio ?? fallback.ratio,
      subtitlePreset: opts?.subtitlePreset ?? fallback.subtitlePreset,
      visualStylePrompt: (parsed.visualStylePrompt ?? "").trim() || fallback.visualStylePrompt,
      shots: validShots,
      usedFallback: false,
    };
  } catch {
    return fallback;
  }
}

function mapRatioForImageJob(ratio: NleRatio): string {
  if (ratio === "16:9") return "16:9";
  if (ratio === "1:1") return "1:1";
  return "9:16";
}

export async function generateShotImageViaJobs(
  prompt: string,
  ratio: NleRatio,
  signal?: AbortSignal,
  sourceImages?: string[],
): Promise<{ ok: boolean; path?: string; error?: string }> {
  if (!inTauri) {
    return { ok: false, error: "AI 生图需要在桌面端运行" };
  }
  try {
    const cleanRefs = (sourceImages ?? []).map((s) => s.trim()).filter(Boolean);
    const ids = await submitJob({
      prompt,
      ratio: mapRatioForImageJob(ratio),
      longEdge: 1280,
      count: 1,
      ...(cleanRefs[0] ? { sourceImage: cleanRefs[0] } : {}),
      ...(cleanRefs.length > 0 ? { sourceImages: cleanRefs } : {}),
    });
    const jobId = ids?.[0];
    if (!jobId) {
      return { ok: false, error: "图片模型服务未就绪，请在「设置 → 模型中心」检查出图服务" };
    }
    const started = Date.now();
    const timeoutMs = 180_000;
    while (Date.now() - started < timeoutMs) {
      if (signal?.aborted) {
        return { ok: false, error: "已取消生成" };
      }
      const res = await queryJob(jobId);
      const job = res?.job;
      if (!job) {
        return { ok: false, error: res?.note ?? "未找到出图任务记录" };
      }
      const st = (job.status ?? "").trim().toLowerCase();
      if (st === "完成" || st === "succeeded" || st === "done") {
        return job.resultPath
          ? { ok: true, path: job.resultPath }
          : { ok: false, error: "任务已完成但未产出文件" };
      }
      if (st === "失败" || st === "已取消" || st === "failed" || st === "cancelled" || st === "canceled") {
        return { ok: false, error: job.message || "AI 出图任务失败或已取消" };
      }
      await new Promise((r) => setTimeout(r, 800));
    }
    return { ok: false, error: "AI 出图等待超时" };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

function shiftCuesToOffset(cues: NleNarrateCueItem[], offsetSec: number, speaker?: string): NleSubtitleCue[] {
  return cues.map((cue) => ({
    id: makeNleId("sub"),
    start: ROUND3(offsetSec + cue.start),
    end: ROUND3(Math.max(offsetSec + cue.start + 0.15, offsetSec + cue.end)),
    text: cue.text,
    ...(speaker ? { speaker } : {}),
    ...(Array.isArray(cue.words) && cue.words.length > 0
      ? {
          words: cue.words.map((w) => ({
            start: ROUND3(offsetSec + w.start),
            end: ROUND3(offsetSec + w.end),
            word: w.word,
          })),
        }
      : {}),
  }));
}

function createV1ClipFromAsset(
  asset: NleMediaAsset,
  spanSec: number,
  label: string,
  transitionAfter: NleTransitionKind,
  transitionDuration: number,
  fit: "cover" | "contain" = "cover",
): NleVideoClip {
  if (asset.mediaType === "image") {
    return {
      id: makeNleId("vclip"),
      assetId: asset.id,
      sourcePath: asset.sourcePath,
      mediaType: "image",
      label,
      sourceStart: 0,
      sourceEnd: ROUND3(Math.max(0.4, spanSec)),
      sourceDuration: ROUND3(Math.max(5, spanSec)),
      speed: 1,
      volume: 1,
      fit,
      transitionAfter,
      transitionDuration,
      hasAudio: false,
      thumbs: asset.thumbs,
    };
  }

  // 视频素材若短于目标 spanSec，通过适当放慢速率（最低 0.5x）尽量贴合声画时长
  const rawMax = Math.max(0.4, asset.durationSec || 4);
  let speed = 1;
  let sourceEnd = Math.min(rawMax, spanSec);
  if (rawMax < spanSec) {
    speed = ROUND3(Math.max(0.5, rawMax / spanSec));
    sourceEnd = rawMax;
  }
  return {
    id: makeNleId("vclip"),
    assetId: asset.id,
    sourcePath: asset.sourcePath,
    mediaType: "video",
    label,
    sourceStart: 0,
    sourceEnd: ROUND3(sourceEnd),
    sourceDuration: rawMax,
    speed,
    volume: 0.2,
    fit,
    transitionAfter,
    transitionDuration,
    hasAudio: asset.hasAudio,
    thumbs: asset.thumbs,
  };
}

export interface ProduceFullAutoInput {
  topicOrScript: string;
  editedPlan?: AutoProducePlan;
  ratio?: NleRatio;
  subtitlePreset?: NleSubtitlePreset;
  voice?: string;
  visualMode?: AutoProduceVisualMode;
  existingAssets?: NleMediaAsset[];
  bgmAsset?: NleMediaAsset | null;
}

/**
 * Voice-Master 声画同步全自动出片核心执行器：
 * Step 1 规划脚本（或使用用户微调后的脚本）
 * Step 2 逐镜合成旁白确定真实物理时长，并按累计偏移写入 A1 + T1
 * Step 3 为每镜准备视觉素材（AI 出图或复用已有视觉素材，失败如实记录不伪造）
 * Step 4 按 xfade 重叠补偿构建锁定声画边界的 V1 与可选 A2 BGM
 */
export async function produceFullAutoNleProject(
  input: ProduceFullAutoInput,
  onProgress?: (p: AutoProduceProgress) => void,
  signal?: AbortSignal,
  deps?: AutoProduceDeps,
): Promise<AutoProduceResult> {
  const narrate = deps?.narrateTts ?? narrateNleTts;
  const importMedia = deps?.importMedia ?? importNleMediaFile;
  const genImage = deps?.generateImage ?? generateShotImageViaJobs;
  const genVideo =
    deps?.generateVideoClip ??
    (async (req, sig) => {
      if (!inTauri) return { ok: false, error: "AI 视频生成需要在桌面端运行" };
      if (sig?.aborted) return { ok: false, error: "已取消生成" };
      try {
        const res = await generateNleI2vClip({
          prompt: req.prompt,
          firstFramePath: req.firstFramePath,
          ratio: req.ratio,
          durationSec: req.durationSec,
        });
        return { ok: true, path: res.videoPath };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    });
  const visualMode: AutoProduceVisualMode = input.visualMode ?? "ai_images";
  const warnings: string[] = [];
  let videoEngineReady = false;
  if (visualMode === "ai_videos") {
    if (deps?.generateVideoClip) {
      videoEngineReady = true;
    } else if (inTauri) {
      const status = await probeNleVideoService().catch(() => null);
      videoEngineReady = Boolean(status?.configured);
    }
    if (!videoEngineReady) {
      warnings.push("未配置外部视频模型，自动退回高清关键帧 + 2×超采样运镜");
    }
  }

  if (signal?.aborted) throw new Error("已取消全自动出片");

  onProgress?.({
    stage: "planning",
    current: 0,
    total: 1,
    message: input.editedPlan ? "载入分镜脚本…" : "正在策划分镜脚本与画面提示词…",
  });

  const plan =
    input.editedPlan ??
    (await planFullAutoVideoScript(input.topicOrScript, {
      ratio: input.ratio,
      subtitlePreset: input.subtitlePreset,
      deps,
    }));

  const targetRatio = input.ratio ?? plan.ratio ?? "9:16";
  const targetPreset = input.subtitlePreset ?? plan.subtitlePreset ?? "douyin";
  const totalShots = plan.shots.length;
  if (totalShots === 0) {
    throw new Error("未生成有效分镜，请补充主题或文稿内容后重试");
  }

  // Step 2: 逐镜合成配音（Voice-Master 真相源）
  const shotAudios: Array<{
    shot: AutoProduceShotSpec;
    tts: NleNarrateResponse;
    asset: NleMediaAsset;
    timelineStart: number;
  }> = [];
  let cursor = 0;

  for (let i = 0; i < totalShots; i++) {
    if (signal?.aborted) throw new Error("已取消全自动出片");
    const shot = plan.shots[i];
    onProgress?.({
      stage: "narrating",
      current: i + 1,
      total: totalShots,
      message: `正在合成第 ${i + 1}/${totalShots} 镜配音：${shot.label}`,
    });

    const tts = await narrate(shot.narrationText, input.voice);
    let audioAsset: NleMediaAsset;
    try {
      audioAsset = await importMedia(tts.audioPath);
    } catch {
      audioAsset = {
        id: makeNleId("asset"),
        name: `${shot.label}-配音`,
        sourcePath: tts.audioPath,
        mediaType: "audio",
        durationSec: Math.max(0.5, tts.durationSec),
        hasAudio: true,
        thumbs: [],
        addedAt: Date.now(),
      };
    }

    shotAudios.push({
      shot,
      tts,
      asset: audioAsset,
      timelineStart: ROUND3(cursor),
    });
    cursor = ROUND3(cursor + Math.max(0.5, tts.durationSec));
  }

  // Step 3: 逐镜匹配/生成视觉画面
  const reusableVisuals = (input.existingAssets ?? []).filter((a) => a.mediaType !== "audio");
  const continuityRefs = reusableVisuals
    .filter((a) => a.mediaType === "image")
    .slice(0, 2)
    .map((a) => a.sourcePath);
  const shotAssets: Array<NleMediaAsset | null> = [];
  const visualOutcomes: AutoProduceVisualOutcome[] = [];
  let reuseCursor = 0;

  for (let i = 0; i < totalShots; i++) {
    if (signal?.aborted) throw new Error("已取消全自动出片");
    const shot = plan.shots[i];
    if (visualMode === "ai_images" || visualMode === "ai_videos") {
      onProgress?.({
        stage: "imaging",
        current: i + 1,
        total: totalShots,
        message:
          visualMode === "ai_videos" && videoEngineReady
            ? `正在生成第 ${i + 1}/${totalShots} 镜 AI 动态视频：${shot.label}`
            : `正在为第 ${i + 1}/${totalShots} 镜生成配图：${shot.label}`,
      });
      const fullPrompt = `${plan.visualStylePrompt}. ${shot.imagePrompt}`.trim();
      const prevImgRef = shotAssets
        .slice()
        .reverse()
        .find((a) => a?.mediaType === "image")?.sourcePath;
      const refsForShot = prevImgRef ? [prevImgRef] : continuityRefs;
      const imgRes = await genImage(fullPrompt, targetRatio, signal, refsForShot);
      if (imgRes.ok && imgRes.path) {
        let finalPath = imgRes.path;
        if (visualMode === "ai_videos" && videoEngineReady) {
          const vidRes = await genVideo(
            {
              prompt: `${shot.label}, ${fullPrompt}`,
              firstFramePath: imgRes.path,
              ratio: targetRatio,
              durationSec: 5,
            },
            signal,
          );
          if (vidRes.ok && vidRes.path) {
            finalPath = vidRes.path;
          } else {
            warnings.push(
              `镜头「${shot.label}」I2V 视频生成降级为首帧动效：${vidRes.error || "未知原因"}`,
            );
          }
        }
        try {
          const imported = await importMedia(finalPath);
          shotAssets.push(imported);
          visualOutcomes.push({
            shotId: shot.id,
            status: "generated",
            sourcePath: imported.sourcePath,
          });
          continue;
        } catch (err) {
          warnings.push(
            `镜头「${shot.label}」生成文件入库失败：${err instanceof Error ? err.message : String(err)}`,
          );
        }
      } else {
        warnings.push(`镜头「${shot.label}」AI 出图失败：${imgRes.error || "未知原因"}`);
      }
    }

    if (reusableVisuals.length > 0) {
      const reused = reusableVisuals[reuseCursor % reusableVisuals.length];
      reuseCursor += 1;
      shotAssets.push(reused);
      visualOutcomes.push({
        shotId: shot.id,
        status: "reused",
        sourcePath: reused.sourcePath,
        note: visualMode === "ai_images" ? "出图不可用，已顺延复用素材箱画面" : undefined,
      });
    } else {
      shotAssets.push(null);
      visualOutcomes.push({
        shotId: shot.id,
        status: "missing",
        sourcePath: null,
        note: "未配置出图服务且素材箱暂无可用视觉素材",
      });
    }
  }

  // Step 4: 按 A1 配音时长锁死 V1（带 xfade 重叠补偿）+ 构建四轨工程
  onProgress?.({
    stage: "assembling",
    current: 1,
    total: 1,
    message: "正在组装声画对齐的 V1 / A1 / A2 / T1 多轨工程…",
  });

  const project = createEmptyNleProject(plan.title);
  project.ratio = targetRatio;
  project.subtitleMode = "burn";
  project.subtitlePreset = targetPreset;

  const assetDedupe = new Map<string, NleMediaAsset>();
  for (const a of input.existingAssets ?? []) {
    assetDedupe.set(a.sourcePath, a);
  }
  for (const sa of shotAudios) {
    assetDedupe.set(sa.asset.sourcePath, sa.asset);
  }
  for (const va of shotAssets) {
    if (va) assetDedupe.set(va.sourcePath, va);
  }
  if (input.bgmAsset) {
    assetDedupe.set(input.bgmAsset.sourcePath, input.bgmAsset);
  }
  project.assets = Array.from(assetDedupe.values());

  // 组装 A1 与 T1
  const voiceoverTrack: NleAudioClip[] = [];
  const subtitleTrack: NleSubtitleCue[] = [];
  for (const sa of shotAudios) {
    const dur = ROUND3(Math.max(0.5, sa.tts.durationSec));
    voiceoverTrack.push({
      id: makeNleId("vo"),
      assetId: sa.asset.id,
      sourcePath: sa.asset.sourcePath,
      label: sa.shot.label,
      timelineStart: sa.timelineStart,
      sourceStart: 0,
      sourceEnd: dur,
      sourceDuration: dur,
      volume: 1,
      fadeIn: 0.04,
      fadeOut: 0.05,
      duckOnSpeech: false,
      ...(sa.asset.waveformPeaks ? { waveformPeaks: sa.asset.waveformPeaks } : {}),
    });
    const cues =
      sa.tts.cues.length > 0
        ? sa.tts.cues
        : [{ start: 0, end: dur, text: sa.shot.narrationText }];
    subtitleTrack.push(...shiftCuesToOffset(cues, sa.timelineStart));
  }
  project.voiceoverTrack = voiceoverTrack;
  project.subtitleTrack = subtitleTrack;

  // 组装 V1（当至少全部或部分镜头有视觉素材时；若全部 missing 则提醒用户补充画面）
  const videoTrack: NleVideoClip[] = [];
  const presentIndices = shotAssets
    .map((a, idx) => (a ? idx : -1))
    .filter((idx) => idx >= 0);

  if (presentIndices.length > 0) {
    // 若仅有部分镜头成功出图，用相邻已有画面兜底覆盖缺失镜位，保持时间线连续
    for (let i = 0; i < totalShots; i++) {
      const asset = shotAssets[i] ?? shotAssets[presentIndices[i % presentIndices.length]]!;
      const curDur = Math.max(0.5, shotAudios[i].tts.durationSec);
      const nextDur =
        i < totalShots - 1 ? Math.max(0.5, shotAudios[i + 1].tts.durationSec) : 0;
      const comp =
        i < totalShots - 1
          ? computeOverlapCompensatedSpan(curDur, nextDur, plan.shots[i].transitionAfter, 0.4)
          : { clipSpanSec: ROUND3(curDur), transitionAfter: "none" as const, transitionDuration: 0.4 };

      videoTrack.push(
        createV1ClipFromAsset(
          asset,
          comp.clipSpanSec,
          plan.shots[i].label,
          comp.transitionAfter,
          comp.transitionDuration,
          "cover",
        ),
      );
    }
  } else {
    warnings.push("配音与字幕已就绪，请从「素材箱」导入画面或配好图片模型后再合成 V1 轨道。");
  }
  project.videoTrack = videoTrack;

  if (input.bgmAsset && input.bgmAsset.durationSec > 0.3) {
    const totalTimelineSec = Math.max(cursor, 1);
    const bgmUseEnd = ROUND3(Math.min(input.bgmAsset.durationSec, totalTimelineSec));
    project.bgmTrack = [
      {
        id: makeNleId("bgm"),
        assetId: input.bgmAsset.id,
        sourcePath: input.bgmAsset.sourcePath,
        label: input.bgmAsset.name.replace(/\.[^.]+$/, ""),
        timelineStart: 0,
        sourceStart: 0,
        sourceEnd: bgmUseEnd,
        sourceDuration: input.bgmAsset.durationSec,
        volume: 0.32,
        fadeIn: 0.8,
        fadeOut: Math.min(1.5, bgmUseEnd * 0.25),
        duckOnSpeech: true,
        ...(input.bgmAsset.waveformPeaks ? { waveformPeaks: input.bgmAsset.waveformPeaks } : {}),
      },
    ];
  }

  onProgress?.({
    stage: "done",
    current: totalShots,
    total: totalShots,
    message: `全自动工程就绪：${project.videoTrack.length} 镜画面 · ${project.voiceoverTrack.length} 段配音 · ${project.subtitleTrack.length} 条字幕`,
  });

  return {
    project,
    plan,
    visualOutcomes,
    warnings,
  };
}

function summarizeEditorialPageForSpeech(page: EditorialCardPage, index: number): string {
  const parts: string[] = [];
  const title = (page.title ?? "").replace(/\s+/g, " ").trim();
  const subtitle = (page.subtitle ?? "").replace(/\s+/g, " ").trim();
  const body = (page.body ?? "").replace(/\s+/g, " ").trim();
  if (title) parts.push(title);
  if (subtitle && subtitle !== title) parts.push(subtitle);
  if (body) parts.push(body);
  if (Array.isArray(page.items) && page.items.length > 0 && parts.join("").length < 48) {
    const topItems = page.items
      .slice(0, 2)
      .map((it) => `${it.title}${it.detail ? `：${it.detail}` : ""}`)
      .join("；");
    if (topItems) parts.push(topItems);
  }
  if (Array.isArray(page.comparisons) && page.comparisons.length > 0 && parts.join("").length < 48) {
    const firstCmp = page.comparisons[0];
    parts.push(`${firstCmp.left}，对比${firstCmp.right}`);
  }
  if (page.goldenRule && parts.join("").length < 60) {
    parts.push(page.goldenRule.trim());
  }
  const merged = parts.join("。").replace(/。+/g, "。").trim();
  if (merged.length > 0) return merged.slice(0, 120);
  return `第 ${index + 1} 页要点展示。`;
}

/**
 * 将图文工坊的 EditorialDeck + 已导出高清 PNG 序列一键转化为四轨可剪辑 NLE 工程。
 * - 默认使用 9:16 + contain 适配，确保 3:4 杂志卡边缘文字不被裁切；
 * - 若开启配音（默认 true），每张卡片的停留时长严格锁定为其口播语音时长（配音失败优雅降级为预估阅读时长）。
 */
export async function buildNleProjectFromEditorialDeck(
  deck: EditorialDeck,
  imagePaths: string[],
  opts?: {
    voice?: string;
    ratio?: NleRatio;
    subtitlePreset?: NleSubtitlePreset;
    withVoiceover?: boolean;
  },
  onProgress?: (p: AutoProduceProgress) => void,
  deps?: Pick<AutoProduceDeps, "narrateTts" | "importMedia">,
): Promise<{ project: NleProjectState; warnings: string[] }> {
  const narrate = deps?.narrateTts ?? narrateNleTts;
  const importMedia = deps?.importMedia ?? importNleMediaFile;
  const withVoiceover = opts?.withVoiceover !== false;
  const warnings: string[] = [];

  const total = Math.min(deck.pages.length, imagePaths.length);
  if (total === 0) {
    throw new Error("当前图文作品没有可用的导出图片，请先渲染卡片图片");
  }

  const project = createEmptyNleProject(deck.postTitle?.trim() || deck.angleTitle || deck.topic || "图文转视频");
  project.ratio = opts?.ratio ?? "9:16";
  project.subtitleMode = "burn";
  project.subtitlePreset = opts?.subtitlePreset ?? "xhs";

  const cardAssets: NleMediaAsset[] = [];
  const audioItems: Array<{
    durationSec: number;
    cues: NleNarrateCueItem[];
    voAsset: NleMediaAsset | null;
    label: string;
    speechText: string;
  }> = [];

  let cursor = 0;
  for (let i = 0; i < total; i++) {
    const page = deck.pages[i];
    const imgPath = imagePaths[i];
    const label = (page.title || `第 ${i + 1} 页`).replace(/\s+/g, " ").slice(0, 16);
    const speechText = summarizeEditorialPageForSpeech(page, i);

    onProgress?.({
      stage: "narrating",
      current: i + 1,
      total,
      message: withVoiceover
        ? `正在合成第 ${i + 1}/${total} 页卡片旁白…`
        : `正在载入第 ${i + 1}/${total} 页卡片…`,
    });

    const cardAsset = await importMedia(imgPath);
    cardAssets.push(cardAsset);

    let dur = ROUND3(Math.min(7.5, Math.max(3.2, speechText.length * 0.22)));
    let cues: NleNarrateCueItem[] = [{ start: 0, end: dur, text: speechText }];
    let voAsset: NleMediaAsset | null = null;

    if (withVoiceover) {
      try {
        const tts = await narrate(speechText, opts?.voice);
        dur = ROUND3(Math.max(0.8, tts.durationSec));
        cues = tts.cues.length > 0 ? tts.cues : [{ start: 0, end: dur, text: speechText }];
        try {
          voAsset = await importMedia(tts.audioPath);
        } catch {
          voAsset = {
            id: makeNleId("asset"),
            name: `${label}-旁白`,
            sourcePath: tts.audioPath,
            mediaType: "audio",
            durationSec: dur,
            hasAudio: true,
            thumbs: [],
            addedAt: Date.now(),
          };
        }
      } catch (err) {
        warnings.push(
          `第 ${i + 1} 页自动配音不可用，已改为静态阅读节奏：${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    audioItems.push({ durationSec: dur, cues, voAsset, label, speechText });
  }

  onProgress?.({
    stage: "assembling",
    current: total,
    total,
    message: "正在封装多轨视频工程…",
  });

  const assetsMap = new Map<string, NleMediaAsset>();
  const videoTrack: NleVideoClip[] = [];
  const voiceoverTrack: NleAudioClip[] = [];
  const subtitleTrack: NleSubtitleCue[] = [];

  for (let i = 0; i < total; i++) {
    const asset = cardAssets[i];
    const item = audioItems[i];
    assetsMap.set(asset.sourcePath, asset);

    const nextDur = i < total - 1 ? audioItems[i + 1].durationSec : 0;
    const comp =
      i < total - 1
        ? computeOverlapCompensatedSpan(item.durationSec, nextDur, "slide", 0.35)
        : { clipSpanSec: item.durationSec, transitionAfter: "none" as const, transitionDuration: 0.35 };

    videoTrack.push(
      createV1ClipFromAsset(
        asset,
        comp.clipSpanSec,
        item.label,
        comp.transitionAfter,
        comp.transitionDuration,
        "contain",
      ),
    );

    if (item.voAsset) {
      assetsMap.set(item.voAsset.sourcePath, item.voAsset);
      voiceoverTrack.push({
        id: makeNleId("vo"),
        assetId: item.voAsset.id,
        sourcePath: item.voAsset.sourcePath,
        label: item.label,
        timelineStart: ROUND3(cursor),
        sourceStart: 0,
        sourceEnd: item.durationSec,
        sourceDuration: item.durationSec,
        volume: 1,
        fadeIn: 0.04,
        fadeOut: 0.05,
        duckOnSpeech: false,
        ...(item.voAsset.waveformPeaks ? { waveformPeaks: item.voAsset.waveformPeaks } : {}),
      });
    }

    subtitleTrack.push(...shiftCuesToOffset(item.cues, cursor));
    cursor = ROUND3(cursor + item.durationSec);
  }

  project.assets = Array.from(assetsMap.values());
  project.videoTrack = videoTrack;
  project.voiceoverTrack = voiceoverTrack;
  project.subtitleTrack = subtitleTrack;

  onProgress?.({
    stage: "done",
    current: total,
    total,
    message: "图文卡片已转为多轨可编辑视频工程",
  });

  return { project, warnings };
}

function getShotSpeechText(shot: StoryShotView): string {
  const voicePrompt = shot.compiledPrompts?.audioPrompt?.voiceoverOrDialogue?.trim() ?? "";
  if (voicePrompt) return voicePrompt;
  const dialogueList = shot.filmDsl?.audio?.dialogue;
  if (Array.isArray(dialogueList)) {
    const merged = dialogueList
      .map((d) => (d?.text ?? "").trim())
      .filter((t) => t.length > 0 && !/^(无|none)$/i.test(t))
      .join(" ");
    if (merged) return merged;
  }
  return "";
}

/**
 * 将剧集分镜工作室 StoryDetailResponse（视频/关键帧 + 已配音频或待合成对白）一键导入多轨剪辑台。
 */
export async function buildNleProjectFromStoryDetail(
  detail: StoryDetailResponse,
  opts?: {
    ratio?: NleRatio;
    subtitlePreset?: NleSubtitlePreset;
    synthMissingVoiceover?: boolean;
    voice?: string;
  },
  onProgress?: (p: AutoProduceProgress) => void,
  deps?: Pick<AutoProduceDeps, "narrateTts" | "importMedia">,
): Promise<{ project: NleProjectState; warnings: string[] }> {
  const narrate = deps?.narrateTts ?? narrateNleTts;
  const importMedia = deps?.importMedia ?? importNleMediaFile;
  const synthMissing = opts?.synthMissingVoiceover !== false;
  const warnings: string[] = [];

  const ratioRaw = detail.story.adaptationPolicy?.aspectRatio ?? "";
  const inferredRatio: NleRatio =
    opts?.ratio ??
    (/9\s*[:：]\s*16|竖/.test(ratioRaw) ? "9:16" : /1\s*[:：]\s*1/.test(ratioRaw) ? "1:1" : "16:9");

  const project = createEmptyNleProject(`${detail.story.title || "剧集分镜"} · 多轨精剪`);
  project.ratio = inferredRatio;
  project.subtitleMode = "burn";
  project.subtitlePreset = opts?.subtitlePreset ?? "cinema";

  const shots = detail.shots ?? [];
  if (shots.length === 0) {
    throw new Error("当前剧集暂无分镜数据，请先在剧集工作室生成分镜");
  }

  const total = shots.length;
  const prepared: Array<{
    shot: StoryShotView;
    visualAsset: NleMediaAsset | null;
    voAsset: NleMediaAsset | null;
    durationSec: number;
    cues: NleNarrateCueItem[];
    speechText: string;
  }> = [];

  for (let i = 0; i < total; i++) {
    const shot = shots[i];
    onProgress?.({
      stage: "assembling",
      current: i + 1,
      total,
      message: `正在导入第 ${i + 1}/${total} 镜：${shot.shotPurpose || shot.shotId}`,
    });

    const visualPath = shot.previewVideoPath || shot.previewKeyframePath || null;
    let visualAsset: NleMediaAsset | null = null;
    if (visualPath) {
      try {
        visualAsset = await importMedia(visualPath);
      } catch (err) {
        warnings.push(
          `分镜 ${i + 1} 画面导入失败：${err instanceof Error ? err.message : String(err)}`,
        );
      }
    } else {
      warnings.push(`分镜 ${i + 1}（${shot.shotPurpose || shot.shotId}）尚未生成视频或关键帧`);
    }

    const speechText = getShotSpeechText(shot);
    let voAsset: NleMediaAsset | null = null;
    let durationSec = ROUND3(Math.max(1.2, shot.durationSec || 3.5));
    let cues: NleNarrateCueItem[] = speechText
      ? [{ start: 0, end: durationSec, text: speechText }]
      : [];

    if (shot.previewAudioPath) {
      try {
        voAsset = await importMedia(shot.previewAudioPath);
        if (voAsset.durationSec > 0.3) {
          durationSec = ROUND3(voAsset.durationSec);
          cues = speechText ? [{ start: 0, end: durationSec, text: speechText }] : [];
        }
      } catch (err) {
        warnings.push(
          `分镜 ${i + 1} 对白音频导入失败：${err instanceof Error ? err.message : String(err)}`,
        );
      }
    } else if (synthMissing && speechText) {
      try {
        const tts = await narrate(speechText, opts?.voice);
        durationSec = ROUND3(Math.max(0.8, tts.durationSec));
        cues = tts.cues.length > 0 ? tts.cues : [{ start: 0, end: durationSec, text: speechText }];
        try {
          voAsset = await importMedia(tts.audioPath);
        } catch {
          voAsset = {
            id: makeNleId("asset"),
            name: `${shot.shotPurpose || `分镜${i + 1}`}-对白`,
            sourcePath: tts.audioPath,
            mediaType: "audio",
            durationSec,
            hasAudio: true,
            thumbs: [],
            addedAt: Date.now(),
          };
        }
      } catch (err) {
        warnings.push(
          `分镜 ${i + 1} 自动配音失败，保持原分镜时长：${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    if (visualAsset && visualAsset.mediaType === "video" && visualAsset.durationSec > 0.5) {
      // 视频分镜优先保留画面原长与音频较长者
      durationSec = ROUND3(Math.max(durationSec, visualAsset.durationSec));
    }

    prepared.push({
      shot,
      visualAsset,
      voAsset,
      durationSec,
      cues,
      speechText,
    });
  }

  const assetsMap = new Map<string, NleMediaAsset>();
  const videoTrack: NleVideoClip[] = [];
  const voiceoverTrack: NleAudioClip[] = [];
  const subtitleTrack: NleSubtitleCue[] = [];
  let cursor = 0;

  for (let i = 0; i < total; i++) {
    const item = prepared[i];
    const nextDur = i < total - 1 ? prepared[i + 1].durationSec : 0;
    const rawTrans = item.shot.filmDsl?.transitionOut?.type;
    const trans =
      i < total - 1
        ? normalizeTransition(rawTrans, "dissolve")
        : ("none" as const);
    const comp =
      i < total - 1
        ? computeOverlapCompensatedSpan(item.durationSec, nextDur, trans, 0.35)
        : { clipSpanSec: item.durationSec, transitionAfter: "none" as const, transitionDuration: 0.35 };

    if (item.visualAsset) {
      assetsMap.set(item.visualAsset.sourcePath, item.visualAsset);
      videoTrack.push(
        createV1ClipFromAsset(
          item.visualAsset,
          comp.clipSpanSec,
          item.shot.shotPurpose || `分镜 ${i + 1}`,
          comp.transitionAfter,
          comp.transitionDuration,
          "cover",
        ),
      );
    }

    if (item.voAsset) {
      assetsMap.set(item.voAsset.sourcePath, item.voAsset);
      const voDur = ROUND3(Math.max(0.5, item.voAsset.durationSec || item.durationSec));
      voiceoverTrack.push({
        id: makeNleId("vo"),
        assetId: item.voAsset.id,
        sourcePath: item.voAsset.sourcePath,
        label: item.shot.shotPurpose || `对白 ${i + 1}`,
        timelineStart: ROUND3(cursor),
        sourceStart: 0,
        sourceEnd: voDur,
        sourceDuration: voDur,
        volume: 1,
        fadeIn: 0.04,
        fadeOut: 0.05,
        duckOnSpeech: false,
        ...(item.voAsset.waveformPeaks ? { waveformPeaks: item.voAsset.waveformPeaks } : {}),
      });
    }

    if (item.cues.length > 0) {
      subtitleTrack.push(...shiftCuesToOffset(item.cues, cursor));
    }

    cursor = ROUND3(cursor + item.durationSec);
  }

  project.assets = Array.from(assetsMap.values());
  project.videoTrack = videoTrack;
  project.voiceoverTrack = voiceoverTrack;
  project.subtitleTrack = subtitleTrack;

  onProgress?.({
    stage: "done",
    current: total,
    total,
    message: `剧集导入完成：${videoTrack.length} 镜画面 · ${voiceoverTrack.length} 段对白`,
  });

  return { project, warnings };
}

/**
 * 音画节拍一键对齐：按 A1（或无 A1 时按 T1 字幕段）边界重排 V1 各段镜头时长，
 * 图片可自由伸缩，视频尽量放慢/裁切贴合，并补偿 xfade 重叠，让画随声动。
 */
export function alignVideoTrackToVoiceoverPacing(state: NleProjectState): NleProjectState {
  if (state.videoTrack.length === 0) return state;

  const sortedVo = [...state.voiceoverTrack].sort((a, b) => a.timelineStart - b.timelineStart);
  let targetSpans: number[] = [];

  if (sortedVo.length > 0) {
    // 若只有一段总配音但有多段镜头，则按视频段均分总配音时长；否则一对一匹配 A1 片段时长
    if (sortedVo.length === 1 && state.videoTrack.length > 1) {
      const totalVoDur = Math.max(0.8, sortedVo[0].sourceEnd - sortedVo[0].sourceStart);
      const perShot = ROUND3(totalVoDur / state.videoTrack.length);
      targetSpans = state.videoTrack.map(() => perShot);
    } else {
      targetSpans = state.videoTrack.map((clip, idx) => {
        const vo = sortedVo[idx];
        if (vo) {
          return ROUND3(Math.max(0.5, vo.sourceEnd - vo.sourceStart));
        }
        return ROUND3(Math.max(0.5, (clip.sourceEnd - clip.sourceStart) / (clip.speed || 1)));
      });
    }
  } else if (state.subtitleTrack.length > 0) {
    const sortedSub = [...state.subtitleTrack].sort((a, b) => a.start - b.start);
    if (sortedSub.length >= state.videoTrack.length) {
      targetSpans = state.videoTrack.map((_, idx) => {
        const cur = sortedSub[idx];
        const next = sortedSub[idx + 1];
        const span = next ? Math.max(0.6, next.start - cur.start) : Math.max(0.6, cur.end - cur.start);
        return ROUND3(span);
      });
    } else {
      const totalSubDur = Math.max(1, sortedSub[sortedSub.length - 1].end);
      const perShot = ROUND3(totalSubDur / state.videoTrack.length);
      targetSpans = state.videoTrack.map(() => perShot);
    }
  } else {
    return state;
  }

  const nextVideoTrack = state.videoTrack.map((clip, idx) => {
    const curTarget = targetSpans[idx];
    const nextTarget = idx < targetSpans.length - 1 ? targetSpans[idx + 1] : 0;
    const comp =
      idx < state.videoTrack.length - 1
        ? computeOverlapCompensatedSpan(curTarget, nextTarget, clip.transitionAfter, clip.transitionDuration)
        : { clipSpanSec: curTarget, transitionAfter: "none" as const, transitionDuration: clip.transitionDuration };

    if (clip.mediaType === "image") {
      return {
        ...clip,
        sourceStart: 0,
        sourceEnd: comp.clipSpanSec,
        sourceDuration: Math.max(clip.sourceDuration, comp.clipSpanSec),
        transitionAfter: comp.transitionAfter,
        transitionDuration: comp.transitionDuration,
      };
    }

    const avail = Math.max(0.4, clip.sourceDuration - clip.sourceStart);
    if (avail >= comp.clipSpanSec) {
      return {
        ...clip,
        speed: 1,
        sourceEnd: ROUND3(clip.sourceStart + comp.clipSpanSec),
        transitionAfter: comp.transitionAfter,
        transitionDuration: comp.transitionDuration,
      };
    }
    const clampedSpeed = ROUND3(Math.max(0.5, avail / comp.clipSpanSec));
    return {
      ...clip,
      speed: clampedSpeed,
      sourceEnd: ROUND3(clip.sourceStart + avail),
      transitionAfter: comp.transitionAfter,
      transitionDuration: comp.transitionDuration,
    };
  });

  // 校验新时间轴确保不产生非法负时长
  computeV1TimelineLayout(nextVideoTrack);

  return {
    ...state,
    videoTrack: nextVideoTrack,
    lastRender: null,
  };
}
