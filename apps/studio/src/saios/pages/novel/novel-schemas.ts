import { z } from "zod";
import { parseAiJson } from "../../saios-api";
import type {
  NovelBookOutlinePlan,
  NovelCanonSyncResult,
  NovelCriticReport,
  NovelImpactReport,
} from "./novel-types";

const CriticIssueSchema = z.object({
  severity: z
    .enum(["critical", "logic_risk", "style_tip", "author_judgment", "high", "medium", "low"])
    .catch("logic_risk"),
  category: z.string().catch("逻辑"),
  chapter: z.string().optional(),
  title: z.string().catch("未命名问题"),
  evidence: z.string().optional(),
  violatedCanon: z.string().optional(),
  reason: z.string().optional(),
  detail: z.string().optional(),
  suggestion: z.string().catch("建议人工复核该段落"),
});

export const NovelCriticReportSchema = z.object({
  score: z.number().min(0).max(100).catch(80),
  summary: z.string().catch("已完成四级连续性与逻辑体检"),
  issues: z.array(CriticIssueSchema).catch([]),
});

export const NovelCanonSyncSchema = z.object({
  chapterSummary: z.string().optional(),
  characterUpdates: z
    .array(
      z.object({
        name: z.string(),
        role: z.string().optional(),
        currentState: z.string().optional(),
        knowledgeBoundary: z.string().optional(),
        confidence: z.string().optional(),
        evidence: z.string().optional(),
      }),
    )
    .optional(),
  newForeshadows: z
    .array(
      z.object({
        title: z.string(),
        note: z.string().optional(),
        confidence: z.string().optional(),
        evidence: z.string().optional(),
      }),
    )
    .optional(),
  timelineEvent: z
    .object({
      timeLabel: z.string().optional(),
      event: z.string().optional(),
      consequence: z.string().optional(),
      confidence: z.string().optional(),
      evidence: z.string().optional(),
    })
    .optional(),
});

export const NovelBookOutlineSchema = z.object({
  bookSummary: z.string().optional(),
  volumes: z
    .array(
      z.object({
        volume: z.string().catch("第一卷"),
        arcGoal: z.string().optional(),
        chapters: z
          .array(
            z.object({
              title: z.string().catch("未命名章节"),
              pov: z.string().optional(),
              outline: z.string().catch(""),
              sceneBeats: z.array(z.string()).optional(),
            }),
          )
          .catch([]),
      }),
    )
    .catch([]),
});

export const NovelImpactReportSchema = z.object({
  summary: z.string().catch("已完成后续章节影响评估"),
  affectedChapters: z
    .array(
      z.object({
        chapterTitle: z.string().catch("后续章节"),
        impactLevel: z.enum(["high", "medium", "low"]).catch("medium"),
        reason: z.string().catch(""),
        actionHint: z.string().catch("建议核查衔接"),
      }),
    )
    .catch([]),
});

export function parseCriticReportSafe(raw: string): NovelCriticReport {
  const obj = parseAiJson<unknown>(raw);
  const res = NovelCriticReportSchema.safeParse(obj);
  if (!res.success) {
    throw new Error("审校结果格式校验失败，请重试");
  }
  return res.data;
}

export function parseCanonSyncSafe(raw: string): NovelCanonSyncResult {
  const obj = parseAiJson<unknown>(raw);
  const res = NovelCanonSyncSchema.safeParse(obj);
  if (!res.success) {
    throw new Error("正史抽取结果格式校验失败，请重试");
  }
  return res.data;
}

export function parseBookOutlineSafe(raw: string): NovelBookOutlinePlan {
  const obj = parseAiJson<unknown>(raw);
  const res = NovelBookOutlineSchema.safeParse(obj);
  if (!res.success || res.data.volumes.length === 0) {
    throw new Error("大纲规划结构校验失败，未返回有效分卷章节");
  }
  return res.data;
}

export function parseImpactReportSafe(raw: string): NovelImpactReport {
  const obj = parseAiJson<unknown>(raw);
  const res = NovelImpactReportSchema.safeParse(obj);
  if (!res.success) {
    throw new Error("影响分析结果格式校验失败，请重试");
  }
  return res.data;
}
