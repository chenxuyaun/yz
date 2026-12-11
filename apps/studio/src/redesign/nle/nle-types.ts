import type {
  AutoCutMediaProbe,
  AutoCutSilenceInterval,
} from "../../core/video/autocut-engine";

export type NleRatio = "source" | "16:9" | "9:16" | "1:1";
export type NleFitMode = "cover" | "contain" | "blur_fill";
export type NleSubtitleMode = "none" | "sidecar" | "burn";
export type NleSubtitlePreset = "douyin" | "xhs" | "cinema" | "classic";
export type NleMotionPreset = "none" | "zoom_in" | "zoom_out" | "pan_left" | "pan_right";
export type NleColorPreset = "none" | "warm_film" | "cool_tech" | "vivid" | "bw";
export type NleTextOverlayStyle = "headline" | "badge" | "quote_bar" | "lower_third";
export type NleAudioGenPreset =
  | "warm_piano"
  | "rain_ambient"
  | "lofi_pulse"
  | "tense_pad"
  | "sfx_whoosh"
  | "sfx_pop"
  | "sfx_ding"
  | "sfx_boom";
export type NleTransitionKind =
  | "none"
  | "fade"
  | "slide"
  | "up"
  | "zoom"
  | "wipe"
  | "dissolve"
  | "flash";

export interface NleVoiceWord {
  start: number;
  end: number;
  word: string;
}

export interface NleMediaAsset {
  id: string;
  name: string;
  sourcePath: string;
  mediaType: "video" | "image" | "audio";
  durationSec: number;
  width?: number | null;
  height?: number | null;
  hasAudio: boolean;
  thumbs: string[];
  waveformPeaks?: number[];
  probe?: AutoCutMediaProbe | null;
  silences?: AutoCutSilenceInterval[];
  addedAt: number;
}

export interface NleVideoClip {
  id: string;
  assetId: string;
  sourcePath: string;
  mediaType: "video" | "image";
  label: string;
  sourceStart: number;
  sourceEnd: number;
  sourceDuration: number;
  speed: number;
  volume: number;
  fit: NleFitMode;
  /** 画布缩放倍率 0.5..2.5（默认 1.0） */
  scale?: number;
  /** 归一化画布偏移 -0.5..+0.5（默认 0） */
  offsetX?: number;
  offsetY?: number;
  /** AI Video OS v2.2 场次与摄影元数据 */
  sceneIndex?: number;
  framing?: string;
  lens?: string;
  depth?: string;
  styleNote?: string;
  locked?: boolean;
  motionPreset?: NleMotionPreset;
  colorPreset?: NleColorPreset;
  /** 亮度微调 -0.3 .. +0.3（默认 0） */
  brightness?: number;
  /** 对比度 0.7 .. 1.4（默认 1） */
  contrast?: number;
  /** 饱和度 0 .. 1.8（默认 1） */
  saturation?: number;
  transitionAfter: NleTransitionKind;
  transitionDuration: number;
  hasAudio: boolean;
  thumbs: string[];
}

export interface NleOverlayClip {
  id: string;
  assetId: string;
  sourcePath: string;
  mediaType: "video" | "image" | "text";
  label: string;
  timelineStart: number;
  durationSec: number;
  /** 归一化中心坐标 0..1 */
  x: number;
  y: number;
  /** 相对画布宽度的缩放比例 0.1..1.0 */
  scale: number;
  opacity: number;
  /** 文字花字专用字段（mediaType === "text"） */
  text?: string;
  textStyle?: NleTextOverlayStyle;
  textColor?: string;
  bgColor?: string;
  fontSize?: number;
}

export interface NleAudioClip {
  id: string;
  assetId?: string;
  sourcePath: string;
  label: string;
  timelineStart: number;
  sourceStart: number;
  sourceEnd: number;
  sourceDuration: number;
  volume: number;
  fadeIn: number;
  fadeOut: number;
  duckOnSpeech: boolean;
  waveformPeaks?: number[];
}

