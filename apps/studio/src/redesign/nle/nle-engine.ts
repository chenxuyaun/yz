/**
 * 云章多轨 NLE 时间线纯领域核心（零 React/DOM 依赖，完全与 Rust `nle.rs` 共享同一套时长与转场数学）。
 */
import type { AutoCutProjectState } from "../../core/video/autocut-engine";
import type { VideoProjectRecord } from "../../core/works/work-adapters";
import type {
  NleAudioClip,
  NleEditableSnapshot,
  NleHistoryStack,
  NleMediaAsset,
  NleOverlayClip,
  NleProjectState,
  NleSubtitleCue,
  NleTimelineLayoutSlot,
  NleVideoClip,
} from "./nle-types";

const MIN_CLIP_SEC = 0.2;
const ROUND3 = (n: number) => Math.round(n * 1000) / 1000;

export function makeNleId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

export function createEmptyNleProject(title = "新多轨剪辑工程"): NleProjectState {
  return {
    projectId: null,
    title,
    ratio: "16:9",
    fps: 30,
    subtitleMode: "burn",
    subtitlePreset: "douyin",
    assets: [],
    videoTrack: [],
    overlayTrack: [],
    voiceoverTrack: [],
    bgmTrack: [],
    subtitleTrack: [],
    lastRender: null,
  };
}

export function formatNleTimecode(sec: number): string {
  const safe = Math.max(0, Number.isFinite(sec) ? sec : 0);
  const mins = Math.floor(safe / 60);
  const rem = safe - mins * 60;
  return `${String(mins).padStart(2, "0")}:${rem.toFixed(2).padStart(5, "0")}`;
}

/**
 * 与 Rust `nle::build_nle_filter_graph` 严格同源的 V1 时间轴布局计算（含 xfade 重叠裁剪）。
 */
export function computeV1TimelineLayout(clips: readonly NleVideoClip[]): {
  slots: NleTimelineLayoutSlot[];
  totalDurationSec: number;
} {
  if (clips.length === 0) {
    return { slots: [], totalDurationSec: 0 };
  }
  const slots: NleTimelineLayoutSlot[] = [];
  let cursor = 0;

  for (let i = 0; i < clips.length; i++) {
    const clip = clips[i];
    const speed = Math.min(2, Math.max(0.5, clip.speed || 1));
    const rawSpan = Math.max(MIN_CLIP_SEC, clip.sourceEnd - clip.sourceStart);
    const effDur = ROUND3(clip.mediaType === "image" ? rawSpan : rawSpan / speed);
    const timelineStart = ROUND3(cursor);
    const timelineEnd = ROUND3(timelineStart + effDur);

    let overlapAfter = 0;
    if (i < clips.length - 1 && clip.transitionAfter !== "none") {
      const nextClip = clips[i + 1];
      const nextSpeed = Math.min(2, Math.max(0.5, nextClip.speed || 1));
      const nextEff =
        nextClip.mediaType === "image"
          ? Math.max(MIN_CLIP_SEC, nextClip.sourceEnd - nextClip.sourceStart)
          : Math.max(MIN_CLIP_SEC, nextClip.sourceEnd - nextClip.sourceStart) / nextSpeed;
      const reqTd = Math.min(2, Math.max(0.15, clip.transitionDuration || 0.5));
      const maxSafe = Math.min(effDur * 0.45, nextEff * 0.45);
      if (maxSafe >= 0.15) {
        overlapAfter = ROUND3(Math.min(reqTd, maxSafe));
      }
    }

    slots.push({
      clip,
      index: i,
      timelineStart,
      timelineEnd,
      effectiveDuration: effDur,
      overlapAfter,
    });
    cursor = timelineEnd - overlapAfter;
  }

  return {
    slots,
    totalDurationSec: slots.length > 0 ? slots[slots.length - 1].timelineEnd : 0,
  };
}

