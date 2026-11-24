import { describe, expect, it } from "vitest";
import {
  buildDisplaySlots,
  buildImageSubmitParams,
  makeExtraSubmitDedupKey,
  resolveSelectedImageSlot,
  resolveStyleMemoryProjectId,
  shouldBlockDuplicateExtraSubmit,
  type ImageSlotItem,
} from "./image-workbench";
import { createEmptyMemory } from "../../../lib/workspace/memory.model";

function makeSlot(partial: Partial<ImageSlotItem> & { id: string }): ImageSlotItem {
  return {
    prompt: "星际观星台少女",
    status: "完成",
    message: null,
    resultPath: `/tmp/${partial.id}.png`,
    createdAt: "2026-11-23T10:00:00Z",
    ratio: "16:9",
    longEdge: 1024,
    count: 1,
    sourceImage: null,
    sourceKind: "job",
    ...partial,
  };
}

describe("image-workbench", () => {
  it("选中第二张完成图后，轮询重排或第一张先完成都不会漂移到第一张", () => {
    const slot1 = makeSlot({ id: "job-1", resultPath: "/tmp/1.png" });
    const slot2 = makeSlot({ id: "job-2", resultPath: "/tmp/2.png" });

    const picked = resolveSelectedImageSlot([slot1, slot2], "job-2", {});
    expect(picked.usable).toBe(true);
    expect(picked.slot?.id).toBe("job-2");
    expect(picked.slot?.resultPath).toBe("/tmp/2.png");

    // 轮询返回顺序反转，仍然牢牢锁定 job-2
    const afterReorder = resolveSelectedImageSlot([slot2, slot1], "job-2", {});
    expect(afterReorder.usable).toBe(true);
    expect(afterReorder.slot?.id).toBe("job-2");

    // 轮询期间第一张先完成、第二张从运行中变为完成：用户选第二张后先提示运行中，完成后立即可用
    const running2 = makeSlot({ id: "job-2", status: "运行中", resultPath: null });
    const mid = resolveSelectedImageSlot([slot1, running2], "job-2", {});
    expect(mid.usable).toBe(false);
    expect(mid.slot?.id).toBe("job-2");
    expect(mid.invalidReason).toContain("正在运行中");
    expect(mid.fallbackSlot?.id).toBe("job-1");

    const done2 = resolveSelectedImageSlot([slot1, slot2], "job-2", {});
    expect(done2.usable).toBe(true);
    expect(done2.slot?.id).toBe("job-2");
  });

  it("选中结果文件失效或状态回退时明确说明原因并给出回退候选，不静默切图", () => {
    const slot1 = makeSlot({ id: "job-1", resultPath: "/tmp/1.png" });
    const slot2 = makeSlot({ id: "job-2", resultPath: "/tmp/2.png" });

    const broken = resolveSelectedImageSlot([slot1, slot2], "job-2", { "/tmp/2.png": true });
    expect(broken.usable).toBe(false);
    expect(broken.slot?.id).toBe("job-2");
    expect(broken.invalidReason).toContain("失效");
    expect(broken.fallbackSlot?.id).toBe("job-1");

    const failed = resolveSelectedImageSlot(
      [slot1, makeSlot({ id: "job-2", status: "失败", resultPath: null, message: "上游超时" })],
      "job-2",
      {},
    );
    expect(failed.usable).toBe(false);
    expect(failed.invalidReason).toContain("上游超时");
    expect(failed.fallbackSlot?.id).toBe("job-1");
  });

  it("风格记忆归属优先跟随已绑定项目，提交参数与用户编辑一致", () => {
    expect(resolveStyleMemoryProjectId("proj-alpha")).toBe("proj-alpha");
    expect(resolveStyleMemoryProjectId("  ")).toBe("saios-default");
    expect(resolveStyleMemoryProjectId(null)).toBe("saios-default");

    const mem = {
      ...createEmptyMemory("proj-alpha"),
      styleDirectives: "暖灰纸感",
      palette: ["#F2EFE9"],
      bannedElements: "水印",
    };

    const built = buildImageSubmitParams({
      prompt: "雨夜古街茶馆",
      negPrompt: "模糊",
      styleSuffix: "，水彩质感",
      ratio: "3:4",
      longEdge: 1280,
      count: 3,
      hdFix: false,
      sourceImages: ["/a.png", "/b.png"],
      useMemory: true,
      memory: mem,
      imageProviders: [],
      defaultImageId: "",
    });

    expect(built.prompt).toContain("雨夜古街茶馆");
    expect(built.prompt).toContain("暖灰纸感");
    expect(built.negativePrompt).toContain("模糊");
    expect(built.negativePrompt).toContain("水印");
    expect(built.ratio).toBe("3:4");
    expect(built.longEdge).toBe(1280);
    expect(built.count).toBe(3);
    expect(built.sourceImages).toEqual(["/a.png", "/b.png"]);
  });

  it("额外生成确认防重逻辑：同一目标与提示词在冷却期内拦截重复提交", () => {
    const key = makeExtraSubmitDedupKey("critique-fix", "job-2", "修复手部细节");
    expect(shouldBlockDuplicateExtraSubmit(null, key, 1000)).toBe(false);
    expect(shouldBlockDuplicateExtraSubmit({ key, at: 1000 }, key, 3500)).toBe(true);
    expect(shouldBlockDuplicateExtraSubmit({ key, at: 1000 }, key, 7000)).toBe(false);
    expect(
      shouldBlockDuplicateExtraSubmit(
        { key, at: 1000 },
        makeExtraSubmitDedupKey("critique-fix", "job-1", "修复手部细节"),
        2000,
      ),
    ).toBe(false);
  });

  it("无当前批次时回落历史列表，保留稳定资产 ID", () => {
    const slots = buildDisplaySlots([], [
      { id: "hist-1", prompt: "图1", assetPath: "/h1.png", width: 1024, height: 1024, createdAt: "2026-11-23" } as never,
      { id: "hist-2", prompt: "图2", assetPath: "/h2.png", width: 1024, height: 1024, createdAt: "2026-11-23" } as never,
    ]);
    expect(slots.map((s) => s.id)).toEqual(["hist-1", "hist-2"]);
    expect(slots[1].sourceKind).toBe("history");
  });
});