export interface NleSubtitleCue {
  id: string;
  start: number;
  end: number;
  text: string;
  speaker?: string;
  words?: NleVoiceWord[];
}

export interface NleRenderResult {
  outputPath: string;
  subtitlePath?: string | null;
  fileSize: number;
  expectedDurationSec: number;
  actualDurationSec: number;
  width: number;
  height: number;
  verified: boolean;
  warnings: string[];
}

export interface NleTimelineLayoutSlot {
  clip: NleVideoClip;
  index: number;
  timelineStart: number;
  timelineEnd: number;
  effectiveDuration: number;
  overlapAfter: number;
}

export interface NleProjectState {
  projectId: string | null;
  title: string;
  ratio: NleRatio;
  fps: number;
  subtitleMode: NleSubtitleMode;
  subtitlePreset: NleSubtitlePreset;
  assets: NleMediaAsset[];
  videoTrack: NleVideoClip[];
  overlayTrack: NleOverlayClip[];
  voiceoverTrack: NleAudioClip[];
  bgmTrack: NleAudioClip[];
  subtitleTrack: NleSubtitleCue[];
  lastRender: NleRenderResult | null;
  videoOsMeta?: VideoOsProjectMeta;
}

export interface VideoOsScene {
  id: string;
  title: string;
  goal: string;
  location: string;
  timeOfDay: string;
  mood: string;
  scriptText: string;
}

export interface VideoOsComment {
  id: string;
  author: string;
  text: string;
  time: string;
}

export interface VideoOsVersionEntry {
  id: string;
  name: string;
  text: string;
  time: string;
}

export interface VideoOsRenderJob {
  id: string;
  name: string;
  ratio: NleRatio;
  status: "排队中" | "渲染中" | "已完成" | "失败" | "已取消";
  outputPath?: string;
  createdAt: string;
}

export interface VideoOsGenVariant {
  id: string;
  name: string;
  sourcePath: string;
  kind: "图像" | "视频";
  mode: string;
  prompt: string;
  duration: number;
}

export interface VideoOsProjectMeta {
  projectType?: string;
  visualStyle?: string;
  mood?: string;
  creationIntent?: string;
  scenes: VideoOsScene[];
  versions: VideoOsVersionEntry[];
  comments: VideoOsComment[];
  jobs: VideoOsRenderJob[];
  generated: VideoOsGenVariant[];
  approved: boolean;
  resolvedFindingIds: string[];
  lockedTracks: Record<string, boolean>;
  hiddenTracks: Record<string, boolean>;
}

export type NleSelection =
  | { kind: "video"; id: string }
  | { kind: "overlay"; id: string }
  | { kind: "voiceover"; id: string }
  | { kind: "bgm"; id: string }
  | { kind: "subtitle"; id: string }
  | null;

export interface NleEditableSnapshot {
  ratio: NleRatio;
  fps: number;
  subtitleMode: NleSubtitleMode;
  subtitlePreset: NleSubtitlePreset;
  videoTrack: NleVideoClip[];
  overlayTrack: NleOverlayClip[];
  voiceoverTrack: NleAudioClip[];
  bgmTrack: NleAudioClip[];
  subtitleTrack: NleSubtitleCue[];
}

export interface NleHistoryStack {
  past: NleEditableSnapshot[];
  future: NleEditableSnapshot[];
}

export interface NleDirectorContextAnchor {
  id: string;
  kind: "time" | "video" | "overlay" | "voiceover" | "bgm" | "subtitle";
  targetId?: string;
  label: string;
  startSec: number;
  endSec?: number;
  summary?: string;
}

export interface NleDirectorToolImpact {
  tool: string;
  summary: string;
  shiftedSubtitles?: number;
  shiftedVoiceovers?: number;
  shiftedOverlays?: number;
  shiftedBgms?: number;
  appliedDeltaSec?: number;
  warnings?: string[];
}

