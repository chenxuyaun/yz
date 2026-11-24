export type NovelWorkspaceMode = "planner" | "canon" | "studio" | "workflow";
export type NovelEditorLayoutMode = "standard" | "compact" | "zen";
export type NovelRightTab = "assist" | "critic" | "canon";
export type NovelChapterStatus = "draft" | "review" | "canon";
export type NovelLoopStepStatus = "idle" | "running" | "done" | "error";
export type NovelDepthMode = "light" | "standard" | "pro";
export type NovelCanonConfidence = "fact" | "inferred" | "unknown";
export type NovelCanonRecordStatus = "pending" | "confirmed" | "deprecated";
export type NovelCriticSeverity = "critical" | "logic_risk" | "style_tip" | "author_judgment";
export type NovelWorkflowLifecycle =
  | "idle"
  | "running"
  | "paused"
  | "waiting_review"
  | "completed"
  | "cancelled"
  | "failed";

export interface NovelTaskCheckpoint {
  taskId: string;
  lifecycle: NovelWorkflowLifecycle;
  chapterId: string;
  chapterVersion: number;
  currentStep: number;
  draftText: string;
  criticNote: string;
  usedSources: string[];
  errorMessage?: string;
}

export interface NovelPlannedChapter {
  title: string;
  pov?: string;
  outline: string;
  sceneBeats?: string[];
}

export interface NovelPlannedVolume {
  volume: string;
  arcGoal?: string;
  chapters: NovelPlannedChapter[];
}

export interface NovelBookOutlinePlan {
  bookSummary?: string;
  volumes: NovelPlannedVolume[];
}

export interface NovelCriticIssue {
  severity: NovelCriticSeverity | "high" | "medium" | "low";
  category: string;
  chapter?: string;
  title: string;
  evidence?: string;
  violatedCanon?: string;
  reason?: string;
  detail?: string;
  suggestion: string;
}

export interface NovelCriticReport {
  score: number;
  summary: string;
  issues: NovelCriticIssue[];
  model?: string;
  latencyMs?: number;
  usedContextSources?: string[];
}

export interface NovelCanonSyncResult {
  chapterSummary?: string;
  characterUpdates?: Array<{
    name: string;
    role?: string;
    currentState?: string;
    knowledgeBoundary?: string;
    confidence?: string;
    evidence?: string;
  }>;
  newForeshadows?: Array<{
    title: string;
    note?: string;
    confidence?: string;
    evidence?: string;
  }>;
  timelineEvent?: {
    timeLabel?: string;
    event?: string;
    consequence?: string;
    confidence?: string;
    evidence?: string;
  };
}

export interface AiProposal {
  mode: "continue" | "deslop" | "loop" | "selection" | "character_sim";
  label: string;
  original: string;
  proposed: string;
  model: string;
  latencyMs: number;
  criticNote?: string;
  usedContextSources?: string[];
  selectionRange?: { start: number; end: number };
}

export interface NovelImpactItem {
  chapterTitle: string;
  impactLevel: "high" | "medium" | "low";
  reason: string;
  actionHint: string;
}

export interface NovelImpactReport {
  summary: string;
  affectedChapters: NovelImpactItem[];
  model?: string;
  latencyMs?: number;
}

export interface DiffLine {
  kind: "same" | "add" | "del";
  text: string;
}

export function novelUid(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

export function countNovelWords(text: string): number {
  return text.replace(/\s+/g, "").length;
}

export function normalizeChapterStatus(status?: string): NovelChapterStatus {
  if (status === "review" || status === "canon") return status;
  return "draft";
}

export function chapterStatusMeta(status?: string): {
  label: string;
  badgeClass: string;
  dotColor: string;
} {
  const s = normalizeChapterStatus(status);
  if (s === "canon") {
    return { label: "已入正史", badgeClass: "is-emerald", dotColor: "var(--saios-emerald)" };
  }
  if (s === "review") {
    return { label: "待审校", badgeClass: "is-amber", dotColor: "#ffbe4c" };
  }
  return { label: "草稿", badgeClass: "", dotColor: "var(--saios-muted)" };
}

/** 轻量按行 LCS Diff，用于 AI 改写/续写提案预览。 */
export function buildLineDiff(original: string, proposed: string): DiffLine[] {
  const a = original.split(/\r?\n/);
  const b = proposed.split(/\r?\n/);
  const m = a.length;
  const n = b.length;
  if (m * n > 90_000) {
    return [
      ...a.map((text) => ({ kind: "del" as const, text })),
      ...b.map((text) => ({ kind: "add" as const, text })),
    ];
  }
  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      dp[i][j] =
        a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      out.push({ kind: "same", text: a[i] });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      out.push({ kind: "del", text: a[i] });
      i++;
    } else {
      out.push({ kind: "add", text: b[j] });
      j++;
    }
  }
  while (i < m) out.push({ kind: "del", text: a[i++] });
  while (j < n) out.push({ kind: "add", text: b[j++] });
  return out;
}

