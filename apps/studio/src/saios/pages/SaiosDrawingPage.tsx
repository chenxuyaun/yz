/**
 * 绘制动画 · 参考图逐笔绘制
 *
 * 工程模型（schemaVersion 1，brush-v1）：
 * - 工程文件是唯一事实源：`<dataDir>/drawing-animations/draw-<id>.json`；
 * - 列表由 Rust `drawing_project_list` 提供，索引缺失/落后时自动从工程文件修复；
 * - 保存走 `drawing_project_save`（工程文件先落盘，索引失败以 indexWarning 返回）；
 * - 项目归属通过现有 `saveWorkProjectLink("drawing:<id>", projectId, "drawing")` 归档，
 *   作品列表由 work-adapters 的 drawing 适配器统一展示（不新增平行作品库）。
 *
 * 入口上下文（sessionStorage，经 navigateWithContext 传入）：
 * - { drawingProjectId } → 直接打开该工程（作品列表「继续编辑」）
 * - { imagePath, projectId } → 从图片作品发起：创建新草稿（入口处已提示）
 * - { projectId } → 仅带项目上下文
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Brush,
  Image as ImageIcon,
  Loader2,
  MessageSquare,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Save,
  SaveAll,
  Plus,
  Link2,
} from "lucide-react";
import { pathExists } from "../../lib/api-files";
import { inspectImageFile } from "../../lib/asset-upload";
import { inTauri } from "../../lib/api-base";
import { setNavigationGuard } from "../../lib/navigation-guard";
import { consumePageContext, fetchVerifiedImageHistory, navigateWithContext, saiosAssetUrl, SaiosRpcError, saiosRpc, type HistoryRecord } from "../saios-api";
import { makeWorkKey, saveWorkProjectLink } from "../../core/works/project-work.model";
import {
  analyzePixels,
  applyTiming,
  paintStroke,
  readImagePixels,
  DRAWING_ALGORITHM_VERSION,
  type BrushStroke,
  type StrokeSpec,
} from "../../lib/drawing-animation/drawing-engine";
import { retryLinkNotice, retrySaveNotice, saveResultNotice } from "../../lib/drawing-animation/export-state";

interface DrawingRenderProgress {
  stage: "drawing" | "encoding";
  renderedFrames: number;
  totalFrames: number;
  encodedFrames: number | null;
  cancelRequested: boolean;
}

interface DrawingRevision {
  at: number;
  durationSec: number;
  outputPath: string | null;
  /** 生成该成片时的参考图路径（用于区分"旧参考图成片"）。 */
  sourcePath?: string;
}

interface DrawingProject {
  schemaVersion: 1;
  id: string;
  title: string;
  algorithm: string;
  projectId: string | null;
  source: { path: string; width: number; height: number };
  canvas: { width: number; height: number };
  params: { durationSec: number; holdSec: number; detail: number; fps: number; seed: number };
  strokes: BrushStroke[];
  revisions: DrawingRevision[];
  createdAt: number;
  updatedAt: number;
  sourceWorkKey?: string;
  sourceVersion?: string;
}

interface DrawingProjectSummary {
  id: string;
  title: string;
  projectId: string | null;
  createdAt: number;
  updatedAt: number;
  durationSec: number;
  strokeCount: number;
  sourcePath: string;
  latestOutput: string | null;
  exportCount: number;
}

interface Notice {
  kind: "ok" | "warn" | "error";
  title: string;
  detail?: string;
  outputPath?: string;
  retry?: "link" | "save";
}

type GuardAction = () => void | Promise<void>;

const DEFAULT_DURATION = 6;
const DEFAULT_HOLD = 1;
const DEFAULT_FPS = 30;
const DEFAULT_SEED = 42;
const DEFAULT_DETAIL = 0.5;
const MIN_DURATION = 2;
const MAX_DURATION = 30;
const DEFAULT_TITLE = "绘制动画工程";

function nowMs(): number {
  return Date.now();
}

function newProjectId(): string {
  return `draw-${Date.now().toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`;
}

