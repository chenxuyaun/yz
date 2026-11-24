import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { inspectImageFile } from "../../lib/asset-upload";
import {
  AlertTriangle,
  BookmarkPlus,
  Brush,
  Check,
  Download,
  Film,
  Heart,
  ImagePlus,
  Layers,
  Maximize2,
  MessageSquare,
  Paintbrush,
  Pause,
  RefreshCw,
  Search,
  ShieldCheck,
  Shuffle,
  Sparkles,
  Trash2,
  Wand2,
  X,
} from "lucide-react";
import { CanvasMaskEditor } from "../../components/canvas/canvas-mask-editor.component";
import { ImageStudioPage } from "../../features/image-studio/pages/ImageStudioPage";
import { modelProviders, type ModelProvider } from "../../lib/api-models";
import { groupToPng } from "../../lib/canvasExport";
import { createEmptyBoard } from "../../lib/canvasTypes";
import { composeArtboardNodes } from "../../lib/canvas/artboard-composer.service";
import { listProjects, type ProjectManifest } from "../../lib/workspace/project.model";
import {
  loadProjectMemory,
  memoryContextSummary,
  saveProjectMemory,
  type ProjectVisualMemory,
} from "../../lib/workspace/memory.model";
import {
  critiqueGeneratedImage,
  planVisualBrief,
  type CreativeBrief,
  type VisionCritique,
} from "../../lib/workspace/planner.service";
import {
  consumePageContext,
  fetchVerifiedImageHistory,
  filterExistingPaths,
  navigateWithContext,
  saiosAssetUrl,
  saiosRpc,
  useSaiosInit,
  type CharacterCard,
  type HistoryRecord,
  type JobRecord,
  type LocalPromptItem,
  type LocalPromptsPayload,
} from "../saios-api";
import { readDraft, writeDraft } from "../draft-store";
import {
  buildDisplaySlots,
  buildImageSubmitParams,
  isSlotUsable,
  makeExtraSubmitDedupKey,
  resolveSelectedImageSlot,
  resolveStyleMemoryProjectId,
  shouldBlockDuplicateExtraSubmit,
  type ImageSlotItem,
  type PendingExtraGenerateConfirm,
} from "./image/image-workbench";
import { SocialPublishStudio } from "./image/SocialPublishStudio";

const STYLES = [
  { name: "二次元", img: "/home/starlight.webp", suffix: "，二次元日系精品动画插画风格，细腻光影" },
  { name: "写实", img: "/home/image.webp", suffix: "，电影级写实摄影质感，体积光与景深" },
  { name: "水彩", img: "/home/summer.webp", suffix: "，通透水彩手绘插画风格，留白意境" },
  { name: "赛博朋克", img: "/home/video-city.webp", suffix: "，赛博朋克霓虹雨夜氛围，高反差冷暖色调" },
  { name: "像素", img: "/home/comic.webp", suffix: "，精致像素艺术风格，16-bit 细腻色彩" },
  { name: "油画", img: "/home/castle.webp", suffix: "，古典厚涂油画质感，丰富笔触" },
];
const RATIOS = ["16:9", "3:4", "1:1"];

const PRESET_PROMPTS = [
  "一位身穿星际制服的少女，站在星空城堡的观星台，深邃星空背景，发光的魔法阵与流星划过，飘动的渐变色长发，科幻与奇幻融合",
  "赛博雨夜高架桥上行驶的磁悬浮列车，霓虹汉字招牌倒映在积水路面，蓝青与琥珀色光影对比",
  "竹林深处的江南茶亭，晨雾缭绕，阳光透过竹叶洒在青石台阶，宁静东方美学构图",
  "浮空岛上的机械图书馆，巨大黄铜齿轮与发光全息卷轴交错悬浮，暖金色体积光",
];

interface ImageDraft {
  prompt: string;
  negPrompt: string;
  style: string;
  ratio: string;
  count: number;
  longEdge: number;
  hdFix: boolean;
}

