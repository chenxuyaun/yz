import { describe, expect, it } from "vitest";
import { createEmptyNleProject, createTextOverlayClip } from "./nle-engine";
import {
  detectBeatTimestampsFromPeaks,
  resolveProjectBeatMarkers,
  snapV1AndOverlaysToBeats,
} from "./nle-beat-sync";

describe("nle-beat-sync 鼓点检测与多轨自动卡点", () => {
  it("从周期尖峰波形包络中准确检出重音鼓点时间戳并遵守最小间隔", () => {
    const peaks = Array.from({ length: 49 }, (_, i) => (i > 0 && i % 10 === 0 ? 0.95 : 0.16));
    const beats = detectBeatTimestampsFromPeaks(peaks, 8.0, { minGapSec: 0.6 });
    expect(beats.length).toBeGreaterThanOrEqual(3);
    for (let i = 1; i < beats.length; i++) {
      expect(beats[i] - beats[i - 1]).toBeGreaterThanOrEqual(0.59);
    }
  });

  it("音频平缓时回退生成均匀稳态节拍", () => {
    const flatPeaks = Array.from({ length: 40 }, () => 0.25);
    const beats = detectBeatTimestampsFromPeaks(flatPeaks, 10.0);
    expect(beats.length).toBeGreaterThanOrEqual(3);
  });

  it("snapV1AndOverlaysToBeats 将 V1 镜头时长、闪白转场与 V2 花字对齐鼓点", () => {
    const base = createEmptyNleProject("动漫快闪鼓点测试");
    const state = {
      ...base,
      videoTrack: [
        {
          id: "c1",
          assetId: "a1",
          sourcePath: "D:/clip1.mp4",
          mediaType: "image" as const,
          label: "Kanon",
          sourceStart: 0,
          sourceEnd: 5,
          sourceDuration: 5,
          speed: 1,
          volume: 0,
          fit: "cover" as const,
          transitionAfter: "none" as const,
          transitionDuration: 0,
          hasAudio: false,
          thumbs: [],
        },
        {
          id: "c2",
          assetId: "a2",
          sourcePath: "D:/clip2.mp4",
          mediaType: "image" as const,
          label: "AIR",
          sourceStart: 0,
          sourceEnd: 5,
          sourceDuration: 5,
          speed: 1,
          volume: 0,
          fit: "cover" as const,
          transitionAfter: "none" as const,
          transitionDuration: 0,
          hasAudio: false,
          thumbs: [],
        },
      ],
      overlayTrack: [createTextOverlayClip("badge", 0.3, 2.0), createTextOverlayClip("quote_bar", 2.9, 2.0)],
      bgmTrack: [
        {
          id: "b1",
          sourcePath: "D:/bgm.mp3",
          label: "鸟之诗",
          timelineStart: 0,
          sourceStart: 0,
          sourceEnd: 6,
          sourceDuration: 6,
          volume: 0.6,
          fadeIn: 0.2,
          fadeOut: 0.5,
          duckOnSpeech: false,
          waveformPeaks: Array.from({ length: 49 }, (_, i) => (i > 0 && i % 12 === 0 ? 0.96 : 0.14)),
        },
      ],
    };

    const markers = resolveProjectBeatMarkers(state, 0.5);
    expect(markers.length).toBeGreaterThanOrEqual(2);

    const res = snapV1AndOverlaysToBeats(state, markers, { fastCutFlash: true });
    expect(res.snappedClips).toBe(2);
    expect(res.snappedOverlays).toBe(2);
    expect(res.nextState.videoTrack[0]?.transitionAfter).toBe("flash");
    expect(res.nextState.videoTrack[0]?.sourceEnd).toBeCloseTo(markers[0], 1);
    expect(res.nextState.overlayTrack[0]?.timelineStart).toBe(0);
  });
});
