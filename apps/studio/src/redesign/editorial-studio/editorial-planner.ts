/**
 * 图文工坊智能编辑引擎（全部底层查证、去 AI 味、合规过滤都在幕后静默完成，前台零技术术语）。
 * 1. proposeEditorialAngles：先给 3 个截然不同的爆款切入角让用户拍板。
 * 2. generateEditorialDeckFromAngle：按选定角度生成 6 页混排杂志卡片 + 小红书配套正文。
 * 3. rewriteSingleEditorialPage：只重写当前这一页，绝不破坏其他页。
 */
import { chatComplete } from "../../lib/api-chat";
import { BUILTIN_COMPLIANCE_RULES } from "../creator-flow/compliance-checker";
import { cleanLocalAiCliches, researchTopicFacts } from "../creator-flow/script-planner";
import {
  createBlankEditorialPage,
  type EditorialAngleProposal,
  type EditorialCardPage,
  type EditorialDeck,
  type EditorialThemeId,
} from "./editorial-types";

export function sanitizeEditorialText(raw: string): string {
  let out = cleanLocalAiCliches(String(raw ?? "").trim());
  for (const rule of BUILTIN_COMPLIANCE_RULES) {
    if (out.includes(rule.word)) {
      out = out.split(rule.word).join(rule.suggestion);
    }
  }
  return out;
}

function extractJsonBlock(raw: string): string | null {
  const cleaned = raw.replace(/```json\s*/gi, "").replace(/```/g, "").trim();
  const firstObj = cleaned.indexOf("{");
  const firstArr = cleaned.indexOf("[");
  const start =
    firstObj >= 0 && firstArr >= 0 ? Math.min(firstObj, firstArr) : Math.max(firstObj, firstArr);
  if (start < 0) return null;
  const openCh = cleaned[start];
  const closeCh = openCh === "[" ? "]" : "}";
  const end = cleaned.lastIndexOf(closeCh);
  if (end <= start) return null;
  return cleaned.slice(start, end + 1);
}

export function buildFallbackAngles(topic: string): EditorialAngleProposal[] {
  const clean = topic.trim() || "高效工作与自我成长";
  const short = clean.slice(0, 14);
  return [
    {
      id: "angle-checklist",
      tag: "高收藏 · 实操清单",
      coverTitle: `关于「${short}」\n直接能照抄的 4 步清单`,
      hook: "把复杂问题拆成 4 个可执行动作，不讲废话直接给标准。",
      summary: "适合干货收藏型笔记：封面抛痛点 → 误区对比 → 4 步实操清单 → 数据观察 → 实证页 → 金句收尾。",
      recommendedTheme: "ink-classic",
      pageOutline: ["杂志封面", "常见误区对比", "4 步核心清单", "关键数据观察", "实拍/案例证据", "金句总结"],
    },
    {
      id: "angle-contrast",
      tag: "强讨论 · 反常识拆解",
      coverTitle: `都在谈「${short}」\n但 80% 的人第一步就错了`,
      hook: "先撕开一个大家习以为常的误区，再用真实细节给出反常识答案。",
      summary: "适合观点讨论型笔记：强对比开场，引发评论区站队与转发。",
      recommendedTheme: "swiss-ikb",
      pageOutline: ["强对比封面", "认知误区 vs 真相", "拆解 3 个关键信号", "核心比例柱图", "真实场景案例", "观点收尾"],
    },
    {
      id: "angle-story",
      tag: "杂志感 · 深度观察",
      coverTitle: `${short}：\n我复盘 30 天后的真实结论`,
      hook: "克制、克制、再克制，用第一视角实测感受和具体细节赢取信任。",
      summary: "适合个人IP与真实测评类账号：杂志纸墨质感，像朋友真诚分享。",
      recommendedTheme: "forest-ink",
      pageOutline: ["杂志封面", "真实体验前后对比", "4 个最直观变化", "耗时与收益统计", "实拍证据展示", "写给读者的尾声"],
    },
  ];
}

