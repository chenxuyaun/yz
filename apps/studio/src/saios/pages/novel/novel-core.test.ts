import { describe, expect, it } from "vitest";
import {
  parseBookOutlineSafe,
  parseCanonSyncSafe,
  parseCriticReportSafe,
  parseImpactReportSafe,
} from "./novel-schemas";
import {
  buildLineDiff,
  chapterStatusMeta,
  countNovelWords,
  mergeCharacterCardIntoCanon,
  normalizeChapterStatus,
  pickDefaultNovelChapterId,
  reorderNovelChapters,
} from "./novel-types";
import { useNovelUiStore } from "./novel-ui-store";
import { topoSortWorkflowNodes } from "./NovelWorkflowEditor";
import { canEditChapter, canManageCollab, canRunAiReview, canRunAiWrite } from "./novel-collab";
import { defaultSyncConfig } from "./novel-sync";
import { normalizeSaiosPageId } from "../../saios-types";

describe("novel-types helpers", () => {
  it("counts Chinese and ASCII words excluding whitespace", () => {
    expect(countNovelWords("林澈 收起 终端\n123")).toBe(9);
  });

  it("normalizes chapter status and badge metadata", () => {
    expect(normalizeChapterStatus("unknown")).toBe("draft");
    expect(normalizeChapterStatus("review")).toBe("review");
    expect(chapterStatusMeta("canon").label).toBe("已入正史");
  });

  it("builds accurate line-by-line LCS diff", () => {
    const diff = buildLineDiff("第一行\n第二行\n第三行", "第一行\n修改行\n第三行\n新增行");
    expect(diff.some((d) => d.kind === "del" && d.text === "第二行")).toBe(true);
    expect(diff.some((d) => d.kind === "add" && d.text === "修改行")).toBe(true);
    expect(diff.some((d) => d.kind === "add" && d.text === "新增行")).toBe(true);
  });
});

describe("novel-schemas Zod validation", () => {
  it("parses valid 4-level critic report and falls back safely on missing fields", () => {
    const report = parseCriticReportSafe(
      JSON.stringify({
        score: 72,
        summary: "存在认知越界",
        issues: [
          {
            severity: "critical",
            category: "人设认知",
            title: "提前得知秘密",
            evidence: "林澈冷笑：我知道镜像集群在哪。",
            violatedCanon: "第1章认知边界",
            reason: "第15章前角色尚不知道该情报",
            suggestion: "删除该台词",
          },
        ],
      }),
    );
    expect(report.score).toBe(72);
    expect(report.issues[0].severity).toBe("critical");
  });

  it("parses canon sync, book outline, and impact analysis payloads", () => {
    const sync = parseCanonSyncSafe(
      JSON.stringify({
        chapterSummary: "林澈封存日志",
        characterUpdates: [{ name: "林澈", currentState: "警觉", confidence: "fact" }],
      }),
    );
    expect(sync.chapterSummary).toBe("林澈封存日志");

    const outline = parseBookOutlineSafe(
      JSON.stringify({
        bookSummary: "双线悬疑",
        volumes: [{ volume: "第一卷", chapters: [{ title: "第1章", outline: "开篇" }] }],
      }),
    );
    expect(outline.volumes).toHaveLength(1);

    const impact = parseImpactReportSafe(
      JSON.stringify({
        summary: "影响第12章",
        affectedChapters: [
          {
            chapterTitle: "第12章",
            impactLevel: "high",
            reason: "信任关系断裂",
            actionHint: "重写对话",
          },
        ],
      }),
    );
    expect(impact.affectedChapters[0].impactLevel).toBe("high");
  });
});

describe("useNovelUiStore", () => {
  it("clamps panel widths and switches depth/workspace safely", () => {
    const store = useNovelUiStore.getState();
    store.setLeftWidth(999);
    expect(useNovelUiStore.getState().leftWidth).toBe(420);
    store.setLeftWidth(50);
    expect(useNovelUiStore.getState().leftWidth).toBe(210);

    store.setWorkspaceMode("canon");
    store.setDepthMode("light");
    expect(useNovelUiStore.getState().workspaceMode).toBe("studio");
    store.setDepthMode("standard");
    store.setWorkspaceMode("workflow");
    expect(useNovelUiStore.getState().workspaceMode).toBe("workflow");
  });
});

