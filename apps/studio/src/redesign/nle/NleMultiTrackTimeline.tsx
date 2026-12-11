/**
 * NLE 下半屏全宽 4 轨交互时间线（V1 主视频/图片混剪 + T1 风格字幕 + A1 口播 + A2 BGM 配乐）。
 * 支持时间刻度尺擦洗拖动、磁吸对齐、左右手柄裁剪入出点、拖拽平移、播放头切分、重排与缩放。
 */
import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  Captions,
  Copy,
  Film,
  Layers,
  Magnet,
  MessageSquarePlus,
  Mic,
  Music2,
  Redo2,
  Scissors,
  Trash2,
  Undo2,
  ZoomIn,
} from "lucide-react";
import { saiosAssetUrl } from "../../saios/saios-api";
import {
  computeTotalProjectDuration,
  computeV1TimelineLayout,
  formatNleTimecode,
  snapTimeToTargets,
} from "./nle-engine";
import {
  NLE_TRANSITIONS,
  type NleAudioClip,
  type NleDirectorContextAnchor,
  type NleOverlayClip,
  type NleProjectState,
  type NleSelection,
  type NleSubtitleCue,
  type NleVideoClip,
} from "./nle-types";

function WaveformBars({ peaks }: { peaks?: number[] }) {
  if (!peaks || peaks.length === 0) return null;
  const step = Math.max(1, Math.floor(peaks.length / 56));
  const bars: number[] = [];
  for (let i = 0; i < peaks.length; i += step) {
    bars.push(peaks[i]);
  }
  return (
    <svg
      viewBox={`0 0 ${bars.length * 3} 24`}
      preserveAspectRatio="none"
      aria-hidden="true"
      className="pointer-events-none absolute inset-x-1 inset-y-1 h-[calc(100%-8px)] w-[calc(100%-8px)] opacity-35"
    >
      {bars.map((amp, idx) => {
        const h = Math.max(2, Math.min(22, amp * 22));
        return (
          <rect
            key={idx}
            x={idx * 3 + 0.5}
            y={(24 - h) / 2}
            width={1.8}
            height={h}
            rx={0.8}
            fill="currentColor"
          />
        );
      })}
    </svg>
  );
}

interface Props {
  state: NleProjectState;
  currentTime: number;
  selection: NleSelection;
  snapEnabled: boolean;
  canUndo: boolean;
  canRedo: boolean;
  onSelect: (sel: NleSelection) => void;
  onSeekTo: (sec: number) => void;
  onToggleSnap: () => void;
  onSplitAtPlayhead: () => void;
  onDuplicateSelected: () => void;
  onDeleteSelected: () => void;
  onUndo: () => void;
  onRedo: () => void;
  onAddToDirectorChat?: (anchor: NleDirectorContextAnchor) => void;
  onReorderV1: (fromIdx: number, toIdx: number) => void;
  onBeginDragHistory: () => void;
  onPreviewUpdateVideo: (id: string, patch: Partial<NleVideoClip>) => void;
  onPreviewUpdateOverlay: (id: string, patch: Partial<NleOverlayClip>) => void;
  onPreviewUpdateAudio: (kind: "voiceover" | "bgm", id: string, patch: Partial<NleAudioClip>) => void;
  onPreviewUpdateSubtitle: (id: string, patch: Partial<NleSubtitleCue>) => void;
}

type DragSession =
  | { kind: "scrub" }
  | {
      kind: "v1-trim-left" | "v1-trim-right";
      id: string;
      startX: number;
      initStart: number;
      initEnd: number;
      maxDur: number;
      isImg: boolean;
    }
  | {
      kind: "overlay-move" | "overlay-trim-right";
      id: string;
      startX: number;
      initTimelineStart: number;
      initDuration: number;
    }
  | {
      kind: "audio-move" | "audio-trim-right";
      track: "voiceover" | "bgm";
      id: string;
      startX: number;
      initTimelineStart: number;
      initSourceStart: number;
      initSourceEnd: number;
      maxDur: number;
    }
  | {
      kind: "sub-move" | "sub-trim-left" | "sub-trim-right";
      id: string;
      startX: number;
      initStart: number;
      initEnd: number;
    };

