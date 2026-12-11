import { describe, expect, it } from "vitest";
import { createEmptyAutoCutState } from "../../core/video/autocut-engine";
import { buildFallbackAiDirectorPlan, planAiDirectorAssembly } from "./nle-api";
import {
  appendAssetToState,
  applyNleSnapshot,
  computeAudioEnvelopeGain,
  computeTotalProjectDuration,
  computeV1TimelineLayout,
  createEmptyNleProject,
  createTextOverlayClip,
  duplicateSelectionInProject,
  extractAudioFromVideoClip,
  hydrateNleProjectFromVideoRecord,
  pushNleHistory,
  resolveCompositeFrameAt,
  resyncSubtitleCueWords,
  rippleDeleteTimelineRange,
  rippleDeleteV1Clip,
  serializeNleProjectToVideoRecord,
  snapTimeToTargets,
  splitAudioClipAtTimelineTime,
  splitOverlayClipAtTimelineTime,
  splitSubtitleCueAtTimelineTime,
  splitV1ClipAtTimelineTime,
} from "./nle-engine";
import type { NleMediaAsset, NleVideoClip } from "./nle-types";

function makeClip(partial: Partial<NleVideoClip> & { id: string }): NleVideoClip {
  return {
    assetId: "a1",
    sourcePath: "D:/clips/a.mp4",
    mediaType: "video",
    label: "镜头",
    sourceStart: 0,
    sourceEnd: 4,
    sourceDuration: 10,
    speed: 1,
    volume: 1,
    fit: "cover",
    transitionAfter: "none",
    transitionDuration: 0.5,
    hasAudio: true,
    thumbs: [],
    ...partial,
  };
}

