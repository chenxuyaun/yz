import { ArrowRight, BookOpen, CheckCircle2, Cpu, Eye, ShieldAlert, X } from "lucide-react";
import { formatUnixTime, type NovelBook } from "../../saios-api";
import { countNovelWords } from "./novel-types";

interface NovelCockpitPanelProps {
  book: NovelBook;
  onClose: () => void;
  onContinueWriting: (chapterId: string) => void;
  onOpenCanon: () => void;
}

export function NovelCockpitPanel({
  book,
  onClose,
  onContinueWriting,
  onOpenCanon,
}: NovelCockpitPanelProps) {
  const chapters = book.chapters ?? [];
  const totalWords = chapters.reduce((s, c) => s + countNovelWords(c.content), 0);
  const pct = book.targetWords ? Math.min(100, Math.round((totalWords / book.targetWords) * 100)) : 0;

  const latestChapter =
    chapters.slice().sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))[0] ?? chapters[0];

  const pendingCanonCount =
    (book.worldRules ?? []).filter((x) => x.canonStatus === "pending").length +
    (book.characterStates ?? []).filter((x) => x.canonStatus === "pending").length +
    (book.foreshadows ?? []).filter((x) => x.canonStatus === "pending").length +
    (book.timeline ?? []).filter((x) => x.canonStatus === "pending").length;

  const openForeshadowCount = (book.foreshadows ?? []).filter(
    (f) => f.status === "planted" && f.canonStatus !== "deprecated",
  ).length;

  const canonChapters = chapters.filter((c) => c.status === "canon").length;
  const stats = book.aiStats ?? { totalTokens: 0, taskSuccess: 0, taskFailed: 0, lastModel: "未调用" };
  const budget = book.modelRouting?.tokenBudget ?? 0;
  const overBudget = budget > 0 && stats.totalTokens >= budget;

  return (
    <section
      className="saios-panel"
      style={{
        gap: 12,
        padding: "14px 16px",
        borderColor: "rgb(118 175 255 / 42%)",
        background: "linear-gradient(155deg, rgb(14 34 78 / 92%), rgb(8 18 44 / 96%))",
      }}
    >
      <div className="saios-panel-head">
        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <h2 className="saios-panel-title" style={{ fontSize: 15 }}>
            <BookOpen size={15} /> 《{book.title}》作品驾驶舱
          </h2>
          <span className="saios-novel-badge">{book.genre}</span>
        </div>
        <button type="button" onClick={onClose} className="saios-btn-ghost is-sm">
          <X size={12} /> 收起
        </button>
      </div>

      <div className="saios-grid-4" style={{ gap: 10 }}>
        <div className="saios-subcard" style={{ gap: 4 }}>
          <div style={{ fontSize: 11, color: "var(--saios-muted)" }}>写作进度</div>
          <div style={{ fontSize: 16, fontWeight: 750, color: "#fff" }}>
            {totalWords.toLocaleString()} 字 <span style={{ fontSize: 12, color: "var(--saios-emerald)" }}>({pct}%)</span>
          </div>
          <div style={{ fontSize: 11, color: "#bed7ff" }}>
            共 {chapters.length} 章 · 已入正史 {canonChapters} 章
          </div>
        </div>

        <div className="saios-subcard" style={{ gap: 4 }}>
          <div style={{ fontSize: 11, color: "var(--saios-muted)" }}>最近创作位置</div>
          <div style={{ fontSize: 13, fontWeight: 700, color: "#fff", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
            {latestChapter?.title || "暂无章节"}
          </div>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
            <span style={{ fontSize: 10.5, color: "var(--saios-muted)" }}>
              {formatUnixTime(latestChapter?.updatedAt ?? 0)}
            </span>
            {latestChapter && (
              <button
                type="button"
                onClick={() => onContinueWriting(latestChapter.id)}
                className="saios-btn-primary is-sm"
                style={{ padding: "2px 8px", fontSize: 11 }}
              >
                继续写作 <ArrowRight size={10} />
              </button>
            )}
          </div>
        </div>

        <div className="saios-subcard" style={{ gap: 4 }}>
          <div style={{ fontSize: 11, color: "var(--saios-muted)" }}>正史与伏笔待办</div>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
            <span className={`saios-novel-badge ${pendingCanonCount > 0 ? "is-amber" : "is-emerald"}`}>
              <ShieldAlert size={10} /> 待确认正史 {pendingCanonCount}
            </span>
            <span className="saios-novel-badge">
              <Eye size={10} /> 待回收伏笔 {openForeshadowCount}
            </span>
          </div>
          <button
            type="button"
            onClick={onOpenCanon}
            className="saios-btn-ghost is-sm"
            style={{ alignSelf: "flex-start", fontSize: 11, padding: "2px 8px" }}
          >
            前往正史库处理 →
          </button>
        </div>

        <div className="saios-subcard" style={{ gap: 4 }}>
          <div style={{ fontSize: 11, color: "var(--saios-muted)" }}>本书 AI 用量与任务统计</div>
          <div style={{ fontSize: 14, fontWeight: 700, color: overBudget ? "#ffc5d3" : "#fff", display: "flex", alignItems: "center", gap: 6 }}>
            <Cpu size={13} style={{ color: "#8cb8ff" }} /> {stats.totalTokens.toLocaleString()}
            {budget > 0 ? ` / ${budget.toLocaleString()} Tokens` : " Tokens"}
          </div>
          <div style={{ fontSize: 11, color: "#bed7ff", display: "flex", gap: 8 }}>
            <span style={{ color: "var(--saios-emerald)" }}>
              <CheckCircle2 size={10} style={{ display: "inline", marginRight: 2 }} />
              成功 {stats.taskSuccess}
            </span>
            <span>失败 {stats.taskFailed}</span>
            <span>· {stats.lastModel || "默认"}</span>
          </div>
        </div>
      </div>
    </section>
  );
}
