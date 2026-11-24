import type { CharacterCard } from "../../saios-api";

/**
 * 规范化 Unix 时间戳到毫秒，解决前端 draft savedAt（13 位毫秒）
 * 与后端 updatedAt（10 位秒）单位不一致导致的旧草稿永久覆盖新数据问题。
 */
export function normalizeEpochMs(ts?: number | null): number {
  if (!ts || !Number.isFinite(ts) || ts <= 0) return 0;
  return ts < 1_000_000_000_000 ? ts * 1000 : ts;
}

/** 仅当本地草稿时间晚于或等于服务端更新时间时，才恢复本地未保存草稿。 */
export function shouldRestoreCharacterDraft(
  draftSavedAtMs?: number | null,
  serverUpdatedAt?: number | null,
): boolean {
  const localMs = normalizeEpochMs(draftSavedAtMs);
  if (localMs <= 0) return false;
  const serverMs = normalizeEpochMs(serverUpdatedAt);
  return localMs >= serverMs;
}

/** 按实际音频 MIME 类型推导下载文件后缀，避免一律硬编码 .mp3。 */
export function audioExtensionFromMime(mime?: string | null): string {
  const m = (mime ?? "").toLowerCase();
  if (m.includes("wav") || m.includes("wave")) return "wav";
  if (m.includes("ogg") || m.includes("opus")) return "ogg";
  if (m.includes("flac")) return "flac";
  if (m.includes("aac") || m.includes("mp4") || m.includes("m4a")) return "m4a";
  if (m.includes("webm")) return "webm";
  return "mp3";
}

/** 按关键词与标签过滤角色卡列表。 */
export function filterCharacterCards(
  cards: CharacterCard[],
  query: string,
  tag: string,
): CharacterCard[] {
  const q = query.trim().toLowerCase();
  const t = tag.trim();
  return cards.filter((c) => {
    if (t && !(c.tags ?? []).includes(t)) return false;
    if (!q) return true;
    const hay = [
      c.name,
      c.role,
      c.archetype,
      c.personality,
      c.backstory,
      c.outfitNotes,
      c.stylePrompt,
      ...(c.tags ?? []),
    ]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();
    return hay.includes(q);
  });
}

/** 构建发往其他创作工作台的统一角色参考上下文。 */
export function buildCharacterPromptHint(card: CharacterCard): string {
  return [
    `${card.name}（${card.role}）`,
    card.archetype?.trim(),
    card.outfitNotes?.trim(),
    card.stylePrompt?.trim(),
  ]
    .filter(Boolean)
    .join("，");
}

export type CharacterAssetKind = "avatar" | "turnaround";

/**
 * 后台生图回填时只更新对应素材字段，保护等待期间用户修改的姓名、性格、服装与背景故事。
 */
export function mergeGeneratedCharacterAsset(
  latestCard: CharacterCard,
  kind: CharacterAssetKind,
  resultPath: string,
): CharacterCard {
  if (kind === "turnaround") {
    return { ...latestCard, turnaroundPath: resultPath };
  }
  return { ...latestCard, avatarPath: resultPath };
}

/** 核验服务端落盘并读回的角色卡确实写入了目标素材路径，杜绝吞异常后误报「已绑定」。 */
export function verifyAssetBoundOnCard(
  savedCard: CharacterCard | null | undefined,
  kind: CharacterAssetKind,
  expectedPath: string,
): boolean {
  if (!savedCard || !expectedPath.trim()) return false;
  const actual = kind === "turnaround" ? savedCard.turnaroundPath : savedCard.avatarPath;
  return (actual ?? "").trim() === expectedPath.trim();
}

/** 后台任务落定保存时尊重用户当前选择：若用户已切到角色 B，绝不把界面拉回角色 A。 */
export function resolveSelectionAfterSave(
  savedId: string,
  currentSelectedId: string,
  allIds: string[],
  preserveSelection: boolean,
): string {
  if (preserveSelection && currentSelectedId && allIds.includes(currentSelectedId)) {
    return currentSelectedId;
  }
  if (savedId && allIds.includes(savedId)) {
    return savedId;
  }
  return allIds[0] ?? "";
}
