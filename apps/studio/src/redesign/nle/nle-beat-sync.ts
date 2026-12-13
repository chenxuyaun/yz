/**
 * 音频鼓点（Beat Peak）检测与多轨时间线自动卡点引擎：
 * 基于 Rust `nle_extract_audio_peaks` 提取的归一化包络（0.08..1.0），
 * 结合局部滑窗平均能量自适应阈值筛选重音脉冲点，将 V1 镜头时长、转场与 V2 花字起始点吸附到鼓点上。
 */
import type { NleShotSegment } from "./nle-api";
import { computeV1TimelineLayout, makeNleId } from "./nle-engine";
import type { NleAudioClip, NleProjectState, NleTransitionKind, NleVideoClip } from "./nle-types";

const ROUND2 = (v: number) => Math.round(v * 100) / 100;

export type BeatEnergyLevel = "calm" | "medium" | "intense";

export interface EnergyBeatWindow {
  start: number;
  end: number;
  durationSec: number;
  energy: BeatEnergyLevel;
  transitionAfter: NleTransitionKind;
  transitionDuration: number;
}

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

function computeMedian(values: readonly number[]): number {
  if (values.length === 0) return 0.3;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0.3;
}

/**
 * 结合音频包络能量把孤立鼓点整理为呼吸感节奏窗：
 * - 平缓抒情段合并过密节拍（2.2–4.2s），优先干净硬切/微叠化，告别机械全片白闪；
 * - 强鼓点波峰切分为高能快剪窗，仅在真实能量跃升点触发短 flash / zoom。
 */
export function buildEnergyAwareBeatWindows(
  peaks: readonly number[],
  durationSec: number,
  beats: readonly number[],
  options?: { fastCutFlash?: boolean },
): EnergyBeatWindow[] {
  const validBeats = Array.from(new Set(beats.filter((b) => Number.isFinite(b) && b > 0.25 && b < durationSec - 0.2)))
    .sort((a, b) => a - b);
  const rawBounds = [0, ...validBeats, ROUND2(Math.max(1.2, durationSec))];
  const median = Math.max(0.12, computeMedian(peaks));
  const fastCutFlash = options?.fastCutFlash ?? true;

  const sampleWindowEnergy = (t0: number, t1: number): { avg: number; peakAtStart: number } => {
    if (!peaks.length || durationSec <= 0) return { avg: 0.35, peakAtStart: 0.35 };
    const span = Math.max(0.5, durationSec);
    const wrapT0 = ((t0 % span) + span) % span;
    const wrapT1 = t1 <= span ? t1 : ((t1 % span) + span) % span;
    const i0 = Math.max(0, Math.min(peaks.length - 1, Math.floor((wrapT0 / span) * (peaks.length - 1))));
    const i1 = Math.max(i0, Math.min(peaks.length - 1, Math.ceil(((wrapT1 >= wrapT0 ? wrapT1 : span) / span) * (peaks.length - 1))));
    let sum = 0;
    for (let i = i0; i <= i1; i++) sum += peaks[i] ?? 0;
    const avg = sum / Math.max(1, i1 - i0 + 1);
    const boundaryIdx = Math.max(0, Math.min(peaks.length - 1, Math.round((wrapT1 / span) * (peaks.length - 1))));
    const peakAtStart = Math.max(
      peaks[Math.max(0, boundaryIdx - 1)] ?? 0,
      peaks[boundaryIdx] ?? 0,
      peaks[Math.min(peaks.length - 1, boundaryIdx + 1)] ?? 0,
    );
    return { avg, peakAtStart };
  };

  // 先在平缓段适当合并过短间隔（< 2.0s），保留高能鼓点快切
  const mergedBounds: number[] = [0];
  for (let i = 1; i < rawBounds.length; i++) {
    const prevT = mergedBounds[mergedBounds.length - 1] ?? 0;
    const candT = rawBounds[i]!;
    const span = candT - prevT;
    const isLast = i === rawBounds.length - 1;
    if (span < 0.65 && !isLast) continue;
    const { avg, peakAtStart } = sampleWindowEnergy(prevT, candT);
    const isIntense = peakAtStart >= median * 1.45 || avg >= median * 1.25;
    if (!isLast && !isIntense && span < 2.1 && (rawBounds[i + 1] ?? candT) - prevT <= 4.2) {
      continue;
    }
    if (isLast && span < 0.8 && mergedBounds.length > 1) {
      mergedBounds[mergedBounds.length - 1] = candT;
    } else {
      mergedBounds.push(candT);
    }
  }

  const windows: EnergyBeatWindow[] = [];
  for (let i = 0; i < mergedBounds.length - 1; i++) {
    const start = ROUND2(mergedBounds[i]!);
    const end = ROUND2(mergedBounds[i + 1]!);
    const dur = ROUND2(Math.max(0.65, end - start));
    const { avg, peakAtStart } = sampleWindowEnergy(start, end);
    const energy: BeatEnergyLevel =
      peakAtStart >= median * 1.45 || avg >= median * 1.25
        ? "intense"
        : avg >= median * 0.95
          ? "medium"
          : "calm";

    const isLast = i === mergedBounds.length - 2;
    let transitionAfter: NleTransitionKind = "none";
    let transitionDuration = 0;
    if (!isLast && fastCutFlash) {
      if (energy === "intense" && peakAtStart >= median * 1.5) {
        transitionAfter = i % 2 === 0 ? "flash" : "zoom";
        transitionDuration = 0.18;
      } else if (energy === "calm" && dur >= 2.4 && i % 3 === 2) {
        transitionAfter = "dissolve";
        transitionDuration = 0.24;
      }
    }
    windows.push({
      start,
      end,
      durationSec: dur,
      energy,
      transitionAfter,
      transitionDuration,
    });
  }
  return windows;
}