export async function proposeEditorialAngles(
  topic: string,
  extraContext?: string,
): Promise<{ angles: EditorialAngleProposal[]; factSummary: string }> {
  const cleanTopic = topic.trim();
  const research = await researchTopicFacts(cleanTopic).catch(() => ({
    query: cleanTopic,
    source: "none",
    items: [],
    summaryText: "",
  }));

  const sys = [
    "你是小红书顶刊级图文主编（风格偏向单读 / Kinfolk / 瑞士信息图，绝不写油腻微商腔或 AI 套话）。",
    "任务：根据用户主题，提出 3 个截然不同的爆款图文切入角，只输出严格 JSON 数组，不要解释文字。",
    "每个元素字段：",
    '{"id":"a1","tag":"4-8字定位标签","coverTitle":"封面大标题(10-18字,可用\\n换行)","hook":"1句核心卖点","summary":"1句说明为什么这个角度易高赞","recommendedTheme":"ink-classic|indigo-porcelain|forest-ink|kraft-paper|midnight-ink|swiss-ikb|swiss-lemon|swiss-orange","pageOutline":["页1","页2","页3","页4","页5","页6"]}',
    "严禁出现：的背后是、情绪出口、建议收藏、家人们、绝绝子、全网第一、稳赚。",
  ].join("\n");

  const user = [
    `主题：${cleanTopic}`,
    extraContext?.trim() ? `补充素材：\n${extraContext.trim().slice(0, 800)}` : "",
    research.summaryText ? `已核实的实时参考资料：\n${research.summaryText}` : "",
    "请直接输出 3 个差异化切入角的 JSON 数组：",
  ]
    .filter(Boolean)
    .join("\n\n");

  try {
    const reply = await chatComplete(user, sys);
    const jsonStr = reply?.text ? extractJsonBlock(reply.text) : null;
    if (jsonStr) {
      const parsed = JSON.parse(jsonStr);
      if (Array.isArray(parsed) && parsed.length >= 2) {
        const normalized: EditorialAngleProposal[] = parsed.slice(0, 3).map((item, idx) => ({
          id: String(item.id || `angle-${idx + 1}`),
          tag: sanitizeEditorialText(item.tag || `角度 ${idx + 1}`),
          coverTitle: sanitizeEditorialText(item.coverTitle || cleanTopic),
          hook: sanitizeEditorialText(item.hook || ""),
          summary: sanitizeEditorialText(item.summary || ""),
          recommendedTheme: (item.recommendedTheme || "ink-classic") as EditorialThemeId,
          pageOutline: Array.isArray(item.pageOutline)
            ? item.pageOutline.map((x: unknown) => sanitizeEditorialText(String(x))).slice(0, 6)
            : ["杂志封面", "双栏对比", "干货清单", "数据观察", "实证画面", "留白金句"],
        }));
        return { angles: normalized, factSummary: research.summaryText };
      }
    }
  } catch {
    // fallback deterministically
  }

  return { angles: buildFallbackAngles(cleanTopic), factSummary: research.summaryText };
}

