/**
 * NLE 右上栏：上下文属性精修与成片设置面板。
 */
import { motion } from "motion/react";
import {
  CheckCircle2,
  FolderOpen,
  Mic,
  Music2,
  RotateCcw,
  Send,
  SlidersHorizontal,
  Sparkles,
  Trash2,
} from "lucide-react";
import { formatBytes } from "../../saios/saios-api";
import { formatNleTimecode, resyncSubtitleCueWords } from "./nle-engine";
import {
  NLE_COLOR_PRESETS,
  NLE_MOTION_PRESETS,
  NLE_SUBTITLE_PRESETS,
  NLE_TRANSITIONS,
  type NleAudioClip,
  type NleColorPreset,
  type NleMotionPreset,
  type NleOverlayClip,
  type NleProjectState,
  type NleRatio,
  type NleSelection,
  type NleSubtitleCue,
  type NleSubtitleMode,
  type NleSubtitlePreset,
  type NleTransitionKind,
  type NleVideoClip,
} from "./nle-types";
import { TACTILE_SPRING } from "../utils/tactile-motion";

const RATIOS: { value: NleRatio; label: string }[] = [
  { value: "source", label: "原画幅" },
  { value: "16:9", label: "16:9" },
  { value: "9:16", label: "9:16" },
  { value: "1:1", label: "1:1" },
];

const SUB_MODES: { value: NleSubtitleMode; label: string }[] = [
  { value: "burn", label: "烧录字幕" },
  { value: "sidecar", label: "外挂 .srt" },
  { value: "none", label: "关闭" },
];

interface Props {
  state: NleProjectState;
  selection: NleSelection;
  onClearSelection: () => void;
  onUpdateProjectSettings: (
    patch: Partial<Pick<NleProjectState, "ratio" | "fps" | "subtitleMode" | "subtitlePreset">>,
  ) => void;
  onUpdateVideoClip: (id: string, patch: Partial<NleVideoClip>) => void;
  onUpdateOverlayClip: (id: string, patch: Partial<NleOverlayClip>) => void;
  onUpdateAudioClip: (kind: "voiceover" | "bgm", id: string, patch: Partial<NleAudioClip>) => void;
  onUpdateSubtitleCue: (id: string, patch: Partial<NleSubtitleCue>) => void;
  onExtractAudioFromVideo: (videoClipId: string) => void;
  onDeleteSelected: () => void;
  onRevealOutput: (path: string) => void;
  onSendToBrowser?: (path: string) => void;
}

