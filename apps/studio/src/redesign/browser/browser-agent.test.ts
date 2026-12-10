import { beforeEach, describe, expect, it, vi } from "vitest";
import * as saiosApi from "../../saios/saios-api";
import {
  BUILTIN_BROWSER_BOOKMARKS,
  adaptGoalForCurrentPage,
  addCustomBookmark,
  classifyBrowserActionRiskLocal,
  deleteCustomBookmark,
  describeCurrentPagePlatform,
  detectBrowserActionStall,
  detectDialogueBrowserIntent,
  executePlannedBrowserAction,
  formatSnapshotForLlm,
  getAnalyticsSyncPreset,
  parseDownloadedSheetBase64,
  parsePlannedBrowserAction,
  planNextBrowserAction,
  readBrowserBookmarks,
  resolveClickCoordinates,
  resolveDraftPlaceholders,
} from "./browser-agent";
import { listOpsRecords } from "../ops-analytics/ops-analytics-store";
import type { BrowserPageSnapshot } from "./browser-types";

const backing = new Map<string, string>();
beforeEach(() => {
  backing.clear();
  const storage = {
    getItem: (key: string) => backing.get(key) ?? null,
    setItem: (key: string, value: string) => void backing.set(key, value),
    removeItem: (key: string) => void backing.delete(key),
  };
  (globalThis as { localStorage?: unknown }).localStorage = storage;
  (globalThis as { window?: unknown }).window = {
    localStorage: storage,
    dispatchEvent: () => true,
  };
});

const SAMPLE_SNAP: BrowserPageSnapshot = {
  tabId: "tab-1",
  url: "https://creator.xiaohongshu.com/publish/publish",
  title: "小红书创作服务平台",
  textSummary: "上传图文 填写标题 正文 发布笔记",
  hasCaptchaOrVerify: false,
  hasLoginPrompt: false,
  elements: [
    {
      refId: "e1",
      tag: "input",
      role: "",
      inputType: "file",
      label: "上传图片",
      placeholder: "",
      value: "",
      href: "",
      x: 200,
      y: 180,
      width: 120,
      height: 40,
      isFileInput: true,
      disabled: false,
    },
    {
      refId: "e2",
      tag: "button",
      role: "button",
      inputType: "",
      label: "发布笔记",
      placeholder: "",
      value: "",
      href: "",
      x: 420,
      y: 620,
      width: 96,
      height: 36,
      isFileInput: false,
      disabled: false,
    },
  ],
};