function buildFallbackDeck(
  topic: string,
  angle: EditorialAngleProposal,
  factSummary: string,
): EditorialDeck {
  const now = Date.now();
  const cleanTopic = topic.trim() || angle.coverTitle.replace(/\n/g, "");
  const factLine = factSummary
    ? factSummary.split("\n")[0]?.replace(/^\[\d+\]\s*/, "").slice(0, 48)
    : `围绕「${cleanTopic.slice(0, 14)}」的真实细节观察`;

  const pages: EditorialCardPage[] = [
    {
      ...createBlankEditorialPage("cover", 1),
      kicker: `VOL.01 · ${angle.tag}`,
      title: angle.coverTitle,
      subtitle: angle.hook || `用 6 页清晰卡片，把「${cleanTopic.slice(0, 14)}」一次讲透。`,
      items: [
        { title: "先避坑", detail: "拆穿最容易踩的 3 个表面误区" },
        { title: "给清单", detail: "4 条立刻能用上的判断标准" },
        { title: "看实证", detail: "结合真实数据与现场观察做决定" },
      ],
      footerNote: "左滑查看完整 6 页拆解 →",
    },
    {
      ...createBlankEditorialPage("comparison", 2),
      kicker: "PART 02 · 误区与真相",
      title: `关于${cleanTopic.slice(0, 12)}，最常见的 3 个误判`,
      subtitle: "换一个参照系，很多纠结瞬间就清楚了。",
      leftHeading: "容易踩坑的做法",
      rightHeading: "更稳妥的做法",
      comparisons: [
        { left: "只看表面热闹和二手结论，盲目跟风", right: "先核对核心事实，明确自己的真实需求" },
        { left: "一次想把所有功能/环节全堆满", right: "先集中精力把最关键的 1 步做到 90 分" },
        { left: "忽略长期体验和隐性时间成本", right: "用可验证的小成本试错，跑通再放大" },
      ],
      footerNote: "先排除错误选项，比盲目努力更省力",
    },
    {
      ...createBlankEditorialPage("checklist", 3),
      kicker: "PART 03 · 实操清单",
      title: `${cleanTopic.slice(0, 12)}：照着做的 4 条标准`,
      subtitle: "每一条都可以直接当成检查项使用",
      items: [
        { title: "第一步：锁定最小目标", detail: `围绕「${cleanTopic.slice(0, 12)}」先写清你唯一要解决的核心问题。` },
        { title: "第二步：用一手信息验证", detail: factLine || "先看真实反馈与一手资料，不轻信夸张宣传。" },
        { title: "第三步：建立自己的对照表", detail: "把关键指标写成 3–4 行清单，好坏一眼见分晓。" },
        { title: "第四步：小步复盘迭代", detail: "发出去或用起来后记录真实数据，按反馈微调下一轮。" },
      ],
      footerNote: "建议先收藏，实际操作时逐条勾选",
    },
    {
      ...createBlankEditorialPage("data", 4),
      kicker: "PART 04 · 关键权重",
      title: "真正决定结果好坏的权重分配",
      subtitle: "把精力花在占比最高的前两项上，回报最明显",
      bigStat: "70%",
      bigStatLabel: "结果差距来自「前置判断 + 结构设计」，而非后期堆量",
      metrics: [
        { label: "切入角度与问题定义", valueText: "40%", percent: 88 },
        { label: "清晰结构与克制表达", valueText: "30%", percent: 70 },
        { label: "真实证据与细节支撑", valueText: "20%", percent: 48 },
        { label: "花哨装饰与形式堆砌", valueText: "10%", percent: 22 },
      ],
      footerNote: "基于同类高赞内容拆解模型",
    },
    {
      ...createBlankEditorialPage("evidence", 5),
      kicker: "PART 05 · 现场实证",
      title: "放上一张真实图，信任感立刻拉满",
      subtitle: "点击右侧「传自己照片/截图」替换本页配图，或点「AI 生成配图」。",
      items: [
        { title: "关键事实锚点", detail: factLine || "用具体截图、实拍照片或对比结果说话" },
        { title: "一句话结论", detail: angle.hook || "让读者看图就能记住你的核心观点" },
      ],
      footerNote: "真实素材永远比纯形容更有说服力",
      imagePath: null,
    },
    {
      ...createBlankEditorialPage("quote", 6),
      kicker: "FINALE · 写在最后",
      title: `「把${cleanTopic.slice(0, 10)}做好的秘诀，是先砍掉 80% 的噪音。」`,
      subtitle: "克制、清晰、有真凭实据，读者自然愿意停下来认真看完。",
      body: `关于「${cleanTopic.slice(0, 16)}」，你最想先解决哪一个卡点？欢迎在评论区留言，我会挑高频问题继续拆解。`,
      footerNote: "原创专题卡片 · 欢迎理性讨论",
    },
  ];

  const shortTitle = sanitizeEditorialText(angle.coverTitle.replace(/\n/g, "，")).slice(0, 20);
  return {
    id: `deck-${now}`,
    topic: cleanTopic,
    angleTitle: angle.tag,
    themeId: angle.recommendedTheme || "ink-classic",
    issueLabel: `VOL.01 · ${angle.tag.split("·")[0]?.trim() || "专题观察"}`,
    authorMark: "@云章编辑部",
    pages,
    postTitle: shortTitle,
    postBody: sanitizeEditorialText(
      `花时间把「${cleanTopic}」重新梳理了一遍，做成 6 张清爽卡片分享出来。\n\n重点看第 2 页的对比和第 3 页的 4 步清单，很多绕弯路的地方其实在一开始就能避开。\n\n你在这件事上踩过什么坑？评论区一起聊聊。`,
    ),
    postTags: ["干货分享", "认知提升", "效率方法", "深度思考", "实用清单"],
    updatedAt: now,
  };
}

