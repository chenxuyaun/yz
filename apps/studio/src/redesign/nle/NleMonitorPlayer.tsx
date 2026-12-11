/**
 * NLE 中上监视器：实时按 Playhead 合成渲染当前视频/图片、同步驱动 A1/A2 音轨与风格化实时高亮字幕。
 */
import { useEffect, useRef, useState } from "react";
import { Film, Grid, MessageSquarePlus, Pause, Play, SkipBack, SkipForward } from "lucide-react";
import { saiosAssetUrl } from "../../saios/saios-api";
import { NleCanvasOverlayStage } from "./NleCanvasOverlayStage";
import {
  computeAudioEnvelopeGain,
  computeTotalProjectDuration,
  formatNleTimecode,
  resolveCompositeFrameAt,
} from "./nle-engine";
import type {
  NleAudioClip,
  NleDirectorContextAnchor,
  NleOverlayClip,
  NleProjectState,
  NleSelection,
  NleTransitionKind,
  NleVideoClip,
} from "./nle-types";

/**
 * 独立可控单条音轨播放器：支持多个同时叠加的 BGM/SFX/口播并发出声，并在 canplay 时自动补齐 seek 与 play。
 */
function SyncedAudioTrackItem({
  clip,
  currentTime,
  playing,
  effectiveVolume,
}: {
  clip: NleAudioClip;
  currentTime: number;
  playing: boolean;
  effectiveVolume: number;
}) {
  const ref = useRef<HTMLAudioElement | null>(null);
  const src = saiosAssetUrl(clip.sourcePath);

  const syncNow = () => {
    const el = ref.current;
    if (!el) return;
    const targetSec = clip.sourceStart + Math.max(0, currentTime - clip.timelineStart);
    const envGain = computeAudioEnvelopeGain(clip, currentTime);
    el.volume = Math.min(1, Math.max(0, effectiveVolume * envGain));
    if (el.readyState >= 1 && Math.abs(el.currentTime - targetSec) > 0.24) {
      try {
        el.currentTime = Math.max(0, targetSec);
      } catch {
        // ignore before ready
      }
    }
    if (playing && el.paused) {
      void el.play().catch(() => undefined);
    } else if (!playing && !el.paused) {
      el.pause();
    }
  };

  useEffect(syncNow, [clip, currentTime, effectiveVolume, playing]);

  return (
    <audio
      ref={ref}
      src={src}
      preload="auto"
      onLoadedMetadata={syncNow}
      onCanPlay={syncNow}
    />
  );
}

function buildClipCssFilter(clip: NleVideoClip | null): string | undefined {
  if (!clip) return undefined;
  let b = 1 + (clip.brightness ?? 0);
  let c = clip.contrast ?? 1;
  let s = clip.saturation ?? 1;
  let extra = "";
  switch (clip.colorPreset) {
    case "warm_film":
      s *= 1.1;
      c *= 1.06;
      extra = " sepia(0.18)";
      break;
    case "cool_tech":
      c *= 1.1;
      s *= 0.92;
      extra = " hue-rotate(-8deg)";
      break;
    case "vivid":
      s *= 1.28;
      c *= 1.08;
      break;
    case "bw":
      s = 0;
      c *= 1.15;
      break;
    default:
      break;
  }
  const nearDefault =
    Math.abs(b - 1) < 0.01 &&
    Math.abs(c - 1) < 0.01 &&
    Math.abs(s - 1) < 0.01 &&
    !extra;
  if (nearDefault) return undefined;
  return `brightness(${b.toFixed(2)}) contrast(${c.toFixed(2)}) saturate(${s.toFixed(2)})${extra}`;
}

function buildMotionTransform(
  clip: NleVideoClip | null,
  timelineStart: number,
  effectiveDuration: number,
  currentTime: number,
): string | undefined {
  if (!clip || clip.mediaType !== "image") return undefined;
  const mp = clip.motionPreset ?? "none";
  if (mp === "none") return undefined;
  const dur = Math.max(0.2, effectiveDuration);
  const p = Math.min(1, Math.max(0, (currentTime - timelineStart) / dur));
  if (mp === "zoom_in") return `scale(${(1 + 0.16 * p).toFixed(4)})`;
  if (mp === "zoom_out") return `scale(${(1.16 - 0.16 * p).toFixed(4)})`;
  if (mp === "pan_left") return `scale(1.12) translateX(${(4 - 8 * p).toFixed(2)}%)`;
  if (mp === "pan_right") return `scale(1.12) translateX(${(-4 + 8 * p).toFixed(2)}%)`;
  return undefined;
}