describe("内置浏览器 AI 执行器、安全门禁与对话路由", () => {
  it("内置常用创作平台书签并支持自定义增删", () => {
    expect(BUILTIN_BROWSER_BOOKMARKS.length).toBeGreaterThanOrEqual(7);
    const added = addCustomBookmark("我的测试站", "https://example.com");
    expect(added[0].name).toBe("我的测试站");
    const afterDel = deleteCustomBookmark(added[0].id);
    expect(afterDel.some((b) => b.name === "我的测试站")).toBe(false);
    expect(readBrowserBookmarks().length).toBe(BUILTIN_BROWSER_BOOKMARKS.length);
  });

  it("精准识别对话中的内置浏览器直执意图，不误伤普通聊天", () => {
    const xhs = detectDialogueBrowserIntent("用内置浏览器打开小红书帮我上传封面并填草稿");
    expect(xhs?.url).toContain("xiaohongshu.com");
    expect(xhs?.goal).toContain("上传封面");

    const directUrl = detectDialogueBrowserIntent("帮我用浏览器打开 https://mp.weixin.qq.com/");
    expect(directUrl?.url).toBe("https://mp.weixin.qq.com/");

    expect(detectDialogueBrowserIntent("帮我写一段关于秋日书店的文案")).toBeNull();
    expect(detectDialogueBrowserIntent("小红书上什么风格的封面最受欢迎？")).toBeNull();
  });

  it("高危动作（发布笔记/自定义发布组件/支付/删除）默认强制拦截等待批准", async () => {
    expect(classifyBrowserActionRiskLocal("click", "发布笔记").requiresApproval).toBe(true);
    expect(classifyBrowserActionRiskLocal("click", "发布 (xhs-publish-btn)").requiresApproval).toBe(true);
    expect(classifyBrowserActionRiskLocal("click", "上传图文").requiresApproval).toBe(false);
    expect(classifyBrowserActionRiskLocal("click", "上传图片").requiresApproval).toBe(false);

    const outcome = await executePlannedBrowserAction({
      action: {
        action: "click",
        refId: "e2",
        thought: "草稿已填完，点击发布笔记",
        summary: "点击发布笔记",
      },
      snapshot: SAMPLE_SNAP,
      approved: false,
    });
    expect(outcome.status).toBe("paused");
    expect(outcome.pauseReason).toBe("approval");

    const customPublishSnap: BrowserPageSnapshot = {
      ...SAMPLE_SNAP,
      elements: [
        ...SAMPLE_SNAP.elements,
        {
          refId: "e3",
          tag: "xhs-publish-btn",
          role: "button",
          inputType: "",
          label: "发布 (xhs-publish-btn)",
          placeholder: "",
          value: "",
          href: "",
          x: 596,
          y: 642,
          width: 120,
          height: 40,
          isFileInput: false,
          disabled: false,
        },
      ],
    };
    const customOutcome = await executePlannedBrowserAction({
      action: {
        action: "click",
        refId: "e3",
        thought: "点击底部发布组件",
        summary: "发布图文笔记",
      },
      snapshot: customPublishSnap,
      approved: false,
    });
    expect(customOutcome.status).toBe("paused");
    expect(customOutcome.pauseReason).toBe("approval");
  });

  it("命中人机验证或登录页时强制暂停交由人工接管", async () => {
    const captchaOutcome = await executePlannedBrowserAction({
      action: { action: "click", refId: "e1", thought: "", summary: "点击上传" },
      snapshot: { ...SAMPLE_SNAP, hasCaptchaOrVerify: true },
    });
    expect(captchaOutcome.status).toBe("paused");
    expect(captchaOutcome.pauseReason).toBe("captcha_or_verify");

    const loginOutcome = await executePlannedBrowserAction({
      action: { action: "click", refId: "e1", thought: "", summary: "点击上传" },
      snapshot: { ...SAMPLE_SNAP, hasLoginPrompt: true },
    });
    expect(loginOutcome.status).toBe("paused");
    expect(loginOutcome.pauseReason).toBe("login");
  });

  it("压缩 @e1 元素快照与解析 LLM JSON 动作", () => {
    const promptBlock = formatSnapshotForLlm(SAMPLE_SNAP);
    expect(promptBlock).toContain("[e1] <input type=file>");
    expect(promptBlock).toContain("(FILE_INPUT)");
    expect(promptBlock).toContain("[e2] <button>");

    const parsed = parsePlannedBrowserAction(
      '```json\n{"thought":"选择文件框","summary":"上传封面图","action":"upload_files","refId":"@e1","files":["D:/a.png"]}\n```',
    );
    expect(parsed.action).toBe("upload_files");
    expect(parsed.refId).toBe("e1");
    expect(parsed.files).toEqual(["D:/a.png"]);

    // 兼容模型仅输出开头 ```json 未闭合代码围栏与尾逗号
    const unclosed = parsePlannedBrowserAction(
      '```json\n{"thought":"切上传图文","summary":"点击上传图文","action":"click","refId":"e4",}',
    );
    expect(unclosed.action).toBe("click");
    expect(unclosed.refId).toBe("e4");

    // 兼容 Windows 路径未转义反斜杠与 {{DRAFT_TITLE}} / {{DRAFT_BODY}} 占位符自动替换
    const winPath = parsePlannedBrowserAction(
      '{"thought":"上传","summary":"上传贴图","action":"upload_files","refId":"e1","files":["C:\\Users\\a\\img.png"]}',
    );
    expect(winPath.files?.[0]).toContain("img.png");

    const resolved = resolveDraftPlaceholders(
      { action: "type", refId: "e2", text: "{{DRAFT_TITLE}}", thought: "", summary: "填标题" },
      { draftTitle: "早睡失败小猫", draftBody: "正文内容", attachedFiles: ["C:/a.png"] },
    );
    expect(resolved.text).toBe("早睡失败小猫");
  });

  it("视觉模式支持解析 0-1000 归一化坐标与像素坐标并安全换算到视口范围", () => {
    const parsed = parsePlannedBrowserAction(
      '{"thought":"点右上角关闭图标","summary":"关闭引导弹窗","action":"click","x":500,"y":250}',
    );
    expect(parsed.action).toBe("click");
    expect(parsed.x).toBe(500);
    expect(parsed.y).toBe(250);
    expect(parsed.coordSpace).toBe("norm1000");

    expect(resolveClickCoordinates(parsed, { width: 1200, height: 800 })).toEqual({
      x: 600,
      y: 200,
    });
    expect(
      resolveClickCoordinates({ x: 9999, y: -50, coordSpace: "viewport" }, { width: 1000, height: 600 }),
    ).toEqual({
      x: 998,
      y: 2,
    });
  });

  it("用户切到微信公众号后台时动态以当前页为准，并能从 targetUrl/text 中挽救导航网址", () => {
    const info = describeCurrentPagePlatform("https://mp.weixin.qq.com/cgi-bin/home?t=home/index");
    expect(info.isRealPage).toBe(true);
    expect(info.label).toBe("微信公众号后台");

    const adapted = adaptGoalForCurrentPage(
      "将高颜值图文套图与正文填入小红书草稿箱（请人工核对后再发布）",
      "https://mp.weixin.qq.com/cgi-bin/home?t=home/index",
    );
    expect(adapted).toContain("微信公众号后台");
    expect(adapted).toContain("严禁跳转离开当前页面");

    const rescued = parsePlannedBrowserAction(
      '{"thought":"打开链接","summary":"打开公众号","action":"navigate","targetUrl":"https://mp.weixin.qq.com/"}',
    );
    expect(rescued.url).toBe("https://mp.weixin.qq.com/");
  });

  it("模型可通过 extract_ops_analytics 动作直接抽取当前页表格并免确认入库运营复盘库", async () => {
    const parsed = parsePlannedBrowserAction(
      '{"thought":"页面已展示笔记分析表","summary":"提取并保存运营数据","action":"extract_ops_analytics"}',
    );
    expect(parsed.action).toBe("extract_ops_analytics");

    const xhsPreset = getAnalyticsSyncPreset("xhs");
    expect(xhsPreset.targetUrl).toContain("statistics/data-analysis");
    const wechatPreset = getAnalyticsSyncPreset("wechat");
    expect(wechatPreset.targetUrl).toContain("mp.weixin.qq.com");

    const analyticsSnap: BrowserPageSnapshot = {
      ...SAMPLE_SNAP,
      url: "https://creator.xiaohongshu.com/statistics/data-analysis",
      title: "小红书笔记分析",
      textSummary: [
        "笔记标题\t发布时间\t曝光数\t观看数\t封面点击率\t点赞\t收藏\t涨粉",
        "哈尔滨冰雕省钱动线实测\t2026-12-08\t12500\t1620\t12.9%\t145\t89\t32",
        "冬天拍照不冻手攻略\t2026-12-06\t6400\t780\t11.2%\t56\t41\t14",
      ].join("\n"),
    };

    const outcome = await executePlannedBrowserAction({
      action: parsed,
      snapshot: analyticsSnap,
      approved: false,
    });
    expect(outcome.status).toBe("executed");
    expect(outcome.detail).toContain("2 条小红书运营数据");

    const stored = await listOpsRecords();
    expect(stored.length).toBe(2);
    expect(stored[0].title).toBe("哈尔滨冰雕省钱动线实测");
    expect(stored[0].impressions).toBe(12500);
    expect(stored[0].views).toBe(1620);
    expect(stored[0].coverCtrPct).toBe(12.9);
    expect(stored[0].newFollowers).toBe(32);

    // 验证无硬编码拦截：planNextBrowserAction 真实把导出按钮与下载状态交给模型动态规划
    const importAction = parsePlannedBrowserAction(
      '{"thought":"已捕获导出报表，全量导入","summary":"导入导出报表","action":"import_downloaded_sheet"}',
    );
    expect(importAction.action).toBe("import_downloaded_sheet");

    const csvSample = [
      "笔记基础信息\t曝光\t观看\t封面点击率\t点赞\t收藏\t评论\t涨粉",
      "22亿之后，极刑落下的那一次 发布于2026-12-09 17:49\t419\t164\t21.20%\t3\t7\t2\t5",
    ].join("\n");
    const utf8Bytes = new TextEncoder().encode(csvSample);
    let binStr = "";
    for (const b of utf8Bytes) binStr += String.fromCharCode(b);
    const parsedExport = await parseDownloadedSheetBase64({
      fileName: "notes-export.tsv",
      bytesBase64: btoa(binStr),
      sourceUrl: "https://creator.xiaohongshu.com/statistics/data-analysis",
    });
    expect(parsedExport.items).toHaveLength(1);
    expect(parsedExport.items[0].draft.favorites).toBe(7);
    expect(parsedExport.items[0].draft.newFollowers).toBe(5);

    const preParsedXls = await parseDownloadedSheetBase64({
      fileName: "wechat-export.xls",
      bytesBase64: "",
      sourceUrl: "https://mp.weixin.qq.com/misc/appmsganalysis",
      sheetRows: [
        ["图文标题", "发表时间", "阅读次数", "完读率", "分享次数"],
        ["22亿之后，极刑落下的那一次", "2026-12-09", "1890", "51.4%", "88"],
      ],
    });
    expect(preParsedXls.detectedPlatform).toBe("wechat");
    expect(preParsedXls.items).toHaveLength(1);
    expect(preParsedXls.items[0].draft.views).toBe(1890);

    const rpcSpy = vi.spyOn(saiosApi, "saiosRpc").mockImplementation(async (cmd) => {
      if (cmd === "model_providers") return { defaultId: "ds", providers: [{ id: "ds", model: "deepseek-flash" }] };
      return { content: '{"thought":"导出表已下载就绪，直接整表导入","summary":"导入小红书导出报表","action":"import_downloaded_sheet"}' };
    });
    try {
      const dynamicPlan = await planNextBrowserAction({
        goal: xhsPreset.goal,
        snapshot: {
          ...analyticsSnap,
          textSummary: csvSample,
        },
        attachedFiles: [],
        history: [],
        lastDownload: {
          path: "C:/data/browser-downloads/notes-export.xlsx",
          fileName: "notes-export.xlsx",
          url: "https://creator.xiaohongshu.com/export",
          finishedAt: Date.now(),
          success: true,
        },
        runStartedAt: Date.now() - 1000,
      });
      expect(rpcSpy).toHaveBeenCalled();
      expect(dynamicPlan.action).toBe("import_downloaded_sheet");
    } finally {
      rpcSpy.mockRestore();
    }
  });

  it("连续两次对同一页面同一目标执行相同动作时触发 Harness 死循环熔断", () => {
    const pageUrl = "https://creator.xiaohongshu.com/statistics/data-analysis";
    const history = [
      {
        id: "s1",
        stepNo: 1,
        action: "click" as const,
        summary: "点击导出按钮",
        thought: "",
        status: "done" as const,
        detail: "已点击 [e5] 导出数据",
        url: pageUrl,
        createdAt: 1,
      },
      {
        id: "s2",
        stepNo: 2,
        action: "click" as const,
        summary: "点击导出按钮",
        thought: "",
        status: "done" as const,
        detail: "已点击 [e5] 导出数据",
        url: pageUrl,
        createdAt: 2,
      },
    ];

    const blocked = detectBrowserActionStall(history, pageUrl, {
      action: "click",
      refId: "e5",
      thought: "",
      summary: "点击导出按钮",
    });
    expect(blocked).toContain("连续 2 次重复执行");

    const allowedScroll = detectBrowserActionStall(history, pageUrl, {
      action: "scroll",
      deltaY: 400,
      thought: "",
      summary: "向下滚动",
    });
    expect(allowedScroll).toBeNull();

    const allowedDifferentUrl = detectBrowserActionStall(
      history,
      "https://creator.xiaohongshu.com/publish/publish",
      {
        action: "click",
        refId: "e5",
        thought: "",
        summary: "点击导出按钮",
      },
    );
    expect(allowedDifferentUrl).toBeNull();
  });
});
