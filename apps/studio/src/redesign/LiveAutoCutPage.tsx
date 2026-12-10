/**
 * 云章「智能视频剪辑台」（P0：自动去静音/镜头切点 + 语音转写/SRT 字幕联动 + AI 受控改剪 + 非破坏性时间线与多画幅/NLE 导出）。
 *
 * 严格遵循《触感微交互与丝滑度红线》：
 * - 暖纸灰白基底 + 纯净白浮点卡片（.tactile-card）
 * - layoutId 共享滑块（编辑模式、建议筛选、比例、字幕模式）
 * - AnimatePresence 进出连续态（工程抽屉、AI 受控改剪确认卡、素材库选片）
 * - 全量时间码/时长/百分比启用 tabular-nums-strict
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import {
  AlertTriangle,
  Bot,
  Captions,
  Check,
  CheckCircle2,
  ChevronDown,
  Film,
  FolderHeart,
  FolderOpen,
  History,
  LoaderCircle,
  Play,
  Plus,
  Redo2,
  RotateCcw,
  Save,
  Scissors,
  Sparkles,
  Trash2,
  Undo2,
  Upload,
  Users,
  Wand2,
  X,
} from "lucide-react";
import {
  applyControlledEditScript,
  assignHeuristicSpeakersByPause,
  computeRetainedSegments,
  createEmptyAutoCutState,
  formatTimecode,
  inspectAutoCutQuality,
  listTranscriptSpeakers,
  mapCuesToOutputTimeline,
  parseSubtitleText,
  pushHistory,
  renameTranscriptSpeaker,
  setCueSpeaker,
  splitSegmentsAtTime,
  type AutoCutAnalyzeParams,
  type AutoCutBatchRenderResult,
  type AutoCutCapabilities,
  type AutoCutExportRatio,
  type AutoCutHistoryStack,
  type AutoCutProjectState,
  type AutoCutSubtitleMode,
  type AutoCutTimelineExportResult,
} from "../core/video/autocut-engine";
import type { VideoEntry } from "../lib/api-video";
import { useCloseProtection } from "../saios/close-protection";
import { saiosAssetUrl } from "../saios/saios-api";
import { AutoCutInspectorPanel } from "./autocut/AutoCutInspectorPanel";
import {
  analyzeAutoCutMedia,
  batchRenderAutoCutVideos,
  cancelAutoCutRender,
  computeSegmentsDurationSec,
  exportAutoCutNleTimeline,
  fetchAutoCutCapabilities,
  listAutoCutProjects,
  listLibraryVideoFiles,
  loadAutoCutProjectById,
  pickAutoCutSubtitleFile,
  pickAutoCutVideoFile,
  planAutoCutControlledEdit,
  pollAutoCutProgress,
  probeAutoCutMedia,
  renderAutoCutVideo,
  revealAutoCutOutput,
  reviewAutoCutWithJev,
  saveAutoCutProject,
  transcribeAutoCutMedia,
  type AutoCutPlannedEditPreview,
} from "./autocut/autocut-api";
import type { BrowserHandoffPayload } from "./browser/browser-types";
import {
  TACTILE_SPRING,
  TOP_DRAWER_TRANSITION,
} from "./utils/tactile-motion";

interface Props {
  active?: boolean;
  incomingProjectId?: { id: string; nonce: string } | null;
  incomingVideoPath?: { path: string; title?: string; nonce: string } | null;
  onProjectsChanged?: () => void;
  onSendToBrowser?: (handoff: Omit<BrowserHandoffPayload, "nonce">) => void;
}

type CenterTab = "review" | "timeline";
type SuggestionFilter = "all" | "remove_silence" | "shorten_pause" | "scene_cut";

export function LiveAutoCutPage({
  active = true,
  incomingProjectId,
  incomingVideoPath,
  onProjectsChanged,
  onSendToBrowser,
}: Props) {
  const [state, setState] = useState<AutoCutProjectState>(() => createEmptyAutoCutState());
  const [history, setHistory] = useState<AutoCutHistoryStack>({ past: [], future: [] });
  const [dirty, setDirty] = useState(false);

  const [capabilities, setCapabilities] = useState<AutoCutCapabilities | null>(null);
  const [savedProjects, setSavedProjects] = useState<AutoCutProjectState[]>([]);
  const [libraryVideos, setLibraryVideos] = useState<VideoEntry[]>([]);

  const [projectsOpen, setProjectsOpen] = useState(false);
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [centerTab, setCenterTab] = useState<CenterTab>("review");
  const [sugFilter, setSugFilter] = useState<SuggestionFilter>("all");
  const [speakerFilter, setSpeakerFilter] = useState<string>("all");

  const [probing, setProbing] = useState(false);
  const [analyzing, setAnalyzing] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [jevReviewing, setJevReviewing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [rendering, setRendering] = useState(false);
  const [renderProgressPct, setRenderProgressPct] = useState<number | null>(null);
  const [batchRendering, setBatchRendering] = useState(false);
  const [batchResult, setBatchResult] = useState<AutoCutBatchRenderResult | null>(null);
  const [nleExporting, setNleExporting] = useState(false);
  const [nleResult, setNleResult] = useState<AutoCutTimelineExportResult | null>(null);

  const [aiPrompt, setAiPrompt] = useState("");
  const [aiPlanning, setAiPlanning] = useState(false);
  const [aiPreview, setAiPreview] = useState<AutoCutPlannedEditPreview | null>(null);
  const [speakerInput, setSpeakerInput] = useState("");
  const [speakerTarget, setSpeakerTarget] = useState("");

  const [notice, setNotice] = useState<string>("");
  const [errorMsg, setErrorMsg] = useState<string>("");
  const [currentTime, setCurrentTime] = useState(0);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const renderIdRef = useRef<string | null>(null);
  const auditionTimerRef = useRef<number | null>(null);
  const lastHandledIncomingProjectRef = useRef<string>("");
  const lastHandledIncomingVideoRef = useRef<string>("");
  const stateRef = useRef(state);
  useEffect(() => {
    stateRef.current = state;
  }, [state]);

  const setNoticeBrief = useCallback((msg: string) => {
    setErrorMsg("");
    setNotice(msg);
  }, []);

  const commitEditableChange = useCallback(
    (updater: (prev: AutoCutProjectState) => AutoCutProjectState) => {
      setState((prev) => {
        setHistory((h) => pushHistory(h, prev));
        return updater(prev);
      });
      setDirty(true);
    },
    [],
  );

  // 初始化能力状态、已保存剪辑工程与本地素材库
  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      const [cap, projects, videos] = await Promise.all([
        fetchAutoCutCapabilities().catch(() => null),
        listAutoCutProjects().catch(() => []),
        listLibraryVideoFiles().catch(() => []),
      ]);
      if (controller.signal.aborted) return;
      if (cap) setCapabilities(cap);
      setSavedProjects(projects);
      setLibraryVideos(videos);
    })();
    return () => {
      controller.abort();
    };
  }, []);

  // 每次切回剪辑台刷新工程与本地视频清单
  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    void (async () => {
      const [projects, videos] = await Promise.all([
        listAutoCutProjects().catch(() => []),
        listLibraryVideoFiles().catch(() => []),
      ]);
      if (controller.signal.aborted) return;
      setSavedProjects(projects);
      setLibraryVideos(videos);
    })();
    return () => {
      controller.abort();
    };
  }, [active]);

  const handleSaveProject = useCallback(async (): Promise<boolean> => {
    const current = stateRef.current;
    if (!current.sourcePath && current.segments.length === 0) {
      setNoticeBrief("请先导入一段视频再保存工程");
      return true;
    }
    setSaving(true);
    try {
      const { savedState, projects } = await saveAutoCutProject(current);
      setState(savedState);
      setSavedProjects(projects);
      setDirty(false);
      setNoticeBrief(`已保存剪辑工程「${savedState.title}」`);
      onProjectsChanged?.();
      return true;
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
      return false;
    } finally {
      setSaving(false);
    }
  }, [onProjectsChanged, setNoticeBrief]);

  // 接入全局关窗防丢保护
  useEffect(() => {
    if (!active) return;
    const store = useCloseProtection.getState();
    store.setDirty(dirty);
    const unregister = store.registerSaveHandler(handleSaveProject);
    return () => {
      store.setDirty(false);
      unregister();
    };
  }, [active, dirty, handleSaveProject]);

  const runProbeAndAnalyze = useCallback(
    async (sourcePath: string, titleHint?: string, forceRefresh = false) => {
      const cleanPath = sourcePath.trim();
      if (!cleanPath) return;
      setErrorMsg("");
      setBatchResult(null);
      setNleResult(null);
      setAiPreview(null);
      setProbing(true);
      try {
        const probe = await probeAutoCutMedia(cleanPath);
        const derivedTitle =
          titleHint?.trim() ||
          probe.fileName.replace(/\.[^.]+$/, "") ||
          "未命名剪辑工程";
        setState((prev) => ({
          ...prev,
          title:
            prev.sourcePath && prev.sourcePath !== cleanPath
              ? derivedTitle
              : prev.title === "新自动剪辑工程"
                ? derivedTitle
                : prev.title,
          sourcePath: probe.path,
          sourceMissing: false,
          probe,
          fps: probe.fps ? Math.round(probe.fps) : prev.fps,
        }));
        setProbing(false);
        setAnalyzing(true);
        const analysis = await analyzeAutoCutMedia({
          sourcePath: probe.path,
          analyzeParams: stateRef.current.params,
          forceRefresh,
        });
        const defaultAccepted = analysis.suggestions
          .filter((s) => s.defaultAccepted)
          .map((s) => s.id);
        setState((prev) => ({
          ...prev,
          sourcePath: analysis.probe.path,
          sourceMissing: false,
          probe: analysis.probe,
          cacheKey: analysis.cacheKey,
          fromCache: analysis.fromCache,
          params: analysis.params,
          silences: analysis.silences,
          sceneCuts: analysis.sceneCuts,
          suggestions: analysis.suggestions,
          acceptedSuggestionIds: defaultAccepted,
          segments:
            analysis.initialSegments.length > 0
              ? analysis.initialSegments
              : [
                  {
                    id: "seg-full",
                    start: 0,
                    end: analysis.probe.durationSec,
                    label: "完整原片",
                  },
                ],
          segmentsCustomized: false,
          logs: analysis.logs,
          lastRender: prev.sourcePath === analysis.probe.path ? prev.lastRender : null,
        }));
        setHistory({ past: [], future: [] });
        setDirty(true);
        setNoticeBrief(
          analysis.fromCache
            ? `已秒级命中本地分析缓存：共 ${analysis.suggestions.length} 条建议`
            : `分析完成：发现 ${analysis.silences.length} 段静音、${analysis.sceneCuts.length} 处切点`,
        );
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : String(err));
      } finally {
        setProbing(false);
        setAnalyzing(false);
      }
    },
    [setNoticeBrief],
  );

  // 响应外部「打开已有剪辑工程」
  useEffect(() => {
    if (!incomingProjectId?.id) return;
    const key = `${incomingProjectId.id}:${incomingProjectId.nonce}`;
    if (lastHandledIncomingProjectRef.current === key) return;
    lastHandledIncomingProjectRef.current = key;
    const controller = new AbortController();
    void (async () => {
      try {
        const loaded = await loadAutoCutProjectById(incomingProjectId.id);
        if (controller.signal.aborted || !loaded) return;
        let sourceMissing = false;
        if (loaded.sourcePath) {
          try {
            const probe = await probeAutoCutMedia(loaded.sourcePath);
            loaded.probe = probe;
          } catch {
            sourceMissing = true;
          }
        }
        if (controller.signal.aborted) return;
        setState({ ...loaded, sourceMissing });
        setHistory({ past: [], future: [] });
        setDirty(false);
        setBatchResult(null);
        setNleResult(null);
        setAiPreview(null);
        setNoticeBrief(
          sourceMissing
            ? `已恢复工程「${loaded.title}」，但原素材已移动，请重新定位文件`
            : `已恢复剪辑工程「${loaded.title}」`,
        );
      } catch (err) {
        if (!controller.signal.aborted) setErrorMsg(err instanceof Error ? err.message : String(err));
      }
    })();
    return () => {
      controller.abort();
    };
  }, [incomingProjectId, setNoticeBrief]);

  // 响应外部送入视频（对话/作品直达精剪）
  useEffect(() => {
    if (!incomingVideoPath?.path) return;
    const key = `${incomingVideoPath.path}:${incomingVideoPath.nonce}`;
    if (lastHandledIncomingVideoRef.current === key) return;
    lastHandledIncomingVideoRef.current = key;
    void runProbeAndAnalyze(incomingVideoPath.path, incomingVideoPath.title);
  }, [incomingVideoPath, runProbeAndAnalyze]);

  const handlePickLocalVideo = async () => {
    try {
      const picked = await pickAutoCutVideoFile();
      if (!picked) {
        setLibraryOpen(true);
        return;
      }
      await runProbeAndAnalyze(picked);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const handleImportSubtitle = async () => {
    try {
      const file = await pickAutoCutSubtitleFile();
      if (!file) return;
      const cues = parseSubtitleText(file.content);
      if (cues.length === 0) {
        setErrorMsg("未在所选字幕文件中解析出有效时间轴条目，请检查 .srt / .vtt 格式");
        return;
      }
      commitEditableChange((prev) => ({
        ...prev,
        transcript: cues,
        subtitleSourceName: file.name,
        subtitleMode: prev.subtitleMode === "none" ? "sidecar" : prev.subtitleMode,
      }));
      setNoticeBrief(`已导入字幕 ${file.name}（${cues.length} 条）`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const handleTranscribe = async () => {
    if (!state.sourcePath) return;
    setTranscribing(true);
    setErrorMsg("");
    try {
      const res = await transcribeAutoCutMedia(state.sourcePath);
      if (res.cues.length === 0) {
        setNoticeBrief("转写完成，但未检测到清晰人声台词");
        return;
      }
      commitEditableChange((prev) => ({
        ...prev,
        transcript: res.cues.map((c, idx) => ({
          ...c,
          id: c.id || `asr-${idx + 1}`,
        })),
        subtitleSourceName: `AI 转写 (${res.model})`,
        subtitleMode: prev.subtitleMode === "none" ? "sidecar" : prev.subtitleMode,
      }));
      setNoticeBrief(
        res.estimatedTiming
          ? `语音转写完成（${res.cues.length} 段；当前模型仅返回纯文本，时间轴为均分估算，建议微调）`
          : `语音转写完成（${res.cues.length} 段，${res.latencyMs}ms）`,
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setTranscribing(false);
    }
  };

  const handleJevReview = async () => {
    if (state.suggestions.length === 0) return;
    setJevReviewing(true);
    setErrorMsg("");
    try {
      const payload = state.suggestions.slice(0, 40).map((s) => {
        const nearby = state.transcript
          .filter((c) => c.end >= s.start - 1.5 && c.start <= s.end + 1.5)
          .map((c) => c.text)
          .join(" ");
        return {
          id: s.id,
          kind: s.kind,
          start: s.start,
          end: s.end,
          reason: s.reason,
          nearbyText: nearby,
        };
      });
      const res = await reviewAutoCutWithJev(payload);
      const map = new Map(res.decisions.map((d) => [d.id, d]));
      commitEditableChange((prev) => {
        const nextSuggestions = prev.suggestions.map((s) => {
          const d = map.get(s.id);
          if (!d) return s;
          return {
            ...s,
            needsReview: d.decision !== "safe_cut",
            confidence: d.confidence,
            source: res.source === "jev" ? `jev:${res.returnedModel}` : s.source,
          };
        });
        const nextAccepted = nextSuggestions
          .filter((s) => {
            const d = map.get(s.id);
            if (!d) return prev.acceptedSuggestionIds.includes(s.id);
            if (d.decision === "safe_cut") return true;
            if (d.decision === "keep") return false;
            return prev.acceptedSuggestionIds.includes(s.id);
          })
          .map((s) => s.id);
        const total = prev.probe?.durationSec ?? 0;
        return {
          ...prev,
          suggestions: nextSuggestions,
          acceptedSuggestionIds: nextAccepted,
          segments: computeRetainedSegments(total, nextSuggestions, nextAccepted),
          segmentsCustomized: false,
        };
      });
      setNoticeBrief(
        res.source === "jev"
          ? `JEV (${res.returnedModel}) 已复核 ${res.decisions.length} 条建议（${res.latencyMs}ms）`
          : res.note || "JEV 未开启或暂不可达，已保持本地规则判定",
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setJevReviewing(false);
    }
  };

  const handleUndo = () => {
    if (history.past.length === 0) return;
    const prevSnap = history.past[history.past.length - 1];
    setHistory((h) => ({
      past: h.past.slice(0, -1),
      future: [
        {
          acceptedSuggestionIds: [...state.acceptedSuggestionIds],
          segments: state.segments.map((s) => ({ ...s })),
          segmentsCustomized: state.segmentsCustomized,
          subtitleMode: state.subtitleMode,
          ratio: state.ratio,
        },
        ...h.future,
      ].slice(0, 30),
    }));
    setState((s) => ({
      ...s,
      acceptedSuggestionIds: [...prevSnap.acceptedSuggestionIds],
      segments: prevSnap.segments.map((seg) => ({ ...seg })),
      segmentsCustomized: prevSnap.segmentsCustomized,
      subtitleMode: prevSnap.subtitleMode,
      ratio: prevSnap.ratio,
    }));
    setDirty(true);
  };

  const handleRedo = () => {
    if (history.future.length === 0) return;
    const nextSnap = history.future[0];
    setHistory((h) => ({
      past: [
        ...h.past,
        {
          acceptedSuggestionIds: [...state.acceptedSuggestionIds],
          segments: state.segments.map((s) => ({ ...s })),
          segmentsCustomized: state.segmentsCustomized,
          subtitleMode: state.subtitleMode,
          ratio: state.ratio,
        },
      ].slice(-30),
      future: h.future.slice(1),
    }));
    setState((s) => ({
      ...s,
      acceptedSuggestionIds: [...nextSnap.acceptedSuggestionIds],
      segments: nextSnap.segments.map((seg) => ({ ...seg })),
      segmentsCustomized: nextSnap.segmentsCustomized,
      subtitleMode: nextSnap.subtitleMode,
      ratio: nextSnap.ratio,
    }));
    setDirty(true);
  };

  const toggleSuggestion = (sugId: string) => {
    commitEditableChange((prev) => {
      const exists = prev.acceptedSuggestionIds.includes(sugId);
      const nextIds = exists
        ? prev.acceptedSuggestionIds.filter((id) => id !== sugId)
        : [...prev.acceptedSuggestionIds, sugId];
      const totalDur = prev.probe?.durationSec ?? 0;
      return {
        ...prev,
        acceptedSuggestionIds: nextIds,
        segments: computeRetainedSegments(totalDur, prev.suggestions, nextIds),
        segmentsCustomized: false,
      };
    });
  };

  const acceptAllSilences = () => {
    commitEditableChange((prev) => {
      const nextIds = prev.suggestions
        .filter((s) => s.kind === "remove_silence" || s.kind === "shorten_pause")
        .map((s) => s.id);
      const totalDur = prev.probe?.durationSec ?? 0;
      return {
        ...prev,
        acceptedSuggestionIds: nextIds,
        segments: computeRetainedSegments(totalDur, prev.suggestions, nextIds),
        segmentsCustomized: false,
      };
    });
    setNoticeBrief("已采纳全部静音与长停顿裁切建议");
  };

  const rejectAllSuggestions = () => {
    commitEditableChange((prev) => {
      const totalDur = prev.probe?.durationSec ?? 0;
      return {
        ...prev,
        acceptedSuggestionIds: [],
        segments: computeRetainedSegments(totalDur, prev.suggestions, []),
        segmentsCustomized: false,
      };
    });
    setNoticeBrief("已清空剪辑建议勾选，恢复完整片段");
  };

  const seekVideoTo = useCallback((sec: number) => {
    const v = videoRef.current;
    if (!v) return;
    v.currentTime = Math.max(0, sec);
    setCurrentTime(Math.max(0, sec));
  }, []);

  const auditionRange = useCallback(
    (startSec: number, endSec: number) => {
      const v = videoRef.current;
      if (!v) return;
      if (auditionTimerRef.current !== null) {
        window.clearTimeout(auditionTimerRef.current);
      }
      const from = Math.max(0, startSec - 0.5);
      const stopAfterMs = Math.max(800, (endSec - from + 0.5) * 1000);
      v.currentTime = from;
      setCurrentTime(from);
      void v.play().catch(() => undefined);
      auditionTimerRef.current = window.setTimeout(() => {
        v.pause();
        auditionTimerRef.current = null;
      }, stopAfterMs);
    },
    [],
  );

  const handleSplitAtPlayhead = () => {
    if (!state.sourcePath || state.segments.length === 0) return;
    const nextSegs = splitSegmentsAtTime(state.segments, currentTime);
    if (nextSegs.length === state.segments.length) {
      setNoticeBrief("当前播放头太靠近片段端点或不在保留片段内，无法切分");
      return;
    }
    commitEditableChange((prev) => ({
      ...prev,
      segments: nextSegs,
      segmentsCustomized: true,
    }));
    setCenterTab("timeline");
    setNoticeBrief(`已在 ${formatTimecode(currentTime)} 处一分为二`);
  };

  const handlePlanAiEdit = async (presetText?: string) => {
    const prompt = (presetText ?? aiPrompt).trim();
    if (!prompt) return;
    if (!state.sourcePath) {
      setErrorMsg("请先导入一段视频并完成分析");
      return;
    }
    setAiPlanning(true);
    setErrorMsg("");
    try {
      const preview = await planAutoCutControlledEdit(prompt, state);
      setAiPreview(preview);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setAiPlanning(false);
    }
  };

  const handleConfirmAiPreview = () => {
    if (!aiPreview || aiPreview.actions.length === 0) return;
    const script = JSON.stringify({ actions: aiPreview.actions });
    const res = applyControlledEditScript(state, script);
    if (res.applied === 0) {
      setErrorMsg(res.errors.join("；") || "受控改剪未产生任何变化");
      return;
    }
    commitEditableChange(() => res.nextState);
    setNoticeBrief(`已应用受控剪辑方案：${aiPreview.summary}`);
    setAiPreview(null);
    setAiPrompt("");
  };

  const handleRenderSingle = async () => {
    if (!state.sourcePath || state.segments.length === 0 || rendering) return;
    const rid = `autocut-${Date.now()}`;
    renderIdRef.current = rid;
    setRendering(true);
    setRenderProgressPct(0);
    setErrorMsg("");
    const timer = window.setInterval(() => {
      void pollAutoCutProgress(rid)
        .then((p) => {
          if (!p || p[1] <= 0) return;
          setRenderProgressPct(Math.min(99, Math.round((p[0] / p[1]) * 100)));
        })
        .catch(() => undefined);
    }, 350);

    try {
      const result = await renderAutoCutVideo({
        sourcePath: state.sourcePath,
        segments: state.segments,
        subtitles: state.transcript,
        subtitleMode: state.subtitleMode,
        ratio: state.ratio,
        fps: state.fps,
        outputName: state.title,
        renderId: rid,
      });
      setState((prev) => ({ ...prev, lastRender: result }));
      setDirty(true);
      setNoticeBrief(
        `成片已导出：${formatTimecode(result.actualDurationSec)}（${result.width}×${result.height}）`,
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      window.clearInterval(timer);
      renderIdRef.current = null;
      setRendering(false);
      setRenderProgressPct(null);
    }
  };

  const handleCancelRender = async () => {
    const rid = renderIdRef.current;
    if (!rid) return;
    const ok = await cancelAutoCutRender(rid);
    setNoticeBrief(ok ? "已请求中止渲染并清理临时文件" : "当前渲染已结束");
  };

  const handleBatchRender = async (ratios: AutoCutExportRatio[]) => {
    if (!state.sourcePath || state.segments.length === 0 || batchRendering) return;
    setBatchRendering(true);
    setErrorMsg("");
    try {
      const res = await batchRenderAutoCutVideos({
        sourcePath: state.sourcePath,
        segments: state.segments,
        subtitles: state.transcript,
        subtitleMode: state.subtitleMode,
        ratios,
        fps: state.fps,
        outputName: state.title,
      });
      setBatchResult(res);
      setNoticeBrief(`多画幅批量完成：成功 ${res.succeeded} 个，失败 ${res.failed} 个`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBatchRendering(false);
    }
  };

  const handleExportNle = async (format: "otio" | "premiere_xml") => {
    if (!state.sourcePath || state.segments.length === 0 || nleExporting) return;
    setNleExporting(true);
    setErrorMsg("");
    try {
      const res = await exportAutoCutNleTimeline({
        sourcePath: state.sourcePath,
        title: state.title,
        format,
        segments: state.segments,
        sceneCuts: state.sceneCuts,
        subtitles: state.transcript,
        fps: state.probe?.fps ?? state.fps,
      });
      setNleResult(res);
      setNoticeBrief(`已导出 ${format === "otio" ? "OTIO" : "Premiere XML"} 时间线工程`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setNleExporting(false);
    }
  };

  const qualityIssues = useMemo(() => inspectAutoCutQuality(state), [state]);
  const keptDurationSec = useMemo(
    () => computeSegmentsDurationSec(state.segments),
    [state.segments],
  );
  const outputCues = useMemo(
    () => mapCuesToOutputTimeline(state.transcript, state.segments),
    [state.transcript, state.segments],
  );
  const speakers = useMemo(
    () => listTranscriptSpeakers(state.transcript),
    [state.transcript],
  );

  // 当前播放头命中哪条台词，直接在视频预览下方叠出字幕预览
  const activeCueText = useMemo(() => {
    const hit = state.transcript.find(
      (c) => currentTime >= c.start && currentTime <= c.end,
    );
    return hit ? (hit.speaker ? `${hit.speaker}: ${hit.text}` : hit.text) : "";
  }, [currentTime, state.transcript]);

  const filteredSuggestions = useMemo(() => {
    if (sugFilter === "all") return state.suggestions;
    return state.suggestions.filter((s) => s.kind === sugFilter);
  }, [state.suggestions, sugFilter]);

  const filteredTranscript = useMemo(() => {
    if (speakerFilter === "all") return state.transcript;
    return state.transcript.filter((c) => (c.speaker || "未标注") === speakerFilter);
  }, [speakerFilter, state.transcript]);

  const totalDur = Math.max(state.probe?.durationSec ?? 0, 0.01);
  const videoPreviewUrl = state.sourcePath && !state.sourceMissing ? saiosAssetUrl(state.sourcePath) : "";

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-y-auto bg-paper-2 px-5 py-4">
      {/* 顶部工具条 */}
      <header className="tactile-card mb-4 flex flex-wrap items-center justify-between gap-3 rounded-[22px] px-4 py-3">
        <div className="flex min-w-0 flex-1 items-center gap-2.5">
          <div className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-[#17191D] text-white">
            <Scissors className="h-4 w-4" aria-hidden />
          </div>
          <input
            type="text"
            value={state.title}
            onChange={(e) => {
              const val = e.target.value;
              setState((prev) => ({ ...prev, title: val }));
              setDirty(true);
            }}
            aria-label="剪辑工程标题"
            className="tactile-input min-w-[160px] max-w-[260px] rounded-xl bg-paper-2 px-3 py-1.5 text-[14px] font-semibold text-ink"
          />
          {dirty && (
            <span className="rounded-full bg-amber-500/12 px-2.5 py-0.5 text-[11px] font-medium text-amber-800">
              未保存修改
            </span>
          )}
          <div className="relative">
            <button
              type="button"
              onClick={() => setProjectsOpen((v) => !v)}
              className="tactile-press inline-flex items-center gap-1 rounded-xl bg-paper-2 px-2.5 py-1.5 text-[12px] font-medium text-ink-2 hover:text-ink tabular-nums-strict"
            >
              <History className="h-3.5 w-3.5" aria-hidden />
              工程（{savedProjects.length}）
              <ChevronDown className="h-3.5 w-3.5" aria-hidden />
            </button>
            <AnimatePresence>
              {projectsOpen && (
                <motion.div
                  initial={{ opacity: 0, y: -6, scale: 0.98 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: -6, scale: 0.98 }}
                  transition={TOP_DRAWER_TRANSITION}
                  className="tactile-popover absolute left-0 top-full z-40 mt-2 w-72 rounded-2xl p-2"
                >
                  <button
                    type="button"
                    onClick={() => {
                      setState(createEmptyAutoCutState());
                      setHistory({ past: [], future: [] });
                      setDirty(false);
                      setProjectsOpen(false);
                      setBatchResult(null);
                      setNleResult(null);
                      setAiPreview(null);
                    }}
                    className="tactile-press mb-1.5 flex w-full items-center gap-2 rounded-xl bg-paper-2 px-3 py-2 text-[12px] font-medium text-ink hover:bg-paper-3/70"
                  >
                    <Plus className="h-3.5 w-3.5" aria-hidden />
                    新建空白剪辑工程
                  </button>
                  <div className="max-h-60 space-y-1 overflow-y-auto">
                    {savedProjects.length === 0 ? (
                      <div className="px-3 py-4 text-center text-[11.5px] text-ink-3">
                        暂无已保存剪辑工程
                      </div>
                    ) : (
                      savedProjects.map((p) => (
                        <button
                          key={p.projectId || p.title}
                          type="button"
                          onClick={() => {
                            setState(p);
                            setHistory({ past: [], future: [] });
                            setDirty(false);
                            setProjectsOpen(false);
                            setNoticeBrief(`已切换至「${p.title}」`);
                          }}
                          className="tactile-press flex w-full flex-col rounded-xl px-3 py-2 text-left hover:bg-paper-2"
                        >
                          <span className="truncate text-[12.5px] font-medium text-ink">
                            {p.title}
                          </span>
                          <span className="truncate text-[11px] text-ink-3 tabular-nums-strict">
                            {p.segments.length} 段 · {p.ratio}
                          </span>
                        </button>
                      ))
                    )}
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handlePickLocalVideo}
            disabled={probing || analyzing}
            className="tactile-press inline-flex items-center gap-1.5 rounded-xl bg-[#17191D] px-3 py-1.5 text-[12px] font-medium text-white shadow-sm disabled:opacity-45"
          >
            <Upload className="h-3.5 w-3.5" aria-hidden />
            导入视频
          </button>
          <button
            type="button"
            onClick={() => setLibraryOpen((v) => !v)}
            className="tactile-press inline-flex items-center gap-1.5 rounded-xl bg-paper-2 px-3 py-1.5 text-[12px] font-medium text-ink-2 hover:text-ink tabular-nums-strict"
          >
            <FolderHeart className="h-3.5 w-3.5" aria-hidden />
            成片库（{libraryVideos.length}）
          </button>
          <button
            type="button"
            disabled={!state.sourcePath || analyzing || probing}
            onClick={() => void runProbeAndAnalyze(state.sourcePath, state.title, true)}
            className="tactile-press inline-flex items-center gap-1.5 rounded-xl bg-paper-2 px-3 py-1.5 text-[12px] font-medium text-ink hover:bg-paper-3/70 disabled:opacity-40"
          >
            {analyzing || probing ? (
              <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden />
            ) : (
              <Wand2 className="h-3.5 w-3.5" aria-hidden />
            )}
            {analyzing ? "分析中..." : "重新智能分析"}
          </button>

          <div className="flex items-center gap-1 rounded-xl bg-paper-2 p-0.5">
            <button
              type="button"
              disabled={history.past.length === 0}
              onClick={handleUndo}
              title="撤销"
              className="tactile-press rounded-lg p-1.5 text-ink-2 hover:bg-white hover:text-ink disabled:opacity-35"
            >
              <Undo2 className="h-3.5 w-3.5" aria-hidden />
            </button>
            <button
              type="button"
              disabled={history.future.length === 0}
              onClick={handleRedo}
              title="重做"
              className="tactile-press rounded-lg p-1.5 text-ink-2 hover:bg-white hover:text-ink disabled:opacity-35"
            >
              <Redo2 className="h-3.5 w-3.5" aria-hidden />
            </button>
          </div>

          <button
            type="button"
            disabled={saving}
            onClick={() => void handleSaveProject()}
            className="tactile-press inline-flex items-center gap-1.5 rounded-xl bg-white px-3 py-1.5 text-[12px] font-medium text-ink shadow-sm ring-1 ring-black/6 hover:bg-paper disabled:opacity-45"
          >
            <Save className="h-3.5 w-3.5" aria-hidden />
            {saving ? "保存中..." : "保存工程"}
          </button>
        </div>
      </header>

      {/* 折叠：从本地成片库挑片抽屉 */}
      <AnimatePresence>
        {libraryOpen && (
          <motion.section
            initial={{ opacity: 0, y: -8, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -8, scale: 0.98 }}
            transition={TOP_DRAWER_TRANSITION}
            className="tactile-card mb-4 rounded-[20px] p-4"
          >
            <div className="mb-2.5 flex items-center justify-between">
              <div className="text-[13px] font-semibold text-ink">
                从云章本地视频目录直接选片剪辑
              </div>
              <button
                type="button"
                onClick={() => setLibraryOpen(false)}
                className="tactile-press rounded-lg p-1 text-ink-3 hover:text-ink"
              >
                <X className="h-4 w-4" aria-hidden />
              </button>
            </div>
            {libraryVideos.length === 0 ? (
              <div className="rounded-xl bg-paper-2 py-5 text-center text-[12px] text-ink-3">
                本地 videos 目录暂无成片，可点上方「导入视频」挑选硬盘任意 MP4/MOV
              </div>
            ) : (
              <div className="grid max-h-44 gap-2 overflow-y-auto sm:grid-cols-2 lg:grid-cols-3">
                {libraryVideos.slice(0, 12).map((item) => (
                  <button
                    key={item.path}
                    type="button"
                    onClick={() => {
                      setLibraryOpen(false);
                      void runProbeAndAnalyze(item.path, item.name.replace(/\.[^.]+$/, ""));
                    }}
                    className="tactile-press flex items-center justify-between gap-2 rounded-xl bg-paper-2 px-3 py-2 text-left hover:bg-paper-3/60"
                  >
                    <span className="truncate text-[12px] font-medium text-ink">
                      {item.name}
                    </span>
                    <Film className="h-3.5 w-3.5 shrink-0 text-ink-3" aria-hidden />
                  </button>
                ))}
              </div>
            )}
          </motion.section>
        )}
      </AnimatePresence>

      {/* 顶部反馈条 */}
      <AnimatePresence>
        {(notice || errorMsg) && (
          <motion.div
            initial={{ opacity: 0, y: -6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6 }}
            transition={TOP_DRAWER_TRANSITION}
            className={`mb-3.5 flex items-center justify-between gap-3 rounded-2xl px-4 py-2.5 text-[12.5px] ${
              errorMsg
                ? "bg-cinnabar/10 text-cinnabar ring-1 ring-cinnabar/20"
                : "bg-white text-ink shadow-sm ring-1 ring-black/6"
            }`}
          >
            <span className="inline-flex items-center gap-2">
              {errorMsg ? (
                <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden />
              ) : (
                <CheckCircle2 className="h-4 w-4 shrink-0 text-jade" aria-hidden />
              )}
              {errorMsg || notice}
            </span>
            <button
              type="button"
              onClick={() => {
                setErrorMsg("");
                setNotice("");
              }}
              className="tactile-press text-ink-3 hover:text-ink"
            >
              <X className="h-3.5 w-3.5" aria-hidden />
            </button>
          </motion.div>
        )}
      </AnimatePresence>

      {/* AI 受控对话改剪条 */}
      <section className="tactile-card mb-4 rounded-[22px] p-3.5">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex min-w-[240px] flex-1 items-center gap-2 rounded-xl bg-paper-2 px-3 py-1.5">
            <Bot className="h-4 w-4 shrink-0 text-[#FF7545]" aria-hidden />
            <input
              type="text"
              value={aiPrompt}
              onChange={(e) => setAiPrompt(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !aiPlanning) {
                  e.preventDefault();
                  void handlePlanAiEdit();
                }
              }}
              placeholder="说一句改剪要求（先出变更预览再应用）：例如「去掉所有静音并改 9:16 竖屏+烧录字幕」或「删掉 12.5-15.0 秒」"
              className="tactile-input w-full rounded-lg bg-transparent px-1 py-0.5 text-[12.5px] text-ink outline-none"
            />
          </div>
          <button
            type="button"
            disabled={!aiPrompt.trim() || aiPlanning || !state.sourcePath}
            onClick={() => void handlePlanAiEdit()}
            className="tactile-press inline-flex items-center gap-1.5 rounded-xl bg-[#17191D] px-3.5 py-2 text-[12px] font-medium text-white disabled:opacity-40"
          >
            {aiPlanning ? (
              <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden />
            ) : (
              <Sparkles className="h-3.5 w-3.5" aria-hidden />
            )}
            生成改剪预览
          </button>
          <div className="flex flex-wrap gap-1.5">
            {["去静音和长停顿", "改 9:16 竖屏+烧录字幕", "恢复完整原片"].map((preset) => (
              <button
                key={preset}
                type="button"
                disabled={!state.sourcePath || aiPlanning}
                onClick={() => {
                  setAiPrompt(preset);
                  void handlePlanAiEdit(preset);
                }}
                className="tactile-press rounded-full bg-paper-2 px-2.5 py-1 text-[11px] text-ink-2 hover:text-ink disabled:opacity-40"
              >
                {preset}
              </button>
            ))}
          </div>
        </div>

        {/* 受控剪辑 Diff 确认卡片 */}
        <AnimatePresence>
          {aiPreview && (
            <motion.div
              initial={{ opacity: 0, y: -6, scale: 0.98 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: -6, scale: 0.98 }}
              transition={TOP_DRAWER_TRANSITION}
              className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-paper-2 p-3"
            >
              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex items-center gap-2 text-[12.5px] font-semibold text-ink">
                  <span>受控改剪预览：{aiPreview.summary}</span>
                  <span className="rounded-full bg-white px-2 py-0.5 text-[10.5px] font-normal text-ink-3">
                    {aiPreview.usedFallback ? "确定性规则解析" : "模型规划"}
                  </span>
                </div>
                <div className="text-[11.5px] text-ink-2 tabular-nums-strict">
                  片段 {aiPreview.beforeSegmentCount} → {aiPreview.afterSegmentCount} 段 · 成片时长{" "}
                  {formatTimecode(aiPreview.beforeDurationSec)} →{" "}
                  {formatTimecode(aiPreview.afterDurationSec)} · 画幅 {aiPreview.afterRatio} · 字幕{" "}
                  {aiPreview.afterSubtitleMode}
                </div>
                {aiPreview.errors.length > 0 && (
                  <div className="text-[11px] text-cinnabar">{aiPreview.errors.join("；")}</div>
                )}
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setAiPreview(null)}
                  className="tactile-press rounded-xl bg-white px-3 py-1.5 text-[12px] text-ink-2 hover:text-ink"
                >
                  取消
                </button>
                <button
                  type="button"
                  disabled={aiPreview.actions.length === 0}
                  onClick={handleConfirmAiPreview}
                  className="tactile-press inline-flex items-center gap-1 rounded-xl bg-[#17191D] px-3.5 py-1.5 text-[12px] font-medium text-white disabled:opacity-40"
                >
                  <Check className="h-3.5 w-3.5" aria-hidden />
                  确认应用到时间线
                </button>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </section>

      {/* 主双栏工作区 */}
      <div className="flex flex-1 flex-col gap-4 lg:flex-row">
        {/* 左/中主区 */}
        <div className="flex min-w-0 flex-1 flex-col gap-4">
          {/* 1. 播放器 + 可视时间轨 */}
          <section className="tactile-card rounded-[22px] p-4">
            {!state.sourcePath ? (
              <div className="flex flex-col items-center justify-center gap-3 rounded-2xl bg-paper-2/85 px-6 py-12 text-center">
                <div className="grid h-12 w-12 place-items-center rounded-2xl bg-white shadow-sm">
                  <Film className="h-6 w-6 text-ink" aria-hidden />
                </div>
                <div className="space-y-1">
                  <h3 className="text-[15px] font-semibold text-ink">
                    导入一段视频开始智能粗剪与精修
                  </h3>
                  <p className="max-w-md text-[12.5px] leading-relaxed text-ink-3">
                    离线自动检测静音气口与镜头切点，支持台词对齐与非破坏性片段微调，一键导出 MP4 / 多画幅与 .otio / Premiere XML。
                  </p>
                </div>
                <div className="mt-1 flex flex-wrap justify-center gap-2.5">
                  <button
                    type="button"
                    onClick={handlePickLocalVideo}
                    className="tactile-press inline-flex items-center gap-1.5 rounded-2xl bg-[#17191D] px-4 py-2 text-[12.5px] font-medium text-white shadow-sm"
                  >
                    <Upload className="h-4 w-4" aria-hidden />
                    选择本地视频文件
                  </button>
                  {libraryVideos.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setLibraryOpen(true)}
                      className="tactile-press inline-flex items-center gap-1.5 rounded-2xl bg-white px-4 py-2 text-[12.5px] font-medium text-ink shadow-sm ring-1 ring-black/6"
                    >
                      <FolderOpen className="h-4 w-4" aria-hidden />
                      从成片库挑选（{libraryVideos.length}）
                    </button>
                  )}
                </div>
              </div>
            ) : (
              <div className="space-y-3">
                {/* 媒体信息头与警告 */}
                {state.probe && (
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11.5px] text-ink-2">
                    <span className="truncate font-medium text-ink" title={state.sourcePath}>
                      {state.probe.fileName}
                    </span>
                    <span className="font-mono tabular-nums-strict">
                      {state.probe.width ?? "?"}×{state.probe.height ?? "?"} ·{" "}
                      {state.probe.fps ? `${state.probe.fps.toFixed(1)}fps` : "未知帧率"} · 原长{" "}
                      {formatTimecode(state.probe.durationSec)}
                    </span>
                  </div>
                )}
                {state.probe && state.probe.warnings.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {state.probe.warnings.map((w) => (
                      <span
                        key={w.code}
                        title={w.remediation}
                        className="inline-flex items-center gap-1 rounded-full bg-amber-500/12 px-2.5 py-0.5 text-[11px] text-amber-800"
                      >
                        <AlertTriangle className="h-3 w-3" aria-hidden />
                        {w.message}
                      </span>
                    ))}
                  </div>
                )}

                {/* 视频预览窗 */}
                <div className="relative overflow-hidden rounded-2xl bg-[#121316]">
                  {state.sourceMissing ? (
                    <div className="flex h-56 flex-col items-center justify-center gap-2 text-white/80">
                      <AlertTriangle className="h-6 w-6 text-amber-400" aria-hidden />
                      <span className="text-[13px]">原视频文件已移动或不可访问，请重新定位文件</span>
                      <button
                        type="button"
                        onClick={handlePickLocalVideo}
                        className="tactile-press rounded-xl bg-white px-3 py-1.5 text-[12px] font-medium text-ink"
                      >
                        重新关联视频
                      </button>
                    </div>
                  ) : (
                    <video
                      ref={videoRef}
                      src={videoPreviewUrl}
                      controls
                      onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime)}
                      className="mx-auto max-h-[300px] w-full object-contain"
                    />
                  )}
                  {activeCueText && (
                    <div className="pointer-events-none absolute inset-x-4 bottom-11 flex justify-center">
                      <span className="rounded-lg bg-black/75 px-3 py-1 text-center text-[13px] text-white shadow">
                        {activeCueText}
                      </span>
                    </div>
                  )}
                </div>

                {/* 可视比例时间轨 + 播放头切分 */}
                <div className="space-y-2 rounded-2xl bg-paper-2 p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11.5px]">
                    <span className="font-mono text-ink tabular-nums-strict">
                      播放头 {formatTimecode(currentTime)} · 保留 {state.segments.length} 段（共{" "}
                      {formatTimecode(keptDurationSec)}）
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={handleSplitAtPlayhead}
                        className="tactile-press inline-flex items-center gap-1 rounded-xl bg-white px-2.5 py-1 text-[11.5px] font-medium text-ink shadow-sm"
                      >
                        <Scissors className="h-3.5 w-3.5" aria-hidden />
                        在播放头处切开
                      </button>
                      {state.segmentsCustomized && (
                        <button
                          type="button"
                          onClick={() =>
                            commitEditableChange((prev) => ({
                              ...prev,
                              segments: computeRetainedSegments(
                                prev.probe?.durationSec ?? 0,
                                prev.suggestions,
                                prev.acceptedSuggestionIds,
                              ),
                              segmentsCustomized: false,
                            }))
                          }
                          className="tactile-press inline-flex items-center gap-1 rounded-xl bg-white px-2.5 py-1 text-[11.5px] text-ink-2 hover:text-ink"
                        >
                          <RotateCcw className="h-3 w-3" aria-hidden />
                          重置为建议区间
                        </button>
                      )}
                    </div>
                  </div>

                  {/* 时间轴槽位条 */}
                  <div className="relative h-7 w-full overflow-hidden rounded-xl bg-black/8">
                    {state.segments.map((seg) => {
                      const leftPct = (seg.start / totalDur) * 100;
                      const widthPct = Math.max(((seg.end - seg.start) / totalDur) * 100, 0.8);
                      return (
                        <button
                          key={seg.id}
                          type="button"
                          onClick={() => seekVideoTo(seg.start)}
                          title={`${seg.label} (${formatTimecode(seg.start)} - ${formatTimecode(seg.end)})`}
                          style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
                          className="absolute top-1 bottom-1 rounded-md bg-[#17191D] transition hover:bg-[#FF7545]"
                        />
                      );
                    })}
                    {/* 播放头竖线 */}
                    <div
                      aria-hidden
                      style={{ left: `${Math.min(100, (currentTime / totalDur) * 100)}%` }}
                      className="pointer-events-none absolute top-0 bottom-0 w-[2px] bg-[#FF7545]"
                    />
                  </div>
                </div>
              </div>
            )}
          </section>

          {/* 2. 双模式编辑区：建议与台词 / 片段时间线 */}
          <section className="tactile-card flex min-h-[340px] flex-1 flex-col rounded-[22px] p-4">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div className="relative inline-grid grid-cols-2 gap-1 rounded-2xl bg-paper-2 p-1">
                {(
                  [
                    { key: "review", label: `台词与建议 (${state.suggestions.length})` },
                    { key: "timeline", label: `片段时间线 (${state.segments.length})` },
                  ] as const
                ).map((tab) => {
                  const activeTab = centerTab === tab.key;
                  return (
                    <button
                      key={tab.key}
                      type="button"
                      onClick={() => setCenterTab(tab.key)}
                      className={`tactile-press relative z-10 rounded-xl px-3 py-1.5 text-[12px] font-medium tabular-nums-strict transition-colors ${
                        activeTab ? "text-white" : "text-ink-2 hover:text-ink"
                      }`}
                    >
                      {activeTab && (
                        <motion.span
                          layoutId="autocut-editor-tab"
                          transition={TACTILE_SPRING}
                          aria-hidden="true"
                          className="pointer-events-none absolute inset-0 -z-10 rounded-xl bg-[#17191D] shadow-sm"
                        />
                      )}
                      {tab.label}
                    </button>
                  );
                })}
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => void handleImportSubtitle()}
                  className="tactile-press inline-flex items-center gap-1 rounded-xl bg-paper-2 px-2.5 py-1.5 text-[11.5px] font-medium text-ink-2 hover:text-ink"
                >
                  <Captions className="h-3.5 w-3.5" aria-hidden />
                  导入 .srt/.vtt
                </button>
                <button
                  type="button"
                  disabled={!state.sourcePath || transcribing || !capabilities?.speechConfigured}
                  title={
                    capabilities?.speechConfigured
                      ? `使用 ${capabilities.speechModel || "模型中心语音服务"}转写台词`
                      : "未在模型中心配置语音服务，可先手动导入 .srt/.vtt"
                  }
                  onClick={() => void handleTranscribe()}
                  className="tactile-press inline-flex items-center gap-1 rounded-xl bg-paper-2 px-2.5 py-1.5 text-[11.5px] font-medium text-ink-2 hover:text-ink disabled:opacity-45"
                >
                  {transcribing ? (
                    <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden />
                  ) : (
                    <Sparkles className="h-3.5 w-3.5" aria-hidden />
                  )}
                  {capabilities?.speechConfigured ? "AI 语音转写" : "未配转写服务"}
                </button>
                <button
                  type="button"
                  disabled={state.suggestions.length === 0 || jevReviewing || !capabilities?.jevEnabled}
                  title={
                    capabilities?.jevEnabled
                      ? "调用 JEV 结构化复核静音/台词裁切安全度"
                      : "未启用 JEV 复核"
                  }
                  onClick={() => void handleJevReview()}
                  className="tactile-press inline-flex items-center gap-1 rounded-xl bg-paper-2 px-2.5 py-1.5 text-[11.5px] font-medium text-ink-2 hover:text-ink disabled:opacity-45"
                >
                  {jevReviewing ? (
                    <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden />
                  ) : (
                    <Wand2 className="h-3.5 w-3.5" aria-hidden />
                  )}
                  JEV 复核
                </button>
              </div>
            </div>

            {centerTab === "review" ? (
              <div className="grid flex-1 gap-4 md:grid-cols-2">
                {/* 左侧：剪辑建议审查列表 */}
                <div className="flex min-h-[260px] flex-col rounded-2xl bg-paper-2/75 p-3">
                  <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
                    <div className="relative flex flex-wrap gap-1">
                      {(
                        [
                          { id: "all", label: "全部" },
                          { id: "remove_silence", label: "静音" },
                          { id: "shorten_pause", label: "长停顿" },
                          { id: "scene_cut", label: "镜头切点" },
                        ] as const
                      ).map((f) => {
                        const activeF = sugFilter === f.id;
                        return (
                          <button
                            key={f.id}
                            type="button"
                            onClick={() => setSugFilter(f.id)}
                            className={`tactile-press relative z-10 rounded-full px-2.5 py-1 text-[11px] font-medium transition-colors ${
                              activeF ? "text-white" : "text-ink-2 hover:text-ink"
                            }`}
                          >
                            {activeF && (
                              <motion.span
                                layoutId="autocut-sug-filter"
                                transition={TACTILE_SPRING}
                                aria-hidden="true"
                                className="pointer-events-none absolute inset-0 -z-10 rounded-full bg-[#17191D]"
                              />
                            )}
                            {f.label}
                          </button>
                        );
                      })}
                    </div>
                    <div className="flex items-center gap-1.5 text-[11px]">
                      <button
                        type="button"
                        disabled={state.suggestions.length === 0}
                        onClick={acceptAllSilences}
                        className="tactile-press rounded-lg bg-white px-2 py-1 font-medium text-ink shadow-sm disabled:opacity-40"
                      >
                        全采纳静音
                      </button>
                      <button
                        type="button"
                        disabled={state.acceptedSuggestionIds.length === 0}
                        onClick={rejectAllSuggestions}
                        className="tactile-press rounded-lg bg-white px-2 py-1 text-ink-2 hover:text-ink disabled:opacity-40"
                      >
                        全取消
                      </button>
                    </div>
                  </div>

                  <div className="max-h-72 flex-1 space-y-2 overflow-y-auto pr-1">
                    {filteredSuggestions.length === 0 ? (
                      <div className="py-10 text-center text-[12px] text-ink-3">
                        {state.sourcePath
                          ? "当前筛选下暂无剪辑建议"
                          : "导入视频分析后将在这里列出可审查的静音/切点建议"}
                      </div>
                    ) : (
                      filteredSuggestions.map((s) => {
                        const accepted = state.acceptedSuggestionIds.includes(s.id);
                        return (
                          <div
                            key={s.id}
                            className={`flex items-center justify-between gap-2 rounded-xl bg-white p-2.5 shadow-[0_1px_2px_rgba(17,19,24,0.04)] ${
                              accepted ? "ring-1 ring-[#17191D]/20" : ""
                            }`}
                          >
                            <div className="min-w-0 flex-1 space-y-0.5">
                              <div className="flex items-center gap-1.5 text-[11.5px]">
                                <span className="font-mono font-medium text-ink tabular-nums-strict">
                                  {formatTimecode(s.start)}–{formatTimecode(s.end)}
                                </span>
                                <span className="rounded-full bg-paper-2 px-1.5 py-0.5 text-[10px] text-ink-3 tabular-nums-strict">
                                  {Math.round(s.confidence * 100)}%
                                </span>
                                {s.needsReview && (
                                  <span className="rounded-full bg-amber-500/12 px-1.5 py-0.5 text-[10px] text-amber-800">
                                    建议复核
                                  </span>
                                )}
                              </div>
                              <div className="truncate text-[11.5px] text-ink-2" title={s.reason}>
                                {s.reason}
                              </div>
                            </div>
                            <div className="flex shrink-0 items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => auditionRange(s.start, s.end)}
                                title="试听前后 0.5 秒"
                                className="tactile-press rounded-lg bg-paper-2 p-1.5 text-ink-2 hover:text-ink"
                              >
                                <Play className="h-3.5 w-3.5" aria-hidden />
                              </button>
                              <button
                                type="button"
                                onClick={() => toggleSuggestion(s.id)}
                                className={`tactile-press rounded-lg px-2.5 py-1 text-[11px] font-medium transition ${
                                  accepted
                                    ? "bg-[#17191D] text-white"
                                    : "bg-paper-2 text-ink-2 hover:text-ink"
                                }`}
                              >
                                {accepted ? "已采纳" : "保留"}
                              </button>
                            </div>
                          </div>
                        );
                      })
                    )}
                  </div>
                </div>

                {/* 右侧：台词文本与说话人标注 */}
                <div className="flex min-h-[260px] flex-col rounded-2xl bg-paper-2/75 p-3">
                  <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 text-[12px] font-medium text-ink">
                      <Users className="h-3.5 w-3.5 text-ink-2" aria-hidden />
                      <span>台词字幕（成片同步映射 {outputCues.length} 条）</span>
                    </div>
                    {state.transcript.length > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          commitEditableChange((prev) => ({
                            ...prev,
                            transcript: assignHeuristicSpeakersByPause(prev.transcript),
                          }));
                          setNoticeBrief("已按对话停顿切分标注说话人（非声纹识别，可随时改名）");
                        }}
                        className="tactile-press rounded-lg bg-white px-2 py-1 text-[11px] text-ink-2 hover:text-ink"
                      >
                        按停顿分说话人
                      </button>
                    )}
                  </div>

                  {speakers.length > 0 && (
                    <div className="mb-2 flex flex-wrap items-center gap-1.5 text-[11px]">
                      <button
                        type="button"
                        onClick={() => setSpeakerFilter("all")}
                        className={`tactile-press rounded-full px-2 py-0.5 ${
                          speakerFilter === "all"
                            ? "bg-[#17191D] text-white"
                            : "bg-white text-ink-2"
                        }`}
                      >
                        全部说话人
                      </button>
                      {speakers.map((sp) => (
                        <button
                          key={sp}
                          type="button"
                          onClick={() => {
                            setSpeakerFilter(sp);
                            setSpeakerTarget(sp);
                          }}
                          className={`tactile-press rounded-full px-2 py-0.5 ${
                            speakerFilter === sp
                              ? "bg-[#17191D] text-white"
                              : "bg-white text-ink-2"
                          }`}
                        >
                          {sp}
                        </button>
                      ))}
                      {speakerTarget && (
                        <div className="ml-auto flex items-center gap-1">
                          <input
                            type="text"
                            value={speakerInput}
                            onChange={(e) => setSpeakerInput(e.target.value)}
                            placeholder={`把 ${speakerTarget} 改为...`}
                            className="tactile-input w-28 rounded-lg bg-white px-2 py-0.5 text-[11px]"
                          />
                          <button
                            type="button"
                            onClick={() => {
                              if (!speakerInput.trim()) return;
                              commitEditableChange((prev) => ({
                                ...prev,
                                transcript: renameTranscriptSpeaker(
                                  prev.transcript,
                                  speakerTarget,
                                  speakerInput.trim(),
                                ),
                              }));
                              setSpeakerFilter("all");
                              setSpeakerTarget("");
                              setSpeakerInput("");
                            }}
                            className="tactile-press rounded-lg bg-[#17191D] px-2 py-0.5 text-white"
                          >
                            改名
                          </button>
                        </div>
                      )}
                    </div>
                  )}

                  <div className="max-h-72 flex-1 space-y-1.5 overflow-y-auto pr-1">
                    {filteredTranscript.length === 0 ? (
                      <div className="py-10 text-center text-[12px] text-ink-3">
                        暂无台词字幕，可点右上角「导入 .srt/.vtt」或「AI 语音转写」
                      </div>
                    ) : (
                      filteredTranscript.map((cue) => (
                        <div
                          key={cue.id}
                          className="flex items-start justify-between gap-2 rounded-xl bg-white px-2.5 py-2 text-[11.5px] shadow-[0_1px_2px_rgba(17,19,24,0.04)]"
                        >
                          <button
                            type="button"
                            onClick={() => seekVideoTo(cue.start)}
                            className="tactile-press shrink-0 rounded-md bg-paper-2 px-1.5 py-0.5 font-mono text-[10.5px] text-ink-2 hover:text-ink tabular-nums-strict"
                          >
                            {formatTimecode(cue.start)}
                          </button>
                          <div className="min-w-0 flex-1 leading-relaxed text-ink">
                            {cue.speaker && (
                              <span className="mr-1.5 rounded bg-paper-2 px-1.5 py-0.5 text-[10px] font-medium text-ink-2">
                                {cue.speaker}
                              </span>
                            )}
                            {cue.text}
                          </div>
                          {speakers.length > 0 && (
                            <select
                              aria-label="调整说话人"
                              value={cue.speaker || ""}
                              onChange={(e) => {
                                const val = e.target.value;
                                commitEditableChange((prev) => ({
                                  ...prev,
                                  transcript: setCueSpeaker(prev.transcript, cue.id, val),
                                }));
                              }}
                              className="rounded-lg bg-paper-2 px-1.5 py-0.5 text-[10.5px] text-ink-2"
                            >
                              <option value="">未标注</option>
                              {speakers.map((sp) => (
                                <option key={sp} value={sp}>
                                  {sp}
                                </option>
                              ))}
                            </select>
                          )}
                        </div>
                      ))
                    )}
                  </div>
                </div>
              </div>
            ) : (
              /* Tab 2: 保留片段精剪时间线 */
              <div className="flex-1 space-y-2 overflow-y-auto">
                {state.segments.length === 0 ? (
                  <div className="rounded-2xl bg-paper-2 py-12 text-center text-[12.5px] text-ink-3">
                    暂无保留片段，请先导入视频并运行分析
                  </div>
                ) : (
                  state.segments.map((seg, idx) => (
                    <div
                      key={seg.id}
                      className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-paper-2 px-3.5 py-2.5"
                    >
                      <div className="flex items-center gap-2.5">
                        <span className="grid h-6 w-6 place-items-center rounded-lg bg-[#17191D] font-mono text-[11px] font-semibold text-white tabular-nums-strict">
                          {idx + 1}
                        </span>
                        <span className="text-[12.5px] font-medium text-ink">{seg.label}</span>
                        <span className="rounded-full bg-white px-2 py-0.5 font-mono text-[11px] text-ink-3 tabular-nums-strict">
                          {Math.max(0, seg.end - seg.start).toFixed(2)}s
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        <label className="inline-flex items-center gap-1 text-[11px] text-ink-3">
                          入点
                          <input
                            type="number"
                            step="0.1"
                            min="0"
                            max={Math.max(0, seg.end - 0.1)}
                            value={Number(seg.start.toFixed(2))}
                            onChange={(e) => {
                              const nextStart = Math.max(0, Number(e.target.value));
                              if (!Number.isFinite(nextStart) || nextStart >= seg.end - 0.05) return;
                              commitEditableChange((prev) => ({
                                ...prev,
                                segmentsCustomized: true,
                                segments: prev.segments.map((item) =>
                                  item.id === seg.id ? { ...item, start: nextStart } : item,
                                ),
                              }));
                            }}
                            className="tactile-input w-20 rounded-xl bg-white px-2 py-1 font-mono text-[11.5px] text-ink tabular-nums-strict"
                          />
                        </label>
                        <label className="inline-flex items-center gap-1 text-[11px] text-ink-3">
                          出点
                          <input
                            type="number"
                            step="0.1"
                            min={seg.start + 0.1}
                            max={state.probe?.durationSec || 99999}
                            value={Number(seg.end.toFixed(2))}
                            onChange={(e) => {
                              const cap = state.probe?.durationSec || 99999;
                              const nextEnd = Math.min(cap, Number(e.target.value));
                              if (!Number.isFinite(nextEnd) || nextEnd <= seg.start + 0.05) return;
                              commitEditableChange((prev) => ({
                                ...prev,
                                segmentsCustomized: true,
                                segments: prev.segments.map((item) =>
                                  item.id === seg.id ? { ...item, end: nextEnd } : item,
                                ),
                              }));
                            }}
                            className="tactile-input w-20 rounded-xl bg-white px-2 py-1 font-mono text-[11.5px] text-ink tabular-nums-strict"
                          />
                        </label>
                        <button
                          type="button"
                          onClick={() => auditionRange(seg.start, seg.end)}
                          className="tactile-press rounded-xl bg-white px-2.5 py-1 text-[11.5px] font-medium text-ink shadow-sm"
                        >
                          试看
                        </button>
                        <button
                          type="button"
                          disabled={state.segments.length <= 1}
                          onClick={() =>
                            commitEditableChange((prev) => ({
                              ...prev,
                              segmentsCustomized: true,
                              segments: prev.segments.filter((item) => item.id !== seg.id),
                            }))
                          }
                          title={state.segments.length <= 1 ? "至少保留 1 段" : "移除该片段"}
                          className="tactile-press rounded-xl bg-white p-1.5 text-ink-3 hover:text-cinnabar disabled:opacity-35"
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden />
                        </button>
                      </div>
                    </div>
                  ))
                )}
              </div>
            )}
          </section>
        </div>

        {/* 右侧 sticky 质检与导出面板 */}
        <AutoCutInspectorPanel
          state={state}
          capabilities={capabilities}
          qualityIssues={qualityIssues}
          keptDurationSec={keptDurationSec}
          rendering={rendering}
          renderProgressPct={renderProgressPct}
          batchRendering={batchRendering}
          batchResult={batchResult}
          nleExporting={nleExporting}
          nleResult={nleResult}
          analyzing={analyzing}
          onChangeRatio={(ratio: AutoCutExportRatio) =>
            commitEditableChange((prev) => ({ ...prev, ratio }))
          }
          onChangeSubtitleMode={(subtitleMode: AutoCutSubtitleMode) =>
            commitEditableChange((prev) => ({ ...prev, subtitleMode }))
          }
          onUpdateParams={(patch: Partial<AutoCutAnalyzeParams>) =>
            setState((prev) => ({ ...prev, params: { ...prev.params, ...patch } }))
          }
          onReanalyze={() => void runProbeAndAnalyze(state.sourcePath, state.title, true)}
          onRenderSingle={() => void handleRenderSingle()}
          onCancelRender={() => void handleCancelRender()}
          onBatchRender={(ratios) => void handleBatchRender(ratios)}
          onExportNle={(format) => void handleExportNle(format)}
          onRevealFile={(path) => void revealAutoCutOutput(path).catch((err) => setErrorMsg(String(err)))}
          onJumpToTime={seekVideoTo}
          onSendToBrowser={
            onSendToBrowser
              ? (path) => {
                  onSendToBrowser({
                    title: state.title || "视频成片",
                    body: state.transcript
                      .slice(0, 6)
                      .map((c) => c.text)
                      .join("\n"),
                    files: [path],
                    targetUrl: "https://creator.xiaohongshu.com/publish/publish",
                    goal: "将剪辑好的成片视频填入创作平台发布页（上传后待人工核对发布）",
                    autoRun: false,
                    sourceLabel: `视频剪辑 · ${state.title}`,
                    openTab: "agent",
                  });
                }
              : undefined
          }
        />
      </div>
    </div>
  );
}
