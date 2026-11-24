import { beforeEach, describe, expect, it } from "vitest";
import {
  composeHanddrawPrompts,
  deleteHandrawCombo,
  getColorResource,
  getLayoutResource,
  getStyleResource,
  handrawColorCategories,
  handrawImageSrc,
  handrawLayoutCategories,
  handrawStyleCategories,
  isValidColorId,
  isValidLayoutId,
  isValidStyleId,
  readHandrawCombos,
  readHandrawFavorites,
  saveHandrawCombo,
  searchHandrawColors,
  searchHandrawLayouts,
  searchHandrawStyles,
  toggleHandrawFavorite,
  FREE_LAYOUT_ID,
  HANDRAW_COLORS,
  HANDRAW_LAYOUTS,
  HANDRAW_RESOURCE_VERSION,
  HANDRAW_STYLES,
  NATURAL_COLOR_ID,
} from "./handraw-resources";

const backing = new Map<string, string>();
beforeEach(() => {
  backing.clear();
  (globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (key: string) => backing.get(key) ?? null,
    setItem: (key: string, value: string) => void backing.set(key, value),
    removeItem: (key: string) => void backing.delete(key),
  };
});

describe("资源目录（固定版本快照）", () => {
  it("全量 372 画风 / 170 图型 / 36 配色，编号唯一", () => {
    expect(HANDRAW_STYLES).toHaveLength(372);
    expect(HANDRAW_LAYOUTS).toHaveLength(170);
    expect(HANDRAW_COLORS).toHaveLength(36);
    expect(new Set(HANDRAW_STYLES.map((style) => style.id)).size).toBe(372);
    expect(new Set(HANDRAW_LAYOUTS.map((layout) => layout.id)).size).toBe(170);
    expect(new Set(HANDRAW_COLORS.map((color) => color.id)).size).toBe(36);
  });

  it("保留原编号与署名，缺特征文本的画风用英文名兜底", () => {
    const fb4 = getStyleResource("FB-004");
    expect(fb4?.category).toBe("经典绘本叙事");
    expect(fb4?.image).toContain("FB/FB-004.webp");
    const fa3 = getStyleResource("FA-003");
    expect(fa3?.reference.length ?? 0).toBeGreaterThan(0);
    for (const style of HANDRAW_STYLES) {
      expect(Boolean(style.featuresZh) || style.enName.length > 0).toBe(true);
    }
    expect(getLayoutResource("SC-001")?.zhName).toContain("社媒");
    expect(getColorResource("C-10")?.zhName).toBe("鼠尾草绿");
    expect(HANDRAW_RESOURCE_VERSION).toMatch(/^handraw@/);
  });

  it("伪编号与样图 URL", () => {
    expect(isValidLayoutId(FREE_LAYOUT_ID)).toBe(true);
    expect(isValidColorId(NATURAL_COLOR_ID)).toBe(true);
    expect(isValidStyleId("XX-999")).toBe(false);
    expect(handrawImageSrc("images/colors/C-01.webp")).toBe("/handraw/v1/images/colors/C-01.webp");
  });

  it("分类清单非空", () => {
    expect(handrawStyleCategories().length).toBeGreaterThanOrEqual(9);
    expect(handrawLayoutCategories()).toContain("漫画分镜");
    expect(handrawColorCategories()).toContain("经典蓝系");
  });
});

describe("编号 / 名称 / 参考 / 分类检索", () => {
  it("按编号检索画风与图型、配色", () => {
    expect(searchHandrawStyles({ query: "fb-004" }).map((style) => style.id)).toContain("FB-004");
    expect(searchHandrawLayouts({ query: "SC-001" }).map((layout) => layout.id)).toContain("SC-001");
    expect(searchHandrawColors({ query: "鼠尾草" }).map((color) => color.id)).toContain("C-10");
  });

  it("按参考作者（别名）与分类检索", () => {
    expect(searchHandrawStyles({ query: "Sempé" }).map((style) => style.id)).toContain("FA-003");
    const storyboard = searchHandrawLayouts({ category: "漫画分镜" });
    expect(storyboard.length).toBeGreaterThan(0);
    expect(storyboard.every((layout) => layout.category === "漫画分镜")).toBe(true);
  });

  it("收藏筛选与收藏开关", () => {
    toggleHandrawFavorite("style", "FA-001");
    expect(readHandrawFavorites().style).toContain("FA-001");
    const onlyFavorites = searchHandrawStyles({ favoritesOnly: true }, readHandrawFavorites().style);
    expect(onlyFavorites.map((style) => style.id)).toContain("FA-001");
    toggleHandrawFavorite("style", "FA-001");
    expect(readHandrawFavorites().style).not.toContain("FA-001");
    // 目录外编号不进收藏
    toggleHandrawFavorite("style", "XX-999");
    expect(readHandrawFavorites().style).not.toContain("XX-999");
  });
});

