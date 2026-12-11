/**
 * 云章「AI 导演审片器 + WorldState 连贯性检查 + 多比例/交换格式批产交付」（P2）。
 */
import { chatComplete } from "../../lib/api-chat";
import { creativeRuntime } from "../../runtime/contracts/creative-runtime";
import {
  exportAutoCutNleTimeline,
  reviewAutoCutWithJev,
} from "../autocut/autocut-api";
import { renderNleProject } from "./nle-api";
import {
  auditNleTimelineHealth,
  computeV1TimelineLayout,
  recommendedFitForAsset,
} from "./nle-engine";
import { summarizeProjectForDirector } from "./nle-director-tools";
import type {
  NleHealthFinding,
  NleProjectState,
  NleRatio,
  NleRenderResult,
} from "./nle-types";

export interface NleCriticReport {
  score: number;
  verdict: "PASS" | "WARN" | "NEEDS_FIX";
  findings: NleHealthFinding[];
  worldStateRefs: string[];
  jevUsed: boolean;
  llmUsed: boolean;
  checkedAt: number;
}

export interface NleBatchRatioItem {
  ratio: NleRatio;
  result: NleRenderResult;
}

export async function runNleDirectorCritic(
  state: NleProjectState,
  options?: {
    skipRemote?: boolean;
    customLlm?: (prompt: string, system: string) => Promise<string | null>;
  },
): Promise<NleCriticReport> {
  const findings: NleHealthFinding[] = [...auditNleTimelineHealth(state)];
  const worldStateRefs: string[] = [];
  let jevUsed = false;
  let llmUsed = false;

  // 1) 加载同工程 / 全局角色卡、风格集与视频记忆作为 WorldState 连续性参考
  try {
    const [collections, memories] = await Promise.all([
      creativeRuntime.collections.list().catch(() => []),
      creativeRuntime.memory.query("video").catch(() => []),
    ]);
    for (const c of collections.slice(0, 6)) {
      worldStateRefs.push(`[${c.kind}] ${c.name}`);
    }
    for (const m of memories.slice(0, 6)) {
      worldStateRefs.push(`[记忆] ${m.key}: ${m.value.slice(0, 40)}`);
    }
  } catch {
    // 浏览器或无库环境安全忽略
  }

  if (!options?.skipRemote && state.videoTrack.length > 0) {
    // 2) 调用既有 JEV 审片接口复核较短镜头或紧密转场切口
    const { slots } = computeV1TimelineLayout(state.videoTrack);
    const candidates = slots
      .filter((s) => s.effectiveDuration < 1.8)
      .slice(0, 8)
      .map((s) => ({
        id: s.clip.id,
        kind: "short_shot",
        start: s.timelineStart,
        end: s.timelineEnd,
        reason: `镜头「${s.clip.label}」有效时长仅 ${s.effectiveDuration.toFixed(2)}s`,
        nearbyText: state.subtitleTrack
          .filter((c) => c.end >= s.timelineStart && c.start <= s.timelineEnd)
          .map((c) => c.text)
          .join(" / "),
      }));

    if (candidates.length > 0) {
      try {
        const jev = await reviewAutoCutWithJev(candidates);
        jevUsed = jev.source === "jev";
        for (const d of jev.decisions) {
          if (d.decision === "needs_review") {
            const slot = slots.find((s) => s.clip.id === d.id);
            if (slot) {
              findings.push({
                id: `jev-${d.id}`,
                severity: "warn",
                code: "transition_clamped",
                title: `JEV 复核提示：镜头「${slot.clip.label}」偏短（${slot.effectiveDuration.toFixed(1)}s）`,
                detail: "节奏过促可能削弱叙事张力，建议适度延长或检查台词覆盖。",
                timeSec: slot.timelineStart,
                targetKind: "video",
                targetId: slot.clip.id,
                fixPrompt: `把镜头「${slot.clip.label}」延长 1.2 秒让叙事更完整`,
              });
            }
          }
        }
      } catch {
        // JEV 未开启时保持静态检查结果
      }
    }

    // 3) 若配置了导演大模型，结合 WorldState 进行叙事/连续性终审
    try {
      const sys = [
        "你是云章 AI 视频导演审片官（WorldState Critic）。",
        "根据时间线摘要和世界观设定参考，指出最多 3 条影响观众理解、连续性或视听节奏的问题。",
        '严格返回 JSON：{"findings":[{"severity":"warn|info","title":"短标题","detail":"原因","timeSec":0,"fixPrompt":"交给AI导演修复的指令"}]}',
      ].join("\n");
      const user = [
        summarizeProjectForDirector(state),
        worldStateRefs.length > 0
          ? `世界观与创作记忆约束:\n${worldStateRefs.join("\n")}`
          : "世界观与创作记忆约束: 无",
      ].join("\n\n");

      const raw = options?.customLlm
        ? await options.customLlm(user, sys)
        : (await chatComplete(user, sys, { tier: "balanced", temperature: 0.2 }))?.text ?? null;
      if (raw) {
        const sIdx = raw.indexOf("{");
        const eIdx = raw.lastIndexOf("}");
        if (sIdx >= 0 && eIdx > sIdx) {
          const parsed = JSON.parse(raw.slice(sIdx, eIdx + 1)) as {
            findings?: Array<{
              severity?: "warn" | "info" | "blocker";
              title?: string;
              detail?: string;
              timeSec?: number;
              fixPrompt?: string;
            }>;
          };
          if (Array.isArray(parsed.findings)) {
            llmUsed = true;
            parsed.findings.slice(0, 3).forEach((f, idx) => {
              if (!f.title) return;
              findings.push({
                id: `critic-llm-${idx}`,
                severity: f.severity === "blocker" ? "blocker" : f.severity === "info" ? "info" : "warn",
                code: "av_duration_mismatch",
                title: f.title,
                detail: f.detail || "",
                timeSec: typeof f.timeSec === "number" ? f.timeSec : undefined,
                fixPrompt: f.fixPrompt,
              });
            });
          }
        }
      }
    } catch {
      // ignore model failure
    }
  }

  const blockers = findings.filter((f) => f.severity === "blocker").length;
  const warns = findings.filter((f) => f.severity === "warn").length;
  const score = Math.max(20, 100 - blockers * 30 - warns * 10);
  const verdict = blockers > 0 ? "NEEDS_FIX" : warns > 0 ? "WARN" : "PASS";

  return {
    score,
    verdict,
    findings,
    worldStateRefs,
    jevUsed,
    llmUsed,
    checkedAt: Date.now(),
  };
}