function remapTracksToNewV1Slots(
  state: NleProjectState,
  oldSlots: ReturnType<typeof computeV1TimelineLayout>["slots"],
  nextVideoTrack: NleVideoClip[],
): { nextVideoTrack: NleVideoClip[]; nextOverlays: NleProjectState["overlayTrack"]; nextSubtitles: NleProjectState["subtitleTrack"]; totalDurationSec: number } {
  const newLayout = computeV1TimelineLayout(nextVideoTrack);
  const newSlots = newLayout.slots;
  const totalDurationSec = newLayout.totalDurationSec;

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
    const clampedIdx = Math.max(0, Math.min(oldSlots.length - 1, slotIdx));
    const oldSlot = oldSlots[clampedIdx]!;
    const mappedSlotIdx = Math.min(newSlots.length - 1, Math.round((clampedIdx / Math.max(1, oldSlots.length - 1)) * Math.max(0, newSlots.length - 1)));
    const newSlot = newSlots[mappedSlotIdx]!;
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

  const nextOverlays = (state.overlayTrack ?? []).map((ov) => {
    const mapped = remapIntervalToSlots(ov.timelineStart, ov.timelineStart + ov.durationSec);
    return {
      ...ov,
      timelineStart: mapped.start,
      durationSec: ROUND2(Math.max(0.45, mapped.end - mapped.start)),
    };
  });

  const nextSubtitles = (state.subtitleTrack ?? []).map((sub) => {
    const mapped = remapIntervalToSlots(sub.start, sub.end);
    return {
      ...sub,
      start: mapped.start,
      end: ROUND2(Math.max(mapped.start + 0.45, mapped.end)),
    };
  });

  return { nextVideoTrack, nextOverlays, nextSubtitles, totalDurationSec };
}

export interface EnergyArcSegment {
  startSec: number;
  endSec: number;
  level: BeatEnergyLevel;
  normalized: number;
}

/**
 * 将音频波形包络聚合为时间线顶部「能量热力弧（Energy Arc）」分段，区分抒情(calm)/中速(medium)/高燃(intense)段落。
 */
