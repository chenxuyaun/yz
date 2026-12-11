/**
 * AI Video OS 真多轨音画实时预览监视器（供导演工作台、时间线编辑、声音制作共用）。
 * 底层同步渲染 V1 画面（含 blur_fill / cover / contain）、实时字幕、并发 A1/A2 音轨与镜头胶片条。
 */
import { useEffect, useRef } from "react";
import {
  Film,
  Maximize2,
  Pause,
  Play,
  SkipBack,
  SkipForward,
  Volume2,
} from "lucide-react";
import { saiosAssetUrl } from "../../saios/saios-api";
import {
  computeAudioEnvelopeGain,
  computeTotalProjectDuration,
  computeV1TimelineLayout,
  formatNleTimecode,
  resolveCompositeFrameAt,
} from "../nle/nle-engine";
import type { NleAudioClip, NleFitMode, NleProjectState } from "../nle/nle-types";

function AudioPlaybackNode({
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

  const sync = () => {
    const el = ref.current;
    if (!el) return;
    const targetSec = clip.sourceStart + Math.max(0, currentTime - clip.timelineStart);
    el.volume = Math.min(1, Math.max(0, effectiveVolume * computeAudioEnvelopeGain(clip, currentTime)));
    if (el.readyState >= 1 && Math.abs(el.currentTime - targetSec) > 0.24) {
      try {
        el.currentTime = Math.max(0, targetSec);
      } catch {
        // wait metadata
      }
    }
    if (playing && el.paused) void el.play().catch(() => undefined);
    else if (!playing && !el.paused) el.pause();
  };

  useEffect(sync, [clip, currentTime, effectiveVolume, playing]);

  return (
    <audio
      ref={ref}
      src={src}
      preload="auto"
      onLoadedMetadata={sync}
      onCanPlay={sync}
    />
  );
}

interface Props {
  state: NleProjectState;
  shotIndex: number;
  currentTime: number;
  playing: boolean;
  onSelectShot: (idx: number) => void;
  onSeekTo: (sec: number) => void;
  onTogglePlay: () => void;
  onToggleFit?: (nextFit: NleFitMode) => void;
}

export function VideoOsMonitorBox({
  state,
  shotIndex,
  currentTime,
  playing,
  onSelectShot,
  onSeekTo,
  onTogglePlay,
  onToggleFit,
}: Props) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const totalDur = computeTotalProjectDuration(state);
  const { slots } = computeV1TimelineLayout(state.videoTrack);
  const frame = resolveCompositeFrameAt(state, currentTime);
  const activeClip = frame.activeSlot?.clip ?? state.videoTrack[shotIndex] ?? state.videoTrack[0] ?? null;
  const activeSrc = activeClip ? saiosAssetUrl(activeClip.sourcePath) : "";

  const activeVos = state.voiceoverTrack.filter(
    (c) => currentTime >= c.timelineStart && currentTime <= c.timelineStart + (c.sourceEnd - c.sourceStart),
  );
  const activeBgms = state.bgmTrack.filter(
    (c) => currentTime >= c.timelineStart && currentTime <= c.timelineStart + (c.sourceEnd - c.sourceStart),
  );

  const syncVideo = () => {
    const v = videoRef.current;
    if (!v || !activeClip || activeClip.mediaType !== "video") return;
    const rate = Math.min(2, Math.max(0.5, activeClip.speed || 1));
    if (Math.abs(v.playbackRate - rate) > 0.02) v.playbackRate = rate;
    v.volume = Math.min(1, Math.max(0, activeClip.volume ?? 1));
    if (v.readyState >= 1 && Math.abs(v.currentTime - frame.mediaTimeSec) > 0.22) {
      try {
        v.currentTime = Math.max(0, frame.mediaTimeSec);
      } catch {
        // ignore before ready
      }
    }
    if (playing && v.paused) void v.play().catch(() => undefined);
    else if (!playing && !v.paused) v.pause();
  };

  useEffect(syncVideo, [activeClip, frame.mediaTimeSec, playing]);

  const speakingNow = activeVos.length > 0;
  const nextFit: NleFitMode =
    activeClip?.fit === "cover" ? "blur_fill" : activeClip?.fit === "blur_fill" ? "contain" : "cover";
  const fitLabel =
    activeClip?.fit === "cover" ? "铺满" : activeClip?.fit === "contain" ? "完整" : "模糊填充";

  return (
    <div className="flex flex-col gap-2.5">
      {/* 主画面框（暖纸内嵌暗幕舞台，对比清晰不刺眼） */}
      <div className="relative flex aspect-video w-full items-center justify-center overflow-hidden rounded-2xl bg-[#141720] shadow-inner ring-1 ring-black/8">
        {!activeClip ? (
          <div className="flex flex-col items-center gap-1.5 text-center text-white/60">
            <Film className="h-7 w-7 text-white/35" aria-hidden />
            <span className="text-[12px]">暂无镜头，可在「镜头生成」或「资产库」添加素材</span>
          </div>
        ) : (
          <div
            className={`relative flex h-full items-center justify-center overflow-hidden bg-black ${
              state.ratio === "9:16"
                ? "aspect-[9/16]"
                : state.ratio === "1:1"
                  ? "aspect-square"
                  : "w-full"
            }`}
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

            {(() => {
              const colorFilter =
                activeClip.colorPreset === "warm_film"
                  ? "sepia(0.18) saturate(1.12)"
                  : activeClip.colorPreset === "cool_tech"
                    ? "hue-rotate(-8deg) saturate(0.95) contrast(1.06)"
                    : activeClip.colorPreset === "vivid"
                      ? "saturate(1.28) contrast(1.06)"
                      : activeClip.colorPreset === "bw"
                        ? "grayscale(1) contrast(1.08)"
                        : "";
              const b = 1 + (activeClip.brightness ?? 0);
              const c = activeClip.contrast ?? 1;
              const s = activeClip.saturation ?? 1;
              const styleObj = {
                transform: `scale(${activeClip.scale ?? 1}) translate(${(activeClip.offsetX ?? 0) * 100}%, ${(activeClip.offsetY ?? 0) * 100}%)`,
                filter: `brightness(${b}) contrast(${c}) saturate(${s}) ${colorFilter}`.trim(),
              };
              const mediaCls = `relative h-full w-full transition-transform ${
                activeClip.fit === "cover" ? "object-cover" : "object-contain"
              }`;
              return activeClip.mediaType === "image" ? (
                <img src={activeSrc} alt={activeClip.label} style={styleObj} className={mediaCls} />
              ) : (
                <video
                  ref={videoRef}
                  src={activeSrc}
                  playsInline
                  preload="auto"
                  onLoadedMetadata={syncVideo}
                  onCanPlay={syncVideo}
                  style={styleObj}
                  className={mediaCls}
                />
              );
            })()}

            {/* 闪白转场 */}
            {frame.transition?.kind === "flash" && (
              <div
                style={{ opacity: Math.max(0, 1 - Math.abs(frame.transition.progress - 0.5) * 2.4) }}
                className="pointer-events-none absolute inset-0 bg-white"
              />
            )}

            {/* V2 花字 / 贴片叠层实时预览 */}
            {(state.overlayTrack ?? [])
              .filter(
                (ov) =>
                  currentTime >= ov.timelineStart &&
                  currentTime <= ov.timelineStart + ov.durationSec,
              )
              .map((ov) =>
                ov.mediaType === "text" ? (
                  <div
                    key={ov.id}
                    style={{
                      left: `${(ov.x ?? 0.5) * 100}%`,
                      top: `${(ov.y ?? 0.2) * 100}%`,
                      transform: `translate(-50%, -50%) scale(${ov.scale ?? 1})`,
                      color: ov.textColor || "#FFFFFF",
                      backgroundColor: ov.bgColor || "rgba(23,25,29,0.85)",
                      opacity: ov.opacity ?? 1,
                    }}
                    className="pointer-events-none absolute max-w-[88%] rounded-xl px-3 py-1 text-center text-[13px] font-bold shadow-md backdrop-blur-xs"
                  >
                    {ov.text || ov.label}
                  </div>
                ) : (
                  <img
                    key={ov.id}
                    src={saiosAssetUrl(ov.sourcePath)}
                    alt={ov.label}
                    style={{
                      left: `${(ov.x ?? 0.7) * 100}%`,
                      top: `${(ov.y ?? 0.25) * 100}%`,
                      width: `${(ov.scale ?? 0.3) * 100}%`,
                      transform: "translate(-50%, -50%)",
                      opacity: ov.opacity ?? 1,
                    }}
                    className="pointer-events-none absolute rounded-lg object-contain shadow"
                  />
                ),
              )}

            {/* 实时字幕 */}
            {state.subtitleMode !== "none" && frame.activeSubtitle && (
              <div className="pointer-events-none absolute inset-x-4 bottom-[10%] flex justify-center text-center">
                <span className="max-w-[90%] rounded-lg bg-black/55 px-2.5 py-1 text-[13px] font-semibold text-white shadow">
                  {frame.activeSubtitle.text}
                </span>
              </div>
            )}
          </div>
        )}

        {/* 左上标题 & 右上角适应/填充切换 */}
        {activeClip && (
          <>
            <div className="absolute top-2.5 left-2.5 flex items-center gap-1.5">
              <span className="rounded-lg bg-black/65 px-2 py-0.5 text-[11px] font-medium text-white backdrop-blur-sm">
                {activeClip.label}
              </span>
              <span className="rounded-lg bg-[#7959F5]/85 px-1.5 py-0.5 font-mono text-[10px] text-white tabular-nums-strict">
                {state.ratio}
              </span>
            </div>
            <div className="absolute top-2.5 right-2.5 flex items-center gap-1.5">
              {onToggleFit && (
                <button
                  type="button"
                  onClick={() => onToggleFit(nextFit)}
                  title="切换画面填充模式（铺满 / 模糊填充 / 完整）"
                  className="tactile-press inline-flex items-center gap-1 rounded-lg bg-black/65 px-2 py-0.5 text-[10.5px] font-medium text-white backdrop-blur-sm hover:bg-black/80"
                >
                  <Maximize2 className="h-3 w-3" aria-hidden />
                  {fitLabel}
                </button>
              )}
              <span className="rounded-lg bg-black/65 px-2 py-0.5 font-mono text-[10px] text-white/80 tabular-nums-strict">
                {state.fps}fps
              </span>
            </div>
          </>
        )}

        {/* 并发音轨 */}
        {activeVos.map((vo) => (
          <AudioPlaybackNode
            key={vo.id}
            clip={vo}
            currentTime={currentTime}
            playing={playing}
            effectiveVolume={vo.volume}
          />
        ))}
        {activeBgms.map((bgm) => (
          <AudioPlaybackNode
            key={bgm.id}
            clip={bgm}
            currentTime={currentTime}
            playing={playing}
            effectiveVolume={bgm.duckOnSpeech && speakingNow ? Math.min(bgm.volume, 0.22) : bgm.volume}
          />
        ))}
      </div>

      {/* 播放控制条 */}
      <div className="flex items-center gap-2 rounded-xl bg-paper-2 px-3 py-1.5">
        <button
          type="button"
          onClick={onTogglePlay}
          disabled={totalDur <= 0}
          aria-label={playing ? "暂停" : "播放"}
          className="tactile-press grid h-7 w-7 shrink-0 place-items-center rounded-full bg-[#17191D] text-white disabled:opacity-40"
        >
          {playing ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5 translate-x-[0.5px]" />}
        </button>
        <button
          type="button"
          onClick={() => {
            const prevIdx = Math.max(0, shotIndex - 1);
            onSelectShot(prevIdx);
            onSeekTo(slots[prevIdx]?.timelineStart ?? 0);
          }}
          disabled={state.videoTrack.length === 0}
          title="上一镜"
          className="tactile-press rounded-lg p-1 text-ink-2 hover:bg-white hover:text-ink disabled:opacity-35"
        >
          <SkipBack className="h-3.5 w-3.5" aria-hidden />
        </button>
        <button
          type="button"
          onClick={() => {
            const nextIdx = Math.min(state.videoTrack.length - 1, shotIndex + 1);
            onSelectShot(nextIdx);
            onSeekTo(slots[nextIdx]?.timelineStart ?? 0);
          }}
          disabled={state.videoTrack.length === 0}
          title="下一镜"
          className="tactile-press rounded-lg p-1 text-ink-2 hover:bg-white hover:text-ink disabled:opacity-35"
        >
          <SkipForward className="h-3.5 w-3.5" aria-hidden />
        </button>

        <span className="font-mono text-[11px] font-medium text-[#FF7545] tabular-nums-strict">
          {formatNleTimecode(currentTime)}
        </span>
        <input
          type="range"
          min={0}
          max={Math.max(0.1, totalDur)}
          step={0.05}
          value={Math.min(totalDur, currentTime)}
          onChange={(e) => onSeekTo(Number(e.target.value))}
          aria-label="播放位置"
          className="flex-1 accent-[#17191D]"
        />
        <span className="font-mono text-[11px] text-ink-3 tabular-nums-strict">
          {formatNleTimecode(totalDur)}
        </span>
        <Volume2 className="h-3.5 w-3.5 text-ink-3" aria-hidden />
      </div>

      {/* 镜头胶片缩略带 */}
      {state.videoTrack.length > 0 && (
        <div className="flex gap-1.5 overflow-x-auto pb-0.5">
          {slots.map((slot) => {
            const selected = slot.index === shotIndex;
            const thumb =
              slot.clip.mediaType === "image"
                ? saiosAssetUrl(slot.clip.sourcePath)
                : slot.clip.thumbs[0]
                  ? saiosAssetUrl(slot.clip.thumbs[0])
                  : "";
            return (
              <button
                key={slot.clip.id}
                type="button"
                onClick={() => {
                  onSelectShot(slot.index);
                  onSeekTo(slot.timelineStart);
                }}
                className={`tactile-press group relative flex w-24 shrink-0 flex-col overflow-hidden rounded-xl border text-left transition ${
                  selected
                    ? "border-[#FF7545] bg-[#FFF4EE] ring-1 ring-[#FF7545]/30"
                    : "border-black/8 bg-paper-2 hover:bg-white"
                }`}
              >
                <div className="aspect-video w-full overflow-hidden bg-[#17191D]">
                  {thumb ? (
                    <img src={thumb} alt="" className="h-full w-full object-cover" />
                  ) : (
                    <div className="grid h-full w-full place-items-center text-white/40">
                      <Film className="h-4 w-4" />
                    </div>
                  )}
                </div>
                <div className="flex items-center justify-between gap-1 px-1.5 py-1 text-[10px]">
                  <span className="truncate font-medium text-ink">
                    {slot.index + 1}.{slot.clip.label}
                  </span>
                  <span className="shrink-0 font-mono text-ink-3 tabular-nums-strict">
                    {slot.effectiveDuration.toFixed(1)}s
                  </span>
                </div>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