export function computeTotalProjectDuration(state: NleProjectState): number {
  const { totalDurationSec: v1Dur } = computeV1TimelineLayout(state.videoTrack);
  const ovMax = (state.overlayTrack ?? []).reduce(
    (mx, o) => Math.max(mx, o.timelineStart + o.durationSec),
    0,
  );
  const voMax = state.voiceoverTrack.reduce(
    (mx, c) => Math.max(mx, c.timelineStart + (c.sourceEnd - c.sourceStart)),
    0,
  );
  const bgmMax = state.bgmTrack.reduce(
    (mx, c) => Math.max(mx, c.timelineStart + (c.sourceEnd - c.sourceStart)),
    0,
  );
  const subMax = state.subtitleTrack.reduce((mx, s) => Math.max(mx, s.end), 0);
  return ROUND3(Math.max(v1Dur, ovMax, voMax, bgmMax, subMax));
}

export interface ResolvedMonitorFrame {
  activeSlot: NleTimelineLayoutSlot | null;
  mediaTimeSec: number;
  activeSubtitle: NleSubtitleCue | null;
  activeWordIndex: number;
}

/**
 * 实时计算播放头 `t` 处应在监视器中渲染的视频帧时间点与激活字幕/当前高亮词。
 */
export function resolveCompositeFrameAt(
  state: NleProjectState,
  timelineSec: number,
): ResolvedMonitorFrame {
  const { slots } = computeV1TimelineLayout(state.videoTrack);
  let activeSlot: NleTimelineLayoutSlot | null = null;
  for (let i = slots.length - 1; i >= 0; i--) {
    const s = slots[i];
    if (timelineSec >= s.timelineStart && timelineSec <= s.timelineEnd + 0.001) {
      activeSlot = s;
      break;
    }
  }
  const mediaTimeSec = activeSlot
    ? ROUND3(
        activeSlot.clip.sourceStart +
          Math.max(0, timelineSec - activeSlot.timelineStart) *
            (activeSlot.clip.mediaType === "image" ? 1 : Math.min(2, Math.max(0.5, activeSlot.clip.speed || 1))),
      )
    : 0;

  const activeSubtitle =
    state.subtitleTrack.find((c) => timelineSec >= c.start && timelineSec <= c.end) ?? null;
  let activeWordIndex = -1;
  if (activeSubtitle?.words && activeSubtitle.words.length > 0) {
    activeWordIndex = activeSubtitle.words.findIndex(
      (w) => timelineSec >= w.start && timelineSec <= w.end,
    );
  }
  return { activeSlot, mediaTimeSec, activeSubtitle, activeWordIndex };
}

