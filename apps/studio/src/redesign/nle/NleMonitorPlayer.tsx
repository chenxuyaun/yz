/**
 * NLE 中上监视器：实时按 Playhead 合成渲染当前视频/图片、同步驱动 A1/A2 音轨与风格化实时高亮字幕。
 */
import { useEffect, useRef } from "react";
import { Film, Pause, Play, SkipBack, SkipForward } from "lucide-react";
import { saiosAssetUrl } from "../../saios/saios-api";
import {
  computeTotalProjectDuration,
  formatNleTimecode,
  resolveCompositeFrameAt,
} from "./nle-engine";
import type { NleProjectState } from "./nle-types";

interface Props {
  state: NleProjectState;
  currentTime: number;
  playing: boolean;
  onTogglePlay: () => void;
  onSeekTo: (sec: number) => void;
}

export function NleMonitorPlayer({
  state,
  currentTime,
  playing,
  onTogglePlay,
  onSeekTo,
}: Props) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const voAudioRef = useRef<HTMLAudioElement | null>(null);
  const bgmAudioRef = useRef<HTMLAudioElement | null>(null);

  const totalDuration = computeTotalProjectDuration(state);
  const frame = resolveCompositeFrameAt(state, currentTime);
  const activeClip = frame.activeSlot?.clip ?? null;
  const activeSrc = activeClip ? saiosAssetUrl(activeClip.sourcePath) : "";
  const activeVo =
    state.voiceoverTrack.find(
      (c) =>
        currentTime >= c.timelineStart &&
        currentTime <= c.timelineStart + (c.sourceEnd - c.sourceStart),
    ) ?? null;
  const activeBgm =
    state.bgmTrack.find(
      (c) =>
        currentTime >= c.timelineStart &&
        currentTime <= c.timelineStart + (c.sourceEnd - c.sourceStart),
    ) ?? null;

  // 驱动视频与独立音频实时贴合 timeline currentTime
  useEffect(() => {
    const v = videoRef.current;
    if (v && activeClip && activeClip.mediaType === "video") {
      const targetPlaybackRate = Math.min(2, Math.max(0.5, activeClip.speed || 1));
      if (Math.abs(v.playbackRate - targetPlaybackRate) > 0.02) {
        v.playbackRate = targetPlaybackRate;
      }
      v.volume = Math.min(1, Math.max(0, activeClip.volume ?? 1));
      if (Math.abs(v.currentTime - frame.mediaTimeSec) > 0.22) {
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
  }, [activeClip, frame.mediaTimeSec, playing]);

  useEffect(() => {
    const syncAudio = (
      el: HTMLAudioElement | null,
      clip: typeof activeVo,
      duckedVolume?: number,
    ) => {
      if (!el) return;
      if (!clip) {
        if (!el.paused) el.pause();
        return;
      }
      const targetSec = clip.sourceStart + Math.max(0, currentTime - clip.timelineStart);
      el.volume = Math.min(1, Math.max(0, duckedVolume ?? clip.volume));
      if (Math.abs(el.currentTime - targetSec) > 0.24) {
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

    const speakingNow =
      Boolean(activeVo) || Boolean(activeClip?.hasAudio && (activeClip.volume ?? 1) > 0.05);
    const bgmVol = activeBgm
      ? activeBgm.duckOnSpeech && speakingNow
        ? Math.min(activeBgm.volume, 0.14)
        : activeBgm.volume
      : 0;
    syncAudio(voAudioRef.current, activeVo);
    syncAudio(bgmAudioRef.current, activeBgm, bgmVol);
  }, [activeBgm, activeClip, activeVo, currentTime, playing]);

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
            className={`relative flex items-center justify-center overflow-hidden rounded-xl bg-black shadow-2xl ${frameAspectClass}`}
          >
            {activeClip ? (
              activeClip.mediaType === "image" ? (
                <img
                  src={activeSrc}
                  alt={activeClip.label}
                  className={`h-full w-full ${
                    activeClip.fit === "contain" ? "object-contain" : "object-cover"
                  }`}
                />
              ) : (
                <video
                  ref={videoRef}
                  src={activeSrc}
                  playsInline
                  preload="auto"
                  className={`h-full w-full ${
                    activeClip.fit === "contain" ? "object-contain" : "object-cover"
                  }`}
                />
              )
            ) : (
              <div className="text-[12px] text-white/40">空白帧（播放头超出片段末尾）</div>
            )}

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

        {/* 隐藏多轨同步音频节点 */}
        <audio
          ref={voAudioRef}
          src={activeVo ? saiosAssetUrl(activeVo.sourcePath) : undefined}
          preload="auto"
        />
        <audio
          ref={bgmAudioRef}
          src={activeBgm ? saiosAssetUrl(activeBgm.sourcePath) : undefined}
          preload="auto"
        />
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
            onClick={() => onSeekTo(Math.max(0, currentTime - 0.1))}
            title="后退 0.1s"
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
            onClick={() => onSeekTo(Math.min(totalDuration, currentTime + 0.1))}
            title="前进 0.1s"
            className="tactile-press rounded-xl bg-paper-2 p-1.5 text-ink-2 hover:text-ink disabled:opacity-35"
          >
            <SkipForward className="h-3.5 w-3.5" aria-hidden />
          </button>
        </div>

        <div className="flex items-center gap-1.5 text-[11px] text-ink-3 tabular-nums-strict">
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