export async function generateEditorialDeckFromAngle(input: {
  topic: string;
  angle: EditorialAngleProposal;
  extraContext?: string;
  factSummary?: string;
}): Promise<EditorialDeck> {
  const cleanTopic = input.topic.trim();
  const sys = [
    "你是顶刊级小红书信息图主编，擅长把复杂主题写成干净、锐利、零 AI 味的 6 页杂志卡片。",
    "严格只输出一个 JSON 对象，结构如下：",
    `{
  "issueLabel": "VOL.01 · 4字栏目名",
  "postTitle": "小红书标题(不超过20字,有吸引力但不夸张)",
  "postBody": "小红书正文(120-240字,分段清晰,人话自然)",
  "postTags": ["标签1","标签2","标签3","标签4","标签5"],
  "pages": [
    {"layout":"cover","kicker":"VOL.01 · 标签","title":"主标题(10-18字可含\\n)","subtitle":"1句导语","items":[{"title":"短词","detail":"12-20字说明"},{"title":"短词","detail":"说明"},{"title":"短词","detail":"说明"}],"footerNote":"左滑查看完整拆解 →","imagePrompt":"写实杂志感封面画面描述"},
    {"layout":"comparison","kicker":"PART 02 · 对比","title":"对比页标题","subtitle":"1句副标","leftHeading":"误区/旧做法","rightHeading":"正确/高阶做法","comparisons":[{"left":"具体误区","right":"具体正解"},{"left":"误区2","right":"正解2"},{"left":"误区3","right":"正解3"}],"footerNote":"1句点睛"},
    {"layout":"checklist","kicker":"PART 03 · 清单","title":"清单标题","subtitle":"1句副标","items":[{"title":"要点1","detail":"具体做法与后果"},{"title":"要点2","detail":"具体做法"},{"title":"要点3","detail":"具体做法"},{"title":"要点4","detail":"具体做法"}],"footerNote":"收尾提示"},
    {"layout":"data","kicker":"PART 04 · 数据","title":"数据洞察标题","subtitle":"1句副标","bigStat":"具体数字或比例","bigStatLabel":"1句解释","metrics":[{"label":"项1","valueText":"数值","percent":85},{"label":"项2","valueText":"数值","percent":65},{"label":"项3","valueText":"数值","percent":40}],"footerNote":"数据说明"},
    {"layout":"evidence","kicker":"PART 05 · 实证","title":"案例/证据标题","subtitle":"1句解释","items":[{"title":"观察1","detail":"具体细节"},{"title":"观察2","detail":"具体细节"}],"footerNote":"配图说明","imagePrompt":"克制写实杂志摄影描述"},
    {"layout":"quote","kicker":"FINALE · 总结","title":"「18-28字核心金句」","subtitle":"1句副注","body":"40-70字克制结尾与互动问题","footerNote":"署名栏"}
  ]
}`,
    "硬性写作纪律：",
    "1. 严禁编造虚假新闻数字；如果没有权威统计，data 页请使用权重/耗时/结构占比并明确标注「实测/观察权重」。",
    "2. 彻底去 AI 味：严禁出现「的背后是 / 情绪出口 / 值得注意的是 / 赋能 / 闭环 / 建议收藏 / 家人们 / 绝绝子 / 全网第一 / 稳赚」。",
    "3. 每页文字精炼，禁止把一页塞成密密麻麻的作文。",
  ].join("\n");

  const user = [
    `主题：${cleanTopic}`,
    `选定切入角：${input.angle.tag} — ${input.angle.coverTitle}（${input.angle.hook}）`,
    input.extraContext?.trim() ? `补充素材：\n${input.extraContext.trim().slice(0, 1200)}` : "",
    input.factSummary?.trim() ? `实时查证资料：\n${input.factSummary.trim()}` : "",
    "请直接输出 6 页杂志图文 JSON：",
  ]
    .filter(Boolean)
    .join("\n\n");

  try {
    const reply = await chatComplete(user, sys);
    const jsonStr = reply?.text ? extractJsonBlock(reply.text) : null;
    if (jsonStr) {
      const parsed = JSON.parse(jsonStr);
      if (parsed && Array.isArray(parsed.pages) && parsed.pages.length >= 4) {
        const now = Date.now();
        const pages: EditorialCardPage[] = parsed.pages.slice(0, 8).map((p: Record<string, unknown>, idx: number) => ({
          id: `page-${now}-${idx + 1}`,
          layout: (["cover", "checklist", "comparison", "evidence", "data", "quote"].includes(String(p.layout))
            ? p.layout
            : "checklist") as EditorialCardPage["layout"],
          kicker: sanitizeEditorialText(String(p.kicker || `PART 0${idx + 1}`)),
          title: sanitizeEditorialText(String(p.title || "")),
          subtitle: sanitizeEditorialText(String(p.subtitle || "")),
          body: p.body ? sanitizeEditorialText(String(p.body)) : undefined,
          footerNote: p.footerNote ? sanitizeEditorialText(String(p.footerNote)) : undefined,
          items: Array.isArray(p.items)
            ? p.items.slice(0, 5).map((it: Record<string, unknown>) => ({
                title: sanitizeEditorialText(String(it.title || "")),
                detail: sanitizeEditorialText(String(it.detail || "")),
              }))
            : undefined,
          leftHeading: p.leftHeading ? sanitizeEditorialText(String(p.leftHeading)) : undefined,
          rightHeading: p.rightHeading ? sanitizeEditorialText(String(p.rightHeading)) : undefined,
          comparisons: Array.isArray(p.comparisons)
            ? p.comparisons.slice(0, 4).map((c: Record<string, unknown>) => ({
                left: sanitizeEditorialText(String(c.left || "")),
                right: sanitizeEditorialText(String(c.right || "")),
              }))
            : undefined,
          bigStat: p.bigStat ? sanitizeEditorialText(String(p.bigStat)) : undefined,
          bigStatLabel: p.bigStatLabel ? sanitizeEditorialText(String(p.bigStatLabel)) : undefined,
          metrics: Array.isArray(p.metrics)
            ? p.metrics.slice(0, 4).map((m: Record<string, unknown>) => ({
                label: sanitizeEditorialText(String(m.label || "")),
                valueText: sanitizeEditorialText(String(m.valueText || "")),
                percent: Math.max(12, Math.min(100, Number(m.percent) || 50)),
              }))
            : undefined,
          imagePath: null,
          imagePrompt: p.imagePrompt ? String(p.imagePrompt).trim() : undefined,
        }));

        return {
          id: `deck-${now}`,
          topic: cleanTopic,
          angleTitle: input.angle.tag,
          themeId: input.angle.recommendedTheme || "ink-classic",
          issueLabel: sanitizeEditorialText(String(parsed.issueLabel || "VOL.01 · 专题手记")),
          authorMark: "@云章编辑部",
          pages,
          postTitle: sanitizeEditorialText(String(parsed.postTitle || input.angle.coverTitle.replace(/\n/g, ""))).slice(0, 22),
          postBody: sanitizeEditorialText(String(parsed.postBody || "")),
          postTags: Array.isArray(parsed.postTags)
            ? parsed.postTags.map((t: unknown) => sanitizeEditorialText(String(t)).replace(/^#/, "")).filter(Boolean).slice(0, 8)
            : ["图文干货", "深度观察"],
          updatedAt: now,
        };
      }
    }
  } catch {
    // fallback cleanly
  }

  return buildFallbackDeck(cleanTopic, input.angle, input.factSummary || "");
}

/**
 * 局部单页精修：只重写当前这一页，严格保留其他所有页面不动。
 */
export async function rewriteSingleEditorialPage(input: {
  page: EditorialCardPage;
  deckTopic: string;
  instruction: string;
}): Promise<EditorialCardPage> {
  const sys = [
    "你是顶刊级中文图文编辑。请严格按用户修改指令，只重写当前这一页卡片的内容，保持原有 layout 和字段结构不变。",
    "严禁输出 AI 套话（的背后是/情绪出口/值得注意的是/赋能/闭环/家人们/绝绝子）和平台限流极限词。",
    "只输出改写后的单页 JSON 对象，不要任何多余解释。",
  ].join("\n");

  const user = [
    `整篇主题：${input.deckTopic}`,
    `修改要求：${input.instruction}`,
    `当前页 JSON：\n${JSON.stringify(
      {
        layout: input.page.layout,
        kicker: input.page.kicker,
        title: input.page.title,
        subtitle: input.page.subtitle,
        body: input.page.body,
        footerNote: input.page.footerNote,
        items: input.page.items,
        leftHeading: input.page.leftHeading,
        rightHeading: input.page.rightHeading,
        comparisons: input.page.comparisons,
        bigStat: input.page.bigStat,
        bigStatLabel: input.page.bigStatLabel,
        metrics: input.page.metrics,
      },
      null,
      2,
    )}`,
  ].join("\n\n");

  try {
    const reply = await chatComplete(user, sys);
    const jsonStr = reply?.text ? extractJsonBlock(reply.text) : null;
    if (jsonStr) {
      const p = JSON.parse(jsonStr);
      return {
        ...input.page,
        kicker: p.kicker ? sanitizeEditorialText(String(p.kicker)) : input.page.kicker,
        title: p.title ? sanitizeEditorialText(String(p.title)) : input.page.title,
        subtitle: p.subtitle !== undefined ? sanitizeEditorialText(String(p.subtitle)) : input.page.subtitle,
        body: p.body !== undefined ? sanitizeEditorialText(String(p.body)) : input.page.body,
        footerNote: p.footerNote !== undefined ? sanitizeEditorialText(String(p.footerNote)) : input.page.footerNote,
        items: Array.isArray(p.items)
          ? p.items.slice(0, 5).map((it: Record<string, unknown>) => ({
              title: sanitizeEditorialText(String(it.title || "")),
              detail: sanitizeEditorialText(String(it.detail || "")),
            }))
          : input.page.items,
        leftHeading: p.leftHeading ? sanitizeEditorialText(String(p.leftHeading)) : input.page.leftHeading,
        rightHeading: p.rightHeading ? sanitizeEditorialText(String(p.rightHeading)) : input.page.rightHeading,
        comparisons: Array.isArray(p.comparisons)
          ? p.comparisons.slice(0, 4).map((c: Record<string, unknown>) => ({
              left: sanitizeEditorialText(String(c.left || "")),
              right: sanitizeEditorialText(String(c.right || "")),
            }))
          : input.page.comparisons,
        bigStat: p.bigStat ? sanitizeEditorialText(String(p.bigStat)) : input.page.bigStat,
        bigStatLabel: p.bigStatLabel ? sanitizeEditorialText(String(p.bigStatLabel)) : input.page.bigStatLabel,
        metrics: Array.isArray(p.metrics)
          ? p.metrics.slice(0, 4).map((m: Record<string, unknown>) => ({
              label: sanitizeEditorialText(String(m.label || "")),
              valueText: sanitizeEditorialText(String(m.valueText || "")),
              percent: Math.max(12, Math.min(100, Number(m.percent) || 50)),
            }))
          : input.page.metrics,
      };
    }
  } catch {
    // local deterministic polish fallback
  }

  return {
    ...input.page,
    title: sanitizeEditorialText(input.page.title),
    subtitle: sanitizeEditorialText(input.page.subtitle),
    body: input.page.body ? sanitizeEditorialText(input.page.body) : input.page.body,
  };
}