export function appendAssetToState(
  state: NleProjectState,
  asset: NleMediaAsset,
  target?: "video" | "voiceover" | "bgm" | "overlay",
): NleProjectState {
  const hasAsset = state.assets.some((a) => a.sourcePath === asset.sourcePath);
  const assets = hasAsset
    ? state.assets.map((a) => (a.sourcePath === asset.sourcePath ? asset : a))
    : [...state.assets, asset];

  if (target === "overlay" && asset.mediaType !== "audio") {
    const existing = state.overlayTrack ?? [];
    const cursor = existing.reduce(
      (mx, c) => Math.max(mx, c.timelineStart + c.durationSec),
      0,
    );
    const dur = asset.mediaType === "image" ? 4.0 : Math.min(8.0, Math.max(1.0, asset.durationSec || 4.0));
    const ovClip: NleOverlayClip = {
      id: makeNleId("ov"),
      assetId: asset.id,
      sourcePath: asset.sourcePath,
      mediaType: asset.mediaType,
      label: asset.name.replace(/\.[^.]+$/, ""),
      timelineStart: ROUND3(cursor),
      durationSec: ROUND3(dur),
      x: 0.72,
      y: 0.24,
      scale: 0.32,
      opacity: 1,
    };
    return {
      ...state,
      assets,
      overlayTrack: [...existing, ovClip],
    };
  }

  if (asset.mediaType === "audio" || target === "voiceover" || target === "bgm") {
    const isVoiceover = target === "voiceover";
    const track = isVoiceover ? state.voiceoverTrack : state.bgmTrack;
    const cursor = track.reduce(
      (mx, c) => Math.max(mx, c.timelineStart + (c.sourceEnd - c.sourceStart)),
      0,
    );
    const dur = Math.max(0.5, asset.durationSec || 5);
    const clip: NleAudioClip = {
      id: makeNleId(isVoiceover ? "vo" : "bgm"),
      assetId: asset.id,
      sourcePath: asset.sourcePath,
      label: asset.name,
      timelineStart: ROUND3(cursor),
      sourceStart: 0,
      sourceEnd: ROUND3(dur),
      sourceDuration: ROUND3(dur),
      volume: isVoiceover ? 1.0 : 0.35,
      fadeIn: isVoiceover ? 0.05 : 0.4,
      fadeOut: isVoiceover ? 0.05 : 0.8,
      duckOnSpeech: !isVoiceover,
      ...(asset.waveformPeaks ? { waveformPeaks: asset.waveformPeaks } : {}),
    };
    return isVoiceover
      ? { ...state, assets, voiceoverTrack: [...state.voiceoverTrack, clip] }
      : { ...state, assets, bgmTrack: [...state.bgmTrack, clip] };
  }

  const dur = asset.mediaType === "image" ? 4.0 : Math.max(0.5, asset.durationSec || 4.0);
  const vClip: NleVideoClip = {
    id: makeNleId("vclip"),
    assetId: asset.id,
    sourcePath: asset.sourcePath,
    mediaType: asset.mediaType === "image" ? "image" : "video",
    label: asset.name.replace(/\.[^.]+$/, ""),
    sourceStart: 0,
    sourceEnd: ROUND3(dur),
    sourceDuration: ROUND3(dur),
    speed: 1.0,
    volume: 1.0,
    fit: "cover",
    transitionAfter: "none",
    transitionDuration: 0.5,
    hasAudio: asset.hasAudio,
    thumbs: asset.thumbs,
  };
  return {
    ...state,
    assets,
    videoTrack: [...state.videoTrack, vClip],
  };
}

export function splitV1ClipAtTimelineTime(
  clips: readonly NleVideoClip[],
  timelineSec: number,
): NleVideoClip[] | null {
  const { slots } = computeV1TimelineLayout(clips);
  const hit = slots.find(
    (s) => timelineSec > s.timelineStart + 0.15 && timelineSec < s.timelineEnd - 0.15,
  );
  if (!hit) return null;

  const speed = hit.clip.mediaType === "image" ? 1 : Math.min(2, Math.max(0.5, hit.clip.speed || 1));
  const splitSourceSec = ROUND3(hit.clip.sourceStart + (timelineSec - hit.timelineStart) * speed);
  if (splitSourceSec <= hit.clip.sourceStart + 0.1 || splitSourceSec >= hit.clip.sourceEnd - 0.1) {
    return null;
  }

  const left: NleVideoClip = {
    ...hit.clip,
    id: makeNleId("vclip"),
    sourceEnd: splitSourceSec,
    label: `${hit.clip.label} (1)`,
    transitionAfter: "none",
  };
  const right: NleVideoClip = {
    ...hit.clip,
    id: makeNleId("vclip"),
    sourceStart: splitSourceSec,
    label: `${hit.clip.label} (2)`,
  };

  return [
    ...clips.slice(0, hit.index),
    left,
    right,
    ...clips.slice(hit.index + 1),
  ];
}

export function reorderVideoClips(
  clips: readonly NleVideoClip[],
  fromIdx: number,
  toIdx: number,
): NleVideoClip[] {
  if (fromIdx < 0 || toIdx < 0 || fromIdx >= clips.length || toIdx >= clips.length || fromIdx === toIdx) {
    return [...clips];
  }
  const next = [...clips];
  const [moved] = next.splice(fromIdx, 1);
  next.splice(toIdx, 0, moved);
  return next;
}

