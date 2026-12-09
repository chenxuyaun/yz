import { describe, expect, it } from "vitest";
import {
  createBlankEditorialPage,
  createStarterEditorialDeck,
  EDITORIAL_LAYOUTS,
  EDITORIAL_THEMES,
  getEditorialTheme,
} from "./editorial-types";
import { buildFallbackAngles, sanitizeEditorialText } from "./editorial-planner";

describe("Editorial Studio — Magazine & Swiss Social Card Engine", () => {
  it("ships 8 curated Editorial + Swiss themes and 6 complete layout recipes", () => {
    expect(EDITORIAL_THEMES).toHaveLength(8);
    expect(EDITORIAL_LAYOUTS).toHaveLength(6);
    expect(getEditorialTheme("midnight-ink").dark).toBe(true);
    expect(getEditorialTheme("swiss-ikb").accent).toBe("#002FA7");
  });

  it("builds a complete 6-page publication-grade starter deck with mixed layouts", () => {
    const deck = createStarterEditorialDeck();
    expect(deck.pages).toHaveLength(6);
    expect(deck.pages[0].layout).toBe("cover");
    expect(new Set(deck.pages.map((p) => p.layout)).size).toBe(6);
    expect(deck.postTitle.length).toBeLessThanOrEqual(25);
    expect(deck.postTags.length).toBeGreaterThanOrEqual(3);
  });

  it("produces 3 distinct editorial angle proposals and strips compliance & AI cliche words silently", () => {
    const angles = buildFallbackAngles("普通人如何做自媒体变现");
    expect(angles).toHaveLength(3);
    expect(new Set(angles.map((a) => a.tag)).size).toBe(3);

    const cleaned = sanitizeEditorialText("全网第一的玩法让你月入过万，加微信领取！");
    expect(cleaned).not.toContain("全网第一");
    expect(cleaned).not.toContain("月入过万");
    expect(cleaned).not.toContain("加微信");
  });

  it("creates populated defaults for every single layout type so cards never render empty", () => {
    for (const meta of EDITORIAL_LAYOUTS) {
      const page = createBlankEditorialPage(meta.id, 2);
      expect(page.layout).toBe(meta.id);
      expect(page.title.trim().length).toBeGreaterThan(0);
    }
  });
});
