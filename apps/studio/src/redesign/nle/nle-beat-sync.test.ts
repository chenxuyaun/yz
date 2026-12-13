import { describe, expect, it } from "vitest";
import { computeV1TimelineLayout, createEmptyNleProject, createTextOverlayClip } from "./nle-engine";
import {
  buildEnergyAwareBeatWindows,
  composeSmartMashupFromShots,
  computeEnergyArcSegments,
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
      overlayTrack: [createTextOverlayClip("badge", 0.3, 2.0), createTextOverlayClip("quote_bar", 5.2, 2.0)],
      subtitleTrack: [
        { id: "s1", start: 0, end: 5, text: "第一幕台词" },
        { id: "s2", start: 5, end: 10, text: "第二幕台词" },
      ],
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
    expect(res.snappedSubtitles).toBe(2);
    expect(res.nextState.videoTrack[0]?.transitionAfter).toBe("flash");
    expect(res.nextState.videoTrack[0]?.sourceEnd).toBeCloseTo(markers[0], 1);
    expect(res.nextState.overlayTrack[0]?.timelineStart).toBe(0);
    // 第二幕的花字与字幕应跟随第 2 镜新起点（含转场叠化后的实际 slots[1].timelineStart）对齐，不再留在旧时间 5s 处
    const syncedSlots = computeV1TimelineLayout(res.nextState.videoTrack).slots;
    expect(res.nextState.subtitleTrack[1]?.start).toBeCloseTo(syncedSlots[1]!.timelineStart, 1);
  });

  it("buildEnergyAwareBeatWindows 在平缓钢琴段合并过短碎片且不乱加闪白", () => {
    const calmPeaks = Array.from({ length: 48 }, (_, i) => (i === 40 ? 0.92 : 0.24 + (i % 3) * 0.02));
    const windows = buildEnergyAwareBeatWindows(calmPeaks, 12.0, [1.0, 2.0, 3.2, 6.0, 9.8]);
    expect(windows.length).toBeGreaterThanOrEqual(3);
    // 平缓首段应合并出呼吸感节奏窗且不用生硬 flash
    expect(windows[0]!.durationSec).toBeGreaterThanOrEqual(1.9);
    expect(windows[0]!.transitionAfter).not.toBe("flash");
  });

  it("composeSmartMashupFromShots 严格在自然镜边界内截取、避免连切同一源文件", () => {
    const base = createEmptyNleProject("智能混剪边界测试");
    const state = {
      ...base,
      bgmTrack: [
        {
          id: "bgm1",
          sourcePath: "D:/piano.mp3",
          label: "piano",
          timelineStart: 0,
          sourceStart: 0,
          sourceEnd: 10,
          sourceDuration: 10,
          volume: 0.6,
          fadeIn: 0.2,
          fadeOut: 0.4,
          duckOnSpeech: false,
          waveformPeaks: Array.from({ length: 48 }, (_, i) => (i % 12 === 0 ? 0.92 : 0.22)),
        },
      ],
    };
    const shots = [
      { sourcePath: "D:/a.mp4", inSec: 2.09, outSec: 4.5, durationSec: 2.41, score: 0.9, energy: "calm", label: "A-1", summary: "" },
      { sourcePath: "D:/b.mp4", inSec: 1.0, outSec: 3.8, durationSec: 2.8, score: 0.88, energy: "medium", label: "B-1", summary: "" },
      { sourcePath: "D:/a.mp4", inSec: 6.72, outSec: 9.2, durationSec: 2.48, score: 0.85, energy: "intense", label: "A-2", summary: "" },
    ];
    const beats = [2.4, 5.0, 7.6];
    const res = composeSmartMashupFromShots(state, shots, beats, state.bgmTrack[0]!.waveformPeaks);
    expect(res.snappedClips).toBeGreaterThanOrEqual(3);
    for (const clip of res.nextState.videoTrack) {
      const matched = shots.find((s) => s.label === clip.label);
      expect(matched).toBeDefined();
      // 严禁跨出该自然镜 [inSec, outSec] 范围
      expect(clip.sourceStart).toBeGreaterThanOrEqual(matched!.inSec);
      expect(clip.sourceEnd).toBeLessThanOrEqual(matched!.outSec);
    }
    // 尽量交错不同源文件
    expect(res.nextState.videoTrack[0]!.sourcePath).not.toBe(res.nextState.videoTrack[1]!.sourcePath);
  });

  it("computeEnergyArcSegments 将波形包络切分为抒情/中速/高燃连续弧段", () => {
    const peaks = [
      ...Array.from({ length: 12 }, () => 0.14),
      ...Array.from({ length: 12 }, () => 0.42),
      ...Array.from({ length: 12 }, () => 0.92),
    ];
    const segs = computeEnergyArcSegments(peaks, 12.0, 12);
    expect(segs).toHaveLength(12);
    expect(segs[0]!.level).toBe("calm");
    expect(segs[segs.length - 1]!.level).toBe("intense");
    expect(segs[0]!.startSec).toBe(0);
    expect(segs[segs.length - 1]!.endSec).toBe(12);
  });

  it("composeSmartMashupFromShots 尊重 pinnedKeys 优先占拍与 excludedKeys 剔除过滤", () => {
    const base = createEmptyNleProject("接触表人机共驾测试");
    const shots = [
      {
        sourcePath: "D:/clips/a.mp4",
        label: "剔除坏镜头",
        inSec: 0,
        outSec: 3,
        durationSec: 3,
        score: 0.98,
        energy: "intense" as const,
      },
      {
        sourcePath: "D:/clips/b.mp4",
        label: "手工Pin镜头",
        inSec: 1.5,
        outSec: 4.5,
        durationSec: 3,
        score: 0.55,
        energy: "calm" as const,
      },
      {
        sourcePath: "D:/clips/c.mp4",
        label: "普通镜头",
        inSec: 0.5,
        outSec: 3.5,
        durationSec: 3,
        score: 0.62,
        energy: "medium" as const,
      },
    ];
    const peaks = Array.from({ length: 40 }, (_, i) => (i > 20 ? 0.9 : 0.25));
    const beats = [2.0, 4.0, 6.0];
    const res = composeSmartMashupFromShots(base, shots, beats, peaks, {
      pinnedKeys: new Set(["D:/clips/b.mp4#1.50"]),
      excludedKeys: new Set(["D:/clips/a.mp4#0.00"]),
    });

    const labels = res.nextState.videoTrack.map((v) => v.label);
    expect(labels).not.toContain("剔除坏镜头");
    expect(labels).toContain("手工Pin镜头");
    expect(res.nextState.videoTrack[0]!.label).toBe("手工Pin镜头");
  });
});
