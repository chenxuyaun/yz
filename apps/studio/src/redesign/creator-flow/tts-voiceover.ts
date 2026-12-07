import { writeBytes } from "../../lib/api";
import { inTauri } from "../../lib/api-base";
import { getAppInfo } from "../../lib/api-jobs";
import { voiceAudioUrl, voiceSpeak } from "../../lib/api-voice";
import type { CreatorShotPlan } from "./script-planner";

export interface SynthesizedVoiceoverResult {
  savedPath: string | null;
  previewUrl: string;
  durationSec: number;
  scriptText: string;
  pacedDurations: number[];
}

/**
 * 把各镜口播字幕拼成自然连贯的朗读稿（去掉高亮括号【】，用句号做自然停顿）。
 */
export function buildNarrationScript(shots: CreatorShotPlan[]): string {
  return shots
    .map((shot) => shot.caption.replace(/[【】]/g, "").trim())
    .filter(Boolean)
    .map((line) => (/[。！？!?…]$/.test(line) ? line : `${line}。`))
    .join(" ");
}

/**
 * 按口播总时长与各镜字数权重自动分配每镜秒数（钳制在 1.8–9.0s，支持 30-60s 长口播），
 * 消除「字念完了画面还干停着」的 PPT 感。
 */
export function computePacedShotDurations(
  shots: CreatorShotPlan[],
  totalAudioDurationSec: number,
): number[] {
  if (shots.length === 0) return [];
  const safeTotal = Number.isFinite(totalAudioDurationSec) && totalAudioDurationSec > 1.0
    ? totalAudioDurationSec
    : shots.reduce((sum, s) => sum + s.durationSec, 0);

  const weights = shots.map((shot) => {
    const cleanLen = shot.caption.replace(/[【】\s，。！？,.!?]/g, "").length;
    return Math.max(4, cleanLen);
  });
  const totalWeight = weights.reduce((a, b) => a + b, 0);

  return weights.map((w) => {
    const raw = (w / totalWeight) * safeTotal;
    const clamped = Math.min(9.0, Math.max(1.8, raw));
    return Math.round(clamped * 10) / 10;
  });
}

function base64ToUint8Array(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function extFromMime(mime: string): string {
  const lower = mime.toLowerCase();
  if (lower.includes("wav")) return "wav";
  if (lower.includes("ogg")) return "ogg";
  if (lower.includes("aac") || lower.includes("m4a")) return "m4a";
  return "mp3";
}

function measureAudioDuration(audioUrl: string, fallbackSec: number, timeoutMs = 2500): Promise<number> {
  return new Promise((resolve) => {
    if (typeof Audio === "undefined") {
      resolve(fallbackSec);
      return;
    }
    const audio = new Audio();
    audio.preload = "metadata";
    let settled = false;
    const timer = window.setTimeout(() => done(fallbackSec), timeoutMs);
    const done = (val: number) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      audio.onloadedmetadata = null;
      audio.ondurationchange = null;
      audio.onerror = null;
      resolve(Number.isFinite(val) && val > 0.5 ? val : fallbackSec);
    };
    audio.onloadedmetadata = () => done(audio.duration);
    audio.ondurationchange = () => {
      if (Number.isFinite(audio.duration) && audio.duration > 0.5) done(audio.duration);
    };
    audio.onerror = () => done(fallbackSec);
    audio.src = audioUrl;
    try {
      audio.load();
    } catch {
      // ignore
    }
  });
}

/**
 * 调用云章已配置的语音模型（voice.rs）一键合成口播配音，落盘并返回自动对时后的分镜时长。
 */
export async function synthesizeCreatorVoiceover(
  shots: CreatorShotPlan[],
  voice?: string,
): Promise<SynthesizedVoiceoverResult> {
  const scriptText = buildNarrationScript(shots);
  if (!scriptText) {
    throw new Error("分镜字幕为空，无法生成口播配音");
  }
  if (!inTauri) {
    throw new Error("一键口播配音需要在云章桌面版中运行（并先在「设置 → 模型中心」配置语音服务）");
  }

  const audio = await voiceSpeak(scriptText, voice);
  if (!audio) {
    throw new Error("语音服务未返回音频，请检查「设置 → 模型中心」语音服务配置");
  }

  const rawBytes = base64ToUint8Array(audio.base64);
  const previewUrl =
    typeof URL !== "undefined" && typeof Blob !== "undefined"
      ? URL.createObjectURL(new Blob([new Uint8Array(rawBytes)], { type: audio.mime || "audio/mpeg" }))
      : voiceAudioUrl(audio);
  const estimatedFallback = Math.max(4, scriptText.length / 4.2);
  const durationSec = await measureAudioDuration(previewUrl, estimatedFallback);
  const pacedDurations = computePacedShotDurations(shots, durationSec);

  const info = await getAppInfo();
  const root = info?.dataDir ?? "云章";
  const ext = extFromMime(audio.mime);
  const target = `${root}\\videos\\vo-${Date.now()}.${ext}`;
  await writeBytes(target, rawBytes);

  return {
    savedPath: target,
    previewUrl,
    durationSec,
    scriptText,
    pacedDurations,
  };
}
