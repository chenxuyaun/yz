import { describe, expect, it } from "vitest";
import {
  createBlankEditorialPage,
  createStarterEditorialDeck,
  EDITORIAL_LAYOUTS,
  EDITORIAL_THEMES,
  getEditorialTheme,
} from "./editorial-types";
import { buildFallbackAngles, sanitizeEditorialText } from "./editorial-planner";
import {
  compileEditorialPageHandrawPrompt,
  convertPageLayoutPreservingContent,
  getCuratedHandrawStyles,
} from "./editorial-handraw-bridge";

describe("Editorial Studio — Magazine & Swiss Social Card Engine", () => {
  it("ships 8 curated Editorial + Swiss themes and 6 complete layout recipes", () => {
    expect(EDITORIAL_THEMES).toHaveLength(8);
    expect(EDITORIAL_LAYOUTS).toHaveLength(7);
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

  it("compiles Handraw style-reference prompts with strict reference isolation and converts layouts without injecting dummy text", () => {
    const styles = getCuratedHandrawStyles();
    expect(styles.length).toBeGreaterThanOrEqual(6);

    const cover = createBlankEditorialPage("cover", 1);
    cover.title = "零下40℃的雾\n不是烟，是冰";
    cover.subtitle = "热词里的冒烟其实是水汽直接凝成冰晶";
    cover.items = [{ title: "冰雾形成", detail: "极寒空气让水汽瞬间凝华成微小冰晶" }];

    // Switching cover -> comparison must preserve real Mohe content, NEVER inject dummy copy
    const converted = convertPageLayoutPreservingContent(cover, "comparison");
    expect(converted.layout).toBe("comparison");
    expect(converted.comparisons?.[0].right).toContain("极寒空气");
    expect(JSON.stringify(converted)).not.toContain("一口气吐完 800 字");

    // Illustration mode includes reference isolation when style ref image is attached
    const illusPrompt = compileEditorialPageHandrawPrompt({
      page: cover,
      deckTopic: "黑龙江漠河-40℃冻冒烟了",
      styleId: styles[0].id,
      mode: "illustration",
      hasStyleReferenceImage: true,
    });
    expect(illusPrompt.prompt).toContain("漠河");
    expect(illusPrompt.prompt).toContain("仅用于参考画风");

    // Graphic-text mode includes title + graphic-text integration
    const fullCardPrompt = compileEditorialPageHandrawPrompt({
      page: cover,
      deckTopic: "黑龙江漠河-40℃冻冒烟了",
      styleId: styles[0].id,
      mode: "graphic-text",
      hasStyleReferenceImage: true,
    });
    expect(fullCardPrompt.prompt).toContain("零下40℃的雾");
    expect(fullCardPrompt.prompt).toContain("图文一体");
  });
});