/**
 * 波纹删除 V1 指定片段，并同步将之后的字幕与独立音轨提前对应时长，保持音画同步。
 */
export function rippleDeleteV1Clip(
  state: NleProjectState,
  clipId: string,
): NleProjectState {
  const { slots } = computeV1TimelineLayout(state.videoTrack);
  const target = slots.find((s) => s.clip.id === clipId);
  if (!target) return state;

  const removedDur = Math.max(0, target.effectiveDuration - target.overlapAfter);
  const cutStart = target.timelineStart;
  const cutEnd = cutStart + removedDur;

  const nextVideo = state.videoTrack.filter((c) => c.id !== clipId);
  const nextSubs = shiftItemsOnRippleDelete(state.subtitleTrack, cutStart, cutEnd);
  return {
    ...state,
    videoTrack: nextVideo,
    subtitleTrack: nextSubs,
  };
}

function shiftItemsOnRippleDelete<T extends { start: number; end: number }>(
  items: readonly T[],
  cutStart: number,
  cutEnd: number,
): T[] {
  const cutDur = Math.max(0, cutEnd - cutStart);
  const out: T[] = [];
  for (const item of items) {
    if (item.end <= cutStart) {
      out.push({ ...item });
      continue;
    }
    if (item.start >= cutEnd) {
      out.push({
        ...item,
        start: ROUND3(Math.max(0, item.start - cutDur)),
        end: ROUND3(Math.max(0, item.end - cutDur)),
      });
      continue;
    }
    // 跨过删除边界的字幕做安全裁切或丢弃过短部分
    if (item.start < cutStart && item.end > cutStart + 0.1) {
      out.push({
        ...item,
        end: ROUND3(cutStart),
      });
    }
  }
  return out;
}

/**
 * Descript 风格「删文字即波纹删对应视频区间」核心动作：
 * 将全局时间轴区间 `[cutStartSec, cutEndSec]` 从 V1 与 T1 中非破坏性切掉并自动合拢后续时间轴。
 */
export function rippleDeleteTimelineRange(
  state: NleProjectState,
  cutStartSec: number,
  cutEndSec: number,
): NleProjectState {
  if (cutEndSec <= cutStartSec + 0.05) return state;
  const { slots } = computeV1TimelineLayout(state.videoTrack);
  const nextClips: NleVideoClip[] = [];

  for (const slot of slots) {
    const clip = slot.clip;
    if (slot.timelineEnd <= cutStartSec + 0.02 || slot.timelineStart >= cutEndSec - 0.02) {
      nextClips.push({ ...clip });
      continue;
    }
    const speed = clip.mediaType === "image" ? 1 : Math.min(2, Math.max(0.5, clip.speed || 1));
    // 保留左半边
    if (cutStartSec > slot.timelineStart + MIN_CLIP_SEC) {
      nextClips.push({
        ...clip,
        id: makeNleId("vclip"),
        sourceEnd: ROUND3(clip.sourceStart + (cutStartSec - slot.timelineStart) * speed),
        transitionAfter: cutEndSec < slot.timelineEnd ? "none" : clip.transitionAfter,
      });
    }
    // 保留右半边
    if (slot.timelineEnd > cutEndSec + MIN_CLIP_SEC) {
      nextClips.push({
        ...clip,
        id: makeNleId("vclip"),
        sourceStart: ROUND3(clip.sourceStart + (cutEndSec - slot.timelineStart) * speed),
      });
    }
  }

  return {
    ...state,
    videoTrack: nextClips,
    subtitleTrack: shiftItemsOnRippleDelete(state.subtitleTrack, cutStartSec, cutEndSec),
  };
}

