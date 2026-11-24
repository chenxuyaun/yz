import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Download,
  FilePlus2,
  Film,
  FolderOpen,
  Image as ImageIcon,
  MessageSquare,
  Music,
  Play,
  Plus,
  RefreshCw,
  Save,
  Sparkles,
  Square,
  Trash2,
  X,
} from "lucide-react";
import {
  buildRenderPlanFromShots,
  buildShotImagePrompt,
  createEmptyShot,
  createEmptyVideoWorkspaceState,
  createExampleVideoWorkspaceState,
  critiqueVideoStoryboard,
  extractMuseVideoPath,
  hydrateVideoWorkspaceFromHandoff,
  hydrateVideoWorkspaceFromProject,
  inspectVideoExportReadiness,
  normalizeMuseDuration,
  parseStoryboardToShots,
  readPendingI2vBindings,
  removePendingI2vBinding,
  resolveI2vCompletion,
  routeShotGenerationEngine,
  savePendingI2vBinding,
  type PendingI2vBinding,
  type ShotMotion,
  type VideoShot,
  type VideoWorkspaceOrigin,
  type VideoWorkspaceState,
} from "../../core/video/video-director";
import { bindWorkToPendingProject } from "../../core/works/project-work.model";
import type { VideoProjectRecord } from "../../core/works/work-adapters";
import { setNavigationGuard } from "../../lib/navigation-guard";
import {
  consumePageContext,
  fetchVerifiedImageHistory,
  navigateWithContext,
  type CharacterCard,
  type HistoryRecord,
  type MusicTrack,
  type VideoRecord,
  formatBytes,
  formatUnixTime,
  saiosAssetUrl,
  saiosRpc,
  useSaiosInit,
  waitForImageJob,
} from "../saios-api";

const MOTION_OPTIONS = [
  { label: "推进", value: "in" },
  { label: "拉远", value: "out" },
  { label: "左移", value: "left" },
  { label: "右移", value: "right" },
  { label: "静止", value: "none" },
] as const;

const TRANSITION_OPTIONS = [
  { label: "淡入淡出", value: "fade" },
  { label: "左滑切换", value: "slide" },
  { label: "上推切换", value: "up" },
  { label: "推近切换", value: "zoom" },
  { label: "硬切", value: "none" },
] as const;

const ORIGIN_LABELS: Record<VideoWorkspaceOrigin, string> = {
  empty: "新建空工程",
  example: "示例模板（未保存）",
  saved: "已保存工程",
  handoff: "跨工作台交接（待保存）",
};

