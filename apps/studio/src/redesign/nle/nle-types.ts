import type {
  AutoCutMediaProbe,
  AutoCutSilenceInterval,
} from "../../core/video/autocut-engine";

export type NleRatio = "source" | "16:9" | "9:16" | "1:1";
export type NleSubtitleMode = "none" | "sidecar" | "burn";
export type NleSubtitlePreset = "douyin" | "xhs" | "cinema" | "classic";
export type NleMotionPreset = "none" | "zoom_in" | "zoom_out" | "pan_left" | "pan_right";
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
  fit: "cover" | "contain";
  motionPreset?: NleMotionPreset;
  transitionAfter: NleTransitionKind;
  transitionDuration: number;
  hasAudio: boolean;
  thumbs: string[];
}

export interface NleOverlayClip {
  id: string;
  assetId: string;
  sourcePath: string;
  mediaType: "video" | "image";
  label: string;
  timelineStart: number;
  durationSec: number;
  /** 归一化中心坐标 0..1 */
  x: number;
  y: number;
  /** 相对画布宽度的缩放比例 0.1..1.0 */
  scale: number;
  opacity: number;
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

export const NLE_SUBTITLE_PRESETS: { value: NleSubtitlePreset; label: string; desc: string }[] = [
  { value: "douyin", label: "抖音爆款", desc: "加粗白字+高亮金+弹出" },
  { value: "xhs", label: "小红书暖白", desc: "细描边+琥珀金词亮" },
  { value: "cinema", label: "电影质感", desc: "清冷柔影+淡入淡出" },
  { value: "classic", label: "经典通用", desc: "高对比清晰白字" },
];
