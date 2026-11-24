import { useMemo, useState } from "react";
import {
  ArrowRight,
  Check,
  GitBranch,
  Layers,
  Sparkles,
  X,
} from "lucide-react";
import { novelRuntime, type NovelBook, type NovelChapter } from "../../saios-api";
import { parseBookOutlineSafe } from "./novel-schemas";
import {
  chapterStatusMeta,
  countNovelWords,
  type NovelBookOutlinePlan,
} from "./novel-types";

interface NovelOutlinePlannerViewProps {
  book: NovelBook;
  aiBusy: boolean;
  setAiBusy: (busy: boolean) => void;
  onUpdateBook: (patch: Partial<NovelBook>) => void;
  onSaveBook: (nextBook?: NovelBook) => Promise<void>;
  onOpenChapter: (chapterId: string) => void;
  onStatus: (msg: string) => void;
  onError: (err: string) => void;
}

export function NovelOutlinePlannerView({
  book,
  aiBusy,
  setAiBusy,
  onUpdateBook,
  onSaveBook,
  onOpenChapter,
  onStatus,
  onError,
}: NovelOutlinePlannerViewProps) {
  const [scope, setScope] = useState<"next5" | "vol8" | "book10">("next5");
  const [premise, setPremise] = useState("");
  const [plan, setPlan] = useState<NovelBookOutlinePlan | null>(null);
  const [selectedKeys, setSelectedKeys] = useState<Record<string, boolean>>({});
  const [applySummary, setApplySummary] = useState(true);

  const groupedExisting = useMemo(() => {
    const map = new Map<string, NovelChapter[]>();
    for (const ch of book.chapters) {
      const vol = ch.volume?.trim() || "第一卷";
      if (!map.has(vol)) map.set(vol, []);
      map.get(vol)?.push(ch);
    }
    return Array.from(map.entries());
  }, [book.chapters]);

  const handleGeneratePlan = async () => {
    if (aiBusy) return;
    setAiBusy(true);
    onError("");
    try {
      const existingList = book.chapters
        .map((c, idx) => `${idx + 1}. [${c.volume || "第一卷"}] ${c.title}：${c.summary || c.outline || "（暂无细纲）"}`)
        .join("\n");
      const scopeDesc =
        scope === "next5"
          ? `紧接当前第 ${book.chapters.length} 章之后，动态规划后续 5 章因果章节大纲`
          : scope === "vol8"
            ? "规划一个包含 8 章完整起承转合的新卷大纲"
            : "从零规划全书核心总纲，并拆分为 2 卷共 10 章开篇主线骨架";

      const instruction = [
        `规划任务：${scopeDesc}。`,
        premise.trim() ? `作者构思与转折要求：${premise.trim()}` : "",
      ]
        .filter(Boolean)
        .join("\n");

      const res = await novelRuntime.aiAssist({
        mode: "book_outline",
        bookId: book.id,
        bookTitle: book.title,
        chapterTitle: book.chapters[book.chapters.length - 1]?.title ?? "第 1 章",
        outline: book.summary,
        currentText: `当前已有章节：\n${existingList || "（尚无章节）"}`,
        instruction,
      });

      const parsed = parseBookOutlineSafe(res.generated);
      const volumes = parsed.volumes;

      const nextSelected: Record<string, boolean> = {};
      volumes.forEach((v, vi) => {
        (v.chapters ?? []).forEach((_, ci) => {
          nextSelected[`${vi}_${ci}`] = true;
        });
      });

      setPlan({ bookSummary: parsed.bookSummary, volumes });
      setSelectedKeys(nextSelected);
      onStatus(`分卷层级大纲生成完成 (${res.model} · ${res.latencyMs}ms)`);
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e));
    } finally {
      setAiBusy(false);
    }
  };

  const handleApplyPlan = async () => {
    if (!plan) return;
    const toAppend: NovelChapter[] = [];
    plan.volumes.forEach((v, vi) => {
      (v.chapters ?? []).forEach((ch, ci) => {
        if (!selectedKeys[`${vi}_${ci}`]) return;
        toAppend.push({
          id: "",
          title: ch.title || `第 ${book.chapters.length + toAppend.length + 1} 章`,
          outline: ch.outline || "",
          content: "",
          words: 0,
          updatedAt: 0,
          volume: v.volume || "第一卷",
          status: "draft",
          pov: ch.pov || "",
          summary: "",
          sceneBeats: Array.isArray(ch.sceneBeats) ? ch.sceneBeats : [],
          revisions: [],
        });
      });
    });

    if (toAppend.length === 0) {
      onError("请至少勾选 1 个规划章节后再写入目录");
      return;
    }

    const nextBook: NovelBook = {
      ...book,
      summary: applySummary && plan.bookSummary ? plan.bookSummary : book.summary,
      chapters: [...book.chapters, ...toAppend],
    };
    await onSaveBook(nextBook);
    setPlan(null);
    onStatus(`已将 ${toAppend.length} 个规划章节批量写入《${book.title}》卷章目录并落盘`);
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12, flex: 1, minHeight: 0 }}>
      {/* 顶部分卷与全书总纲控制台 */}
      <section className="saios-panel" style={{ padding: "14px 16px", gap: 10 }}>
        <div className="saios-panel-head" style={{ flexWrap: "wrap" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <h2 className="saios-panel-title" style={{ fontSize: 15 }}>
              <GitBranch size={15} /> 《{book.title}》分卷大纲规划器
            </h2>
            <span className="saios-novel-badge">{groupedExisting.length} 卷</span>
            <span className="saios-novel-badge is-emerald">{book.chapters.length} 章</span>
          </div>

          <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
            <select
              aria-label="规划范围"
              value={scope}
              onChange={(e) => setScope(e.target.value as "next5" | "vol8" | "book10")}
              className="saios-select"
              style={{ width: 200 }}
            >
              <option value="next5">动态续规划后续 5 章</option>
              <option value="vol8">规划完整新卷（8 章）</option>
              <option value="book10">开书全本骨架（2 卷 10 章）</option>
            </select>
            <button
              type="button"
              disabled={aiBusy}
              onClick={() => void handleGeneratePlan()}
              className="saios-btn-primary is-sm"
            >
              <Sparkles size={12} /> {aiBusy ? "规划推演中…" : "AI 生成动态因果大纲"}
            </button>
          </div>
        </div>

        <div className="saios-grid-2" style={{ gap: 10 }}>
          <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            <label style={{ fontSize: 11.5, color: "#9db9ea", fontWeight: 600 }}>
              全书核心梗概 / 主线冲突
            </label>
            <textarea
              rows={2}
              value={book.summary}
              onChange={(e) => onUpdateBook({ summary: e.target.value })}
              placeholder="描述全书的核心设定、主角目标与终极冲突…"
              className="saios-textarea"
              style={{ fontSize: 12.5 }}
            />
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            <label style={{ fontSize: 11.5, color: "#9db9ea", fontWeight: 600 }}>
              本轮规划构思 / 转折要求（可选）
            </label>
            <textarea
              rows={2}
              value={premise}
              onChange={(e) => setPremise(e.target.value)}
              placeholder="例如：本卷引入反派组织“镜像议会”，让林澈在追查中发现陆沉隐瞒了三年前的真相…"
              className="saios-textarea"
              style={{ fontSize: 12.5 }}
            />
          </div>
        </div>
      </section>

      {/* AI 生成大纲提案预览区 */}
      {plan && (
        <section
          className="saios-panel"
          style={{
            borderColor: "rgb(46 229 157 / 45%)",
            background: "linear-gradient(155deg, rgb(12 46 64 / 86%), rgb(8 20 46 / 95%))",
            gap: 10,
            maxHeight: "48vh",
            overflowY: "auto",
          }}
        >
          <div className="saios-panel-head" style={{ flexWrap: "wrap" }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <span className="saios-novel-badge is-emerald">AI 动态大纲提案</span>
              <span style={{ fontSize: 12, color: "#cfe0ff" }}>勾选需要写入目录的章节后批量生成</span>
            </div>
            <div style={{ display: "flex", gap: 8 }}>
              <button
                type="button"
                onClick={() => void handleApplyPlan()}
                className="saios-btn-primary is-sm"
              >
                <Check size={12} /> 批量追加到卷章目录
              </button>
              <button
                type="button"
                onClick={() => setPlan(null)}
                className="saios-btn-ghost is-sm is-danger"
              >
                <X size={12} /> 放弃提案
              </button>
            </div>
          </div>

          {plan.bookSummary && (
            <label
              className="saios-subcard"
              style={{ flexDirection: "row", alignItems: "flex-start", gap: 8, cursor: "pointer" }}
            >
              <input
                type="checkbox"
                checked={applySummary}
                onChange={(e) => setApplySummary(e.target.checked)}
                style={{ marginTop: 3 }}
              />
              <div style={{ fontSize: 12.5, color: "#e6f2ff", lineHeight: 1.55 }}>
                <strong style={{ color: "#9cf7d1" }}>更新全书总纲：</strong>
                {plan.bookSummary}
              </div>
            </label>
          )}

          {plan.volumes.map((v, vi) => (
            <div key={`${vi}_${v.volume}`} className="saios-subcard" style={{ gap: 8, padding: 12 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                <Layers size={13} style={{ color: "#8cb8ff" }} />
                <strong style={{ fontSize: 13.5, color: "#fff" }}>{v.volume}</strong>
                {v.arcGoal && (
                  <span style={{ fontSize: 12, color: "#ffe09e" }}>卷目标：{v.arcGoal}</span>
                )}
              </div>

              <div className="saios-grid-2" style={{ gap: 8 }}>
                {(v.chapters ?? []).map((ch, ci) => {
                  const key = `${vi}_${ci}`;
                  const checked = Boolean(selectedKeys[key]);
                  return (
                    <label
                      key={key}
                      className="saios-subcard"
                      style={{
                        cursor: "pointer",
                        borderColor: checked ? "rgb(46 229 157 / 42%)" : "rgb(96 138 212 / 18%)",
                        opacity: checked ? 1 : 0.65,
                        gap: 5,
                      }}
                    >
                      <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) =>
                            setSelectedKeys((prev) => ({ ...prev, [key]: e.target.checked }))
                          }
                        />
                        <strong style={{ fontSize: 12.5, color: "#fff", flex: 1 }}>{ch.title}</strong>
                        {ch.pov && <span className="saios-novel-badge">POV: {ch.pov}</span>}
                      </div>
                      <div style={{ fontSize: 12, color: "#cbd8f2", lineHeight: 1.5 }}>{ch.outline}</div>
                      {(ch.sceneBeats ?? []).length > 0 && (
                        <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
                          {ch.sceneBeats?.map((b, bi) => (
                            <span key={bi} className="saios-novel-badge" style={{ fontSize: 10.5 }}>
                              {bi + 1}. {b}
                            </span>
                          ))}
                        </div>
                      )}
                    </label>
                  );
                })}
              </div>
            </div>
          ))}
        </section>
      )}

      {/* 当前全书卷章结构总览 */}
      <section className="saios-panel" style={{ flex: 1, overflowY: "auto", gap: 12 }}>
        <div className="saios-panel-head">
          <h3 className="saios-panel-title" style={{ fontSize: 14 }}>
            <Layers size={14} /> 当前全书卷章结构总览
          </h3>
          <span style={{ fontSize: 11.5, color: "var(--saios-muted)" }}>
            点击任意章节卡片可直接进入正文写作台
          </span>
        </div>

        {groupedExisting.map(([volName, chs]) => (
          <div key={volName} style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <span className="saios-novel-badge">{volName}</span>
              <span style={{ fontSize: 11.5, color: "var(--saios-muted)" }}>{chs.length} 章</span>
            </div>

            <div className="saios-grid-2" style={{ gap: 8 }}>
              {chs.map((c) => {
                const meta = chapterStatusMeta(c.status);
                return (
                  <div key={c.id} className="saios-subcard" style={{ gap: 6, padding: 11 }}>
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                      <strong style={{ fontSize: 13, color: "#fff" }}>{c.title}</strong>
                      <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                        <span className={`saios-novel-badge ${meta.badgeClass}`}>{meta.label}</span>
                        {c.pov && <span className="saios-novel-badge">{c.pov}</span>}
                      </div>
                    </div>
                    <div style={{ fontSize: 12, color: "#cbd8f2", lineHeight: 1.55 }}>
                      {c.outline || c.summary || "（暂未填写章节细纲）"}
                    </div>
                    {(c.sceneBeats ?? []).length > 0 && (
                      <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
                        {c.sceneBeats?.map((b, bi) => (
                          <span key={bi} className="saios-novel-badge" style={{ fontSize: 10.5 }}>
                            {bi + 1}. {b}
                          </span>
                        ))}
                      </div>
                    )}
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginTop: "auto", paddingTop: 4 }}>
                      <span style={{ fontSize: 11, color: "var(--saios-muted)" }}>
                        正文 {countNovelWords(c.content)} 字
                      </span>
                      <button
                        type="button"
                        onClick={() => onOpenChapter(c.id)}
                        className="saios-btn-ghost is-sm"
                        style={{ fontSize: 11 }}
                      >
                        进入写作 <ArrowRight size={11} />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        ))}
      </section>
    </div>
  );
}
