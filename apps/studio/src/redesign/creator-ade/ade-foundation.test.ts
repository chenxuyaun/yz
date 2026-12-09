import { describe, expect, it } from "vitest";
import { buildFallbackCreatorPlan } from "../creator-flow/script-planner";
import type { CreatorFlowDraftRecord } from "../creator-flow/creator-flow-store";
import {
  approveTaskScript,
  canTransitionStage,
  createBacklogTaskDraft,
  DEFAULT_DEMO_TOPIC,
  isBlankDemoDraft,
  migrateLegacyDraftToTask,
  transitionTaskStage,
} from "./task-machine";
import { computeChineseTextDiff } from "./text-diff";
import { executeProviderChain } from "./provider-registry";
import { buildCreationKanbanColumns } from "./kanban-model";
import { runBacklogBatchPlan } from "./batch-planner";
import { computeRetroSummary } from "./retro-model";
import { computeExactAlignedDurations } from "../creator-flow/tts-voiceover";

function makeLegacyDraft(overrides: Partial<CreatorFlowDraftRecord> = {}): CreatorFlowDraftRecord {
  const topic = overrides.topic ?? "大雪过后北京实现雪人自由";
  return {
    id: "project-1",
    updatedAt: 1700000000000,
    topic,
    primaryPlatform: "douyin",
    selectedPlatforms: ["douyin"],
    stylePackId: "film-35mm",
    subjectLock: "",
    anchorFirstImage: true,
    plan: buildFallbackCreatorPlan({ topic, shotCount: 6 }),
    shotImages: {},
    ...overrides,
  };
}