describe("nle-engine multi-track & transcript-coupled editing", () => {
  it("computes sequential V1 timeline offsets matching Rust xfade overlap math", () => {
    const clips: NleVideoClip[] = [
      makeClip({ id: "v1", sourceStart: 0, sourceEnd: 4, transitionAfter: "fade", transitionDuration: 0.5 }),
      makeClip({ id: "v2", mediaType: "image", sourceStart: 0, sourceEnd: 3, transitionAfter: "none" }),
    ];
    const layout = computeV1TimelineLayout(clips);
    expect(layout.slots).toHaveLength(2);
    expect(layout.slots[0].timelineStart).toBe(0);
    expect(layout.slots[0].overlapAfter).toBe(0.5);
    expect(layout.slots[1].timelineStart).toBe(3.5);
    expect(layout.totalDurationSec).toBe(6.5);
  });

  it("resolves speed-scaled media time and active word index at playhead", () => {
    const state = createEmptyNleProject("多轨测试");
    state.videoTrack = [
      makeClip({ id: "v1", sourceStart: 2, sourceEnd: 6, speed: 1.5 }),
    ];
    state.subtitleTrack = [
      {
        id: "s1",
        start: 0.2,
        end: 2.0,
        text: "你好世界",
        words: [
          { start: 0.2, end: 0.8, word: "你好" },
          { start: 0.8, end: 2.0, word: "世界" },
        ],
      },
    ];

    const frame = resolveCompositeFrameAt(state, 1.0);
    expect(frame.activeSlot?.clip.id).toBe("v1");
    expect(frame.mediaTimeSec).toBe(3.5);
    expect(frame.activeSubtitle?.id).toBe("s1");
    expect(frame.activeWordIndex).toBe(1);
  });

  it("splits V1 clip cleanly at playhead and supports Descript-style ripple delete", () => {
    const state = createEmptyNleProject();
    state.videoTrack = [makeClip({ id: "v1", sourceStart: 0, sourceEnd: 10 })];
    state.subtitleTrack = [
      { id: "sub-1", start: 2, end: 4, text: "删掉这句" },
      { id: "sub-2", start: 6, end: 8, text: "保留后半句" },
    ];

    const split = splitV1ClipAtTimelineTime(state.videoTrack, 4.5);
    expect(split).toHaveLength(2);
    expect(split?.[0].sourceEnd).toBe(4.5);
    expect(split?.[1].sourceStart).toBe(4.5);

    const rippled = rippleDeleteTimelineRange(state, 2, 4);
    expect(rippled.videoTrack).toHaveLength(2);
    expect(rippled.videoTrack[0].sourceEnd).toBe(2);
    expect(rippled.videoTrack[1].sourceStart).toBe(4);
    expect(rippled.subtitleTrack).toHaveLength(1);
    expect(rippled.subtitleTrack[0]).toMatchObject({ id: "sub-2", start: 4, end: 6 });

    const afterClipRemove = rippleDeleteV1Clip(rippled, rippled.videoTrack[0].id);
    expect(afterClipRemove.videoTrack).toHaveLength(1);
    expect(afterClipRemove.subtitleTrack[0].start).toBe(2);
  });

  it("snaps time within threshold and appends mixed assets to V1 / A2 cleanly", () => {
    expect(snapTimeToTargets(3.91, [0, 4, 8], 0.15)).toEqual({ snappedSec: 4, guideSec: 4 });
    expect(snapTimeToTargets(3.2, [0, 4, 8], 0.15)).toEqual({ snappedSec: 3.2, guideSec: null });

    let st = createEmptyNleProject();
    const bgm: NleMediaAsset = {
      id: "bgm-a",
      name: "bgm.mp3",
      sourcePath: "D:/audio/bgm.mp3",
      mediaType: "audio",
      durationSec: 20,
      hasAudio: true,
      thumbs: [],
      addedAt: 1,
    };
    st = appendAssetToState(st, bgm, "bgm");
    expect(st.bgmTrack).toHaveLength(1);
    expect(st.bgmTrack[0].duckOnSpeech).toBe(true);
  });

  it("roundtrips v2 NLE records and transparently upgrades legacy v1 autocut projects", async () => {
    const nle = createEmptyNleProject("混剪成品");
    nle.projectId = "vidp-1";
    nle.ratio = "9:16";
    nle.videoTrack = [makeClip({ id: "c1", sourceStart: 1, sourceEnd: 5 })];
    const rec = serializeNleProjectToVideoRecord(nle);
    expect(rec.kind).toBe("autocut");
    const hydrated = hydrateNleProjectFromVideoRecord(rec);
    expect(hydrated.ratio).toBe("9:16");
    expect(hydrated.videoTrack[0].sourceStart).toBe(1);

    // 兼容升级 v1 单视频工程
    const legacy = createEmptyAutoCutState();
    legacy.sourcePath = "D:/videos/old.mp4";
    legacy.segments = [{ id: "seg1", start: 0, end: 6, label: "旧片段" }];
    const upgraded = hydrateNleProjectFromVideoRecord({
      ...rec,
      autocutState: legacy,
    });
    expect(upgraded.videoTrack).toHaveLength(1);
    expect(upgraded.videoTrack[0].sourcePath).toBe("D:/videos/old.mp4");

    // AI 导演编排预览校验（含离线兜底与 LLM 路径）
    let st = createEmptyNleProject();
    st = appendAssetToState(st, {
      id: "a1",
      name: "clip1.mp4",
      sourcePath: "D:/clips/clip1.mp4",
      mediaType: "video",
      durationSec: 8,
      hasAudio: true,
      thumbs: [],
      addedAt: 1,
    });
    const fb = buildFallbackAiDirectorPlan("改 9:16 竖屏小红书风格", st, {
      source: "fallback",
      highlights: [
        {
          sourcePath: "D:/clips/clip1.mp4",
          inSec: 1,
          outSec: 4,
          label: "开场高光",
          score: 0.9,
          summary: "主体清晰",
        },
      ],
    });
    expect(fb.targetRatio).toBe("9:16");
    expect(fb.targetPreset).toBe("xhs");
    expect(fb.clips).toHaveLength(1);

    const llmPlan = await planAiDirectorAssembly("竖屏快节奏", st, async () =>
      JSON.stringify({
        summary: "精选高光 3.5 秒",
        ratio: "9:16",
        subtitlePreset: "douyin",
        clips: [{ sourcePath: "D:/clips/clip1.mp4", inSec: 2, outSec: 5.5, transitionAfter: "dissolve" }],
      }),
    );
    expect(llmPlan.usedFallback).toBe(false);
    expect(llmPlan.clips[0].sourceStart).toBe(2);
    expect(llmPlan.clips[0].sourceEnd).toBe(5.5);
  });

  it("supports V2 overlay track append, duration calculation, and undo snapshot restoration", () => {
    let st = createEmptyNleProject("画中画工程");
    let history = { past: [], future: [] } as ReturnType<typeof pushNleHistory>;
    history = pushNleHistory(history, st);
    st = appendAssetToState(
      st,
      {
        id: "sticker-1",
        name: "badge.png",
        sourcePath: "C:/cards/badge.png",
        mediaType: "image",
        durationSec: 4,
        hasAudio: false,
        thumbs: ["C:/cards/badge.png"],
        addedAt: 1,
      },
      "overlay",
    );
    expect(st.overlayTrack).toHaveLength(1);
    expect(st.overlayTrack[0].x).toBeCloseTo(0.72, 2);
    expect(computeTotalProjectDuration(st)).toBe(4);

    const restored = applyNleSnapshot(st, history.past[0]);
    expect(restored.overlayTrack).toHaveLength(0);
  });

  it("computes real-time transition overlap, audio fade gain, multi-track splits, J/L cut extraction, text overlays & cue word resync", () => {
    let st = createEmptyNleProject("高阶编辑测试");
    st.videoTrack = [
      makeClip({ id: "v1", sourceStart: 0, sourceEnd: 4, transitionAfter: "slide", transitionDuration: 1.0 }),
      makeClip({ id: "v2", sourceStart: 0, sourceEnd: 4, colorPreset: "warm_film" }),
    ];

    // Overlap spans [3.0, 4.0]; midpoint 3.5 should resolve activeSlot=v2 with progress=0.5 & outgoing=v1
    const frameAtOverlap = resolveCompositeFrameAt(st, 3.5);
    expect(frameAtOverlap.activeSlot?.clip.id).toBe("v2");
    expect(frameAtOverlap.transition?.kind).toBe("slide");
    expect(frameAtOverlap.transition?.outgoingSlot.clip.id).toBe("v1");
    expect(frameAtOverlap.transition?.progress).toBeCloseTo(0.5, 2);

    // Extract video original audio -> A1 + mute V1
    const extracted = extractAudioFromVideoClip(st, "v1");
    expect(extracted).not.toBeNull();
    st = extracted!;
    expect(st.videoTrack[0].volume).toBe(0);
    expect(st.voiceoverTrack).toHaveLength(1);
    expect(computeAudioEnvelopeGain({ ...st.voiceoverTrack[0], fadeIn: 1.0, fadeOut: 1.0 }, 0.5)).toBeCloseTo(0.5, 2);

    // Split A1 voiceover & duplicate
    const splitVo = splitAudioClipAtTimelineTime(st.voiceoverTrack, 2.0);
    expect(splitVo).toHaveLength(2);
    st.voiceoverTrack = splitVo!;
    const dupRes = duplicateSelectionInProject(st, { kind: "voiceover", id: splitVo![0].id });
    expect(dupRes).not.toBeNull();
    expect(dupRes!.nextState.voiceoverTrack).toHaveLength(3);

    // Add V2 text overlay & split it
    const txtOv = createTextOverlayClip("headline", 0.5, 3.0);
    st.overlayTrack = [txtOv];
    const splitOv = splitOverlayClipAtTimelineTime(st.overlayTrack, 2.0);
    expect(splitOv).toHaveLength(2);
    expect(splitOv![0].mediaType).toBe("text");

    // Edit T1 subtitle text -> resync word tokens & split cue
    const syncedCue = resyncSubtitleCueWords(
      { id: "sub1", start: 0, end: 4, text: "旧文案" },
      "新版标题AI高亮",
    );
    expect(syncedCue.words?.length).toBeGreaterThanOrEqual(5);
    expect(syncedCue.words?.map((w) => w.word).join("")).toBe("新版标题AI高亮");
    const splitSubs = splitSubtitleCueAtTimelineTime([syncedCue], 2.0);
    expect(splitSubs).toHaveLength(2);
    expect(splitSubs![0].text.length + splitSubs![1].text.length).toBe(syncedCue.text.length);
  });
});