export function NleInspectorPanel({
  state,
  selection,
  onClearSelection,
  onUpdateProjectSettings,
  onUpdateVideoClip,
  onUpdateOverlayClip,
  onUpdateAudioClip,
  onUpdateSubtitleCue,
  onExtractAudioFromVideo,
  onDeleteSelected,
  onRevealOutput,
  onSendToBrowser,
}: Props) {
  const selectedVideo =
    selection?.kind === "video"
      ? state.videoTrack.find((c) => c.id === selection.id) ?? null
      : null;
  const selectedOverlay =
    selection?.kind === "overlay"
      ? (state.overlayTrack ?? []).find((o) => o.id === selection.id) ?? null
      : null;
  const selectedAudio =
    selection?.kind === "voiceover"
      ? state.voiceoverTrack.find((c) => c.id === selection.id) ?? null
      : selection?.kind === "bgm"
        ? state.bgmTrack.find((c) => c.id === selection.id) ?? null
        : null;
  const selectedCue =
    selection?.kind === "subtitle"
      ? state.subtitleTrack.find((c) => c.id === selection.id) ?? null
      : null;

  return (
    <section className="tactile-card flex h-full min-h-0 w-full flex-col overflow-hidden rounded-[20px] p-3 lg:w-[296px] lg:shrink-0">
      <div className="mb-2.5 flex shrink-0 items-center justify-between">
        <div className="flex items-center gap-1.5 text-[13px] font-semibold text-ink">
          <SlidersHorizontal className="h-3.5 w-3.5 text-ink-2" aria-hidden />
          <span>
            {selectedVideo
              ? "视频片段属性"
              : selectedOverlay
                ? "V2 贴纸 / 画中画属性"
                : selectedAudio
                  ? selection?.kind === "bgm"
                    ? "BGM 配乐属性"
                    : "口播音频属性"
                  : selectedCue
                    ? "字幕片段属性"
                    : "工程输出与样式"}
          </span>
        </div>
        {selection && (
          <button
            type="button"
            onClick={onClearSelection}
            className="tactile-press rounded-lg bg-paper-2 px-2 py-0.5 text-[10.5px] text-ink-2 hover:text-ink"
          >
            工程设置
          </button>
        )}
      </div>

      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto pr-0.5 text-[11.5px]">
        {/* 情况 1：选中 V1 视频/图片片段 */}
        {selectedVideo && (
          <div className="space-y-3">
            <div className="rounded-2xl bg-paper-2 p-2.5">
              <div className="truncate font-medium text-ink">{selectedVideo.label}</div>
              <div className="mt-0.5 font-mono text-[10.5px] text-ink-3 tabular-nums-strict">
                区间 {formatNleTimecode(selectedVideo.sourceStart)}–
                {formatNleTimecode(selectedVideo.sourceEnd)}（原长{" "}
                {formatNleTimecode(selectedVideo.sourceDuration)}）
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <label className="space-y-1">
                <span className="text-ink-3">素材入点 (s)</span>
                <input
                  type="number"
                  step="0.1"
                  min="0"
                  max={Math.max(0, selectedVideo.sourceEnd - 0.2)}
                  value={Number(selectedVideo.sourceStart.toFixed(2))}
                  onChange={(e) => {
                    const v = Number(e.target.value);
                    if (Number.isFinite(v) && v >= 0 && v < selectedVideo.sourceEnd - 0.2) {
                      onUpdateVideoClip(selectedVideo.id, { sourceStart: v });
                    }
                  }}
                  className="tactile-input w-full rounded-xl bg-paper-2 px-2.5 py-1.5 font-mono text-ink tabular-nums-strict"
                />
              </label>
              <label className="space-y-1">
                <span className="text-ink-3">素材出点 (s)</span>
                <input
                  type="number"
                  step="0.1"
                  min={selectedVideo.sourceStart + 0.2}
                  max={selectedVideo.mediaType === "image" ? 30 : selectedVideo.sourceDuration}
                  value={Number(selectedVideo.sourceEnd.toFixed(2))}
                  onChange={(e) => {
                    const v = Number(e.target.value);
                    const cap = selectedVideo.mediaType === "image" ? 30 : selectedVideo.sourceDuration;
                    if (Number.isFinite(v) && v > selectedVideo.sourceStart + 0.2 && v <= cap) {
                      onUpdateVideoClip(selectedVideo.id, { sourceEnd: v });
                    }
                  }}
                  className="tactile-input w-full rounded-xl bg-paper-2 px-2.5 py-1.5 font-mono text-ink tabular-nums-strict"
                />
              </label>
            </div>

            {selectedVideo.mediaType === "video" && (
              <>
                <div className="space-y-1">
                  <div className="flex justify-between text-ink-2">
                    <span>播放倍速</span>
                    <span className="font-mono tabular-nums-strict">{selectedVideo.speed}x</span>
                  </div>
                  <div className="relative grid grid-cols-5 gap-1 rounded-xl bg-paper-2 p-1">
                    {[0.5, 0.75, 1, 1.25, 1.5].map((sp) => {
                      const activeSp = Math.abs(selectedVideo.speed - sp) < 0.05;
                      return (
                        <button
                          key={sp}
                          type="button"
                          onClick={() => onUpdateVideoClip(selectedVideo.id, { speed: sp })}
                          className={`tactile-press relative z-10 rounded-lg py-1 font-mono text-[10.5px] tabular-nums-strict ${
                            activeSp ? "text-white" : "text-ink-2"
                          }`}
                        >
                          {activeSp && (
                            <motion.span
                              layoutId="nle-speed-pill"
                              transition={TACTILE_SPRING}
                              aria-hidden="true"
                              className="pointer-events-none absolute inset-0 -z-10 rounded-lg bg-[#17191D]"
                            />
                          )}
                          {sp}x
                        </button>
                      );
                    })}
                  </div>
                </div>

                <label className="block space-y-1">
                  <div className="flex justify-between text-ink-2">
                    <span>原声音量</span>
                    <span className="font-mono tabular-nums-strict">
                      {Math.round(selectedVideo.volume * 100)}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min="0"
                    max="1.5"
                    step="0.05"
                    value={selectedVideo.volume}
                    onChange={(e) =>
                      onUpdateVideoClip(selectedVideo.id, { volume: Number(e.target.value) })
                    }
                    className="w-full accent-[#17191D]"
                  />
                </label>

                {selectedVideo.hasAudio && selectedVideo.volume > 0.01 && (
                  <button
                    type="button"
                    onClick={() => onExtractAudioFromVideo(selectedVideo.id)}
                    className="tactile-press flex w-full items-center justify-center gap-1.5 rounded-xl bg-paper-2 py-1.5 text-[11px] font-medium text-ink hover:bg-paper-3/80"
                  >
                    <Mic className="h-3.5 w-3.5 text-jade" aria-hidden />
                    分离原声至 A1 轨（J/L Cut）
                  </button>
                )}
              </>
            )}

            <div className="space-y-2 rounded-2xl bg-paper-2 p-2.5">
              <div className="flex items-center justify-between text-ink-2">
                <span>滤镜预设与调色</span>
                <button
                  type="button"
                  onClick={() =>
                    onUpdateVideoClip(selectedVideo.id, {
                      colorPreset: "none",
                      brightness: 0,
                      contrast: 1,
                      saturation: 1,
                    })
                  }
                  className="inline-flex items-center gap-0.5 text-[10px] text-ink-3 hover:text-ink"
                >
                  <RotateCcw className="h-2.5 w-2.5" aria-hidden />
                  还原
                </button>
              </div>
              <div className="grid grid-cols-5 gap-1">
                {NLE_COLOR_PRESETS.map((cp) => (
                  <button
                    key={cp.value}
                    type="button"
                    onClick={() =>
                      onUpdateVideoClip(selectedVideo.id, {
                        colorPreset: cp.value as NleColorPreset,
                      })
                    }
                    className={`tactile-press rounded-lg py-1 text-[10px] ${
                      (selectedVideo.colorPreset ?? "none") === cp.value
                        ? "bg-[#17191D] font-medium text-white"
                        : "bg-white text-ink-2 hover:text-ink"
                    }`}
                  >
                    {cp.label}
                  </button>
                ))}
              </div>
              <div className="space-y-1.5 pt-0.5 text-[10.5px]">
                <label className="block">
                  <div className="flex justify-between text-ink-3">
                    <span>亮度</span>
                    <span className="font-mono tabular-nums-strict">
                      {(selectedVideo.brightness ?? 0) >= 0 ? "+" : ""}
                      {Math.round((selectedVideo.brightness ?? 0) * 100)}
                    </span>
                  </div>
                  <input
                    type="range"
                    min="-0.3"
                    max="0.3"
                    step="0.02"
                    value={selectedVideo.brightness ?? 0}
                    onChange={(e) =>
                      onUpdateVideoClip(selectedVideo.id, { brightness: Number(e.target.value) })
                    }
                    className="w-full accent-[#17191D]"
                  />
                </label>
                <label className="block">
                  <div className="flex justify-between text-ink-3">
                    <span>对比度</span>
                    <span className="font-mono tabular-nums-strict">
                      {Math.round((selectedVideo.contrast ?? 1) * 100)}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min="0.7"
                    max="1.4"
                    step="0.02"
                    value={selectedVideo.contrast ?? 1}
                    onChange={(e) =>
                      onUpdateVideoClip(selectedVideo.id, { contrast: Number(e.target.value) })
                    }
                    className="w-full accent-[#17191D]"
                  />
                </label>
                <label className="block">
                  <div className="flex justify-between text-ink-3">
                    <span>饱和度</span>
                    <span className="font-mono tabular-nums-strict">
                      {Math.round((selectedVideo.saturation ?? 1) * 100)}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min="0"
                    max="1.8"
                    step="0.05"
                    value={selectedVideo.saturation ?? 1}
                    onChange={(e) =>
                      onUpdateVideoClip(selectedVideo.id, { saturation: Number(e.target.value) })
                    }
                    className="w-full accent-[#FF7545]"
                  />
                </label>
              </div>
            </div>

            <div className="space-y-2 rounded-2xl bg-paper-2 p-2.5">
              <div className="flex items-center justify-between text-ink-2">
                <span>画面适配与画布变换</span>
                {((selectedVideo.scale ?? 1) !== 1 ||
                  (selectedVideo.offsetX ?? 0) !== 0 ||
                  (selectedVideo.offsetY ?? 0) !== 0) && (
                  <button
                    type="button"
                    onClick={() =>
                      onUpdateVideoClip(selectedVideo.id, {
                        scale: 1,
                        offsetX: 0,
                        offsetY: 0,
                      })
                    }
                    className="inline-flex items-center gap-0.5 text-[10px] text-[#FF7545] hover:underline"
                  >
                    <RotateCcw className="h-2.5 w-2.5" aria-hidden />
                    居中 100%
                  </button>
                )}
              </div>
              <div className="grid grid-cols-3 gap-1 rounded-xl bg-white p-1">
                {(
                  [
                    { v: "blur_fill", label: "模糊填充" },
                    { v: "cover", label: "铺满裁切" },
                    { v: "contain", label: "完整留黑" },
                  ] as const
                ).map((m) => (
                  <button
                    key={m.v}
                    type="button"
                    onClick={() => onUpdateVideoClip(selectedVideo.id, { fit: m.v })}
                    className={`tactile-press rounded-lg py-1 text-[10.5px] font-medium ${
                      selectedVideo.fit === m.v ? "bg-[#17191D] text-white" : "text-ink-2"
                    }`}
                  >
                    {m.label}
                  </button>
                ))}
              </div>
              <label className="block space-y-1 text-[10.5px]">
                <div className="flex justify-between text-ink-3">
                  <span>画布缩放（可直接在中间画布拖拽/拉角）</span>
                  <span className="font-mono tabular-nums-strict">
                    {Math.round((selectedVideo.scale ?? 1) * 100)}%
                  </span>
                </div>
                <input
                  type="range"
                  min="0.5"
                  max="2.2"
                  step="0.02"
                  value={selectedVideo.scale ?? 1}
                  onChange={(e) =>
                    onUpdateVideoClip(selectedVideo.id, { scale: Number(e.target.value) })
                  }
                  className="w-full accent-[#17191D]"
                />
              </label>
            </div>

            {selectedVideo.mediaType === "image" && (
              <div className="space-y-1.5 rounded-2xl bg-paper-2 p-2.5">
                <span className="text-ink-2">静态图动态运镜</span>
                <div className="grid grid-cols-3 gap-1">
                  {NLE_MOTION_PRESETS.map((mp) => (
                    <button
                      key={mp.value}
                      type="button"
                      onClick={() =>
                        onUpdateVideoClip(selectedVideo.id, {
                          motionPreset: mp.value as NleMotionPreset,
                        })
                      }
                      className={`tactile-press rounded-lg py-1 text-[10.5px] ${
                        (selectedVideo.motionPreset ?? "none") === mp.value
                          ? "bg-[#17191D] font-medium text-white"
                          : "bg-white text-ink-2 hover:text-ink"
                      }`}
                    >
                      {mp.label}
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="space-y-1.5 rounded-2xl bg-paper-2 p-2.5">
              <div className="flex items-center justify-between text-ink-2">
                <span>片尾转场（衔接下一镜）</span>
                <span className="font-mono text-[10.5px] tabular-nums-strict">
                  {selectedVideo.transitionAfter === "none"
                    ? "无"
                    : `${selectedVideo.transitionDuration.toFixed(1)}s`}
                </span>
              </div>
              <div className="grid grid-cols-4 gap-1">
                {NLE_TRANSITIONS.map((t) => (
                  <button
                    key={t.value}
                    type="button"
                    onClick={() =>
                      onUpdateVideoClip(selectedVideo.id, {
                        transitionAfter: t.value as NleTransitionKind,
                      })
                    }
                    className={`tactile-press rounded-lg py-1 text-[10.5px] ${
                      selectedVideo.transitionAfter === t.value
                        ? "bg-[#17191D] font-medium text-white"
                        : "bg-white text-ink-2 hover:text-ink"
                    }`}
                  >
                    {t.label}
                  </button>
                ))}
              </div>
              {selectedVideo.transitionAfter !== "none" && (
                <input
                  type="range"
                  min="0.2"
                  max="1.5"
                  step="0.1"
                  value={selectedVideo.transitionDuration}
                  onChange={(e) =>
                    onUpdateVideoClip(selectedVideo.id, {
                      transitionDuration: Number(e.target.value),
                    })
                  }
                  className="mt-1 w-full accent-[#FF7545]"
                />
              )}
            </div>

            <button
              type="button"
              onClick={onDeleteSelected}
              className="tactile-press flex w-full items-center justify-center gap-1 rounded-xl bg-cinnabar/10 py-2 text-[11.5px] font-medium text-cinnabar hover:bg-cinnabar/15"
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden />
              波纹删除此镜头
            </button>
          </div>
        )}

        {/* 情况 1.5：选中 V2 贴纸 / 画中画叠加层 */}
        {selectedOverlay && (
          <div className="space-y-3">
            <div className="rounded-2xl bg-paper-2 p-2.5">
              <div className="truncate font-medium text-ink">{selectedOverlay.label}</div>
              <div className="mt-0.5 text-[10.5px] text-ink-3">
                可在中央监视器画面内直接拖动调整位置
              </div>
            </div>

            {selectedOverlay.mediaType === "text" && (
              <div className="space-y-2 rounded-2xl bg-paper-2 p-2.5">
                <label className="block space-y-1">
                  <span className="text-ink-2">花字内容</span>
                  <textarea
                    rows={2}
                    value={selectedOverlay.text ?? ""}
                    onChange={(e) =>
                      onUpdateOverlayClip(selectedOverlay.id, {
                        text: e.target.value,
                        label: e.target.value.slice(0, 14) || "文字花字",
                      })
                    }
                    className="tactile-input w-full resize-none rounded-xl bg-white p-2 text-[12px] text-ink"
                  />
                </label>
                <label className="block space-y-1">
                  <div className="flex justify-between text-ink-3">
                    <span>字号大小</span>
                    <span className="font-mono tabular-nums-strict">
                      {selectedOverlay.fontSize ?? 28}px
                    </span>
                  </div>
                  <input
                    type="range"
                    min="16"
                    max="48"
                    step="2"
                    value={selectedOverlay.fontSize ?? 28}
                    onChange={(e) =>
                      onUpdateOverlayClip(selectedOverlay.id, { fontSize: Number(e.target.value) })
                    }
                    className="w-full accent-[#17191D]"
                  />
                </label>
                <div className="grid grid-cols-4 gap-1">
                  {[
                    { name: "墨黑", tc: "#FFFFFF", bg: "#17191D" },
                    { name: "暖橘", tc: "#FFFFFF", bg: "#FF7545" },
                    { name: "暖纸", tc: "#17191D", bg: "#FBF9F5" },
                    { name: "翡翠", tc: "#FFFFFF", bg: "#1E5E4B" },
                  ].map((sw) => (
                    <button
                      key={sw.name}
                      type="button"
                      onClick={() =>
                        onUpdateOverlayClip(selectedOverlay.id, {
                          textColor: sw.tc,
                          bgColor: sw.bg,
                        })
                      }
                      style={{ backgroundColor: sw.bg, color: sw.tc }}
                      className="tactile-press rounded-lg border border-black/10 py-1 text-[10px] font-semibold"
                    >
                      {sw.name}
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="grid grid-cols-2 gap-2">
              <label className="space-y-1">
                <span className="text-ink-3">轨起点 (s)</span>
                <input
                  type="number"
                  step="0.1"
                  min="0"
                  value={Number(selectedOverlay.timelineStart.toFixed(2))}
                  onChange={(e) => {
                    const v = Number(e.target.value);
                    if (Number.isFinite(v) && v >= 0) {
                      onUpdateOverlayClip(selectedOverlay.id, { timelineStart: v });
                    }
                  }}
                  className="tactile-input w-full rounded-xl bg-paper-2 px-2.5 py-1.5 font-mono text-ink tabular-nums-strict"
                />
              </label>
              <label className="space-y-1">
                <span className="text-ink-3">显示时长 (s)</span>
                <input
                  type="number"
                  step="0.1"
                  min="0.2"
                  value={Number(selectedOverlay.durationSec.toFixed(2))}
                  onChange={(e) => {
                    const v = Number(e.target.value);
                    if (Number.isFinite(v) && v >= 0.2) {
                      onUpdateOverlayClip(selectedOverlay.id, { durationSec: v });
                    }
                  }}
                  className="tactile-input w-full rounded-xl bg-paper-2 px-2.5 py-1.5 font-mono text-ink tabular-nums-strict"
                />
              </label>
            </div>

            <label className="block space-y-1">
              <div className="flex justify-between text-ink-2">
                <span>窗口大小（相对画宽）</span>
                <span className="font-mono tabular-nums-strict">
                  {Math.round(selectedOverlay.scale * 100)}%
                </span>
              </div>
              <input
                type="range"
                min="0.1"
                max="0.95"
                step="0.02"
                value={selectedOverlay.scale}
                onChange={(e) =>
                  onUpdateOverlayClip(selectedOverlay.id, { scale: Number(e.target.value) })
                }
                className="w-full accent-[#17191D]"
              />
            </label>

            <label className="block space-y-1">
              <div className="flex justify-between text-ink-2">
                <span>不透明度</span>
                <span className="font-mono tabular-nums-strict">
                  {Math.round(selectedOverlay.opacity * 100)}%
                </span>
              </div>
              <input
                type="range"
                min="0.1"
                max="1"
                step="0.05"
                value={selectedOverlay.opacity}
                onChange={(e) =>
                  onUpdateOverlayClip(selectedOverlay.id, { opacity: Number(e.target.value) })
                }
                className="w-full accent-[#FF7545]"
              />
            </label>

            <div className="grid grid-cols-2 gap-2">
              <label className="space-y-1">
                <span className="text-ink-3">水平 X ({Math.round(selectedOverlay.x * 100)}%)</span>
                <input
                  type="range"
                  min="0.05"
                  max="0.95"
                  step="0.02"
                  value={selectedOverlay.x}
                  onChange={(e) =>
                    onUpdateOverlayClip(selectedOverlay.id, { x: Number(e.target.value) })
                  }
                  className="w-full accent-[#17191D]"
                />
              </label>
              <label className="space-y-1">
                <span className="text-ink-3">垂直 Y ({Math.round(selectedOverlay.y * 100)}%)</span>
                <input
                  type="range"
                  min="0.05"
                  max="0.95"
                  step="0.02"
                  value={selectedOverlay.y}
                  onChange={(e) =>
                    onUpdateOverlayClip(selectedOverlay.id, { y: Number(e.target.value) })
                  }
                  className="w-full accent-[#17191D]"
                />
              </label>
            </div>

            <button
              type="button"
              onClick={onDeleteSelected}
              className="tactile-press flex w-full items-center justify-center gap-1 rounded-xl bg-cinnabar/10 py-2 text-[11.5px] font-medium text-cinnabar hover:bg-cinnabar/15"
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden />
              删除此叠加层
            </button>
          </div>
        )}

        {/* 情况 2：选中 A1/A2 音频片段 */}
        {selectedAudio && (selection?.kind === "voiceover" || selection?.kind === "bgm") && (
          <div className="space-y-3">
            <div className="flex items-center gap-2 rounded-2xl bg-paper-2 p-2.5">
              <Music2 className="h-4 w-4 shrink-0 text-[#FF7545]" aria-hidden />
              <div className="min-w-0">
                <div className="truncate font-medium text-ink">{selectedAudio.label}</div>
                <div className="font-mono text-[10.5px] text-ink-3 tabular-nums-strict">
                  轨起点 {formatNleTimecode(selectedAudio.timelineStart)} · 长{" "}
                  {(selectedAudio.sourceEnd - selectedAudio.sourceStart).toFixed(1)}s
                </div>
              </div>
            </div>

            <label className="block space-y-1">
              <div className="flex justify-between text-ink-2">
                <span>轨道音量</span>
                <span className="font-mono tabular-nums-strict">
                  {Math.round(selectedAudio.volume * 100)}%
                </span>
              </div>
              <input
                type="range"
                min="0"
                max="1.8"
                step="0.05"
                value={selectedAudio.volume}
                onChange={(e) =>
                  onUpdateAudioClip(selection.kind as "voiceover" | "bgm", selectedAudio.id, {
                    volume: Number(e.target.value),
                  })
                }
                className="w-full accent-[#17191D]"
              />
            </label>

            <div className="grid grid-cols-2 gap-2">
              <label className="space-y-1">
                <span className="text-ink-3">淡入 (秒)</span>
                <input
                  type="number"
                  step="0.1"
                  min="0"
                  max="5"
                  value={selectedAudio.fadeIn}
                  onChange={(e) =>
                    onUpdateAudioClip(selection.kind as "voiceover" | "bgm", selectedAudio.id, {
                      fadeIn: Math.max(0, Number(e.target.value)),
                    })
                  }
                  className="tactile-input w-full rounded-xl bg-paper-2 px-2.5 py-1.5 font-mono tabular-nums-strict"
                />
              </label>
              <label className="space-y-1">
                <span className="text-ink-3">淡出 (秒)</span>
                <input
                  type="number"
                  step="0.1"
                  min="0"
                  max="5"
                  value={selectedAudio.fadeOut}
                  onChange={(e) =>
                    onUpdateAudioClip(selection.kind as "voiceover" | "bgm", selectedAudio.id, {
                      fadeOut: Math.max(0, Number(e.target.value)),
                    })
                  }
                  className="tactile-input w-full rounded-xl bg-paper-2 px-2.5 py-1.5 font-mono tabular-nums-strict"
                />
              </label>
            </div>

            {selection.kind === "bgm" && (
              <label className="flex items-center justify-between rounded-xl bg-paper-2 px-3 py-2.5">
                <div>
                  <div className="font-medium text-ink">人声自动闪避</div>
                  <div className="text-[10.5px] text-ink-3">口播/原声响起时自动压低 BGM</div>
                </div>
                <input
                  type="checkbox"
                  checked={selectedAudio.duckOnSpeech}
                  onChange={(e) =>
                    onUpdateAudioClip("bgm", selectedAudio.id, {
                      duckOnSpeech: e.target.checked,
                    })
                  }
                  className="h-4 w-4 accent-[#17191D]"
                />
              </label>
            )}

            <button
              type="button"
              onClick={onDeleteSelected}
              className="tactile-press flex w-full items-center justify-center gap-1 rounded-xl bg-cinnabar/10 py-2 text-[11.5px] font-medium text-cinnabar"
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden />
              移除此音频
            </button>
          </div>
        )}

        {/* 情况 3：选中 T1 字幕块 */}
        {selectedCue && (
          <div className="space-y-3">
            <label className="block space-y-1">
              <span className="text-ink-2">字幕文本</span>
              <textarea
                rows={3}
                value={selectedCue.text}
                onChange={(e) => {
                  const synced = resyncSubtitleCueWords(selectedCue, e.target.value);
                  onUpdateSubtitleCue(selectedCue.id, {
                    text: synced.text,
                    words: synced.words,
                  });
                }}
                className="tactile-input w-full resize-none rounded-xl bg-paper-2 p-2.5 text-[12px] text-ink"
              />
            </label>
            <div className="grid grid-cols-2 gap-2">
              <label className="space-y-1">
                <span className="text-ink-3">出现时间 (s)</span>
                <input
                  type="number"
                  step="0.1"
                  min="0"
                  value={Number(selectedCue.start.toFixed(2))}
                  onChange={(e) => {
                    const v = Number(e.target.value);
                    if (Number.isFinite(v) && v >= 0 && v < selectedCue.end - 0.1) {
                      onUpdateSubtitleCue(selectedCue.id, { start: v });
                    }
                  }}
                  className="tactile-input w-full rounded-xl bg-paper-2 px-2.5 py-1.5 font-mono tabular-nums-strict"
                />
              </label>
              <label className="space-y-1">
                <span className="text-ink-3">结束时间 (s)</span>
                <input
                  type="number"
                  step="0.1"
                  min={selectedCue.start + 0.1}
                  value={Number(selectedCue.end.toFixed(2))}
                  onChange={(e) => {
                    const v = Number(e.target.value);
                    if (Number.isFinite(v) && v > selectedCue.start + 0.1) {
                      onUpdateSubtitleCue(selectedCue.id, { end: v });
                    }
                  }}
                  className="tactile-input w-full rounded-xl bg-paper-2 px-2.5 py-1.5 font-mono tabular-nums-strict"
                />
              </label>
            </div>
            <button
              type="button"
              onClick={onDeleteSelected}
              className="tactile-press flex w-full items-center justify-center gap-1 rounded-xl bg-cinnabar/10 py-2 text-[11.5px] font-medium text-cinnabar"
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden />
              删除本条字幕
            </button>
          </div>
        )}

        {/* 情况 4：工程默认参数、字幕风格与最近成片 */}
        {!selectedVideo && !selectedOverlay && !selectedAudio && !selectedCue && (
          <div className="space-y-3.5">
            <div className="space-y-1.5">
              <div className="text-ink-2">画幅比例</div>
              <div className="relative grid grid-cols-4 gap-1 rounded-2xl bg-paper-2 p-1">
                {RATIOS.map((r) => {
                  const active = state.ratio === r.value;
                  return (
                    <button
                      key={r.value}
                      type="button"
                      onClick={() => onUpdateProjectSettings({ ratio: r.value })}
                      className={`tactile-press relative z-10 rounded-xl py-1.5 text-[11px] font-medium tabular-nums-strict ${
                        active ? "text-white" : "text-ink-2"
                      }`}
                    >
                      {active && (
                        <motion.span
                          layoutId="nle-ratio-pill"
                          transition={TACTILE_SPRING}
                          aria-hidden="true"
                          className="pointer-events-none absolute inset-0 -z-10 rounded-xl bg-[#17191D]"
                        />
                      )}
                      {r.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="text-ink-2">字幕模式</div>
              <div className="relative grid grid-cols-3 gap-1 rounded-2xl bg-paper-2 p-1">
                {SUB_MODES.map((m) => {
                  const active = state.subtitleMode === m.value;
                  return (
                    <button
                      key={m.value}
                      type="button"
                      onClick={() => onUpdateProjectSettings({ subtitleMode: m.value })}
                      className={`tactile-press relative z-10 rounded-xl py-1.5 text-[11px] font-medium ${
                        active ? "text-white" : "text-ink-2"
                      }`}
                    >
                      {active && (
                        <motion.span
                          layoutId="nle-submode-pill"
                          transition={TACTILE_SPRING}
                          aria-hidden="true"
                          className="pointer-events-none absolute inset-0 -z-10 rounded-xl bg-[#17191D]"
                        />
                      )}
                      {m.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {state.subtitleMode !== "none" && (
              <div className="space-y-1.5">
                <div className="flex items-center gap-1 text-ink-2">
                  <Sparkles className="h-3.5 w-3.5 text-[#FF7545]" aria-hidden />
                  <span>烧录字幕风格预设</span>
                </div>
                <div className="grid grid-cols-2 gap-1.5">
                  {NLE_SUBTITLE_PRESETS.map((p) => {
                    const active = state.subtitlePreset === p.value;
                    return (
                      <button
                        key={p.value}
                        type="button"
                        onClick={() =>
                          onUpdateProjectSettings({ subtitlePreset: p.value as NleSubtitlePreset })
                        }
                        className={`tactile-press rounded-xl p-2 text-left transition ${
                          active
                            ? "bg-[#17191D] text-white shadow-sm"
                            : "bg-paper-2 text-ink hover:bg-paper-3/70"
                        }`}
                      >
                        <div className="font-medium">{p.label}</div>
                        <div
                          className={`mt-0.5 text-[10px] ${
                            active ? "text-white/70" : "text-ink-3"
                          }`}
                        >
                          {p.desc}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {state.lastRender && (
              <div className="space-y-2 rounded-2xl bg-paper-2 p-3">
                <div className="flex items-center justify-between text-[11.5px]">
                  <span className="inline-flex items-center gap-1 font-medium text-jade">
                    <CheckCircle2 className="h-3.5 w-3.5" aria-hidden />
                    {state.lastRender.verified ? "已验证成片" : "已导出成片"}
                  </span>
                  <span className="font-mono text-[10.5px] text-ink-3 tabular-nums-strict">
                    {state.lastRender.width}×{state.lastRender.height} ·{" "}
                    {formatBytes(state.lastRender.fileSize)}
                  </span>
                </div>
                <div className="truncate font-mono text-[10px] text-ink-2" title={state.lastRender.outputPath}>
                  {state.lastRender.outputPath}
                </div>
                <div className="flex gap-1.5">
                  <button
                    type="button"
                    onClick={() => onRevealOutput(state.lastRender!.outputPath)}
                    className="tactile-press inline-flex flex-1 items-center justify-center gap-1 rounded-xl bg-white py-1.5 text-[11px] font-medium text-ink shadow-sm"
                  >
                    <FolderOpen className="h-3.5 w-3.5" aria-hidden />
                    定位文件
                  </button>
                  {onSendToBrowser && (
                    <button
                      type="button"
                      onClick={() => onSendToBrowser(state.lastRender!.outputPath)}
                      className="tactile-press inline-flex flex-1 items-center justify-center gap-1 rounded-xl bg-[#FF7545] py-1.5 text-[11px] font-medium text-white shadow-sm"
                    >
                      <Send className="h-3.5 w-3.5" aria-hidden />
                      送入发布
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