/**
 * 基于当前多轨工程一次生成多画幅成品（例如同时交付 9:16 竖屏 + 16:9 横屏 + 1:1 方形），
 * 并自动把比例不匹配的镜头切换为 `blur_fill` 消除黑边。
 */
export async function batchRenderNleRatios(
  state: NleProjectState,
  ratios: NleRatio[],
  deps?: {
    renderFn?: (st: NleProjectState) => Promise<NleRenderResult>;
    onProgress?: (ratio: NleRatio, index: number, total: number) => void;
  },
): Promise<NleBatchRatioItem[]> {
  const uniqueRatios = Array.from(new Set(ratios));
  const assetById = new Map(state.assets.map((a) => [a.id, a]));
  const renderFn = deps?.renderFn ?? ((st) => renderNleProject(st));
  const outputs: NleBatchRatioItem[] = [];

  for (let i = 0; i < uniqueRatios.length; i++) {
    const ratio = uniqueRatios[i];
    deps?.onProgress?.(ratio, i + 1, uniqueRatios.length);
    const adaptedState: NleProjectState = {
      ...state,
      ratio,
      title: `${state.title || "成片"}-${ratio.replace(":", "x")}`,
      videoTrack: state.videoTrack.map((clip) => {
        const asset = assetById.get(clip.assetId);
        return {
          ...clip,
          fit:
            clip.fit === "contain"
              ? "contain"
              : recommendedFitForAsset(ratio, asset?.width, asset?.height),
        };
      }),
    };
    const result = await renderFn(adaptedState);
    outputs.push({ ratio, result });
  }
  return outputs;
}

/**
 * 导出标准跨软件工程时间线文件（OTIO / Premiere XML），对接既有 `autocut_export_timeline`。
 */
export async function exportNleTimelinePackage(
  state: NleProjectState,
  format: "otio" | "premiere_xml",
) {
  const primary = state.videoTrack[0]?.sourcePath || "";
  if (!primary) {
    throw new Error("请先在主轨 V1 添加至少一段画面再导出时间线工程");
  }
  const { slots } = computeV1TimelineLayout(state.videoTrack);
  const segments = slots.map((s) => ({
    id: s.clip.id,
    start: s.clip.sourceStart,
    end: s.clip.sourceEnd,
    label: s.clip.label,
  }));
  const sceneCuts = slots.slice(1).map((s) => s.timelineStart);
  const subtitles = state.subtitleTrack.map((c) => ({
    id: c.id,
    start: c.start,
    end: c.end,
    text: c.text,
    speaker: c.speaker,
  }));
  return exportAutoCutNleTimeline({
    sourcePath: primary,
    title: state.title || "云章多轨工程",
    format,
    segments,
    sceneCuts,
    subtitles,
    fps: state.fps,
  });
}