describe("Creation ADE Foundation — Milestone 1 (task-machine & text-diff)", () => {
  it("enforces Plan/Build gate: blocks review_script -> producing until script is approved", () => {
    const draft = makeLegacyDraft();
    const task = migrateLegacyDraftToTask(draft);
    expect(task.stage).toBe("review_script");
    expect(task.scriptReview?.approvedAt).toBeNull();

    const blocked = transitionTaskStage(task, "producing");
    expect(blocked.ok).toBe(false);

    const approved = approveTaskScript(task, "北京这场雪下完，胡同和写字楼下突然冒出一排排雪人。", 1700000001000);
    expect(approved.scriptReview?.approvedAt).toBe(1700000001000);

    const allowed = transitionTaskStage(approved, "producing", 1700000002000);
    expect(allowed.ok).toBe(true);
    if (allowed.ok) {
      expect(allowed.task.stage).toBe("producing");
    }
  });

  it("blocks illegal jumps (backlog -> published) and permits safe rollbacks", () => {
    expect(canTransitionStage("backlog", "published")).toBe(false);
    expect(canTransitionStage("review_media", "review_script")).toBe(true);
    expect(canTransitionStage("ready_to_publish", "published")).toBe(true);
  });

  it("migrates legacy drafts to exact ADE stages and filters untouched blank demo drafts", () => {
    const withVideo = migrateLegacyDraftToTask(
      makeLegacyDraft({ lastVideoPath: "C:\\videos\\out.mp4", lastVideoDuration: 42.5 }),
    );
    expect(withVideo.stage).toBe("ready_to_publish");
    expect(withVideo.hasFinalVideo).toBe(true);

    const withImgs = migrateLegacyDraftToTask(
      makeLegacyDraft({ shotImages: { "shot-1": "a.jpg", "shot-2": "b.jpg" } }),
    );
    expect(withImgs.stage).toBe("review_media");
    expect(withImgs.readyImageCount).toBe(2);

    const blankDemo = makeLegacyDraft({ topic: DEFAULT_DEMO_TOPIC, shotImages: {}, lastVideoPath: null });
    expect(isBlankDemoDraft(blankDemo)).toBe(true);

    const backlogDraft = createBacklogTaskDraft({ topic: "2026开源ADE格局", primaryPlatform: "xhs" });
    const backlogTask = migrateLegacyDraftToTask(backlogDraft);
    expect(backlogTask.stage).toBe("backlog");
    expect(isBlankDemoDraft(backlogDraft)).toBe(false);
  });

  it("computes accurate Chinese de-slop diff and detects cleared AI cliches", () => {
    const before = "雪人自由的背后，是北京人憋了三年的情绪出口。建议收藏，赶紧抄作业！";
    const after = "这场雪下完，很多北京人在楼下堆起了雪人，难得放松了一回。";

    const diff = computeChineseTextDiff(before, after);
    expect(diff.changed).toBe(true);
    expect(diff.clearedCliches).toContain("的背后，是");
    expect(diff.clearedCliches).toContain("情绪出口");
    expect(diff.clearedCliches).toContain("建议收藏");
    expect(diff.clearedCliches).toContain("赶紧抄作业");

    const reconstructedBefore = diff.segments
      .filter((s) => s.kind !== "added")
      .map((s) => s.text)
      .join("");
    const reconstructedAfter = diff.segments
      .filter((s) => s.kind !== "removed")
      .map((s) => s.text)
      .join("");
    expect(reconstructedBefore).toBe(before);
    expect(reconstructedAfter).toBe(after);
  });

  it("degrades deterministically when primary BYOS provider times out or fails", async () => {
    const res = await executeProviderChain<string, string>("deslop", "原始文案", [
      {
        id: "ronghua-160",
        label: "160 服务器去 AI 味",
        timeoutMs: 30,
        run: () => new Promise<string>(() => {}), // never resolves -> triggers timeout
      },
      {
        id: "local-rules",
        label: "本地反套话清理",
        timeoutMs: 100,
        run: async (text) => `${text}-已清理`,
      },
    ]);
    expect(res.ok).toBe(true);
    expect(res.degraded).toBe(true);
    expect(res.providerId).toBe("local-rules");
    expect(res.data).toBe("原始文案-已清理");
    expect(res.fallbackReason).toContain("超时");
  });

  it("groups drafts into 4 Creation Kanban columns, filters blank demos, and sorts newest first", () => {
    const backlog = createBacklogTaskDraft({ topic: "选题A：待采编", now: 1000 });
    const reviewScript = makeLegacyDraft({ id: "p-script", topic: "选题B：待审稿", updatedAt: 2000 });
    const producing = makeLegacyDraft({
      id: "p-media",
      topic: "选题C：制作中",
      updatedAt: 3000,
      shotImages: { "shot-1": "a.jpg" },
    });
    const readyOld = makeLegacyDraft({
      id: "p-ready-1",
      topic: "选题D1：旧成品",
      updatedAt: 4000,
      lastVideoPath: "v1.mp4",
    });
    const readyNew = makeLegacyDraft({
      id: "p-ready-2",
      topic: "选题D2：新成品",
      updatedAt: 5000,
      lastVideoPath: "v2.mp4",
    });
    const blankDemo = makeLegacyDraft({ id: "p-blank", topic: DEFAULT_DEMO_TOPIC, updatedAt: 9999 });

    const cols = buildCreationKanbanColumns([backlog, reviewScript, producing, readyOld, readyNew, blankDemo]);
    expect(cols.map((c) => c.id)).toEqual(["backlog", "review_script", "producing", "ready"]);
    expect(cols[0].tasks.map((t) => t.topic)).toEqual(["选题A：待采编"]);
    expect(cols[1].tasks.map((t) => t.topic)).toEqual(["选题B：待审稿"]);
    expect(cols[2].tasks.map((t) => t.topic)).toEqual(["选题C：制作中"]);
    expect(cols[3].tasks.map((t) => t.topic)).toEqual(["选题D2：新成品", "选题D1：旧成品"]);

    const filtered = buildCreationKanbanColumns([backlog, reviewScript, producing, readyOld, readyNew], "新成品");
    expect(filtered.flatMap((c) => c.tasks).map((t) => t.topic)).toEqual(["选题D2：新成品"]);
  });

  it("computes exact xfade-compensated shot durations with zero cumulative audio/subtitle drift", () => {
    const audioSegs = [3.42, 4.18, 2.95, 5.11, 3.84, 4.02, 3.33, 4.65];
    const overlap = 0.4;
    const shotDurs = computeExactAlignedDurations(audioSegs, overlap);
    expect(shotDurs).toHaveLength(audioSegs.length);

    let videoStart = 0;
    let audioStart = 0;
    for (let i = 0; i < audioSegs.length; i += 1) {
      expect(Math.abs(videoStart - audioStart)).toBeLessThan(0.015);
      audioStart += audioSegs[i];
      videoStart += shotDurs[i] - overlap;
    }
  });

  it("batch-plans backlog tasks into review_script with per-item error isolation", async () => {
    const t1 = createBacklogTaskDraft({ topic: "选题1：正常完成", now: 1000 });
    const t2 = createBacklogTaskDraft({ topic: "选题2：模拟失败", now: 2000 });
    const saved: CreatorFlowDraftRecord[] = [];
    const res = await runBacklogBatchPlan([t1, t2], {
      generatePlan: async (inp) => {
        if (inp.topic.includes("失败")) throw new Error("upstream error");
        return buildFallbackCreatorPlan({ topic: inp.topic, shotCount: 5 });
      },
      saveDraft: async (d) => {
        saved.push(d);
        return saved;
      },
    });
    expect(res.succeeded).toBe(1);
    expect(res.failed).toBe(1);
    expect(saved).toHaveLength(1);
    expect(saved[0].adeStage).toBe("review_script");
  });

  it("aggregates real publish retro metrics accurately", () => {
    const summary = computeRetroSummary([
      { views: 10000, likes: 420, favorites: 250, note: "开头钩子强", recordedAt: 1 },
      { views: 5000, likes: 180, favorites: 50, note: "中段偏长", recordedAt: 2 },
      null,
    ]);
    expect(summary.publishedCount).toBe(2);
    expect(summary.totalViews).toBe(15000);
    expect(summary.totalFavorites).toBe(300);
    expect(summary.avgSaveRatePct).toBe(2.0);
  });
});
