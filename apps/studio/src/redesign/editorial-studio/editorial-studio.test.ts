import { describe, expect, it, vi } from "vitest";
import * as apiChat from "../../lib/api-chat";
import {
  createBlankEditorialPage,
  createStarterEditorialDeck,
  EDITORIAL_LAYOUTS,
  EDITORIAL_THEMES,
  getEditorialTheme,
} from "./editorial-types";
import {
  buildFallbackAngles,
  deslopEditorialDeck,
  detectEditorialContentKind,
  parseStructuredEditorialBlocks,
  proposeTitleVariantsFromOps,
  sanitizeEditorialText,
  verifyDeckFactGrounding,
} from "./editorial-planner";
import {
  compileEditorialPageHandrawPrompt,
  convertPageLayoutPreservingContent,
  getCuratedHandrawStyles,
  isSoftRefusalImageError,
} from "./editorial-handraw-bridge";
import {
  deriveWechatShortTitle,
  fixEditorialPostCompliance,
  scanEditorialPostCompliance,
} from "./wechat-cover-composer";
import { buildWechatRichTextFromDeck } from "./wechat-richtext-builder";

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

    // Graphic-text mode includes title + graphic-text integration, AND never dumps tutorial checklist onto news cover!
    const fullCardPrompt = compileEditorialPageHandrawPrompt({
      page: cover,
      deckTopic: "黑龙江漠河-40℃冻冒烟了",
      pageIndex: 0,
      styleId: styles[0].id,
      mode: "graphic-text",
      hasStyleReferenceImage: true,
    });
    expect(fullCardPrompt.prompt).toContain("零下40℃的雾");
    expect(fullCardPrompt.prompt).toContain("图文一体");
    expect(fullCardPrompt.prompt).not.toContain("冰雾形成");
    expect(fullCardPrompt.negativePrompt).toContain("教程步骤");
  });

  it("classifies news vs practical topics and parses delimiter-based editorial blocks reliably without JSON fragility", () => {
    expect(detectEditorialContentKind("美众院议员集体为遇害中国厨师默哀")).toBe("story-news");
    expect(detectEditorialContentKind("普通人如何做好小红书图文排版攻略")).toBe("practical-guide");

    const newsAngles = buildFallbackAngles("美众院议员集体为遇害中国厨师默哀");
    expect(JSON.stringify(newsAngles)).not.toContain("照抄");
    expect(JSON.stringify(newsAngles)).not.toContain("避坑");

    const rawBlocks = `
=== PAGE 1 ===
LAYOUT: cover
KICKER: VOL.01 · 一分钟默哀
TITLE: 众议院全体起立\\n为一位中国厨师
SUBTITLE: 42岁、纽约地铁、一名普通厨师的名字被写进国会记录。
SCENE: 肃穆的国会大厅里，众人静立低头默哀，一束暖光洒在空荡的木桌上
FOOTER: 左滑阅读完整纪实 →

=== PAGE 2 ===
LAYOUT: evidence
KICKER: PART 02 · 现场一幕
TITLE: 当地时间12月8日的静默
SUBTITLE: 议员们放下手头议程，起立默哀整整一分钟。
SCENE: 国会大厅的逆光群像剪影与柔和微光
- 议程暂停：现场记录下全体起立的瞬间
- 社区回声：华裔社区与同行纷纷发声悼念
FOOTER: 据公开报道整理

=== PAGE 3 ===
LAYOUT: quote
KICKER: FINALE · 尾声
TITLE: 「一个普通劳动者的名字，值得被认真记住。」
SUBTITLE: 公共记忆的温度，在于不让任何一个无辜生命被轻描淡写。
BODY: 愿他在远方安息，也愿每一份勤恳生活都能被温柔保护。
SCENE: 纽约清晨微光中的街角小餐馆与一盏暖灯
FOOTER: 云章纪实手记

=== POST ===
POST_TITLE: 众议院全体起立，为一位42岁中国厨师默哀
POST_BODY: 放下情绪转述，用 3 页静谧手绘记下这一幕。
POST_TAGS: 真实故事 人物纪实 深度观察
`;

    const parsed = parseStructuredEditorialBlocks(rawBlocks, {
      topic: "美众院议员集体为遇害中国厨师默哀",
      angle: newsAngles[0],
    });
    expect(parsed).not.toBeNull();
    expect(parsed?.pages).toHaveLength(3);
    expect(parsed?.pages[0].title).toContain("众议院全体起立");
    expect(parsed?.pages[0].imagePrompt).toContain("国会大厅");
    expect(parsed?.postTitle).toContain("中国厨师默哀");
    expect(JSON.stringify(parsed)).not.toContain("先避坑");
    expect(JSON.stringify(parsed)).not.toContain("照着做的");
  });

  it("detects image-model soft refusals and strips dense body text on simplifyBody retry", () => {
    expect(isSoftRefusalImageError("图生图错误（HTTP 502）：模型未生成媒体，仅返回文本: 这一张我没能生成出来")).toBe(
      true,
    );
    expect(isSoftRefusalImageError("Connection refused")).toBe(false);

    const compPage = createBlankEditorialPage("comparison", 5);
    compPage.title = "热搜上的惊叹号，卷宗里的句号";
    compPage.subtitle = "同一件事，在信息流里是一个数字，在现实里是许多人的许多年。";
    compPage.comparisons = [{ left: "极刑被读作解气", right: "层层复核与漫长追赃" }];

    const fullPrompt = compileEditorialPageHandrawPrompt({
      page: compPage,
      deckTopic: "热点司法事件",
      pageIndex: 4,
      styleId: "FE-006",
      mode: "graphic-text",
      hasStyleReferenceImage: true,
    });
    expect(fullPrompt.prompt).toContain("层层复核");

    const simplifiedPrompt = compileEditorialPageHandrawPrompt({
      page: compPage,
      deckTopic: "热点司法事件",
      pageIndex: 4,
      styleId: "FE-006",
      mode: "graphic-text",
      hasStyleReferenceImage: true,
      simplifyBody: true,
    });
    expect(simplifiedPrompt.prompt).toContain("热搜上的惊叹号，卷宗里的句号");
    expect(simplifiedPrompt.prompt).not.toContain("层层复核");
    expect(simplifiedPrompt.prompt).not.toContain("极刑被读作解气");
  });

  it("derives crisp <=12 char WeChat 1:1 short titles and cleans post compliance risks", () => {
    expect(deriveWechatShortTitle("22亿之后，\n极刑落下的那一次")).toBe("22亿之后");
    expect(deriveWechatShortTitle("「为什么你的图文一眼像 AI 做的？」").length).toBeLessThanOrEqual(12);

    const dirty = {
      postTitle: "全网第一的小红书排版攻略",
      postBody: "跟着学让你月入过万，加微信领资料！",
      postTags: ["干货", "稳赚不赔"],
    };
    const hits = scanEditorialPostCompliance(dirty);
    expect(hits.length).toBeGreaterThanOrEqual(3);

    const fixed = fixEditorialPostCompliance(dirty);
    expect(scanEditorialPostCompliance(fixed)).toHaveLength(0);
    expect(fixed.postTitle).not.toContain("全网第一");
    expect(fixed.postBody).not.toContain("加微信");
  });

  it("renders WeChat OA inline-CSS rich-text HTML without <style>/class/<pre> and escapes HTML safely", () => {
    const deck = createStarterEditorialDeck();
    deck.themeId = "midnight-ink";
    deck.postTitle = "测试<script>标题";
    deck.pages[0].title = "杂志标题 & 细节";

    const richWithHints = buildWechatRichTextFromDeck(deck, { includeImagePlaceholders: true });
    expect(richWithHints.html).toContain("<section style=");
    expect(richWithHints.html).toContain("<table style=");
    expect(richWithHints.html).not.toContain("<style");
    expect(richWithHints.html).not.toContain("<pre");
    expect(richWithHints.html).not.toContain("class=");
    expect(richWithHints.html).not.toContain("<script>");
    expect(richWithHints.html).toContain("杂志标题 &amp; 细节");
    expect(richWithHints.html).toContain("配图位 P1");
    expect(richWithHints.charCount).toBeGreaterThan(50);

    const richNoHints = buildWechatRichTextFromDeck(deck, { includeImagePlaceholders: false });
    expect(richNoHints.html).not.toContain("配图位 P1");
  });

  it("verifies numeric claims against retrieved fact summary and flags ungrounded figures", () => {
    const deck = {
      ...createStarterEditorialDeck(),
      topic: "漠河零下40度极寒实拍",
      postTitle: "零下40℃的漠河",
      postBody: "今天气温降到40℃，全城共有1280家供暖站连夜运转，供水压力稳定。",
      pages: [
        { ...createBlankEditorialPage(1, "cover"), title: "零下40℃的清晨", subtitle: "户外泼水30秒内结冰" },
        { ...createBlankEditorialPage(2, "evidence"), title: "街头实测", subtitle: "早市摊主穿两层绒裤出摊", items: [] },
      ],
    };

    const report = verifyDeckFactGrounding(deck, "据气象台实测，漠河最低气温跌破40℃，室外热水泼洒可在短时间内迅速冻结。");
    expect(report.hasSources).toBe(true);
    expect(report.verifiedClaims).toContain("40℃");
    expect(report.ungroundedClaims).toContain("1280家");
    expect(report.note).toContain("1280家");

    const cleanReport = verifyDeckFactGrounding(
      deck,
      "漠河实测气温零下40℃，1280家供暖站全力保供。",
    );
    expect(cleanReport.ungroundedClaims).toHaveLength(0);
    expect(cleanReport.note).toContain("核验通过");
  });

  it("deslops deck copy cleanly via deslopEditorialDeck and returns deterministic ops title variants", async () => {
    const spy = vi.spyOn(apiChat, "chatComplete").mockRejectedValueOnce(new Error("offline"));
    const deck = createStarterEditorialDeck();
    deck.topic = "哈尔滨冰雪现场见闻";
    deck.postBody = "值得一提的是，这波暴雪的背后是寒潮南下，建议收藏这篇记录！";

    const res = await deslopEditorialDeck(deck);
    expect(res.engine).toBe("local");
    expect(res.afterPostBody).not.toContain("值得注意的是");
    expect(res.afterPostBody).not.toContain("的背后是");
    expect(res.afterPostBody).not.toContain("建议收藏");

    spy.mockResolvedValueOnce({
      text: '["零下20℃的早班车：松花江边谁还在清雪","大雪封路第3天，早市摊主反而多了","我在哈尔滨雪地里拍到的三个普通瞬间"]',
    } as never);
    const titles = await proposeTitleVariantsFromOps(deck, "- 公众号高阅读标题样本：早市摊主的凌晨4点");
    expect(titles).toHaveLength(3);
    expect(titles[0]).toContain("早班车");
    spy.mockRestore();
  });
});
