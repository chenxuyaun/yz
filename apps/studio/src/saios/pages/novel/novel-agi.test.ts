import { describe, expect, it } from "vitest";
import type { NovelScriptStoryboard } from "../../saios-api";
import type { NovelCanonSyncResult } from "./novel-types";
import {
  buildStoryboardComicIdea,
  clampShotDuration,
  filterSelectedCanonSync,
  formatStoryboardToMarkdown,
  parseNovelBranches,
} from "./novel-agi-helpers";

describe("novel-agi-helpers", () => {
  it("clamps shot durations to safe 1..10s video bounds", () => {
    expect(clampShotDuration(5)).toBe(5);
    expect(clampShotDuration(25)).toBe(10);
    expect(clampShotDuration(0)).toBe(5);
    expect(clampShotDuration(Number.NaN)).toBe(5);
    expect(clampShotDuration(7.6)).toBe(8);
  });

  it("parses 3-direction branches from fenced and prose-wrapped JSON", () => {
    const fenced = [
      "以下是三条不同走向：",
      "```json",
      JSON.stringify({
        branches: [
          { id: "b1", tag: "爽点推进", hook: "当场反杀", summary: "正面破局", prose: "林澈冷笑一声，反手敲下回车键。" },
          { id: "b2", tag: "意外反转", hook: "卧底现身", summary: "阵营翻转", prose: "屏幕亮起的那一刻，发信人头像竟是陆沉。" },
          { id: "b3", tag: "暗线深化", hook: "旧日记残页", summary: "埋下大伏笔", prose: "离线盘深处弹出三年前导师留下的加密语音。" },
        ],
      }),
      "```",
    ].join("\n");

    const parsed = parseNovelBranches(fenced);
    expect(parsed).toHaveLength(3);
    expect(parsed.map((b) => b.tag)).toEqual(["爽点推进", "意外反转", "暗线深化"]);
    expect(parsed[1].prose).toContain("陆沉");
  });

  it("falls back gracefully when branch output is plain prose", () => {
    const parsed = parseNovelBranches("雨丝斜掠过霓虹广告牌，林澈转身没入暗巷。");
    expect(parsed).toHaveLength(1);
    expect(parsed[0].tag).toBe("爽点推进");
    expect(parsed[0].prose).toContain("林澈");
  });

  it("formats storyboard to standard markdown with prompts and builds comic handoff idea", () => {
    const sb: NovelScriptStoryboard = {
      bookId: "book-1",
      bookTitle: "苍穹回响",
      chapterId: "ch-1",
      chapterTitle: "第 1 章 零点异常日志",
      title: "雨夜密钥对峙",
      targetDurationSecs: 10,
      usedContextSources: [],
      createdAt: 1700000000,
      scenes: [
        {
          sceneNo: 1,
          location: "天枢城数据机房",
          timeOfDay: "暴雨夜",
          characters: ["林澈", "陆沉"],
          action: "林澈盯着全息终端，陆沉推门而入。",
          dialogue: [{ speaker: "林澈", line: "日志比人诚实。", emotion: "冷峻" }],
          narration: "凌晨三点，全网脚本同一毫秒偏移。",
          cameraShot: "中景缓慢推进",
          durationSecs: 15,
          imagePrompt: "赛博机房雨夜，黑衣青年面对蓝光全息屏幕",
          videoPrompt: "中景缓慢推进，屏幕代码流动，雨滴打窗",
        },
      ],
    };

    const md = formatStoryboardToMarkdown(sb);
    expect(md).toContain("# 雨夜密钥对峙");
    expect(md).toContain("（10s｜中景缓慢推进）");
    expect(md).toContain("**林澈**（冷峻）：「日志比人诚实。」");
    expect(md).toContain("赛博机房雨夜");
    expect(md).toContain("中景缓慢推进，屏幕代码流动");

    const comicIdea = buildStoryboardComicIdea(sb);
    expect(comicIdea).toContain("雨夜密钥对峙");
    expect(comicIdea).toContain("镜1[天枢城数据机房/中景缓慢推进]");
  });

  it("filters canon sync updates strictly by user checkbox selection", () => {
    const raw: NovelCanonSyncResult = {
      chapterSummary: "本章林澈识破伪造签名。",
      characterUpdates: [
        { name: "林澈", role: "主角", currentState: "警觉", knowledgeBoundary: "已知伪造签名", confidence: "fact", evidence: "原文1" },
        { name: "墨长青", role: "剑客", currentState: "现身渡口", knowledgeBoundary: "未知主网阴谋", confidence: "inferred", evidence: "原文2" },
      ],
      newForeshadows: [
        { title: "青铜密钥", note: "来自三年前", confidence: "fact", evidence: "原文3" },
        { title: "无名邮件", note: "待查发件人", confidence: "inferred", evidence: "原文4" },
      ],
      timelineEvent: { timeLabel: "03:00", event: "捕获异常日志", consequence: "决定离线封存", confidence: "fact", evidence: "原文5" },
    };

    const filtered = filterSelectedCanonSync(
      raw,
      new Set(["墨长青"]),
      new Set(["青铜密钥"]),
      false,
    );
    expect(filtered.characterUpdates?.map((c) => c.name)).toEqual(["墨长青"]);
    expect(filtered.newForeshadows?.map((f) => f.title)).toEqual(["青铜密钥"]);
    expect(filtered.timelineEvent).toBeUndefined();
  });
});
