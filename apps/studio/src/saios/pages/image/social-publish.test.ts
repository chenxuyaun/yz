import { describe, expect, it } from "vitest";
import {
  buildLocalSocialPublishPlan,
  formatWechatMarkdown,
  formatXhsCopyText,
  getSocialTheme,
  parseSocialPublishAiResponse,
  renderWechatInlineHtml,
  resolveHandrawAccentColor,
} from "./social-publish";
import { getSocialCardDimensions, wrapCanvasText } from "./social-card-canvas";

describe("social-publish engine", () => {
  it("把一段零散长文字本地拆成小红书套图与公众号发稿包", () => {
    const longText = `很多人做 AI 工具最大的误区就是功能堆太多，最后连发一篇小红书都卡住。

其实第一步根本不是研究高级参数，而是先把一段长文字拆成 3 个备选标题和 4 张清晰卡片。

第二步用程序化排版保证汉字 100% 清晰不乱码，再用 Handraw 手绘风格只画无字氛围插画做混搭。

第三步一次性导出整套 PNG 和公众号内联样式正文，10 分钟内发出去，拿到真实读者反馈。`;

    const plan = buildLocalSocialPublishPlan(longText);
    expect(plan.planOrigin).toBe("local");
    expect(plan.xhsTitleOptions).toHaveLength(3);
    expect(plan.xhsTitle.length).toBeLessThanOrEqual(20);
    expect(plan.xhsCards.length).toBeGreaterThanOrEqual(3);
    expect(plan.xhsCards[0].kind).toBe("xhs-cover");
    expect(plan.xhsTags.length).toBeGreaterThanOrEqual(4);
    expect(plan.wechatCover.kind).toBe("wechat-cover");
    expect(plan.wechatTitle.length).toBeLessThanOrEqual(32);
    expect(plan.wechatDigest.length).toBeLessThanOrEqual(120);

    const xhsCopy = formatXhsCopyText(plan);
    expect(xhsCopy).toContain(plan.xhsTitle);
    expect(xhsCopy).toContain("#");

    const wxMd = formatWechatMarkdown(plan);
    expect(wxMd).toContain(plan.wechatTitle);
  });

  it("严格校验并截断 AI 返回的双平台拆稿 JSON", () => {
    const aiRaw = {
      xhsTitleOptions: [
        { angle: "痛点", text: "这是一个故意写得非常非常非常非常长超过二十字的小红书标题测试" },
        { angle: "数字", text: "3步搞定公众号与小红书" },
      ],
      xhsCaption: "亲测 10 分钟就能把一篇笔记变成双平台图文！",
      xhsTags: ["#AI工具", "小红书运营"],
      xhsCover: {
        badge: "实测有效",
        title: "长文秒变高赞套图",
        subtitle: "Handraw 手绘 + 清晰排版",
        bullets: ["零乱码", "双平台一键导"],
        highlight: "先收藏再看",
        sceneHint: "极简温暖手绘书桌插画，无文字",
      },
      xhsBodyCards: [
        {
          badge: "PART 01",
          title: "为什么纯 AI 出字会糊",
          bullets: ["把画面和文字拆开", "AI 画氛围，程序写清晰汉字"],
          highlight: "解耦后一次过稿",
          sceneHint: "手绘分离图层概念插画",
        },
      ],
      wechatTitle: "如何用 10 分钟把一段笔记变成公众号和小红书双平台图文",
      wechatDigest: "一套可复用的手绘混搭图文工作流。",
      wechatBodyMd: "## 一、痛点\n\n- **清晰文字**不乱码\n\n> 实测有效",
    };

    const plan = parseSocialPublishAiResponse(aiRaw, "原文");
    expect(plan.planOrigin).toBe("ai");
    expect(plan.xhsTitleOptions[0].text.length).toBeLessThanOrEqual(20);
    expect(plan.xhsTags).toEqual(["AI工具", "小红书运营"]);
    expect(plan.xhsCards).toHaveLength(2);
    expect(plan.wechatInlineCards).toHaveLength(1);
  });

  it("公众号富文本编译只使用内联 style 并转义危险标签", () => {
    const html = renderWechatInlineHtml(
      "# 主标题\n\n## 重点拆解\n\n- **高亮词**与 <script>alert(1)</script>\n\n> 一句金句",
      "#2E7D5B",
    );
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<style>");
    expect(html).toContain("&lt;script&gt;");
    expect(html).toContain("border-left:4px solid #2E7D5B");
    expect(html).toContain("<blockquote");
  });

  it("Handraw 配色映射与尺寸规范、Canvas 中文断行稳定", () => {
    const theme = getSocialTheme("cream-journal");
    const accent = resolveHandrawAccentColor("C-01", theme);
    expect(accent.accent).toMatch(/^#[0-9A-Fa-f]{6}$/);

    expect(getSocialCardDimensions("xhs-cover")).toMatchObject({ width: 1080, height: 1440 });
    expect(getSocialCardDimensions("wechat-cover")).toMatchObject({ width: 900, height: 383 });
    expect(getSocialCardDimensions("wechat-inline")).toMatchObject({ width: 1280, height: 720 });

    const wrapped = wrapCanvasText("一二三四五六七八九十", 40, (s) => s.length * 10, 2);
    expect(wrapped).toHaveLength(2);
    expect(wrapped[1].endsWith("…")).toBe(true);
  });
});