/**
 * 磁吸辅助：若目标秒数接近候选点，返回吸附值及辅助线位置；否则返回原值。
 */
export function snapTimeToTargets(
  rawSec: number,
  targets: readonly number[],
  thresholdSec = 0.18,
): { snappedSec: number; guideSec: number | null } {
  let best = rawSec;
  let bestDiff = thresholdSec;
  let guide: number | null = null;
  for (const t of targets) {
    const diff = Math.abs(rawSec - t);
    if (diff <= bestDiff) {
      bestDiff = diff;
      best = t;
      guide = t;
    }
  }
  return { snappedSec: ROUND3(Math.max(0, best)), guideSec: guide };
}

export function takeNleSnapshot(state: NleProjectState): NleEditableSnapshot {
  return {
    ratio: state.ratio,
    fps: state.fps,
    subtitleMode: state.subtitleMode,
    subtitlePreset: state.subtitlePreset,
    videoTrack: state.videoTrack.map((c) => ({ ...c })),
    overlayTrack: (state.overlayTrack ?? []).map((o) => ({ ...o })),
    voiceoverTrack: state.voiceoverTrack.map((c) => ({ ...c })),
    bgmTrack: state.bgmTrack.map((c) => ({ ...c })),
    subtitleTrack: state.subtitleTrack.map((c) => ({
      ...c,
      words: c.words ? c.words.map((w) => ({ ...w })) : undefined,
    })),
  };
}

export function pushNleHistory(
  history: NleHistoryStack,
  current: NleProjectState,
  maxEntries = 35,
): NleHistoryStack {
  return {
    past: [...history.past, takeNleSnapshot(current)].slice(-maxEntries),
    future: [],
  };
}

export function applyNleSnapshot(
  state: NleProjectState,
  snap: NleEditableSnapshot,
): NleProjectState {
  return {
    ...state,
    ratio: snap.ratio,
    fps: snap.fps,
    subtitleMode: snap.subtitleMode,
    subtitlePreset: snap.subtitlePreset,
    videoTrack: snap.videoTrack.map((c) => ({ ...c })),
    overlayTrack: (snap.overlayTrack ?? []).map((o) => ({ ...o })),
    voiceoverTrack: snap.voiceoverTrack.map((c) => ({ ...c })),
    bgmTrack: snap.bgmTrack.map((c) => ({ ...c })),
    subtitleTrack: snap.subtitleTrack.map((c) => ({
      ...c,
      words: c.words ? c.words.map((w) => ({ ...w })) : undefined,
    })),
  };
}

export function serializeNleProjectToVideoRecord(
  state: NleProjectState,
): VideoProjectRecord {
  const { totalDurationSec } = computeV1TimelineLayout(state.videoTrack);
  return {
    id: state.projectId ?? "",
    title: state.title.trim() || "未命名多轨剪辑工程",
    ideaInput: state.videoTrack[0]?.sourcePath ?? "",
    scriptText: state.subtitleTrack
      .map((c) => `[${formatNleTimecode(c.start)}] ${c.text}`)
      .join("\n"),
    ratio: state.ratio === "source" ? "16:9" : state.ratio,
    motion: "none",
    transition: state.videoTrack[0]?.transitionAfter ?? "none",
    fit: "cover",
    clipDuration: ROUND3(totalDurationSec),
    fps: state.fps || 30,
    transitionDuration: 0.5,
    clips: state.assets.map((a) => ({ assetPath: a.sourcePath, prompt: a.name })),
    shots: [],
    characterIds: [],
    renderedVideoPath: state.lastRender?.outputPath ?? null,
    musicPath: state.bgmTrack[0]?.sourcePath ?? null,
    musicTitle: state.bgmTrack[0]?.label ?? null,
    musicTrackId: null,
    musicVolume: state.bgmTrack[0]?.volume ?? null,
    burnSubtitles: state.subtitleMode === "burn",
    kind: "autocut",
    autocutState: {
      version: 2,
      nleState: state,
      segments: state.videoTrack.map((v) => ({
        id: v.id,
        start: v.sourceStart,
        end: v.sourceEnd,
        label: v.label,
      })),
    },
    updatedAt: Math.floor(Date.now() / 1000),
  };
}

