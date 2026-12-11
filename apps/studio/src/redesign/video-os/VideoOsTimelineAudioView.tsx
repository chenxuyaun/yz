/**
 * AI Video OS 「时间线编辑」（#timeline）&「声音制作」（#audio）共用视图：
 * - 时间线编辑：左栏片段/字幕定位导航 + `<VideoOsMonitorBox>` 监视器 + 右栏片段变换/调色/字幕样式精细面板 + 8 轨 `<VideoOsTimelineStrip mode="full" />`；
 * - 声音制作：真实调用 `narrateNleTts` 合成 AI 口播并自动写入字幕 + `generateNleBgmPreset` 合成配乐与音效 + 3 音轨音量/闪避/淡入淡出调控与波形。
 */
import { useState } from "react";
import { motion } from "motion/react";
import {
  Captions,
  LoaderCircle,
  Mic,
  Music2,
  Sliders,
  Sparkles,
  Trash2,
  Volume2,
  VolumeX,
} from "lucide-react";
import { generateNleBgmPreset, narrateNleTts } from "../nle/nle-api";
import {
  computeV1TimelineLayout,
  formatNleTimecode,
  makeNleId,
} from "../nle/nle-engine";
import {
  NLE_COLOR_PRESETS,
  NLE_MOTION_PRESETS,
  NLE_SUBTITLE_PRESETS,
  type NleAudioGenPreset,
  type NleColorPreset,
  type NleEditableSnapshot,
  type NleFitMode,
  type NleMotionPreset,
  type NleSubtitleMode,
  type NleSubtitlePreset,
} from "../nle/nle-types";
import { TACTILE_SPRING } from "../utils/tactile-motion";
import { VideoOsMonitorBox } from "./VideoOsMonitorBox";
import { VideoOsTimelineStrip, VideoOsWaveform } from "./VideoOsTimelineStrip";
import type { VideoOsViewContext } from "./video-os-types";

interface Props {
  ctx: VideoOsViewContext;
  viewMode: "timeline" | "audio";
  canUndo: boolean;
  canRedo?: boolean;
  onUndo: () => void;
  onRedo?: () => void;
  onSplitAtPlayhead: () => void;
  onDeleteSelectedShot: () => void;
  onReorderV1: (fromIdx: number, toIdx: number) => void;
  onToggleTrackPref: (kind: "locked" | "hidden", trackKey: string) => void;
  onRestoreSnapshot?: (snap: NleEditableSnapshot) => void;
}

const BGM_PRESETS: { id: NleAudioGenPreset; label: string }[] = [
  { id: "warm_piano", label: "温暖钢琴" },
  { id: "lofi_pulse", label: "轻律 Lo-Fi" },
  { id: "rain_ambient", label: "雨声氛围" },
  { id: "tense_pad", label: "悬疑铺底" },
];

const SFX_PRESETS: { id: NleAudioGenPreset; label: string }[] = [
  { id: "sfx_whoosh", label: "转场风声" },
  { id: "sfx_pop", label: "气泡弹出" },
  { id: "sfx_ding", label: "要点提示" },
  { id: "sfx_boom", label: "重击落地" },
];

