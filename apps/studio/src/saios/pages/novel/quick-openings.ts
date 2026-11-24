/**
 * P1-3 一键开篇 —— 灵感卡池（本地静态，参考蛙蛙写作 opening-flow/inspirations）
 *
 * 蛙蛙写作的灵感走后端接口（含灵感反馈埋点）；云章本地优先，灵感卡直接内置，
 * 后续可按书中高频词自动生成个性化灵感。每张卡 = 题材 + 情境 + 开篇钩子。
 */
export interface OpeningInspiration {
  id: string;
  genre: string;
  premise: string;
  hook: string;
}

export const OPENING_INSPIRATIONS: OpeningInspiration[] = [
  {
    id: "urban-anomaly",
    genre: "都市幻想",
    premise: "城市里突然出现只有主角能看见的倒计时，数字归零那天，整条街的人都会忘记他的存在。",
    hook: "以主角在地铁上第一次看见倒计时、试图让别人也看见却无人在意的压抑场景开场。",
  },
  {
    id: "rebirth-villain",
    genre: "重生逆袭",
    premise: "前世被全网声讨身败名裂的主角重生回爆红前一天，这次他决定把所有欠他的都拿回来。",
    hook: "以主角在镜子前练习「商业微笑」、眼神却冷酷如冰的反差画面开场。",
  },
  {
    id: "island-rule",
    genre: "无限流",
    premise: "一群陌生人被投放到一座有自己规则的孤岛，每过一晚规则就 rewriting 一次。",
    hook: "以第一夜规则公布、有人当众违反规则消失、其余人噤声的窒息场面开场。",
  },
  {
    id: "ancient-job",
    genre: "古风探案",
    premise: "一位只给死人画遗像的画师，画出来的每张脸都藏着死者生前最后一刻的真相。",
    hook: "以画师落笔、纸上人脸突然睁开眼睛、雇主在身后屏住呼吸的开场。",
  },
  {
    id: "sci-fi-postman",
    genre: "科幻温情",
    premise: "星际邮递员送出的每一封信都来自未来的寄信人自己，他慢慢发现这趟旅程的终点也是他自己。",
    hook: "以邮递员在荒芜星球上读出一封来自「三十年后的自己」的信开场。",
  },
  {
    id: "campus-secret",
    genre: "校园悬疑",
    premise: "高三班级里流传着一本「错题本」，做过上面题的人都考了第一名，但都会慢慢忘记自己是谁。",
    hook: "以主角深夜翻开错题本、发现自己笔迹却完全不记得写过这些题的开场。",
  },
  {
    id: "business-war",
    genre: "商战职场",
    premise: "被公司集体裁掉的小团队，靠一款谁都不看好的产品在三个月内反向收购老东家。",
    hook: "以离职面谈时主角不动声色签下竞业陷阱条款、转身眼神收紧的反转开场。",
  },
  {
    id: "monster-restaurant",
    genre: "治愈奇幻",
    premise: "一家只在午夜开门的小饭馆，来的客人都是精怪，付账的方式是一段记忆。",
    hook: "以老板在炉火前听着常客讲完记忆、把它折进汤里的温暖又怅然的开场。",
  },
  {
    id: "mecha-graveyard",
    genre: "机甲末世",
    premise: "战争结束后，报废机甲场里最后一台机体突然启动，驾驶舱里坐着的竟是十年前失踪的姐姐。",
    hook: "以主角在拆解场听见机甲发出求救信号、爬进驾驶舱看到熟悉侧脸的震撼开场。",
  },
  {
    id: "fake-immortal",
    genre: "修仙反套路",
    premise: "主角苟成「天下第一」，其实是靠一本假的修炼功法，全宗门都跟着练出了真效果。",
    hook: "以主角被全宗门围观「飞升」、内心疯狂吐槽「我真的不会飞」的喜剧开场。",
  },
];