export function NleMultiTrackTimeline({
  state,
  currentTime,
  selection,
  snapEnabled,
  canUndo,
  canRedo,
  onSelect,
  onSeekTo,
  onToggleSnap,
  onSplitAtPlayhead,
  onDuplicateSelected,
  onDeleteSelected,
  onUndo,
  onRedo,
  onAddToDirectorChat,
  onReorderV1,
  onBeginDragHistory,
  onPreviewUpdateVideo,
  onPreviewUpdateOverlay,
  onPreviewUpdateAudio,
  onPreviewUpdateSubtitle,
}: Props) {
  const [zoomPxPerSec, setZoomPxPerSec] = useState(48);
  const [drag, setDrag] = useState<DragSession | null>(null);
  const [snapGuideSec, setSnapGuideSec] = useState<number | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);

  const { slots: v1Slots } = useMemo(
    () => computeV1TimelineLayout(state.videoTrack),
    [state.videoTrack],
  );
  const totalDur = useMemo(() => computeTotalProjectDuration(state), [state]);
  const rulerMaxSec = Math.max(totalDur + 6, 18);
  const trackWidthPx = Math.max(760, Math.ceil(rulerMaxSec * zoomPxPerSec));

  const snapTargets = useMemo(() => {
    const pts = new Set<number>([0, currentTime]);
    v1Slots.forEach((s) => {
      pts.add(s.timelineStart);
      pts.add(s.timelineEnd);
    });
    state.subtitleTrack.forEach((c) => {
      pts.add(c.start);
      pts.add(c.end);
    });
    return Array.from(pts);
  }, [currentTime, state.subtitleTrack, v1Slots]);

  const xToTime = (clientX: number): number => {
    const el = scrollContainerRef.current;
    if (!el) return 0;
    const rect = el.getBoundingClientRect();
    const relX = clientX - rect.left + el.scrollLeft;
    return Math.max(0, relX / zoomPxPerSec);
  };

  useEffect(() => {
    if (!drag) return;
    const handleMove = (e: PointerEvent) => {
      if (drag.kind === "scrub") {
        const raw = xToTime(e.clientX);
        const res = snapEnabled
          ? snapTimeToTargets(raw, snapTargets, 0.14)
          : { snappedSec: raw, guideSec: null };
        setSnapGuideSec(res.guideSec);
        onSeekTo(Math.min(rulerMaxSec, Math.max(0, res.snappedSec)));
        return;
      }

      const deltaSec = (e.clientX - drag.startX) / zoomPxPerSec;

      if (drag.kind === "v1-trim-left") {
        const nextStart = Math.max(0, Math.min(drag.initEnd - 0.2, drag.initStart + deltaSec));
        onPreviewUpdateVideo(drag.id, {
          sourceStart: Math.round(nextStart * 100) / 100,
        });
      } else if (drag.kind === "v1-trim-right") {
        const cap = drag.isImg ? 30 : drag.maxDur;
        const nextEnd = Math.min(cap, Math.max(drag.initStart + 0.2, drag.initEnd + deltaSec));
        onPreviewUpdateVideo(drag.id, {
          sourceEnd: Math.round(nextEnd * 100) / 100,
        });
      } else if (drag.kind === "overlay-move") {
        const rawStart = Math.max(0, drag.initTimelineStart + deltaSec);
        const res = snapEnabled
          ? snapTimeToTargets(rawStart, snapTargets, 0.16)
          : { snappedSec: rawStart, guideSec: null };
        setSnapGuideSec(res.guideSec);
        onPreviewUpdateOverlay(drag.id, { timelineStart: res.snappedSec });
      } else if (drag.kind === "overlay-trim-right") {
        const nextDur = Math.max(0.3, drag.initDuration + deltaSec);
        onPreviewUpdateOverlay(drag.id, { durationSec: Math.round(nextDur * 100) / 100 });
      } else if (drag.kind === "audio-move") {
        const rawStart = Math.max(0, drag.initTimelineStart + deltaSec);
        const res = snapEnabled
          ? snapTimeToTargets(rawStart, snapTargets, 0.18)
          : { snappedSec: rawStart, guideSec: null };
        setSnapGuideSec(res.guideSec);
        onPreviewUpdateAudio(drag.track, drag.id, { timelineStart: res.snappedSec });
      } else if (drag.kind === "audio-trim-right") {
        const nextEnd = Math.min(
          drag.maxDur,
          Math.max(drag.initSourceStart + 0.25, drag.initSourceEnd + deltaSec),
        );
        onPreviewUpdateAudio(drag.track, drag.id, {
          sourceEnd: Math.round(nextEnd * 100) / 100,
        });
      } else if (drag.kind === "sub-move") {
        const span = drag.initEnd - drag.initStart;
        const rawStart = Math.max(0, drag.initStart + deltaSec);
        const res = snapEnabled
          ? snapTimeToTargets(rawStart, snapTargets, 0.15)
          : { snappedSec: rawStart, guideSec: null };
        setSnapGuideSec(res.guideSec);
        onPreviewUpdateSubtitle(drag.id, {
          start: res.snappedSec,
          end: Math.round((res.snappedSec + span) * 100) / 100,
        });
      } else if (drag.kind === "sub-trim-left") {
        const nextS = Math.max(0, Math.min(drag.initEnd - 0.15, drag.initStart + deltaSec));
        onPreviewUpdateSubtitle(drag.id, { start: Math.round(nextS * 100) / 100 });
      } else if (drag.kind === "sub-trim-right") {
        const nextE = Math.max(drag.initStart + 0.15, drag.initEnd + deltaSec);
        onPreviewUpdateSubtitle(drag.id, { end: Math.round(nextE * 100) / 100 });
      }
    };

    const handleUp = () => {
      setDrag(null);
      setSnapGuideSec(null);
    };

    window.addEventListener("pointermove", handleMove);
    window.addEventListener("pointerup", handleUp);
    return () => {
      window.removeEventListener("pointermove", handleMove);
      window.removeEventListener("pointerup", handleUp);
    };
  });

  // 刻度尺动态步长：高倍缩放每 1s 一格，低倍缩放每 5s 一格
  const tickStepSec = zoomPxPerSec >= 60 ? 1 : zoomPxPerSec >= 30 ? 2 : 5;
  const ticks: number[] = [];
  for (let s = 0; s <= Math.ceil(rulerMaxSec); s += tickStepSec) {
    ticks.push(s);
  }

  const buildDirectorAnchor = (): NleDirectorContextAnchor => {
    if (selection?.kind === "video") {
      const slot = v1Slots.find((s) => s.clip.id === selection.id);
      if (slot) {
        return {
          id: `anc-${Date.now().toString(36)}`,
          kind: "video",
          targetId: slot.clip.id,
          label: `#${slot.index + 1} ${slot.clip.label}`,
          startSec: slot.timelineStart,
          endSec: slot.timelineEnd,
        };
      }
    }
    if (selection?.kind === "overlay") {
      const ov = (state.overlayTrack ?? []).find((o) => o.id === selection.id);
      if (ov) {
        return {
          id: `anc-${Date.now().toString(36)}`,
          kind: "overlay",
          targetId: ov.id,
          label: ov.text || ov.label,
          startSec: ov.timelineStart,
          endSec: ov.timelineStart + ov.durationSec,
        };
      }
    }
    if (selection?.kind === "subtitle") {
      const sub = state.subtitleTrack.find((c) => c.id === selection.id);
      if (sub) {
        return {
          id: `anc-${Date.now().toString(36)}`,
          kind: "subtitle",
          targetId: sub.id,
          label: `字幕「${sub.text.slice(0, 10)}」`,
          startSec: sub.start,
          endSec: sub.end,
        };
      }
    }
    if (selection?.kind === "voiceover" || selection?.kind === "bgm") {
      const list = selection.kind === "voiceover" ? state.voiceoverTrack : state.bgmTrack;
      const aud = list.find((c) => c.id === selection.id);
      if (aud) {
        return {
          id: `anc-${Date.now().toString(36)}`,
          kind: selection.kind,
          targetId: aud.id,
          label: aud.label,
          startSec: aud.timelineStart,
          endSec: aud.timelineStart + (aud.sourceEnd - aud.sourceStart),
        };
      }
    }
    return {
      id: `anc-${Date.now().toString(36)}`,
      kind: "time",
      label: "播放头时间点",
      startSec: Math.round(currentTime * 100) / 100,
    };
  };

  return (
    <section className="tactile-card flex h-[304px] shrink-0 flex-col overflow-hidden rounded-[20px]">
      {/* 1. 时间线工具条 */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-black/6 bg-paper/70 px-3.5 py-2">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={
              state.videoTrack.length === 0 &&
              state.voiceoverTrack.length === 0 &&
              state.bgmTrack.length === 0 &&
              (state.overlayTrack?.length ?? 0) === 0 &&
              state.subtitleTrack.length === 0
            }
            onClick={onSplitAtPlayhead}
            title="在当前播放头切分选中轨（未选中时切分 V1/A1/T1）(B)"
            className="tactile-press inline-flex items-center gap-1 rounded-xl bg-white px-2.5 py-1 text-[11.5px] font-medium text-ink shadow-sm ring-1 ring-black/6 disabled:opacity-40"
          >
            <Scissors className="h-3.5 w-3.5" aria-hidden />
            切分
          </button>
          <button
            type="button"
            disabled={!selection}
            onClick={onDuplicateSelected}
            title="克隆复制选中片段向后放置 (Ctrl+D)"
            className="tactile-press inline-flex items-center gap-1 rounded-xl bg-white px-2.5 py-1 text-[11.5px] font-medium text-ink shadow-sm ring-1 ring-black/6 disabled:opacity-35"
          >
            <Copy className="h-3.5 w-3.5" aria-hidden />
            复制
          </button>
          <button
            type="button"
            disabled={!selection}
            onClick={onDeleteSelected}
            title="删除选中片段 (Delete)"
            className="tactile-press inline-flex items-center gap-1 rounded-xl bg-white px-2.5 py-1 text-[11.5px] font-medium text-cinnabar shadow-sm ring-1 ring-black/6 disabled:opacity-35"
          >
            <Trash2 className="h-3.5 w-3.5" aria-hidden />
            删除
          </button>
          <button
            type="button"
            onClick={onToggleSnap}
            title="开启或关闭时间轴磁吸对齐"
            className={`tactile-press inline-flex items-center gap-1 rounded-xl px-2.5 py-1 text-[11.5px] font-medium transition ${
              snapEnabled
                ? "bg-[#17191D] text-white"
                : "bg-paper-2 text-ink-2 hover:text-ink"
            }`}
          >
            <Magnet className="h-3.5 w-3.5" aria-hidden />
            吸附
          </button>

          {onAddToDirectorChat && (
            <button
              type="button"
              onClick={() => onAddToDirectorChat(buildDirectorAnchor())}
              title="将当前选中镜头或播放头时间点引用到 AI 导演对话 (Add to Chat)"
              className="tactile-press inline-flex items-center gap-1 rounded-xl bg-[#FFF4EE] px-2.5 py-1 text-[11.5px] font-medium text-[#D95525] ring-1 ring-[#FF7545]/25 hover:bg-[#FFE9DD]"
            >
              <MessageSquarePlus className="h-3.5 w-3.5" aria-hidden />
              引用到导演
            </button>
          )}

          <div className="ml-1 flex items-center gap-0.5 rounded-xl bg-paper-2 p-0.5">
            <button
              type="button"
              disabled={!canUndo}
              onClick={onUndo}
              title="撤销 (Ctrl+Z)"
              className="tactile-press rounded-lg p-1 text-ink-2 hover:bg-white hover:text-ink disabled:opacity-30"
            >
              <Undo2 className="h-3.5 w-3.5" aria-hidden />
            </button>
            <button
              type="button"
              disabled={!canRedo}
              onClick={onRedo}
              title="重做 (Ctrl+Y)"
              className="tactile-press rounded-lg p-1 text-ink-2 hover:bg-white hover:text-ink disabled:opacity-30"
            >
              <Redo2 className="h-3.5 w-3.5" aria-hidden />
            </button>
          </div>
        </div>

        <div className="flex items-center gap-3 text-[11px] text-ink-2">
          <span className="font-mono text-ink-3 tabular-nums-strict">
            总长 {formatNleTimecode(totalDur)}
          </span>
          <label className="flex items-center gap-1.5">
            <ZoomIn className="h-3.5 w-3.5 text-ink-3" aria-hidden />
            <input
              type="range"
              aria-label="时间线缩放"
              min="18"
              max="110"
              step="2"
              value={zoomPxPerSec}
              onChange={(e) => setZoomPxPerSec(Number(e.target.value))}
              className="w-24 accent-[#17191D]"
            />
          </label>
        </div>
      </div>

      {/* 2. 轨道左标签 + 右侧水平滚动时间轨区域 */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* 固定轨道头栏 */}
        <div className="flex w-[86px] shrink-0 flex-col border-r border-black/6 bg-paper-2/85 text-[10.5px] font-medium text-ink-2">
          <div className="flex h-6 items-center justify-center border-b border-black/6 text-[10px] text-ink-3">
            时间轴
          </div>
          <div className="flex h-[46px] items-center gap-1.5 border-b border-black/5 px-2.5">
            <Captions className="h-3.5 w-3.5 text-indigo-ink" aria-hidden />
            <span>T1 字幕</span>
          </div>
          <div className="flex h-[38px] items-center gap-1.5 border-b border-black/5 px-2.5">
            <Layers className="h-3.5 w-3.5 text-cinnabar" aria-hidden />
            <span>V2 叠加</span>
          </div>
          <div className="flex h-[66px] items-center gap-1.5 border-b border-black/5 px-2.5 text-ink">
            <Film className="h-3.5 w-3.5 text-[#FF7545]" aria-hidden />
            <span>V1 主轨</span>
          </div>
          <div className="flex h-[44px] items-center gap-1.5 border-b border-black/5 px-2.5">
            <Mic className="h-3.5 w-3.5 text-jade" aria-hidden />
            <span>A1 口播</span>
          </div>
          <div className="flex h-[44px] items-center gap-1.5 px-2.5">
            <Music2 className="h-3.5 w-3.5 text-amber-700" aria-hidden />
            <span>A2 配乐</span>
          </div>
        </div>

        {/* 右侧可滚动 5 轨同步画布 */}
        <div
          ref={scrollContainerRef}
          className="relative flex-1 overflow-x-auto overflow-y-hidden bg-[#F3F1EC] select-none"
        >
          <div style={{ width: `${trackWidthPx}px` }} className="relative h-full">
            {/* 时间刻度尺（点击或拖拽擦洗 Playhead） */}
            <div
              onPointerDown={(e) => {
                e.preventDefault();
                setDrag({ kind: "scrub" });
                onSeekTo(Math.min(rulerMaxSec, Math.max(0, xToTime(e.clientX))));
              }}
              className="relative h-6 cursor-ew-resize border-b border-black/8 bg-white/80"
            >
              {ticks.map((sec) => (
                <div
                  key={sec}
                  style={{ left: `${sec * zoomPxPerSec}px` }}
                  className="pointer-events-none absolute top-0 bottom-0 border-l border-black/15 pl-1 font-mono text-[9.5px] leading-6 text-ink-3 tabular-nums-strict"
                >
                  {formatNleTimecode(sec).slice(0, 5)}
                </div>
              ))}
            </div>

            {/* T1 风格字幕轨 */}
            <div className="relative h-[46px] border-b border-black/5 bg-white/35">
              {state.subtitleTrack.map((cue) => {
                const left = cue.start * zoomPxPerSec;
                const width = Math.max(22, (cue.end - cue.start) * zoomPxPerSec);
                const selected = selection?.kind === "subtitle" && selection.id === cue.id;
                return (
                  <div
                    key={cue.id}
                    style={{ left: `${left}px`, width: `${width}px` }}
                    onPointerDown={(e) => {
                      e.stopPropagation();
                      onSelect({ kind: "subtitle", id: cue.id });
                      onBeginDragHistory();
                      setDrag({
                        kind: "sub-move",
                        id: cue.id,
                        startX: e.clientX,
                        initStart: cue.start,
                        initEnd: cue.end,
                      });
                    }}
                    className={`group absolute top-2 bottom-2 flex cursor-grab items-center overflow-hidden rounded-lg px-2 text-[10.5px] transition active:cursor-grabbing ${
                      selected
                        ? "bg-indigo-ink text-white ring-2 ring-[#FF7545]"
                        : "bg-indigo-ink/15 text-ink ring-1 ring-indigo-ink/25 hover:bg-indigo-ink/25"
                    }`}
                  >
                    <div
                      onPointerDown={(e) => {
                        e.stopPropagation();
                        onSelect({ kind: "subtitle", id: cue.id });
                        onBeginDragHistory();
                        setDrag({
                          kind: "sub-trim-left",
                          id: cue.id,
                          startX: e.clientX,
                          initStart: cue.start,
                          initEnd: cue.end,
                        });
                      }}
                      className="absolute left-0 top-0 bottom-0 w-1.5 cursor-col-resize bg-black/15 opacity-0 group-hover:opacity-100"
                    />
                    <span className="truncate">{cue.text}</span>
                    <div
                      onPointerDown={(e) => {
                        e.stopPropagation();
                        onSelect({ kind: "subtitle", id: cue.id });
                        onBeginDragHistory();
                        setDrag({
                          kind: "sub-trim-right",
                          id: cue.id,
                          startX: e.clientX,
                          initStart: cue.start,
                          initEnd: cue.end,
                        });
                      }}
                      className="absolute right-0 top-0 bottom-0 w-1.5 cursor-col-resize bg-black/15 opacity-0 group-hover:opacity-100"
                    />
                  </div>
                );
              })}
            </div>

            {/* V2 画中画 / 贴纸叠加轨 */}
            <div className="relative h-[38px] border-b border-black/5 bg-white/45">
              {(state.overlayTrack ?? []).map((ov) => {
                const left = ov.timelineStart * zoomPxPerSec;
                const width = Math.max(26, ov.durationSec * zoomPxPerSec);
                const selected = selection?.kind === "overlay" && selection.id === ov.id;
                return (
                  <div
                    key={ov.id}
                    style={{ left: `${left}px`, width: `${width}px` }}
                    onPointerDown={(e) => {
                      e.stopPropagation();
                      onSelect({ kind: "overlay", id: ov.id });
                      onBeginDragHistory();
                      setDrag({
                        kind: "overlay-move",
                        id: ov.id,
                        startX: e.clientX,
                        initTimelineStart: ov.timelineStart,
                        initDuration: ov.durationSec,
                      });
                    }}
                    className={`group absolute top-1 bottom-1 flex cursor-grab items-center justify-between overflow-hidden rounded-lg px-2 text-[10px] font-medium active:cursor-grabbing ${
                      selected
                        ? "bg-cinnabar text-white ring-2 ring-[#17191D]"
                        : "bg-cinnabar/15 text-ink ring-1 ring-cinnabar/30 hover:bg-cinnabar/25"
                    }`}
                  >
                    <span className="truncate">{ov.label}</span>
                    <div
                      onPointerDown={(e) => {
                        e.stopPropagation();
                        onSelect({ kind: "overlay", id: ov.id });
                        onBeginDragHistory();
                        setDrag({
                          kind: "overlay-trim-right",
                          id: ov.id,
                          startX: e.clientX,
                          initTimelineStart: ov.timelineStart,
                          initDuration: ov.durationSec,
                        });
                      }}
                      className="absolute right-0 top-0 bottom-0 w-1.5 cursor-col-resize bg-black/20 opacity-0 group-hover:opacity-100"
                    />
                  </div>
                );
              })}
            </div>

            {/* V1 主视频/图片混剪轨 */}
            <div className="relative h-[66px] border-b border-black/5 bg-white/55">
              {v1Slots.map((slot) => {
                const { clip, index, timelineStart, effectiveDuration, overlapAfter } = slot;
                const left = timelineStart * zoomPxPerSec;
                const width = Math.max(36, effectiveDuration * zoomPxPerSec);
                const selected = selection?.kind === "video" && selection.id === clip.id;
                const transLabel =
                  NLE_TRANSITIONS.find((t) => t.value === clip.transitionAfter)?.label ?? "转场";

                return (
                  <div
                    key={clip.id}
                    style={{ left: `${left}px`, width: `${width}px` }}
                    onClick={() => onSelect({ kind: "video", id: clip.id })}
                    className={`group absolute top-2 bottom-2 flex cursor-pointer overflow-hidden rounded-xl bg-[#1C1F26] shadow-sm transition ${
                      selected
                        ? "ring-2 ring-[#FF7545]"
                        : "ring-1 ring-black/20 hover:ring-[#17191D]"
                    }`}
                  >
                    {/* 视频抽帧缩略条底图 */}
                    <div className="pointer-events-none absolute inset-0 flex opacity-65">
                      {clip.thumbs.length > 0 ? (
                        clip.thumbs.map((tp, tIdx) => (
                          <img
                            key={`${tp}-${tIdx}`}
                            src={saiosAssetUrl(tp)}
                            alt=""
                            className="h-full flex-1 object-cover"
                          />
                        ))
                      ) : (
                        <div className="h-full w-full bg-gradient-to-r from-[#2A2E39] to-[#1F232C]" />
                      )}
                    </div>

                    {/* 片段标签与排序按钮 */}
                    <div className="relative z-10 flex w-full flex-col justify-between bg-gradient-to-t from-black/75 via-black/15 to-black/55 px-2.5 py-1 text-white">
                      <div className="flex items-center justify-between gap-1">
                        <span className="truncate text-[10.5px] font-medium">
                          {clip.label}
                        </span>
                        <div className="hidden shrink-0 items-center gap-0.5 group-hover:flex">
                          {index > 0 && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onReorderV1(index, index - 1);
                              }}
                              title="前移一位"
                              className="rounded bg-black/55 p-0.5 hover:bg-black/80"
                            >
                              <ArrowLeft className="h-2.5 w-2.5" aria-hidden />
                            </button>
                          )}
                          {index < v1Slots.length - 1 && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onReorderV1(index, index + 1);
                              }}
                              title="后移一位"
                              className="rounded bg-black/55 p-0.5 hover:bg-black/80"
                            >
                              <ArrowRight className="h-2.5 w-2.5" aria-hidden />
                            </button>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center justify-between font-mono text-[9.5px] text-white/80 tabular-nums-strict">
                        <span>{effectiveDuration.toFixed(1)}s</span>
                        {clip.speed !== 1 && <span>{clip.speed}x</span>}
                      </div>
                    </div>

                    {/* 左裁剪手柄 */}
                    <div
                      onPointerDown={(e) => {
                        e.stopPropagation();
                        onSelect({ kind: "video", id: clip.id });
                        onBeginDragHistory();
                        setDrag({
                          kind: "v1-trim-left",
                          id: clip.id,
                          startX: e.clientX,
                          initStart: clip.sourceStart,
                          initEnd: clip.sourceEnd,
                          maxDur: clip.sourceDuration,
                          isImg: clip.mediaType === "image",
                        });
                      }}
                      title="左右拖拽裁剪片段入点"
                      className="absolute left-0 top-0 bottom-0 z-20 w-2 cursor-col-resize bg-white/35 opacity-0 transition group-hover:opacity-100"
                    />
                    {/* 右裁剪手柄 */}
                    <div
                      onPointerDown={(e) => {
                        e.stopPropagation();
                        onSelect({ kind: "video", id: clip.id });
                        onBeginDragHistory();
                        setDrag({
                          kind: "v1-trim-right",
                          id: clip.id,
                          startX: e.clientX,
                          initStart: clip.sourceStart,
                          initEnd: clip.sourceEnd,
                          maxDur: clip.sourceDuration,
                          isImg: clip.mediaType === "image",
                        });
                      }}
                      title="左右拖拽裁剪片段出点"
                      className="absolute right-0 top-0 bottom-0 z-20 w-2 cursor-col-resize bg-white/35 opacity-0 transition group-hover:opacity-100"
                    />

                    {/* 转场徽章（有下一段时显示在右边界） */}
                    {index < v1Slots.length - 1 && overlapAfter > 0 && (
                      <div className="pointer-events-none absolute right-1 top-1/2 z-30 -translate-y-1/2 rounded-md bg-[#FF7545] px-1.5 py-0.5 text-[9px] font-semibold text-white shadow">
                        {transLabel}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            {/* A1 口播/配音轨 */}
            <div className="relative h-[44px] border-b border-black/5 bg-white/30">
              {state.voiceoverTrack.map((vo) => {
                const span = Math.max(0.3, vo.sourceEnd - vo.sourceStart);
                const left = vo.timelineStart * zoomPxPerSec;
                const width = Math.max(26, span * zoomPxPerSec);
                const selected = selection?.kind === "voiceover" && selection.id === vo.id;
                return (
                  <div
                    key={vo.id}
                    style={{ left: `${left}px`, width: `${width}px` }}
                    onPointerDown={(e) => {
                      e.stopPropagation();
                      onSelect({ kind: "voiceover", id: vo.id });
                      onBeginDragHistory();
                      setDrag({
                        kind: "audio-move",
                        track: "voiceover",
                        id: vo.id,
                        startX: e.clientX,
                        initTimelineStart: vo.timelineStart,
                        initSourceStart: vo.sourceStart,
                        initSourceEnd: vo.sourceEnd,
                        maxDur: vo.sourceDuration,
                      });
                    }}
                    className={`group absolute top-1.5 bottom-1.5 flex cursor-grab items-center justify-between overflow-hidden rounded-lg px-2 text-[10px] font-medium active:cursor-grabbing ${
                      selected
                        ? "bg-jade text-white ring-2 ring-[#FF7545]"
                        : "bg-jade/20 text-ink ring-1 ring-jade/35 hover:bg-jade/30"
                    }`}
                  >
                    <WaveformBars peaks={vo.waveformPeaks} />
                    <span className="relative z-10 truncate">{vo.label}</span>
                    <div
                      onPointerDown={(e) => {
                        e.stopPropagation();
                        onSelect({ kind: "voiceover", id: vo.id });
                        onBeginDragHistory();
                        setDrag({
                          kind: "audio-trim-right",
                          track: "voiceover",
                          id: vo.id,
                          startX: e.clientX,
                          initTimelineStart: vo.timelineStart,
                          initSourceStart: vo.sourceStart,
                          initSourceEnd: vo.sourceEnd,
                          maxDur: vo.sourceDuration,
                        });
                      }}
                      className="absolute right-0 top-0 bottom-0 z-10 w-1.5 cursor-col-resize bg-black/20 opacity-0 group-hover:opacity-100"
                    />
                  </div>
                );
              })}
            </div>

            {/* A2 BGM 配乐轨 */}
            <div className="relative h-[44px] bg-white/25">
              {state.bgmTrack.map((bgm) => {
                const span = Math.max(0.3, bgm.sourceEnd - bgm.sourceStart);
                const left = bgm.timelineStart * zoomPxPerSec;
                const width = Math.max(28, span * zoomPxPerSec);
                const selected = selection?.kind === "bgm" && selection.id === bgm.id;
                return (
                  <div
                    key={bgm.id}
                    style={{ left: `${left}px`, width: `${width}px` }}
                    onPointerDown={(e) => {
                      e.stopPropagation();
                      onSelect({ kind: "bgm", id: bgm.id });
                      onBeginDragHistory();
                      setDrag({
                        kind: "audio-move",
                        track: "bgm",
                        id: bgm.id,
                        startX: e.clientX,
                        initTimelineStart: bgm.timelineStart,
                        initSourceStart: bgm.sourceStart,
                        initSourceEnd: bgm.sourceEnd,
                        maxDur: bgm.sourceDuration,
                      });
                    }}
                    className={`group absolute top-1.5 bottom-1.5 flex cursor-grab items-center justify-between gap-1 overflow-hidden rounded-lg px-2 text-[10px] font-medium active:cursor-grabbing ${
                      selected
                        ? "bg-amber-600 text-white ring-2 ring-[#FF7545]"
                        : "bg-amber-500/20 text-ink ring-1 ring-amber-600/35 hover:bg-amber-500/30"
                    }`}
                  >
                    <WaveformBars peaks={bgm.waveformPeaks} />
                    <span className="relative z-10 truncate">
                      {bgm.label} {bgm.duckOnSpeech ? "· 自动闪避" : ""}
                    </span>
                    <div
                      onPointerDown={(e) => {
                        e.stopPropagation();
                        onSelect({ kind: "bgm", id: bgm.id });
                        onBeginDragHistory();
                        setDrag({
                          kind: "audio-trim-right",
                          track: "bgm",
                          id: bgm.id,
                          startX: e.clientX,
                          initTimelineStart: bgm.timelineStart,
                          initSourceStart: bgm.sourceStart,
                          initSourceEnd: bgm.sourceEnd,
                          maxDur: bgm.sourceDuration,
                        });
                      }}
                      className="absolute right-0 top-0 bottom-0 z-10 w-1.5 cursor-col-resize bg-black/20 opacity-0 group-hover:opacity-100"
                    />
                  </div>
                );
              })}
            </div>

            {/* 磁吸辅助虚线 */}
            {snapGuideSec !== null && (
              <div
                aria-hidden
                style={{ left: `${snapGuideSec * zoomPxPerSec}px` }}
                className="pointer-events-none absolute top-0 bottom-0 z-30 w-[1px] border-l border-dashed border-indigo-ink"
              />
            )}

            {/* 全局可擦洗红橙播放头 */}
            <div
              aria-hidden
              style={{ left: `${currentTime * zoomPxPerSec}px` }}
              className="pointer-events-none absolute top-0 bottom-0 z-40 w-[2px] bg-[#FF7545]"
            >
              <div className="-ml-[5px] h-3 w-3 rounded-b-sm bg-[#FF7545] shadow" />
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