export function computeEnergyArcSegments(
  peaks: readonly number[],
  durationSec: number,
  segmentCount = 24,
): EnergyArcSegment[] {
  if (!Array.isArray(peaks) || peaks.length < 4 || !Number.isFinite(durationSec) || durationSec <= 0.3) {
    return [];
  }
  const bins = Math.max(4, Math.min(48, Math.round(segmentCount), peaks.length));
  const med = computeMedian(peaks);
  const calmThresh = Math.max(0.22, med * 0.88);
  const intenseThresh = Math.max(0.45, med * 1.24);
  const segDur = durationSec / bins;
  const segments: EnergyArcSegment[] = [];

  for (let b = 0; b < bins; b++) {
    const startIdx = Math.floor((b / bins) * peaks.length);
    const endIdx = Math.max(startIdx + 1, Math.floor(((b + 1) / bins) * peaks.length));
    let sum = 0;
    let peak = 0;
    for (let i = startIdx; i < endIdx; i++) {
      const v = peaks[i] ?? 0;
      sum += v;
      if (v > peak) peak = v;
    }
    const avg = sum / Math.max(1, endIdx - startIdx);
    const score = avg * 0.65 + peak * 0.35;
    const level: BeatEnergyLevel =
      score >= intenseThresh ? "intense" : score <= calmThresh ? "calm" : "medium";
    segments.push({
      startSec: ROUND2(b * segDur),
      endSec: ROUND2((b + 1) * segDur),
      level,
      normalized: ROUND2(Math.min(1, Math.max(0.08, score))),
    });
  }
  return segments;
}

/**
 * 基于 FFmpeg 自然镜边界与评分结果，为每个音乐能量窗口挑选不跨原片内切点的连续片段，彻底消除生硬重切与盲剪抽搐。
 */
