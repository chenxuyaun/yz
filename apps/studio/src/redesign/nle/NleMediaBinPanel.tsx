/**
 * NLE 左上栏：素材箱 + AI 导演 + Descript 逐字文稿波纹剪辑。
 */
import { useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import {
  Captions,
  Check,
  Film,
  FolderHeart,
  Image as ImageIcon,
  LoaderCircle,
  Mic,
  Music2,
  Plus,
  Scissors,
  Sparkles,
  Upload,
  Wand2,
} from "lucide-react";
import { formatNleTimecode } from "./nle-engine";
import type { AiDirectorPlanPreview } from "./nle-api";
import type { NleMediaAsset, NleProjectState, NleSubtitleCue } from "./nle-types";
import { saiosAssetUrl } from "../../saios/saios-api";
import type { VideoEntry } from "../../lib/api-video";
import { TACTILE_SPRING, TOP_DRAWER_TRANSITION } from "../utils/tactile-motion";

export type MediaBinTab = "assets" | "director" | "transcript";

interface Props {
  state: NleProjectState;
  activeTab: MediaBinTab;
  onChangeTab: (tab: MediaBinTab) => void;
  libraryVideos: VideoEntry[];
  importingMedia: boolean;
  onPickAndImportMedia: (kind: "all" | "video" | "image" | "audio") => void;
  onImportPath: (path: string) => void;
  onAddAssetToTrack: (asset: NleMediaAsset, target?: "video" | "voiceover" | "bgm") => void;
  // AI 导演
  directorPrompt: string;
  onChangeDirectorPrompt: (v: string) => void;
  directorPlanning: boolean;
  directorPreview: AiDirectorPlanPreview | null;
  onRunDirector: (preset?: string) => void;
  onApplyDirectorPreview: () => void;
  onDismissDirectorPreview: () => void;
  silencingBusy: boolean;
  onQuickSilenceTrimSelected: () => void;
  // 逐字文稿 & 配音字幕
  currentTime: number;
  transcribing: boolean;
  narrating: boolean;
  onTranscribePrimaryVideo: () => void;
  onImportSubtitleFile: () => void;
  onNarrateAndAttach: (scriptText: string, voice: string) => void;
  onSeekTo: (sec: number) => void;
  onSelectCue: (cue: NleSubtitleCue) => void;
  onRippleDeleteCue: (cue: NleSubtitleCue) => void;
}

export function NleMediaBinPanel({
  state,
  activeTab,
  onChangeTab,
  libraryVideos,
  importingMedia,
  onPickAndImportMedia,
  onImportPath,
  onAddAssetToTrack,
  directorPrompt,
  onChangeDirectorPrompt,
  directorPlanning,
  directorPreview,
  onRunDirector,
  onApplyDirectorPreview,
  onDismissDirectorPreview,
  silencingBusy,
  onQuickSilenceTrimSelected,
  currentTime,
  transcribing,
  narrating,
  onTranscribePrimaryVideo,
  onImportSubtitleFile,
  onNarrateAndAttach,
  onSeekTo,
  onSelectCue,
  onRippleDeleteCue,
}: Props) {
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [ttsText, setTtsText] = useState("");
  const [ttsVoice, setTtsVoice] = useState("edge:zh-CN-XiaoxiaoNeural");

  return (
    <section className="tactile-card flex h-full min-h-0 w-full flex-col overflow-hidden rounded-[20px] p-3 lg:w-[340px] lg:shrink-0">
      {/* 顶部共享滑块 Tab */}
      <div className="relative mb-2.5 grid shrink-0 grid-cols-3 gap-1 rounded-2xl bg-paper-2 p-1">
        {(
          [
            { id: "assets", label: `素材箱 (${state.assets.length})` },
            { id: "director", label: "AI 导演" },
            { id: "transcript", label: `逐字稿 (${state.subtitleTrack.length})` },
          ] as const
        ).map((tab) => {
          const isActive = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => onChangeTab(tab.id)}
              className={`tactile-press relative z-10 rounded-xl py-1.5 text-[11.5px] font-medium tabular-nums-strict transition-colors ${
                isActive ? "text-white" : "text-ink-2 hover:text-ink"
              }`}
            >
              {isActive && (
                <motion.span
                  layoutId="nle-bin-tab"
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

      {/* Tab 内容滚动区 */}
      <div className="min-h-0 flex-1 overflow-y-auto pr-0.5">
        {activeTab === "assets" && (
          <div className="space-y-2.5">
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                disabled={importingMedia}
                onClick={() => onPickAndImportMedia("all")}
                className="tactile-press flex items-center justify-center gap-1.5 rounded-xl bg-[#17191D] px-2.5 py-2 text-[11.5px] font-medium text-white shadow-sm disabled:opacity-45"
              >
                {importingMedia ? (
                  <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden />
                ) : (
                  <Upload className="h-3.5 w-3.5" aria-hidden />
                )}
                导入多素材
              </button>
              <button
                type="button"
                onClick={() => setLibraryOpen((v) => !v)}
                className="tactile-press flex items-center justify-center gap-1.5 rounded-xl bg-paper-2 px-2.5 py-2 text-[11.5px] font-medium text-ink-2 hover:text-ink tabular-nums-strict"
              >
                <FolderHeart className="h-3.5 w-3.5" aria-hidden />
                成片库 ({libraryVideos.length})
              </button>
            </div>

            <div className="flex gap-1.5">
              {(
                [
                  { kind: "video", label: "+ 视频" },
                  { kind: "image", label: "+ 图片" },
                  { kind: "audio", label: "+ 音乐/配音" },
                ] as const
              ).map((b) => (
                <button
                  key={b.kind}
                  type="button"
                  disabled={importingMedia}
                  onClick={() => onPickAndImportMedia(b.kind)}
                  className="tactile-press flex-1 rounded-xl bg-paper-2 py-1 text-[11px] text-ink-2 hover:text-ink"
                >
                  {b.label}
                </button>
              ))}
            </div>

            <AnimatePresence initial={false}>
              {libraryOpen && libraryVideos.length > 0 && (
                <motion.div
                  initial={{ opacity: 0, y: -4 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -4 }}
                  transition={TOP_DRAWER_TRANSITION}
                  className="space-y-1 rounded-2xl bg-paper-2 p-2"
                >
                  <div className="px-1 text-[11px] font-medium text-ink-2">点击导入云章本地成片：</div>
                  <div className="max-h-36 space-y-1 overflow-y-auto">
                    {libraryVideos.slice(0, 10).map((lv) => (
                      <button
                        key={lv.path}
                        type="button"
                        onClick={() => {
                          setLibraryOpen(false);
                          onImportPath(lv.path);
                        }}
                        className="tactile-press flex w-full items-center justify-between gap-2 rounded-xl bg-white px-2.5 py-1.5 text-left text-[11px] text-ink hover:bg-paper"
                      >
                        <span className="truncate">{lv.name}</span>
                        <Plus className="h-3.5 w-3.5 shrink-0 text-ink-3" aria-hidden />
                      </button>
                    ))}
                  </div>
                </motion.div>
              )}
            </AnimatePresence>

            {state.assets.length === 0 ? (
              <div className="rounded-2xl bg-paper-2/80 px-4 py-8 text-center text-[11.5px] leading-relaxed text-ink-3">
                点上方「导入多素材」一次选入多段视频、图片或配乐，再一键入轨混剪。
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-2">
                {state.assets.map((asset) => {
                  const thumbUrl = asset.thumbs[0] ? saiosAssetUrl(asset.thumbs[0]) : "";
                  return (
                    <div
                      key={asset.id}
                      className="group flex flex-col overflow-hidden rounded-2xl bg-paper-2/90 p-1.5 ring-1 ring-black/5"
                    >
                      <div className="relative aspect-video overflow-hidden rounded-xl bg-[#17191D]">
                        {thumbUrl ? (
                          <img
                            src={thumbUrl}
                            alt=""
                            className="h-full w-full object-cover transition duration-300 group-hover:scale-105"
                          />
                        ) : (
                          <div className="grid h-full w-full place-items-center text-white/60">
                            {asset.mediaType === "audio" ? (
                              <Music2 className="h-5 w-5" aria-hidden />
                            ) : asset.mediaType === "image" ? (
                              <ImageIcon className="h-5 w-5" aria-hidden />
                            ) : (
                              <Film className="h-5 w-5" aria-hidden />
                            )}
                          </div>
                        )}
                        <span className="absolute right-1 bottom-1 rounded-md bg-black/75 px-1.5 py-0.5 font-mono text-[9.5px] text-white tabular-nums-strict">
                          {formatNleTimecode(asset.durationSec)}
                        </span>
                      </div>

                      <div className="mt-1.5 truncate px-1 text-[11px] font-medium text-ink" title={asset.name}>
                        {asset.name}
                      </div>

                      {asset.mediaType === "audio" ? (
                        <div className="mt-1.5 grid grid-cols-2 gap-1">
                          <button
                            type="button"
                            onClick={() => onAddAssetToTrack(asset, "voiceover")}
                            className="tactile-press rounded-lg bg-white py-1 text-[10px] font-medium text-ink shadow-sm hover:bg-paper"
                          >
                            + 口播 A1
                          </button>
                          <button
                            type="button"
                            onClick={() => onAddAssetToTrack(asset, "bgm")}
                            className="tactile-press rounded-lg bg-white py-1 text-[10px] font-medium text-ink shadow-sm hover:bg-paper"
                          >
                            + 配乐 A2
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => onAddAssetToTrack(asset, "video")}
                          className="tactile-press mt-1.5 flex w-full items-center justify-center gap-1 rounded-lg bg-white py-1 text-[10.5px] font-medium text-ink shadow-sm hover:bg-paper"
                        >
                          <Plus className="h-3 w-3" aria-hidden />
                          加到主轨 V1
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {activeTab === "director" && (
          <div className="space-y-3">
            <div className="space-y-2 rounded-2xl bg-paper-2/85 p-3">
              <div className="flex items-center gap-1.5 text-[12px] font-semibold text-ink">
                <Sparkles className="h-3.5 w-3.5 text-[#FF7545]" aria-hidden />
                AI 视觉看画面 + 一键编排成片
              </div>
              <textarea
                rows={3}
                value={directorPrompt}
                onChange={(e) => onChangeDirectorPrompt(e.target.value)}
                placeholder="告诉 AI 导演你想怎么剪：例如「从导入素材中挑出高光镜头，按 9:16 竖屏混剪，段间加柔光叠化，配上抖音风高亮字幕」"
                className="tactile-input w-full resize-none rounded-xl bg-white p-2.5 text-[11.5px] leading-relaxed text-ink"
              />
              <div className="flex flex-wrap gap-1">
                {["挑高光竖屏 9:16 混剪", "横屏 16:9 电影感叠化", "紧凑卡点 3 秒一镜"].map((p) => (
                  <button
                    key={p}
                    type="button"
                    onClick={() => {
                      onChangeDirectorPrompt(p);
                      onRunDirector(p);
                    }}
                    className="tactile-press rounded-full bg-white px-2 py-0.5 text-[10.5px] text-ink-2 hover:text-ink"
                  >
                    {p}
                  </button>
                ))}
              </div>
              <button
                type="button"
                disabled={directorPlanning || state.assets.filter((a) => a.mediaType !== "audio").length === 0}
                onClick={() => onRunDirector()}
                className="tactile-press flex w-full items-center justify-center gap-1.5 rounded-xl bg-[#17191D] py-2 text-[12px] font-medium text-white disabled:opacity-40"
              >
                {directorPlanning ? (
                  <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden />
                ) : (
                  <Wand2 className="h-3.5 w-3.5" aria-hidden />
                )}
                {directorPlanning ? "正在抽帧看画面并编排..." : "分析画面并生成编排预览"}
              </button>
            </div>

            <AnimatePresence>
              {directorPreview && (
                <motion.div
                  initial={{ opacity: 0, y: -6, scale: 0.98 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: -6, scale: 0.98 }}
                  transition={TOP_DRAWER_TRANSITION}
                  className="space-y-2 rounded-2xl bg-white p-3 shadow-sm ring-1 ring-black/8"
                >
                  <div className="flex items-center justify-between gap-2 text-[12px] font-semibold text-ink">
                    <span>编排方案预览</span>
                    <span className="rounded-full bg-paper-2 px-2 py-0.5 text-[10px] font-normal text-ink-3">
                      {directorPreview.visionSource === "vision" ? "VLM 视觉挑镜" : "本地镜头采样"}
                    </span>
                  </div>
                  <p className="text-[11.5px] leading-relaxed text-ink-2">
                    {directorPreview.summary}
                  </p>
                  {directorPreview.visionNote && (
                    <p className="text-[10.5px] text-amber-800">{directorPreview.visionNote}</p>
                  )}
                  <div className="max-h-32 space-y-1 overflow-y-auto">
                    {directorPreview.clips.map((c, idx) => (
                      <div
                        key={c.id}
                        className="flex items-center justify-between rounded-xl bg-paper-2 px-2.5 py-1.5 text-[11px]"
                      >
                        <span className="truncate font-medium text-ink">
                          #{idx + 1} {c.label}
                        </span>
                        <span className="shrink-0 font-mono text-[10px] text-ink-3 tabular-nums-strict">
                          {formatNleTimecode(c.sourceStart)}–{formatNleTimecode(c.sourceEnd)}
                        </span>
                      </div>
                    ))}
                  </div>
                  <div className="flex gap-1.5 pt-1">
                    <button
                      type="button"
                      onClick={onDismissDirectorPreview}
                      className="tactile-press flex-1 rounded-xl bg-paper-2 py-1.5 text-[11.5px] text-ink-2"
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      onClick={onApplyDirectorPreview}
                      className="tactile-press flex-1 inline-flex items-center justify-center gap-1 rounded-xl bg-[#17191D] py-1.5 text-[11.5px] font-medium text-white"
                    >
                      <Check className="h-3.5 w-3.5" aria-hidden />
                      写入多轨时间线
                    </button>
                  </div>
                </motion.div>
              )}
            </AnimatePresence>

            {/* 常用快捷智能粗剪动作 */}
            <div className="space-y-1.5 rounded-2xl bg-paper-2/85 p-3">
              <div className="text-[11.5px] font-medium text-ink-2">快捷自动化工具</div>
              <button
                type="button"
                disabled={silencingBusy || state.videoTrack.length === 0}
                onClick={onQuickSilenceTrimSelected}
                className="tactile-press flex w-full items-center justify-center gap-1.5 rounded-xl bg-white py-2 text-[11.5px] font-medium text-ink shadow-sm hover:bg-paper disabled:opacity-40"
              >
                {silencingBusy ? (
                  <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden />
                ) : (
                  <Scissors className="h-3.5 w-3.5" aria-hidden />
                )}
                自动切掉 V1 静音气口与长停顿
              </button>
            </div>
          </div>
        )}

        {activeTab === "transcript" && (
          <div className="space-y-2.5">
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                disabled={transcribing || state.videoTrack.length === 0}
                onClick={onTranscribePrimaryVideo}
                className="tactile-press flex items-center justify-center gap-1 rounded-xl bg-[#17191D] px-2.5 py-2 text-[11px] font-medium text-white disabled:opacity-40"
              >
                {transcribing ? (
                  <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden />
                ) : (
                  <Mic className="h-3.5 w-3.5" aria-hidden />
                )}
                AI 识别词级字幕
              </button>
              <button
                type="button"
                onClick={onImportSubtitleFile}
                className="tactile-press flex items-center justify-center gap-1 rounded-xl bg-paper-2 px-2.5 py-2 text-[11px] font-medium text-ink-2 hover:text-ink"
              >
                <Captions className="h-3.5 w-3.5" aria-hidden />
                导入 .srt/.vtt
              </button>
            </div>

            {/* 一键配音 + 原生精准对齐字幕 */}
            <div className="space-y-1.5 rounded-2xl bg-paper-2/85 p-2.5">
              <div className="text-[11px] font-medium text-ink-2">
                文本一键配音上轨 A1 + 毫秒同步字幕 T1
              </div>
              <textarea
                rows={2}
                value={ttsText}
                onChange={(e) => setTtsText(e.target.value)}
                placeholder="输入口播解说词，自动生成配音并精准打点字幕..."
                className="tactile-input w-full resize-none rounded-xl bg-white p-2 text-[11.5px] text-ink"
              />
              <div className="flex items-center gap-1.5">
                <select
                  aria-label="选择配音音色"
                  value={ttsVoice}
                  onChange={(e) => setTtsVoice(e.target.value)}
                  className="flex-1 rounded-xl bg-white px-2 py-1.5 text-[11px] text-ink"
                >
                  <option value="edge:zh-CN-XiaoxiaoNeural">晓晓（女声·自然）</option>
                  <option value="edge:zh-CN-YunxiNeural">云希（男声·解说）</option>
                  <option value="edge:zh-CN-YunjianNeural">云健（男声·沉稳）</option>
                  <option value="">使用模型中心默认语音</option>
                </select>
                <button
                  type="button"
                  disabled={!ttsText.trim() || narrating}
                  onClick={() => {
                    onNarrateAndAttach(ttsText, ttsVoice);
                    setTtsText("");
                  }}
                  className="tactile-press shrink-0 rounded-xl bg-[#17191D] px-3 py-1.5 text-[11px] font-medium text-white disabled:opacity-40"
                >
                  {narrating ? "合成中..." : "生成配音+字幕"}
                </button>
              </div>
            </div>

            {/* Descript 式逐字文稿列表：点字跳转，点剪刀波纹删画面+台词 */}
            {state.subtitleTrack.length === 0 ? (
              <div className="rounded-2xl bg-paper-2/60 py-8 text-center text-[11.5px] text-ink-3">
                暂无字幕文稿。可点击「AI 识别词级字幕」、「导入 .srt」或直接配音生成。
              </div>
            ) : (
              <div className="space-y-1.5">
                {state.subtitleTrack.map((cue) => {
                  const isActive = currentTime >= cue.start && currentTime <= cue.end;
                  return (
                    <div
                      key={cue.id}
                      onClick={() => {
                        onSelectCue(cue);
                        onSeekTo(cue.start);
                      }}
                      className={`group cursor-pointer rounded-xl p-2 text-[11.5px] transition ${
                        isActive
                          ? "bg-[#17191D] text-white shadow-sm"
                          : "bg-paper-2/85 text-ink hover:bg-paper-3/60"
                      }`}
                    >
                      <div className="mb-1 flex items-center justify-between gap-2">
                        <span
                          className={`font-mono text-[10px] tabular-nums-strict ${
                            isActive ? "text-white/70" : "text-ink-3"
                          }`}
                        >
                          {formatNleTimecode(cue.start)}–{formatNleTimecode(cue.end)}
                          {cue.words && cue.words.length > 0 ? " · 词级对齐" : ""}
                        </span>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onRippleDeleteCue(cue);
                          }}
                          title="波纹删除这句话及其对应的视频画面"
                          className={`tactile-press inline-flex items-center gap-0.5 rounded-md px-1.5 py-0.5 text-[10px] opacity-0 transition group-hover:opacity-100 ${
                            isActive
                              ? "bg-white/15 text-white hover:bg-cinnabar"
                              : "bg-white text-cinnabar shadow-sm"
                          }`}
                        >
                          <Scissors className="h-2.5 w-2.5" aria-hidden />
                          删句裁画面
                        </button>
                      </div>
                      <div className="leading-relaxed">{cue.text}</div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
