import { describe, expect, it } from "vitest";
import {
  barCountFromNotes,
  calcTrackDurationSec,
  clampMidi,
  ensureDefaultSections,
  midiToFrequency,
  midiToNoteName,
  sectionLabelForBar,
} from "./music-sequencer";

describe("music-sequencer", () => {
  it("准确换算 MIDI 音名与频率并保护音域边界", () => {
    expect(midiToNoteName(60)).toBe("C4");
    expect(midiToNoteName(69)).toBe("A4");
    expect(midiToFrequency(69)).toBeCloseTo(440, 5);
    expect(clampMidi(12)).toBe(48);
    expect(clampMidi(120)).toBe(84);
  });

  it("按 BPM 与实际音符数计算真实时长，不再写死 16 秒", () => {
    // 96 BPM → 每拍 30/96 = 0.3125s → 16 音符 = 5.0s
    expect(calcTrackDurationSec(16, 96)).toBe(5);
    expect(calcTrackDurationSec(32, 96)).toBe(10);
    expect(calcTrackDurationSec(0, 96)).toBe(0);
  });

  it("小节与段落标注解析一致", () => {
    expect(barCountFromNotes(16)).toBe(4);
    const secs = ensureDefaultSections(16);
    expect(secs).toHaveLength(2);
    expect(sectionLabelForBar(secs, 1)).toBe("主歌");
    expect(sectionLabelForBar(secs, 3)).toBe("副歌");
  });
});
