/**
 * 音频鼓点（Beat Peak）检测与多轨时间线自动卡点引擎：
 * 基于 Rust `nle_extract_audio_peaks` 提取的归一化包络（0.08..1.0），
 * 结合局部滑窗平均能量自适应阈值筛选重音脉冲点，将 V1 镜头时长、转场与 V2 花字起始点吸附到鼓点上。
 */
import { computeV1TimelineLayout } from "./nle-engine";
import type { NleAudioClip, NleProjectState } from "./nle-types";

const ROUND2 = (v: number) => Math.round(v * 100) / 100;

/**
 * 从归一化波形振幅包络中识别显著重音鼓点时间戳（单位：秒）。
 */
export function detectBeatTimestampsFromPeaks(
  peaks: readonly number[],
  durationSec: number,
  options?: { minGapSec?: number; sensitivity?: number; maxBeats?: number },
): number[] {
  if (!Array.isArray(peaks) || peaks.length < 4 || !Number.isFinite(durationSec) || durationSec <= 0.3) {
    return [];
  }
  const minGapSec = Math.max(0.25, options?.minGapSec ?? 0.55);
  const sensitivity = Math.max(1.05, options?.sensitivity ?? 1.18);
  const maxBeats = Math.max(4, options?.maxBeats ?? 96);
  const len = peaks.length;
  const radius = Math.max(2, Math.floor(len / 32));

  const beats: number[] = [];
  let lastBeat = -minGapSec;

  for (let i = 1; i < len - 1; i++) {
    const cur = peaks[i];
    if (cur < peaks[i - 1] || cur <= peaks[i + 1]) continue;

    let sum = 0;
    let cnt = 0;
    for (let j = Math.max(0, i - radius); j <= Math.min(len - 1, i + radius); j++) {
      sum += peaks[j];
      cnt += 1;
    }
    const localAvg = cnt > 0 ? sum / cnt : cur;
    if (cur < Math.max(0.22, localAvg * sensitivity)) continue;

    const t = ROUND2((i / (len - 1)) * durationSec);
    if (t < 0.25 || t - lastBeat < minGapSec) continue;
    beats.push(t);
    lastBeat = t;
    if (beats.length >= maxBeats) break;
  }

  // 若音频本身平缓（例如舒缓钢琴垫乐），按均衡节拍切出稳态卡点标记
  if (beats.length < 2) {
    const step = Math.max(0.8, Math.min(2.6, durationSec / 8));
    const even: number[] = [];
    for (let t = step; t < durationSec - 0.25 && even.length < maxBeats; t += step) {
      even.push(ROUND2(t));
    }
    return even;
  }

  return beats;
}

/**
 * 读取主配乐（优先 A2 BGM，其次 A1 口播）在时间线坐标系下的鼓点位置。
 */
export function resolveProjectBeatMarkers(
  state: NleProjectState,
  minGapSec = 0.55,
): number[] {
  const leadAudio: NleAudioClip | undefined = state.bgmTrack[0] ?? state.voiceoverTrack[0];
  if (!leadAudio || !leadAudio.waveformPeaks || leadAudio.waveformPeaks.length < 4) {
    return [];
  }
  const clipSpan = Math.max(0.5, leadAudio.sourceEnd - leadAudio.sourceStart);
  const localBeats = detectBeatTimestampsFromPeaks(leadAudio.waveformPeaks, clipSpan, {
    minGapSec,
  });
  return localBeats.map((b) => ROUND2(leadAudio.timelineStart + b));
}

/**
 * 按检测到的一组鼓点时间戳自动卡点重排 V1 镜头时长、快剪转场，并按原始区间同步重排 V2 花字与 T1 字幕起止时间。
 * 当 V1 仅有 1 条长视频且跨多个鼓点时，自动沿鼓点切分为多段快剪镜头。
 */