describe("中英文提示词组合", () => {
  const base = {
    themeZh: "旧书交换日，两个人在窗边交换书本",
    styleId: "FB-004",
    layoutId: "SC-001",
    colorId: "C-10",
    usage: "titled-cover" as const,
  };

  it("带标题封面：上部留标题区，文字由画布排版", () => {
    const result = composeHanddrawPrompts(base);
    expect(result.promptZh).toContain("画面主题：旧书交换日");
    expect(result.promptZh).toContain("FB-004".length ? "手绘画风：" : "");
    expect(result.promptZh).toContain("文字将由画布另行排版");
    expect(result.warnings).toEqual([]);
  });

  it("英文提示词带主题翻译；未翻译时标注中文原文状态", () => {
    const withEn = composeHanddrawPrompts({ ...base, themeEn: "used-book swap day" });
    expect(withEn.promptEn).toContain("Theme: used-book swap day");
    expect(withEn.promptEn).toContain("Hand-drawn style:");
    const withoutEn = composeHanddrawPrompts(base);
    expect(withoutEn.promptEn).toContain("中文原文，尚未翻译");
  });

  it("纯插画与海报使用各自规则，文字仍由画布排版", () => {
    expect(composeHanddrawPrompts({ ...base, usage: "illustration" }).promptZh).toContain("不要出现任何文字");
    expect(composeHanddrawPrompts({ ...base, usage: "poster" }).promptZh).toContain("可编辑图层");
  });

  it("自由插画与由主题决定的配色正确省略段落", () => {
    const free = composeHanddrawPrompts({ ...base, layoutId: FREE_LAYOUT_ID, colorId: NATURAL_COLOR_ID });
    expect(free.promptZh).toContain("单幅插画");
    expect(free.promptZh).not.toContain("配色：");
  });

  it("失效编号给 warning 并跳过该段（不阻断组合与检索）", () => {
    const result = composeHanddrawPrompts({ ...base, styleId: "XX-999", colorId: "C-404" });
    expect(result.promptZh).not.toContain("手绘画风：");
    expect(result.promptZh).not.toContain("配色：");
    expect(result.warnings).toHaveLength(2);
    expect(result.warnings[0]).toContain("XX-999");
  });

  it("清除单项（空串）与空主题行为", () => {
    const cleared = composeHanddrawPrompts({ ...base, styleId: "", layoutId: "", colorId: "" });
    expect(cleared.promptZh).not.toContain("手绘画风：");
    expect(cleared.warnings).toEqual([]);
    expect(() => composeHanddrawPrompts({ ...base, themeZh: "  " })).toThrow("画面主题");
  });
});

describe("组合保存（本机真实记录）", () => {
  it("保存、应用、删除组合并校验字段", () => {
    const combos = saveHandrawCombo({
      label: "旧书封面",
      styleId: "FB-004",
      layoutId: "SC-001",
      colorId: "C-10",
      usage: "titled-cover",
      ratio: "3:4",
    });
    expect(combos).toHaveLength(1);
    expect(combos[0].label).toBe("旧书封面");
    expect(readHandrawCombos()[0].id).toBe(combos[0].id);
    expect(deleteHandrawCombo(combos[0].id)).toHaveLength(0);
  });

  it("非法组合字段被拒绝", () => {
    saveHandrawCombo({
      label: "坏组合",
      styleId: "FB-004",
      layoutId: "SC-001",
      colorId: "C-10",
      usage: "not-a-usage" as never,
      ratio: "3:4",
    });
    expect(readHandrawCombos()).toHaveLength(0);
  });
});