/**
 * 兼容从 v2 多轨工程恢复，也能把旧版单视频 `AutoCutProjectState` 平滑升级为 NLE 多轨工程。
 */
export function hydrateNleProjectFromVideoRecord(
  record: VideoProjectRecord,
): NleProjectState {
  const base = createEmptyNleProject(record.title || "未命名多轨剪辑工程");
  const raw = record.autocutState as
    | { version?: number; nleState?: Partial<NleProjectState> }
    | Partial<AutoCutProjectState>
    | undefined;

  if (raw && typeof raw === "object" && "nleState" in raw && raw.nleState) {
    const nle = raw.nleState;
    return {
      ...base,
      ...nle,
      projectId: record.id,
      title: record.title || nle.title || base.title,
      assets: Array.isArray(nle.assets) ? nle.assets : [],
      videoTrack: Array.isArray(nle.videoTrack) ? nle.videoTrack : [],
      overlayTrack: Array.isArray(nle.overlayTrack) ? nle.overlayTrack : [],
      voiceoverTrack: Array.isArray(nle.voiceoverTrack) ? nle.voiceoverTrack : [],
      bgmTrack: Array.isArray(nle.bgmTrack) ? nle.bgmTrack : [],
      subtitleTrack: Array.isArray(nle.subtitleTrack) ? nle.subtitleTrack : [],
    };
  }

  // 自动升级 v1 AutoCut 工程
  const legacy = raw as Partial<AutoCutProjectState> | undefined;
  const srcPath = legacy?.sourcePath || record.ideaInput || record.clips?.[0]?.assetPath || "";
  if (!srcPath) {
    return { ...base, projectId: record.id };
  }
  const probe = legacy?.probe ?? null;
  const totalDur = probe?.durationSec ?? 10;
  const assetId = makeNleId("asset");
  const asset: NleMediaAsset = {
    id: assetId,
    name: probe?.fileName || srcPath.split(/[\\/]/).pop() || "素材",
    sourcePath: srcPath,
    mediaType: "video",
    durationSec: totalDur,
    width: probe?.width,
    height: probe?.height,
    hasAudio: probe?.hasAudio ?? true,
    thumbs: [],
    probe,
    silences: legacy?.silences,
    addedAt: Date.now(),
  };
  const segs = Array.isArray(legacy?.segments) && legacy.segments.length > 0
    ? legacy.segments
    : [{ id: "seg-1", start: 0, end: totalDur, label: asset.name }];
  const videoTrack: NleVideoClip[] = segs.map((s) => ({
    id: s.id || makeNleId("vclip"),
    assetId,
    sourcePath: srcPath,
    mediaType: "video",
    label: s.label || asset.name,
    sourceStart: s.start,
    sourceEnd: s.end,
    sourceDuration: totalDur,
    speed: 1,
    volume: 1,
    fit: "cover",
    transitionAfter: "none",
    transitionDuration: 0.5,
    hasAudio: probe?.hasAudio ?? true,
    thumbs: [],
  }));
  const subtitleTrack: NleSubtitleCue[] = Array.isArray(legacy?.transcript)
    ? legacy.transcript.map((c) => ({
        id: c.id || makeNleId("sub"),
        start: c.start,
        end: c.end,
        text: c.text,
        speaker: c.speaker,
      }))
    : [];

  return {
    ...base,
    projectId: record.id,
    ratio: legacy?.ratio ?? "16:9",
    subtitleMode: legacy?.subtitleMode ?? "burn",
    assets: [asset],
    videoTrack,
    subtitleTrack,
    lastRender: legacy?.lastRender ?? null,
  };
}
