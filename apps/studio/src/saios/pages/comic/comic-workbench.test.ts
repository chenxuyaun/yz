import { describe, expect, it } from "vitest";
import type { ComicPanel, ComicProject } from "../../saios-api";
import {
  deleteComicPanelById,
  locateComicPanelPage,
  moveComicPanelById,
  normalizeComicPanels,
  patchComicPanelImage,
} from "./comic-workbench";

function makePanel(id: string, index: number, dialogue = ""): ComicPanel {
  return {
    id,
    index,
    shot: `镜头 ${index}`,
    description: `画面 ${id}`,
    dialogue,
    prompt: `prompt ${id}`,
    imagePath: null,
  };
}

describe("comic-workbench helpers", () => {
  it("keeps panel display index and page position accurate after delete, add, and reorder", () => {
    const initial = [
      makePanel("p1", 1),
      makePanel("p2", 2),
      makePanel("p3", 3),
      makePanel("p4", 4),
      makePanel("p5", 5),
    ];
    const afterDelete = deleteComicPanelById(initial, "p2");
    expect(afterDelete.map((p) => [p.id, p.index])).toEqual([
      ["p1", 1],
      ["p3", 2],
      ["p4", 3],
      ["p5", 4],
    ]);

    const withNew = normalizeComicPanels([...afterDelete, makePanel("p6", 99)]);
    expect(withNew[4].index).toBe(5);
    expect(locateComicPanelPage(withNew, "p6")).toEqual({ page: 2, slotInPage: 1 });

    const reordered = moveComicPanelById(withNew, "p6", -1);
    expect(reordered.map((p) => [p.id, p.index])).toEqual([
      ["p1", 1],
      ["p3", 2],
      ["p4", 3],
      ["p6", 4],
      ["p5", 5],
    ]);
    expect(locateComicPanelPage(reordered, "p6")).toEqual({ page: 1, slotInPage: 4 });
  });

  it("backfills generated image only onto target panel ID without clobbering other edits", () => {
    const latest: ComicProject = {
      id: "cm-1",
      title: "第一话",
      style: "日漫",
      boundCharacterId: "char-1",
      updatedAt: 100,
      panels: [
        makePanel("p1", 1, "等待期间改的新对白"),
        makePanel("p2", 2, "第二格用户刚写完的对白"),
      ],
    };
    const patched = patchComicPanelImage(latest, "p1", "D:/img/p1-new.png");
    expect(patched.panels[0].imagePath).toBe("D:/img/p1-new.png");
    expect(patched.panels[0].dialogue).toBe("等待期间改的新对白");
    expect(patched.panels[1].dialogue).toBe("第二格用户刚写完的对白");
    expect(patched.panels[1].imagePath).toBeNull();
  });
});