export function VideoOsTimelineAudioView({
  ctx,
  viewMode,
  canUndo,
  canRedo = false,
  onUndo,
  onRedo,
  onSplitAtPlayhead,
  onDeleteSelectedShot,
  onReorderV1,
  onToggleTrackPref,
}: Props) {
  const { state, shotIndex, currentTime, playing } = ctx;
  const { slots, totalDurationSec } = computeV1TimelineLayout(state.videoTrack);
  const activeClip = state.videoTrack[shotIndex] ?? state.videoTrack[0] ?? null;

  const [ttsText, setTtsText] = useState(
    state.subtitleTrack.map((s) => s.text).join("。") ||
      "欢迎来到 AI 视频导演工作台，这一镜我们聚焦画面张力与叙事节奏。",
  );
  const [ttsGenerating, setTtsGenerating] = useState(false);
  const [bgmGenerating, setBgmGenerating] = useState(false);
  const [leftTab, setLeftTab] = useState<"clips" | "subs">("clips");

  const updateClip = (patch: Partial<NonNullable<typeof activeClip>>, note?: string) => {
    if (!activeClip) return;
    ctx.onCommitState(
      (prev) => ({
        ...prev,
        videoTrack: prev.videoTrack.map((c) => (c.id === activeClip.id ? { ...c, ...patch } : c)),
      }),
      note,
    );
  };

  const handleSynthesizeTts = async () => {
    const clean = ttsText.trim();
    if (!clean || ttsGenerating) return;
    setTtsGenerating(true);
    try {
      const res = await narrateNleTts(clean);
      const startAt = state.voiceoverTrack.reduce(
        (acc, c) => Math.max(acc, c.timelineStart + (c.sourceEnd - c.sourceStart)),
        0,
      );
      const voId = makeNleId("vo");
      ctx.onCommitState((prev) => ({
        ...prev,
        voiceoverTrack: [
          ...prev.voiceoverTrack,
          {
            id: voId,
            sourcePath: res.audioPath,
            label: clean.slice(0, 14),
            timelineStart: startAt,
            sourceStart: 0,
            sourceEnd: res.durationSec,
            sourceDuration: res.durationSec,
            volume: 1,
            fadeIn: 0.05,
            fadeOut: 0.1,
            duckOnSpeech: false,
          },
        ],
        subtitleTrack: [
          ...prev.subtitleTrack,
          ...res.cues.map((c) => ({
            id: makeNleId("sub"),
            start: startAt + c.start,
            end: startAt + c.end,
            text: c.text,
            words: c.words?.map((w) => ({
              ...w,
              start: startAt + w.start,
              end: startAt + w.end,
            })),
          })),
        ],
      }), `合成旁白口播 (${res.durationSec.toFixed(1)}s)`);
      ctx.onNotify(`已合成 ${res.durationSec.toFixed(1)}s 旁白并同步写入字幕轨`);
    } catch (err) {
      ctx.onError(err instanceof Error ? err.message : String(err));
    } finally {
      setTtsGenerating(false);
    }
  };

  const handleGenerateAudioPreset = async (preset: NleAudioGenPreset) => {
    if (bgmGenerating) return;
    setBgmGenerating(true);
    try {
      const isSfx = preset.startsWith("sfx_");
      const dur = isSfx ? 1.5 : Math.max(8, Math.round(totalDurationSec || 18));
      const res = await generateNleBgmPreset(preset, dur);
      ctx.onCommitState((prev) => ({
        ...prev,
        bgmTrack: [
          ...prev.bgmTrack,
          {
            id: makeNleId(isSfx ? "sfx" : "bgm"),
            sourcePath: res.sourcePath,
            label: res.label,
            timelineStart: isSfx ? Math.max(0, currentTime) : 0,
            sourceStart: 0,
            sourceEnd: res.durationSec,
            sourceDuration: res.durationSec,
            volume: isSfx ? 0.65 : 0.32,
            fadeIn: isSfx ? 0.02 : 0.6,
            fadeOut: isSfx ? 0.15 : 1.0,
            duckOnSpeech: !isSfx,
            waveformPeaks: res.waveformPeaks,
          },
        ],
      }), `生成音轨「${res.label}」`);
      ctx.onNotify(`已生成并加入「${res.label}」`);
    } catch (err) {
      ctx.onError(err instanceof Error ? err.message : String(err));
    } finally {
      setBgmGenerating(false);
    }
  };

  return (
    <div className="flex flex-col gap-3">
      {/* 头部切换 */}
      <section className="tactile-card flex flex-wrap items-center justify-between gap-3 rounded-[20px] bg-white p-4">
        <div>
          <h2 className="text-[16px] font-semibold text-ink">
            {viewMode === "timeline" ? "时间线精剪工作台（8 轨视图）" : "声音制作中心（TTS 口播 · 配乐 · 音效）"}
          </h2>
          <p className="mt-0.5 text-[12px] text-ink-2">
            {viewMode === "timeline"
              ? "直接调节单镜缩放/偏移/调色与全片字幕烧录预设，下方支持 8 轨拖拽与切分"
              : "支持中文 AI 配音并自动切分逐字时间轴字幕，BGM 自动闪避人声"}
          </p>
        </div>
        <div className="flex items-center gap-1 rounded-full bg-paper-2 p-1 ring-1 ring-black/6">
          {[
            { id: "timeline" as const, label: "时间线编辑" },
            { id: "audio" as const, label: "声音制作" },
          ].map((t) => {
            const active = viewMode === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => ctx.onNavigate(t.id)}
                className={`relative rounded-full px-3 py-1 text-[12px] font-medium ${
                  active ? "text-ink" : "text-ink-2 hover:text-ink"
                }`}
              >
                {active && (
                  <motion.span
                    layoutId="timelineAudioTabPill"
                    transition={TACTILE_SPRING}
                    className="absolute inset-0 rounded-full bg-white shadow-sm"
                  />
                )}
                <span className="relative z-10">{t.label}</span>
              </button>
            );
          })}
        </div>
      </section>

      {viewMode === "timeline" ? (
        <div className="grid grid-cols-1 gap-3 xl:grid-cols-12">
          {/* 左：镜头与字幕列表 */}
          <section className="tactile-card flex flex-col gap-2.5 rounded-[20px] bg-white p-3.5 xl:col-span-3">
            <div className="flex gap-1.5 text-[12px] font-semibold">
              <button
                type="button"
                onClick={() => setLeftTab("clips")}
                className={`rounded-lg px-2.5 py-1 ${leftTab === "clips" ? "bg-paper-2 text-ink" : "text-ink-3"}`}
              >
                镜头 ({slots.length})
              </button>
              <button
                type="button"
                onClick={() => setLeftTab("subs")}
                className={`rounded-lg px-2.5 py-1 ${leftTab === "subs" ? "bg-paper-2 text-ink" : "text-ink-3"}`}
              >
                字幕 ({state.subtitleTrack.length})
              </button>
            </div>

            {leftTab === "clips" ? (
              <div className="max-h-[360px] space-y-1.5 overflow-y-auto pr-0.5">
                {slots.map((s, idx) => (
                  <button
                    key={s.clip.id}
                    type="button"
                    onClick={() => {
                      ctx.onSelectShot(idx);
                      ctx.onSeekTo(s.timelineStart);
                    }}
                    className={`tactile-press flex w-full items-center justify-between rounded-xl px-2.5 py-2 text-left text-[12px] ring-1 ${
                      idx === shotIndex
                        ? "bg-[#FF7545]/10 ring-[#FF7545]/40 font-semibold text-ink"
                        : "bg-paper-2/70 ring-black/5 text-ink-2 hover:text-ink"
                    }`}
                  >
                    <span className="truncate">#{idx + 1} {s.clip.label}</span>
                    <span className="shrink-0 text-[10px] text-ink-3 tabular-nums-strict">
                      {formatNleTimecode(s.timelineStart)}
                    </span>
                  </button>
                ))}
              </div>
            ) : (
              <div className="max-h-[360px] space-y-1.5 overflow-y-auto pr-0.5">
                {state.subtitleTrack.length === 0 ? (
                  <div className="rounded-xl bg-paper-2 p-3 text-[11px] text-ink-3">
                    暂无字幕，可在「声音制作」一键合成配音与字幕。
                  </div>
                ) : (
                  state.subtitleTrack.map((cue) => (
                    <div key={cue.id} className="rounded-xl bg-paper-2/75 p-2 ring-1 ring-black/5">
                      <button
                        type="button"
                        onClick={() => ctx.onSeekTo(cue.start)}
                        className="mb-1 text-[10px] font-medium text-[#FF7545] tabular-nums-strict"
                      >
                        {formatNleTimecode(cue.start)} → {formatNleTimecode(cue.end)}
                      </button>
                      <input
                        type="text"
                        value={cue.text}
                        onChange={(e) => {
                          const val = e.target.value;
                          ctx.onCommitState((prev) => ({
                            ...prev,
                            subtitleTrack: prev.subtitleTrack.map((x) =>
                              x.id === cue.id ? { ...x, text: val } : x,
                            ),
                          }));
                        }}
                        className="tactile-input w-full rounded-lg bg-white px-2 py-1 text-[11px] text-ink"
                      />
                    </div>
                  ))
                )}
              </div>
            )}
          </section>

          {/* 中：监视器 */}
          <section className="tactile-card rounded-[20px] bg-white p-3.5 xl:col-span-5">
            <VideoOsMonitorBox
              state={state}
              shotIndex={shotIndex}
              currentTime={currentTime}
              playing={playing}
              onSelectShot={ctx.onSelectShot}
              onSeekTo={ctx.onSeekTo}
              onTogglePlay={ctx.onTogglePlay}
              onToggleFit={(nextFit: NleFitMode) => {
                if (activeClip) updateClip({ fit: nextFit }, `切换画幅为 ${nextFit}`);
              }}
            />
          </section>

          {/* 右：变换、调色、字幕风格面板 */}
          <section className="tactile-card flex flex-col gap-3 rounded-[20px] bg-white p-3.5 xl:col-span-4">
            <div className="flex items-center gap-1.5">
              <Sliders className="h-4 w-4 text-[#FF7545]" />
              <h3 className="text-[13px] font-semibold text-ink">画面精调 & 字幕样式</h3>
            </div>

            {activeClip ? (
              <div className="space-y-2.5 text-[12px]">
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="mb-1 block text-[11px] text-ink-2">运镜效果</label>
                    <select
                      value={activeClip.motionPreset ?? "none"}
                      onChange={(e) => updateClip({ motionPreset: e.target.value as NleMotionPreset })}
                      className="tactile-input w-full rounded-xl bg-paper-2 px-2 py-1.5 text-[12px]"
                    >
                      {NLE_MOTION_PRESETS.map((m) => (
                        <option key={m.value} value={m.value}>{m.label}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] text-ink-2">色彩风格 LUT</label>
                    <select
                      value={activeClip.colorPreset ?? "none"}
                      onChange={(e) => updateClip({ colorPreset: e.target.value as NleColorPreset })}
                      className="tactile-input w-full rounded-xl bg-paper-2 px-2 py-1.5 text-[12px]"
                    >
                      {NLE_COLOR_PRESETS.map((c) => (
                        <option key={c.value} value={c.value}>{c.label}</option>
                      ))}
                    </select>
                  </div>
                </div>

                <div>
                  <div className="flex justify-between text-[11px] text-ink-2">
                    <span>画面缩放</span>
                    <span className="tabular-nums-strict">{(activeClip.scale ?? 1).toFixed(2)}×</span>
                  </div>
                  <input
                    type="range"
                    min={0.6}
                    max={2}
                    step={0.05}
                    value={activeClip.scale ?? 1}
                    onChange={(e) => updateClip({ scale: Number(e.target.value) })}
                    className="w-full accent-[#FF7545]"
                  />
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <div className="flex justify-between text-[11px] text-ink-2">
                      <span>亮度</span>
                      <span className="tabular-nums-strict">{(activeClip.brightness ?? 0).toFixed(2)}</span>
                    </div>
                    <input
                      type="range"
                      min={-0.3}
                      max={0.3}
                      step={0.02}
                      value={activeClip.brightness ?? 0}
                      onChange={(e) => updateClip({ brightness: Number(e.target.value) })}
                      className="w-full accent-[#FF7545]"
                    />
                  </div>
                  <div>
                    <div className="flex justify-between text-[11px] text-ink-2">
                      <span>对比度</span>
                      <span className="tabular-nums-strict">{(activeClip.contrast ?? 1).toFixed(2)}</span>
                    </div>
                    <input
                      type="range"
                      min={0.7}
                      max={1.4}
                      step={0.02}
                      value={activeClip.contrast ?? 1}
                      onChange={(e) => updateClip({ contrast: Number(e.target.value) })}
                      className="w-full accent-[#FF7545]"
                    />
                  </div>
                </div>
              </div>
            ) : (
              <div className="rounded-xl bg-paper-2 p-3 text-[12px] text-ink-3">请先在时间线加入视频片段</div>
            )}

            <div className="border-t border-black/6 pt-2.5 text-[12px]">
              <div className="mb-1.5 flex items-center gap-1.5 font-semibold text-ink">
                <Captions className="h-3.5 w-3.5 text-[#7959F5]" />
                成片字幕烧录模式与预设
              </div>
              <div className="grid grid-cols-2 gap-2">
                <select
                  value={state.subtitleMode}
                  onChange={(e) =>
                    ctx.onCommitState((prev) => ({
                      ...prev,
                      subtitleMode: e.target.value as NleSubtitleMode,
                    }))
                  }
                  className="tactile-input rounded-xl bg-paper-2 px-2 py-1.5 text-[12px]"
                >
                  <option value="burn">硬烧录进画面</option>
                  <option value="sidecar">外挂 .srt 字幕</option>
                  <option value="none">关闭字幕</option>
                </select>
                <select
                  value={state.subtitlePreset}
                  onChange={(e) =>
                    ctx.onCommitState((prev) => ({
                      ...prev,
                      subtitlePreset: e.target.value as NleSubtitlePreset,
                    }))
                  }
                  className="tactile-input rounded-xl bg-paper-2 px-2 py-1.5 text-[12px]"
                >
                  {NLE_SUBTITLE_PRESETS.map((p) => (
                    <option key={p.value} value={p.value}>{p.label}</option>
                  ))}
                </select>
              </div>
            </div>
          </section>
        </div>
      ) : (
        /* 声音制作中心 */
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-12">
          {/* AI 口播合成 + BGM/SFX 合成 */}
          <section className="tactile-card flex flex-col gap-3 rounded-[20px] bg-white p-4 lg:col-span-5">
            <div className="flex items-center gap-2">
              <Mic className="h-4 w-4 text-[#FF7545]" />
              <h3 className="text-[13px] font-semibold text-ink">AI 旁白配音生成（同步写回 T1 字幕）</h3>
            </div>
            <textarea
              rows={3}
              value={ttsText}
              onChange={(e) => setTtsText(e.target.value)}
              placeholder="输入口播文案，点击生成后自动对齐入 A1 轨道与字幕轨道..."
              className="tactile-input w-full rounded-2xl bg-paper-2 p-3 text-[12px] text-ink"
            />
            <button
              type="button"
              disabled={ttsGenerating || !ttsText.trim()}
              onClick={() => void handleSynthesizeTts()}
              className="tactile-press flex items-center justify-center gap-1.5 rounded-xl bg-[#FF7545] py-2 text-[12px] font-semibold text-white disabled:opacity-50"
            >
              {ttsGenerating ? <LoaderCircle className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
              {ttsGenerating ? "正在合成配音..." : "生成 AI 口播并对齐字幕"}
            </button>

            <div className="border-t border-black/6 pt-3">
              <div className="mb-1.5 flex items-center gap-1.5 text-[12px] font-semibold text-ink">
                <Music2 className="h-3.5 w-3.5 text-[#7959F5]" />
                一键合成氛围配乐 & 转场音效
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                {BGM_PRESETS.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    disabled={bgmGenerating}
                    onClick={() => void handleGenerateAudioPreset(p.id)}
                    className="tactile-press rounded-xl bg-paper-2 py-1.5 text-[11px] font-medium text-ink-2 hover:text-ink disabled:opacity-50"
                  >
                    + {p.label}
                  </button>
                ))}
                {SFX_PRESETS.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    disabled={bgmGenerating}
                    onClick={() => void handleGenerateAudioPreset(p.id)}
                    className="tactile-press rounded-xl bg-paper-2/70 py-1.5 text-[11px] text-ink-2 hover:text-ink disabled:opacity-50"
                  >
                    SFX · {p.label}
                  </button>
                ))}
              </div>
            </div>
          </section>

          {/* 右：音轨卡片调控 */}
          <section className="tactile-card flex flex-col gap-3 rounded-[20px] bg-white p-4 lg:col-span-7">
            <h3 className="text-[13px] font-semibold text-ink">
              工程音轨与闪避调控（口播 {state.voiceoverTrack.length} 段 · 配乐/音效 {state.bgmTrack.length} 段）
            </h3>
            <div className="max-h-[310px] space-y-2 overflow-y-auto pr-1">
              {[
                ...state.voiceoverTrack.map((c) => ({ track: "voiceoverTrack" as const, tag: "对白 A1", color: "#34d399", clip: c })),
                ...state.bgmTrack.map((c) => ({ track: "bgmTrack" as const, tag: "配乐/音效 A2", color: "#fbbf24", clip: c })),
              ].length === 0 ? (
                <div className="rounded-2xl bg-paper-2 p-6 text-center text-[12px] text-ink-3">
                  尚无音轨，可使用左侧生成器生成中文旁白或氛围配乐。
                </div>
              ) : (
                [
                  ...state.voiceoverTrack.map((c, idx) => ({ track: "voiceoverTrack" as const, tag: "对白 A1", color: "#34d399", clip: c, idx })),
                  ...state.bgmTrack.map((c, idx) => ({ track: "bgmTrack" as const, tag: "配乐 A2", color: "#fbbf24", clip: c, idx })),
                ].map(({ track, tag, color, clip, idx }) => (
                  <div key={clip.id} className="rounded-2xl bg-paper-2/70 p-3 ring-1 ring-black/5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="rounded-full bg-white px-2 py-0.5 text-[10px] font-semibold text-ink">
                          {tag}
                        </span>
                        <span className="text-[12px] font-semibold text-ink">{clip.label}</span>
                        <span className="text-[11px] text-ink-3 tabular-nums-strict">
                          {formatNleTimecode(clip.timelineStart)} · {(clip.sourceEnd - clip.sourceStart).toFixed(1)}s
                        </span>
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() =>
                            ctx.onCommitState((prev) => ({
                              ...prev,
                              [track]: prev[track].map((x) =>
                                x.id === clip.id ? { ...x, volume: x.volume > 0 ? 0 : 0.6 } : x,
                              ),
                            }))
                          }
                          className="rounded-lg bg-white p-1 text-ink-2 ring-1 ring-black/6"
                          title={clip.volume === 0 ? "取消静音" : "静音"}
                        >
                          {clip.volume === 0 ? <VolumeX className="h-3.5 w-3.5 text-rose-500" /> : <Volume2 className="h-3.5 w-3.5" />}
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            ctx.onCommitState((prev) => ({
                              ...prev,
                              [track]: prev[track].filter((x) => x.id !== clip.id),
                            }), "移除音轨片段")
                          }
                          className="rounded-lg bg-white p-1 text-rose-500 ring-1 ring-black/6"
                          title="删除片段"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>

                    <div className="mt-2 h-6 overflow-hidden rounded-lg bg-white px-1 ring-1 ring-black/5">
                      <VideoOsWaveform seed={idx + 1} color={color} />
                    </div>

                    <div className="mt-2 flex flex-wrap items-center gap-4 text-[11px]">
                      <label className="flex flex-1 items-center gap-2 text-ink-2">
                        <span>音量 {Math.round(clip.volume * 100)}%</span>
                        <input
                          type="range"
                          min={0}
                          max={1.5}
                          step={0.05}
                          value={clip.volume}
                          onChange={(e) => {
                            const vol = Number(e.target.value);
                            ctx.onCommitState((prev) => ({
                              ...prev,
                              [track]: prev[track].map((x) => (x.id === clip.id ? { ...x, volume: vol } : x)),
                            }));
                          }}
                          className="flex-1 accent-[#FF7545]"
                        />
                      </label>
                      {track === "bgmTrack" && (
                        <label className="flex cursor-pointer items-center gap-1.5 text-ink-2">
                          <input
                            type="checkbox"
                            checked={clip.duckOnSpeech}
                            onChange={(e) => {
                              const d = e.target.checked;
                              ctx.onCommitState((prev) => ({
                                ...prev,
                                bgmTrack: prev.bgmTrack.map((x) =>
                                  x.id === clip.id ? { ...x, duckOnSpeech: d } : x,
                                ),
                              }));
                            }}
                            className="accent-[#FF7545]"
                          />
                          <span>遇对白自动闪避</span>
                        </label>
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>
          </section>
        </div>
      )}

      {/* 8 轨全展开时间线 */}
      <VideoOsTimelineStrip
        state={state}
        mode="full"
        shotIndex={shotIndex}
        currentTime={currentTime}
        canUndo={canUndo}
        canRedo={canRedo}
        onSelectShot={ctx.onSelectShot}
        onSeekTo={ctx.onSeekTo}
        onUndo={onUndo}
        onRedo={onRedo}
        onSplitAtPlayhead={onSplitAtPlayhead}
        onDeleteSelectedShot={onDeleteSelectedShot}
        onReorderV1={onReorderV1}
        onToggleTrackPref={onToggleTrackPref}
      />
    </div>
  );
}
