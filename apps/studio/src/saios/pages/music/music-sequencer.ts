/**
 * 音乐工作台音符/小节纯逻辑（MIDI 音名换算、真实时长计算、段落归一化与音符调整）。
 */
import type { MusicSection } from "../../saios-api";

const NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"] as const;

export const MIN_MIDI = 48; // C3
export const MAX_MIDI = 84; // C6

export function clampMidi(midi: number): number {
  if (!Number.isFinite(midi)) return 60;
  return Math.max(MIN_MIDI, Math.min(MAX_MIDI, Math.round(midi)));
}

export function midiToNoteName(midi: number): string {
  const n = clampMidi(midi);
  const name = NOTE_NAMES[n % 12];
  const octave = Math.floor(n / 12) - 1;
  return `${name}${octave}`;
}

export function midiToFrequency(midi: number): number {
  return 440 * Math.pow(2, (clampMidi(midi) - 69) / 12);
}

/** 与后端 WAV 导出公式严格一致的单拍时长与曲目总时长（秒）。 */
export function beatSecondsForBpm(bpm: number): number {
  return Math.max(0.18, 30 / Math.max(40, Number.isFinite(bpm) ? bpm : 96));
}

export function calcTrackDurationSec(notesCount: number, bpm: number): number {
  if (notesCount <= 0) return 0;
  return Math.max(1, Math.round(notesCount * beatSecondsForBpm(bpm) * 10) / 10);
}

/** 按 4/4 每小节 4 音符计算小节总数。 */
export function barCountFromNotes(notesCount: number): number {
  return Math.max(1, Math.ceil(notesCount / 4));
}

/** 查找第 barIndex（1-based）小节对应的段落标注。 */
export function sectionLabelForBar(sections: MusicSection[] | undefined, barIndex: number): string {
  if (!sections?.length) return "";
  const hit = sections.find(
    (s) => barIndex >= s.startBar && barIndex < s.startBar + Math.max(1, s.barCount),
  );
  return hit?.label ?? "";
}

/** 若曲目缺少段落标注，按 4 小节常规曲式补默认主/副歌分段。 */
export function ensureDefaultSections(notesCount: number, existing?: MusicSection[]): MusicSection[] {
  if (existing && existing.length > 0) return existing;
  const bars = barCountFromNotes(notesCount);
  if (bars <= 2) {
    return [{ id: "sec-main", label: "主题", startBar: 1, barCount: bars }];
  }
  const half = Math.floor(bars / 2);
  return [
    { id: "sec-verse", label: "主歌", startBar: 1, barCount: half },
    { id: "sec-chorus", label: "副歌", startBar: half + 1, barCount: bars - half },
  ];
}