export function composeSmartMashupFromShots(
  state: NleProjectState,
  shots: readonly NleShotSegment[],
  beats: readonly number[],
  peaks: readonly number[] = [],
  options?: {
    fastCutFlash?: boolean;
    pinnedKeys?: ReadonlySet<string>;
    excludedKeys?: ReadonlySet<string>;
  },
): { nextState: NleProjectState; snappedClips: number; snappedOverlays: number; snappedSubtitles: number } {
  const leadAudio = state.bgmTrack[0] ?? state.voiceoverTrack[0];
  const audioSpan = leadAudio
    ? Math.max(4, leadAudio.sourceEnd - leadAudio.sourceStart)
    : Math.max(8, computeV1TimelineLayout(state.videoTrack).totalDurationSec);

  const windows = buildEnergyAwareBeatWindows(
    peaks.length >= 4 ? peaks : leadAudio?.waveformPeaks ?? [],
    Math.min(audioSpan, 48),
    beats,
    options,
  );
  if (windows.length === 0 || shots.length === 0) {
    return snapV1AndOverlaysToBeats(state, beats, options);
  }

  const oldLayout = computeV1TimelineLayout(state.videoTrack);
  const templateByPath = new Map<string, NleVideoClip>();
  for (const clip of state.videoTrack) {
    if (!templateByPath.has(clip.sourcePath)) templateByPath.set(clip.sourcePath, clip);
  }

  const keyOf = (s: Pick<NleShotSegment, "sourcePath" | "inSec">) =>
    `${s.sourcePath}#${s.inSec.toFixed(2)}`;
  const activeShots = options?.excludedKeys?.size
    ? shots.filter((s) => !options.excludedKeys!.has(keyOf(s)))
    : shots;
  const candidateShots = activeShots.length > 0 ? activeShots : shots;
  const healthyShots = candidateShots.filter((s) => s.score >= 0.35 && s.outSec > s.inSec + 0.45);
  const pool = healthyShots.length > 0 ? healthyShots : candidateShots;
  const usedCounts = new Map<number, number>();
  let lastSourcePath = "";
  const nextVideoTrack: NleVideoClip[] = [];

  for (let wi = 0; wi < windows.length && nextVideoTrack.length < 22; wi++) {
    const win = windows[wi]!;
    let bestIdx = 0;
    let bestScore = -Infinity;
    for (let si = 0; si < pool.length; si++) {
      const sh = pool[si]!;
      const used = usedCounts.get(si) ?? 0;
      const pinBoost = options?.pinnedKeys?.has(keyOf(sh)) ? 2.0 : 0;
      const energyBonus = sh.energy === win.energy ? 0.42 : 0;
      const spanBonus = sh.durationSec >= win.durationSec * 0.85 ? 0.35 : -0.25;
      const repeatPenalty = used * 1.45;
      const sameFilePenalty = pool.length > 1 && sh.sourcePath === lastSourcePath ? 0.65 : 0;
      const s = sh.score * 2.0 + pinBoost + energyBonus + spanBonus - repeatPenalty - sameFilePenalty;
      if (s > bestScore) {
        bestScore = s;
        bestIdx = si;
      }
    }

    const picked = pool[bestIdx]!;
    usedCounts.set(bestIdx, (usedCounts.get(bestIdx) ?? 0) + 1);
    lastSourcePath = picked.sourcePath;

    const tmpl = templateByPath.get(picked.sourcePath);
    const isImage = tmpl?.mediaType === "image" || /\.(png|jpe?g|webp)$/i.test(picked.sourcePath);

    // 严格在单个自然镜 [inSec, outSec] 内部截取（避开首尾 2 帧原片切点毛刺），绝不跨内切点！
    const pad = picked.durationSec > 1.0 ? 0.08 : 0.02;
    const safeIn = ROUND2(picked.inSec + pad);
    const safeOut = ROUND2(Math.max(safeIn + 0.55, picked.outSec - pad));
    const safeSpan = ROUND2(safeOut - safeIn);

    let clipIn = safeIn;
    let clipOut = safeOut;
    let speed = 1.0;

    if (isImage) {
      clipIn = 0;
      clipOut = win.durationSec;
    } else if (safeSpan >= win.durationSec) {
      // 镜头够长：取中段稳定区间精准贴合鼓点窗口
      const center = safeIn + safeSpan * 0.5;
      clipIn = ROUND2(Math.max(safeIn, center - win.durationSec * 0.5));
      clipOut = ROUND2(Math.min(safeOut, clipIn + win.durationSec));
    } else {
      // 自然镜略短于节拍窗：温和降速（0.76x~1.0x）顺滑填满，绝不越界
      speed = ROUND2(Math.max(0.76, Math.min(1.0, safeSpan / win.durationSec)));
      clipIn = safeIn;
      clipOut = safeOut;
    }

    const isLast = wi === windows.length - 1 || nextVideoTrack.length === 21;
    nextVideoTrack.push({
      id: makeNleId("v1"),
      assetId: tmpl?.assetId ?? makeNleId("asset"),
      sourcePath: picked.sourcePath,
      mediaType: isImage ? "image" : "video",
      label: picked.label,
      sourceStart: clipIn,
      sourceEnd: clipOut,
      sourceDuration: tmpl?.sourceDuration ?? Math.max(clipOut, picked.outSec),
      speed,
      volume: tmpl?.volume ?? 0,
      fit: tmpl?.fit ?? "cover",
      motionPreset: isImage ? (wi % 2 === 0 ? "zoom_in" : "zoom_out") : tmpl?.motionPreset,
      colorPreset: tmpl?.colorPreset ?? "warm_film",
      brightness: tmpl?.brightness ?? 0,
      contrast: tmpl?.contrast ?? 1,
      saturation: tmpl?.saturation ?? 1.06,
      transitionAfter: isLast ? "none" : win.transitionAfter,
      transitionDuration: isLast ? 0 : win.transitionDuration,
      hasAudio: tmpl?.hasAudio ?? false,
      thumbs: picked.thumbPath ? [picked.thumbPath] : tmpl?.thumbs ?? [],
    });
  }

  const mapped = remapTracksToNewV1Slots(state, oldLayout.slots, nextVideoTrack);
  return {
    nextState: {
      ...state,
      videoTrack: mapped.nextVideoTrack,
      overlayTrack: mapped.nextOverlays,
      subtitleTrack: mapped.nextSubtitles,
    },
    snappedClips: mapped.nextVideoTrack.length,
    snappedOverlays: mapped.nextOverlays.length,
    snappedSubtitles: mapped.nextSubtitles.length,
  };
}