export function snapV1AndOverlaysToBeats(
  state: NleProjectState,
  beats: readonly number[],
  options?: { fastCutFlash?: boolean },
): { nextState: NleProjectState; snappedClips: number; snappedOverlays: number; snappedSubtitles: number } {
  const validBeats = Array.from(new Set(beats.filter((b) => Number.isFinite(b) && b > 0.2))).sort(
    (a, b) => a - b,
  );
  if (validBeats.length === 0 || state.videoTrack.length === 0) {
    return { nextState: state, snappedClips: 0, snappedOverlays: 0, snappedSubtitles: 0 };
  }

  const fastCutFlash = options?.fastCutFlash ?? true;
  const oldLayout = computeV1TimelineLayout(state.videoTrack);
  const oldSlots = oldLayout.slots;
  const boundaries = [0, ...validBeats];
  let snappedClips = 0;

  // 若 V1 只有 1 条长视频，按鼓点自动切分成多段卡点快闪镜头
  let sourceTrack = state.videoTrack;
  if (
    state.videoTrack.length === 1 &&
    state.videoTrack[0].mediaType === "video" &&
    oldLayout.totalDurationSec > 2.8 &&
    validBeats.length >= 2
  ) {
    const only = state.videoTrack[0];
    const speed = Math.min(2, Math.max(0.5, only.speed || 1));
    const slices: typeof state.videoTrack = [];
    let cursorSrc = only.sourceStart;
    for (let bi = 0; bi < boundaries.length - 1; bi++) {
      const segDur = Math.max(0.55, Math.min(6.0, boundaries[bi + 1] - boundaries[bi]));
      const rawNeed = ROUND2(segDur * speed);
      if (cursorSrc + 0.5 > only.sourceEnd) break;
      const segEnd = ROUND2(Math.min(only.sourceEnd, cursorSrc + rawNeed));
      slices.push({
        ...only,
        id: bi === 0 ? only.id : `${only.id}-beat-${bi}`,
        label: `${only.label} #${bi + 1}`,
        sourceStart: ROUND2(cursorSrc),
        sourceEnd: segEnd,
      });
      cursorSrc = segEnd;
      if (slices.length >= 24) break;
    }
    if (slices.length >= 2) {
      sourceTrack = slices;
    }
  }

  const nextVideoTrack = sourceTrack.map((clip, idx) => {
    const startBoundary = boundaries[idx % Math.max(1, boundaries.length - 1)] ?? idx * 1.8;
    const nextBoundary =
      boundaries[(idx % Math.max(1, boundaries.length - 1)) + 1] ?? startBoundary + 1.8;
    const targetEffectiveDur = Math.max(0.55, Math.min(6.0, nextBoundary - startBoundary));

    const speed = clip.mediaType === "image" ? 1 : Math.min(2, Math.max(0.5, clip.speed || 1));
    const maxSpan =
      clip.mediaType === "image"
        ? Math.max(targetEffectiveDur, clip.sourceDuration)
        : Math.max(0.55, (clip.sourceDuration || clip.sourceEnd) - clip.sourceStart);
    const clampedRawSpan = ROUND2(Math.min(maxSpan, targetEffectiveDur * speed));
    const nextEnd = ROUND2(clip.sourceStart + Math.max(0.5, clampedRawSpan));

    snappedClips += 1;
    const transitionAfter =
      idx === sourceTrack.length - 1
        ? ("none" as const)
        : fastCutFlash
          ? idx % 2 === 0
            ? ("flash" as const)
            : ("zoom" as const)
          : clip.transitionAfter;

    return {
      ...clip,
      sourceEnd: nextEnd,
      sourceDuration:
        clip.mediaType === "image" ? Math.max(nextEnd, clip.sourceDuration) : clip.sourceDuration,
      transitionAfter,
      transitionDuration: transitionAfter === "none" ? 0 : 0.28,
    };
  });

  const newLayout = computeV1TimelineLayout(nextVideoTrack);
  const newSlots = newLayout.slots;
  const totalDurationSec = newLayout.totalDurationSec;

  // 将原时间线区间 [start, end] 映射到新的对应 V1 镜头区间，避免多花字按数组下标错位或 T1 字幕脱节
  const remapIntervalToSlots = (origStart: number, origEnd: number): { start: number; end: number } => {
    if (oldSlots.length === 0 || newSlots.length === 0) {
      return { start: origStart, end: origEnd };
    }
    const mid = (origStart + origEnd) / 2;
    let slotIdx = oldSlots.findIndex((s) => mid >= s.timelineStart - 0.05 && mid <= s.timelineEnd + 0.05);
    if (slotIdx < 0) {
      let bestDist = Infinity;
      oldSlots.forEach((s, i) => {
        const sMid = (s.timelineStart + s.timelineEnd) / 2;
        const d = Math.abs(mid - sMid);
        if (d < bestDist) {
          bestDist = d;
          slotIdx = i;
        }
      });
    }
    const oldSlot = oldSlots[Math.max(0, Math.min(oldSlots.length - 1, slotIdx))];
    const newSlot = newSlots[Math.max(0, Math.min(newSlots.length - 1, slotIdx))];
    const oldSpan = Math.max(0.2, oldSlot.effectiveDuration);
    const newSpan = Math.max(0.4, newSlot.effectiveDuration);
    const relOffset = Math.max(0, Math.min(0.85, (origStart - oldSlot.timelineStart) / oldSpan));
    const mappedStart = relOffset <= 0.16 ? newSlot.timelineStart : ROUND2(newSlot.timelineStart + relOffset * newSpan);
    const origDur = Math.max(0.4, origEnd - origStart);
    const mappedDur = Math.max(0.45, Math.min(newSlot.timelineEnd - mappedStart, (origDur / oldSpan) * newSpan));
    return {
      start: ROUND2(Math.max(0, mappedStart)),
      end: ROUND2(Math.min(totalDurationSec, mappedStart + mappedDur)),
    };
  };

  let snappedOverlays = 0;
  const nextOverlays = (state.overlayTrack ?? []).map((ov) => {
    const mapped = remapIntervalToSlots(ov.timelineStart, ov.timelineStart + ov.durationSec);
    snappedOverlays += 1;
    return {
      ...ov,
      timelineStart: mapped.start,
      durationSec: ROUND2(Math.max(0.45, mapped.end - mapped.start)),
    };
  });

  let snappedSubtitles = 0;
  const nextSubtitles = (state.subtitleTrack ?? []).map((sub) => {
    const mapped = remapIntervalToSlots(sub.start, sub.end);
    snappedSubtitles += 1;
    return {
      ...sub,
      start: mapped.start,
      end: ROUND2(Math.max(mapped.start + 0.45, mapped.end)),
    };
  });

  return {
    nextState: {
      ...state,
      videoTrack: nextVideoTrack,
      overlayTrack: nextOverlays,
      subtitleTrack: nextSubtitles,
    },
    snappedClips,
    snappedOverlays,
    snappedSubtitles,
  };
}
