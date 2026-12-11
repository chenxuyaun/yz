/**
 * 云章「智能视频剪辑台（NLE v2）」—— 对标剪映 / OpenCut 桌面架构。
 *
 * 布局结构：
 * - 顶栏（48px）：工程名、工程列表、保存、导出成片 MP4（带进度与取消）
 * - 上半屏三栏：左（素材箱 / AI 导演 / Descript 逐字文稿） | 中（实时多轨合成监视器） | 右（选中属性 / 转场 / 字幕预设）
 * - 下半屏全宽：4 轨交互时间线（T1 风格字幕 / V1 视频图片混剪 / A1 口播 / A2 配乐 + 磁吸 + 缩放 + 裁剪手柄 + 播放头擦洗）
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  Download,
  History,
  LoaderCircle,
  Plus,
  Save,
  Scissors,
  ShieldCheck,
  X,
} from "lucide-react";
import {
  computeRetainedSegments,
  mapCuesToOutputTimeline,
  parseSubtitleText,
} from "../core/video/autocut-engine";
import type { VideoEntry } from "../lib/api-video";
import { useCloseProtection } from "../saios/close-protection";
import {
  analyzeAutoCutMedia,
  cancelAutoCutRender,
  listLibraryVideoFiles,
  pickAutoCutSubtitleFile,
  pollAutoCutProgress,
  revealAutoCutOutput,
  transcribeAutoCutMedia,
} from "./autocut/autocut-api";
import type { BrowserHandoffPayload } from "./browser/browser-types";
import { NleInspectorPanel } from "./nle/NleInspectorPanel";
import {
  NleMediaBinPanel,
  type DirectorSubMode,
  type MediaBinTab,
} from "./nle/NleMediaBinPanel";
import { NleMonitorPlayer } from "./nle/NleMonitorPlayer";
import { NleMultiTrackTimeline } from "./nle/NleMultiTrackTimeline";
import { NleReviewDrawer } from "./nle/NleReviewDrawer";
import {
  batchRenderNleRatios,
  exportNleTimelinePackage,
  runNleDirectorCritic,
  type NleBatchRatioItem,
  type NleCriticReport,
} from "./nle/nle-critic";
import { runAiDirectorTurn } from "./nle/nle-director-tools";
import {
  allowNleMediaFiles,
  extractNleAudioPeaks,
  generateNleBgmPreset,
  importNleMediaFile,
  listNleProjects,
  loadNleProjectById,
  narrateNleTts,
  pickNleMediaFiles,
  planAiDirectorAssembly,
  renderNleProject,
  saveNleProject,
  type AiDirectorPlanPreview,
} from "./nle/nle-api";
import {
  alignVideoTrackToVoiceoverPacing,
  planFullAutoVideoScript,
  produceFullAutoNleProject,
  type AutoProducePlan,
  type AutoProduceProgress,
  type AutoProduceVisualMode,
} from "./nle/nle-auto-producer";
import {
  appendAssetToState,
  applyNleSnapshot,
  computeTotalProjectDuration,
  computeV1TimelineLayout,
  createEmptyNleProject,
  createTextOverlayClip,
  duplicateSelectionInProject,
  extractAudioFromVideoClip,
  makeNleId,
  pushNleHistory,
  reorderVideoClips,
  rippleDeleteTimelineRange,
  rippleDeleteV1Clip,
  splitAudioClipAtTimelineTime,
  splitOverlayClipAtTimelineTime,
  splitSubtitleCueAtTimelineTime,
  splitV1ClipAtTimelineTime,
  takeNleSnapshot,
} from "./nle/nle-engine";
import type {
  NleAudioClip,
  NleAudioGenPreset,
  NleDirectorChatMessage,
  NleDirectorContextAnchor,
  NleHealthFinding,
  NleHistoryStack,
  NleMediaAsset,
  NleProjectState,
  NleSelection,
  NleSubtitleCue,
  NleTextOverlayStyle,
  NleVideoClip,
} from "./nle/nle-types";
import { TOP_DRAWER_TRANSITION } from "./utils/tactile-motion";

interface Props {
  active?: boolean;
  incomingProjectId?: { id: string; nonce: string } | null;
  incomingVideoPath?: { path: string; title?: string; nonce: string } | null;
  incomingNleProject?: { project: NleProjectState; nonce: string } | null;
  onProjectsChanged?: () => void;
  onSendToBrowser?: (handoff: Omit<BrowserHandoffPayload, "nonce">) => void;
}

export function LiveAutoCutPage({
  active = true,
  incomingProjectId,
  incomingVideoPath,
  incomingNleProject,
  onProjectsChanged,
  onSendToBrowser,
}: Props) {
  const [state, setState] = useState<NleProjectState>(() => createEmptyNleProject());
  const [history, setHistory] = useState<NleHistoryStack>({ past: [], future: [] });
  const [dirty, setDirty] = useState(false);

  const [savedProjects, setSavedProjects] = useState<NleProjectState[]>([]);
  const [libraryVideos, setLibraryVideos] = useState<VideoEntry[]>([]);
  const [projectsOpen, setProjectsOpen] = useState(false);

  const [binTab, setBinTab] = useState<MediaBinTab>("assets");
  const [directorMode, setDirectorMode] = useState<DirectorSubMode>("director_chat");
  const [directorChatMessages, setDirectorChatMessages] = useState<NleDirectorChatMessage[]>([]);
  const [directorAnchors, setDirectorAnchors] = useState<NleDirectorContextAnchor[]>([]);
  const [directorChatBusy, setDirectorChatBusy] = useState(false);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [criticBusy, setCriticBusy] = useState(false);
  const [criticReport, setCriticReport] = useState<NleCriticReport | null>(null);
  const [batchBusy, setBatchBusy] = useState(false);
  const [batchProgressText, setBatchProgressText] = useState("");
  const [batchResults, setBatchResults] = useState<NleBatchRatioItem[]>([]);
  const [selection, setSelection] = useState<NleSelection>(null);
  const [snapEnabled, setSnapEnabled] = useState(true);
  const [currentTime, setCurrentTime] = useState(0);
  const [playing, setPlaying] = useState(false);

  const [importingMedia, setImportingMedia] = useState(false);
  const [bgmGenerating, setBgmGenerating] = useState(false);
  const [directorPrompt, setDirectorPrompt] = useState("");
  const [directorPlanning, setDirectorPlanning] = useState(false);
  const [directorPreview, setDirectorPreview] = useState<AiDirectorPlanPreview | null>(null);
  const [autoProducePlanning, setAutoProducePlanning] = useState(false);
  const [autoProduceBusy, setAutoProduceBusy] = useState(false);
  const [autoProduceProgress, setAutoProduceProgress] = useState<AutoProduceProgress | null>(null);
  const [autoProducePlan, setAutoProducePlan] = useState<AutoProducePlan | null>(null);
  const [silencingBusy, setSilencingBusy] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [narrating, setNarrating] = useState(false);
  const [saving, setSaving] = useState(false);
  const [rendering, setRendering] = useState(false);
  const [renderPct, setRenderPct] = useState<number | null>(null);

  const [notice, setNotice] = useState("");
  const [errorMsg, setErrorMsg] = useState("");

  const renderIdRef = useRef<string | null>(null);
  const autoProduceAbortRef = useRef<AbortController | null>(null);
  const lastIncomingProjectRef = useRef("");
  const lastIncomingVideoRef = useRef("");
  const lastIncomingNleRef = useRef("");
  const lastRafTsRef = useRef(0);
  const rafIdRef = useRef(0);
  const stateRef = useRef(state);
  useEffect(() => {
    stateRef.current = state;
  }, [state]);

  const totalDuration = useMemo(() => computeTotalProjectDuration(state), [state]);

  const commitChange = useCallback(
    (updater: (prev: NleProjectState) => NleProjectState) => {
      setState((prev) => {
        setHistory((h) => pushNleHistory(h, prev));
        return updater(prev);
      });
      setDirty(true);
    },
    [],
  );

  // 拖动预览不刷爆撤销栈：由 onBeginDragHistory 在 pointerDown 时记一次快照
  const previewChange = useCallback(
    (updater: (prev: NleProjectState) => NleProjectState) => {
      setState((prev) => updater(prev));
      setDirty(true);
    },
    [],
  );

  const beginDragHistory = useCallback(() => {
    setHistory((h) => pushNleHistory(h, stateRef.current));
  }, []);

  // 60fps requestAnimationFrame 播放循环
  useEffect(() => {
    if (!playing) return;
    lastRafTsRef.current = performance.now();
    const tick = (now: number) => {
      const dt = Math.min(0.1, (now - lastRafTsRef.current) / 1000);
      lastRafTsRef.current = now;
      setCurrentTime((prev) => {
        const next = prev + dt;
        if (next >= totalDuration && totalDuration > 0) {
          setPlaying(false);
          return totalDuration;
        }
        return next;
      });
      rafIdRef.current = window.requestAnimationFrame(tick);
    };
    rafIdRef.current = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafIdRef.current);
  }, [playing, totalDuration]);

  // 刷新工程列表与成片库
  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    void (async () => {
      const [projects, videos] = await Promise.all([
        listNleProjects().catch(() => []),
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
    if (current.assets.length === 0 && current.videoTrack.length === 0) {
      setNotice("请先导入素材再保存工程");
      return true;
    }
    setSaving(true);
    try {
      const { savedState, projects } = await saveNleProject(current);
      setState(savedState);
      setSavedProjects(projects);
      setDirty(false);
      setErrorMsg("");
      setNotice(`已保存多轨工程「${savedState.title}」`);
      onProjectsChanged?.();
      return true;
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
      return false;
    } finally {
      setSaving(false);
    }
  }, [onProjectsChanged]);

  // 关窗保护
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

  const handleUndo = useCallback(() => {
    setHistory((h) => {
      if (h.past.length === 0) return h;
      const snap = h.past[h.past.length - 1];
      setState((prev) => applyNleSnapshot(prev, snap));
      setDirty(true);
      return {
        past: h.past.slice(0, -1),
        future: [takeNleSnapshot(stateRef.current), ...h.future].slice(0, 35),
      };
    });
  }, []);

  const handleRedo = useCallback(() => {
    setHistory((h) => {
      if (h.future.length === 0) return h;
      const snap = h.future[0];
      setState((prev) => applyNleSnapshot(prev, snap));
      setDirty(true);
      return {
        past: [...h.past, takeNleSnapshot(stateRef.current)].slice(-35),
        future: h.future.slice(1),
      };
    });
  }, []);

  const handleSplitAtPlayhead = useCallback(() => {
    const cur = stateRef.current;
    const selKind = selection?.kind;
    if (selKind === "overlay") {
      const nextOv = splitOverlayClipAtTimelineTime(cur.overlayTrack ?? [], currentTime);
      if (nextOv) {
        commitChange((prev) => ({ ...prev, overlayTrack: nextOv }));
        setNotice("已在播放头位置切开 V2 叠加/花字");
        return;
      }
    } else if (selKind === "voiceover") {
      const nextVo = splitAudioClipAtTimelineTime(cur.voiceoverTrack, currentTime);
      if (nextVo) {
        commitChange((prev) => ({ ...prev, voiceoverTrack: nextVo }));
        setNotice("已在播放头位置切开 A1 口播片段");
        return;
      }
    } else if (selKind === "bgm") {
      const nextBgm = splitAudioClipAtTimelineTime(cur.bgmTrack, currentTime);
      if (nextBgm) {
        commitChange((prev) => ({ ...prev, bgmTrack: nextBgm }));
        setNotice("已在播放头位置切开 A2 配乐/音效");
        return;
      }
    } else if (selKind === "subtitle") {
      const nextSub = splitSubtitleCueAtTimelineTime(cur.subtitleTrack, currentTime);
      if (nextSub) {
        commitChange((prev) => ({ ...prev, subtitleTrack: nextSub }));
        setNotice("已在播放头位置切开 T1 字幕");
        return;
      }
    }
    // 默认切分 V1；若 V1 不在命中点则顺次尝试 A1 / T1 / V2 / A2
    const nextV1 = splitV1ClipAtTimelineTime(cur.videoTrack, currentTime);
    if (nextV1) {
      commitChange((prev) => ({ ...prev, videoTrack: nextV1 }));
      setNotice("已在播放头位置切开 V1 画面片段");
      return;
    }
    const nextVoFallback = splitAudioClipAtTimelineTime(cur.voiceoverTrack, currentTime);
    if (nextVoFallback) {
      commitChange((prev) => ({ ...prev, voiceoverTrack: nextVoFallback }));
      setNotice("已在播放头位置切开 A1 口播片段");
      return;
    }
    const nextSubFallback = splitSubtitleCueAtTimelineTime(cur.subtitleTrack, currentTime);
    if (nextSubFallback) {
      commitChange((prev) => ({ ...prev, subtitleTrack: nextSubFallback }));
      setNotice("已在播放头位置切开 T1 字幕");
      return;
    }
    setNotice("播放头不在可切分片段内部或太靠近片段边缘");
  }, [commitChange, currentTime, selection]);

  const handleDuplicateSelected = useCallback(() => {
    const res = duplicateSelectionInProject(stateRef.current, selection);
    if (!res) return;
    commitChange(() => res.nextState);
    setSelection(res.nextSelection);
    setNotice("已克隆复制选中片段并紧接原片段后方放置");
  }, [commitChange, selection]);

  const handleExtractAudioFromVideo = useCallback(
    (videoClipId: string) => {
      const next = extractAudioFromVideoClip(stateRef.current, videoClipId);
      if (!next) {
        setNotice("该片段为无声视频或图片，无法提取音轨");
        return;
      }
      commitChange(() => next);
      setNotice("已提取视频原声到 A1 口播轨并静音原画面");
    },
    [commitChange],
  );

  const handleAddTextOverlay = useCallback(
    (style: NleTextOverlayStyle) => {
      const clip = createTextOverlayClip(style, currentTime, 3.5);
      commitChange((prev) => ({
        ...prev,
        overlayTrack: [...(prev.overlayTrack ?? []), clip],
      }));
      setSelection({ kind: "overlay", id: clip.id });
      setNotice(`已添加文字花字「${clip.label}」到 V2（可直接在监视器拖放位置）`);
    },
    [commitChange, currentTime],
  );

  const handleDeleteSelected = useCallback(() => {
    if (!selection) return;
    if (selection.kind === "video") {
      commitChange((prev) => rippleDeleteV1Clip(prev, selection.id));
      setSelection(null);
    } else if (selection.kind === "overlay") {
      commitChange((prev) => ({
        ...prev,
        overlayTrack: (prev.overlayTrack ?? []).filter((o) => o.id !== selection.id),
      }));
      setSelection(null);
    } else if (selection.kind === "voiceover") {
      commitChange((prev) => ({
        ...prev,
        voiceoverTrack: prev.voiceoverTrack.filter((c) => c.id !== selection.id),
      }));
      setSelection(null);
    } else if (selection.kind === "bgm") {
      commitChange((prev) => ({
        ...prev,
        bgmTrack: prev.bgmTrack.filter((c) => c.id !== selection.id),
      }));
      setSelection(null);
    } else if (selection.kind === "subtitle") {
      commitChange((prev) => ({
        ...prev,
        subtitleTrack: prev.subtitleTrack.filter((c) => c.id !== selection.id),
      }));
      setSelection(null);
    }
  }, [commitChange, selection]);

  // 键盘快捷键（Space / B / Delete / Ctrl+Z / Ctrl+Y）
  useEffect(() => {
    if (!active) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      if (e.code === "Space") {
        e.preventDefault();
        setPlaying((p) => !p);
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        setPlaying(false);
        const step = e.shiftKey ? 0.5 : 1 / Math.max(15, stateRef.current.fps || 30);
        setCurrentTime((t) => Math.max(0, Math.round((t - step) * 1000) / 1000));
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        setPlaying(false);
        const step = e.shiftKey ? 0.5 : 1 / Math.max(15, stateRef.current.fps || 30);
        const dur = computeTotalProjectDuration(stateRef.current);
        setCurrentTime((t) => Math.min(dur, Math.round((t + step) * 1000) / 1000));
      } else if (e.key === "b" || e.key === "B") {
        e.preventDefault();
        handleSplitAtPlayhead();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "d") {
        if (selection) {
          e.preventDefault();
          handleDuplicateSelected();
        }
      } else if (e.key === "Delete" || e.key === "Backspace") {
        if (selection) {
          e.preventDefault();
          handleDeleteSelected();
        }
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        if (e.shiftKey) handleRedo();
        else handleUndo();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") {
        e.preventDefault();
        handleRedo();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    active,
    handleDeleteSelected,
    handleDuplicateSelected,
    handleRedo,
    handleSplitAtPlayhead,
    handleUndo,
    selection,
  ]);

  const importPathsIntoBin = useCallback(
    async (paths: string[], autoAddToTimeline = false) => {
      if (paths.length === 0) return;
      setImportingMedia(true);
      setErrorMsg("");
      try {
        const assets = await Promise.all(paths.map((p) => importNleMediaFile(p)));
        commitChange((prev) => {
          let next = prev;
          for (const a of assets) {
            if (autoAddToTimeline || next.videoTrack.length === 0) {
              next = appendAssetToState(next, a);
            } else {
              const exists = next.assets.some((x) => x.sourcePath === a.sourcePath);
              next = {
                ...next,
                assets: exists ? next.assets : [...next.assets, a],
              };
            }
          }
          if (prev.title === "新多轨剪辑工程" && assets[0]) {
            next = { ...next, title: assets[0].name.replace(/\.[^.]+$/, "") };
          }
          return next;
        });
        setNotice(
          autoAddToTimeline
            ? `已导入 ${assets.length} 份素材并自动排入时间线`
            : `已导入 ${assets.length} 份素材到素材箱`,
        );
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : String(err));
      } finally {
        setImportingMedia(false);
      }
    },
    [commitChange],
  );

  // 外部打开工程恢复
  useEffect(() => {
    if (!incomingProjectId?.id) return;
    const key = `${incomingProjectId.id}:${incomingProjectId.nonce}`;
    if (lastIncomingProjectRef.current === key) return;
    lastIncomingProjectRef.current = key;
    const controller = new AbortController();
    void (async () => {
      try {
        const loaded = await loadNleProjectById(incomingProjectId.id);
        if (controller.signal.aborted || !loaded) return;
        setState(loaded);
        setHistory({ past: [], future: [] });
        setDirty(false);
        setSelection(null);
        setCurrentTime(0);
        setNotice(`已恢复剪辑工程「${loaded.title}」`);
      } catch (err) {
        if (!controller.signal.aborted) setErrorMsg(err instanceof Error ? err.message : String(err));
      }
    })();
    return () => controller.abort();
  }, [incomingProjectId]);

  // 外部送入视频
  useEffect(() => {
    if (!incomingVideoPath?.path) return;
    const key = `${incomingVideoPath.path}:${incomingVideoPath.nonce}`;
    if (lastIncomingVideoRef.current === key) return;
    lastIncomingVideoRef.current = key;
    void importPathsIntoBin([incomingVideoPath.path], true);
  }, [importPathsIntoBin, incomingVideoPath]);

  // 外部工作台（图文工坊 / 剧集）直接送入四轨工程
  useEffect(() => {
    if (!incomingNleProject?.project) return;
    const key = `${incomingNleProject.project.title}:${incomingNleProject.nonce}`;
    if (lastIncomingNleRef.current === key) return;
    lastIncomingNleRef.current = key;
    const nextProj = incomingNleProject.project;
    setPlaying(false);
    setCurrentTime(0);
    setSelection(null);
    setAutoProducePlan(null);
    setDirectorPreview(null);
    setAutoProduceProgress(null);
    setState(nextProj);
    setHistory({ past: [], future: [] });
    setDirty(true);
    setErrorMsg("");
    setNotice(
      `已载入「${nextProj.title}」（${nextProj.videoTrack.length} 镜画面 · ${nextProj.voiceoverTrack.length} 段口播 · ${nextProj.subtitleTrack.length} 条字幕）`,
    );

    const controller = new AbortController();
    void (async () => {
      const paths = [
        ...nextProj.assets.flatMap((a) => [a.sourcePath, ...a.thumbs]),
        ...nextProj.videoTrack.flatMap((v) => [v.sourcePath, ...v.thumbs]),
        ...nextProj.voiceoverTrack.map((v) => v.sourcePath),
        ...nextProj.bgmTrack.map((b) => b.sourcePath),
      ];
      await allowNleMediaFiles(paths);
      if (controller.signal.aborted) return;
      try {
        const { savedState, projects } = await saveNleProject(nextProj);
        if (controller.signal.aborted) return;
        setState(savedState);
        setSavedProjects(projects);
        setDirty(false);
        onProjectsChanged?.();
      } catch {
        // 保存失败时保持 dirty=true 提示用户手动保存
      }
    })();
    return () => controller.abort();
  }, [incomingNleProject, onProjectsChanged]);

  // 卸载时清理未完成的全自动任务
  useEffect(() => {
    return () => {
      autoProduceAbortRef.current?.abort();
    };
  }, []);

  const handlePickAndImport = async (kind: "all" | "video" | "image" | "audio") => {
    const picked = await pickNleMediaFiles(kind);
    if (picked.length > 0) {
      await importPathsIntoBin(picked, state.videoTrack.length === 0);
    }
  };

  const handleGenerateBgmPreset = async (preset: NleAudioGenPreset) => {
    if (bgmGenerating) return;
    setBgmGenerating(true);
    setErrorMsg("");
    try {
      const isSfx = preset.startsWith("sfx_");
      const targetDur = isSfx
        ? preset === "sfx_pop"
          ? 0.5
          : preset === "sfx_whoosh"
            ? 0.8
            : preset === "sfx_ding"
              ? 1.2
              : 1.4
        : Math.max(12, Math.min(90, Math.round(totalDuration || 24)));
      const res = await generateNleBgmPreset(preset, targetDur);
      const asset: NleMediaAsset = {
        id: makeNleId("asset"),
        name: res.label,
        sourcePath: res.sourcePath,
        mediaType: "audio",
        durationSec: res.durationSec,
        hasAudio: true,
        thumbs: [],
        waveformPeaks: res.waveformPeaks.length > 0 ? res.waveformPeaks : undefined,
        addedAt: Date.now(),
      };
      if (isSfx) {
        const sfxClip: NleAudioClip = {
          id: makeNleId("sfx"),
          assetId: asset.id,
          sourcePath: asset.sourcePath,
          label: asset.name,
          timelineStart: Math.round(currentTime * 1000) / 1000,
          sourceStart: 0,
          sourceEnd: Math.max(0.3, res.durationSec),
          sourceDuration: Math.max(0.3, res.durationSec),
          volume: 0.78,
          fadeIn: 0.02,
          fadeOut: 0.08,
          duckOnSpeech: false,
          ...(asset.waveformPeaks ? { waveformPeaks: asset.waveformPeaks } : {}),
        };
        commitChange((prev) => ({
          ...prev,
          assets: prev.assets.some((a) => a.sourcePath === asset.sourcePath)
            ? prev.assets
            : [...prev.assets, asset],
          bgmTrack: [...prev.bgmTrack, sfxClip],
        }));
        setSelection({ kind: "bgm", id: sfxClip.id });
        setNotice(`已合成短音效「${res.label}」并插入 A2 播放头位置`);
      } else {
        commitChange((prev) => appendAssetToState(prev, asset, "bgm"));
        setNotice(`已合成氛围配乐「${res.label}」并挂入 A2 轨道（已开启人声自动闪避）`);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBgmGenerating(false);
    }
  };

  const handleRunDirector = async (preset?: string) => {
    const prompt = (preset ?? directorPrompt).trim();
    if (!prompt) {
      setErrorMsg("请先输入你的剪辑目标");
      return;
    }
    setDirectorPlanning(true);
    setErrorMsg("");
    try {
      const preview = await planAiDirectorAssembly(prompt, state);
      setDirectorPreview(preview);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setDirectorPlanning(false);
    }
  };

  const handleApplyDirectorPreview = () => {
    if (!directorPreview || directorPreview.clips.length === 0) return;
    commitChange((prev) => ({
      ...prev,
      ratio: directorPreview.targetRatio,
      subtitlePreset: directorPreview.targetPreset,
      videoTrack: directorPreview.clips,
    }));
    setDirectorPreview(null);
    setCurrentTime(0);
    setNotice(`AI 导演已编排 ${directorPreview.clips.length} 段镜头写入主轨 V1`);
  };

  const handleAddAnchorToDirector = useCallback((anchor: NleDirectorContextAnchor) => {
    setDirectorAnchors((prev) => {
      const exists = prev.some(
        (p) =>
          p.kind === anchor.kind &&
          p.targetId === anchor.targetId &&
          Math.abs(p.startSec - anchor.startSec) < 0.05,
      );
      return exists ? prev : [...prev.slice(-3), anchor];
    });
    setBinTab("director");
    setDirectorMode("director_chat");
    setNotice(`已将「${anchor.label}」引用到 AI 导演对话`);
  }, []);

  const handleSendDirectorChat = async (
    prompt: string,
    extraAnchors?: NleDirectorContextAnchor[],
  ) => {
    const clean = prompt.trim();
    if (!clean || directorChatBusy) return;
    const usedAnchors = [...(extraAnchors ?? directorAnchors)];
    const userMsg: NleDirectorChatMessage = {
      id: makeNleId("dmsg"),
      role: "user",
      text: clean,
      anchors: usedAnchors.length > 0 ? usedAnchors : undefined,
      createdAt: Date.now(),
    };
    setDirectorChatMessages((prev) => [...prev, userMsg]);
    setDirectorAnchors([]);
    setDirectorChatBusy(true);
    setErrorMsg("");
    try {
      const turn = await runAiDirectorTurn({
        userPrompt: clean,
        state: stateRef.current,
        anchors: usedAnchors,
        history: [...directorChatMessages, userMsg],
      });
      if (turn.undoSnapshot) {
        commitChange(() => turn.nextState);
      }
      const replyMsg: NleDirectorChatMessage = {
        id: makeNleId("dmsg"),
        role: "director",
        text: turn.reply,
        impacts: turn.impacts,
        undoSnapshot: turn.undoSnapshot,
        usedFallback: turn.usedFallback,
        createdAt: Date.now(),
      };
      setDirectorChatMessages((prev) => [...prev, replyMsg]);
      if (turn.impacts.length > 0) {
        setNotice(`AI 导演已完成 ${turn.impacts.length} 项时间线调整`);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setDirectorChatBusy(false);
    }
  };

  const handleUndoDirectorMessage = (messageId: string) => {
    const hit = directorChatMessages.find((m) => m.id === messageId);
    if (!hit?.undoSnapshot || hit.undone) return;
    commitChange((prev) => applyNleSnapshot(prev, hit.undoSnapshot!));
    setDirectorChatMessages((prev) =>
      prev.map((m) => (m.id === messageId ? { ...m, undone: true } : m)),
    );
    setNotice("已撤销该轮 AI 导演修改");
  };

  const handleRunCritic = async () => {
    setCriticBusy(true);
    setErrorMsg("");
    try {
      const rep = await runNleDirectorCritic(stateRef.current);
      setCriticReport(rep);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setCriticBusy(false);
    }
  };

  const handleFixWithDirector = (finding: NleHealthFinding) => {
    if (!finding.fixPrompt) return;
    setReviewOpen(false);
    setBinTab("director");
    setDirectorMode("director_chat");
    const extra: NleDirectorContextAnchor[] = finding.targetId && finding.targetKind
      ? [
          {
            id: makeNleId("anc"),
            kind: finding.targetKind,
            targetId: finding.targetId,
            label: finding.title.slice(0, 18),
            startSec: finding.timeSec ?? 0,
          },
        ]
      : [];
    void handleSendDirectorChat(finding.fixPrompt, extra);
  };

  const handleBatchRenderAll = async () => {
    if (stateRef.current.videoTrack.length === 0 || batchBusy) return;
    setBatchBusy(true);
    setErrorMsg("");
    try {
      const out = await batchRenderNleRatios(stateRef.current, ["9:16", "16:9", "1:1"], {
        onProgress: (ratio, idx, total) => setBatchProgressText(`正在渲染 ${ratio} (${idx}/${total})...`),
      });
      setBatchResults(out);
      setNotice(`已批量导出 ${out.length} 条多比例成片（9:16 / 16:9 / 1:1）`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBatchBusy(false);
      setBatchProgressText("");
    }
  };

  const handleExportTimelineFile = async (format: "otio" | "premiere_xml") => {
    setErrorMsg("");
    try {
      const res = await exportNleTimelinePackage(stateRef.current, format);
      setNotice(`已导出 ${format === "otio" ? "OpenTimelineIO (.otio)" : "Premiere XML"}：${res.path}`);
      void revealAutoCutOutput(res.path).catch(() => undefined);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const handlePlanAutoProduce = async (
    topicOrScript: string,
    ratio: NleProjectState["ratio"],
    subtitlePreset: NleProjectState["subtitlePreset"],
  ) => {
    if (!topicOrScript.trim()) return;
    setAutoProducePlanning(true);
    setErrorMsg("");
    try {
      const plan = await planFullAutoVideoScript(topicOrScript, {
        ratio,
        subtitlePreset,
      });
      setAutoProducePlan(plan);
      setNotice(
        plan.usedFallback
          ? `已拆出 ${plan.shots.length} 镜草稿脚本，可微调台词后点「按此脚本入轨」`
          : `AI 编导已生成 ${plan.shots.length} 镜脚本预览，可修改后入轨`,
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setAutoProducePlanning(false);
    }
  };

  const handleRunAutoProduce = async (opts: {
    topicOrScript: string;
    editedPlan?: AutoProducePlan;
    ratio: NleProjectState["ratio"];
    subtitlePreset: NleProjectState["subtitlePreset"];
    voice: string;
    visualMode: AutoProduceVisualMode;
    includeBgm: boolean;
  }) => {
    autoProduceAbortRef.current?.abort();
    const controller = new AbortController();
    autoProduceAbortRef.current = controller;

    setAutoProduceBusy(true);
    setErrorMsg("");
    setAutoProduceProgress({
      stage: "planning",
      current: 0,
      total: 1,
      message: "准备启动全自动多轨制片…",
    });

    try {
      const firstAudio = opts.includeBgm
        ? state.assets.find((a) => a.mediaType === "audio") ?? null
        : null;
      const result = await produceFullAutoNleProject(
        {
          topicOrScript: opts.topicOrScript,
          editedPlan: opts.editedPlan,
          ratio: opts.ratio,
          subtitlePreset: opts.subtitlePreset,
          voice: opts.voice,
          visualMode: opts.visualMode,
          existingAssets: state.assets,
          bgmAsset: firstAudio,
        },
        (progress) => {
          if (!controller.signal.aborted) {
            setAutoProduceProgress(progress);
          }
        },
        controller.signal,
      );
      if (controller.signal.aborted) return;

      setPlaying(false);
      setCurrentTime(0);
      setSelection(null);
      commitChange(() => result.project);
      setAutoProducePlan(result.plan);

      if (result.project.videoTrack.length === 0 && result.warnings.length > 0) {
        setErrorMsg(result.warnings[0]);
      } else if (result.warnings.length > 0) {
        setNotice(
          `已合成 4 轨工程（${result.project.voiceoverTrack.length} 段配音 · ${result.project.subtitleTrack.length} 条字幕）；提示：${result.warnings[0]}`,
        );
      } else {
        setNotice(
          `全自动制片完成：${result.project.videoTrack.length} 镜画面 · ${result.project.voiceoverTrack.length} 段配音 · ${result.project.subtitleTrack.length} 条字幕已对齐入轨`,
        );
      }
    } catch (err) {
      if (!controller.signal.aborted) {
        setErrorMsg(err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (autoProduceAbortRef.current === controller) {
        autoProduceAbortRef.current = null;
      }
      setAutoProduceBusy(false);
    }
  };

  const handleCancelAutoProduce = () => {
    autoProduceAbortRef.current?.abort();
    setAutoProduceBusy(false);
    setAutoProduceProgress(null);
    setNotice("已取消全自动制片");
  };

  const handleAlignV1ToVoiceover = () => {
    commitChange((prev) => alignVideoTrackToVoiceoverPacing(prev));
    setCurrentTime(0);
    setNotice("已按 A1 配音/字幕边界对齐 V1 镜头时长与转场重叠");
  };

  const handleQuickSilenceTrim = async () => {
    const targetClip =
      (selection?.kind === "video"
        ? state.videoTrack.find((c) => c.id === selection.id)
        : state.videoTrack[0]) ?? null;
    if (!targetClip || targetClip.mediaType !== "video") {
      setErrorMsg("请先选中或添加一段带音轨的视频片段");
      return;
    }
    setSilencingBusy(true);
    setErrorMsg("");
    try {
      const analysis = await analyzeAutoCutMedia({ sourcePath: targetClip.sourcePath });
      const acceptedIds = analysis.suggestions
        .filter((s) => s.kind === "remove_silence" || s.kind === "shorten_pause")
        .map((s) => s.id);
      const retained = computeRetainedSegments(
        analysis.probe.durationSec,
        analysis.suggestions,
        acceptedIds,
      );
      if (retained.length === 0) {
        setNotice("未检测到明显可切除的静音段");
        return;
      }
      const replacementClips: NleVideoClip[] = retained.map((r, i) => ({
        ...targetClip,
        id: makeNleId("vclip"),
        label: `${targetClip.label} #${i + 1}`,
        sourceStart: r.start,
        sourceEnd: r.end,
        transitionAfter: "none",
      }));
      const mappedSubs =
        state.subtitleTrack.length > 0
          ? mapCuesToOutputTimeline(state.subtitleTrack, retained).map((c) => ({
              ...c,
              id: c.id || makeNleId("sub"),
            }))
          : state.subtitleTrack;
      commitChange((prev) => {
        const idx = prev.videoTrack.findIndex((c) => c.id === targetClip.id);
        if (idx < 0) return prev;
        return {
          ...prev,
          videoTrack: [
            ...prev.videoTrack.slice(0, idx),
            ...replacementClips,
            ...prev.videoTrack.slice(idx + 1),
          ],
          subtitleTrack: mappedSubs,
        };
      });
      setNotice(`已切出 ${replacementClips.length} 段纯净语音片段（自动去除静音与停顿）`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setSilencingBusy(false);
    }
  };

  const handleTranscribePrimary = async () => {
    const targetClip =
      (selection?.kind === "video"
        ? state.videoTrack.find((c) => c.id === selection.id)
        : state.videoTrack[0]) ?? null;
    if (!targetClip || targetClip.mediaType !== "video") {
      setErrorMsg("请先在 V1 放入视频片段再识别语音字幕");
      return;
    }
    setTranscribing(true);
    setErrorMsg("");
    try {
      const res = await transcribeAutoCutMedia(targetClip.sourcePath);
      if (res.cues.length === 0) {
        setNotice("识别完成，未检测到清晰语音");
        return;
      }
      const { slots } = computeV1TimelineLayout(state.videoTrack);
      const slot = slots.find((s) => s.clip.id === targetClip.id);
      const offset = (slot?.timelineStart ?? 0) - targetClip.sourceStart;
      const mapped: NleSubtitleCue[] = res.cues.map((c, idx) => ({
        id: makeNleId(`sub-${idx}`),
        start: Math.max(0, c.start + offset),
        end: Math.max(0.1, c.end + offset),
        text: c.text,
        speaker: c.speaker,
        words: (c as { words?: { start: number; end: number; word: string }[] }).words?.map((w) => ({
          start: Math.max(0, w.start + offset),
          end: Math.max(0.05, w.end + offset),
          word: w.word,
        })),
      }));
      commitChange((prev) => ({
        ...prev,
        subtitleTrack: [...prev.subtitleTrack, ...mapped].sort((a, b) => a.start - b.start),
      }));
      setNotice(
        res.estimatedTiming
          ? `已生成 ${mapped.length} 条字幕（当前服务未回传分句时间戳，时间已均分估算）`
          : `已识别 ${mapped.length} 条精确字幕并对齐写入 T1 轨`,
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setTranscribing(false);
    }
  };

  const handleImportSubtitle = async () => {
    try {
      const file = await pickAutoCutSubtitleFile();
      if (!file) return;
      const cues = parseSubtitleText(file.content);
      if (cues.length === 0) {
        setErrorMsg("未能从所选 .srt/.vtt 解析出字幕条目");
        return;
      }
      commitChange((prev) => ({
        ...prev,
        subtitleTrack: cues.map((c) => ({
          id: c.id || makeNleId("sub"),
          start: c.start,
          end: c.end,
          text: c.text,
          speaker: c.speaker,
        })),
      }));
      setNotice(`已导入字幕 ${file.name}（${cues.length} 条）写入 T1 轨`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const handleNarrateAndAttach = async (text: string, voice: string) => {
    setNarrating(true);
    setErrorMsg("");
    try {
      const res = await narrateNleTts(text, voice);
      const peaks = await extractNleAudioPeaks(res.audioPath, 96);
      const startAt = state.voiceoverTrack.reduce(
        (mx, c) => Math.max(mx, c.timelineStart + (c.sourceEnd - c.sourceStart)),
        0,
      );
      const voClip: NleAudioClip = {
        id: makeNleId("vo"),
        sourcePath: res.audioPath,
        label: `配音 (${res.engine})`,
        timelineStart: Math.round(startAt * 1000) / 1000,
        sourceStart: 0,
        sourceEnd: res.durationSec,
        sourceDuration: res.durationSec,
        volume: 1.0,
        fadeIn: 0.05,
        fadeOut: 0.05,
        duckOnSpeech: false,
        ...(peaks.length > 0 ? { waveformPeaks: peaks } : {}),
      };
      const newCues: NleSubtitleCue[] = res.cues.map((c, idx) => ({
        id: makeNleId(`tts-${idx}`),
        start: Math.round((startAt + c.start) * 1000) / 1000,
        end: Math.round((startAt + c.end) * 1000) / 1000,
        text: c.text,
        words: c.words?.map((w) => ({
          start: Math.round((startAt + w.start) * 1000) / 1000,
          end: Math.round((startAt + w.end) * 1000) / 1000,
          word: w.word,
        })),
      }));
      commitChange((prev) => ({
        ...prev,
        voiceoverTrack: [...prev.voiceoverTrack, voClip],
        subtitleTrack: [...prev.subtitleTrack, ...newCues].sort((a, b) => a.start - b.start),
      }));
      setNotice(`配音与 ${newCues.length} 条毫秒对齐字幕已同步写入 A1 + T1 轨`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setNarrating(false);
    }
  };

  const handleRenderNle = async () => {
    if (state.videoTrack.length === 0 || rendering) return;
    const rid = `nle-${Date.now()}`;
    renderIdRef.current = rid;
    setRendering(true);
    setRenderPct(0);
    setErrorMsg("");
    const timer = window.setInterval(() => {
      void pollAutoCutProgress(rid)
        .then((p) => {
          if (!p || p[1] <= 0) return;
          setRenderPct(Math.min(99, Math.round((p[0] / p[1]) * 100)));
        })
        .catch(() => undefined);
    }, 350);

    try {
      const result = await renderNleProject(state, rid);
      setState((prev) => ({ ...prev, lastRender: result }));
      setDirty(true);
      setNotice(
        `多轨成片导出成功（${result.width}×${result.height} · ${result.actualDurationSec.toFixed(1)}s）`,
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      window.clearInterval(timer);
      renderIdRef.current = null;
      setRendering(false);
      setRenderPct(null);
    }
  };

  const handleCancelRender = async () => {
    const rid = renderIdRef.current;
    if (!rid) return;
    await cancelAutoCutRender(rid);
    setNotice("已请求中止合成并清理半成品文件");
  };

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col gap-2.5 overflow-hidden bg-paper-2 px-3.5 py-3">
      {/* 1. 顶部超紧凑 NLE 工程工具条 */}
      <header className="tactile-card flex shrink-0 flex-wrap items-center justify-between gap-2.5 rounded-[18px] px-3.5 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <div className="grid h-8 w-8 shrink-0 place-items-center rounded-xl bg-[#17191D] text-white">
            <Scissors className="h-4 w-4" aria-hidden />
          </div>
          <input
            type="text"
            aria-label="多轨工程标题"
            value={state.title}
            onChange={(e) => {
              const title = e.target.value;
              setState((prev) => ({ ...prev, title }));
              setDirty(true);
            }}
            className="tactile-input w-44 rounded-xl bg-paper-2 px-2.5 py-1 text-[13px] font-semibold text-ink"
          />
          {dirty && (
            <span className="rounded-full bg-amber-500/12 px-2 py-0.5 text-[10.5px] font-medium text-amber-800">
              未保存
            </span>
          )}
          <div className="relative">
            <button
              type="button"
              onClick={() => setProjectsOpen((v) => !v)}
              className="tactile-press inline-flex items-center gap-1 rounded-xl bg-paper-2 px-2.5 py-1 text-[11.5px] font-medium text-ink-2 hover:text-ink tabular-nums-strict"
            >
              <History className="h-3.5 w-3.5" aria-hidden />
              工程 ({savedProjects.length})
              <ChevronDown className="h-3.5 w-3.5" aria-hidden />
            </button>
            <AnimatePresence>
              {projectsOpen && (
                <motion.div
                  initial={{ opacity: 0, y: -6, scale: 0.98 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: -6, scale: 0.98 }}
                  transition={TOP_DRAWER_TRANSITION}
                  className="tactile-popover absolute left-0 top-full z-50 mt-1.5 w-68 rounded-2xl p-2"
                >
                  <button
                    type="button"
                    onClick={() => {
                      setState(createEmptyNleProject());
                      setHistory({ past: [], future: [] });
                      setSelection(null);
                      setDirty(false);
                      setCurrentTime(0);
                      setProjectsOpen(false);
                    }}
                    className="tactile-press mb-1.5 flex w-full items-center gap-1.5 rounded-xl bg-paper-2 px-3 py-1.5 text-[12px] font-medium text-ink"
                  >
                    <Plus className="h-3.5 w-3.5" aria-hidden />
                    新建多轨工程
                  </button>
                  <div className="max-h-56 space-y-1 overflow-y-auto">
                    {savedProjects.length === 0 ? (
                      <div className="py-4 text-center text-[11px] text-ink-3">暂无保存工程</div>
                    ) : (
                      savedProjects.map((p) => (
                        <button
                          key={p.projectId || p.title}
                          type="button"
                          onClick={() => {
                            setState(p);
                            setHistory({ past: [], future: [] });
                            setSelection(null);
                            setDirty(false);
                            setCurrentTime(0);
                            setProjectsOpen(false);
                          }}
                          className="tactile-press flex w-full flex-col rounded-xl px-2.5 py-1.5 text-left hover:bg-paper-2"
                        >
                          <span className="truncate text-[12px] font-medium text-ink">
                            {p.title}
                          </span>
                          <span className="text-[10.5px] text-ink-3 tabular-nums-strict">
                            {p.videoTrack.length} 镜 · {p.ratio}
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

        {/* 反馈内联胶囊 */}
        <AnimatePresence>
          {(notice || errorMsg) && (
            <motion.div
              initial={{ opacity: 0, scale: 0.97 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.97 }}
              transition={TOP_DRAWER_TRANSITION}
              className={`flex max-w-md items-center gap-1.5 rounded-full px-3 py-1 text-[11.5px] ${
                errorMsg
                  ? "bg-cinnabar/12 text-cinnabar"
                  : "bg-paper-2 text-ink"
              }`}
            >
              {errorMsg ? (
                <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden />
              ) : (
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-jade" aria-hidden />
              )}
              <span className="truncate">{errorMsg || notice}</span>
              <button
                type="button"
                onClick={() => {
                  setErrorMsg("");
                  setNotice("");
                }}
                className="shrink-0 text-ink-3 hover:text-ink"
              >
                <X className="h-3 w-3" aria-hidden />
              </button>
            </motion.div>
          )}
        </AnimatePresence>

        {/* 保存 & 审片 & 导出主 CTA */}
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => {
              setReviewOpen(true);
              void handleRunCritic();
            }}
            className="tactile-press inline-flex items-center gap-1 rounded-xl bg-white px-3 py-1.5 text-[12px] font-medium text-ink shadow-sm ring-1 ring-black/6 hover:bg-paper-2"
          >
            <ShieldCheck className="h-3.5 w-3.5 text-[#FF7545]" aria-hidden />
            导演审片
          </button>

          <button
            type="button"
            disabled={saving}
            onClick={() => void handleSaveProject()}
            className="tactile-press inline-flex items-center gap-1 rounded-xl bg-white px-3 py-1.5 text-[12px] font-medium text-ink shadow-sm ring-1 ring-black/6 disabled:opacity-45"
          >
            <Save className="h-3.5 w-3.5" aria-hidden />
            {saving ? "保存中..." : "保存"}
          </button>

          {rendering ? (
            <div className="flex items-center gap-2 rounded-xl bg-[#17191D] px-3 py-1.5 text-[12px] font-medium text-white">
              <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden />
              <span className="tabular-nums-strict">
                合成中 {renderPct !== null ? `${renderPct}%` : "..."}
              </span>
              <button
                type="button"
                onClick={() => void handleCancelRender()}
                className="ml-1 rounded-md bg-white/15 px-1.5 py-0.5 text-[10.5px] hover:bg-cinnabar"
              >
                取消
              </button>
            </div>
          ) : (
            <button
              type="button"
              disabled={state.videoTrack.length === 0}
              onClick={() => void handleRenderNle()}
              className="tactile-press inline-flex items-center gap-1.5 rounded-xl bg-[#FF7545] px-4 py-1.5 text-[12px] font-semibold text-white shadow-sm hover:opacity-92 disabled:opacity-40"
            >
              <Download className="h-3.5 w-3.5" aria-hidden />
              导出成片 MP4
            </button>
          )}
        </div>
      </header>

      {/* 2. 上半屏三栏：素材与AI导演 | 实时合成监视器 | 属性精修与导出 */}
      <div className="flex min-h-0 flex-1 flex-col gap-2.5 lg:flex-row">
        <NleMediaBinPanel
          state={state}
          activeTab={binTab}
          onChangeTab={setBinTab}
          directorMode={directorMode}
          onChangeDirectorMode={setDirectorMode}
          directorChatMessages={directorChatMessages}
          directorAnchors={directorAnchors}
          directorChatBusy={directorChatBusy}
          onSendDirectorChat={(p) => void handleSendDirectorChat(p)}
          onRemoveDirectorAnchor={(id) =>
            setDirectorAnchors((prev) => prev.filter((a) => a.id !== id))
          }
          onUndoDirectorMessage={handleUndoDirectorMessage}
          onClearDirectorChat={() => setDirectorChatMessages([])}
          onAddPlayheadAnchor={() =>
            handleAddAnchorToDirector({
              id: makeNleId("anc"),
              kind: "time",
              label: "播放头时间点",
              startSec: Math.round(currentTime * 100) / 100,
            })
          }
          libraryVideos={libraryVideos}
          importingMedia={importingMedia}
          bgmGenerating={bgmGenerating}
          onGenerateBgmPreset={(preset) => void handleGenerateBgmPreset(preset)}
          onAddTextOverlay={handleAddTextOverlay}
          onPickAndImportMedia={(kind) => void handlePickAndImport(kind)}
          onImportPath={(path) => void importPathsIntoBin([path], state.videoTrack.length === 0)}
          onAddAssetToTrack={(asset: NleMediaAsset, target) => {
            commitChange((prev) => appendAssetToState(prev, asset, target));
            setNotice(`已添加「${asset.name}」到时间线`);
          }}
          directorPrompt={directorPrompt}
          onChangeDirectorPrompt={setDirectorPrompt}
          directorPlanning={directorPlanning}
          directorPreview={directorPreview}
          onRunDirector={(p) => void handleRunDirector(p)}
          onApplyDirectorPreview={handleApplyDirectorPreview}
          onDismissDirectorPreview={() => setDirectorPreview(null)}
          silencingBusy={silencingBusy}
          onQuickSilenceTrimSelected={() => void handleQuickSilenceTrim()}
          onAlignV1ToVoiceover={handleAlignV1ToVoiceover}
          autoProducePlanning={autoProducePlanning}
          autoProduceBusy={autoProduceBusy}
          autoProduceProgress={autoProduceProgress}
          autoProducePlan={autoProducePlan}
          onUpdateAutoProducePlan={setAutoProducePlan}
          onPlanAutoProduce={(topic, ratio, preset) => void handlePlanAutoProduce(topic, ratio, preset)}
          onRunAutoProduce={(opts) => void handleRunAutoProduce(opts)}
          onCancelAutoProduce={handleCancelAutoProduce}
          currentTime={currentTime}
          transcribing={transcribing}
          narrating={narrating}
          onTranscribePrimaryVideo={() => void handleTranscribePrimary()}
          onImportSubtitleFile={() => void handleImportSubtitle()}
          onNarrateAndAttach={(txt, voice) => void handleNarrateAndAttach(txt, voice)}
          onSeekTo={(sec) => {
            setPlaying(false);
            setCurrentTime(sec);
          }}
          onSelectCue={(cue) => setSelection({ kind: "subtitle", id: cue.id })}
          onRippleDeleteCue={(cue) => {
            commitChange((prev) => rippleDeleteTimelineRange(prev, cue.start, cue.end));
            setNotice("已波纹删除该句台词及对应画面区间");
          }}
        />

        <NleMonitorPlayer
          state={state}
          currentTime={currentTime}
          playing={playing}
          selection={selection}
          onSelect={setSelection}
          onBeginDragHistory={beginDragHistory}
          onPreviewUpdateVideo={(id, patch) =>
            previewChange((prev) => ({
              ...prev,
              videoTrack: prev.videoTrack.map((c) => (c.id === id ? { ...c, ...patch } : c)),
            }))
          }
          onPreviewUpdateOverlay={(id, patch) =>
            previewChange((prev) => ({
              ...prev,
              overlayTrack: (prev.overlayTrack ?? []).map((o) =>
                o.id === id ? { ...o, ...patch } : o,
              ),
            }))
          }
          onCommitOverlayText={(id, nextText) => {
            const clean = nextText.trim();
            if (!clean) return;
            commitChange((prev) => ({
              ...prev,
              overlayTrack: (prev.overlayTrack ?? []).map((o) =>
                o.id === id ? { ...o, text: clean, label: clean.slice(0, 14) } : o,
              ),
            }));
          }}
          onAddToDirectorChat={handleAddAnchorToDirector}
          onTogglePlay={() => setPlaying((p) => !p)}
          onSeekTo={(sec) => {
            setPlaying(false);
            setCurrentTime(sec);
          }}
        />

        <NleInspectorPanel
          state={state}
          selection={selection}
          onClearSelection={() => setSelection(null)}
          onUpdateProjectSettings={(patch) =>
            commitChange((prev) => ({ ...prev, ...patch }))
          }
          onUpdateVideoClip={(id, patch) =>
            commitChange((prev) => ({
              ...prev,
              videoTrack: prev.videoTrack.map((c) => (c.id === id ? { ...c, ...patch } : c)),
            }))
          }
          onUpdateOverlayClip={(id, patch) =>
            commitChange((prev) => ({
              ...prev,
              overlayTrack: (prev.overlayTrack ?? []).map((o) =>
                o.id === id ? { ...o, ...patch } : o,
              ),
            }))
          }
          onUpdateAudioClip={(kind, id, patch) =>
            commitChange((prev) =>
              kind === "voiceover"
                ? {
                    ...prev,
                    voiceoverTrack: prev.voiceoverTrack.map((c) =>
                      c.id === id ? { ...c, ...patch } : c,
                    ),
                  }
                : {
                    ...prev,
                    bgmTrack: prev.bgmTrack.map((c) => (c.id === id ? { ...c, ...patch } : c)),
                  },
            )
          }
          onUpdateSubtitleCue={(id, patch) =>
            commitChange((prev) => ({
              ...prev,
              subtitleTrack: prev.subtitleTrack.map((c) => (c.id === id ? { ...c, ...patch } : c)),
            }))
          }
          onExtractAudioFromVideo={handleExtractAudioFromVideo}
          onDeleteSelected={handleDeleteSelected}
          onRevealOutput={(p) =>
            void revealAutoCutOutput(p).catch((err) => setErrorMsg(String(err)))
          }
          onSendToBrowser={
            onSendToBrowser
              ? (path) => {
                  onSendToBrowser({
                    title: state.title || "多轨混剪成片",
                    body: state.subtitleTrack
                      .slice(0, 6)
                      .map((c) => c.text)
                      .join("\n"),
                    files: [path],
                    targetUrl: "https://creator.xiaohongshu.com/publish/publish",
                    goal: "将剪映风格多轨混剪成片填入平台发布草稿箱（待人工核对发布）",
                    autoRun: false,
                    sourceLabel: `多轨剪辑 · ${state.title}`,
                    openTab: "agent",
                  });
                }
              : undefined
          }
        />
      </div>

      {/* 3. 下半屏全宽 4 轨可拖拽时间线 */}
      <NleMultiTrackTimeline
        state={state}
        currentTime={currentTime}
        selection={selection}
        snapEnabled={snapEnabled}
        canUndo={history.past.length > 0}
        canRedo={history.future.length > 0}
        onSelect={setSelection}
        onSeekTo={(sec) => {
          setPlaying(false);
          setCurrentTime(sec);
        }}
        onToggleSnap={() => setSnapEnabled((s) => !s)}
        onSplitAtPlayhead={handleSplitAtPlayhead}
        onDuplicateSelected={handleDuplicateSelected}
        onDeleteSelected={handleDeleteSelected}
        onUndo={handleUndo}
        onRedo={handleRedo}
        onAddToDirectorChat={handleAddAnchorToDirector}
        onReorderV1={(fromIdx, toIdx) =>
          commitChange((prev) => ({
            ...prev,
            videoTrack: reorderVideoClips(prev.videoTrack, fromIdx, toIdx),
          }))
        }
        onBeginDragHistory={beginDragHistory}
        onPreviewUpdateVideo={(id, patch) =>
          previewChange((prev) => ({
            ...prev,
            videoTrack: prev.videoTrack.map((c) => (c.id === id ? { ...c, ...patch } : c)),
          }))
        }
        onPreviewUpdateOverlay={(id, patch) =>
          previewChange((prev) => ({
            ...prev,
            overlayTrack: (prev.overlayTrack ?? []).map((o) =>
              o.id === id ? { ...o, ...patch } : o,
            ),
          }))
        }
        onPreviewUpdateAudio={(kind, id, patch) =>
          previewChange((prev) =>
            kind === "voiceover"
              ? {
                  ...prev,
                  voiceoverTrack: prev.voiceoverTrack.map((c) =>
                    c.id === id ? { ...c, ...patch } : c,
                  ),
                }
              : {
                  ...prev,
                  bgmTrack: prev.bgmTrack.map((c) => (c.id === id ? { ...c, ...patch } : c)),
                },
          )
        }
        onPreviewUpdateSubtitle={(id, patch) =>
          previewChange((prev) => ({
            ...prev,
            subtitleTrack: prev.subtitleTrack.map((c) => (c.id === id ? { ...c, ...patch } : c)),
          }))
        }
      />

      <NleReviewDrawer
        open={reviewOpen}
        onClose={() => setReviewOpen(false)}
        criticBusy={criticBusy}
        report={criticReport}
        onRunCritic={() => void handleRunCritic()}
        onSeekTo={(sec) => {
          setPlaying(false);
          setCurrentTime(sec);
        }}
        onFixWithDirector={handleFixWithDirector}
        batchBusy={batchBusy}
        batchProgressText={batchProgressText}
        batchResults={batchResults}
        onBatchRenderAll={() => void handleBatchRenderAll()}
        onExportTimeline={(fmt) => void handleExportTimelineFile(fmt)}
        onRevealOutput={(p) =>
          void revealAutoCutOutput(p).catch((err) => setErrorMsg(String(err)))
        }
      />
    </div>
  );
}