/**
 * 按章节稳定 ID 重排全书章节列表，跨卷拖放时同步更新目标卷名。
 * 避免多卷或筛选状态下用局部索引调用 dnd move() 导致错位。
 */
export function reorderNovelChapters<T extends { id: string; volume?: string }>(
  chapters: T[],
  sourceId: string,
  targetId: string,
): T[] {
  if (!sourceId || !targetId || sourceId === targetId) return chapters;
  const fromIdx = chapters.findIndex((c) => c.id === sourceId);
  const toIdx = chapters.findIndex((c) => c.id === targetId);
  if (fromIdx < 0 || toIdx < 0 || fromIdx === toIdx) return chapters;
  const next = [...chapters];
  const targetVolume = next[toIdx].volume;
  const [moved] = next.splice(fromIdx, 1);
  next.splice(toIdx, 0, { ...moved, volume: targetVolume || moved.volume });
  return next;
}

export interface NovelCharacterCardLike {
  name: string;
  role: string;
  archetype?: string;
  personality?: string;
  backstory?: string;
  catchphrase?: string;
  outfitNotes?: string;
}

export interface NovelCharacterStateLike {
  id: string;
  name: string;
  role: string;
  desire: string;
  fear: string;
  belief: string;
  secret: string;
  currentState: string;
  knowledgeBoundary: string;
  relationships: string;
  sourceChapter?: string;
  confidence?: string;
  canonStatus?: string;
  effectiveFrom?: string;
  version?: number;
  stateTimeline?: Array<{
    id: string;
    chapterTitle: string;
    timeLabel: string;
    stateChange: string;
    knowledgeChange: string;
  }>;
}

/** 将角色工坊的角色卡合并导入小说正史人物表（按姓名去重，不覆盖已有状态时间线）。 */
export function mergeCharacterCardIntoCanon<T extends NovelCharacterStateLike>(
  existing: T[],
  card: NovelCharacterCardLike,
  chapterTitle = "角色工坊导入",
): { list: T[]; action: "created" | "updated" } {
  const name = card.name.trim();
  if (!name) return { list: existing, action: "updated" };
  const idx = existing.findIndex((c) => c.name.trim().toLowerCase() === name.toLowerCase());
  const summaryParts = [card.archetype, card.personality, card.outfitNotes]
    .map((s) => s?.trim())
    .filter(Boolean);
  const stateSummary = summaryParts.join(" · ");
  if (idx >= 0) {
    const prev = existing[idx];
    const updated = {
      ...prev,
      role: card.role?.trim() || prev.role,
      belief: prev.belief || card.catchphrase?.trim() || "",
      currentState: prev.currentState || stateSummary,
      relationships: prev.relationships || card.backstory?.trim().slice(0, 140) || "",
      version: (prev.version ?? 1) + 1,
    } as T;
    const list = [...existing];
    list[idx] = updated;
    return { list, action: "updated" };
  }
  const created = {
    id: novelUid("cs"),
    name,
    role: card.role?.trim() || "角色",
    desire: "",
    fear: "",
    belief: card.catchphrase?.trim() || "",
    secret: "",
    currentState: stateSummary || "刚从角色工坊导入",
    knowledgeBoundary: "",
    relationships: card.backstory?.trim().slice(0, 180) || "",
    sourceChapter: chapterTitle,
    confidence: "fact",
    canonStatus: "confirmed",
    effectiveFrom: chapterTitle,
    version: 1,
    stateTimeline: [],
  } as unknown as T;
  return { list: [created, ...existing], action: "created" };
}

/**
 * 打开小说时优先定位指定章节；未指定时恢复「最近一次写作/修改的章节」（按 updatedAt 最大值），
 * 所有章节时间戳相同时回落到首章，让老用户打开即继续写。
 */
export function pickDefaultNovelChapterId<T extends { id: string; updatedAt?: number }>(
  chapters: T[],
  preferredId?: string | null,
): string {
  if (!chapters.length) return "";
  if (preferredId && chapters.some((c) => c.id === preferredId)) {
    return preferredId;
  }
  let best = chapters[0];
  let bestTs = best.updatedAt ?? 0;
  for (let i = 1; i < chapters.length; i += 1) {
    const ts = chapters[i].updatedAt ?? 0;
    if (ts > bestTs) {
      best = chapters[i];
      bestTs = ts;
    }
  }
  return best.id;
}
