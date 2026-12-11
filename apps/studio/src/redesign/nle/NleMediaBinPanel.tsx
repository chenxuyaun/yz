/**
 * NLE 左上栏：素材箱 + AI 导演 + Descript 逐字文稿波纹剪辑。
 */
import { useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import {
  Bell,
  Captions,
  Check,
  Clapperboard,
  CloudRain,
  Disc3,
  Film,
  FolderHeart,
  Heading,
  Image as ImageIcon,
  LoaderCircle,
  MessageSquareQuote,
  Mic,
  Music2,
  PanelBottom,
  Piano,
  Plus,
  Radio,
  Scissors,
  Sparkles,
  Tag,
  Upload,
  Wand2,
  Waves,
  Wind,
  X,
  Zap,
} from "lucide-react";
import { NleIconBtn } from "./NleIconBtn";
import { formatNleTimecode } from "./nle-engine";
import { NleDirectorChatPanel } from "./NleDirectorChatPanel";
import type { AiDirectorPlanPreview } from "./nle-api";
import type {
  AutoProducePlan,
  AutoProduceProgress,
  AutoProduceVisualMode,
} from "./nle-auto-producer";
import type {
  NleAudioGenPreset,
  NleDirectorChatMessage,
  NleDirectorContextAnchor,
  NleMediaAsset,
  NleProjectState,
  NleRatio,
  NleSubtitleCue,
  NleSubtitlePreset,
  NleTextOverlayStyle,
} from "./nle-types";
import { NLE_TEXT_OVERLAY_TEMPLATES } from "./nle-types";
import { saiosAssetUrl } from "../../saios/saios-api";
import type { VideoEntry } from "../../lib/api-video";
import { TACTILE_SPRING, TOP_DRAWER_TRANSITION } from "../utils/tactile-motion";

export type MediaBinTab = "assets" | "director" | "transcript";
export type DirectorSubMode = "director_chat" | "auto_script" | "clip_remix";

interface Props {
  state: NleProjectState;
  activeTab: MediaBinTab;
  onChangeTab: (tab: MediaBinTab) => void;
  directorMode?: DirectorSubMode;
  onChangeDirectorMode?: (mode: DirectorSubMode) => void;
  directorChatMessages: NleDirectorChatMessage[];
  directorAnchors: NleDirectorContextAnchor[];
  directorChatBusy: boolean;
  onSendDirectorChat: (prompt: string) => void;
  onRemoveDirectorAnchor: (anchorId: string) => void;
  onUndoDirectorMessage: (messageId: string) => void;
  onClearDirectorChat: () => void;
  onAddPlayheadAnchor: () => void;
  libraryVideos: VideoEntry[];
  importingMedia: boolean;
  bgmGenerating: boolean;
  onGenerateBgmPreset: (preset: NleAudioGenPreset) => void;
  onAddTextOverlay: (style: NleTextOverlayStyle) => void;
  onPickAndImportMedia: (kind: "all" | "video" | "image" | "audio") => void;
  onImportPath: (path: string) => void;
  onAddAssetToTrack: (asset: NleMediaAsset, target?: "video" | "voiceover" | "bgm" | "overlay") => void;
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
  onAlignV1ToVoiceover: () => void;
  // AI 全自动主题出片
  autoProducePlanning: boolean;
  autoProduceBusy: boolean;
  autoProduceProgress: AutoProduceProgress | null;
  autoProducePlan: AutoProducePlan | null;
  onUpdateAutoProducePlan: (plan: AutoProducePlan | null) => void;
  onPlanAutoProduce: (topic: string, ratio: NleRatio, preset: NleSubtitlePreset) => void;
  onRunAutoProduce: (opts: {
    topicOrScript: string;
    editedPlan?: AutoProducePlan;
    ratio: NleRatio;
    subtitlePreset: NleSubtitlePreset;
    voice: string;
    visualMode: AutoProduceVisualMode;
    includeBgm: boolean;
  }) => void;
  onCancelAutoProduce: () => void;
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
  directorMode: controlledDirectorMode,
  onChangeDirectorMode,
  directorChatMessages,
  directorAnchors,
  directorChatBusy,
  onSendDirectorChat,
  onRemoveDirectorAnchor,
  onUndoDirectorMessage,
  onClearDirectorChat,
  onAddPlayheadAnchor,
  libraryVideos,
  importingMedia,
  bgmGenerating,
  onGenerateBgmPreset,
  onAddTextOverlay,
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
  onAlignV1ToVoiceover,
  autoProducePlanning,
  autoProduceBusy,
  autoProduceProgress,
  autoProducePlan,
  onUpdateAutoProducePlan,
  onPlanAutoProduce,
  onRunAutoProduce,
  onCancelAutoProduce,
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
  const [localDirectorMode, setLocalDirectorMode] = useState<DirectorSubMode>("director_chat");
  const directorMode = controlledDirectorMode ?? localDirectorMode;
  const setDirectorMode = (m: DirectorSubMode) => {
    setLocalDirectorMode(m);
    onChangeDirectorMode?.(m);
  };
  const [autoTopic, setAutoTopic] = useState("");
  const [autoRatio, setAutoRatio] = useState<NleRatio>("9:16");
  const [autoPreset, setAutoPreset] = useState<NleSubtitlePreset>("douyin");
  const [autoVisualMode, setAutoVisualMode] = useState<AutoProduceVisualMode>("ai_images");
  const [autoIncludeBgm, setAutoIncludeBgm] = useState(false);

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
      <div
        className={`min-h-0 flex-1 pr-0.5 ${
          activeTab === "director" && directorMode === "director_chat"
            ? "flex flex-col overflow-hidden"
            : "overflow-y-auto"
        }`}
      >
        {activeTab === "assets" && (
          <div className="space-y-2.5">
            {/* 紧凑纯图标导入与素材库操作条（悬停浮标提示） */}
            <div className="flex items-center justify-between gap-1.5 rounded-2xl bg-paper-2/85 p-1.5">
              <div className="flex items-center gap-1">
                <NleIconBtn
                  icon={
                    importingMedia ? (
                      <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden />
                    ) : (
                      <Upload className="h-3.5 w-3.5" aria-hidden />
                    )
                  }
                  tooltip="导入多素材（视频/图片/音频）"
                  tooltipSide="bottom"
                  active
                  disabled={importingMedia}
                  onClick={() => onPickAndImportMedia("all")}
                />
                <NleIconBtn
                  icon={<Film className="h-3.5 w-3.5" aria-hidden />}
                  tooltip="仅导入视频"
                  tooltipSide="bottom"
                  disabled={importingMedia}
                  onClick={() => onPickAndImportMedia("video")}
                />
                <NleIconBtn
                  icon={<ImageIcon className="h-3.5 w-3.5" aria-hidden />}
                  tooltip="仅导入图片"
                  tooltipSide="bottom"
                  disabled={importingMedia}
                  onClick={() => onPickAndImportMedia("image")}
                />
                <NleIconBtn
                  icon={<Music2 className="h-3.5 w-3.5" aria-hidden />}
                  tooltip="仅导入配乐/配音"
                  tooltipSide="bottom"
                  disabled={importingMedia}
                  onClick={() => onPickAndImportMedia("audio")}
                />
              </div>
              <NleIconBtn
                icon={<FolderHeart className="h-3.5 w-3.5" aria-hidden />}
                badge={libraryVideos.length}
                tooltip={`从历史成片库选取 (${libraryVideos.length})`}
                tooltipSide="bottom"
                active={libraryOpen}
                onClick={() => setLibraryOpen((v) => !v)}
              />
            </div>

            {/* 紧凑快捷图标坞：配乐 / 音效 / 花字（悬停浮标提示具体预设名） */}
            <div className="space-y-1.5 rounded-2xl bg-paper-2/85 p-2">
              <div className="flex items-center justify-between gap-1">
                <span className="w-8 shrink-0 text-[10px] font-medium text-ink-3">配乐</span>
                <div className="flex flex-1 items-center gap-1">
                  {(
                    [
                      { id: "warm_piano", label: "温暖钢琴（挂 A2 闪避）", icon: Piano },
                      { id: "rain_ambient", label: "雨夜白噪（挂 A2 闪避）", icon: CloudRain },
                      { id: "lofi_pulse", label: "轻快节拍（挂 A2 闪避）", icon: Disc3 },
                      { id: "tense_pad", label: "深沉氛围（挂 A2 闪避）", icon: Waves },
                    ] as const
                  ).map((preset) => {
                    const Icon = preset.icon;
                    return (
                      <NleIconBtn
                        key={preset.id}
                        icon={<Icon className="h-3.5 w-3.5" aria-hidden />}
                        tooltip={preset.label}
                        disabled={bgmGenerating}
                        onClick={() => onGenerateBgmPreset(preset.id)}
                      />
                    );
                  })}
                  {bgmGenerating && <LoaderCircle className="h-3 w-3 animate-spin text-[#FF7545]" />}
                </div>
              </div>

              <div className="flex items-center justify-between gap-1">
                <span className="w-8 shrink-0 text-[10px] font-medium text-ink-3">音效</span>
                <div className="flex flex-1 items-center gap-1">
                  {(
                    [
                      { id: "sfx_whoosh", label: "嗖 · 切镜音效（入播放头）", icon: Wind },
                      { id: "sfx_pop", label: "气泡弹窗音（入播放头）", icon: Radio },
                      { id: "sfx_ding", label: "清脆提示音（入播放头）", icon: Bell },
                      { id: "sfx_boom", label: "低音重击音（入播放头）", icon: Zap },
                    ] as const
                  ).map((sfx) => {
                    const Icon = sfx.icon;
                    return (
                      <NleIconBtn
                        key={sfx.id}
                        icon={<Icon className="h-3.5 w-3.5" aria-hidden />}
                        tooltip={sfx.label}
                        disabled={bgmGenerating}
                        onClick={() => onGenerateBgmPreset(sfx.id)}
                      />
                    );
                  })}
                </div>
              </div>

              <div className="flex items-center justify-between gap-1">
                <span className="w-8 shrink-0 text-[10px] font-medium text-ink-3">花字</span>
                <div className="flex flex-1 items-center gap-1">
                  {NLE_TEXT_OVERLAY_TEMPLATES.map((tpl) => {
                    const Icon =
                      tpl.style === "headline"
                        ? Heading
                        : tpl.style === "badge"
                          ? Tag
                          : tpl.style === "quote_bar"
                            ? MessageSquareQuote
                            : PanelBottom;
                    return (
                      <NleIconBtn
                        key={tpl.style}
                        icon={<Icon className="h-3.5 w-3.5" aria-hidden />}
                        tooltip={`+ ${tpl.label}（入 V2 可拖改）`}
                        tone="accent"
                        onClick={() => onAddTextOverlay(tpl.style)}
                      />
                    );
                  })}
                </div>
              </div>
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
                            title="添加到 A1 独立口播轨"
                            onClick={() => onAddAssetToTrack(asset, "voiceover")}
                            className="tactile-press rounded-lg bg-white py-1 text-[10px] font-medium text-ink shadow-sm hover:bg-paper"
                          >
                            + A1
                          </button>
                          <button
                            type="button"
                            title="添加到 A2 背景配乐轨"
                            onClick={() => onAddAssetToTrack(asset, "bgm")}
                            className="tactile-press rounded-lg bg-white py-1 text-[10px] font-medium text-ink shadow-sm hover:bg-paper"
                          >
                            + A2
                          </button>
                        </div>
                      ) : (
                        <div className="mt-1.5 grid grid-cols-2 gap-1">
                          <button
                            type="button"
                            title="添加到 V1 主画面轨"
                            onClick={() => onAddAssetToTrack(asset, "video")}
                            className="tactile-press flex items-center justify-center gap-0.5 rounded-lg bg-white py-1 text-[10.5px] font-medium text-ink shadow-sm hover:bg-paper"
                          >
                            <Plus className="h-3 w-3" aria-hidden />
                            V1
                          </button>
                          <button
                            type="button"
                            onClick={() => onAddAssetToTrack(asset, "overlay")}
                            title="添加到 V2 贴纸/画中画叠加轨"
                            className="tactile-press flex items-center justify-center gap-0.5 rounded-lg bg-white py-1 text-[10.5px] font-medium text-[#D95525] shadow-sm hover:bg-[#FFF5F0]"
                          >
                            <Plus className="h-3 w-3" aria-hidden />
                            V2
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {activeTab === "director" && (
          <div
            className={
              directorMode === "director_chat"
                ? "flex min-h-0 flex-1 flex-col gap-2.5"
                : "space-y-3"
            }
          >
            {/* AI 导演子模式滑块切换 */}
            <div className="relative grid shrink-0 grid-cols-3 gap-1 rounded-xl bg-paper-2 p-1">
              {(
                [
                  { id: "director_chat", label: "导演对话" },
                  { id: "auto_script", label: "文案出片" },
                  { id: "clip_remix", label: "高光混剪" },
                ] as const
              ).map((m) => {
                const selected = directorMode === m.id;
                return (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => setDirectorMode(m.id)}
                    className={`tactile-press relative z-10 rounded-lg py-1 text-[11px] font-medium transition-colors ${
                      selected ? "text-white" : "text-ink-2 hover:text-ink"
                    }`}
                  >
                    {selected && (
                      <motion.span
                        layoutId="nle-director-mode"
                        transition={TACTILE_SPRING}
                        aria-hidden="true"
                        className="pointer-events-none absolute inset-0 -z-10 rounded-lg bg-[#17191D] shadow-sm"
                      />
                    )}
                    {m.label}
                  </button>
                );
              })}
            </div>

            {directorMode === "director_chat" ? (
              <NleDirectorChatPanel
                state={state}
                messages={directorChatMessages}
                anchors={directorAnchors}
                busy={directorChatBusy}
                onSendMessage={onSendDirectorChat}
                onRemoveAnchor={onRemoveDirectorAnchor}
                onUndoMessage={onUndoDirectorMessage}
                onClearChat={onClearDirectorChat}
                onAddPlayheadAnchor={onAddPlayheadAnchor}
              />
            ) : directorMode === "auto_script" ? (
              <div className="space-y-2.5">
                <div className="space-y-2 rounded-2xl bg-paper-2/85 p-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="flex items-center gap-1.5 text-[12px] font-semibold text-ink">
                      <Clapperboard className="h-3.5 w-3.5 text-[#FF7545]" aria-hidden />
                      文案驱动声画同步成片
                    </span>
                    <span className="text-[10px] text-ink-3">先定配音再锁画</span>
                  </div>
                  <textarea
                    rows={4}
                    value={autoTopic}
                    onChange={(e) => setAutoTopic(e.target.value)}
                    placeholder="输入主题或整段口播文案，例如：「为什么越来越多人用 AI 做小红书图文？分享 3 个提效工作流」"
                    className="tactile-input w-full resize-none rounded-xl bg-white p-2.5 text-[11.5px] leading-relaxed text-ink"
                  />
                  <div className="grid grid-cols-2 gap-1.5 text-[11px]">
                    <select
                      aria-label="全自动成片画幅"
                      value={autoRatio}
                      onChange={(e) => setAutoRatio(e.target.value as NleRatio)}
                      className="tactile-input rounded-xl bg-white px-2 py-1.5 text-[11px] text-ink"
                    >
                      <option value="9:16">9:16 竖屏短片</option>
                      <option value="16:9">16:9 横屏解说</option>
                      <option value="1:1">1:1 方形动态</option>
                    </select>
                    <select
                      aria-label="全自动配音音色"
                      value={ttsVoice}
                      onChange={(e) => setTtsVoice(e.target.value)}
                      className="tactile-input rounded-xl bg-white px-2 py-1.5 text-[11px] text-ink"
                    >
                      <option value="edge:zh-CN-XiaoxiaoNeural">晓晓 · 清晰女声</option>
                      <option value="edge:zh-CN-YunxiNeural">云希 · 青年男声</option>
                      <option value="edge:zh-CN-YunjianNeural">云健 · 专题解说</option>
                      <option value="edge:zh-CN-XiaoyiNeural">晓伊 · 轻快种草</option>
                    </select>
                    <select
                      aria-label="全自动字幕样式"
                      value={autoPreset}
                      onChange={(e) => setAutoPreset(e.target.value as NleSubtitlePreset)}
                      className="tactile-input rounded-xl bg-white px-2 py-1.5 text-[11px] text-ink"
                    >
                      <option value="douyin">抖音高燃花字</option>
                      <option value="xhs">小红书暖白条</option>
                      <option value="cinema">电影沉稳字幕</option>
                      <option value="classic">经典白底黑字</option>
                    </select>
                    <select
                      aria-label="画面来源模式"
                      value={autoVisualMode}
                      onChange={(e) => setAutoVisualMode(e.target.value as AutoProduceVisualMode)}
                      className="tactile-input rounded-xl bg-white px-2 py-1.5 text-[11px] text-ink"
                    >
                      <option value="ai_images">自动 AI 生图配画</option>
                      <option value="reuse_assets">仅复用素材箱画面</option>
                    </select>
                  </div>
                  {state.assets.some((a) => a.mediaType === "audio") && (
                    <label className="flex cursor-pointer items-center gap-1.5 rounded-xl bg-white/80 px-2.5 py-1.5 text-[11px] text-ink-2">
                      <input
                        type="checkbox"
                        checked={autoIncludeBgm}
                        onChange={(e) => setAutoIncludeBgm(e.target.checked)}
                        className="accent-[#FF7545]"
                      />
                      自动叠加素材箱音频作为 A2 背景配乐（自动闪避人声）
                    </label>
                  )}

                  <div className="grid grid-cols-2 gap-1.5 pt-0.5">
                    <button
                      type="button"
                      disabled={autoProducePlanning || autoProduceBusy || !autoTopic.trim()}
                      onClick={() => onPlanAutoProduce(autoTopic, autoRatio, autoPreset)}
                      className="tactile-press inline-flex items-center justify-center gap-1 rounded-xl bg-white py-2 text-[11px] font-medium text-ink shadow-sm ring-1 ring-black/6 disabled:opacity-40"
                    >
                      {autoProducePlanning ? (
                        <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden />
                      ) : (
                        <Sparkles className="h-3.5 w-3.5 text-[#FF7545]" aria-hidden />
                      )}
                      {autoProducePlanning ? "策划中…" : "先预览分镜"}
                    </button>
                    <button
                      type="button"
                      disabled={autoProduceBusy || autoProducePlanning || !autoTopic.trim()}
                      onClick={() =>
                        onRunAutoProduce({
                          topicOrScript: autoTopic,
                          editedPlan: autoProducePlan ?? undefined,
                          ratio: autoRatio,
                          subtitlePreset: autoPreset,
                          voice: ttsVoice,
                          visualMode: autoVisualMode,
                          includeBgm: autoIncludeBgm,
                        })
                      }
                      className="tactile-press inline-flex items-center justify-center gap-1 rounded-xl bg-[#FF7545] py-2 text-[11px] font-semibold text-white shadow-sm disabled:opacity-40"
                    >
                      {autoProduceBusy ? (
                        <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden />
                      ) : (
                        <Wand2 className="h-3.5 w-3.5" aria-hidden />
                      )}
                      {autoProduceBusy ? "制片中…" : autoProducePlan ? "按此脚本入轨" : "一步全自动入轨"}
                    </button>
                  </div>
                </div>

                <AnimatePresence>
                  {autoProduceBusy && autoProduceProgress && (
                    <motion.div
                      initial={{ opacity: 0, y: -4 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0, y: -4 }}
                      transition={TOP_DRAWER_TRANSITION}
                      className="space-y-1.5 rounded-2xl bg-[#17191D] p-3 text-white"
                    >
                      <div className="flex items-center justify-between gap-2 text-[11px]">
                        <span className="truncate font-medium">{autoProduceProgress.message}</span>
                        <span className="shrink-0 font-mono text-[10px] text-white/70 tabular-nums-strict">
                          {autoProduceProgress.current}/{Math.max(1, autoProduceProgress.total)}
                        </span>
                      </div>
                      <div className="h-1.5 overflow-hidden rounded-full bg-white/15">
                        <div
                          className="h-full rounded-full bg-[#FF7545] transition-all duration-300"
                          style={{
                            width: `${Math.min(
                              100,
                              Math.round(
                                (autoProduceProgress.current /
                                  Math.max(1, autoProduceProgress.total)) *
                                  100,
                              ),
                            )}%`,
                          }}
                        />
                      </div>
                      <div className="flex justify-end">
                        <button
                          type="button"
                          onClick={onCancelAutoProduce}
                          className="tactile-press rounded-lg bg-white/15 px-2 py-0.5 text-[10.5px] text-white hover:bg-cinnabar"
                        >
                          取消制片
                        </button>
                      </div>
                    </motion.div>
                  )}
                </AnimatePresence>

                <AnimatePresence>
                  {autoProducePlan && !autoProduceBusy && (
                    <motion.div
                      initial={{ opacity: 0, y: -6, scale: 0.98 }}
                      animate={{ opacity: 1, y: 0, scale: 1 }}
                      exit={{ opacity: 0, y: -6, scale: 0.98 }}
                      transition={TOP_DRAWER_TRANSITION}
                      className="space-y-2 rounded-2xl bg-white p-3 shadow-sm ring-1 ring-black/8"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate text-[12px] font-semibold text-ink">
                          {autoProducePlan.title}（{autoProducePlan.shots.length} 镜）
                        </span>
                        <button
                          type="button"
                          onClick={() => onUpdateAutoProducePlan(null)}
                          className="text-ink-3 hover:text-ink"
                          aria-label="收起分镜脚本预览"
                        >
                          <X className="h-3.5 w-3.5" aria-hidden />
                        </button>
                      </div>
                      <div className="max-h-48 space-y-2 overflow-y-auto pr-0.5">
                        {autoProducePlan.shots.map((shot, idx) => (
                          <div
                            key={shot.id}
                            className="space-y-1 rounded-xl bg-paper-2 p-2 text-[11px]"
                          >
                            <div className="flex items-center justify-between text-[10.5px] font-medium text-ink-2">
                              <span>
                                #{idx + 1} {shot.label}
                              </span>
                              <span className="text-ink-3">{shot.transitionAfter}</span>
                            </div>
                            <textarea
                              rows={2}
                              value={shot.narrationText}
                              onChange={(e) => {
                                const nextShots = autoProducePlan.shots.map((s) =>
                                  s.id === shot.id ? { ...s, narrationText: e.target.value } : s,
                                );
                                onUpdateAutoProducePlan({ ...autoProducePlan, shots: nextShots });
                              }}
                              className="tactile-input w-full resize-none rounded-lg bg-white px-2 py-1 text-[11px] leading-snug text-ink"
                            />
                          </div>
                        ))}
                      </div>
                    </motion.div>
                  )}
                </AnimatePresence>
              </div>
            ) : (
              <>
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
              </>
            )}

            {/* 常用快捷智能粗剪动作（仅自动成片/高光混剪子模式显示） */}
            {directorMode !== "director_chat" && (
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
                <button
                  type="button"
                  disabled={
                    state.videoTrack.length === 0 ||
                    (state.voiceoverTrack.length === 0 && state.subtitleTrack.length === 0)
                  }
                  onClick={onAlignV1ToVoiceover}
                  className="tactile-press flex w-full items-center justify-center gap-1.5 rounded-xl bg-white py-2 text-[11.5px] font-medium text-ink shadow-sm hover:bg-paper disabled:opacity-40"
                >
                  <Mic className="h-3.5 w-3.5 text-[#FF7545]" aria-hidden />
                  按 A1 配音/字幕对齐 V1 镜头节奏
                </button>
              </div>
            )}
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