function buildIncomingTransitionStyle(
  kind: NleTransitionKind,
  progress: number,
): React.CSSProperties {
  const p = Math.min(1, Math.max(0, progress));
  // 平滑缓出避免线性机械感
  const eased = 1 - Math.pow(1 - p, 2);
  switch (kind) {
    case "slide":
      return { transform: `translate3d(${((1 - eased) * 100).toFixed(2)}%, 0, 0)` };
    case "up":
      return { transform: `translate3d(0, ${((1 - eased) * 100).toFixed(2)}%, 0)` };
    case "wipe":
      return { clipPath: `inset(0 ${((1 - eased) * 100).toFixed(2)}% 0 0)` };
    case "zoom":
      return {
        opacity: eased,
        transform: `scale(${(1.14 - 0.14 * eased).toFixed(4)})`,
      };
    case "flash":
      return { opacity: p < 0.5 ? 0 : (p - 0.5) * 2 };
    case "fade":
    case "dissolve":
    default:
      return { opacity: eased };
  }
}

function buildClipCanvasTransform(
  clip: NleVideoClip | null,
  motionTransform?: string,
): string | undefined {
  const scale = clip?.scale ?? 1;
  const ox = clip?.offsetX ?? 0;
  const oy = clip?.offsetY ?? 0;
  const parts: string[] = [];
  if (Math.abs(ox) > 0.003 || Math.abs(oy) > 0.003) {
    parts.push(`translate(${(ox * 100).toFixed(2)}%, ${(oy * 100).toFixed(2)}%)`);
  }
  if (Math.abs(scale - 1) > 0.005) {
    parts.push(`scale(${scale.toFixed(3)})`);
  }
  if (motionTransform) {
    parts.push(motionTransform);
  }
  return parts.length > 0 ? parts.join(" ") : undefined;
}

interface Props {
  state: NleProjectState;
  currentTime: number;
  playing: boolean;
  selection: NleSelection;
  onSelect: (sel: NleSelection) => void;
  onBeginDragHistory: () => void;
  onPreviewUpdateVideo: (id: string, patch: Partial<NleVideoClip>) => void;
  onPreviewUpdateOverlay: (id: string, patch: Partial<NleOverlayClip>) => void;
  onCommitOverlayText: (id: string, nextText: string) => void;
  onAddToDirectorChat?: (anchor: NleDirectorContextAnchor) => void;
  onTogglePlay: () => void;
  onSeekTo: (sec: number) => void;
}