function cleanOptimizedPrompt(raw: string): string {
  let text = raw.trim();
  const thinkEnd = text.lastIndexOf("</think>");
  if (thinkEnd !== -1) {
    text = text.slice(thinkEnd + "</think>".length).trim();
  }
  const countIdx = text.search(/\n\s*计算字数[：:]/);
  if (countIdx !== -1) {
    text = text.slice(0, countIdx).trim();
  }
  const finalMatch = text.match(/(?:最终提示词|优化后(?:的)?提示词|构思提示词)[：:]\s*\n?([\s\S]+)/);
  if (finalMatch?.[1]) {
    text = finalMatch[1].trim();
  }
  if (/^[（(]?思考过程/.test(text)) {
    return "";
  }
  return text.replace(/^["'“”`]+|["'“”`]+$/g, "").trim();
}

const IMAGE_DRAFT_KEY = "yuncai:image:draft";

export function SaiosImagePage() {
  const savedForm = readDraft<Partial<ImageDraft>>(IMAGE_DRAFT_KEY);
  const [workbenchMode, setWorkbenchMode] = useState<"social" | "studio">("social");
  const [socialIncomingImg, setSocialIncomingImg] = useState<{ path: string; seq: number } | null>(null);
  const [prompt, setPrompt] = useState(savedForm?.prompt ?? PRESET_PROMPTS[0]);
  const [negPrompt, setNegPrompt] = useState(
    savedForm?.negPrompt ?? "低画质，模糊，变形，手部畸形，多余手指，水印，文字",
  );
  const [style, setStyle] = useState(savedForm?.style ?? STYLES[0].name);
  const [ratio, setRatio] = useState(savedForm?.ratio ?? "16:9");
  const [count, setCount] = useState(savedForm?.count ?? 2);
  const [longEdge, setLongEdge] = useState(savedForm?.longEdge ?? 1024);
  const [hdFix, setHdFix] = useState(savedForm?.hdFix ?? true);
  const [sourceImages, setSourceImages] = useState<string[]>([]);
  const addSourceImage = useCallback((path: string) => {
    setSourceImages((prev) => {
      if (prev.includes(path)) return prev;
      if (prev.length >= 4) {
        setError("参考图最多支持 4 张，请先移除一张再添加");
        return prev;
      }
      return [...prev, path];
    });
  }, []);

  const [projects, setProjects] = useState<ProjectManifest[]>([]);
  const [boundProjectId, setBoundProjectId] = useState<string>("");
  const [providerMode, setProviderMode] = useState("auto");
  const [providerName, setProviderName] = useState("");
  const [jobs, setJobs] = useState<JobRecord[]>([]);
  const [activeBatchIds, setActiveBatchIds] = useState<string[]>([]);
  const [selectedSlotId, setSelectedSlotId] = useState<string | null>(null);
  const [history, setHistory] = useState<HistoryRecord[]>([]);
  const [historyQuery, setHistoryQuery] = useState("");
  const [historyExpanded, setHistoryExpanded] = useState(false);
  const [localPrompts, setLocalPrompts] = useState<LocalPromptsPayload>({ favorites: [], custom: [] });
  const [brokenPaths, setBrokenPaths] = useState<Record<string, true>>({});
  const [previewModal, setPreviewModal] = useState<{ url: string; label: string } | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [optimizing, setOptimizing] = useState(false);
  const [statusMsg, setStatusMsg] = useState("");
  const [error, setError] = useState("");

  // 风格记忆（按当前绑定项目归属，编辑态本地草稿 + 防抖/显式保存，避免输入竞态）
  const [memory, setMemory] = useState<ProjectVisualMemory | null>(null);
  const [memoryDraft, setMemoryDraft] = useState<{
    styleDirectives: string;
    paletteText: string;
    bannedElements: string;
  }>({ styleDirectives: "", paletteText: "", bannedElements: "" });
  const [memorySaving, setMemorySaving] = useState(false);
  const [useMemory, setUseMemory] = useState(true);
  const [memoryOpen, setMemoryOpen] = useState(false);

  // 视觉策划与自检（自检只给建议，采纳建议与再次提交拆分，额外生成前必须显式确认）
  const [brief, setBrief] = useState<CreativeBrief | null>(null);
  const [autoCritique, setAutoCritique] = useState(false);
  const [critiqueResult, setCritiqueResult] = useState<{ targetId: string; targetPath: string; report: VisionCritique } | null>(null);
  const [critiquing, setCritiquing] = useState(false);
  const critiquedTargetRef = useRef<string>("");
  const [pendingExtraConfirm, setPendingExtraConfirm] = useState<PendingExtraGenerateConfirm | null>(null);
  const lastExtraSubmitRef = useRef<{ key: string; at: number } | null>(null);
  const [lastBatchSnapshot, setLastBatchSnapshot] = useState<{
    submittedAt: number;
    prompt: string;
    negativePrompt: string | null;
    ratio: string;
    longEdge: number;
    count: number;
    sourceCount: number;
    channel: string;
    jobIds: string[];
  } | null>(null);

  const [imageProviders, setImageProviders] = useState<ModelProvider[]>([]);
  const [defaultImageId, setDefaultImageId] = useState("");
  const [characters, setCharacters] = useState<CharacterCard[]>([]);

  // 遮罩局部重绘 & 叠字导出：全部显式绑定具体目标对象（ID + path）
  const [maskTarget, setMaskTarget] = useState<{ id: string; path: string } | null>(null);
  const [studioMode, setStudioMode] = useState<{
    open: boolean;
    imagePath: string | null;
    docId?: string | null;
    layerId?: string | null;
  }>({ open: false, imagePath: null, docId: null, layerId: null });
  const [posterTarget, setPosterTarget] = useState<{ id: string; path: string } | null>(null);
  const [posterNaturalSize, setPosterNaturalSize] = useState<{ w: number; h: number }>({ w: 1024, h: 576 });
  const [posterTitle, setPosterTitle] = useState("");
  const [posterX, setPosterX] = useState(0.08);
  const [posterY, setPosterY] = useState(0.14);
  const [posterFontSize, setPosterFontSize] = useState(52);
  const [posterColor, setPosterColor] = useState("#ffffff");
  const [posterAlign, setPosterAlign] = useState<"left" | "center" | "right">("left");
  const refFileInputRef = useRef<HTMLInputElement>(null);
  const [uploadingRef, setUploadingRef] = useState(false);

  const memoryProjectId = resolveStyleMemoryProjectId(boundProjectId);
  const boundProjectName = useMemo(
    () => projects.find((p) => p.projectId === boundProjectId)?.name ?? null,
    [projects, boundProjectId],
  );

  useEffect(() => {
    let active = true;
    void loadProjectMemory(memoryProjectId)
      .then((mem) => {
        if (!active) return;
        setMemory(mem);
        setMemoryDraft({
          styleDirectives: mem.styleDirectives,
          paletteText: mem.palette.join(", "),
          bannedElements: mem.bannedElements,
        });
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [memoryProjectId]);

  useEffect(() => {
    void listProjects().then(setProjects).catch(() => {});
    void saiosRpc<{ items?: CharacterCard[] }>("saios_character_list")
      .then((res) => setCharacters(res.items ?? []))
      .catch(() => {});
    void modelProviders()
      .then((s) => {
        if (!s) return;
        setImageProviders(s.providers);
        setDefaultImageId(s.imageId);
      })
      .catch(() => {});
  }, []);

  const handleUploadRefFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setUploadingRef(true);
    setError("");
    try {
      const remaining = Math.max(0, 4 - sourceImages.length);
      if (remaining === 0) {
        setError("参考图最多支持 4 张，请先移除一张再上传");
        return;
      }
      const picked = Array.from(files).slice(0, remaining);
      for (const file of picked) {
        const inspection = await inspectImageFile(file);
        if (!inspection.ok) throw new Error(inspection.error);
        const dataUrl = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result || ""));
          reader.onerror = () => reject(new Error(`读取本地图片失败：${file.name}`));
          reader.readAsDataURL(file);
        });
        const savedPath = await saiosRpc<string>("upload_image_base64", {
          dataBase64: dataUrl,
          prefix: "ref",
        });
        addSourceImage(savedPath);
      }
      setStatusMsg(`已添加 ${picked.length} 张参考图（当前共 ${Math.min(4, sourceImages.length + picked.length)} 张）`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setUploadingRef(false);
    }
  };

  const previewCloseRef = useRef<HTMLButtonElement>(null);
  const previewOpenerRef = useRef<HTMLElement | null>(null);

  const openPreview = useCallback((url: string, label = "大图预览") => {
    previewOpenerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setPreviewModal({ url, label });
  }, []);
  const closePreview = useCallback(() => setPreviewModal(null), []);

  useEffect(() => {
    if (!previewModal) return;
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") {
        ev.stopPropagation();
        closePreview();
      }
    };
    window.addEventListener("keydown", onKey, true);
    previewCloseRef.current?.focus();
    return () => {
      window.removeEventListener("keydown", onKey, true);
      previewOpenerRef.current?.focus();
    };
  }, [previewModal, closePreview]);

  const refreshInFlight = useRef(false);
  const refreshAll = useCallback(async () => {
    if (refreshInFlight.current) return;
    refreshInFlight.current = true;
    try {
      const ctx = consumePageContext<{
        prompt?: string;
        sourceImagePath?: string;
        studioDocId?: string;
        workId?: string;
        layerId?: string;
        projectId?: string;
        mode?: "social" | "studio";
      }>("image");
      if (ctx?.projectId) setBoundProjectId(ctx.projectId);
      const targetStudioDocId = ctx?.studioDocId || (ctx?.workId?.startsWith("doc-") ? ctx.workId : undefined);
      if (targetStudioDocId) {
        setStudioMode({
          open: true,
          imagePath: null,
          docId: targetStudioDocId,
          layerId: ctx?.layerId ?? null,
        });
      }
      if (ctx?.mode === "social") {
        setWorkbenchMode("social");
        if (ctx.sourceImagePath) {
          setSocialIncomingImg({ path: ctx.sourceImagePath, seq: Date.now() });
        }
      } else if (ctx?.prompt || ctx?.sourceImagePath || (ctx?.workId && !targetStudioDocId)) {
        setWorkbenchMode("studio");
      }
      if (ctx?.prompt) setPrompt(ctx.prompt);
      if (ctx?.sourceImagePath && ctx?.mode !== "social") {
        addSourceImage(ctx.sourceImagePath);
        setStatusMsg("已载入历史作品作为参考图");
      }
      const [jList, verifiedHistory, mode, info, lp] = await Promise.all([
        saiosRpc<JobRecord[]>("poll_jobs"),
        fetchVerifiedImageHistory(50),
        saiosRpc<string>("get_provider_mode"),
        saiosRpc<{ provider: string }>("app_info"),
        saiosRpc<LocalPromptsPayload>("local_prompts").catch(() => ({ favorites: [], custom: [] })),
      ]);
      const jobExisting = await filterExistingPaths(
        jList.map((j) => j.resultPath || "").filter(Boolean),
      );
      const cleanJobs = jList.map((j) =>
        j.resultPath && !jobExisting.has(j.resultPath) ? { ...j, resultPath: null } : j,
      );

      setJobs(cleanJobs);
      setHistory(verifiedHistory);
      setProviderMode(mode);
      setProviderName(info.provider || "");
      setLocalPrompts(lp);
      if (ctx?.workId && !targetStudioDocId) {
        setSelectedSlotId(ctx.workId);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      refreshInFlight.current = false;
    }
  }, [addSourceImage]);

  const prevSettledCountRef = useRef(0);
  const pollJobsLight = useCallback(async () => {
    if (refreshInFlight.current) return;
    refreshInFlight.current = true;
    try {
      const jList = await saiosRpc<JobRecord[]>("poll_jobs");
      const jobExisting = await filterExistingPaths(
        jList.map((j) => j.resultPath || "").filter(Boolean),
      );
      const cleanJobs = jList.map((j) =>
        j.resultPath && !jobExisting.has(j.resultPath) ? { ...j, resultPath: null } : j,
      );
      const settledCount = cleanJobs.filter((j) => Boolean(j.resultPath)).length;
      if (settledCount > prevSettledCountRef.current) {
        void fetchVerifiedImageHistory(50)
          .then((verified) => setHistory(verified))
          .catch(() => {});
      }
      prevSettledCountRef.current = settledCount;
      setJobs(cleanJobs);
    } catch {
      /* 轮询失败静默：下一拍重试 */
    } finally {
      refreshInFlight.current = false;
    }
  }, []);

  const loading = useSaiosInit(refreshAll);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      writeDraft<ImageDraft>(IMAGE_DRAFT_KEY, { prompt, negPrompt, style, ratio, count, longEdge, hdFix });
    }, 400);
    return () => window.clearTimeout(timer);
  }, [prompt, negPrompt, style, ratio, count, longEdge, hdFix]);

  const activeBatchJobs = useMemo(
    () => (activeBatchIds.length > 0 ? jobs.filter((j) => activeBatchIds.includes(j.id)) : jobs.slice(0, 4)),
    [activeBatchIds, jobs],
  );
  const hasPending = activeBatchJobs.some((j) => j.status === "排队中" || j.status === "运行中");

  useEffect(() => {
    if (!hasPending) return;
    const id = setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return;
      void pollJobsLight();
    }, 1000);
    return () => clearInterval(id);
  }, [hasPending, pollJobsLight]);

  const displaySlots = useMemo(
    () => buildDisplaySlots(activeBatchJobs, history),
    [activeBatchJobs, history],
  );
  const selectedRes = useMemo(
    () => resolveSelectedImageSlot(displaySlots, selectedSlotId, brokenPaths),
    [displaySlots, selectedSlotId, brokenPaths],
  );
  const selectedUsableSlot = selectedRes.usable ? selectedRes.slot : null;

  // 若当前未选定任何 ID 而解析结果已给出初始选中项，则同步稳定 ID（不会在轮询重排时覆盖用户已选 ID）。
  useEffect(() => {
    if (!selectedSlotId && selectedRes.selectedId) {
      setSelectedSlotId(selectedRes.selectedId);
    }
  }, [selectedSlotId, selectedRes.selectedId]);

  const runCritiqueForSlot = useCallback(
    async (slot: ImageSlotItem) => {
      if (!slot.resultPath || critiquing) return;
      setCritiquing(true);
      setError("");
      try {
        const { critique, error: critErr } = await critiqueGeneratedImage({
          imagePath: slot.resultPath,
          goal: prompt,
          briefNotes: brief?.layoutNotes ?? null,
        });
        if (critique) {
          setCritiqueResult({ targetId: slot.id, targetPath: slot.resultPath, report: critique });
          setStatusMsg(`视觉自检完成（针对 ${slot.id}）：${critique.score} 分，仅提供建议，不会自动扣费重绘`);
        } else if (critErr) {
          setError(`视觉自检未返回结果：${critErr}`);
        }
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setCritiquing(false);
      }
    },
    [brief?.layoutNotes, critiquing, prompt],
  );

  // 开启自动自检时，仅对当前选中的已完成结果做只读质检并展示建议，绝不自动触发额外生图。
  useEffect(() => {
    if (!autoCritique || hasPending || activeBatchIds.length === 0) return;
    if (!selectedUsableSlot?.resultPath) return;
    const targetKey = `${activeBatchIds.join(",")}|${selectedUsableSlot.id}`;
    if (critiquedTargetRef.current === targetKey) return;
    critiquedTargetRef.current = targetKey;
    void runCritiqueForSlot(selectedUsableSlot);
  }, [autoCritique, hasPending, activeBatchIds, selectedUsableSlot, runCritiqueForSlot]);

  const activeStyleSuffix = STYLES.find((s) => s.name === style)?.suffix ?? "";

  const currentSubmitPreview = useMemo(
    () =>
      buildImageSubmitParams({
        prompt,
        negPrompt,
        styleSuffix: activeStyleSuffix,
        ratio,
        longEdge,
        count,
        hdFix,
        sourceImages,
        useMemory,
        memory,
        imageProviders,
        defaultImageId,
      }),
    [prompt, negPrompt, activeStyleSuffix, ratio, longEdge, count, hdFix, sourceImages, useMemory, memory, imageProviders, defaultImageId],
  );

  const executeSubmit = async (override?: {
    prompt?: string;
    sourceImage?: string | null;
    maskImage?: string | null;
    isExtraRefinement?: boolean;
  }) => {
    const rawPrompt = (override?.prompt ?? prompt).trim();
    if (!rawPrompt) {
      setError("请填写主提示词");
      return;
    }

    const built = buildImageSubmitParams({
      prompt,
      negPrompt,
      styleSuffix: activeStyleSuffix,
      ratio,
      longEdge,
      count,
      hdFix,
      sourceImages,
      overridePrompt: override?.prompt,
      overrideSourceImage: override?.sourceImage,
      maskImage: override?.maskImage,
      isExtraRefinement: override?.isExtraRefinement,
      useMemory,
      memory,
      imageProviders,
      defaultImageId,
    });

    if (!override?.isExtraRefinement) {
      setCritiqueResult(null);
      critiquedTargetRef.current = "";
    }

    setSubmitting(true);
    setError("");
    setStatusMsg(built.route.reason);
    try {
      const res = await saiosRpc<{
        items: { ok: boolean; id: string; error: string | null }[];
        ids: string[];
        failed: number;
        message: string;
      }>("submit_job", {
        payload: {
          prompt: built.prompt,
          ratio: built.ratio,
          longEdge: built.longEdge,
          count: built.count,
          sourceImage: built.sourceImage,
          sourceImages: built.sourceImages,
          maskImage: built.maskImage,
          negativePrompt: built.negativePrompt,
          providerId: built.providerId,
        },
      });
      // 额外生成保留原批次结果可见，把新任务 ID 追加/置顶而不是丢失原图，并允许用户继续对照原图。
      if (override?.isExtraRefinement && activeBatchIds.length > 0) {
        setActiveBatchIds((prev) => [...res.ids, ...prev.filter((id) => !res.ids.includes(id))].slice(0, 6));
      } else {
        setActiveBatchIds(res.ids);
        setSelectedSlotId(res.ids[0] ?? null);
      }
      const matchedProvider = built.providerId
        ? imageProviders.find((p) => p.id === built.providerId)
        : null;
      setLastBatchSnapshot({
        submittedAt: Date.now(),
        prompt: built.prompt,
        negativePrompt: built.negativePrompt ?? null,
        ratio: built.ratio,
        longEdge: built.longEdge,
        count: built.count,
        sourceCount: built.sourceImages?.length ?? (built.sourceImage ? 1 : 0),
        channel:
          providerMode === "mock"
            ? "演练模式 (mock)"
            : matchedProvider
              ? `${matchedProvider.name} (${matchedProvider.model})`
              : providerName || built.route.reason || "自动路由",
        jobIds: res.ids,
      });
      setStatusMsg(`${res.message} · ${built.route.reason}`);
      if (res.failed > 0) {
        const reasons = res.items
          .filter((it) => !it.ok && it.error)
          .map((it) => it.error)
          .filter((v, i, arr) => v && arr.indexOf(v) === i)
          .join("；");
        setError(`有 ${res.failed} 个任务提交失败：${reasons ?? "未知原因"}。已入队任务与原图不受影响。`);
      }
      await refreshAll();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSubmitting(false);
    }
  };

  const requestExtraGenerateConfirm = (req: {
    kind: PendingExtraGenerateConfirm["kind"];
    actionLabel: string;
    targetId: string;
    targetPath: string;
    prompt: string;
    maskImage?: string | null;
  }) => {
    const built = buildImageSubmitParams({
      prompt,
      negPrompt,
      styleSuffix: activeStyleSuffix,
      ratio,
      longEdge,
      count: 1,
      hdFix,
      sourceImages,
      overridePrompt: req.prompt,
      overrideSourceImage: req.targetPath,
      maskImage: req.maskImage,
      isExtraRefinement: true,
      useMemory: false,
      memory: null,
      imageProviders,
      defaultImageId,
    });
    const dedupKey = makeExtraSubmitDedupKey(req.kind, req.targetId, req.prompt, req.maskImage);
    const channelText = providerMode === "mock"
      ? "演练模式（Mock · 零费用）"
      : `${providerName || "真实出图通道"}（按已配置服务商计费）`;
    setPendingExtraConfirm({
      kind: req.kind,
      actionLabel: req.actionLabel,
      targetId: req.targetId,
      targetPath: req.targetPath,
      prompt: req.prompt.trim(),
      maskImage: req.maskImage ?? null,
      ratio: built.ratio,
      longEdge: built.longEdge,
      count: 1,
      providerLabel: channelText,
      costHint: built.maskSupportWarning ? `${channelText} · ${built.maskSupportWarning}` : channelText,
      routeReason: built.route.reason,
      dedupKey,
    });
  };

  const handleConfirmExtraGenerate = async () => {
    if (!pendingExtraConfirm || submitting) return;
    const now = Date.now();
    if (shouldBlockDuplicateExtraSubmit(lastExtraSubmitRef.current, pendingExtraConfirm.dedupKey, now)) {
      setError("刚刚已提交过相同的额外重绘请求（防重保护），原图与任务均保留，请稍候查看进度。");
      setPendingExtraConfirm(null);
      return;
    }
    lastExtraSubmitRef.current = { key: pendingExtraConfirm.dedupKey, at: now };
    const req = pendingExtraConfirm;
    setPendingExtraConfirm(null);
    await executeSubmit({
      prompt: req.prompt,
      sourceImage: req.targetPath,
      maskImage: req.maskImage,
      isExtraRefinement: true,
    });
  };

  const handleOptimizePrompt = async () => {
    if (!prompt.trim() || optimizing) return;
    setOptimizing(true);
    setError("");
    try {
      const planned = await planVisualBrief({
        prompt,
        memoryContext: useMemory ? memoryContextSummary(memory) : "",
        refNames: sourceImages.length > 0 ? sourceImages.map((p, i) => `图${i + 1}:${p.split(/[\\/]/).pop() || "参考图"}`) : undefined,
      });
      if (planned?.refinedPrompt) {
        setBrief(planned);
        setPrompt(planned.refinedPrompt);
        if (planned.negativePrompt) setNegPrompt(planned.negativePrompt);
        if (planned.suggestedRatio && RATIOS.includes(planned.suggestedRatio)) {
          setRatio(planned.suggestedRatio);
        }
        setStatusMsg(`已完成创意策划（${planned.model}）`);
        return;
      }
      const res = await saiosRpc<{ content: string }>("chat_complete_v2", {
        messages: [
          {
            role: "system",
            content:
              "你是专业 AI 绘画提示词工程师。把用户的画面灵感润色扩展为更具镜头感、光线描述、材质细节的中文提示词（80-140字）。直接输出最终提示词正文，严禁输出思考过程、字数统计、编号或任何前后缀说明。",
          },
          { role: "user", content: `画风：${style}\n原提示词：${prompt}` },
        ],
        maxTokens: 1500,
        temperature: 0.7,
      });
      if (res.content) {
        const cleaned = cleanOptimizedPrompt(res.content);
        if (cleaned) {
          setPrompt(cleaned);
          setStatusMsg("已完成提示词优化");
        } else {
          setError("当前对话模型仅返回了思考过程而未输出最终提示词，请重试或切换非思考模型");
        }
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setOptimizing(false);
    }
  };

  const handleSavePrompt = async () => {
    if (!prompt.trim()) return;
    try {
      const entry: LocalPromptItem = {
        id: `prm-${Date.now()}`,
        title: `${style} · ${prompt.trim().slice(0, 14)}`,
        category: style,
        prompt: prompt.trim(),
        notes: negPrompt,
        tags: [style, ratio],
        custom: true,
      };
      const updated = await saiosRpc<LocalPromptsPayload>("save_local_prompt", { entry });
      setLocalPrompts(updated);
      setStatusMsg("已存入本地提示词账本");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const handleDeletePrompt = async (id: string) => {
    try {
      const updated = await saiosRpc<LocalPromptsPayload>("delete_local_prompt", { id });
      setLocalPrompts(updated);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const handleDeleteHistory = async (id: string) => {
    if (id.startsWith("disk-")) return;
    try {
      await saiosRpc("delete_history", { id });
      await refreshAll();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const handleToggleMock = async () => {
    const next = providerMode === "mock" ? "auto" : "mock";
    const m = await saiosRpc<string>("set_provider_mode", { mode: next });
    setProviderMode(m);
    await refreshAll();
  };

  const handleCancelQueued = async () => {
    for (const j of activeBatchJobs) {
      if (j.status === "排队中") {
        await saiosRpc("cancel_job", { id: j.id }).catch(() => {});
      }
    }
    await refreshAll();
  };

  const handleSaveMemoryDraft = async () => {
    if (!memory || memorySaving) return;
    setMemorySaving(true);
    try {
      const saved = await saveProjectMemory({
        ...memory,
        projectId: memoryProjectId,
        styleDirectives: memoryDraft.styleDirectives.trim(),
        palette: memoryDraft.paletteText
          .split(/[,，]/)
          .map((s) => s.trim())
          .filter(Boolean),
        bannedElements: memoryDraft.bannedElements.trim(),
      });
      setMemory(saved);
      setStatusMsg(`已保存风格记忆（归属：${boundProjectName ? `项目「${boundProjectName}」` : "全局默认"}）`);
      setMemoryOpen(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setMemorySaving(false);
    }
  };

  const openDesignStudioWith = (slot: { resultPath: string | null; prompt?: string } | null) => {
    setStudioMode({
      open: true,
      imagePath: slot?.resultPath ?? null,
      docId: null,
      layerId: null,
    });
  };

  const openDrawingWith = (imagePath: string) => {
    navigateWithContext("drawing", {
      imagePath,
      projectId: boundProjectId || undefined,
    });
  };

  const openVideoWith = (imagePath: string, titleHint?: string) => {
    navigateWithContext("video", {
      imagePaths: [imagePath],
      title: (titleHint || prompt.trim().slice(0, 18) || "AI 生图短片").trim(),
      projectId: boundProjectId || undefined,
    });
  };

  const handoffSelectedToDialogue = (slot: { id: string; resultPath: string | null; prompt?: string }) => {
    if (!slot.resultPath) return;
    navigateWithContext("dialogue", {
      projectId: boundProjectId || undefined,
      workId: slot.id,
      prompt: `请基于我选中的生图结果（${slot.id}，文件：${slot.resultPath.split(/[\\/]/).pop()}）协助规划下一步修改、入画布或扩展分镜：${(slot.prompt || prompt).slice(0, 120)}`,
    });
  };

  const doneCount = activeBatchJobs.filter((j) => j.status === "完成").length;
  const pct = activeBatchJobs.length > 0 ? Math.round((doneCount / activeBatchJobs.length) * 100) : 0;
  const savedPromptList = [...(localPrompts.custom ?? []), ...(localPrompts.favorites ?? [])];
  const validHistory = useMemo(() => {
    const q = historyQuery.trim().toLowerCase();
    return history.filter((item) => {
      if (brokenPaths[item.assetPath]) return false;
      if (!q) return true;
      return item.prompt.toLowerCase().includes(q) || item.id.toLowerCase().includes(q);
    });
  }, [history, brokenPaths, historyQuery]);
  const visibleHistory = historyExpanded ? validHistory : validHistory.slice(0, 10);

  if (studioMode.open) {
    return (
      <ImageStudioPage
        initialImagePath={studioMode.imagePath}
        initialDocId={studioMode.docId}
        initialProjectId={boundProjectId || "default"}
        initialSelectedId={studioMode.layerId ?? null}
        initialTitle={prompt.trim().slice(0, 20) || "AI 作品工程"}
        onBack={() => setStudioMode({ open: false, imagePath: null, docId: null, layerId: null })}
      />
    );
  }

  const sendImageToSocialCard = (imagePath: string) => {
    setSocialIncomingImg({ path: imagePath, seq: Date.now() });
    setWorkbenchMode("social");
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <div className="saios-page-head">
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
            <h1 className="saios-page-title">AI 生图</h1>
            <div style={{ display: "flex", gap: 6 }} role="tablist" aria-label="AI 生图模式切换">
              <button
                type="button"
                role="tab"
                aria-selected={workbenchMode === "social"}
                onClick={() => setWorkbenchMode("social")}
                className={workbenchMode === "social" ? "saios-btn-primary is-sm" : "saios-btn-ghost is-sm"}
              >
                <Sparkles size={12} /> 图文贴图（小红书 / 公众号）
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={workbenchMode === "studio"}
                onClick={() => setWorkbenchMode("studio")}
                className={workbenchMode === "studio" ? "saios-btn-primary is-sm" : "saios-btn-ghost is-sm"}
              >
                <Paintbrush size={12} /> 自由生图 / 精修
              </button>
            </div>
          </div>
          <p className="saios-page-subtitle">
            {workbenchMode === "social"
              ? "贴长文字 → AI 起标题拆卡 + Handraw 408 画风无字插画 + 视觉体检 + 一键导双平台发稿包"
              : `当前通道：${providerMode === "mock" ? "演练模式 (零费用)" : providerName || "自动路由"} · 风格记忆归属：${boundProjectName ? `项目「${boundProjectName}」` : "全局默认"}`}
          </p>
        </div>
        <div className="saios-head-actions">
          {workbenchMode === "studio" && (
            <select
              aria-label="绑定所属项目"
              value={boundProjectId}
              onChange={(e) => setBoundProjectId(e.target.value)}
              className="saios-select"
              style={{ width: 170, height: 30, fontSize: 11.5 }}
            >
              <option value="">全局默认（未绑定项目）</option>
              {projects.map((p) => (
                <option key={p.projectId} value={p.projectId}>
                  项目：{p.name}
                </option>
              ))}
            </select>
          )}
          <button
            type="button"
            onClick={() => openDesignStudioWith(selectedUsableSlot)}
            className="saios-btn-ghost is-sm"
            title={selectedUsableSlot ? `带着选中结果 ${selectedUsableSlot.id} 进入设计工作室` : "新建空白设计工作室工程"}
          >
            <Layers size={13} /> 设计工作室
          </button>
          <button
            type="button"
            onClick={() => void handleToggleMock()}
            className={`saios-pill ${providerMode === "mock" ? "is-active" : ""}`}
          >
            {providerMode === "mock" ? "● 演练模式 (零费用)" : "● 真实通道 (auto)"}
          </button>
          <button type="button" onClick={() => void refreshAll()} className="saios-btn-ghost is-sm">
            <RefreshCw size={12} /> 刷新 ({loading && history.length === 0 ? "…" : history.length})
          </button>
        </div>
      </div>

      {workbenchMode === "social" ? (
        <SocialPublishStudio
          history={validHistory}
          providerMode={providerMode}
          providerName={providerName}
          incomingImage={socialIncomingImg}
          onOpenDesignStudio={(imagePath, title) => {
            setPrompt(title);
            openDesignStudioWith({ resultPath: imagePath, prompt: title });
          }}
          onRefreshHistory={refreshAll}
        />
      ) : (
      <>
      {statusMsg && (
        <div className="saios-subcard" style={{ borderColor: "rgb(46 229 157 / 45%)", padding: "8px 12px", fontSize: 12, color: "#9cf7d1" }}>
          ✓ {statusMsg}
        </div>
      )}
      {error && (
        <div className="saios-subcard" role="alert" style={{ borderColor: "rgb(255 91 121 / 55%)", padding: "8px 12px", fontSize: 12, color: "#ffd1dc" }}>
          ⚠ {error}
        </div>
      )}

      <div className="saios-cols-3">
        {/* 左栏：提示词、角色锚点与参考图 */}
        <section className="saios-panel">
          <div className="saios-panel-head">
            <h2 className="saios-panel-title">✎ 提示词与参考图</h2>
            <button type="button" onClick={() => void handleSavePrompt()} className="saios-btn-ghost is-sm">
              <BookmarkPlus size={12} /> 收藏提示词
            </button>
          </div>
          <div>
            <label className="saios-field-label" htmlFor="saios-image-prompt"><span>主提示词</span></label>
            {characters.length > 0 && (
              <div style={{ display: "flex", gap: 5, flexWrap: "wrap", marginBottom: 6, alignItems: "center", maxHeight: 62, overflowY: "auto" }}>
                <span style={{ fontSize: 11, color: "var(--saios-muted)" }}>角色锚点 ({characters.length})：</span>
                {characters.map((ch) => (
                  <button
                    key={ch.id}
                    type="button"
                    onClick={() => {
                      const ref = ch.turnaroundPath || ch.avatarPath;
                      if (ref) addSourceImage(ref);
                      const snippet = [ch.name, ch.outfitNotes?.trim(), ch.stylePrompt?.trim()]
                        .filter(Boolean)
                        .join("，");
                      if (snippet) {
                        setPrompt((prev) => (prev.includes(ch.name) ? prev : `${snippet}，${prev}`));
                      }
                      setStatusMsg(`已注入角色「${ch.name}」一致性锚点`);
                    }}
                    className="saios-pill"
                    style={{ height: 22, fontSize: 10.5 }}
                  >
                    @{ch.name}
                    {ch.turnaroundPath ? " (三视图)" : ch.avatarPath ? " (立绘)" : ""}
                  </button>
                ))}
              </div>
            )}
            <textarea
              id="saios-image-prompt"
              rows={4}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              className="saios-textarea"
            />
          </div>
          <details>
            <summary style={{ cursor: "pointer", fontSize: 11.5, color: "var(--saios-muted)", fontWeight: 600 }}>
              负面提示词 / 反向约束（按需展开{negPrompt.trim() ? " · 已填写" : ""}）
            </summary>
            <div style={{ marginTop: 6 }}>
              <label className="saios-field-label" htmlFor="saios-image-neg"><span>反向约束</span></label>
              <textarea
                id="saios-image-neg"
                rows={2}
                value={negPrompt}
                onChange={(e) => setNegPrompt(e.target.value)}
                className="saios-textarea"
              />
            </div>
          </details>
          {sourceImages.length > 0 && (
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 11.5 }}>
                <span>已挂载参考图 ({sourceImages.length}/4)</span>
                <div style={{ display: "flex", gap: 6 }}>
                  {sourceImages.length >= 2 && (
                    <button
                      type="button"
                      onClick={() =>
                        setPrompt("保持图1的主体人物外貌与服装特征，自然融入到图2的场景、透视与光影氛围中，画面协调统一")
                      }
                      className="saios-btn-ghost is-sm"
                    >
                      填入多图融合词
                    </button>
                  )}
                  <button type="button" onClick={() => setSourceImages([])} className="saios-btn-ghost is-sm is-danger">
                    全部清除
                  </button>
                </div>
              </div>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(4, minmax(0, 1fr))", gap: 6 }}>
                {sourceImages.map((imgPath, idx) => (
                  <div key={imgPath} className="saios-thumb" style={{ height: 54, position: "relative" }}>
                    <img src={saiosAssetUrl(imgPath)} alt={`图${idx + 1}`} />
                    <span
                      style={{
                        position: "absolute",
                        left: 4,
                        bottom: 4,
                        padding: "1px 5px",
                        borderRadius: 4,
                        background: "rgb(4 11 28 / 82%)",
                        color: "#fff",
                        fontSize: 10,
                        fontWeight: 600,
                      }}
                    >
                      图{idx + 1}
                    </span>
                    <button
                      type="button"
                      aria-label={`移除图${idx + 1}`}
                      onClick={() => setSourceImages((prev) => prev.filter((p) => p !== imgPath))}
                      style={{
                        position: "absolute",
                        right: 3,
                        top: 3,
                        width: 16,
                        height: 16,
                        borderRadius: 99,
                        border: 0,
                        background: "rgb(2 7 18 / 82%)",
                        color: "#fff",
                        fontSize: 10,
                        cursor: "pointer",
                        display: "grid",
                        placeItems: "center",
                      }}
                    >
                      ×
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <input
              ref={refFileInputRef}
              type="file"
              accept="image/*"
              multiple
              style={{ display: "none" }}
              onChange={(e) => {
                const files = e.target.files;
                void handleUploadRefFiles(files);
                e.target.value = "";
              }}
            />
            <button
              type="button"
              disabled={uploadingRef || sourceImages.length >= 4}
              onClick={() => refFileInputRef.current?.click()}
              className="saios-btn-ghost is-sm"
              style={{ width: "100%" }}
            >
              <ImagePlus size={12} /> {uploadingRef ? "上传参考图中…" : `上传本地参考图（${sourceImages.length}/4）`}
            </button>
          </div>
          <div>
            <div className="saios-field-label" id="saios-image-style-label"><span>✦ 风格预设</span></div>
            <div className="saios-grid-3" style={{ gap: 8 }} role="group" aria-labelledby="saios-image-style-label">
              {STYLES.map((s) => (
                <button
                  key={s.name}
                  type="button"
                  onClick={() => setStyle(s.name)}
                  aria-pressed={style === s.name}
                  className="saios-thumb"
                  style={{
                    height: 50,
                    cursor: "pointer",
                    borderColor: style === s.name ? "#7ca8ff" : "rgb(96 138 212 / 24%)",
                    boxShadow: style === s.name ? "0 0 14px rgb(84 134 255 / 45%)" : "none",
                  }}
                >
                  <img src={s.img} alt={s.name} style={{ opacity: 0.65 }} />
                  <span
                    style={{
                      position: "absolute",
                      inset: 0,
                      display: "grid",
                      placeItems: "center",
                      fontSize: 12,
                      fontWeight: 700,
                      color: "#fff",
                      background: "linear-gradient(180deg, rgb(6 14 36 / 20%), rgb(6 14 36 / 75%))",
                    }}
                  >
                    {s.name}
                  </span>
                </button>
              ))}
            </div>
          </div>
          <div className="saios-grid-2" style={{ gap: 8 }}>
            <button
              type="button"
              onClick={() => setPrompt(PRESET_PROMPTS[Math.floor(Math.random() * PRESET_PROMPTS.length)])}
              className="saios-btn-ghost"
            >
              <Shuffle size={13} /> 随机提示词
            </button>
            <button
              type="button"
              disabled={optimizing}
              onClick={() => void handleOptimizePrompt()}
              className="saios-btn-primary"
            >
              <Wand2 size={13} /> {optimizing ? "AI 优化中…" : "AI 优化提示词"}
            </button>
          </div>
          {savedPromptList.length > 0 && (
            <div style={{ display: "flex", flexDirection: "column", gap: 6, maxHeight: 110, overflowY: "auto", borderTop: "1px solid var(--saios-line)", paddingTop: 8 }}>
              <div style={{ fontSize: 11, color: "var(--saios-muted)" }}>
                <Heart size={10} style={{ display: "inline", marginRight: 4 }} /> 本地收藏词库 ({savedPromptList.length})
              </div>
              {savedPromptList.slice(0, 8).map((lp) => (
                <div key={lp.id} style={{ display: "flex", gap: 6, alignItems: "center" }}>
                  <button
                    type="button"
                    onClick={() => setPrompt(lp.prompt)}
                    className="saios-subcard is-clickable"
                    style={{ flex: 1, padding: "4px 8px", fontSize: 11, textAlign: "left", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}
                  >
                    {lp.title || lp.prompt}
                  </button>
                  {lp.custom && (
                    <button type="button" aria-label="删除提示词" onClick={() => void handleDeletePrompt(lp.id)} className="saios-btn-ghost is-icon is-danger" style={{ width: 22, height: 22 }}>
                      <Trash2 size={10} />
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>

        {/* 中栏：结果画布（稳定 ID 选中态 + 单卡独立操作 + 全局动作跟随所选对象） */}
        <section className="saios-panel" style={{ justifyContent: "space-between" }}>
          <div className="saios-panel-head">
            <div>
              <h2 className="saios-panel-title" style={{ fontSize: 16 }}>生成画布</h2>
              <div style={{ fontSize: 11.5, color: "var(--saios-cyan)", marginTop: 2 }}>
                {hasPending
                  ? `正在生成中 · ${doneCount}/${activeBatchJobs.length}`
                  : selectedRes.slot
                    ? `当前已选：#${displaySlots.findIndex((s) => s.id === selectedRes.slot?.id) + 1} (${selectedRes.slot.id.slice(0, 12)})`
                    : "准备就绪"}
              </div>
            </div>
            <span className="saios-pill">{count} 张 · {ratio}</span>
          </div>

          {selectedRes.invalidReason && (
            <div
              role="status"
              className="saios-subcard"
              style={{
                borderColor: "rgb(255 191 82 / 48%)",
                background: "rgb(88 58 14 / 32%)",
                color: "#ffe09e",
                fontSize: 11.5,
                gap: 6,
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                <AlertTriangle size={13} />
                <span>{selectedRes.invalidReason}</span>
              </div>
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                {selectedRes.fallbackSlot && (
                  <button
                    type="button"
                    className="saios-btn-primary is-sm"
                    onClick={() => setSelectedSlotId(selectedRes.fallbackSlot!.id)}
                  >
                    切换到可用结果 #{displaySlots.findIndex((s) => s.id === selectedRes.fallbackSlot?.id) + 1}
                  </button>
                )}
                <button
                  type="button"
                  disabled={submitting}
                  className="saios-btn-ghost is-sm"
                  onClick={() => void executeSubmit()}
                >
                  用原提示词重新生成
                </button>
              </div>
            </div>
          )}

          {displaySlots.length === 0 ? (
            <div
              className="saios-subcard"
              style={{ minHeight: 220, alignItems: "center", justifyContent: "center", textAlign: "center", color: "var(--saios-muted)", fontSize: 12.5 }}
            >
              尚未生成图片。在左侧填写提示词后点击右侧「开始生成」，结果将按张展示并支持独立选中操作。
            </div>
          ) : (
            <div className="saios-grid-2" style={{ gap: 10 }}>
              {displaySlots.map((slot, idx) => {
                const usable = isSlotUsable(slot, brokenPaths);
                const isSelected = slot.id === selectedRes.selectedId;
                const src = usable && slot.resultPath ? saiosAssetUrl(slot.resultPath) : "";
                return (
                  <div
                    key={slot.id}
                    data-slot-id={slot.id}
                    aria-selected={isSelected}
                    onClick={() => setSelectedSlotId(slot.id)}
                    className={`saios-subcard ${isSelected ? "is-active" : ""}`}
                    style={{
                      padding: 6,
                      gap: 6,
                      cursor: "pointer",
                      borderColor: isSelected ? "var(--saios-cyan)" : undefined,
                      boxShadow: isSelected ? "0 0 0 2px rgb(54 215 255 / 35%)" : undefined,
                    }}
                  >
                    <div
                      onDoubleClick={() => usable && src && openPreview(src, `结果 #${idx + 1} · ${slot.id}`)}
                      className="saios-thumb"
                      style={{
                        aspectRatio: "4 / 3",
                        background: "#050d20",
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center",
                      }}
                    >
                      {usable && src ? (
                        <img
                          src={src}
                          alt={slot.prompt || `结果 #${idx + 1}`}
                          style={{ objectFit: "contain", width: "100%", height: "100%" }}
                          onError={() => {
                            if (slot.resultPath && !brokenPaths[slot.resultPath]) {
                              setBrokenPaths((prev) => ({ ...prev, [slot.resultPath!]: true }));
                            }
                          }}
                        />
                      ) : (
                        <div style={{ padding: 12, textAlign: "center", fontSize: 11.5, color: slot.status === "失败" ? "#ff9eb0" : "var(--saios-muted)" }}>
                          {slot.status === "失败"
                            ? `生成失败：${slot.message || "上游异常"}`
                            : slot.status === "完成"
                              ? "图片文件不可读或已失效"
                              : `${slot.status}中…`}
                        </div>
                      )}
                      <span
                        style={{
                          position: "absolute",
                          left: 6,
                          top: 6,
                          padding: "2px 7px",
                          borderRadius: 6,
                          background: isSelected ? "rgb(14 116 144 / 92%)" : "rgb(5 12 28 / 78%)",
                          color: "#fff",
                          fontSize: 10.5,
                          fontWeight: 600,
                          display: "inline-flex",
                          alignItems: "center",
                          gap: 4,
                        }}
                      >
                        {isSelected && <Check size={11} />}
                        #{idx + 1} · {isSelected ? "已选中" : slot.status}
                      </span>
                    </div>

                    {/* 单图卡片独立操作：严格绑定该卡片自身 ID 与路径 */}
                    <div
                      style={{ display: "flex", gap: 4, flexWrap: "wrap" }}
                      onClick={(e) => e.stopPropagation()}
                    >
                      <button
                        type="button"
                        disabled={!usable || !src}
                        onClick={() => {
                          setSelectedSlotId(slot.id);
                          if (src) openPreview(src, `结果 #${idx + 1} · ${slot.id}`);
                        }}
                        className="saios-btn-ghost is-sm"
                        style={{ height: 22, padding: "0 6px", fontSize: 10 }}
                      >
                        预览
                      </button>
                      <button
                        type="button"
                        disabled={!usable || !slot.resultPath}
                        onClick={() => {
                          setSelectedSlotId(slot.id);
                          if (slot.resultPath) setMaskTarget({ id: slot.id, path: slot.resultPath });
                        }}
                        className="saios-btn-ghost is-sm"
                        style={{ height: 22, padding: "0 6px", fontSize: 10 }}
                      >
                        重绘
                      </button>
                      <button
                        type="button"
                        disabled={!usable || !slot.resultPath}
                        onClick={() => {
                          setSelectedSlotId(slot.id);
                          if (slot.resultPath) sendImageToSocialCard(slot.resultPath);
                        }}
                        className="saios-btn-ghost is-sm"
                        style={{ height: 22, padding: "0 6px", fontSize: 10 }}
                        title="带入图文贴图模式制作小红书/公众号封面与卡片"
                      >
                        做成贴图
                      </button>
                      <button
                        type="button"
                        disabled={!usable || !slot.resultPath}
                        onClick={() => {
                          setSelectedSlotId(slot.id);
                          if (slot.resultPath) setPosterTarget({ id: slot.id, path: slot.resultPath });
                        }}
                        className="saios-btn-ghost is-sm"
                        style={{ height: 22, padding: "0 6px", fontSize: 10 }}
                      >
                        叠字
                      </button>
                      <button
                        type="button"
                        disabled={!usable || !slot.resultPath}
                        onClick={() => {
                          setSelectedSlotId(slot.id);
                          openDesignStudioWith(slot);
                        }}
                        className="saios-btn-ghost is-sm"
                        style={{ height: 22, padding: "0 6px", fontSize: 10 }}
                      >
                        进画布
                      </button>
                      <button
                        type="button"
                        disabled={!usable || !slot.resultPath}
                        onClick={() => {
                          setSelectedSlotId(slot.id);
                          if (slot.resultPath) {
                            addSourceImage(slot.resultPath);
                            setStatusMsg(`已将结果 #${idx + 1}（${slot.id}）加入参考图`);
                          }
                        }}
                        className="saios-btn-ghost is-sm"
                        style={{ height: 22, padding: "0 6px", fontSize: 10 }}
                      >
                        设为参考
                      </button>
                      <button
                        type="button"
                        disabled={!usable || !slot.resultPath}
                        onClick={() => {
                          setSelectedSlotId(slot.id);
                          if (slot.resultPath) openDrawingWith(slot.resultPath);
                        }}
                        className="saios-btn-ghost is-sm"
                        style={{ height: 22, padding: "0 6px", fontSize: 10 }}
                      >
                        绘制动画
                      </button>
                      <button
                        type="button"
                        disabled={!usable || !slot.resultPath}
                        onClick={() => {
                          setSelectedSlotId(slot.id);
                          if (slot.resultPath) openVideoWith(slot.resultPath, slot.prompt);
                        }}
                        className="saios-btn-ghost is-sm"
                        style={{ height: 22, padding: "0 6px", fontSize: 10 }}
                      >
                        送视频
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* 针对当前已选结果的统一工具栏 */}
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            {lastBatchSnapshot && (
              <details style={{ fontSize: 11, color: "var(--saios-muted)" }}>
                <summary style={{ cursor: "pointer" }}>
                  本批输入快照：{lastBatchSnapshot.count} 张 · {lastBatchSnapshot.ratio} · {lastBatchSnapshot.channel} · 任务 {lastBatchSnapshot.jobIds.join(", ")}
                </summary>
                <div className="saios-subcard" style={{ marginTop: 6, padding: 8, fontSize: 11, gap: 4 }}>
                  <div>提示词：{lastBatchSnapshot.prompt}</div>
                  {lastBatchSnapshot.negativePrompt && <div>反向约束：{lastBatchSnapshot.negativePrompt}</div>}
                  <div>分辨率长边：{lastBatchSnapshot.longEdge}px · 参考图：{lastBatchSnapshot.sourceCount} 张</div>
                </div>
              </details>
            )}
            <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
              <div className="saios-progress-track" style={{ flex: 1 }}>
                <div className="saios-progress-fill" style={{ width: `${pct}%` }} />
              </div>
              <span style={{ fontSize: 11.5, color: "var(--saios-muted)", whiteSpace: "nowrap" }}>
                进度 {pct}%
              </span>
              {hasPending && (
                <button type="button" aria-label="取消排队" onClick={() => void handleCancelQueued()} className="saios-btn-ghost is-icon">
                  <Pause size={12} />
                </button>
              )}
            </div>

            <div style={{ display: "flex", justifyContent: "center", gap: 8, flexWrap: "wrap" }}>
              <button type="button" disabled={submitting} onClick={() => void executeSubmit()} className="saios-btn-ghost is-sm">
                <RefreshCw size={12} /> 重新生成
              </button>
              <button
                type="button"
                disabled={!selectedUsableSlot?.resultPath}
                onClick={() =>
                  selectedUsableSlot?.resultPath &&
                  openPreview(saiosAssetUrl(selectedUsableSlot.resultPath), `已选结果 · ${selectedUsableSlot.id}`)
                }
                className="saios-btn-ghost is-sm"
              >
                <Maximize2 size={12} /> 放大查看
              </button>
              <button
                type="button"
                disabled={!selectedUsableSlot?.resultPath}
                onClick={() => {
                  if (!selectedUsableSlot?.resultPath) return;
                  addSourceImage(selectedUsableSlot.resultPath);
                  setStatusMsg(`已将所选结果（${selectedUsableSlot.id}）设为参考图`);
                }}
                className="saios-btn-ghost is-sm"
              >
                <ImagePlus size={12} /> 作为参考图
              </button>
              <button
                type="button"
                disabled={!selectedUsableSlot?.resultPath}
                onClick={() =>
                  selectedUsableSlot?.resultPath &&
                  setMaskTarget({ id: selectedUsableSlot.id, path: selectedUsableSlot.resultPath })
                }
                className="saios-btn-ghost is-sm"
              >
                <Paintbrush size={12} /> 局部重绘
              </button>
              <button
                type="button"
                disabled={!selectedUsableSlot?.resultPath}
                onClick={() =>
                  selectedUsableSlot?.resultPath &&
                  setPosterTarget({ id: selectedUsableSlot.id, path: selectedUsableSlot.resultPath })
                }
                className="saios-btn-ghost is-sm"
              >
                <Layers size={12} /> 叠加文字
              </button>
              <button
                type="button"
                disabled={!selectedUsableSlot?.resultPath}
                onClick={() => selectedUsableSlot?.resultPath && openDrawingWith(selectedUsableSlot.resultPath)}
                className="saios-btn-ghost is-sm"
              >
                <Brush size={12} /> 绘制动画
              </button>
              <button
                type="button"
                disabled={!selectedUsableSlot?.resultPath}
                onClick={() =>
                  selectedUsableSlot?.resultPath &&
                  openVideoWith(selectedUsableSlot.resultPath, selectedUsableSlot.prompt)
                }
                className="saios-btn-ghost is-sm"
              >
                <Film size={12} /> 送往视频
              </button>
              <button
                type="button"
                disabled={!selectedUsableSlot?.resultPath}
                onClick={() => selectedUsableSlot && handoffSelectedToDialogue(selectedUsableSlot)}
                className="saios-btn-ghost is-sm"
              >
                <MessageSquare size={12} /> 交给对话
              </button>
              <button
                type="button"
                disabled={!selectedUsableSlot?.resultPath || critiquing}
                onClick={() => selectedUsableSlot && void runCritiqueForSlot(selectedUsableSlot)}
                className="saios-btn-ghost is-sm"
              >
                <ShieldCheck size={12} /> {critiquing ? "自检中…" : "视觉自检"}
              </button>
              {selectedUsableSlot?.resultPath && (
                <a
                  href={saiosAssetUrl(selectedUsableSlot.resultPath)}
                  download={`yuncai-${selectedUsableSlot.id}.png`}
                  className="saios-btn-ghost is-sm"
                  style={{ textDecoration: "none" }}
                >
                  <Download size={12} /> 下载原图
                </a>
              )}
            </div>

            {brief?.layoutNotes && (
              <div style={{ fontSize: 11, color: "var(--saios-muted)", textAlign: "center" }}>
                策划建议：{brief.layoutNotes}
              </div>
            )}

            {/* 视觉自检结果卡：明确拆分「查看建议」「采纳到提示词」「确认后额外重绘」三个动作 */}
            {(critiquing || critiqueResult) && (
              <div
                className="saios-subcard"
                style={{
                  borderColor: critiqueResult?.report.passed ? "rgb(54 215 255 / 40%)" : "rgb(255 191 82 / 48%)",
                  fontSize: 11.5,
                  gap: 6,
                }}
              >
                <div style={{ color: critiqueResult?.report.passed ? "var(--saios-cyan)" : "#ffe09e", fontWeight: 600 }}>
                  {critiquing
                    ? "正在对所选成图进行视觉自检（只读分析，不会自动重绘）…"
                    : critiqueResult
                      ? `视觉自检（对象 ${critiqueResult.targetId.slice(0, 12)}）：${critiqueResult.report.score} 分 · ${critiqueResult.report.passed ? "建议通过" : "建议优化"}`
                      : ""}
                </div>
                {critiqueResult?.report.issues.length ? (
                  <div style={{ color: "var(--saios-muted)" }}>
                    发现问题：{critiqueResult.report.issues.join("；")}
                  </div>
                ) : null}
                {critiqueResult?.report.fixPrompt?.trim() && (
                  <>
                    <div style={{ color: "#d6e6ff" }}>
                      修改建议：{critiqueResult.report.fixPrompt.trim()}
                    </div>
                    <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                      <button
                        type="button"
                        className="saios-btn-ghost is-sm"
                        onClick={() => {
                          setPrompt(critiqueResult.report.fixPrompt!.trim());
                          setStatusMsg("已采纳自检建议到主提示词（未自动提交，可继续修改后再生成）");
                        }}
                      >
                        采纳建议到提示词
                      </button>
                      <button
                        type="button"
                        disabled={submitting}
                        className="saios-btn-primary is-sm"
                        onClick={() =>
                          requestExtraGenerateConfirm({
                            kind: "critique-fix",
                            actionLabel: "按质检建议定向重绘",
                            targetId: critiqueResult.targetId,
                            targetPath: critiqueResult.targetPath,
                            prompt: critiqueResult.report.fixPrompt!.trim(),
                          })
                        }
                      >
                        <Wand2 size={12} /> 按建议重绘所选图（需确认）
                      </button>
                    </div>
                  </>
                )}
              </div>
            )}
          </div>
        </section>

        {/* 右栏：参数设置与提交预览 */}
        <aside className="saios-panel">
          <div className="saios-panel-head">
            <h2 className="saios-panel-title">⚙ 参数设置</h2>
            <button
              type="button"
              onClick={() => {
                setRatio("16:9");
                setCount(2);
                setLongEdge(1024);
                setHdFix(true);
                setSourceImages([]);
              }}
              className="saios-btn-ghost is-sm"
            >
              重置
            </button>
          </div>

          <div>
            <div className="saios-field-label" id="saios-image-ratio-label"><span>画面比例</span></div>
            <div className="saios-grid-3" style={{ gap: 7 }} role="group" aria-labelledby="saios-image-ratio-label">
              {RATIOS.map((r) => (
                <button key={r} type="button" onClick={() => setRatio(r)} aria-pressed={ratio === r} className={`saios-pill ${ratio === r ? "is-active" : ""}`}>
                  {r}
                </button>
              ))}
            </div>
          </div>

          <div>
            <label className="saios-field-label" htmlFor="saios-image-count"><span>生成数量</span><strong>{count} 张</strong></label>
            <input id="saios-image-count" type="range" min={1} max={4} value={count} onChange={(e) => setCount(Number(e.target.value))} className="saios-range" />
          </div>

          <div>
            <label className="saios-field-label" htmlFor="saios-image-longedge"><span>长边分辨率</span><strong>{longEdge} px</strong></label>
            <input id="saios-image-longedge" type="range" min={512} max={2048} step={128} value={longEdge} onChange={(e) => setLongEdge(Number(e.target.value))} className="saios-range" />
          </div>

          <details style={{ borderTop: "1px solid var(--saios-line)", paddingTop: 10 }}>
            <summary style={{ cursor: "pointer", fontSize: 11.5, color: "var(--saios-muted)", fontWeight: 600 }}>
              高级选项：视觉自检 · 风格记忆 · 路由通道
            </summary>
            <div style={{ display: "flex", flexDirection: "column", gap: 9, marginTop: 10 }}>
              <button
                type="button"
                onClick={() => setHdFix((v) => !v)}
                aria-pressed={hdFix}
                className="saios-switch-row"
                style={{ background: "none", border: 0, padding: 0, font: "inherit", cursor: "pointer", textAlign: "left" }}
              >
                <span>高清细节增强</span>
                <span className={`saios-switch ${hdFix ? "is-on" : ""}`} aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={() => setAutoCritique((v) => !v)}
                aria-pressed={autoCritique}
                className="saios-switch-row"
                style={{ background: "none", border: 0, padding: 0, font: "inherit", cursor: "pointer", textAlign: "left" }}
                title="生成完成后自动对所选图给建议，绝不自动发起额外重绘"
              >
                <span><ShieldCheck size={12} style={{ display: "inline", marginRight: 4 }} />出图后自动给质检建议</span>
                <span className={`saios-switch ${autoCritique ? "is-on" : ""}`} aria-hidden="true" />
              </button>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                <button
                  type="button"
                  onClick={() => setUseMemory((v) => !v)}
                  aria-pressed={useMemory}
                  className="saios-switch-row"
                  style={{ flex: 1, background: "none", border: 0, padding: 0, font: "inherit", cursor: "pointer", textAlign: "left" }}
                >
                  <span>项目风格记忆</span>
                  <span className={`saios-switch ${useMemory ? "is-on" : ""}`} aria-hidden="true" />
                </button>
                <button type="button" onClick={() => setMemoryOpen(true)} className="saios-btn-ghost is-sm">
                  编辑
                </button>
              </div>
              {useMemory && memoryContextSummary(memory) && (
                <div style={{ fontSize: 10.5, color: "var(--saios-muted)", lineHeight: 1.4 }}>
                  当前记忆（{boundProjectName || "全局默认"}）：{memoryContextSummary(memory)}
                </div>
              )}
              <div style={{ fontSize: 10.5, color: "var(--saios-muted)", lineHeight: 1.45 }}>
                当前实际通道：
                {providerMode === "mock"
                  ? "演练模式 (零费用，返回占位校验图)"
                  : (() => {
                      const matched = currentSubmitPreview.providerId
                        ? imageProviders.find((p) => p.id === currentSubmitPreview.providerId)
                        : null;
                      return matched ? `${matched.name}（${matched.model}）` : providerName || currentSubmitPreview.route.reason || "自动路由";
                    })()}
              </div>
            </div>
          </details>

          <div style={{ marginTop: "auto", display: "flex", flexDirection: "column", gap: 6 }}>
            <div style={{ fontSize: 10.5, color: "var(--saios-muted)", lineHeight: 1.45 }}>
              即将提交：{currentSubmitPreview.count} 张 · {currentSubmitPreview.ratio} · 长边 {currentSubmitPreview.longEdge}px
              {currentSubmitPreview.sourceImages?.length ? ` · 参考图 ${currentSubmitPreview.sourceImages.length} 张` : ""}
            </div>
            <button type="button" disabled={submitting} onClick={() => void executeSubmit()} className="saios-btn-primary is-lg">
              <Sparkles size={14} /> {submitting ? "正在入队…" : "开始生成"}
            </button>
          </div>
        </aside>
      </div>

      {/* 底部：可搜索、可展开的真实生成历史 */}
      <section className="saios-panel" style={{ padding: "12px 16px" }}>
        <div className="saios-panel-head">
          <h2 className="saios-panel-title" style={{ fontSize: 13 }}>
            ◷ 真实生成历史 ({loading && history.length === 0 ? "…" : `${validHistory.length} 张`})
          </h2>
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <div style={{ position: "relative", display: "flex", alignItems: "center" }}>
              <Search size={12} style={{ position: "absolute", left: 8, color: "var(--saios-muted)", pointerEvents: "none" }} />
              <input
                aria-label="搜索生图历史"
                value={historyQuery}
                onChange={(e) => setHistoryQuery(e.target.value)}
                placeholder="按提示词筛选历史…"
                className="saios-input"
                style={{ width: 180, height: 26, paddingLeft: 26, fontSize: 11 }}
              />
            </div>
            {validHistory.length > 10 && (
              <button
                type="button"
                className="saios-btn-ghost is-sm"
                onClick={() => setHistoryExpanded((v) => !v)}
              >
                {historyExpanded ? "收起历史" : `展开全部 (${validHistory.length})`}
              </button>
            )}
          </div>
        </div>
        <div className="saios-grid-5">
          {visibleHistory.map((item) => (
            <div key={item.id} className="saios-subcard" style={{ padding: 5, gap: 5 }}>
              <div
                onClick={() => openPreview(saiosAssetUrl(item.assetPath), item.prompt || item.id)}
                className="saios-thumb"
                style={{ height: 74, cursor: "pointer", background: "#050d20" }}
                title={item.prompt}
              >
                <img
                  src={saiosAssetUrl(item.assetPath)}
                  alt={item.prompt}
                  style={{ objectFit: "contain" }}
                  onError={() => {
                    if (!brokenPaths[item.assetPath]) {
                      setBrokenPaths((prev) => ({ ...prev, [item.assetPath]: true }));
                    }
                  }}
                />
                <span style={{ position: "absolute", left: 6, bottom: 5, padding: "1px 5px", borderRadius: 4, background: "rgb(4 11 28 / 78%)", color: "#e5efff", fontSize: 9.5 }}>
                  ◷ {item.createdAt.slice(5, 16)}
                </span>
              </div>
              <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
                <button
                  type="button"
                  onClick={() => sendImageToSocialCard(item.assetPath)}
                  className="saios-btn-ghost is-sm"
                  style={{ flex: 1, height: 22, fontSize: 10 }}
                >
                  贴进图文
                </button>
                <button type="button" onClick={() => addSourceImage(item.assetPath)} className="saios-btn-ghost is-sm" style={{ flex: 1, height: 22, fontSize: 10 }}>
                  参考图
                </button>
                <button
                  type="button"
                  onClick={() => openDesignStudioWith({ resultPath: item.assetPath, prompt: item.prompt })}
                  className="saios-btn-ghost is-sm"
                  style={{ flex: 1, height: 22, fontSize: 10 }}
                >
                  进画布
                </button>
                <button
                  type="button"
                  className="saios-btn-ghost is-sm"
                  style={{ flex: 1, height: 22, fontSize: 10 }}
                  title="用这张图制作逐笔绘制动画"
                  onClick={() => openDrawingWith(item.assetPath)}
                >
                  绘制动画
                </button>
                {!item.id.startsWith("disk-") && (
                  <button type="button" aria-label="删除历史" onClick={() => void handleDeleteHistory(item.id)} className="saios-btn-ghost is-icon is-danger" style={{ width: 22, height: 22 }}>
                    <Trash2 size={10} />
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* 遮罩局部重绘弹层 → 提交后进入显式确认卡，不静默扣费 */}
      {maskTarget && (
        <CanvasMaskEditor
          open
          imagePath={maskTarget.path}
          initialPrompt={prompt}
          resolveUrl={saiosAssetUrl}
          channelWarning={
            buildImageSubmitParams({
              prompt,
              negPrompt,
              styleSuffix: "",
              ratio,
              longEdge,
              count: 1,
              hdFix: false,
              sourceImages,
              overrideSourceImage: maskTarget.path,
              maskImage: "pending-mask",
              isExtraRefinement: true,
              useMemory: false,
              memory: null,
              imageProviders,
              defaultImageId,
            }).maskSupportWarning
          }
          saveMask={(dataUrl) =>
            saiosRpc<string>("upload_image_base64", { dataBase64: dataUrl, prefix: "mask" })
          }
          onClose={() => setMaskTarget(null)}
          onSubmit={(maskPrompt, maskPath) => {
            const target = maskTarget;
            setMaskTarget(null);
            requestExtraGenerateConfirm({
              kind: "mask-inpaint",
              actionLabel: "局部遮罩重绘",
              targetId: target.id,
              targetPath: target.path,
              prompt: maskPrompt,
              maskImage: maskPath,
            });
          }}
        />
      )}

      {/* 额外生成显式确认弹窗：明确展示目标图、操作、参数与已知成本 */}
      {pendingExtraConfirm && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="确认额外生图任务"
          onClick={() => setPendingExtraConfirm(null)}
          style={{ position: "fixed", inset: 0, zIndex: 140, background: "rgb(2 7 18 / 82%)", display: "grid", placeItems: "center", padding: 24 }}
        >
          <div className="saios-panel" onClick={(e) => e.stopPropagation()} style={{ width: "min(520px, 100%)", gap: 12 }}>
            <div className="saios-panel-head">
              <h3 className="saios-panel-title">确认执行：{pendingExtraConfirm.actionLabel}</h3>
              <button type="button" onClick={() => setPendingExtraConfirm(null)} className="saios-btn-ghost is-sm">取消</button>
            </div>
            <div style={{ display: "flex", gap: 12, alignItems: "center" }}>
              <div className="saios-thumb" style={{ width: 96, height: 72, flexShrink: 0, background: "#050d20" }}>
                <img src={saiosAssetUrl(pendingExtraConfirm.targetPath)} alt="目标图" style={{ objectFit: "contain" }} />
              </div>
              <div style={{ fontSize: 12, lineHeight: 1.6, minWidth: 0 }}>
                <div><strong>目标图片 ID：</strong>{pendingExtraConfirm.targetId}</div>
                <div><strong>任务参数：</strong>新增 {pendingExtraConfirm.count} 张 · {pendingExtraConfirm.ratio} · 长边 {pendingExtraConfirm.longEdge}px（原图保留不覆盖）</div>
                <div style={{ color: "#ffe09e" }}><strong>通道与费用：</strong>{pendingExtraConfirm.costHint}</div>
              </div>
            </div>
            <div className="saios-subcard" style={{ fontSize: 12, color: "#dce8ff" }}>
              <strong>执行提示词：</strong>
              <span>{pendingExtraConfirm.prompt}</span>
            </div>
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
              <button type="button" onClick={() => setPendingExtraConfirm(null)} className="saios-btn-ghost">
                取消（不生成）
              </button>
              <button type="button" disabled={submitting} onClick={() => void handleConfirmExtraGenerate()} className="saios-btn-primary">
                {submitting ? "提交中…" : "确认提交额外生成"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 项目风格记忆编辑弹层（显式保存，消除按键竞态） */}
      {memoryOpen && memory && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="编辑风格记忆"
          onClick={() => setMemoryOpen(false)}
          style={{ position: "fixed", inset: 0, zIndex: 120, background: "rgb(2 7 18 / 78%)", display: "grid", placeItems: "center", padding: 24 }}
        >
          <div className="saios-panel" onClick={(e) => e.stopPropagation()} style={{ width: "min(480px, 100%)", gap: 12 }}>
            <div className="saios-panel-head">
              <div>
                <h3 className="saios-panel-title">创作风格记忆</h3>
                <div style={{ fontSize: 11, color: "var(--saios-muted)", marginTop: 2 }}>
                  当前归属：{boundProjectName ? `项目「${boundProjectName}」` : "全局默认（saios-default）"}
                </div>
              </div>
              <button type="button" onClick={() => setMemoryOpen(false)} className="saios-btn-ghost is-sm">关闭</button>
            </div>
            <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12 }}>
              <span>固定风格基调</span>
              <input
                className="saios-input"
                value={memoryDraft.styleDirectives}
                placeholder="如：极简东方美学、暖纸灰底色"
                onChange={(e) => setMemoryDraft((prev) => ({ ...prev, styleDirectives: e.target.value }))}
              />
            </label>
            <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12 }}>
              <span>主色 / 辅色（逗号分隔）</span>
              <input
                className="saios-input"
                value={memoryDraft.paletteText}
                placeholder="#E6E3DC, #F05A36"
                onChange={(e) => setMemoryDraft((prev) => ({ ...prev, paletteText: e.target.value }))}
              />
            </label>
            <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12 }}>
              <span>固定禁用元素</span>
              <input
                className="saios-input"
                value={memoryDraft.bannedElements}
                placeholder="如：霓虹渐变、水印"
                onChange={(e) => setMemoryDraft((prev) => ({ ...prev, bannedElements: e.target.value }))}
              />
            </label>
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
              <button type="button" onClick={() => setMemoryOpen(false)} className="saios-btn-ghost is-sm">取消</button>
              <button type="button" disabled={memorySaving} onClick={() => void handleSaveMemoryDraft()} className="saios-btn-primary is-sm">
                {memorySaving ? "保存中…" : "保存风格记忆"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 叠字导出弹层：严格跟随所选/指定目标图及其真实分辨率比例 */}
      {posterTarget && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="叠加文字并导出 PNG"
          onClick={() => setPosterTarget(null)}
          style={{ position: "fixed", inset: 0, zIndex: 120, background: "rgb(2 7 18 / 78%)", display: "grid", placeItems: "center", padding: 24 }}
        >
          <div className="saios-panel" onClick={(e) => e.stopPropagation()} style={{ width: "min(620px, 100%)", gap: 12, maxHeight: "92vh", overflowY: "auto" }}>
            <div className="saios-panel-head">
              <div>
                <h3 className="saios-panel-title">叠加文字导出 PNG（对象 {posterTarget.id.slice(0, 12)}）</h3>
                <div style={{ fontSize: 11, color: "var(--saios-muted)", marginTop: 2 }}>
                  按目标图实际比例渲染：{posterNaturalSize.w} × {posterNaturalSize.h}（点击图面可定位文字）
                </div>
              </div>
              <button type="button" onClick={() => setPosterTarget(null)} className="saios-btn-ghost is-sm">关闭</button>
            </div>
            <div style={{ display: "flex", justifyContent: "center", background: "#040914", padding: 8, borderRadius: 8 }}>
              <div
                onClick={(e) => {
                  const rect = e.currentTarget.getBoundingClientRect();
                  const rx = Math.max(0.02, Math.min(0.95, (e.clientX - rect.left) / rect.width));
                  const ry = Math.max(0.04, Math.min(0.9, (e.clientY - rect.top) / rect.height));
                  setPosterX(rx);
                  setPosterY(ry);
                }}
                style={{
                  position: "relative",
                  aspectRatio: `${posterNaturalSize.w} / ${posterNaturalSize.h}`,
                  width: "100%",
                  maxHeight: "48vh",
                  borderRadius: 6,
                  overflow: "hidden",
                  background: "#000",
                  cursor: "crosshair",
                }}
              >
                <img
                  src={saiosAssetUrl(posterTarget.path)}
                  alt="海报底图预览"
                  onLoad={(e) => {
                    const nw = e.currentTarget.naturalWidth;
                    const nh = e.currentTarget.naturalHeight;
                    if (nw > 0 && nh > 0) setPosterNaturalSize({ w: nw, h: nh });
                  }}
                  style={{ width: "100%", height: "100%", objectFit: "fill", pointerEvents: "none", display: "block" }}
                />
                <div
                  style={{
                    position: "absolute",
                    left: `${posterX * 100}%`,
                    top: `${posterY * 100}%`,
                    maxWidth: "85%",
                    color: posterColor,
                    fontSize: Math.max(14, Math.round(posterFontSize * 0.5)),
                    fontWeight: 700,
                    textAlign: posterAlign,
                    textShadow: "0 2px 8px rgba(0,0,0,0.65)",
                    pointerEvents: "none",
                    transform: posterAlign === "center" ? "translateX(-50%)" : posterAlign === "right" ? "translateX(-100%)" : "none",
                  }}
                >
                  {posterTitle || "云章 Studio"}
                </div>
              </div>
            </div>
            <input
              className="saios-input"
              value={posterTitle}
              onChange={(e) => setPosterTitle(e.target.value)}
              placeholder="输入主标题文字（点击上方预览图任意位置可移动文字）"
            />
            <div style={{ display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center", fontSize: 12 }}>
              <span style={{ color: "var(--saios-muted)" }}>位置预设：</span>
              {[
                { label: "左上", x: 0.06, y: 0.1, align: "left" as const },
                { label: "顶部居中", x: 0.5, y: 0.1, align: "center" as const },
                { label: "居中", x: 0.5, y: 0.45, align: "center" as const },
                { label: "左下", x: 0.06, y: 0.78, align: "left" as const },
                { label: "底部居中", x: 0.5, y: 0.78, align: "center" as const },
                { label: "右下", x: 0.94, y: 0.78, align: "right" as const },
              ].map((p) => (
                <button
                  key={p.label}
                  type="button"
                  className="saios-btn-ghost is-sm"
                  onClick={() => {
                    setPosterX(p.x);
                    setPosterY(p.y);
                    setPosterAlign(p.align);
                  }}
                >
                  {p.label}
                </button>
              ))}
            </div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 12, alignItems: "center", fontSize: 12 }}>
              <label style={{ display: "flex", alignItems: "center", gap: 6 }}>
                <span>字号 {posterFontSize}px</span>
                <input className="saios-range" style={{ width: 120 }} type="range" min={24} max={96} value={posterFontSize} onChange={(e) => setPosterFontSize(Number(e.target.value))} />
              </label>
              <label style={{ display: "flex", alignItems: "center", gap: 6 }}>
                <span>颜色</span>
                <input type="color" value={posterColor} onChange={(e) => setPosterColor(e.target.value)} style={{ width: 28, height: 24, border: 0, background: "transparent", cursor: "pointer" }} />
              </label>
            </div>
            <button
              type="button"
              className="saios-btn-primary"
              onClick={() => {
                const bgPath = posterTarget.path;
                const scale = Math.min(1, 1440 / Math.max(posterNaturalSize.w, posterNaturalSize.h));
                const boardW = Math.max(320, Math.round(posterNaturalSize.w * scale));
                const boardH = Math.max(320, Math.round(posterNaturalSize.h * scale));
                const board = createEmptyBoard("海报导出");
                const nodes = composeArtboardNodes({
                  title: "AI 海报",
                  x: 0,
                  y: 0,
                  width: boardW,
                  height: boardH,
                  backgroundPath: bgPath,
                });
                const textW = Math.round(boardW * 0.78);
                const textX =
                  posterAlign === "center"
                    ? Math.round(posterX * boardW - textW / 2)
                    : posterAlign === "right"
                      ? Math.round(posterX * boardW - textW)
                      : Math.round(posterX * boardW);
                nodes.push({
                  id: `text-poster-${Date.now()}`,
                  kind: "text",
                  title: "主标题层",
                  x: Math.max(0, Math.min(boardW - 120, textX)),
                  y: Math.max(0, Math.min(boardH - 60, Math.round(posterY * boardH))),
                  width: textW,
                  height: Math.round(posterFontSize * 2.2),
                  content: posterTitle || "云章 Studio",
                  parentId: nodes[0].id,
                  zIndex: 10,
                  textStyle: {
                    fontSize: posterFontSize,
                    fontWeight: "bold",
                    color: posterColor,
                    align: posterAlign,
                  },
                });
                board.nodes = nodes;
                void groupToPng(board, nodes[0].id, 2, saiosAssetUrl)
                  .then(({ blob }) => {
                    const url = URL.createObjectURL(blob);
                    const a = document.createElement("a");
                    a.href = url;
                    a.download = `yuncai-poster-${posterTarget.id}.png`;
                    a.click();
                    URL.revokeObjectURL(url);
                    setPosterTarget(null);
                  })
                  .catch((err) => {
                    setError(`导出海报失败：${err instanceof Error ? err.message : String(err)}`);
                  });
              }}
            >
              合成并下载成品 PNG
            </button>
          </div>
        </div>
      )}

      {previewModal && (
        <div
          onClick={() => closePreview()}
          style={{
            position: "fixed",
            inset: 0,
            zIndex: 80,
            background: "rgb(2 6 18 / 85%)",
            display: "grid",
            placeItems: "center",
            padding: 24,
          }}
        >
          <div role="dialog" aria-modal="true" aria-label={previewModal.label} style={{ position: "relative", maxWidth: "88vw", maxHeight: "86vh" }} onClick={(e) => e.stopPropagation()}>
            <button
              ref={previewCloseRef}
              type="button"
              onClick={() => closePreview()}
              className="saios-btn-primary is-icon"
              style={{ position: "absolute", top: -14, right: -14, borderRadius: "50%" }}
            >
              <X size={14} />
              <span className="saios-visually-hidden">关闭预览</span>
            </button>
            <img src={previewModal.url} alt={previewModal.label} style={{ maxWidth: "88vw", maxHeight: "82vh", borderRadius: 12, display: "block" }} />
          </div>
        </div>
      )}
      </>
      )}
    </div>
  );
}