export function SaiosVideoPage() {
  const [videos, setVideos] = useState<VideoRecord[]>([]);
  const [videoProjects, setVideoProjects] = useState<VideoProjectRecord[]>([]);
  const [historyImgs, setHistoryImgs] = useState<HistoryRecord[]>([]);
  const [musicTracks, setMusicTracks] = useState<MusicTrack[]>([]);
  const [characters, setCharacters] = useState<CharacterCard[]>([]);

  // 单一工程状态原子管理，防止项目 A 与项目 B 之间残留旧预览、旧素材或旧成片引用。
  const [ws, setWs] = useState<VideoWorkspaceState>(() => createEmptyVideoWorkspaceState());
  const wsRef = useRef(ws);
  const [dirty, setDirty] = useState(false);
  const dirtyRef = useRef(false);
  const [savingProject, setSavingProject] = useState(false);
  const [deletingProject, setDeletingProject] = useState(false);
  const pendingProjectIdRef = useRef<string | null>(null);
  const [returnThreadId, setReturnThreadId] = useState<string>("");

  const [shotBusyId, setShotBusyId] = useState<string | null>(null);
  const [shotBusyKind, setShotBusyKind] = useState<"keyframe" | "i2v" | null>(null);
  const i2vAbortRef = useRef<AbortController | null>(null);
  const [i2vConflicts, setI2vConflicts] = useState<
    Array<{ id: string; message: string; videoPath: string; binding: PendingI2vBinding }>
  >([]);
  const i2vResumedRef = useRef(false);

  // 单镜选图弹层（全量已核验图库，不再截断 10 张）
  const [pickingShotId, setPickingShotId] = useState<string | null>(null);
  const [imgQuery, setImgQuery] = useState("");

  // 渲染进度、部分导出显式勾选与成片关联失败重试
  const [rendering, setRendering] = useState(false);
  const [activeRenderId, setActiveRenderId] = useState<string | null>(null);
  const [renderPct, setRenderPct] = useState<number | null>(null);
  const [allowPartialExport, setAllowPartialExport] = useState(false);
  const [pendingRenderAssoc, setPendingRenderAssoc] = useState<{
    videoPath: string;
    reason: string;
  } | null>(null);
  const [handoffAudioOffer, setHandoffAudioOffer] = useState<{
    audioPath: string;
    musicTitle: string | null;
    musicTrackId: string | null;
  } | null>(null);
  const renderPollRef = useRef<number | null>(null);

  // 对象级定位（A）：从对话「定位第 3 镜」进入时高亮并滚动到目标镜头
  const [focusShotId, setFocusShotId] = useState<string>("");
  const [scripting, setScripting] = useState(false);
  const [statusMsg, setStatusMsg] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    wsRef.current = ws;
  }, [ws]);

  useEffect(() => {
    dirtyRef.current = dirty;
  }, [dirty]);

  useEffect(() => {
    setNavigationGuard(() =>
      !dirtyRef.current ||
      window.confirm("当前视频工程有未保存修改，确定离开吗？（离开前建议点击「保存工程」）"),
    );
    return () => setNavigationGuard(null);
  }, []);

  useEffect(() => {
    if (!focusShotId) return;
    const el = document.getElementById(`video-shot-${focusShotId}`);
    el?.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [focusShotId]);

  useEffect(() => {
    return () => {
      i2vAbortRef.current?.abort();
      if (renderPollRef.current !== null) {
        window.clearInterval(renderPollRef.current);
      }
    };
  }, []);

  const replaceWs = useCallback((next: VideoWorkspaceState, markDirty = false) => {
    wsRef.current = next;
    setWs(next);
    setDirty(markDirty);
    setAllowPartialExport(false);
    setPendingRenderAssoc(null);
  }, []);

  const updateWs = useCallback(
    (updater: (prev: VideoWorkspaceState) => VideoWorkspaceState, opts?: { markDirty?: boolean }) => {
      setWs((prev) => {
        const next = updater(prev);
        wsRef.current = next;
        return next;
      });
      if (opts?.markDirty !== false) {
        setDirty(true);
      }
    },
    [],
  );

  const confirmDiscardIfDirty = useCallback((actionLabel: string): boolean => {
    if (!dirtyRef.current) return true;
    return window.confirm(`当前视频工程有未保存修改，确定要「${actionLabel}」并放弃未保存更改吗？`);
  }, []);

  const applySavedProject = useCallback(
    (vp: VideoProjectRecord, hList: HistoryRecord[], vList: VideoRecord[], skipDirtyPrompt = false) => {
      if (!skipDirtyPrompt && !confirmDiscardIfDirty(`切换到「${vp.title}」`)) return false;
      i2vAbortRef.current?.abort();
      setShotBusyId(null);
      setShotBusyKind(null);
      setPickingShotId(null);
      const next = hydrateVideoWorkspaceFromProject(vp, hList, vList);
      replaceWs(next, false);
      setError("");
      setStatusMsg(
        next.savedRenderedVideoPath && !next.previewVideo
          ? `已打开工程「${next.projectTitle}」（原保存的成片文件已不在视频库中，可重新渲染）`
          : `已打开工程「${next.projectTitle}」（${next.shots.length} 镜${next.musicPath ? " · 已挂配乐" : ""}）`,
      );
      return true;
    },
    [confirmDiscardIfDirty, replaceWs],
  );

  const handleNewEmptyProject = () => {
    if (!confirmDiscardIfDirty("新建空工程")) return;
    i2vAbortRef.current?.abort();
    setShotBusyId(null);
    setShotBusyKind(null);
    setPickingShotId(null);
    setFocusShotId("");
    replaceWs(createEmptyVideoWorkspaceState(), false);
    setError("");
    setStatusMsg("已新建空视频工程（空时间线，不带入其他工程的素材、配乐或成片引用）");
  };

  const handleApplyExample = () => {
    if (!confirmDiscardIfDirty("载入示例模板")) return;
    i2vAbortRef.current?.abort();
    setShotBusyId(null);
    setShotBusyKind(null);
    setPickingShotId(null);
    setFocusShotId("");
    replaceWs(createExampleVideoWorkspaceState(), true);
    setError("");
    setStatusMsg("已载入示例分镜模板（尚未保存，可按需修改后保存为新工程）");
  };

  const handleResolvedI2v = useCallback(
    async (binding: PendingI2vBinding, resolvedPath: string) => {
      const resolution = resolveI2vCompletion(
        binding,
        resolvedPath,
        wsRef.current.activeVideoProjectId,
        wsRef.current.shots,
      );
      const vList = await saiosRpc<VideoRecord[]>("list_videos").catch(() => null);
      if (vList) setVideos(vList);
      if (resolution.kind === "bind") {
        updateWs((prev) => ({
          ...prev,
          shots: prev.shots.map((s) =>
            s.id === resolution.shotId ? { ...s, videoPath: resolvedPath } : s,
          ),
          previewVideo: vList?.find((v) => v.path === resolvedPath) ?? prev.previewVideo,
        }));
        removePendingI2vBinding(binding.jobId);
        setStatusMsg(`第 ${binding.shotIndex} 镜 I2V 动态片段已回填至分镜轨道，合成成片时将优先使用该动态段`);
      } else {
        removePendingI2vBinding(binding.jobId);
        setI2vConflicts((prev) => [
          ...prev.filter((c) => c.id !== binding.jobId),
          {
            id: binding.jobId,
            message: resolution.message,
            videoPath: resolvedPath,
            binding,
          },
        ]);
      }
    },
    [updateWs],
  );

  const resumePendingI2v = useCallback(async () => {
    const bindings = readPendingI2vBindings();
    if (!bindings.length) return;
    for (const b of bindings) {
      try {
        const st = await saiosRpc<{ status: string; path?: string | null; localPath?: string | null; error?: string }>(
          "poll_muse_video",
          { id: b.jobId },
        );
        const resolvedPath = extractMuseVideoPath(st);
        if (st.status === "succeeded" && resolvedPath) {
          await handleResolvedI2v(b, resolvedPath);
        } else if (st.status === "failed") {
          removePendingI2vBinding(b.jobId);
          setError(`外部 I2V 任务（第 ${b.shotIndex} 镜）失败：${st.error || "云端返回失败"}`);
        }
      } catch {
        /* 保留挂起待下次恢复 */
      }
    }
  }, [handleResolvedI2v]);

  const loadAll = useCallback(async () => {
    try {
      const [vList, hList, vpRes, charRes, musicRes] = await Promise.all([
        saiosRpc<VideoRecord[]>("list_videos"),
        fetchVerifiedImageHistory(80),
        saiosRpc<{ projects?: VideoProjectRecord[] }>("saios_video_project_list").catch(() => ({
          projects: [] as VideoProjectRecord[],
        })),
        saiosRpc<{ items?: CharacterCard[] }>("saios_character_list").catch(() => ({
          items: [] as CharacterCard[],
        })),
        saiosRpc<{ tracks?: MusicTrack[] }>("saios_music_list").catch(() => ({
          tracks: [] as MusicTrack[],
        })),
      ]);
      setError("");
      setCharacters(charRes.items ?? []);
      setMusicTracks(musicRes.tracks ?? []);
      const projects = vpRes.projects ?? [];
      setVideoProjects(projects);
      setVideos(vList ?? []);
      setHistoryImgs(hList);

      const ctx = consumePageContext<{
        videoPath?: string;
        imagePaths?: string[];
        audioPath?: string;
        musicTitle?: string;
        musicTrackId?: string;
        title?: string;
        videoProjectId?: string;
        shotId?: string;
        workId?: string;
        projectId?: string | null;
        characterId?: string;
        returnThreadId?: string;
      }>("video");

      if (ctx?.shotId) setFocusShotId(ctx.shotId);
      if (ctx?.projectId) pendingProjectIdRef.current = ctx.projectId;
      if (ctx?.returnThreadId) setReturnThreadId(ctx.returnThreadId);

      const targetVpId = ctx?.videoProjectId || ctx?.workId;
      const targetVp = targetVpId ? projects.find((p) => p.id === targetVpId) : undefined;
      if (targetVp) {
        applySavedProject(targetVp, hList, vList ?? [], true);
        if (ctx?.audioPath) {
          updateWs((prev) => ({
            ...prev,
            musicPath: ctx.audioPath!,
            musicTitle: ctx.musicTitle ?? prev.musicTitle,
            musicTrackId: ctx.musicTrackId ?? prev.musicTrackId,
          }));
          setStatusMsg(`已将配乐「${ctx.musicTitle || ctx.audioPath.split(/[\\/]/).pop()}」挂入工程「${targetVp.title}」（点击保存工程落盘）`);
        } else if (ctx?.shotId) {
          const restored = hydrateVideoWorkspaceFromProject(targetVp, hList, vList ?? []);
          if (!restored.shots.some((s) => s.id === ctx.shotId)) {
            setStatusMsg(`已打开所属工程「${targetVp.title}」，但原定位镜头（${ctx.shotId}）已不存在，请在下方重新选择镜头`);
          }
        }
      } else if (targetVpId) {
        setError(`未找到目标视频工程（ID：${targetVpId}，可能已被删除）。请从上方下拉框重新选择已有工程，或新建空工程。`);
      } else if (ctx?.scenes?.length || ctx?.videoPath || ctx?.imagePaths?.length || ctx?.audioPath || ctx?.characterId) {
        const handoffState = hydrateVideoWorkspaceFromHandoff({
          title: ctx.title,
          imagePaths: ctx.imagePaths,
          audioPath: ctx.audioPath,
          musicTitle: ctx.musicTitle,
          musicTrackId: ctx.musicTrackId,
          characterId: ctx.characterId,
          // P2 章节一键视频化：小说分镜场次直接转时间轴镜头
          scenes: ctx.scenes,
          scriptText: ctx.scriptText,
        });
        if (ctx.videoPath) {
          const matchedVideo = (vList ?? []).find((v) => v.path === ctx.videoPath) ?? {
            path: ctx.videoPath,
            name: ctx.videoPath.split(/[\\/]/).pop() || "dialogue-video.mp4",
            size: 0,
            modifiedMs: Date.now(),
          };
          handoffState.previewVideo = matchedVideo;
          handoffState.savedRenderedVideoPath = ctx.videoPath;
          if (handoffState.shots.length > 0) {
            handoffState.shots = handoffState.shots.map((s, idx) =>
              idx === 0 ? { ...s, videoPath: ctx.videoPath! } : s,
            );
          } else {
            handoffState.shots = [
              {
                ...createEmptyShot(1),
                title: ctx.title || "对话导入片段",
                videoPath: ctx.videoPath,
              },
            ];
          }
        }
        replaceWs(handoffState, true);
        if (ctx.audioPath) {
          setHandoffAudioOffer({
            audioPath: ctx.audioPath,
            musicTitle: ctx.musicTitle ?? null,
            musicTrackId: ctx.musicTrackId ?? null,
          });
        }
        const parts: string[] = [];
        if (ctx?.scenes?.length) parts.push(`小说分镜 ${handoffState.shots.length} 个镜头已自动入轨`);
        if (ctx.videoPath) parts.push("对话视频片段");
        if (ctx.imagePaths?.length) parts.push(`${ctx.imagePaths.length} 张素材图`);
        if (ctx.audioPath) parts.push(`配乐「${ctx.musicTitle || "WAV 音轨"}」`);
        if (ctx.characterId) parts.push("角色锚点");
        setStatusMsg(`已接收跨工作台交接：${parts.join(" + ")}，可精剪分镜或配乐后点击「保存工程」`);
      }
      if (!i2vResumedRef.current) {
        i2vResumedRef.current = true;
        void resumePendingI2v();
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [applySavedProject, replaceWs, resumePendingI2v, updateWs]);

  const loading = useSaiosInit(loadAll);

  const persistVideoProject = useCallback(
    async (stateToSave: VideoWorkspaceState): Promise<VideoProjectRecord | null> => {
      const payload: VideoProjectRecord = {
        id: stateToSave.activeVideoProjectId,
        title: stateToSave.projectTitle.trim() || "未命名视频工程",
        ideaInput: stateToSave.ideaInput,
        scriptText: stateToSave.scriptText,
        ratio: stateToSave.ratio,
        motion: stateToSave.motion,
        transition: stateToSave.transition,
        fit: stateToSave.fit,
        clipDuration: stateToSave.clipDuration,
        fps: stateToSave.fps,
        transitionDuration: stateToSave.transitionDuration,
        clips: stateToSave.shots
          .filter((s) => Boolean(s.videoPath || s.keyframePath))
          .map((s) => ({
            assetPath: (s.videoPath || s.keyframePath)!,
            prompt: s.visualPrompt || s.title,
          })),
        shots: stateToSave.shots,
        characterIds: stateToSave.boundCharacterIds,
        renderedVideoPath: stateToSave.savedRenderedVideoPath,
        musicPath: stateToSave.musicPath,
        musicTitle: stateToSave.musicTitle,
        musicTrackId: stateToSave.musicTrackId,
        musicVolume: stateToSave.musicVolume,
        burnSubtitles: stateToSave.burnSubtitles,
        updatedAt: Math.floor(Date.now() / 1000),
      };
      const res = await saiosRpc<{ projects: VideoProjectRecord[] }>("saios_video_project_save", {
        project: payload,
      });
      const list = res.projects ?? [];
      setVideoProjects(list);
      const savedRec =
        (stateToSave.activeVideoProjectId
          ? list.find((p) => p.id === stateToSave.activeVideoProjectId)
          : list[0]) ?? null;
      const savedId = savedRec?.id || stateToSave.activeVideoProjectId || "";
      updateWs(
        (prev) => ({
          ...prev,
          origin: "saved",
          activeVideoProjectId: savedId,
          projectTitle: payload.title,
        }),
        { markDirty: false },
      );
      setDirty(false);
      if (savedId && pendingProjectIdRef.current) {
        await bindWorkToPendingProject("video-project", savedId, pendingProjectIdRef.current);
      }
      return savedRec;
    },
    [updateWs],
  );

  const handleSaveVideoProject = async () => {
    if (savingProject) return;
    setSavingProject(true);
    setError("");
    try {
      const saved = await persistVideoProject(wsRef.current);
      setPendingRenderAssoc(null);
      setStatusMsg(
        `视频工程「${saved?.title || wsRef.current.projectTitle}」已保存，可从首页、全部作品或对话中枢直接重开`,
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSavingProject(false);
    }
  };

  const handleDeleteVideoProject = async () => {
    if (!ws.activeVideoProjectId || deletingProject) return;
    if (!window.confirm(`确定删除已保存工程「${ws.projectTitle}」吗？已导出的本地 MP4 仍会留在视频库中。`)) {
      return;
    }
    setDeletingProject(true);
    setError("");
    try {
      const res = await saiosRpc<{ projects: VideoProjectRecord[] }>("saios_video_project_delete", {
        id: ws.activeVideoProjectId,
      });
      const remaining = res.projects ?? [];
      setVideoProjects(remaining);
      setWs(createEmptyVideoWorkspaceState());
      setStatusMsg("已删除视频工程并切换为空工程");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setDeletingProject(false);
    }
  };

  const handleAiStoryboard = async () => {
    if (!ws.ideaInput.trim() || scripting) return;
    setScripting(true);
    setError("");
    try {
      const motionLabel = MOTION_OPTIONS.find((m) => m.value === ws.motion)?.label ?? ws.motion;
      const charContext = characters
        .filter((c) => ws.boundCharacterIds.includes(c.id))
        .map((c) => `${c.name}（${c.role}${c.outfitNotes ? `，${c.outfitNotes}` : ""}）`)
        .join("；");
      const res = await saiosRpc<{ content: string }>("chat_complete_v2", {
        messages: [
          {
            role: "system",
            content:
              '你是动画导演与分镜师。请把创意拆解为 4 个结构化镜头，直接输出 JSON 数组（不要 markdown 代码块），每项包含：{"title":"镜头标题","shotType":"远景/中景/特写","cameraMotion":"in|out|left|right|none","duration":3,"dialogue":"不超过30字中文旁白","visualPrompt":"具体画面与构图描述"}',
          },
          {
            role: "user",
            content: `主题：${ws.ideaInput}\n首选运镜：${motionLabel}\n画幅：${ws.ratio}${charContext ? `\n出场角色：${charContext}` : ""}`,
          },
        ],
        maxTokens: 900,
        temperature: 0.7,
      });
      if (res.content) {
        const parsedShots = parseStoryboardToShots(res.content, ws.shots);
        if (ws.boundCharacterIds.length > 0) {
          for (const s of parsedShots) {
            if (!s.characterId) s.characterId = ws.boundCharacterIds[0];
          }
        }
        updateWs((prev) => ({
          ...prev,
          shots: parsedShots,
          scriptText: parsedShots.map((s) => s.dialogue).join("\n"),
        }));
        setStatusMsg(`已生成 ${parsedShots.length} 个结构化分镜（已有关键帧与动态段已保留）`);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setScripting(false);
    }
  };

  const handleSyncScriptToShots = () => {
    if (!ws.scriptText.trim()) return;
    const synced = parseStoryboardToShots(ws.scriptText, ws.shots);
    updateWs((prev) => ({ ...prev, shots: synced }));
    setStatusMsg(`已按脚本文本同步为 ${synced.length} 个分镜`);
  };

  const moveShot = (idx: number, delta: -1 | 1) => {
    const target = idx + delta;
    if (target < 0 || target >= ws.shots.length) return;
    updateWs((prev) => {
      const copy = [...prev.shots];
      const [item] = copy.splice(idx, 1);
      copy.splice(target, 0, item);
      return { ...prev, shots: copy.map((s, i) => ({ ...s, index: i + 1 })) };
    });
  };

  const updateShot = (shotId: string, patch: Partial<VideoShot>) => {
    updateWs((prev) => ({
      ...prev,
      shots: prev.shots.map((s) => (s.id === shotId ? { ...s, ...patch } : s)),
    }));
  };

  const handleGenerateShotKeyframe = async (shotId: string) => {
    const shot = ws.shots.find((s) => s.id === shotId);
    if (!shot || shotBusyId) return;
    setShotBusyId(shotId);
    setShotBusyKind("keyframe");
    setError("");
    try {
      const char = characters.find((c) => c.id === (shot.characterId || ws.boundCharacterIds[0])) ?? null;
      const prompt = buildShotImagePrompt(shot, char);
      const refPath = char?.turnaroundPath || char?.avatarPath || null;
      const longEdge = ws.ratio === "9:16" ? 1024 : 1280;
      setStatusMsg(`正在为第 ${shot.index} 镜生成关键帧${char ? `（注入「${char.name}」锚点）` : ""}…`);
      const res = await saiosRpc<{ ids: string[] }>("submit_job", {
        payload: {
          prompt,
          ratio: ws.ratio,
          longEdge,
          count: 1,
          sourceImage: refPath,
          sourceImages: refPath ? [refPath] : null,
        },
      });
      const jobId = res.ids[0];
      if (!jobId) throw new Error("提交分镜关键帧任务失败");
      const wait = await waitForImageJob(jobId);
      if (!wait.settled || !wait.resultPath) {
        setStatusMsg(`第 ${shot.index} 镜关键帧仍在后台生成中，稍后可从图库选图填入`);
        return;
      }
      updateShot(shotId, { keyframePath: wait.resultPath });
      setStatusMsg(`第 ${shot.index} 镜关键帧已回填，可继续生成外部 I2V 动态段或直接合成`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setShotBusyId(null);
      setShotBusyKind(null);
    }
  };

  const handleGenerateShotI2v = async (shotId: string) => {
    const shot = ws.shots.find((s) => s.id === shotId);
    if (!shot || !shot.keyframePath || shotBusyId) return;
    const ctrl = new AbortController();
    i2vAbortRef.current = ctrl;
    setShotBusyId(shotId);
    setShotBusyKind("i2v");
    setError("");
    const museDur = normalizeMuseDuration(shot.duration || 5);
    setStatusMsg(`正在路由第 ${shot.index} 镜至外部 I2V 视频模型（${museDur}s）…`);
    try {
      const boundChar = characters.find((c) => c.id === shot.characterId) ?? null;
      const prompt = buildShotImagePrompt(shot, boundChar);
      const job = await saiosRpc<{ id: string }>("submit_muse_video", {
        prompt,
        duration: museDur,
        landscape: ws.ratio !== "9:16",
        firstImage: shot.keyframePath,
      });
      if (!job?.id) throw new Error("外部 I2V 服务未返回任务 ID");
      const pendingBinding: PendingI2vBinding = {
        jobId: job.id,
        projectId: wsRef.current.activeVideoProjectId,
        projectTitle: wsRef.current.projectTitle,
        shotId: shot.id,
        shotIndex: shot.index,
        sourceKeyframePath: shot.keyframePath,
        createdAt: Date.now(),
      };
      savePendingI2vBinding(pendingBinding);
      for (let i = 0; i < 60; i++) {
        if (ctrl.signal.aborted) {
          setStatusMsg(
            `已停止前台等待第 ${shot.index} 镜 I2V 轮询（任务 ${job.id} 已记入挂起账本，稍后返回或刷新将自动续查并核对原镜头版本）`,
          );
          return;
        }
        await new Promise((r) => window.setTimeout(r, 2500));
        if (ctrl.signal.aborted) return;
        const st = await saiosRpc<{ status: string; path?: string | null; localPath?: string | null; error?: string }>(
          "poll_muse_video",
          { id: job.id },
        );
        const resolvedPath = extractMuseVideoPath(st);
        if (st.status === "succeeded" && resolvedPath) {
          await handleResolvedI2v(pendingBinding, resolvedPath);
          return;
        }
        if (st.status === "failed") {
          removePendingI2vBinding(job.id);
          throw new Error(st.error || "外部 I2V 生成失败");
        }
      }
      setStatusMsg(`第 ${shot.index} 镜 I2V 仍在云端渲染中（已记录任务 ${job.id}，稍后刷新或重开本页自动续查回填）`);
    } catch (e) {
      if (!ctrl.signal.aborted) {
        setError(e instanceof Error ? e.message : String(e));
      }
    } finally {
      if (i2vAbortRef.current === ctrl) i2vAbortRef.current = null;
      setShotBusyId(null);
      setShotBusyKind(null);
    }
  };

  const criticReport = useMemo(
    () => critiqueVideoStoryboard(ws.shots, characters),
    [ws.shots, characters],
  );

  const readiness = useMemo(
    () => inspectVideoExportReadiness(ws.shots, ws.musicPath),
    [ws.shots, ws.musicPath],
  );
  const readyShots = readiness.readyShots;
  const dynamicShotCount = readiness.dynamicCount;

  const stopRenderProgressPoll = () => {
    if (renderPollRef.current !== null) {
      window.clearInterval(renderPollRef.current);
      renderPollRef.current = null;
    }
  };

  const handleCancelRender = async () => {
    if (!activeRenderId) return;
    try {
      await saiosRpc("cancel_render", { renderId: activeRenderId });
      setStatusMsg("已请求取消本次 FFmpeg 渲染");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const handleRetryAssociateRender = async () => {
    if (!pendingRenderAssoc || savingProject) return;
    setSavingProject(true);
    setError("");
    try {
      const nextState: VideoWorkspaceState = {
        ...wsRef.current,
        savedRenderedVideoPath: pendingRenderAssoc.videoPath,
      };
      await persistVideoProject(nextState);
      setPendingRenderAssoc(null);
      setStatusMsg("已重试并将本次渲染的 MP4 成功关联到当前工程（未重新渲染）");
    } catch (e) {
      const reason = e instanceof Error ? e.message : String(e);
      setPendingRenderAssoc((prev) => (prev ? { ...prev, reason } : null));
      setError(`重试关联成片仍失败（MP4 已保留）：${reason}`);
    } finally {
      setSavingProject(false);
    }
  };

  const handleRenderMp4 = async () => {
    if (readyShots.length === 0) {
      setError("分镜轨道里还没有任何关键帧或动态视频。请先为至少 1 个分镜选图或生成关键帧。");
      return;
    }
    if (readiness.missingShots.length > 0 && !allowPartialExport) {
      const missingNums = readiness.missingShots.map((s) => `第 ${s.index} 镜`).join("、");
      setError(`以下镜头缺少素材：${missingNums}。请先补齐，或勾选「仅导出已就绪镜头」后再导出。`);
      return;
    }
    if (rendering) return;
    const renderId = `rnd-${Date.now().toString(36)}`;
    setRendering(true);
    setActiveRenderId(renderId);
    setRenderPct(null);
    setPendingRenderAssoc(null);
    setError("");
    setStatusMsg(
      `正在按分镜轨道合成 ${readyShots.length} 个镜头（${dynamicShotCount} 段动态 + ${readiness.keyframeCount} 张静图${readiness.hasMusic ? " + 配乐" : ""}）…`,
    );

    const [w, h] = ws.ratio === "9:16" ? [720, 1280] : ws.ratio === "1:1" ? [1024, 1024] : [1280, 720];
    const plan = buildRenderPlanFromShots(ws.shots, {
      width: w,
      height: h,
      fps: ws.fps,
      transition: ws.transition,
      transitionDuration: ws.transitionDuration,
      fit: ws.fit,
      music: ws.musicPath,
      musicVolume: ws.musicVolume,
      burnSubtitles: ws.burnSubtitles,
    });

    stopRenderProgressPoll();
    renderPollRef.current = window.setInterval(() => {
      void saiosRpc<number | { percent?: number; progress?: number } | null>("render_progress", { renderId })
        .then((p) => {
          if (typeof p === "number" && Number.isFinite(p)) {
            setRenderPct(Math.max(0, Math.min(100, Math.round(p <= 1 ? p * 100 : p))));
          } else if (p && typeof p === "object") {
            const val = p.percent ?? p.progress;
            if (typeof val === "number" && Number.isFinite(val)) {
              setRenderPct(Math.max(0, Math.min(100, Math.round(val <= 1 ? val * 100 : val))));
            }
          }
        })
        .catch(() => {});
    }, 650);

    try {
      const res = await saiosRpc<{ path: string; duration: number; width: number; height: number }>(
        "render_video",
        { plan, renderId },
      );
      const vList = await saiosRpc<VideoRecord[]>("list_videos");
      setVideos(vList ?? []);
      const renderedRec = (vList ?? []).find((v) => v.path === res.path) ?? {
        path: res.path,
        name: res.path.split(/[\\/]/).pop() || "render.mp4",
        size: 0,
        modifiedMs: Date.now(),
      };
      const nextState: VideoWorkspaceState = {
        ...wsRef.current,
        savedRenderedVideoPath: res.path,
        previewVideo: renderedRec,
      };
      updateWs(() => nextState, { markDirty: true });
      setRenderPct(100);
      const partialNote =
        readiness.missingShots.length > 0
          ? `（本次为部分导出：跳过 ${readiness.missingShots.length} 个缺素材镜头）`
          : "";
      try {
        await persistVideoProject(nextState);
        setStatusMsg(
          `视频合成完成并已关联保存：${res.width}×${res.height} · ${res.duration.toFixed(1)}s${partialNote}`,
        );
      } catch (saveErr) {
        const reason = saveErr instanceof Error ? saveErr.message : String(saveErr);
        setPendingRenderAssoc({ videoPath: res.path, reason });
        setError(`成片 MP4 已生成并保留，但关联保存到工程失败：${reason}。可点击下方「重试关联成片」无需重渲。`);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      stopRenderProgressPoll();
      setRendering(false);
      setActiveRenderId(null);
    }
  };

  const handleDeleteVideo = async (v: VideoRecord) => {
    try {
      setError("");
      await saiosRpc("delete_video", { path: v.path });
      const vList = await saiosRpc<VideoRecord[]>("list_videos");
      setVideos(vList ?? []);
      updateWs((prev) => ({
        ...prev,
        previewVideo: prev.previewVideo?.path === v.path ? null : prev.previewVideo,
        savedRenderedVideoPath: prev.savedRenderedVideoPath === v.path ? null : prev.savedRenderedVideoPath,
      }));
      setStatusMsg(`已删除视频文件 ${v.name}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const savedProjectVideo = useMemo(
    () => (ws.savedRenderedVideoPath ? videos.find((v) => v.path === ws.savedRenderedVideoPath) ?? null : null),
    [videos, ws.savedRenderedVideoPath],
  );
  const isPreviewingProjectRender = Boolean(
    ws.previewVideo && ws.savedRenderedVideoPath && ws.previewVideo.path === ws.savedRenderedVideoPath,
  );
  const filteredPickerImgs = useMemo(() => {
    const q = imgQuery.trim().toLowerCase();
    if (!q) return historyImgs;
    return historyImgs.filter((h) => h.prompt.toLowerCase().includes(q) || h.id.toLowerCase().includes(q));
  }, [historyImgs, imgQuery]);
  const tracksWithAudio = useMemo(
    () => musicTracks.filter((t) => Boolean(t.audioPath)),
    [musicTracks],
  );

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <div className="saios-page-head">
        <div>
          <h1 className="saios-page-title">AI 视频工作室</h1>
          <p className="saios-page-subtitle">
            状态：{ORIGIN_LABELS[ws.origin]} · 单一分镜时间轴（支持关键帧 / 外部 I2V 动态段 / 选图混剪 / 配乐与字幕） · 视频库 {videos.length} 部
          </p>
        </div>
        <div className="saios-head-actions">
          <select
            aria-label="切换已保存视频工程"
            value={ws.activeVideoProjectId}
            onChange={(e) => {
              const id = e.target.value;
              if (!id) {
                handleNewEmptyProject();
                return;
              }
              const found = videoProjects.find((p) => p.id === id);
              if (found) applySavedProject(found, historyImgs, videos);
            }}
            className="saios-select"
            style={{ height: 32, fontSize: 12, minWidth: 155, width: "auto" }}
          >
            <option value="">新建 / 未保存 ({videoProjects.length} 已存)</option>
            {videoProjects.map((vp) => (
              <option key={vp.id} value={vp.id}>
                {vp.title}
              </option>
            ))}
          </select>
          <input
            type="text"
            aria-label="视频工程名称"
            value={ws.projectTitle}
            onChange={(e) => updateWs((prev) => ({ ...prev, projectTitle: e.target.value }))}
            placeholder="视频工程名称"
            className="saios-input"
            style={{ height: 32, fontSize: 12, width: 155 }}
          />
          <button type="button" onClick={handleNewEmptyProject} className="saios-btn-ghost is-sm">
            <FilePlus2 size={12} /> 新建空工程
          </button>
          <button type="button" onClick={handleApplyExample} className="saios-btn-ghost is-sm">
            载入示例
          </button>
          <span className={`saios-tag ${dirty ? "is-amber" : "is-green"}`}>
            {dirty ? "有未保存修改" : ws.activeVideoProjectId ? "已保存" : "空工程"}
          </span>
          <button
            type="button"
            disabled={savingProject}
            onClick={() => void handleSaveVideoProject()}
            className="saios-btn-primary is-sm"
          >
            <Save size={12} /> {savingProject ? "保存中…" : "保存工程"}
          </button>
          {returnThreadId && (
            <button
              type="button"
              onClick={() => navigateWithContext("dialogue", { sessionId: returnThreadId })}
              className="saios-btn-ghost is-sm"
              title="回到发起该视频的原对话继续创作"
            >
              <MessageSquare size={12} /> 返回原对话
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              const targetShot = ws.shots.find((s) => s.id === focusShotId) ?? ws.shots[0];
              navigateWithContext("dialogue", {
                projectId: pendingProjectIdRef.current ?? undefined,
                workKey: ws.activeVideoProjectId ? `video-project:${ws.activeVideoProjectId}` : undefined,
                prompt: targetShot
                  ? `请协助优化视频工程《${ws.projectTitle}》第 ${targetShot.index} 镜（${targetShot.title}）：${targetShot.visualPrompt}`
                  : `请协助规划视频工程《${ws.projectTitle}》的分镜与成片方案`,
              });
            }}
            className="saios-btn-ghost is-sm"
            title="带当前视频工程与镜头上下文交给对话中枢"
          >
            <MessageSquare size={12} /> 交给对话
          </button>
          {ws.activeVideoProjectId && (
            <button
              type="button"
              disabled={deletingProject}
              onClick={() => void handleDeleteVideoProject()}
              className="saios-btn-ghost is-sm is-danger"
              title="删除当前已保存工程"
            >
              <Trash2 size={12} />
            </button>
          )}
          <button type="button" onClick={() => void loadAll()} className="saios-btn-ghost is-sm">
            <RefreshCw size={12} /> 刷新
          </button>
        </div>
      </div>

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

      {pendingRenderAssoc && (
        <div
          className="saios-subcard"
          style={{
            borderColor: "rgb(251 191 36 / 55%)",
            padding: "10px 12px",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 10,
            flexWrap: "wrap",
            fontSize: 12,
          }}
        >
          <span style={{ color: "#fde68a" }}>
            已渲染 MP4（{pendingRenderAssoc.videoPath.split(/[\\/]/).pop()}）保留在本地，但尚未关联保存到工程：{pendingRenderAssoc.reason}
          </span>
          <button
            type="button"
            disabled={savingProject}
            onClick={() => void handleRetryAssociateRender()}
            className="saios-btn-primary is-sm"
          >
            重试关联成片（无需重渲）
          </button>
        </div>
      )}

      {i2vConflicts.length > 0 && (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          {i2vConflicts.map((c) => (
            <div
              key={c.id}
              className="saios-subcard"
              style={{
                borderColor: "rgb(251 191 36 / 55%)",
                padding: "10px 12px",
                display: "flex",
                flexDirection: "column",
                gap: 8,
                fontSize: 12,
              }}
            >
              <div style={{ color: "#fde68a", fontWeight: 600 }}>⚠ I2V 动态成品待核对：{c.message}</div>
              <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                <video
                  src={saiosAssetUrl(c.videoPath)}
                  controls
                  muted
                  style={{ width: 150, height: 84, borderRadius: 6, background: "#030816", objectFit: "cover" }}
                />
                {ws.shots.length > 0 && (
                  <select
                    aria-label="选择应用该 I2V 成品的镜头"
                    defaultValue=""
                    onChange={(e) => {
                      const targetShotId = e.target.value;
                      if (!targetShotId) return;
                      updateShot(targetShotId, { videoPath: c.videoPath });
                      setI2vConflicts((prev) => prev.filter((item) => item.id !== c.id));
                      setStatusMsg("已手动将 I2V 动态片段应用到所选镜头（请点击保存工程）");
                    }}
                    className="saios-select"
                    style={{ width: 190, height: 30, fontSize: 11.5 }}
                  >
                    <option value="">应用到当前工程指定镜头…</option>
                    {ws.shots.map((s) => (
                      <option key={s.id} value={s.id}>
                        第 {s.index} 镜 · {s.title}
                      </option>
                    ))}
                  </select>
                )}
                <button
                  type="button"
                  onClick={() => setI2vConflicts((prev) => prev.filter((item) => item.id !== c.id))}
                  className="saios-btn-ghost is-sm"
                >
                  留在视频库并忽略
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {handoffAudioOffer && ws.musicPath !== handoffAudioOffer.audioPath && (
        <div
          className="saios-subcard"
          style={{
            borderColor: "rgb(56 189 248 / 45%)",
            padding: "8px 12px",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
            flexWrap: "wrap",
            fontSize: 12,
          }}
        >
          <span style={{ color: "#bae6fd" }}>
            音乐工作台已送来配乐「{handoffAudioOffer.musicTitle || handoffAudioOffer.audioPath.split(/[\\/]/).pop()}」，可一键挂入当前工程：
          </span>
          <div style={{ display: "flex", gap: 6 }}>
            <button
              type="button"
              onClick={() => {
                updateWs((prev) => ({
                  ...prev,
                  musicPath: handoffAudioOffer.audioPath,
                  musicTitle: handoffAudioOffer.musicTitle,
                  musicTrackId: handoffAudioOffer.musicTrackId,
                }));
                setStatusMsg("已将接收的配乐应用到当前工程（记得点「保存工程」）");
              }}
              className="saios-btn-primary is-sm"
            >
              应用到此工程
            </button>
            <button type="button" onClick={() => setHandoffAudioOffer(null)} className="saios-btn-ghost is-sm">
              忽略
            </button>
          </div>
        </div>
      )}

      <div className="saios-cols-2-rail">
        <div className="saios-stack">
          <div className="saios-cols-2-media">
            {/* 视频预览面板：清晰区分「当前预览」与「本工程已保存成片」 */}
            <section className="saios-panel">
              <div className="saios-panel-head" style={{ gap: 8 }}>
                <h2
                  className="saios-panel-title"
                  title={ws.previewVideo?.name || "视频预览"}
                  style={{ minWidth: 0, flex: 1, overflow: "hidden" }}
                >
                  <Film size={14} style={{ flexShrink: 0 }} />
                  <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {ws.previewVideo?.name || "暂无预览成片"}
                  </span>
                </h2>
                {ws.previewVideo && (
                  <span className={`saios-tag ${isPreviewingProjectRender ? "is-green" : "is-cyan"}`}>
                    {isPreviewingProjectRender ? "本工程成片" : "视频库预览"}
                  </span>
                )}
              </div>
              <div className="saios-thumb" style={{ aspectRatio: "16 / 9", background: "#030816", display: "grid", placeItems: "center" }}>
                {ws.previewVideo ? (
                  <video
                    key={ws.previewVideo.path}
                    src={saiosAssetUrl(ws.previewVideo.path)}
                    controls
                    preload="metadata"
                    style={{ width: "100%", height: "100%", objectFit: "contain" }}
                  />
                ) : (
                  <div style={{ padding: 16, textAlign: "center", fontSize: 12, color: "var(--saios-muted)" }}>
                    {ws.savedRenderedVideoPath
                      ? "本工程记录的成片文件已不存在，请重新合成。"
                      : "当前工程尚未合成成片；可在下方视频库点选预览，或配齐分镜后点击合成 MP4。"}
                  </div>
                )}
              </div>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 6, flexWrap: "wrap", fontSize: 11.5, color: "var(--saios-muted)" }}>
                <span>
                  {ws.previewVideo
                    ? `${formatBytes(ws.previewVideo.size)} · ${formatUnixTime(ws.previewVideo.modifiedMs)}`
                    : "本工程成片：未生成"}
                </span>
                <div style={{ display: "flex", gap: 6 }}>
                  {savedProjectVideo && !isPreviewingProjectRender && (
                    <button
                      type="button"
                      className="saios-btn-ghost is-sm"
                      onClick={() => updateWs((prev) => ({ ...prev, previewVideo: savedProjectVideo }))}
                    >
                      <Play size={11} /> 切回本工程成片
                    </button>
                  )}
                  {ws.previewVideo && (
                    <>
                      <a
                        href={saiosAssetUrl(ws.previewVideo.path)}
                        download={ws.previewVideo.name}
                        className="saios-btn-ghost is-sm"
                        style={{ textDecoration: "none" }}
                      >
                        <Download size={12} /> 下载
                      </a>
                      <button
                        type="button"
                        onClick={() =>
                          void saiosRpc("open_path", { path: ws.previewVideo!.path }).catch((e) =>
                            setError(e instanceof Error ? e.message : String(e)),
                          )
                        }
                        className="saios-btn-ghost is-sm"
                      >
                        <FolderOpen size={12} /> 定位
                      </button>
                    </>
                  )}
                </div>
              </div>
            </section>

            {/* 创意与分镜脚本区 */}
            <section className="saios-panel" style={{ justifyContent: "space-between" }}>
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                <div className="saios-panel-head">
                  <h2 className="saios-panel-title">▤ 短片创意与分镜脚本</h2>
                  <button
                    type="button"
                    disabled={!ws.scriptText.trim()}
                    onClick={handleSyncScriptToShots}
                    className="saios-btn-ghost is-sm"
                    title="按下方每行文本同步更新结构化分镜列表"
                  >
                    同步到分镜轨
                  </button>
                </div>
                <input
                  value={ws.ideaInput}
                  onChange={(e) => updateWs((prev) => ({ ...prev, ideaInput: e.target.value }))}
                  placeholder="输入短片创意（或点顶栏「使用示例」）…"
                  className="saios-input"
                />
                <textarea
                  rows={5}
                  value={ws.scriptText}
                  onChange={(e) => updateWs((prev) => ({ ...prev, scriptText: e.target.value }))}
                  placeholder="每行一个镜头，例如：镜头1：雨夜长街远景…"
                  className="saios-textarea"
                  style={{ fontSize: 12, lineHeight: 1.55 }}
                />
              </div>
              <button
                type="button"
                disabled={scripting || !ws.ideaInput.trim()}
                onClick={() => void handleAiStoryboard()}
                className="saios-btn-primary"
              >
                <Sparkles size={13} /> {scripting ? "AI 导演拆镜中…" : "AI 导演结构化拆镜"}
              </button>
            </section>
          </div>

          {/* 单一权威分镜时间轴：每镜可生图 / 从图库选图 / 生成 I2V 动态段 / 调序 / 绑角色 */}
          <section className="saios-panel" style={{ gap: 10 }}>
            <div className="saios-panel-head" style={{ flexWrap: "wrap", gap: 8 }}>
              <div>
                <h2 className="saios-panel-title">
                  🎬 分镜时间轴 ({ws.shots.length} 镜 · 已就绪 {readyShots.length} 镜{dynamicShotCount > 0 ? `，含 ${dynamicShotCount} 段动态 I2V` : ""})
                </h2>
              </div>
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
                <button
                  type="button"
                  onClick={() =>
                    updateWs((prev) => ({
                      ...prev,
                      shots: [...prev.shots, createEmptyShot(prev.shots.length + 1)],
                    }))
                  }
                  className="saios-btn-ghost is-sm"
                >
                  <Plus size={12} /> 新增空白镜头
                </button>
                <button
                  type="button"
                  onClick={() => setPickingShotId("__APPEND__")}
                  className="saios-btn-ghost is-sm"
                >
                  <ImageIcon size={12} /> 从图库追加镜头 ({historyImgs.length})
                </button>
              </div>
            </div>

            {characters.length > 0 && (
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center", fontSize: 11.5 }}>
                <span style={{ color: "var(--saios-muted)" }}>全局角色锚点：</span>
                {characters.map((ch) => {
                  const active = ws.boundCharacterIds.includes(ch.id);
                  return (
                    <button
                      key={ch.id}
                      type="button"
                      onClick={() =>
                        updateWs((prev) => ({
                          ...prev,
                          boundCharacterIds: prev.boundCharacterIds.includes(ch.id)
                            ? prev.boundCharacterIds.filter((id) => id !== ch.id)
                            : [...prev.boundCharacterIds, ch.id],
                        }))
                      }
                      className={`saios-pill ${active ? "is-active" : ""}`}
                    >
                      {ch.name}
                      {ch.turnaroundPath ? " (三视图)" : ch.avatarPath ? " (立绘)" : " (无图)"}
                    </button>
                  );
                })}
              </div>
            )}

            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              {ws.shots.length === 0 ? (
                <div className="saios-subcard" style={{ fontSize: 12, color: "var(--saios-muted)", textAlign: "center", padding: 18 }}>
                  当前工程暂无分镜。可点击「新增空白镜头」「从图库追加镜头」，或在上方输入创意后点击「AI 导演结构化拆镜」。
                </div>
              ) : (
                ws.shots.map((shot, idx) => {
                  const boundChar = characters.find((c) => c.id === shot.characterId);
                  const shotRoute = routeShotGenerationEngine(
                    shot,
                    Boolean((shot.dialogue ?? "").trim() && boundChar?.voiceId),
                  );
                  const isBusy = shotBusyId === shot.id;
                  return (
                    <div
                      key={shot.id}
                      id={`video-shot-${shot.id}`}
                      className="saios-subcard"
                      style={{
                        display: "grid",
                        gridTemplateColumns: "130px minmax(0, 1fr)",
                        gap: 10,
                        padding: 10,
                        ...(focusShotId === shot.id ? { outline: "2px solid #60a5fa", outlineOffset: 2 } : {}),
                      }}
                    >
                      <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
                        <div className="saios-thumb" style={{ width: 130, height: 76, background: "#050b1c", display: "grid", placeItems: "center" }}>
                          {shot.videoPath ? (
                            <video
                              src={saiosAssetUrl(shot.videoPath)}
                              muted
                              loop
                              autoPlay
                              playsInline
                              style={{ width: "100%", height: "100%", objectFit: "cover" }}
                            />
                          ) : shot.keyframePath ? (
                            <img src={saiosAssetUrl(shot.keyframePath)} alt={shot.title} style={{ objectFit: "cover" }} />
                          ) : (
                            <div style={{ fontSize: 10.5, color: "var(--saios-muted)", textAlign: "center", padding: 6 }}>
                              待选图或生成关键帧
                            </div>
                          )}
                          {shot.videoPath && (
                            <span
                              className="saios-tag is-green"
                              style={{ position: "absolute", left: 4, top: 4, fontSize: 9.5 }}
                            >
                              动态 I2V
                            </span>
                          )}
                        </div>
                        <div style={{ display: "flex", gap: 4 }}>
                          <button
                            type="button"
                            disabled={shotBusyId !== null}
                            onClick={() => void handleGenerateShotKeyframe(shot.id)}
                            className="saios-btn-ghost is-sm"
                            style={{ flex: 1, height: 24, padding: "0 4px", fontSize: 10.5 }}
                          >
                            {isBusy && shotBusyKind === "keyframe" ? "绘制…" : shot.keyframePath ? "重绘" : "生图"}
                          </button>
                          <button
                            type="button"
                            disabled={shotBusyId !== null}
                            onClick={() => setPickingShotId(shot.id)}
                            className="saios-btn-ghost is-sm"
                            style={{ flex: 1, height: 24, padding: "0 4px", fontSize: 10.5 }}
                          >
                            选图
                          </button>
                        </div>
                        {shot.keyframePath && (
                          isBusy && shotBusyKind === "i2v" ? (
                            <button
                              type="button"
                              onClick={() => i2vAbortRef.current?.abort()}
                              className="saios-btn-ghost is-sm is-danger"
                              style={{ width: "100%", height: 24, fontSize: 10.5 }}
                            >
                              <Square size={10} /> 停止等待 I2V
                            </button>
                          ) : (
                            <div style={{ display: "flex", gap: 4 }}>
                              <button
                                type="button"
                                disabled={shotBusyId !== null}
                                onClick={() => void handleGenerateShotI2v(shot.id)}
                                className="saios-btn-ghost is-sm"
                                style={{ flex: 1, height: 24, padding: "0 4px", fontSize: 10.5 }}
                                title="调用 muse2api 图生视频生成动态片段并回填到本镜"
                              >
                                <Film size={10} /> {shot.videoPath ? "重算 I2V" : "外部 I2V"}
                              </button>
                              {shot.videoPath && (
                                <button
                                  type="button"
                                  onClick={() => updateShot(shot.id, { videoPath: null })}
                                  className="saios-btn-ghost is-sm"
                                  style={{ height: 24, padding: "0 5px", fontSize: 10 }}
                                  title="移除动态段，退回静态关键帧"
                                >
                                  回静图
                                </button>
                              )}
                            </div>
                          )
                        )}
                      </div>

                      <div style={{ display: "flex", flexDirection: "column", gap: 6, minWidth: 0 }}>
                        <div style={{ display: "flex", gap: 5, flexWrap: "wrap", alignItems: "center" }}>
                          <span className="saios-tag">#{shot.index}</span>
                          <span
                            className={`saios-tag ${shot.videoPath ? "is-green" : shotRoute.executableLocally ? "is-cyan" : "is-amber"}`}
                            title={shotRoute.reason}
                          >
                            {shot.videoPath ? "已挂动态段" : shotRoute.executableLocally ? "FFmpeg/I2V 可执行" : "本地以 FFmpeg 兜底"}
                          </span>
                          <input
                            value={shot.title}
                            onChange={(e) => updateShot(shot.id, { title: e.target.value })}
                            className="saios-input"
                            style={{ height: 27, fontSize: 12, width: 120 }}
                            placeholder="镜头名称"
                          />
                          <select
                            value={shot.cameraMotion}
                            onChange={(e) => updateShot(shot.id, { cameraMotion: e.target.value as ShotMotion })}
                            className="saios-select"
                            style={{ height: 27, fontSize: 11.5, width: 92 }}
                          >
                            {MOTION_OPTIONS.map((m) => (
                              <option key={m.value} value={m.value}>
                                运镜：{m.label}
                              </option>
                            ))}
                          </select>
                          <input
                            type="number"
                            min={1}
                            max={15}
                            value={shot.duration}
                            onChange={(e) => updateShot(shot.id, { duration: Math.max(1, Math.min(15, Number(e.target.value) || 3)) })}
                            className="saios-input"
                            style={{ height: 27, fontSize: 11.5, width: 58 }}
                            title="镜头时长（1–15 秒）"
                          />
                          <select
                            value={shot.characterId ?? ""}
                            onChange={(e) => updateShot(shot.id, { characterId: e.target.value || null })}
                            className="saios-select"
                            style={{ height: 27, fontSize: 11.5, width: 118 }}
                          >
                            <option value="">不绑角色</option>
                            {characters.map((ch) => (
                              <option key={ch.id} value={ch.id}>
                                {ch.name}
                              </option>
                            ))}
                          </select>
                          <div style={{ display: "flex", gap: 3, marginLeft: "auto" }}>
                            <button
                              type="button"
                              aria-label="上移镜头"
                              disabled={idx === 0}
                              onClick={() => moveShot(idx, -1)}
                              className="saios-btn-ghost is-icon"
                              style={{ width: 24, height: 24 }}
                            >
                              <ArrowUp size={11} />
                            </button>
                            <button
                              type="button"
                              aria-label="下移镜头"
                              disabled={idx === ws.shots.length - 1}
                              onClick={() => moveShot(idx, 1)}
                              className="saios-btn-ghost is-icon"
                              style={{ width: 24, height: 24 }}
                            >
                              <ArrowDown size={11} />
                            </button>
                            <button
                              type="button"
                              aria-label="删除镜头"
                              onClick={() =>
                                updateWs((prev) => ({
                                  ...prev,
                                  shots: prev.shots
                                    .filter((s) => s.id !== shot.id)
                                    .map((s, i) => ({ ...s, index: i + 1 })),
                                }))
                              }
                              className="saios-btn-ghost is-icon is-danger"
                              style={{ width: 24, height: 24 }}
                            >
                              <X size={11} />
                            </button>
                          </div>
                        </div>
                        <input
                          value={shot.visualPrompt}
                          onChange={(e) => updateShot(shot.id, { visualPrompt: e.target.value })}
                          className="saios-input"
                          style={{ height: 27, fontSize: 12 }}
                          placeholder={`第 ${idx + 1} 镜画面提示词…`}
                        />
                        <input
                          value={shot.dialogue}
                          onChange={(e) => updateShot(shot.id, { dialogue: e.target.value })}
                          className="saios-input"
                          style={{ height: 27, fontSize: 12 }}
                          placeholder={`第 ${idx + 1} 镜旁白/字幕（关闭字幕烧录时不会压入画面）…`}
                        />
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </section>

          {/* 本地视频库 */}
          <section className="saios-panel">
            <div className="saios-panel-head">
              <h2 className="saios-panel-title">本地已生成视频库 ({loading && videos.length === 0 ? "…" : videos.length})</h2>
              <span style={{ fontSize: 11, color: "var(--saios-muted)" }}>点选仅切换上方预览，不会改写当前工程的已保存成片引用</span>
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 7, maxHeight: 210, overflowY: "auto" }}>
              {videos.length === 0 ? (
                <div style={{ fontSize: 12, color: "var(--saios-muted)" }}>暂无本地成片文件。</div>
              ) : (
                videos.map((v) => {
                  const isProjectOwned = ws.savedRenderedVideoPath === v.path;
                  return (
                    <div
                      key={v.path}
                      onClick={() => updateWs((prev) => ({ ...prev, previewVideo: v }), { markDirty: false })}
                      className={`saios-subcard is-clickable ${ws.previewVideo?.path === v.path ? "is-active" : ""}`}
                      style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", cursor: "pointer" }}
                    >
                      <div style={{ minWidth: 0 }}>
                        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                          <span style={{ fontSize: 12.5, fontWeight: 600, color: "#fff", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                            {v.name}
                          </span>
                          {isProjectOwned && <span className="saios-tag is-green">本工程成片</span>}
                        </div>
                        <div style={{ fontSize: 11, color: "var(--saios-muted)" }}>
                          {formatBytes(v.size)} · {formatUnixTime(v.modifiedMs)}
                        </div>
                      </div>
                      <button
                        type="button"
                        aria-label={`删除 ${v.name}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleDeleteVideo(v);
                        }}
                        className="saios-btn-ghost is-icon is-danger"
                      >
                        <Trash2 size={12} />
                      </button>
                    </div>
                  );
                })
              )}
            </div>
          </section>
        </div>

        {/* 右栏：合成参数、配乐、字幕开关、质检与带进度渲染 */}
        <aside className="saios-panel" style={{ height: "100%" }}>
          <h2 className="saios-panel-title">⚙ 合成与音画参数</h2>

          <div>
            <div className="saios-field-label"><span>画幅比例</span></div>
            <div className="saios-grid-3" style={{ gap: 6 }}>
              {["16:9", "9:16", "1:1"].map((r) => (
                <button
                  key={r}
                  type="button"
                  onClick={() => updateWs((prev) => ({ ...prev, ratio: r }))}
                  className={`saios-pill ${ws.ratio === r ? "is-active" : ""}`}
                >
                  {r}
                </button>
              ))}
            </div>
          </div>

          <div>
            <div className="saios-field-label"><span>转场风格</span></div>
            <select
              value={ws.transition}
              onChange={(e) => updateWs((prev) => ({ ...prev, transition: e.target.value }))}
              className="saios-select"
            >
              {TRANSITION_OPTIONS.map((t) => (
                <option key={t.value} value={t.value}>{t.label}</option>
              ))}
            </select>
          </div>

          {ws.transition !== "none" && ws.transition !== "fade" && (
            <div>
              <div className="saios-field-label"><span>转场重叠时长</span><strong>{ws.transitionDuration.toFixed(1)}s</strong></div>
              <input
                type="range"
                min={0.2}
                max={2.0}
                step={0.1}
                value={ws.transitionDuration}
                onChange={(e) => updateWs((prev) => ({ ...prev, transitionDuration: Number(e.target.value) }))}
                className="saios-range"
              />
            </div>
          )}

          <div className="saios-grid-2" style={{ gap: 8 }}>
            <div>
              <div className="saios-field-label"><span>帧率</span></div>
              <select
                value={ws.fps}
                onChange={(e) => updateWs((prev) => ({ ...prev, fps: Number(e.target.value) as 24 | 25 | 30 }))}
                className="saios-select"
              >
                <option value={24}>24 fps</option>
                <option value={25}>25 fps</option>
                <option value={30}>30 fps</option>
              </select>
            </div>
            <div>
              <div className="saios-field-label"><span>画面适配</span></div>
              <select
                value={ws.fit}
                onChange={(e) => updateWs((prev) => ({ ...prev, fit: e.target.value as "cover" | "contain" }))}
                className="saios-select"
              >
                <option value="cover">铺满裁切</option>
                <option value="contain">完整留边</option>
              </select>
            </div>
          </div>

          {/* 字幕与配乐控制 */}
          <div style={{ display: "flex", flexDirection: "column", gap: 8, borderTop: "1px solid var(--saios-line)", paddingTop: 10 }}>
            <button
              type="button"
              onClick={() => updateWs((prev) => ({ ...prev, burnSubtitles: !prev.burnSubtitles }))}
              aria-pressed={ws.burnSubtitles}
              className="saios-switch-row"
              style={{ background: "none", border: 0, padding: 0, font: "inherit", cursor: "pointer", textAlign: "left" }}
            >
              <span>烧录分镜旁白字幕</span>
              <span className={`saios-switch ${ws.burnSubtitles ? "is-on" : ""}`} aria-hidden="true" />
            </button>

            <div>
              <div className="saios-field-label">
                <span><Music size={11} style={{ display: "inline", marginRight: 4 }} />背景配乐（BGM）</span>
                {ws.musicPath && (
                  <button
                    type="button"
                    onClick={() =>
                      updateWs((prev) => ({
                        ...prev,
                        musicPath: null,
                        musicTitle: null,
                        musicTrackId: null,
                      }))
                    }
                    className="saios-btn-ghost is-sm is-danger"
                    style={{ height: 20, fontSize: 10, padding: "0 6px" }}
                  >
                    移除配乐
                  </button>
                )}
              </div>
              <select
                aria-label="选择背景配乐"
                value={ws.musicPath ?? ""}
                onChange={(e) => {
                  const pickedPath = e.target.value || null;
                  const matchedTrack = pickedPath
                    ? tracksWithAudio.find((t) => t.audioPath === pickedPath)
                    : null;
                  updateWs((prev) => ({
                    ...prev,
                    musicPath: pickedPath,
                    musicTitle: matchedTrack?.title ?? (pickedPath ? prev.musicTitle : null),
                    musicTrackId: matchedTrack?.id ?? (pickedPath ? prev.musicTrackId : null),
                  }));
                }}
                className="saios-select"
                style={{ fontSize: 11.5 }}
              >
                <option value="">无背景配乐</option>
                {ws.musicPath && !tracksWithAudio.some((t) => t.audioPath === ws.musicPath) && (
                  <option value={ws.musicPath}>
                    已接收配乐：{ws.musicTitle || ws.musicPath.split(/[\\/]/).pop()}
                  </option>
                )}
                {tracksWithAudio.map((t) => (
                  <option key={t.id} value={t.audioPath!}>
                    {t.title} ({t.bpm} BPM)
                  </option>
                ))}
              </select>
            </div>

            {ws.musicPath && (
              <div className="saios-subcard" style={{ padding: 8, gap: 6 }}>
                <div style={{ fontSize: 11, color: "#9cf7d1", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  ♪ 已选配乐：{ws.musicTitle || ws.musicPath.split(/[\\/]/).pop()}
                </div>
                <audio
                  key={ws.musicPath}
                  src={saiosAssetUrl(ws.musicPath)}
                  controls
                  preload="metadata"
                  style={{ width: "100%", height: 30 }}
                />
                <div className="saios-field-label">
                  <span>配乐音量</span>
                  <strong>{Math.round(ws.musicVolume * 100)}%</strong>
                </div>
                <input
                  type="range"
                  min={0.1}
                  max={1}
                  step={0.05}
                  value={ws.musicVolume}
                  onChange={(e) => updateWs((prev) => ({ ...prev, musicVolume: Number(e.target.value) }))}
                  className="saios-range"
                />
              </div>
            )}
          </div>

          {/* 导出前逐镜清单与检查 */}
          <div className="saios-subcard" style={{ padding: 10, gap: 6 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 12 }}>
              <span style={{ fontWeight: 700, color: "#fff" }}>导出前清单</span>
              <span style={{ color: readiness.canFullExport ? "#34d399" : "#fbbf24", fontWeight: 700 }}>
                {readiness.readyShots.length}/{readiness.totalShots} 镜就绪 · {criticReport.score} 分
              </span>
            </div>
            {ws.shots.length > 0 ? (
              <div style={{ display: "flex", flexDirection: "column", gap: 4, maxHeight: 130, overflowY: "auto" }}>
                {ws.shots.map((s) => {
                  const statusKind = s.videoPath ? "video" : s.keyframePath ? "image" : "missing";
                  return (
                    <div
                      key={s.id}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 6,
                        fontSize: 11,
                        padding: "3px 6px",
                        borderRadius: 6,
                        background: "rgb(6 14 32 / 70%)",
                      }}
                    >
                      <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                        #{s.index} {s.title} ({s.duration}s)
                      </span>
                      {statusKind === "missing" ? (
                        <button
                          type="button"
                          onClick={() => {
                            setFocusShotId(s.id);
                            setPickingShotId(s.id);
                          }}
                          className="saios-btn-ghost is-sm"
                          style={{ height: 20, fontSize: 10, padding: "0 6px", color: "#fda4af" }}
                        >
                          缺素材 · 补选
                        </button>
                      ) : (
                        <span className={`saios-tag ${statusKind === "video" ? "is-green" : "is-cyan"}`} style={{ fontSize: 9.5 }}>
                          {statusKind === "video" ? "动态视频" : "静态帧"}
                        </span>
                      )}
                    </div>
                  );
                })}
              </div>
            ) : (
              <div style={{ fontSize: 11, color: "var(--saios-muted)" }}>尚无分镜，请先添加或拆镜。</div>
            )}
            {criticReport.issues.filter((i) => i.severity === "warn").slice(0, 2).map((iss, idx) => (
              <div key={idx} style={{ display: "flex", alignItems: "flex-start", gap: 5, fontSize: 10.5, color: "#fde68a" }}>
                <AlertTriangle size={11} style={{ flexShrink: 0, marginTop: 2 }} />
                <span>{iss.message}</span>
              </div>
            ))}
          </div>

          {/* 合成进度与执行 */}
          <div style={{ marginTop: "auto", display: "flex", flexDirection: "column", gap: 8 }}>
            <div style={{ fontSize: 11, color: "var(--saios-muted)", lineHeight: 1.5 }}>
              待渲染：{readiness.readyShots.length} 镜（{dynamicShotCount} 段动态 + {readiness.keyframeCount} 张静图）·
              预计总长 {readiness.totalDurationSec.toFixed(1)}s ·
              配乐：{ws.musicPath ? ws.musicTitle || ws.musicPath.split(/[\\/]/).pop() : "无"}
            </div>
            {readiness.canPartialExport && (
              <label
                style={{
                  display: "flex",
                  alignItems: "flex-start",
                  gap: 6,
                  fontSize: 11,
                  color: "#fde68a",
                  cursor: "pointer",
                  padding: "6px 8px",
                  borderRadius: 8,
                  background: "rgb(146 64 14 / 22%)",
                  border: "1px solid rgb(251 191 36 / 35%)",
                }}
              >
                <input
                  type="checkbox"
                  checked={allowPartialExport}
                  onChange={(e) => setAllowPartialExport(e.target.checked)}
                />
                <span>
                  仍有 {readiness.missingShots.length} 个镜头缺素材；我确认仅导出已就绪的 {readiness.readyShots.length} 个镜头
                </span>
              </label>
            )}
            {rendering && (
              <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
                <div className="saios-progress-track">
                  <div
                    className="saios-progress-fill"
                    style={{ width: renderPct !== null ? `${renderPct}%` : "100%", opacity: renderPct !== null ? 1 : 0.45 }}
                  />
                </div>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 11, color: "var(--saios-cyan)" }}>
                  <span>{renderPct !== null ? `FFmpeg 合成中 ${renderPct}%` : "FFmpeg 合成处理中（等待进度回传）…"}</span>
                  <button type="button" onClick={() => void handleCancelRender()} className="saios-btn-ghost is-sm is-danger" style={{ height: 22, fontSize: 10.5 }}>
                    <Square size={10} /> 取消渲染
                  </button>
                </div>
              </div>
            )}
            <button
              type="button"
              disabled={
                rendering ||
                readyShots.length === 0 ||
                (readiness.missingShots.length > 0 && !allowPartialExport)
              }
              onClick={() => void handleRenderMp4()}
              className="saios-btn-primary is-lg"
            >
              <Film size={14} />{" "}
              {rendering
                ? "合成渲染中…"
                : readiness.missingShots.length > 0 && !allowPartialExport
                  ? `请补齐 ${readiness.missingShots.length} 个缺失镜头或勾选部分导出`
                  : `合成成片 MP4 (${readyShots.length} 镜)`}
            </button>
          </div>
        </aside>
      </div>

      {/* 全量图库选图弹窗（给指定分镜绑定关键帧，或追加为新镜头） */}
      {pickingShotId && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="从图库选择分镜图片"
          onClick={() => setPickingShotId(null)}
          style={{ position: "fixed", inset: 0, zIndex: 130, background: "rgb(2 7 18 / 80%)", display: "grid", placeItems: "center", padding: 24 }}
        >
          <div className="saios-panel" onClick={(e) => e.stopPropagation()} style={{ width: "min(760px, 100%)", maxHeight: "84vh", gap: 10 }}>
            <div className="saios-panel-head">
              <h3 className="saios-panel-title">
                {pickingShotId === "__APPEND__" ? "从图库追加新镜头" : "为当前分镜选择关键帧图片"}（共 {filteredPickerImgs.length} 张）
              </h3>
              <button type="button" onClick={() => setPickingShotId(null)} className="saios-btn-ghost is-sm">关闭</button>
            </div>
            <input
              value={imgQuery}
              onChange={(e) => setImgQuery(e.target.value)}
              placeholder="按提示词筛选图库素材…"
              className="saios-input"
              style={{ height: 30, fontSize: 12 }}
            />
            <div className="saios-grid-4" style={{ overflowY: "auto", maxHeight: "58vh", paddingRight: 4 }}>
              {filteredPickerImgs.map((img) => (
                <button
                  key={img.id}
                  type="button"
                  onClick={() => {
                    if (pickingShotId === "__APPEND__") {
                      updateWs((prev) => ({
                        ...prev,
                        shots: [
                          ...prev.shots,
                          createEmptyShot(prev.shots.length + 1, img.prompt.slice(0, 30), img.assetPath),
                        ],
                      }));
                      setStatusMsg("已从图库追加 1 个新分镜");
                    } else {
                      updateShot(pickingShotId, { keyframePath: img.assetPath });
                      setStatusMsg("已为目标分镜更新关键帧图片");
                    }
                    setPickingShotId(null);
                  }}
                  className="saios-subcard is-clickable"
                  style={{ padding: 5, gap: 4 }}
                >
                  <div className="saios-thumb" style={{ height: 84, background: "#050d20" }}>
                    <img src={saiosAssetUrl(img.assetPath)} alt={img.prompt} style={{ objectFit: "contain" }} />
                  </div>
                  <div style={{ fontSize: 10.5, color: "#dce8ff", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", width: "100%" }}>
                    {img.prompt || img.id}
                  </div>
                </button>
              ))}
              {filteredPickerImgs.length === 0 && (
                <div style={{ gridColumn: "1 / -1", textAlign: "center", padding: 20, fontSize: 12, color: "var(--saios-muted)" }}>
                  没有匹配的图片素材，请先在「AI 生图」中生成或清空筛选词。
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