export interface NleDirectorChatMessage {
  id: string;
  role: "user" | "director";
  text: string;
  anchors?: NleDirectorContextAnchor[];
  impacts?: NleDirectorToolImpact[];
  undoSnapshot?: NleEditableSnapshot;
  undone?: boolean;
  usedFallback?: boolean;
  createdAt: number;
}

export type NleHealthSeverity = "blocker" | "warn" | "info";

export interface NleHealthFinding {
  id: string;
  severity: NleHealthSeverity;
  code:
    | "empty_video"
    | "contain_black_bars"
    | "transition_clamped"
    | "av_duration_mismatch"
    | "subtitle_overlap"
    | "overlay_out_of_bounds"
    | "missing_audio";
  title: string;
  detail: string;
  timeSec?: number;
  targetKind?: "video" | "overlay" | "voiceover" | "bgm" | "subtitle";
  targetId?: string;
  fixPrompt?: string;
}

export const NLE_TRANSITIONS: { value: NleTransitionKind; label: string }[] = [
  { value: "none", label: "硬切" },
  { value: "fade", label: "淡入淡出" },
  { value: "dissolve", label: "叠化" },
  { value: "slide", label: "左滑" },
  { value: "up", label: "上滑" },
  { value: "zoom", label: "平滑推进" },
  { value: "wipe", label: "擦除" },
  { value: "flash", label: "闪白" },
];

export const NLE_MOTION_PRESETS: { value: NleMotionPreset; label: string }[] = [
  { value: "none", label: "静止无运镜" },
  { value: "zoom_in", label: "缓慢推进" },
  { value: "zoom_out", label: "缓慢拉远" },
  { value: "pan_left", label: "镜头左摇" },
  { value: "pan_right", label: "镜头右摇" },
];

export const NLE_COLOR_PRESETS: { value: NleColorPreset; label: string }[] = [
  { value: "none", label: "原片直出" },
  { value: "warm_film", label: "暖调胶片" },
  { value: "cool_tech", label: "冷调锐晰" },
  { value: "vivid", label: "鲜艳通透" },
  { value: "bw", label: "黑白纪实" },
];

export const NLE_TEXT_OVERLAY_TEMPLATES: {
  style: NleTextOverlayStyle;
  label: string;
  defaultText: string;
  x: number;
  y: number;
  scale: number;
  textColor: string;
  bgColor: string;
  fontSize: number;
}[] = [
  {
    style: "headline",
    label: "顶部大标题",
    defaultText: "核心重点 · 必看拆解",
    x: 0.5,
    y: 0.14,
    scale: 0.82,
    textColor: "#FFFFFF",
    bgColor: "#17191D",
    fontSize: 34,
  },
  {
    style: "badge",
    label: "橙色角标",
    defaultText: "实测有效",
    x: 0.22,
    y: 0.12,
    scale: 0.36,
    textColor: "#FFFFFF",
    bgColor: "#FF7545",
    fontSize: 22,
  },
  {
    style: "quote_bar",
    label: "金句条",
    defaultText: "把复杂流程留给代码，结果留给读者",
    x: 0.5,
    y: 0.48,
    scale: 0.84,
    textColor: "#17191D",
    bgColor: "#FBF9F5",
    fontSize: 26,
  },
  {
    style: "lower_third",
    label: "人名/章节条",
    defaultText: "PART 01 · 关键结论",
    x: 0.34,
    y: 0.72,
    scale: 0.56,
    textColor: "#FFFFFF",
    bgColor: "#262930",
    fontSize: 22,
  },
];

export const NLE_SUBTITLE_PRESETS: { value: NleSubtitlePreset; label: string; desc: string }[] = [
  { value: "douyin", label: "抖音爆款", desc: "加粗白字+高亮金+弹出" },
  { value: "xhs", label: "小红书暖白", desc: "细描边+琥珀金词亮" },
  { value: "cinema", label: "电影质感", desc: "清冷柔影+淡入淡出" },
  { value: "classic", label: "经典通用", desc: "高对比清晰白字" },
];