describe("P2 workflow, collab RBAC & sync", () => {
  it("topologically orders workflow DAG nodes and handles cycles safely", () => {
    const nodes = [{ id: "c" }, { id: "a" }, { id: "b" }];
    const edges = [
      { source: "a", target: "b" },
      { source: "b", target: "c" },
    ];
    expect(topoSortWorkflowNodes(nodes, edges).map((n) => n.id)).toEqual(["a", "b", "c"]);

    const cyclic = topoSortWorkflowNodes(
      [{ id: "x" }, { id: "y" }],
      [
        { source: "x", target: "y" },
        { source: "y", target: "x" },
      ],
    );
    expect(cyclic.map((n) => n.id)).toEqual(["x", "y"]);
  });

  it("enforces RBAC permissions across owner, editor, reviewer, and viewer", () => {
    expect(canEditChapter("owner")).toBe(true);
    expect(canManageCollab("owner")).toBe(true);
    expect(canEditChapter("editor")).toBe(true);
    expect(canManageCollab("editor")).toBe(false);
    expect(canEditChapter("reviewer")).toBe(false);
    expect(canRunAiWrite("reviewer")).toBe(false);
    expect(canRunAiReview("reviewer")).toBe(true);
    expect(canRunAiReview("viewer")).toBe(false);
  });

  it("provides valid default sync config", () => {
    const cfg = defaultSyncConfig();
    expect(cfg.endpointUrl).toContain("127.0.0.1:8796");
    expect(cfg.intervalSec).toBe(0);
  });

  it("normalizes app-wide TanStack Router pageId params safely", () => {
    expect(normalizeSaiosPageId("novel")).toBe("novel");
    expect(normalizeSaiosPageId("settings")).toBe("settings");
    expect(normalizeSaiosPageId("nonexistent-page")).toBe("home");
    expect(normalizeSaiosPageId(undefined)).toBe("home");
  });

  it("reorders chapters accurately across volumes by stable ID", () => {
    const chapters = [
      { id: "c1", volume: "第一卷" },
      { id: "c2", volume: "第一卷" },
      { id: "c3", volume: "第二卷" },
      { id: "c4", volume: "第二卷" },
    ];
    const withinVol2 = reorderNovelChapters(chapters, "c4", "c3");
    expect(withinVol2.map((c) => c.id)).toEqual(["c1", "c2", "c4", "c3"]);
    expect(withinVol2[2].volume).toBe("第二卷");

    const crossVol = reorderNovelChapters(chapters, "c1", "c3");
    expect(crossVol.map((c) => c.id)).toEqual(["c2", "c3", "c1", "c4"]);
    expect(crossVol[2].volume).toBe("第二卷");
  });

  it("merges character cards into novel canon without duplicating or losing timeline", () => {
    const first = mergeCharacterCardIntoCanon([], {
      name: "林澈",
      role: "调查员",
      archetype: "冷静克制",
      catchphrase: "数据不会撒谎",
    });
    expect(first.action).toBe("created");
    expect(first.list).toHaveLength(1);
    expect(first.list[0].belief).toBe("数据不会撒谎");

    const withSlice = [
      {
        ...first.list[0],
        stateTimeline: [
          {
            id: "s1",
            chapterTitle: "第1章",
            timeLabel: "雨夜",
            stateChange: "发现异常",
            knowledgeChange: "得知代号",
          },
        ],
      },
    ];
    const second = mergeCharacterCardIntoCanon(withSlice, {
      name: "林澈",
      role: "首席调查员",
      backstory: "曾任职安全局",
    });
    expect(second.action).toBe("updated");
    expect(second.list).toHaveLength(1);
    expect(second.list[0].role).toBe("首席调查员");
    expect(second.list[0].stateTimeline).toHaveLength(1);
  });

  it("resumes most recently edited chapter when no explicit chapterId is provided", () => {
    const chapters = [
      { id: "ch-1", updatedAt: 1000 },
      { id: "ch-2", updatedAt: 3500 },
      { id: "ch-3", updatedAt: 2000 },
    ];
    expect(pickDefaultNovelChapterId(chapters)).toBe("ch-2");
    expect(pickDefaultNovelChapterId(chapters, "ch-3")).toBe("ch-3");
    expect(pickDefaultNovelChapterId(chapters, "deleted-ch")).toBe("ch-2");
  });
});
