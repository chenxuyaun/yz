/**
 * AI 生图工作台纯逻辑层（选中稳定性、参数一致性、质检确认与防重）。
 */
import type { ModelProvider } from "../../../lib/api-models";
import { applyMemoryToIntent, type ProjectVisualMemory } from "../../../lib/workspace/memory.model";
import { routeImageProvider, type RouteDecision } from "../../../lib/workspace/routing.service";
import type { HistoryRecord, JobRecord } from "../../saios-api";

export interface ImageSlotItem {
  id: string;
  prompt: string;
  status: string;
  message: string | null;
  resultPath: string | null;
  createdAt: string;
  ratio: string;
  longEdge: number;
  count: number;
  sourceImage: string | null;
  sourceKind: "job" | "history";
}

export interface SelectedSlotResolution {
  selectedId: string | null;
  slot: ImageSlotItem | null;
  usable: boolean;
  invalidReason: string | null;
  fallbackSlot: ImageSlotItem | null;
}

export interface PendingExtraGenerateConfirm {
  kind: "critique-fix" | "mask-inpaint";
  actionLabel: string;
  targetId: string;
  targetPath: string;
  prompt: string;
  maskImage?: string | null;
  ratio: string;
  longEdge: number;
  count: number;
  providerLabel: string;
  costHint: string;
  routeReason: string;
  dedupKey: string;
}

export function mapRatioForBackend(ratio: string): string {
  return ["16:9", "3:4", "1:1", "3:2", "2:3"].includes(ratio) ? ratio : "1:1";
}

export function buildDisplaySlots(
  activeBatchJobs: JobRecord[],
  history: HistoryRecord[],
): ImageSlotItem[] {
  if (activeBatchJobs.length > 0) {
    return activeBatchJobs.map((j) => ({
      id: j.id,
      prompt: j.prompt,
      status: j.status,
      message: j.message ?? null,
      resultPath: j.resultPath ?? null,
      createdAt: j.createdAt,
      ratio: j.ratio,
      longEdge: j.longEdge,
      count: j.count,
      sourceImage: j.sourceImage ?? null,
      sourceKind: "job" as const,
    }));
  }
  return history.slice(0, 4).map((h, i) => ({
    id: h.id,
    prompt: h.prompt,
    status: "完成",
    message: null,
    resultPath: h.assetPath || null,
    createdAt: h.createdAt,
    ratio: `${h.width}x${h.height}`,
    longEdge: h.width,
    count: i + 1,
    sourceImage: null,
    sourceKind: "history" as const,
  }));
}

export function isSlotUsable(
  slot: Pick<ImageSlotItem, "status" | "resultPath">,
  brokenPaths: Record<string, true>,
): boolean {
  return slot.status === "完成" && Boolean(slot.resultPath && !brokenPaths[slot.resultPath]);
}

/**
 * 稳定解析当前选中槽位：
 * - 若用户已选中某个 ID 且该 ID 仍在当前列表中，绝不因轮询/排序变动而偷偷切走；
 * - 若该 ID 文件失效、缺失或状态回退，如实返回不可用原因与可选回退项；
 * - 仅当尚未选中或原 ID 已离开列表时，才回落到第一个可用成图（或首槽）。
 */
export function resolveSelectedImageSlot(
  slots: ImageSlotItem[],
  selectedId: string | null,
  brokenPaths: Record<string, true>,
): SelectedSlotResolution {
  const usableSlots = slots.filter((s) => isSlotUsable(s, brokenPaths));

  if (selectedId) {
    const matched = slots.find((s) => s.id === selectedId) ?? null;
    if (matched) {
      if (isSlotUsable(matched, brokenPaths)) {
        return {
          selectedId: matched.id,
          slot: matched,
          usable: true,
          invalidReason: null,
          fallbackSlot: null,
        };
      }
      let invalidReason = "当前选中结果暂不可用，请重新选择其他已完成图片。";
      if (matched.status === "失败" || matched.status === "已取消") {
        invalidReason = `当前选中任务已${matched.status}${matched.message ? `（${matched.message}）` : ""}，原提示词与其他已完成结果仍可使用。`;
      } else if (matched.status === "排队中" || matched.status === "运行中") {
        invalidReason = `当前选中任务正在${matched.status}，完成后即可继续操作，或先切换到其他已完成图片。`;
      } else if (!matched.resultPath) {
        invalidReason = "当前选中结果缺少本地文件记录，无法预览或送入编辑，请重新选择其他成图或重新生成。";
      } else if (brokenPaths[matched.resultPath]) {
        invalidReason = "当前选中结果的本地图片文件已失效或被移动，请重新选择其他已完成图片。";
      }
      const fallback = usableSlots.find((s) => s.id !== matched.id) ?? null;
      return {
        selectedId: matched.id,
        slot: matched,
        usable: false,
        invalidReason,
        fallbackSlot: fallback,
      };
    }
  }

  const autoPick = usableSlots[0] ?? slots[0] ?? null;
  if (!autoPick) {
    return {
      selectedId: null,
      slot: null,
      usable: false,
      invalidReason: null,
      fallbackSlot: null,
    };
  }
  const usable = isSlotUsable(autoPick, brokenPaths);
  return {
    selectedId: autoPick.id,
    slot: autoPick,
    usable,
    invalidReason: usable
      ? null
      : autoPick.status === "失败" || autoPick.status === "已取消"
        ? `最近任务已${autoPick.status}${autoPick.message ? `（${autoPick.message}）` : ""}，原提示词未丢失。`
        : null,
    fallbackSlot: usable ? null : usableSlots[0] ?? null,
  };
}