export function SaiosDrawingPage() {
  // ── 工程列表与当前工程 ──
  const [projects, setProjects] = useState<DrawingProjectSummary[]>([]);
  const [workspaceProjects, setWorkspaceProjects] = useState<{ projectId: string; name: string }[]>([]);
  const [currentId, setCurrentId] = useState<string | null>(null);
  const drawingSourceRef = useRef<{ workKey: string; version: string }>({ workKey: "", version: "" });
  const [title, setTitle] = useState(DEFAULT_TITLE);
  const [projectId, setProjectId] = useState<string>("");
  const [createdAt, setCreatedAt] = useState<number | null>(null);
  const [revisions, setRevisions] = useState<DrawingRevision[]>([]);

  // ── 画布与参数 ──
  const [sourcePath, setSourcePath] = useState<string | null>(null);
  const [sourceUrl, setSourceUrl] = useState<string | null>(null);
  const [sourceSize, setSourceSize] = useState<{ width: number; height: number } | null>(null);
  const [canvasSize, setCanvasSize] = useState<{ width: number; height: number } | null>(null);
  const [specs, setSpecs] = useState<StrokeSpec[]>([]);
  const [strokes, setStrokes] = useState<BrushStroke[]>([]);
  const [durationSec, setDurationSec] = useState(DEFAULT_DURATION);
  const [detail, setDetail] = useState(DEFAULT_DETAIL);
  const [appliedDetail, setAppliedDetail] = useState(DEFAULT_DETAIL);
  const [holdSec] = useState(DEFAULT_HOLD);
  const [fps] = useState(DEFAULT_FPS);
  const [seed, setSeed] = useState(DEFAULT_SEED);
  const [appliedSeed, setAppliedSeed] = useState(DEFAULT_SEED);
  const [showAdvanced, setShowAdvanced] = useState(false);

  // ── 运行状态 ──
  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [analyzing, setAnalyzing] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [renderId, setRenderId] = useState<string | null>(null);
  const [renderProgress, setRenderProgress] = useState<DrawingRenderProgress | null>(null);
  const [cancelRequested, setCancelRequested] = useState(false);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [error, setError] = useState("");
  const [noticeBanner, setNoticeBanner] = useState("");
  const [ffmpegInfo, setFfmpegInfo] = useState<{ ffmpeg: boolean; path?: string; error?: string } | null>(null);
  const [history, setHistory] = useState<HistoryRecord[]>([]);
  const [savedSnapshot, setSavedSnapshot] = useState<string | null>(null);
  const [sourceMissing, setSourceMissing] = useState(false);

  // ── 对话框 ──
  const [guard, setGuard] = useState<GuardAction | null>(null);
  const [sourcePrompt, setSourcePrompt] = useState<{ kind: "file"; file: File } | { kind: "history"; record: HistoryRecord } | null>(null);
  const [leavePrompt, setLeavePrompt] = useState(false);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const strokesRef = useRef<BrushStroke[]>([]);
  const drawIndexRef = useRef(0);
  const rafRef = useRef<number | null>(null);
  const startRef = useRef(0);
  const lastTimeRef = useRef(0);
  const pendingLinkRef = useRef<{ workKey: string; projectId: string; outputPath?: string } | null>(null);
  const pendingSaveRef = useRef<{ project: DrawingProject; revision: DrawingRevision } | null>(null);
  const activeExportIdRef = useRef<string | null>(null);
  const dirtyRef = useRef(false);
  const leaveResolverRef = useRef<((ok: boolean) => void) | null>(null);

  const cleanTitle = useCallback(() => title.trim() || DEFAULT_TITLE, [title]);

  const snapshotOf = useCallback(
    (overrides: Partial<{ title: string; projectId: string; sourcePath: string; durationSec: number; detail: number; seed: number; strokeCount: number }> = {}) =>
      JSON.stringify({
        title: overrides.title ?? title.trim(),
        projectId: overrides.projectId ?? projectId,
        sourcePath: overrides.sourcePath ?? sourcePath ?? "",
        durationSec: overrides.durationSec ?? durationSec,
        detail: overrides.detail ?? detail,
        seed: overrides.seed ?? seed,
        strokes: overrides.strokeCount ?? specs.length,
        canvas: canvasSize ? `${canvasSize.width}x${canvasSize.height}` : "",
      }),
    [title, projectId, sourcePath, durationSec, detail, seed, specs.length, canvasSize],
  );

  const dirty = useMemo(() => {
    if (savedSnapshot === null) return strokes.length > 0;
    return snapshotOf() !== savedSnapshot;
  }, [savedSnapshot, snapshotOf, strokes.length]);

  // 导航守卫：有未保存修改时，侧栏/返回切换前先弹「保存 / 放弃 / 继续编辑」。
  const resolveLeave = useCallback((ok: boolean) => {
    const resolver = leaveResolverRef.current;
    leaveResolverRef.current = null;
    setLeavePrompt(false);
    resolver?.(ok);
  }, []);

  useEffect(() => {
    dirtyRef.current = dirty;
  }, [dirty]);

  useEffect(() => {
    setNavigationGuard(() => {
      if (activeExportIdRef.current) return false;
      if (!dirtyRef.current) return true;
      return new Promise<boolean>((resolve) => {
        leaveResolverRef.current = resolve;
        setLeavePrompt(true);
      });
    });
    return () => setNavigationGuard(null);
  }, []);

  // ── 列表与项目 ──
  const refreshProjects = useCallback(async () => {
    try {
      const res = await saiosRpc<{ projects: DrawingProjectSummary[]; recovered: number; corrupt: number }>("drawing_project_list");
      setProjects(res.projects ?? []);
      if ((res.recovered ?? 0) > 0) {
        setNoticeBanner(`工程索引已自动修复：从工程文件恢复了 ${res.recovered} 个工程。`);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }, []);

  const loadWorkspaceProjects = useCallback(async () => {
    const res = await saiosRpc<{ projects: { projectId: string; name: string }[] }>("saios_projects_list")
      .then((value) => value.projects ?? [])
      .catch(() => []);
    setWorkspaceProjects(res);
    return res;
  }, []);

  useEffect(() => {
    void (async () => {
      if (!inTauri) {
        setNoticeBanner("浏览器预览：仅可预览绘制效果；工程保存、作品列表与 MP4 导出需要桌面端。");
        return;
      }
      setFfmpegInfo(await saiosRpc<{ ffmpeg: boolean; path?: string; error?: string }>("drawing_env").catch(() => null));
      const list = await loadWorkspaceProjects();
      setHistory(await fetchVerifiedImageHistory(24).catch(() => []));
      await refreshProjects();
      // 入口上下文：作品列表「继续编辑」→ 直达工程；图片作品「制作绘制动画」→ 新草稿
      const ctx = consumePageContext<{ drawingProjectId?: string; workId?: string; imagePath?: string; projectId?: string }>("drawing");
      if (!ctx) return;
      const ctxProject = ctx.projectId && list.some((p) => p.projectId === ctx.projectId) ? ctx.projectId : "";
      const targetDrawingId = ctx.drawingProjectId || ctx.workId;
      if (targetDrawingId) {
        await openProjectById(targetDrawingId, ctxProject);
        return;
      }
      if (ctx.imagePath) {
        const exists = await pathExists([ctx.imagePath]).then((values) => values[0] ?? false).catch(() => false);
        if (!exists) {
          setError(`来源图片不可用：${ctx.imagePath}（文件不存在或已被移动）。请从图片作品重新发起，或在下方选择一张参考图。`);
          return;
        }
        setProjectId(ctxProject);
        setNoticeBanner("已从图片作品发起：当前是一份新草稿，保存后会出现在项目作品列表。");
        loadImageFromUrl(saiosAssetUrl(ctx.imagePath), ctx.imagePath, "new");
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ── 未保存提示（关闭窗口时）──
  useEffect(() => {
    if (!dirty && !exporting) return;
    const handler = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [dirty, exporting]);

  // ── 预览绘制 ──
  const drawFrame = useCallback(
    (time: number, forceFull = false) => {
      const canvas = canvasRef.current;
      const size = canvasSize;
      if (!canvas || !size) return;
      const context = canvas.getContext("2d");
      if (!context) return;
      if (canvas.width !== size.width || canvas.height !== size.height) {
        canvas.width = size.width;
        canvas.height = size.height;
      }
      const list = strokesRef.current;
      if (forceFull || time < lastTimeRef.current) {
        context.fillStyle = "#ffffff";
        context.fillRect(0, 0, size.width, size.height);
        drawIndexRef.current = 0;
      }
      let index = drawIndexRef.current;
      while (index < list.length && list[index].t <= time + 0.0001) {
        paintStroke(context, list[index]);
        index += 1;
      }
      drawIndexRef.current = index;
      lastTimeRef.current = time;
    },
    [canvasSize],
  );

  // 加载完成、打开工程或调整时长后，默认渲染成画预览帧而不是清成纯白空白画布。
  useEffect(() => {
    if (!canvasSize) return;
    if (strokes.length === 0) {
      drawFrame(0, true);
      setCurrentTime(0);
      return;
    }
    drawFrame(durationSec, true);
    setCurrentTime(durationSec);
  }, [canvasSize, strokes, durationSec, drawFrame]);

  const stopPlayback = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    setPlaying(false);
  }, []);

  const tick = useCallback(() => {
    const elapsed = (performance.now() - startRef.current) / 1000;
    const clamped = Math.min(durationSec, elapsed);
    setCurrentTime(clamped);
    drawFrame(clamped);
    if (clamped >= durationSec) {
      stopPlayback();
      return;
    }
    rafRef.current = requestAnimationFrame(tick);
  }, [durationSec, drawFrame, stopPlayback]);

  const playFrom = useCallback(
    (startOffsetSec: number) => {
      if (!canvasSize || strokes.length === 0) return;
      stopPlayback();
      const clampedStart = Math.max(0, Math.min(durationSec, startOffsetSec));
      drawFrame(clampedStart, true);
      startRef.current = performance.now() - clampedStart * 1000;
      setCurrentTime(clampedStart);
      setPlaying(true);
      rafRef.current = requestAnimationFrame(tick);
    },
    [canvasSize, strokes.length, durationSec, drawFrame, stopPlayback, tick],
  );

  // 暂停后点击「播放」从当前进度续播；若已停在结尾才从 0 开始。
  const play = useCallback(() => {
    const resumeFrom = currentTime >= durationSec - 0.05 ? 0 : currentTime;
    playFrom(resumeFrom);
  }, [currentTime, durationSec, playFrom]);

  useEffect(() => () => stopPlayback(), [stopPlayback]);

  // ── 参考图分析 ──
  const applyAnalyzed = useCallback(
    (image: HTMLImageElement, path: string, mode: "new" | "replace") => {
      const pixels = readImagePixels(image, image.naturalWidth, image.naturalHeight);
      const result = analyzePixels(pixels, { detail, seed });
      const timed = applyTiming(result.strokes, durationSec, holdSec);
      strokesRef.current = timed;
      setSpecs(result.strokes);
      setStrokes(timed);
      setAppliedDetail(detail);
      setAppliedSeed(seed);
      setCanvasSize({ width: result.width, height: result.height });
      setSourceSize({ width: image.naturalWidth, height: image.naturalHeight });
      setSourcePath(path);
      setSourceUrl(image.src);
      setSourceMissing(false);
      if (mode === "new") {
        setCurrentId(null);
        setTitle(DEFAULT_TITLE);
        setRevisions([]);
        setCreatedAt(null);
        setSavedSnapshot(null);
        setNoticeBanner("已创建新草稿：保存后生成独立工程。");
      } else {
        setNoticeBanner("已替换当前工程的参考图：原成片记录保留，保存后生效。");
      }
      setNotice({ kind: "ok", title: `已分析参考图：${result.strokes.length} 笔 · ${result.width}×${result.height}（算法 ${DRAWING_ALGORITHM_VERSION}）` });
    },
    [detail, seed, durationSec, holdSec],
  );

  const loadImageFromUrl = useCallback(
    (url: string, path: string, mode: "new" | "replace") => {
      setAnalyzing(true);
      setError("");
      const image = new Image();
      image.crossOrigin = "anonymous";
      image.onload = () => {
        try {
          applyAnalyzed(image, path, mode);
        } catch (cause) {
          setError(cause instanceof Error ? cause.message : String(cause));
        } finally {
          setAnalyzing(false);
        }
      };
      image.onerror = () => {
        setAnalyzing(false);
        setError(`无法读取参考图：${path}（文件不存在、格式不支持，或不在数据目录内）。请重新选择一张 PNG/JPEG/WebP 图片。`);
      };
      image.src = url;
    },
    [applyAnalyzed],
  );

  const uploadLocalFile = useCallback(async (file: File): Promise<string> => {
    const inspection = await inspectImageFile(file);
    if (!inspection.ok) throw new Error(inspection.error);
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result ?? ""));
      reader.onerror = () => reject(new Error(`读取本地图片失败：${file.name}`));
      reader.readAsDataURL(file);
    });
    return saiosRpc<string>("upload_image_base64", { dataBase64: dataUrl, prefix: "drawing-ref" });
  }, []);

  const applyLocalFile = useCallback(
    async (file: File, mode: "new" | "replace") => {
      if (!file.type.startsWith("image/")) {
        setError(`不是图片文件：${file.name}（支持 PNG/JPEG/WebP）`);
        return;
      }
      setAnalyzing(true);
      setError("");
      try {
        const savedPath = await uploadLocalFile(file);
        loadImageFromUrl(saiosAssetUrl(savedPath), savedPath, mode);
      } catch (cause) {
        if (!inTauri) {
          const objectUrl = URL.createObjectURL(file);
          loadImageFromUrl(objectUrl, file.name, mode);
          setNoticeBanner("浏览器本地预览模式：已直接读取本地图片生成笔触，导出 MP4 请在桌面端使用。");
          return;
        }
        setAnalyzing(false);
        setError(cause instanceof Error ? cause.message : String(cause));
      }
    },
    [loadImageFromUrl, uploadLocalFile],
  );

  const applyHistory = useCallback(
    (record: HistoryRecord, mode: "new" | "replace") => {
      loadImageFromUrl(saiosAssetUrl(record.assetPath), record.assetPath, mode);
    },
    [loadImageFromUrl],
  );

  const pickSource = useCallback(
    (choice: { kind: "file"; file: File } | { kind: "history"; record: HistoryRecord }) => {
      if (currentId) {
        setSourcePrompt(choice);
        return;
      }
      if (choice.kind === "file") void applyLocalFile(choice.file, "new");
      else applyHistory(choice.record, "new");
    },
    [currentId, applyLocalFile, applyHistory],
  );

  // ── 工程操作 ──
  const resetDraft = useCallback(
    (keepProject: boolean) => {
      stopPlayback();
      setCurrentId(null);
      setTitle(DEFAULT_TITLE);
      if (!keepProject) setProjectId("");
      setCreatedAt(null);
      setRevisions([]);
      setSourcePath(null);
      setSourceUrl(null);
      setSourceSize(null);
      setCanvasSize(null);
      setSpecs([]);
      setStrokes([]);
      strokesRef.current = [];
      setSavedSnapshot(null);
      setSourceMissing(false);
      setError("");
      setNotice(null);
      setNoticeBanner("");
    },
    [stopPlayback],
  );

  const confirmIfDirty = useCallback(
    (action: GuardAction) => {
      if (!dirty) {
        void action();
        return;
      }
      setGuard(() => action);
    },
    [dirty],
  );

  const openProjectById = useCallback(
    async (id: string, fallbackProject = "") => {
      try {
        const project = await saiosRpc<DrawingProject>("drawing_project_load", { id });
        stopPlayback();
        setCurrentId(project.id);
        drawingSourceRef.current = {
          workKey: project.sourceWorkKey ?? "",
          version: project.sourceVersion ?? "",
        };
        setTitle(project.title || DEFAULT_TITLE);
        setProjectId(project.projectId ?? fallbackProject ?? "");
        setCreatedAt(project.createdAt ?? null);
        setRevisions(project.revisions ?? []);
        setDurationSec(project.params.durationSec);
        setDetail(project.params.detail);
        setAppliedDetail(project.params.detail);
        setSeed(project.params.seed);
        setAppliedSeed(project.params.seed);
        setSourcePath(project.source.path);
        setSourceSize({ width: project.source.width, height: project.source.height });
        setSourceUrl(project.source.path ? saiosAssetUrl(project.source.path) : null);
        const timed = applyTiming(project.strokes ?? [], project.params.durationSec, project.params.holdSec);
        strokesRef.current = timed;
        setSpecs((project.strokes ?? []).map(({ t: _t, ...rest }) => rest));
        setStrokes(timed);
        setCanvasSize(project.canvas?.width ? project.canvas : { width: 960, height: 640 });
        setSourceMissing(project.source.path ? !(await pathExists([project.source.path]).then((values) => values[0] ?? false).catch(() => true)) : false);
        setSavedSnapshot(
          JSON.stringify({
            title: (project.title || "").trim(),
            projectId: project.projectId ?? "",
            sourcePath: project.source.path ?? "",
            durationSec: project.params.durationSec,
            detail: project.params.detail,
            seed: project.params.seed,
            strokes: (project.strokes ?? []).length,
            canvas: project.canvas?.width ? `${project.canvas.width}x${project.canvas.height}` : "",
          }),
        );
        setError("");
        setNotice({ kind: "ok", title: `已打开工程：${project.title}（${(project.strokes ?? []).length} 笔）` });
        setNoticeBanner("");
      } catch (cause) {
        setError(`打开工程失败：${cause instanceof Error ? cause.message : String(cause)}。工程文件仍保留在本地，可重试或刷新列表。`);
      }
    },
    [stopPlayback],
  );

  const buildProject = useCallback(
    (opts: { id?: string; newRevision?: DrawingRevision } = {}): DrawingProject => {
      const id = opts.id ?? currentId ?? newProjectId();
      const revisionsNext = opts.newRevision ? [...revisions, opts.newRevision] : revisions;
      return {
        schemaVersion: 1,
        id,
        title: cleanTitle(),
        algorithm: DRAWING_ALGORITHM_VERSION,
        projectId: projectId || null,
        source: {
          path: sourcePath ?? "",
          width: sourceSize?.width ?? canvasSize?.width ?? 0,
          height: sourceSize?.height ?? canvasSize?.height ?? 0,
        },
        canvas: { width: canvasSize?.width ?? 0, height: canvasSize?.height ?? 0 },
        params: { durationSec, holdSec, detail, fps, seed },
        strokes: strokesRef.current,
        revisions: revisionsNext,
        sourceWorkKey: drawingSourceRef.current.workKey || undefined,
        sourceVersion: drawingSourceRef.current.version || undefined,
        createdAt: createdAt ?? nowMs(),
        updatedAt: nowMs(),
      };
    },
    [currentId, cleanTitle, projectId, sourcePath, sourceSize, canvasSize, durationSec, holdSec, detail, fps, seed, revisions, createdAt],
  );

  const saveProject = useCallback(
    async (opts: { project?: DrawingProject; linkOnly?: boolean } = {}) => {
      if (!inTauri) {
        setError("浏览器预览不能保存工程：请使用云章桌面端（工程文件与作品索引需要本地文件系统）。");
        return { ok: false as const };
      }
      const project = opts.project ?? buildProject();
      if (strokesRef.current.length === 0 && !opts.project) {
        setError("还没有绘制内容：请先选择参考图并生成笔触。");
        return { ok: false as const };
      }
      setSaving(true);
      setError("");
      try {
        const saved = await saiosRpc<{ id: string; indexWarning: string | null }>("drawing_project_save", { project });
        setCurrentId(saved.id);
        setCreatedAt(project.createdAt);
        setRevisions(project.revisions);
        setSavedSnapshot(
          JSON.stringify({
            title: project.title.trim(),
            projectId: project.projectId ?? "",
            sourcePath: project.source.path ?? "",
            durationSec: project.params.durationSec,
            detail: project.params.detail,
            seed: project.params.seed,
            strokes: project.strokes.length,
            canvas: `${project.canvas.width}x${project.canvas.height}`,
          }),
        );
        await refreshProjects();
        const latestOutput = [...project.revisions].reverse().find((revision) => revision.outputPath)?.outputPath ?? undefined;
        const linkResult = project.projectId
          ? await saveWorkProjectLink(makeWorkKey("drawing", saved.id), project.projectId, "drawing")
          : { persistedBackend: true as boolean, error: undefined as string | undefined };
        if (!linkResult.persistedBackend) {
          pendingLinkRef.current = { workKey: makeWorkKey("drawing", saved.id), projectId: project.projectId ?? "", outputPath: latestOutput };
          setNotice(
            saveResultNotice({
              mode: opts.linkOnly ? "export" : "save",
              outputPath: latestOutput,
              linkOk: false,
              linkError: linkResult.error,
              indexWarning: saved.indexWarning,
            }),
          );
          return { ok: true as const, id: saved.id, indexWarning: saved.indexWarning ?? null, linkOk: false };
        }
        pendingLinkRef.current = null;
        setNotice(
          saveResultNotice({
            mode: opts.linkOnly ? "export" : "save",
            outputPath: latestOutput,
            linkOk: true,
            indexWarning: saved.indexWarning,
          }),
        );
        return { ok: true as const, id: saved.id, indexWarning: saved.indexWarning ?? null, linkOk: true };
      } catch (cause) {
        setError(`保存工程失败：${cause instanceof Error ? cause.message : String(cause)}。当前内容仍在编辑器中，可重试。`);
        return { ok: false as const };
      } finally {
        setSaving(false);
      }
    },
    [buildProject, refreshProjects],
  );

  const saveAsNew = useCallback(async () => {
    if (strokesRef.current.length === 0) {
      setError("还没有绘制内容：请先选择参考图并生成笔触。");
      return;
    }
    const project = buildProject({ id: newProjectId() });
    const result = await saveProject({ project });
    if (result.ok) {
      setNotice({ kind: "ok", title: `已另存为新工程：${project.title}（${project.id}）` });
    }
  }, [buildProject, saveProject]);

  const retryLink = useCallback(async () => {
    const pending = pendingLinkRef.current;
    if (!pending) {
      setNotice({ kind: "warn", title: "没有可重试的关联", detail: "请重新保存工程以建立项目关联。" });
      return;
    }
    const result = await saveWorkProjectLink(pending.workKey, pending.projectId, "drawing");
    setNotice(retryLinkNotice({ outputPath: pending.outputPath, ok: result.persistedBackend, error: result.error }));
    if (result.persistedBackend) {
      pendingLinkRef.current = null;
      await refreshProjects();
    }
  }, [refreshProjects]);

  const retrySave = useCallback(async () => {
    const pending = pendingSaveRef.current;
    if (!pending) return;
    const result = await saveProject({ project: pending.project });
    const notice = retrySaveNotice({
      outputPath: pending.revision.outputPath ?? undefined,
      saveOk: result.ok,
      linkOk: result.ok ? result.linkOk : undefined,
    });
    if (!notice) return; // 保存仍失败：保留 error 提示与「重试保存工程」
    pendingSaveRef.current = result.ok ? null : pendingSaveRef.current;
    setNotice(notice);
  }, [saveProject]);

  const openProject = useCallback(
    (item: DrawingProjectSummary) => {
      confirmIfDirty(() => openProjectById(item.id));
    },
    [confirmIfDirty, openProjectById],
  );

  const requestNewProject = useCallback(() => {
    confirmIfDirty(() => resetDraft(true));
  }, [confirmIfDirty, resetDraft]);

  // ── 导出 ──
  useEffect(() => {
    if (!renderId) return;
    let disposed = false;
    let timer: number | undefined;
    async function poll() {
      try {
        const progress = await saiosRpc<DrawingRenderProgress | null>("drawing_render_progress", { renderId });
        if (!disposed && progress) setRenderProgress(progress);
      } catch {
        // 进度读取失败不终止导出。执行命令会返回最终结果。
      } finally {
        if (!disposed) timer = window.setTimeout(() => void poll(), 250);
      }
    }
    void poll();
    return () => {
      disposed = true;
      window.clearTimeout(timer);
    };
  }, [renderId]);

  const cancelExport = useCallback(async () => {
    if (!renderId || cancelRequested) return;
    setCancelRequested(true);
    try {
      const accepted = await saiosRpc<boolean>("cancel_render", { renderId });
      if (!accepted && activeExportIdRef.current === renderId) setCancelRequested(false);
    } catch (cause) {
      if (activeExportIdRef.current !== renderId) return;
      setCancelRequested(false);
      setError(`无法请求取消：${cause instanceof Error ? cause.message : String(cause)}`);
    }
  }, [renderId, cancelRequested]);

  const exportVideo = useCallback(async () => {
    if (activeExportIdRef.current) return;
    if (!inTauri) {
      setError("浏览器预览不能导出 MP4：请使用云章桌面端打开本页（工程与成片需要本地文件系统）。");
      return;
    }
    if (strokesRef.current.length === 0 || !canvasSize) {
      setError("请先选择参考图并生成绘制方案。");
      return;
    }
    if (ffmpegInfo && !ffmpegInfo.ffmpeg) {
      setError(`当前环境不能导出 MP4：${ffmpegInfo.error ?? "未找到 ffmpeg"}。预览仍可用。`);
      return;
    }
    const revision: DrawingRevision = {
      at: nowMs(),
      durationSec,
      outputPath: null,
      sourcePath: sourcePath ?? "",
    };
    // 导出前捕获工程快照：导出期间即使切换工程，也不会把成片绑到别的工程。
    const projectAtStart = buildProject();
    const id = crypto.randomUUID();
    activeExportIdRef.current = id;
    setExporting(true);
    setRenderId(id);
    setRenderProgress(null);
    setCancelRequested(false);
    setError("");
    setNotice(null);
    try {
      const result = await saiosRpc<{ path: string; duration: number; frames: number; width: number; height: number; size: number }>(
        "drawing_render",
        {
          renderId: id,
          request: {
            width: canvasSize.width,
            height: canvasSize.height,
            durationSec,
            fps,
            background: "#ffffff",
            strokes: strokesRef.current.map((stroke) => ({
              x: stroke.x,
              y: stroke.y,
              r: stroke.r,
              color: stroke.color,
              angle: stroke.angle,
              t: stroke.t,
            })),
          },
        },
      );
      setRenderId(null);
      revision.outputPath = result.path;
      setNotice({
        kind: "ok",
        title: `视频已生成：${result.duration.toFixed(1)}s · ${result.frames} 帧 · ${(result.size / 1024 / 1024).toFixed(1)} MB`,
        detail: result.path,
        outputPath: result.path,
      });
      const savedRevision = { ...revision };
      const projectWithRevision = { ...projectAtStart, revisions: [...revisions, savedRevision], updatedAt: nowMs() };
      pendingSaveRef.current = { project: projectWithRevision, revision: savedRevision };
      const saveResult = await saveProject({ project: projectWithRevision, linkOnly: true });
      if (!saveResult.ok) {
        setNotice({
          kind: "error",
          title: "视频已生成，但工程保存失败",
          detail: `${result.path} 已保留，可播放/下载；点「重试保存工程」再试一次。`,
          outputPath: result.path,
          retry: "save",
        });
        return;
      }
      pendingSaveRef.current = null;
      if (saveResult.linkOk) {
        setNotice({
          kind: "ok",
          title: "视频已生成，工程与项目关联已保存",
          detail: result.path,
          outputPath: result.path,
        });
      }
      // link 失败时 saveProject 已设置「视频已生成，工程关联失败」并挂重试按钮。
    } catch (cause) {
      if (cause instanceof SaiosRpcError && cause.code === "DRAWING_RENDER_CANCELLED") {
        setError("");
        setNotice({ kind: "ok", title: "已取消导出", detail: "草稿仍保留，可以继续编辑或重新导出。" });
      } else {
        setError(`导出失败：${cause instanceof Error ? cause.message : String(cause)}。草稿仍保留，可修正后重试。`);
      }
    } finally {
      activeExportIdRef.current = null;
      setRenderId(null);
      setRenderProgress(null);
      setCancelRequested(false);
      setExporting(false);
    }
  }, [canvasSize, durationSec, fps, ffmpegInfo, buildProject, revisions, saveProject, sourcePath]);

  // ── 时长变化：重排时间轴（保留笔触顺序与最终画面）──
  useEffect(() => {
    if (specs.length === 0) return;
    const timed = applyTiming(specs, durationSec, holdSec);
    strokesRef.current = timed;
    setStrokes(timed);
  }, [durationSec, holdSec, specs]);

  // ── 派生展示 ──
  const summary = useMemo(() => {
    if (!canvasSize) return "未选择参考图";
    return `${canvasSize.width}×${canvasSize.height} · ${strokes.length} 笔 · ${durationSec.toFixed(1)}s（绘制 ${Math.max(0.5, durationSec - holdSec).toFixed(1)}s + 停留 ${holdSec.toFixed(1)}s）· ${fps}fps`;
  }, [canvasSize, strokes.length, durationSec, holdSec, fps]);

  const [inlineVideoPath, setInlineVideoPath] = useState<string | null>(null);

  const playOutput = useCallback((path: string) => {
    setInlineVideoPath(path);
  }, []);

  const openOutputExternal = useCallback(async (path: string) => {
    try {
      await saiosRpc("open_path", { path });
    } catch (cause) {
      setError(`无法用系统播放器打开成片：${cause instanceof Error ? cause.message : String(cause)}。`);
    }
  }, []);

  const buttonDisabled = exporting || saving;
  const cancelling = Boolean(renderId && (cancelRequested || renderProgress?.cancelRequested));
  const encoding = renderProgress?.stage === "encoding";
  const frameCount = encoding ? renderProgress.encodedFrames : renderProgress?.renderedFrames;
  const exportStatus = !renderId ? "正在保存工程与作品关联…" : cancelling ? "正在取消导出…"
    : !renderProgress ? "正在准备导出…" : encoding ? "正在编码 MP4…" : "正在绘制动画帧…";

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <div className="saios-page-head">
        <div>
          <h1 className="saios-page-title">绘制动画</h1>
          <p className="saios-page-subtitle">
            参考图 → 逐笔绘制动画（大笔触铺色 / 中笔触轮廓 / 小笔触细节）→ 本地 FFmpeg 导出 MP4 · 算法 {DRAWING_ALGORITHM_VERSION}
            {currentId ? ` · 当前工程 ${currentId}` : " · 新草稿"}
            {dirty ? " · 有未保存修改" : ""}
          </p>
        </div>
        <div className="saios-head-actions">
          <select
            aria-label="归属项目"
            value={projectId}
            disabled={buttonDisabled}
            onChange={(event) => setProjectId(event.target.value)}
            className="saios-input"
            style={{ height: 32, fontSize: 12, minWidth: 150 }}
          >
            <option value="">未归档（原型）</option>
            {workspaceProjects.map((project) => (
              <option key={project.projectId} value={project.projectId}>
                项目：{project.name}
              </option>
            ))}
          </select>
          <input
            type="text"
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            disabled={buttonDisabled}
            placeholder="工程名称（改名只改显示名称）"
            className="saios-input"
            style={{ height: 32, fontSize: 12, width: 170 }}
          />
          <button type="button" disabled={buttonDisabled} onClick={requestNewProject} className="saios-btn-ghost is-sm">
            <Plus size={12} /> 新建工程
          </button>
          <button type="button" disabled={buttonDisabled || strokes.length === 0} onClick={() => void saveProject()} className="saios-btn-ghost is-sm">
            <Save size={12} /> {saving ? "保存中…" : "保存"}
          </button>
          <button type="button" disabled={buttonDisabled || strokes.length === 0} onClick={() => void saveAsNew()} className="saios-btn-ghost is-sm">
            <SaveAll size={12} /> 另存为新工程
          </button>
          <button
            type="button"
            disabled={buttonDisabled}
            onClick={() =>
              navigateWithContext("dialogue", {
                projectId: projectId || undefined,
                workKey: currentId ? `drawing:${currentId}` : undefined,
                prompt: sourcePath
                  ? `请协助优化绘制动画工程《${title}》（时长 ${durationSec}s，细节 ${Math.round(appliedDetail * 100)}%，参考图：${sourcePath.split(/[\\/]/).pop()}）`
                  : `请协助规划绘制动画工程《${title}》的参考图与节奏建议`,
              })
            }
            className="saios-btn-ghost is-sm"
          >
            <MessageSquare size={12} /> 交给对话
          </button>
          <button type="button" disabled={buttonDisabled || !inTauri} title={!inTauri ? "浏览器预览不能导出 MP4，请使用桌面端" : undefined} onClick={() => void exportVideo()} className="saios-btn-primary">
            {exporting ? "导出中…" : "导出 MP4"}
          </button>
          {!inTauri && <span style={{ fontSize: 10, color: "#fcd34d", maxWidth: 90 }}>浏览器预览不能导出</span>}
        </div>
      </div>

      {exporting && (
        <div className="saios-subcard" style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 10 }}>
          <span role="status">{exportStatus}</span>
          {renderId && (
            <>
              <progress aria-label={encoding ? "MP4 编码进度" : "动画帧绘制进度"} max={renderProgress?.totalFrames ?? 1} value={frameCount ?? undefined} />
              {frameCount != null && renderProgress && <span>{frameCount} / {renderProgress.totalFrames} 帧</span>}
              <button type="button" className="saios-btn-ghost is-sm" disabled={!renderProgress || cancelling} onClick={() => void cancelExport()}>取消导出</button>
            </>
          )}
          <small>导出结束后可切换页面</small>
        </div>
      )}

      {noticeBanner && (
        <div className="saios-subcard" style={{ borderColor: "rgb(125 211 252 / 45%)", padding: "8px 12px", fontSize: 12, color: "#bae6fd" }}>
          {noticeBanner}
        </div>
      )}
      {notice && (
        <div
          className="saios-subcard"
          style={{
            borderColor: notice.kind === "error" ? "rgb(251 113 133 / 55%)" : notice.kind === "warn" ? "rgb(251 191 36 / 55%)" : "rgb(46 229 157 / 45%)",
            padding: "8px 12px",
            fontSize: 12,
            color: notice.kind === "error" ? "#fda4af" : notice.kind === "warn" ? "#fcd34d" : "#9cf7d1",
            display: "flex",
            flexDirection: "column",
            gap: 4,
          }}
        >
          <div style={{ fontWeight: 600 }}>{notice.title}</div>
          {notice.detail && <div style={{ wordBreak: "break-all", opacity: 0.9 }}>{notice.detail}</div>}
          <div style={{ display: "flex", gap: 8, marginTop: 2 }}>
            {notice.outputPath && (
              <button type="button" className="saios-btn-ghost is-sm" onClick={() => void playOutput(notice.outputPath!)}>
                <Play size={11} /> 播放成片
              </button>
            )}
            {notice.retry === "link" && (
              <button type="button" className="saios-btn-ghost is-sm" onClick={() => void retryLink()}>
                <Link2 size={11} /> 重试关联
              </button>
            )}
            {notice.retry === "save" && (
              <button type="button" className="saios-btn-ghost is-sm" onClick={() => void retrySave()}>
                <Save size={11} /> 重试保存工程
              </button>
            )}
          </div>
        </div>
      )}
      {error && (
        <div className="saios-subcard" style={{ borderColor: "rgb(251 113 133 / 55%)", padding: "8px 12px", fontSize: 12, color: "#fda4af", display: "flex", gap: 8, alignItems: "flex-start" }}>
          <AlertTriangle size={14} style={{ marginTop: 1, flexShrink: 0 }} />
          <div>
            <div>{error}</div>
            <div style={{ opacity: 0.8, marginTop: 4 }}>可继续操作：重新选择参考图、调整参数后重试；工程与成片不会因失败丢失。</div>
          </div>
        </div>
      )}
      {ffmpegInfo && !ffmpegInfo.ffmpeg && (
        <div className="saios-subcard" style={{ borderColor: "rgb(251 191 36 / 55%)", padding: "8px 12px", fontSize: 12, color: "#fcd34d" }}>
          当前环境缺少 ffmpeg：预览可用，导出不可用。安装（winget install Gyan.FFmpeg）或把 YC_FFMPEG 指向它后重启应用。
        </div>
      )}

      <div className="saios-cols-3" style={{ alignItems: "start" }}>
        {/* 左：参考图 / 工程 / 成片记录 */}
        <aside className="saios-panel" style={{ padding: 10, display: "flex", flexDirection: "column", gap: 10 }}>
          <div className="saios-panel-head">
            <h3 className="saios-panel-title" style={{ fontSize: 13 }}>参考图</h3>
          </div>
          <input
            ref={fileInputRef}
            type="file"
            accept="image/png,image/jpeg,image/webp"
            style={{ display: "none" }}
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (file) pickSource({ kind: "file", file });
              event.target.value = "";
            }}
          />
          <button type="button" className="saios-btn-ghost is-sm" disabled={buttonDisabled} onClick={() => fileInputRef.current?.click()}>
            <ImageIcon size={12} /> 选择本地图片
          </button>
          {sourceMissing && (
            <div style={{ fontSize: 11, color: "#fcd34d" }}>
              参考图文件已不可用（可能被移动或删除）。可继续用现有笔触导出，或重新选择参考图；重新选择时会询问「新建工程 / 替换当前工程」。
            </div>
          )}
          <div style={{ fontSize: 11, color: "var(--saios-muted)" }}>或从图库选择（当前项目素材）</div>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 6, maxHeight: 200, overflowY: "auto" }}>
            {history.slice(0, 18).map((record) => (
              <button
                key={record.id}
                type="button"
                title={record.prompt}
                disabled={buttonDisabled}
                onClick={() => pickSource({ kind: "history", record })}
                style={{
                  padding: 0,
                  border: record.assetPath === sourcePath ? "2px solid #7ca8ff" : "1px solid var(--saios-line)",
                  borderRadius: 6,
                  overflow: "hidden",
                  background: "transparent",
                  cursor: "pointer",
                  aspectRatio: "1",
                }}
              >
                <img src={saiosAssetUrl(record.assetPath)} alt={record.prompt} style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }} />
              </button>
            ))}
            {history.length === 0 && <div style={{ gridColumn: "1 / -1", fontSize: 11, color: "var(--saios-muted)" }}>图库暂无图片</div>}
          </div>

          <div className="saios-panel-head" style={{ marginTop: 4 }}>
            <h3 className="saios-panel-title" style={{ fontSize: 13 }}>已保存工程 ({projects.length})</h3>
            <button type="button" className="saios-btn-ghost is-sm" disabled={buttonDisabled} onClick={() => void refreshProjects()}>
              <RefreshCw size={11} />
            </button>
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 4, maxHeight: 180, overflowY: "auto" }}>
            {projects.map((item) => (
              <button
                key={item.id}
                type="button"
                className="saios-subcard is-clickable"
                disabled={buttonDisabled}
                style={{ padding: "6px 8px", fontSize: 11.5, textAlign: "left", borderColor: currentId === item.id ? "#7ca8ff" : undefined }}
                onClick={() => openProject(item)}
              >
                <div style={{ fontWeight: 600 }}>{item.title}</div>
                <div style={{ opacity: 0.7 }}>
                  {item.durationSec.toFixed(1)}s · {new Date(item.updatedAt).toLocaleString()}
                  {item.exportCount > 0 ? ` · 成片 ${item.exportCount}` : ""}
                </div>
              </button>
            ))}
            {projects.length === 0 && <div style={{ fontSize: 11, color: "var(--saios-muted)" }}>还没有保存的工程</div>}
          </div>

          <details style={{ marginTop: 4 }}>
            <summary style={{ cursor: "pointer", fontSize: 12.5, fontWeight: 700, color: "#dbeafe" }}>
              历史成片与版本 ({revisions.filter((r) => r.outputPath).length})
            </summary>
            <div style={{ display: "flex", flexDirection: "column", gap: 4, maxHeight: 160, overflowY: "auto", marginTop: 6 }}>
              {revisions.filter((r) => r.outputPath).map((revision, index) => {
                const isOldSource = Boolean(revision.sourcePath && revision.sourcePath !== sourcePath);
                return (
                  <div key={`${revision.at}-${index}`} className="saios-subcard" style={{ padding: "6px 8px", fontSize: 11 }}>
                    <div style={{ display: "flex", justifyContent: "space-between", gap: 6 }}>
                      <span>{revision.durationSec.toFixed(1)}s · {new Date(revision.at).toLocaleString()}</span>
                      <button type="button" className="text-link" onClick={() => void playOutput(revision.outputPath!)}>播放</button>
                    </div>
                    <div style={{ opacity: 0.6, wordBreak: "break-all" }}>{revision.outputPath}</div>
                    {isOldSource && <div style={{ color: "#fcd34d" }}>旧参考图成片（与当前参考图不同）</div>}
                  </div>
                );
              })}
              {revisions.filter((r) => r.outputPath).length === 0 && <div style={{ fontSize: 11, color: "var(--saios-muted)" }}>还没有导出的成片</div>}
            </div>
          </details>
        </aside>

        {/* 中：预览 */}
        <section className="saios-panel" style={{ padding: 10, display: "flex", flexDirection: "column", gap: 10 }}>
          <div className="saios-panel-head">
            <h3 className="saios-panel-title" style={{ fontSize: 13 }}>预览</h3>
            <div style={{ fontSize: 11, color: "var(--saios-muted)" }}>{summary}</div>
          </div>
          <div style={{ background: "#fff", border: "1px solid var(--saios-line)", borderRadius: 8, minHeight: 320, display: "flex", alignItems: "center", justifyContent: "center", padding: 8 }}>
            {canvasSize ? (
              <canvas ref={canvasRef} width={canvasSize.width} height={canvasSize.height} style={{ maxWidth: "100%", maxHeight: "52vh", display: "block" }} />
            ) : (
              <div style={{ color: "#475569", fontSize: 12.5, display: "flex", flexDirection: "column", alignItems: "center", gap: 10, textAlign: "center", padding: 16 }}>
                <Brush size={32} />
                <div style={{ fontWeight: 700, color: "#1e293b" }}>导入一张参考图即可生成逐笔绘制动画</div>
                <div style={{ fontSize: 11.5, color: "#64748b" }}>支持从本地选图，或在左侧选择图库素材 / 打开已保存工程</div>
                <button
                  type="button"
                  disabled={buttonDisabled}
                  onClick={() => fileInputRef.current?.click()}
                  className="saios-btn-primary is-sm"
                >
                  <ImageIcon size={13} /> 导入参考图开始
                </button>
              </div>
            )}
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <button type="button" className="saios-btn-ghost is-sm" disabled={!canvasSize || playing} onClick={play}>
              <Play size={12} /> {currentTime > 0.05 && currentTime < durationSec - 0.05 ? "继续" : "播放"}
            </button>
            <button type="button" className="saios-btn-ghost is-sm" disabled={!playing} onClick={stopPlayback}>
              <Pause size={12} /> 暂停
            </button>
            <button type="button" className="saios-btn-ghost is-sm" disabled={!canvasSize} onClick={() => playFrom(0)}>
              <RotateCcw size={12} /> 重播
            </button>
            <input
              type="range"
              min={0}
              max={durationSec}
              step={0.05}
              value={currentTime}
              onChange={(event) => {
                stopPlayback();
                const next = Number(event.target.value);
                setCurrentTime(next);
                drawFrame(next, true);
              }}
              className="saios-range"
              style={{ flex: 1 }}
              aria-label="播放进度"
            />
            <span style={{ fontSize: 11, color: "var(--saios-muted)", width: 82, textAlign: "right" }}>
              {currentTime.toFixed(2)} / {durationSec.toFixed(2)}s
            </span>
          </div>
        </section>

        {/* 右：参数 */}
        <aside className="saios-panel" style={{ padding: 10, display: "flex", flexDirection: "column", gap: 10 }}>
          <div className="saios-panel-head">
            <h3 className="saios-panel-title" style={{ fontSize: 13 }}>参数</h3>
          </div>
          <label style={{ fontSize: 12, display: "flex", flexDirection: "column", gap: 4 }}>
            <span>时长：{durationSec.toFixed(1)} 秒（最后 {holdSec.toFixed(1)} 秒停留展示成画）</span>
            <input className="saios-range" type="range" min={MIN_DURATION} max={MAX_DURATION} step={0.5} value={durationSec} disabled={buttonDisabled} onChange={(event) => setDurationSec(Number(event.target.value))} />
          </label>
          <label style={{ fontSize: 12, display: "flex", flexDirection: "column", gap: 4 }}>
            <span>
              细节强度：{Math.round(detail * 100)}%
              {canvasSize && (
                <span style={{ fontSize: 11, color: "var(--saios-muted)", marginLeft: 4 }}>
                  （当前预览：{Math.round(appliedDetail * 100)}%）
                </span>
              )}
            </span>
            <input className="saios-range" type="range" min={0} max={1} step={0.05} value={detail} disabled={buttonDisabled} onChange={(event) => setDetail(Number(event.target.value))} />
          </label>
          {canvasSize && (Math.abs(detail - appliedDetail) > 0.001 || seed !== appliedSeed) && (
            <div className="saios-subcard" style={{ borderColor: "rgb(251 191 36 / 55%)", padding: "7px 9px", fontSize: 11, color: "#fde68a", lineHeight: 1.5 }}>
              已调整细节或种子（当前预览仍为 {Math.round(appliedDetail * 100)}% · 种子 {appliedSeed}）。
              点击下方按钮应用新参数更新预览；导出始终使用当前已确认预览。
            </div>
          )}
          <button
            type="button"
            className={
              canvasSize && (Math.abs(detail - appliedDetail) > 0.001 || seed !== appliedSeed)
                ? "saios-btn-primary is-sm"
                : "saios-btn-ghost is-sm"
            }
            disabled={!sourceUrl || analyzing || buttonDisabled}
            onClick={() => sourceUrl && sourcePath && loadImageFromUrl(sourceUrl, sourcePath, currentId ? "replace" : "new")}
          >
            {analyzing ? <Loader2 size={12} className="animate-spin" /> : <Brush size={12} />}
            {canvasSize && (Math.abs(detail - appliedDetail) > 0.001 || seed !== appliedSeed)
              ? "应用待生效参数并重算预览"
              : "按当前细节与种子重算笔触"}
          </button>
          <button type="button" className="saios-btn-ghost is-sm" onClick={() => setShowAdvanced((value) => !value)}>
            {showAdvanced ? "收起高级参数与算法说明" : "高级参数与算法说明"}
          </button>
          {showAdvanced && (
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <label style={{ fontSize: 12, display: "flex", flexDirection: "column", gap: 4 }}>
                <span>随机种子（固定种子 = 固定笔触顺序）</span>
                <input type="number" className="saios-input" value={seed} disabled={buttonDisabled} onChange={(event) => setSeed(Number(event.target.value) || 1)} />
              </label>
              <div style={{ fontSize: 11, color: "var(--saios-muted)" }}>
                帧率 {fps}fps · 算法 {DRAWING_ALGORITHM_VERSION} · 导出为 H.264 MP4（yuv420p）
              </div>
              <div className="saios-subcard" style={{ padding: "8px 10px", fontSize: 11, lineHeight: 1.6 }}>
                绘制由受控算法完成：读图取色 + Sobel 边缘方向 + 三轮笔触，固定种子可重放。不调用模型/付费服务。
              </div>
            </div>
          )}
        </aside>
      </div>

      {/* 内联成片预览弹窗 */}
      {inlineVideoPath && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="绘制动画成片播放"
          onClick={() => setInlineVideoPath(null)}
          style={{ position: "fixed", inset: 0, background: "rgb(2 7 18 / 82%)", display: "grid", placeItems: "center", padding: 24, zIndex: 90 }}
        >
          <div className="saios-panel" onClick={(e) => e.stopPropagation()} style={{ width: "min(740px, 100%)", gap: 10 }}>
            <div className="saios-panel-head">
              <h3 className="saios-panel-title">成片预览 · {inlineVideoPath.split(/[\\/]/).pop()}</h3>
              <div style={{ display: "flex", gap: 6 }}>
                <button type="button" className="saios-btn-ghost is-sm" onClick={() => void openOutputExternal(inlineVideoPath)}>
                  用系统播放器打开
                </button>
                <button type="button" className="saios-btn-ghost is-sm" onClick={() => setInlineVideoPath(null)}>
                  关闭
                </button>
              </div>
            </div>
            <video
              key={inlineVideoPath}
              src={saiosAssetUrl(inlineVideoPath)}
              controls
              autoPlay
              style={{ width: "100%", maxHeight: "65vh", borderRadius: 8, background: "#000" }}
            />
          </div>
        </div>
      )}

      {/* 未保存守卫 */}
      {guard && (
        <div style={{ position: "fixed", inset: 0, background: "rgb(3 8 20 / 68%)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 60 }}>
          <div className="saios-panel" style={{ padding: 18, width: 420, display: "flex", flexDirection: "column", gap: 12 }}>
            <h3 className="saios-panel-title" style={{ fontSize: 15 }}>当前工程有未保存修改</h3>
            <p style={{ fontSize: 12, color: "var(--saios-muted)", margin: 0 }}>
              保存后再继续，或放弃本次修改（已保存的工程与成片不受影响）。
            </p>
            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
              <button type="button" className="saios-btn-ghost is-sm" onClick={() => setGuard(null)}>继续编辑</button>
              <button
                type="button"
                className="saios-btn-ghost is-sm"
                onClick={() => {
                  const action = guard;
                  setGuard(null);
                  void action();
                }}
              >
                放弃修改
              </button>
              <button
                type="button"
                className="saios-btn-primary"
                onClick={async () => {
                  const action = guard;
                  const saved = await saveProject();
                  if (saved.ok) {
                    setGuard(null);
                    await action();
                  }
                }}
              >
                保存并继续
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 离开页面守卫（侧栏/返回切换前） */}
      {leavePrompt && (
        <div style={{ position: "fixed", inset: 0, background: "rgb(3 8 20 / 68%)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 70 }}>
          <div className="saios-panel" style={{ padding: 18, width: 420, display: "flex", flexDirection: "column", gap: 12 }}>
            <h3 className="saios-panel-title" style={{ fontSize: 15 }}>当前工程有未保存修改</h3>
            <p style={{ fontSize: 12, color: "var(--saios-muted)", margin: 0 }}>
              离开前先保存，或放弃本次修改（已保存的工程与成片不受影响）。
            </p>
            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
              <button type="button" className="saios-btn-ghost is-sm" onClick={() => resolveLeave(false)}>继续编辑</button>
              <button type="button" className="saios-btn-ghost is-sm" onClick={() => resolveLeave(true)}>放弃修改</button>
              <button
                type="button"
                className="saios-btn-primary"
                onClick={async () => {
                  const saved = await saveProject();
                  if (saved.ok) resolveLeave(true);
                }}
              >
                保存并离开
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 参考图切换：新建工程（默认）/ 替换当前工程 */}
      {sourcePrompt && (
        <div style={{ position: "fixed", inset: 0, background: "rgb(3 8 20 / 68%)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 60 }}>
          <div className="saios-panel" style={{ padding: 18, width: 460, display: "flex", flexDirection: "column", gap: 12 }}>
            <h3 className="saios-panel-title" style={{ fontSize: 15 }}>当前已打开一个工程，这张参考图怎么用？</h3>
            <p style={{ fontSize: 12, color: "var(--saios-muted)", margin: 0 }}>
              默认「为这张图新建工程」：保留当前工程不变；「替换当前工程的参考图」会改写当前工程的参考图与笔触（保存后生效，成片记录保留）。
            </p>
            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", flexWrap: "wrap" }}>
              <button type="button" className="saios-btn-ghost is-sm" onClick={() => setSourcePrompt(null)}>取消</button>
              <button
                type="button"
                className="saios-btn-ghost is-sm"
                onClick={() => {
                  const pending = sourcePrompt;
                  setSourcePrompt(null);
                  if (pending.kind === "file") void applyLocalFile(pending.file, "replace");
                  else applyHistory(pending.record, "replace");
                }}
              >
                替换当前工程的参考图
              </button>
              <button
                type="button"
                className="saios-btn-primary"
                onClick={() => {
                  const pending = sourcePrompt;
                  setSourcePrompt(null);
                  if (pending.kind === "file") void applyLocalFile(pending.file, "new");
                  else applyHistory(pending.record, "new");
                }}
              >
                为这张图新建工程
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