/**
 * 按检测到的一组鼓点时间戳自动卡点重排 V1 镜头时长、能量自适应转场，并按原始区间同步重排 V2 花字与 T1 字幕起止时间。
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

  const oldLayout = computeV1TimelineLayout(state.videoTrack);
  const leadAudio = state.bgmTrack[0] ?? state.voiceoverTrack[0];
  const peaks = leadAudio?.waveformPeaks ?? [];
  const peaksSpan = leadAudio
    ? Math.max(1.2, leadAudio.sourceEnd - leadAudio.sourceStart)
    : Math.max(oldLayout.totalDurationSec, (validBeats[validBeats.length - 1] ?? 0) + 1.8);
  const windows = buildEnergyAwareBeatWindows(peaks, peaksSpan, validBeats, options);

  let sourceTrack = state.videoTrack;
  if (
    state.videoTrack.length === 1 &&
    state.videoTrack[0].mediaType === "video" &&
    oldLayout.totalDurationSec > 2.8 &&
    windows.length >= 2
  ) {
    const only = state.videoTrack[0];
    const speed = Math.min(2, Math.max(0.5, only.speed || 1));
    const slices: NleVideoClip[] = [];
    let cursorSrc = only.sourceStart;
    for (let wi = 0; wi < windows.length; wi++) {
      const segDur = windows[wi]!.durationSec;
      const rawNeed = ROUND2(segDur * speed);
      if (cursorSrc + 0.5 > only.sourceEnd) break;
      const segEnd = ROUND2(Math.min(only.sourceEnd, cursorSrc + rawNeed));
      slices.push({
        ...only,
        id: wi === 0 ? only.id : `${only.id}-beat-${wi}`,
        label: `${only.label} #${wi + 1}`,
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

  let snappedClips = 0;
  const nextVideoTrack = sourceTrack.map((clip, idx) => {
    const win = windows[idx % Math.max(1, windows.length)];
    const targetEffectiveDur = win?.durationSec ?? 1.8;

    const speed = clip.mediaType === "image" ? 1 : Math.min(2, Math.max(0.5, clip.speed || 1));
    const maxSpan =
      clip.mediaType === "image"
        ? Math.max(targetEffectiveDur, clip.sourceDuration)
        : Math.max(0.55, (clip.sourceDuration || clip.sourceEnd) - clip.sourceStart);
    const clampedRawSpan = ROUND2(Math.min(maxSpan, targetEffectiveDur * speed));
    const nextEnd = ROUND2(clip.sourceStart + Math.max(0.5, clampedRawSpan));

    snappedClips += 1;
    const isLast = idx === sourceTrack.length - 1;
    const transitionAfter = isLast ? ("none" as const) : (win?.transitionAfter ?? ("none" as const));
    const transitionDuration = isLast ? 0 : (win?.transitionDuration ?? 0);

    return {
      ...clip,
      sourceEnd: nextEnd,
      sourceDuration:
        clip.mediaType === "image" ? Math.max(nextEnd, clip.sourceDuration) : clip.sourceDuration,
      transitionAfter,
      transitionDuration,
    };
  });

  const mapped = remapTracksToNewV1Slots(state, oldLayout.slots, nextVideoTrack);
  return {
    nextState: {
      ...state,
      videoTrack: mapped.nextVideoTrack,
      overlayTrack: mapped.nextOverlays,
      subtitleTrack: mapped.nextSubtitles,
    },
    snappedClips,
    snappedOverlays: mapped.nextOverlays.length,
    snappedSubtitles: mapped.nextSubtitles.length,
  };
}