export function resolveStyleMemoryProjectId(boundProjectId: string | null | undefined): string {
  const trimmed = (boundProjectId ?? "").trim();
  return trimmed || "saios-default";
}

export interface SubmitParamBuildInput {
  prompt: string;
  negPrompt: string;
  styleSuffix: string;
  ratio: string;
  longEdge: number;
  count: number;
  hdFix: boolean;
  sourceImages: string[];
  overridePrompt?: string;
  overrideSourceImage?: string | null;
  maskImage?: string | null;
  isExtraRefinement?: boolean;
  useMemory: boolean;
  memory: ProjectVisualMemory | null;
  imageProviders: ModelProvider[];
  defaultImageId: string;
}

export interface BuiltImageSubmitParams {
  prompt: string;
  negativePrompt: string | null;
  ratio: string;
  longEdge: number;
  count: number;
  sourceImage: string | null;
  sourceImages: string[] | null;
  maskImage: string | null;
  providerId: string | null;
  route: RouteDecision;
  maskSupportWarning: string | null;
}

export function buildImageSubmitParams(input: SubmitParamBuildInput): BuiltImageSubmitParams {
  const rawPrompt = (input.overridePrompt ?? input.prompt).trim();
  const isExtra = Boolean(input.isExtraRefinement || input.maskImage);
  let fullPrompt = `${rawPrompt}${isExtra ? "" : input.styleSuffix}${input.hdFix && !isExtra ? "，超清 8K 细节" : ""}`;
  let finalNeg = input.negPrompt.trim();

  const effSources = input.overrideSourceImage
    ? [input.overrideSourceImage]
    : input.sourceImages;
  let refs = effSources.map((p, idx) => ({
    path: p,
    name: p.split(/[\\/]/).pop() || `图${idx + 1}`,
  }));

  if (input.useMemory && input.memory && !isExtra) {
    const merged = applyMemoryToIntent(
      {
        projectId: input.memory.projectId,
        prompt: fullPrompt,
        refs,
        negativePrompt: finalNeg || undefined,
        params: { ratio: input.ratio, longEdge: input.longEdge, count: input.count },
        provider: null,
      },
      input.memory,
    );
    fullPrompt = merged.prompt;
    refs = merged.refs;
    if (merged.negativePrompt) finalNeg = merged.negativePrompt;
  }

  const route = routeImageProvider(
    { prompt: fullPrompt, hasMask: Boolean(input.maskImage), refCount: refs.length },
    input.imageProviders,
    input.defaultImageId,
  );

  const hasExplicitInpaintProvider = input.imageProviders.some(
    (p) => p.kind === "image" && p.hasKey && /bridge|本地|sd|flux|inpaint/i.test(`${p.name} ${p.model} ${p.provider}`),
  );
  const maskSupportWarning =
    input.maskImage && !hasExplicitInpaintProvider
      ? "当前未检测到专用遮罩重绘渠道，若默认通道为普通图生图模型，遮罩可能退化为整图参考重绘，请在确认前留意当前通道。"
      : null;

  return {
    prompt: fullPrompt,
    negativePrompt: finalNeg || null,
    ratio: mapRatioForBackend(input.ratio),
    longEdge: input.longEdge,
    count: isExtra ? 1 : input.count,
    sourceImage: refs[0]?.path ?? null,
    sourceImages: refs.length > 0 ? refs.map((r) => r.path) : null,
    maskImage: input.maskImage ?? null,
    providerId: route.providerId,
    route,
    maskSupportWarning,
  };
}

export function makeExtraSubmitDedupKey(
  kind: PendingExtraGenerateConfirm["kind"],
  targetId: string,
  prompt: string,
  maskImage?: string | null,
): string {
  return `${kind}|${targetId}|${prompt.trim()}|${maskImage ?? ""}`;
}

export function shouldBlockDuplicateExtraSubmit(
  last: { key: string; at: number } | null,
  nextKey: string,
  nowMs: number,
  cooldownMs = 5000,
): boolean {
  if (!last) return false;
  return last.key === nextKey && nowMs - last.at < cooldownMs;
}