export function NleMonitorPlayer({
  state,
  currentTime,
  playing,
  selection,
  onSelect,
  onBeginDragHistory,
  onPreviewUpdateVideo,
  onPreviewUpdateOverlay,
  onCommitOverlayText,
  onAddToDirectorChat,
  onTogglePlay,
  onSeekTo,
}: Props) {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [showSafeGuides, setShowSafeGuides] = useState(false);

  const totalDuration = computeTotalProjectDuration(state);
  const frame = resolveCompositeFrameAt(state, currentTime);
  const activeClip = frame.activeSlot?.clip ?? null;
  const activeSrc = activeClip ? saiosAssetUrl(activeClip.sourcePath) : "";
  const activeVos = state.voiceoverTrack.filter(
    (c) =>
      currentTime >= c.timelineStart &&
      currentTime <= c.timelineStart + (c.sourceEnd - c.sourceStart),
  );
  const activeBgms = state.bgmTrack.filter(
    (c) =>
      currentTime >= c.timelineStart &&
      currentTime <= c.timelineStart + (c.sourceEnd - c.sourceStart),
  );
  const activeOverlays = (state.overlayTrack ?? []).filter(
    (ov) => currentTime >= ov.timelineStart && currentTime <= ov.timelineStart + ov.durationSec,
  );

  // 计算静态图运镜 + 画布位置缩放 + 调色滤镜 CSS 实时预览样式
  const activeMotionTransform = frame.activeSlot
    ? buildMotionTransform(
        activeClip,
        frame.activeSlot.timelineStart,
        frame.activeSlot.effectiveDuration,
        currentTime,
      )
    : undefined;
  const activeCssFilter = buildClipCssFilter(activeClip);
  const outgoingClip = frame.transition?.outgoingSlot.clip ?? null;
  const outgoingSrc = outgoingClip ? saiosAssetUrl(outgoingClip.sourcePath) : "";
  const outgoingMotionTransform = frame.transition
    ? buildMotionTransform(
        outgoingClip,
        frame.transition.outgoingSlot.timelineStart,
        frame.transition.outgoingSlot.effectiveDuration,
        currentTime,
      )
    : undefined;
  const outgoingCssFilter = buildClipCssFilter(outgoingClip);

  // 驱动主视频实时贴合 timeline currentTime
  const syncVideoNow = () => {
    const v = videoRef.current;
    if (v && activeClip && activeClip.mediaType === "video") {
      const targetPlaybackRate = Math.min(2, Math.max(0.5, activeClip.speed || 1));
      if (Math.abs(v.playbackRate - targetPlaybackRate) > 0.02) {
        v.playbackRate = targetPlaybackRate;
      }
      v.volume = Math.min(1, Math.max(0, activeClip.volume ?? 1));
      if (v.readyState >= 1 && Math.abs(v.currentTime - frame.mediaTimeSec) > 0.22) {
        try {
          v.currentTime = Math.max(0, frame.mediaTimeSec);
        } catch {
          // wait for loadedmetadata
        }
      }
      if (playing && v.paused) {
        void v.play().catch(() => undefined);
      } else if (!playing && !v.paused) {
        v.pause();
      }
    }
  };
  useEffect(syncVideoNow, [activeClip, frame.mediaTimeSec, playing]);

  const speakingNow = activeVos.length > 0;

  // 监视器画幅框比例样式
  const frameAspectClass =
    state.ratio === "9:16"
      ? "aspect-[9/16] h-full max-h-full w-auto"
      : state.ratio === "1:1"
        ? "aspect-square h-full max-h-full w-auto"
        : "aspect-video w-full max-w-full max-h-full";

  // 字幕实时样式
  const subStyleClass =
    state.subtitlePreset === "xhs"
      ? "text-white drop-shadow-[0_2px_6px_rgba(22,24,28,0.8)] font-medium"
      : state.subtitlePreset === "cinema"
        ? "text-[#F0F4F7] tracking-wide font-normal drop-shadow-[0_2px_6px_rgba(0,0,0,0.9)]"
        : state.subtitlePreset === "classic"
          ? "bg-black/65 px-2.5 py-1 rounded-lg text-white font-medium"
          : "text-white font-bold drop-shadow-[0_2px_4px_rgba(0,0,0,0.95)]";

  const highlightHex =
    state.subtitlePreset === "xhs"
      ? "text-[#FFB86B]"
      : state.subtitlePreset === "cinema"
        ? "text-[#FFE08C]"
        : "text-[#FFD44C]";

  return (
    <section className="tactile-card flex min-h-0 flex-1 flex-col overflow-hidden rounded-[20px] p-3">
      {/* 暗调监视器舞台区 */}
      <div className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden rounded-2xl bg-[#111318] p-3">
        {state.videoTrack.length === 0 ? (
          <div className="flex flex-col items-center gap-2 text-center text-white/60">
            <Film className="h-8 w-8 text-white/35" aria-hidden />
            <div className="text-[13px] font-medium text-white/80">
              从左侧素材箱添加视频/图片到 V1，或用 AI 导演一键混剪
            </div>
            <div className="text-[11px] text-white/45">
              支持多段混剪拼接、拖拽裁剪、BGM 自动压低与词级高亮字幕预览
            </div>
          </div>
        ) : (
          <div
            ref={stageRef}
            className={`relative flex items-center justify-center overflow-hidden rounded-xl bg-black shadow-2xl ${frameAspectClass}`}
          >
            {/* 若处于转场重叠区，底层先渲染渐出的上一镜 */}
            {frame.transition && outgoingClip && (
              <div className="pointer-events-none absolute inset-0">
                {outgoingClip.fit === "blur_fill" && (
                  <img
                    src={
                      outgoingClip.mediaType === "image"
                        ? outgoingSrc
                        : outgoingClip.thumbs[0]
                          ? saiosAssetUrl(outgoingClip.thumbs[0])
                          : outgoingSrc
                    }
                    alt=""
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-0 h-full w-full scale-115 object-cover blur-xl brightness-75"
                  />
                )}
                {outgoingClip.mediaType === "image" ? (
                  <img
                    src={outgoingSrc}
                    alt={outgoingClip.label}
                    style={{
                      ...(buildClipCanvasTransform(outgoingClip, outgoingMotionTransform)
                        ? { transform: buildClipCanvasTransform(outgoingClip, outgoingMotionTransform) }
                        : {}),
                      ...(outgoingCssFilter ? { filter: outgoingCssFilter } : {}),
                    }}
                    className={`relative h-full w-full ${
                      outgoingClip.fit === "cover" ? "object-cover" : "object-contain"
                    }`}
                  />
                ) : (
                  <img
                    src={outgoingClip.thumbs[0] ? saiosAssetUrl(outgoingClip.thumbs[0]) : outgoingSrc}
                    alt={outgoingClip.label}
                    style={{
                      ...(buildClipCanvasTransform(outgoingClip)
                        ? { transform: buildClipCanvasTransform(outgoingClip) }
                        : {}),
                      ...(outgoingCssFilter ? { filter: outgoingCssFilter } : {}),
                    }}
                    className={`relative h-full w-full ${
                      outgoingClip.fit === "cover" ? "object-cover" : "object-contain"
                    }`}
                  />
                )}
              </div>
            )}

            {activeClip ? (
              <div
                style={
                  frame.transition
                    ? buildIncomingTransitionStyle(
                        frame.transition.kind,
                        frame.transition.progress,
                      )
                    : undefined
                }
                className="relative h-full w-full overflow-hidden"
              >
                {activeClip.fit === "blur_fill" && (
                  <img
                    src={
                      activeClip.mediaType === "image"
                        ? activeSrc
                        : activeClip.thumbs[0]
                          ? saiosAssetUrl(activeClip.thumbs[0])
                          : ""
                    }
                    alt=""
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-0 h-full w-full scale-115 object-cover blur-xl brightness-75"
                  />
                )}
                {activeClip.mediaType === "image" ? (
                  <img
                    src={activeSrc}
                    alt={activeClip.label}
                    style={{
                      ...(buildClipCanvasTransform(activeClip, activeMotionTransform)
                        ? { transform: buildClipCanvasTransform(activeClip, activeMotionTransform) }
                        : {}),
                      ...(activeCssFilter ? { filter: activeCssFilter } : {}),
                    }}
                    className={`relative h-full w-full transition-transform duration-75 ${
                      activeClip.fit === "cover" ? "object-cover" : "object-contain"
                    }`}
                  />
                ) : (
                  <video
                    ref={videoRef}
                    src={activeSrc}
                    playsInline
                    preload="auto"
                    onLoadedMetadata={syncVideoNow}
                    onCanPlay={syncVideoNow}
                    style={{
                      ...(buildClipCanvasTransform(activeClip)
                        ? { transform: buildClipCanvasTransform(activeClip) }
                        : {}),
                      ...(activeCssFilter ? { filter: activeCssFilter } : {}),
                    }}
                    className={`relative h-full w-full ${
                      activeClip.fit === "cover" ? "object-cover" : "object-contain"
                    }`}
                  />
                )}
              </div>
            ) : (
              <div className="text-[12px] text-white/40">空白帧（播放头超出片段末尾）</div>
            )}

            {/* 闪白转场实时闪烁叠加层 */}
            {frame.transition?.kind === "flash" && (
              <div
                style={{
                  opacity: Math.max(
                    0,
                    1 - Math.abs(frame.transition.progress - 0.5) * 2.4,
                  ),
                }}
                className="pointer-events-none absolute inset-0 bg-white"
              />
            )}

            {/* 中央交互式画布舞台层：支持 V1 拖拽/缩放、V2 花字双击改字与磁吸参考线 */}
            <NleCanvasOverlayStage
              stageRef={stageRef}
              ratio={state.ratio}
              activeClip={activeClip}
              activeOverlays={activeOverlays}
              selection={selection}
              showSafeGuides={showSafeGuides}
              onSelect={onSelect}
              onBeginDragHistory={onBeginDragHistory}
              onPreviewUpdateVideo={onPreviewUpdateVideo}
              onPreviewUpdateOverlay={onPreviewUpdateOverlay}
              onCommitOverlayText={onCommitOverlayText}
            />

            {/* 实时样式字幕 + 词级卡拉OK高亮 */}
            {state.subtitleMode !== "none" && frame.activeSubtitle && (
              <div
                className={`pointer-events-none absolute inset-x-4 flex justify-center text-center ${
                  state.ratio === "9:16" ? "bottom-[16%]" : "bottom-[8%]"
                }`}
              >
                <div className={`max-w-[90%] text-[14px] leading-snug sm:text-[16px] ${subStyleClass}`}>
                  {frame.activeSubtitle.words && frame.activeSubtitle.words.length > 0 ? (
                    frame.activeSubtitle.words.map((w, idx) => (
                      <span
                        key={`${w.start}-${idx}`}
                        className={idx <= frame.activeWordIndex ? highlightHex : ""}
                      >
                        {w.word}
                      </span>
                    ))
                  ) : (
                    frame.activeSubtitle.text
                  )}
                </div>
              </div>
            )}
          </div>
        )}

        {/* 多轨并发实时音频节点（支持多段 A1 口播 + A2 配乐 + SFX 同时混音试听） */}
        {activeVos.map((vo) => (
          <SyncedAudioTrackItem
            key={vo.id}
            clip={vo}
            currentTime={currentTime}
            playing={playing}
            effectiveVolume={vo.volume}
          />
        ))}
        {activeBgms.map((bgm) => (
          <SyncedAudioTrackItem
            key={bgm.id}
            clip={bgm}
            currentTime={currentTime}
            playing={playing}
            effectiveVolume={
              bgm.duckOnSpeech && speakingNow ? Math.min(bgm.volume, 0.22) : bgm.volume
            }
          />
        ))}
      </div>

      {/* 监视器底部播控条 */}
      <div className="mt-2.5 flex shrink-0 items-center justify-between gap-3 px-1">
        <div className="flex items-center gap-2 text-[11.5px] font-mono text-ink tabular-nums-strict">
          <span className="font-semibold text-[#FF7545]">
            {formatNleTimecode(currentTime)}
          </span>
          <span className="text-ink-3">/</span>
          <span className="text-ink-2">{formatNleTimecode(totalDuration)}</span>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={totalDuration <= 0}
            onClick={() => onSeekTo(Math.max(0, currentTime - 1 / Math.max(15, state.fps || 30)))}
            title="后退 1 帧 (←)"
            className="tactile-press rounded-xl bg-paper-2 p-1.5 text-ink-2 hover:text-ink disabled:opacity-35"
          >
            <SkipBack className="h-3.5 w-3.5" aria-hidden />
          </button>
          <button
            type="button"
            disabled={totalDuration <= 0}
            onClick={onTogglePlay}
            title="播放 / 暂停 (Space)"
            className="tactile-press inline-flex h-8 w-8 items-center justify-center rounded-full bg-[#17191D] text-white shadow-sm disabled:opacity-35"
          >
            {playing ? (
              <Pause className="h-3.5 w-3.5" aria-hidden />
            ) : (
              <Play className="h-3.5 w-3.5 translate-x-[0.5px]" aria-hidden />
            )}
          </button>
          <button
            type="button"
            disabled={totalDuration <= 0}
            onClick={() => onSeekTo(Math.min(totalDuration, currentTime + 1 / Math.max(15, state.fps || 30)))}
            title="前进 1 帧 (→)"
            className="tactile-press rounded-xl bg-paper-2 p-1.5 text-ink-2 hover:text-ink disabled:opacity-35"
          >
            <SkipForward className="h-3.5 w-3.5" aria-hidden />
          </button>
        </div>

        <div className="flex items-center gap-1.5 text-[11px] text-ink-3 tabular-nums-strict">
          <button
            type="button"
            onClick={() => setShowSafeGuides((v) => !v)}
            title="显示或隐藏竖屏/横屏安全区参考线"
            className={`tactile-press inline-flex items-center gap-1 rounded-lg px-2 py-0.5 text-[10.5px] font-medium ${
              showSafeGuides ? "bg-[#17191D] text-white" : "bg-paper-2 text-ink-2 hover:text-ink"
            }`}
          >
            <Grid className="h-3 w-3" aria-hidden />
            安全框
          </button>
          {onAddToDirectorChat && activeClip && (
            <button
              type="button"
              onClick={() =>
                onAddToDirectorChat({
                  id: `anc-${Date.now().toString(36)}`,
                  kind: "video",
                  targetId: activeClip.id,
                  label: activeClip.label,
                  startSec: Math.round(currentTime * 100) / 100,
                })
              }
              title="将当前画布镜头与时间码引用到 AI 导演"
              className="tactile-press inline-flex items-center gap-1 rounded-lg bg-[#FFF4EE] px-2 py-0.5 text-[10.5px] font-medium text-[#D95525]"
            >
              <MessageSquarePlus className="h-3 w-3" aria-hidden />
              引用画布
            </button>
          )}
          <span className="rounded-lg bg-paper-2 px-2 py-0.5 font-mono text-ink-2">
            {state.ratio}
          </span>
          <span className="rounded-lg bg-paper-2 px-2 py-0.5 font-mono text-ink-2">
            {state.fps}fps
          </span>
        </div>
      </div>
    </section>
  );
}
