import type {
  AutoCutMediaProbe,
  AutoCutSilenceInterval,
} from "../../core/video/autocut-engine";

export type NleRatio = "source" | "16:9" | "9:16" | "1:1";
export type NleSubtitleMode = "none" | "sidecar" | "burn";
export type NleSubtitlePreset = "douyin" | "xhs" | "cinema" | "classic";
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
  transitionAfter: NleTransitionKind;
  transitionDuration: number;
  hasAudio: boolean;
  thumbs: string[];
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
  voiceoverTrack: NleAudioClip[];
  bgmTrack: NleAudioClip[];
  subtitleTrack: NleSubtitleCue[];
  lastRender: NleRenderResult | null;
}

export type NleSelection =
  | { kind: "video"; id: string }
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

export const NLE_SUBTITLE_PRESETS: { value: NleSubtitlePreset; label: string; desc: string }[] = [
  { value: "douyin", label: "抖音爆款", desc: "加粗白字+高亮金+弹出" },
  { value: "xhs", label: "小红书暖白", desc: "细描边+琥珀金词亮" },
  { value: "cinema", label: "电影质感", desc: "清冷柔影+淡入淡出" },
  { value: "classic", label: "经典通用", desc: "高对比清晰白字" },
];
