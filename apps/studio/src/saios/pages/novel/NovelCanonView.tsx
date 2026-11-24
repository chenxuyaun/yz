import { useEffect, useState } from "react";
import {
  BookMarked,
  Check,
  Clock,
  Eye,
  Globe,
  Network,
  Plus,
  ShieldAlert,
  Trash2,
  UserPlus,
  Users,
} from "lucide-react";
import {
  navigateWithContext,
  saiosRpc,
  type CharacterCard,
  type NovelBook,
  type NovelCharacterState,
  type NovelForeshadow,
  type NovelTimelineEvent,
  type NovelWorldRule,
} from "../../saios-api";
import { mergeCharacterCardIntoCanon, novelUid } from "./novel-types";
import { NovelCanonGraph } from "./NovelCanonGraph";

type CanonTab = "profiles" | "cognition" | "world" | "timeline" | "foreshadows" | "graph";

interface NovelCanonViewProps {
  book: NovelBook;
  activeChapterTitle: string;
  onUpdateBook: (patch: Partial<NovelBook>) => void;
  onSaveBook: () => void;
}

function canonBadgeMeta(status?: string, confidence?: string): {
  statusLabel: string;
  statusClass: string;
  confLabel: string;
} {
  const st = status === "pending" ? "待确认" : status === "deprecated" ? "已废弃" : "已确认";
  const statusClass =
    status === "pending" ? "is-amber" : status === "deprecated" ? "is-rose" : "is-emerald";
  const confLabel =
    confidence === "inferred" ? "合理推断" : confidence === "unknown" ? "未知" : "明确事实";
  return { statusLabel: st, statusClass, confLabel };
}

export function NovelCanonView({
  book,
  activeChapterTitle,
  onUpdateBook,
  onSaveBook,
}: NovelCanonViewProps) {
  const [tab, setTab] = useState<CanonTab>("profiles");
  const [statusFilter, setStatusFilter] = useState<"all" | "confirmed" | "pending" | "deprecated">("all");
  const [newRuleCat, setNewRuleCat] = useState("规则");
  const [newRuleTitle, setNewRuleTitle] = useState("");
  const [newRuleContent, setNewRuleContent] = useState("");
  const [newCharName, setNewCharName] = useState("");
  const [newCharRole, setNewCharRole] = useState("核心角色");
  const [newFsTitle, setNewFsTitle] = useState("");
  const [newFsNote, setNewFsNote] = useState("");
  const [newTlTime, setNewTlTime] = useState("");
  const [newTlEvent, setNewTlEvent] = useState("");
  const [newTlConseq, setNewTlConseq] = useState("");
  const [sliceDrafts, setSliceDrafts] = useState<Record<string, { state: string; knowledge: string }>>({});
  const [characterCards, setCharacterCards] = useState<CharacterCard[]>([]);
  const [importCharId, setImportCharId] = useState("");
  const [importNotice, setImportNotice] = useState("");

  useEffect(() => {
    void saiosRpc<{ items: CharacterCard[] }>("saios_character_list")
      .then((res) => setCharacterCards(res.items ?? []))
      .catch(() => {});
  }, []);

  const worldRules = book.worldRules ?? [];
  const characterStates = book.characterStates ?? [];
  const foreshadows = book.foreshadows ?? [];
  const timeline = book.timeline ?? [];

  const matchStatus = (s?: string) => {
    const normalized = s || "confirmed";
    return statusFilter === "all" || normalized === statusFilter;
  };

  const pendingCount =
    worldRules.filter((x) => x.canonStatus === "pending").length +
    characterStates.filter((x) => x.canonStatus === "pending").length +
    foreshadows.filter((x) => x.canonStatus === "pending").length +
    timeline.filter((x) => x.canonStatus === "pending").length;

  const addWorldRule = () => {
    if (!newRuleTitle.trim()) return;
    const item: NovelWorldRule = {
      id: novelUid("wr"),
      category: newRuleCat,
      title: newRuleTitle.trim(),
      content: newRuleContent.trim(),
      sourceChapter: activeChapterTitle || "手动设定",
      confidence: "fact",
      canonStatus: "confirmed",
      effectiveFrom: activeChapterTitle || "第 1 章",
      version: 1,
    };
    onUpdateBook({ worldRules: [item, ...worldRules] });
    setNewRuleTitle("");
    setNewRuleContent("");
  };

  const addCharacter = () => {
    if (!newCharName.trim()) return;
    const item: NovelCharacterState = {
      id: novelUid("cs"),
      name: newCharName.trim(),
      role: newCharRole.trim() || "角色",
      desire: "",
      fear: "",
      belief: "",
      secret: "",
      currentState: "",
      knowledgeBoundary: "",
      relationships: "",
      sourceChapter: activeChapterTitle || "手动设定",
      confidence: "fact",
      canonStatus: "confirmed",
      effectiveFrom: activeChapterTitle || "第 1 章",
      version: 1,
      stateTimeline: [],
    };
    onUpdateBook({ characterStates: [item, ...characterStates] });
    setNewCharName("");
  };

  const updateChar = (id: string, patch: Partial<NovelCharacterState>) => {
    onUpdateBook({
      characterStates: characterStates.map((c) => (c.id === id ? { ...c, ...patch } : c)),
    });
  };

  const addTimeSlice = (c: NovelCharacterState) => {
    const d = sliceDrafts[c.id];
    if (!d?.state?.trim() && !d?.knowledge?.trim()) return;
    const nextSlices = [
      ...(c.stateTimeline ?? []),
      {
        id: novelUid("cts"),
        chapterTitle: activeChapterTitle || "当前章节",
        timeLabel: "剧情节点",
        stateChange: d?.state?.trim() || "",
        knowledgeChange: d?.knowledge?.trim() || "",
      },
    ];
    updateChar(c.id, {
      stateTimeline: nextSlices,
      currentState: d?.state?.trim() || c.currentState,
      knowledgeBoundary: d?.knowledge?.trim() || c.knowledgeBoundary,
      version: (c.version ?? 1) + 1,
    });
    setSliceDrafts((prev) => ({ ...prev, [c.id]: { state: "", knowledge: "" } }));
  };

  const addForeshadow = () => {
    if (!newFsTitle.trim()) return;
    const item: NovelForeshadow = {
      id: novelUid("fs"),
      title: newFsTitle.trim(),
      setupChapter: activeChapterTitle || "第 1 章",
      status: "planted",
      note: newFsNote.trim(),
      sourceChapter: activeChapterTitle || "手动设定",
      confidence: "fact",
      canonStatus: "confirmed",
      effectiveFrom: activeChapterTitle || "第 1 章",
      version: 1,
    };
    onUpdateBook({ foreshadows: [item, ...foreshadows] });
    setNewFsTitle("");
    setNewFsNote("");
  };

  const addTimeline = () => {
    if (!newTlEvent.trim()) return;
    const item: NovelTimelineEvent = {
      id: novelUid("tl"),
      timeLabel: newTlTime.trim() || "未定时间",
      chapterTitle: activeChapterTitle || "未定章节",
      event: newTlEvent.trim(),
      consequence: newTlConseq.trim(),
      sourceChapter: activeChapterTitle || "手动设定",
      confidence: "fact",
      canonStatus: "confirmed",
      effectiveFrom: activeChapterTitle || "第 1 章",
      version: 1,
    };
    onUpdateBook({ timeline: [...timeline, item] });
    setNewTlTime("");
    setNewTlEvent("");
    setNewTlConseq("");
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12, flex: 1, minHeight: 0 }}>
      <section className="saios-panel" style={{ padding: "12px 16px" }}>
        <div className="saios-panel-head" style={{ flexWrap: "wrap" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
            <h2 className="saios-panel-title" style={{ fontSize: 15 }}>
              <BookMarked size={15} /> 《{book.title}》正史库（来源可溯 · 可信度分级）
            </h2>
            <span className="saios-novel-badge">人物 {characterStates.length}</span>
            <span className="saios-novel-badge">世界设定 {worldRules.length}</span>
            <span className="saios-novel-badge">时间线 {timeline.length}</span>
            {pendingCount > 0 && (
              <span className="saios-novel-badge is-amber">待确认事实 {pendingCount}</span>
            )}
          </div>

          <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
            <select
              aria-label="正史状态筛选"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as "all" | "confirmed" | "pending" | "deprecated")}
              className="saios-select"
              style={{ width: 124, fontSize: 12 }}
            >
              <option value="all">全部状态</option>
              <option value="confirmed">仅已确认正史</option>
              <option value="pending">仅待确认</option>
              <option value="deprecated">已废弃</option>
            </select>
            <button
              type="button"
              onClick={() => {
                const confirmedRules = worldRules
                  .filter((r) => r.canonStatus !== "pending" && r.canonStatus !== "deprecated")
                  .map((r) => `- [${r.category}] ${r.title}：${r.content}`)
                  .join("\n");
                const confirmedChars = characterStates
                  .filter((c) => c.canonStatus !== "pending" && c.canonStatus !== "deprecated")
                  .map((c) => `- ${c.name}（${c.role}）：${c.currentState}｜认知边界：${c.knowledgeBoundary}`)
                  .join("\n");
                void saiosRpc("saios_knowledge_add_doc", {
                  title: `《${book.title}》小说正史圣经`,
                  category: "小说正史",
                  content: `# 《${book.title}》正史库\n\n## 世界设定\n${confirmedRules || "暂无"}\n\n## 人物档案\n${confirmedChars || "暂无"}`,
                  tags: [book.title, "小说正史", book.genre],
                }).then(() => navigateWithContext("knowledge-graph", { query: book.title }));
              }}
              className="saios-btn-ghost is-sm"
              title="将已确认正史同步入知识库并打开知识图谱"
            >
              <Network size={12} /> 同步到知识图谱 →
            </button>
            <button type="button" onClick={onSaveBook} className="saios-btn-primary is-sm">
              保存正史库
            </button>
          </div>
        </div>

        <div className="saios-novel-tabs" style={{ alignSelf: "flex-start", flexWrap: "wrap" }}>
          <button
            type="button"
            onClick={() => setTab("profiles")}
            className={`saios-novel-tab ${tab === "profiles" ? "is-active" : ""}`}
          >
            <Users size={12} /> 人物档案与时间状态 ({characterStates.length})
          </button>
          <button
            type="button"
            onClick={() => setTab("cognition")}
            className={`saios-novel-tab ${tab === "cognition" ? "is-active" : ""}`}
          >
            <ShieldAlert size={12} /> 人物认知 ({characterStates.length})
          </button>
          <button
            type="button"
            onClick={() => setTab("world")}
            className={`saios-novel-tab ${tab === "world" ? "is-active" : ""}`}
          >
            <Globe size={12} /> 世界设定 ({worldRules.length})
          </button>
          <button
            type="button"
            onClick={() => setTab("timeline")}
            className={`saios-novel-tab ${tab === "timeline" ? "is-active" : ""}`}
          >
            <Clock size={12} /> 时间线 ({timeline.length})
          </button>
          <button
            type="button"
            onClick={() => setTab("foreshadows")}
            className={`saios-novel-tab ${tab === "foreshadows" ? "is-active" : ""}`}
          >
            <Eye size={12} /> 伏笔账本 ({foreshadows.length})
          </button>
          <button
            type="button"
            onClick={() => setTab("graph")}
            className={`saios-novel-tab ${tab === "graph" ? "is-active" : ""}`}
          >
            <Network size={12} /> 关系网络图
          </button>
        </div>
      </section>

      <section className="saios-panel" style={{ flex: 1, overflowY: "auto" }}>
        {tab === "profiles" && (
          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <input
                value={newCharName}
                onChange={(e) => setNewCharName(e.target.value)}
                placeholder="新增人物姓名（如：陆沉）"
                className="saios-input"
                style={{ width: 200 }}
              />
              <input
                value={newCharRole}
                onChange={(e) => setNewCharRole(e.target.value)}
                placeholder="定位（如：安全局调查员）"
                className="saios-input"
                style={{ width: 200 }}
              />
              <button type="button" onClick={addCharacter} className="saios-btn-primary is-sm">
                <Plus size={12} /> 添加人物档案
              </button>
              {characterCards.length > 0 && (
                <div style={{ display: "flex", gap: 6, alignItems: "center", marginLeft: "auto", flexWrap: "wrap" }}>
                  <select
                    aria-label="选择角色工坊角色卡"
                    value={importCharId}
                    onChange={(e) => setImportCharId(e.target.value)}
                    className="saios-select"
                    style={{ width: 170, fontSize: 12 }}
                  >
                    <option value="">从角色工坊选择导入…</option>
                    {characterCards.map((card) => (
                      <option key={card.id} value={card.id}>
                        {card.name}（{card.role}）
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    disabled={!importCharId}
                    onClick={() => {
                      const picked = characterCards.find((c) => c.id === importCharId);
                      if (!picked) return;
                      const res = mergeCharacterCardIntoCanon(
                        characterStates,
                        picked,
                        activeChapterTitle || "角色工坊导入",
                      );
                      onUpdateBook({ characterStates: res.list });
                      setImportCharId("");
                      setImportNotice(
                        res.action === "created"
                          ? `已从角色工坊导入「${picked.name}」（点击「保存正史库」落盘）`
                          : `已用角色工坊档案补全「${picked.name}」（点击「保存正史库」落盘）`,
                      );
                    }}
                    className="saios-btn-ghost is-sm"
                  >
                    <UserPlus size={12} /> 导入角色卡
                  </button>
                </div>
              )}
            </div>
            {importNotice && (
              <div style={{ fontSize: 12, color: "#9cf7d1" }}>✓ {importNotice}</div>
            )}

            <div className="saios-grid-2" style={{ gap: 12 }}>
              {characterStates.filter((c) => matchStatus(c.canonStatus)).map((c) => {
                const meta = canonBadgeMeta(c.canonStatus, c.confidence);
                const draft = sliceDrafts[c.id] ?? { state: "", knowledge: "" };
                return (
                  <div key={c.id} className="saios-subcard" style={{ gap: 8, padding: 12 }}>
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6, flexWrap: "wrap" }}>
                      <div style={{ display: "flex", gap: 6, alignItems: "center", flex: 1 }}>
                        <input
                          value={c.name}
                          onChange={(e) => updateChar(c.id, { name: e.target.value })}
                          className="saios-input"
                          style={{ fontWeight: 700, width: 110 }}
                        />
                        <input
                          value={c.role}
                          onChange={(e) => updateChar(c.id, { role: e.target.value })}
                          placeholder="身份定位"
                          className="saios-input"
                          style={{ flex: 1, fontSize: 12 }}
                        />
                      </div>
                      <span className={`saios-novel-badge ${meta.statusClass}`}>{meta.statusLabel}</span>
                      <span className="saios-novel-badge">{meta.confLabel}</span>
                      {c.canonStatus === "pending" && (
                        <button
                          type="button"
                          onClick={() => updateChar(c.id, { canonStatus: "confirmed", version: (c.version ?? 1) + 1 })}
                          className="saios-btn-primary is-sm"
                          style={{ padding: "3px 8px", fontSize: 11 }}
                        >
                          <Check size={11} /> 确认
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() =>
                          onUpdateBook({
                            characterStates: characterStates.filter((x) => x.id !== c.id),
                          })
                        }
                        className="saios-btn-ghost is-icon is-danger"
                      >
                        <Trash2 size={12} />
                      </button>
                    </div>

                    {(c.sourceChapter || c.sourceExcerpt) && (
                      <div style={{ fontSize: 11, color: "var(--saios-muted)" }}>
                        来源：{c.sourceChapter || "未标注"} {c.sourceExcerpt ? `· “${c.sourceExcerpt}”` : ""} · v{c.version ?? 1}
                      </div>
                    )}

                    <div className="saios-grid-2" style={{ gap: 6 }}>
                      <input
                        value={c.desire}
                        onChange={(e) => updateChar(c.id, { desire: e.target.value })}
                        placeholder="核心欲望（静态/长期）"
                        className="saios-input"
                        style={{ fontSize: 12 }}
                      />
                      <input
                        value={c.fear}
                        onChange={(e) => updateChar(c.id, { fear: e.target.value })}
                        placeholder="深层恐惧"
                        className="saios-input"
                        style={{ fontSize: 12 }}
                      />
                      <input
                        value={c.belief}
                        onChange={(e) => updateChar(c.id, { belief: e.target.value })}
                        placeholder="核心信念"
                        className="saios-input"
                        style={{ fontSize: 12 }}
                      />
                      <input
                        value={c.secret}
                        onChange={(e) => updateChar(c.id, { secret: e.target.value })}
                        placeholder="隐藏秘密"
                        className="saios-input"
                        style={{ fontSize: 12 }}
                      />
                    </div>
                    <input
                      value={c.currentState}
                      onChange={(e) => updateChar(c.id, { currentState: e.target.value })}
                      placeholder="当前动态状态（位置 / 伤势 / 装备 / 目标）"
                      className="saios-input"
                      style={{ fontSize: 12 }}
                    />
                    <input
                      value={c.relationships}
                      onChange={(e) => updateChar(c.id, { relationships: e.target.value })}
                      placeholder="关系网络"
                      className="saios-input"
                      style={{ fontSize: 12 }}
                    />

                    {/* 人物时间状态迁移轨迹 */}
                    <div style={{ borderTop: "1px solid rgb(104 148 228 / 18%)", paddingTop: 6, display: "flex", flexDirection: "column", gap: 4 }}>
                      <div style={{ fontSize: 11, fontWeight: 700, color: "#9db9ea" }}>
                        时间状态轨迹（{c.stateTimeline?.length ?? 0} 个节点）
                      </div>
                      {(c.stateTimeline ?? []).slice(-3).map((sl) => (
                        <div key={sl.id} style={{ fontSize: 11, color: "#cbd8f2" }}>
                          • [{sl.chapterTitle}] {sl.stateChange}
                          {sl.knowledgeChange ? `（认知：${sl.knowledgeChange}）` : ""}
                        </div>
                      ))}
                      <div style={{ display: "flex", gap: 6 }}>
                        <input
                          value={draft.state}
                          onChange={(e) =>
                            setSliceDrafts((prev) => ({
                              ...prev,
                              [c.id]: { ...draft, state: e.target.value },
                            }))
                          }
                          placeholder={`记录在「${activeChapterTitle || "本章"}」的新状态/装备变化…`}
                          className="saios-input"
                          style={{ flex: 1, fontSize: 11.5 }}
                        />
                        <button type="button" onClick={() => addTimeSlice(c)} className="saios-btn-ghost is-sm" style={{ fontSize: 11 }}>
                          + 记一笔
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {tab === "cognition" && (
          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <div style={{ fontSize: 12.5, color: "#bed7ff", lineHeight: 1.6 }}>
              区分「作者知道 / 角色知道 / AI 推测」四类边界。仅「已确认」正史会注入后续 AI 续写与审校。
            </div>
            <div className="saios-grid-2" style={{ gap: 12 }}>
              {characterStates.filter((c) => matchStatus(c.canonStatus)).map((c) => (
                <div key={c.id} className="saios-subcard" style={{ gap: 8, padding: 12 }}>
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                    <strong style={{ fontSize: 13.5, color: "#fff" }}>{c.name}</strong>
                    <span className="saios-novel-badge">{c.role}</span>
                  </div>
                  <label style={{ fontSize: 11, color: "#ffe09e" }}>认知边界（知道 / 不知道 / 误以为）</label>
                  <textarea
                    rows={3}
                    value={c.knowledgeBoundary}
                    onChange={(e) => updateChar(c.id, { knowledgeBoundary: e.target.value })}
                    placeholder="记录该角色当前掌握的情报与盲区…"
                    className="saios-textarea"
                    style={{ fontSize: 12.5, color: "#ffe09e" }}
                  />
                  <div style={{ fontSize: 11.5, color: "var(--saios-muted)" }}>
                    当前处境：{c.currentState || "暂未记录"}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {tab === "world" && (
          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <select
                value={newRuleCat}
                onChange={(e) => setNewRuleCat(e.target.value)}
                className="saios-select"
                style={{ width: 110 }}
              >
                <option value="规则">规则</option>
                <option value="势力">势力</option>
                <option value="地理">地理</option>
                <option value="能力体系">能力体系</option>
              </select>
              <input
                value={newRuleTitle}
                onChange={(e) => setNewRuleTitle(e.target.value)}
                placeholder="设定标题（如：镜像训练集群禁令）"
                className="saios-input"
                style={{ width: 220 }}
              />
              <input
                value={newRuleContent}
                onChange={(e) => setNewRuleContent(e.target.value)}
                placeholder="硬性约束与运行规则描述…"
                className="saios-input"
                style={{ flex: 1, minWidth: 220 }}
              />
              <button type="button" onClick={addWorldRule} className="saios-btn-primary is-sm">
                <Plus size={12} /> 添加设定
              </button>
            </div>

            <div className="saios-grid-2" style={{ gap: 10 }}>
              {worldRules.filter((r) => matchStatus(r.canonStatus)).map((r) => {
                const meta = canonBadgeMeta(r.canonStatus, r.confidence);
                return (
                  <div key={r.id} className="saios-subcard" style={{ gap: 6 }}>
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6, flexWrap: "wrap" }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 6, flex: 1 }}>
                        <span className="saios-novel-badge">{r.category}</span>
                        <strong style={{ fontSize: 13, color: "#fff" }}>{r.title}</strong>
                      </div>
                      <span className={`saios-novel-badge ${meta.statusClass}`}>{meta.statusLabel}</span>
                      <span className="saios-novel-badge">{meta.confLabel}</span>
                      <button
                        type="button"
                        onClick={() =>
                          onUpdateBook({ worldRules: worldRules.filter((x) => x.id !== r.id) })
                        }
                        className="saios-btn-ghost is-icon is-danger"
                      >
                        <Trash2 size={12} />
                      </button>
                    </div>
                    <div style={{ fontSize: 12.5, color: "#cbd8f2", lineHeight: 1.6 }}>{r.content}</div>
                    <div style={{ fontSize: 11, color: "var(--saios-muted)" }}>
                      生效：{r.effectiveFrom || "全书"} · 来源：{r.sourceChapter || "手动设定"} · v{r.version ?? 1}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {tab === "timeline" && (
          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <input
                value={newTlTime}
                onChange={(e) => setNewTlTime(e.target.value)}
                placeholder="时间点（如：第3天 · 凌晨）"
                className="saios-input"
                style={{ width: 170 }}
              />
              <input
                value={newTlEvent}
                onChange={(e) => setNewTlEvent(e.target.value)}
                placeholder="发生了什么事件"
                className="saios-input"
                style={{ flex: 1, minWidth: 180 }}
              />
              <input
                value={newTlConseq}
                onChange={(e) => setNewTlConseq(e.target.value)}
                placeholder="造成什么不可逆后果"
                className="saios-input"
                style={{ flex: 1, minWidth: 180 }}
              />
              <button type="button" onClick={addTimeline} className="saios-btn-primary is-sm">
                <Plus size={12} /> 记录事件
              </button>
            </div>

            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              {timeline.filter((t) => matchStatus(t.canonStatus)).map((t) => {
                const meta = canonBadgeMeta(t.canonStatus, t.confidence);
                return (
                  <div
                    key={t.id}
                    className="saios-subcard"
                    style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 10 }}
                  >
                    <div style={{ flex: 1 }}>
                      <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
                        <span className="saios-novel-badge">{t.timeLabel}</span>
                        <span className={`saios-novel-badge ${meta.statusClass}`}>{meta.statusLabel}</span>
                        <span className="saios-novel-badge">{meta.confLabel}</span>
                        <span style={{ fontSize: 11, color: "var(--saios-muted)" }}>{t.chapterTitle}</span>
                      </div>
                      <div style={{ fontSize: 13, color: "#fff", marginTop: 4 }}>
                        {t.event} <span style={{ color: "var(--saios-emerald)" }}>→</span> {t.consequence}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        onUpdateBook({ timeline: timeline.filter((x) => x.id !== t.id) })
                      }
                      className="saios-btn-ghost is-icon is-danger"
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {tab === "foreshadows" && (
          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <input
                value={newFsTitle}
                onChange={(e) => setNewFsTitle(e.target.value)}
                placeholder="伏笔线索标题"
                className="saios-input"
                style={{ width: 220 }}
              />
              <input
                value={newFsNote}
                onChange={(e) => setNewFsNote(e.target.value)}
                placeholder="埋设意图与预期回收方向…"
                className="saios-input"
                style={{ flex: 1, minWidth: 220 }}
              />
              <button type="button" onClick={addForeshadow} className="saios-btn-primary is-sm">
                <Plus size={12} /> 登记伏笔
              </button>
            </div>

            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              {foreshadows.filter((f) => matchStatus(f.canonStatus)).map((f) => {
                const meta = canonBadgeMeta(f.canonStatus, f.confidence);
                return (
                  <div
                    key={f.id}
                    className="saios-subcard"
                    style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 10 }}
                  >
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                        <strong style={{ fontSize: 13, color: "#fff" }}>{f.title}</strong>
                        <span className={`saios-novel-badge ${meta.statusClass}`}>{meta.statusLabel}</span>
                        <span className="saios-novel-badge">{meta.confLabel}</span>
                        <span style={{ fontSize: 11, color: "var(--saios-muted)" }}>
                          埋设于：{f.setupChapter}
                        </span>
                      </div>
                      <div style={{ fontSize: 12, color: "#cbd8f2", marginTop: 3 }}>{f.note}</div>
                    </div>
                    <select
                      value={f.status}
                      onChange={(e) =>
                        onUpdateBook({
                          foreshadows: foreshadows.map((x) =>
                            x.id === f.id ? { ...x, status: e.target.value } : x,
                          ),
                        })
                      }
                      className="saios-select"
                      style={{ width: 112 }}
                    >
                      <option value="planted">待回收</option>
                      <option value="payoff">已回收</option>
                      <option value="archived">已归档</option>
                    </select>
                    <button
                      type="button"
                      onClick={() =>
                        onUpdateBook({ foreshadows: foreshadows.filter((x) => x.id !== f.id) })
                      }
                      className="saios-btn-ghost is-icon is-danger"
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {tab === "graph" && <NovelCanonGraph book={book} />}
      </section>
    </div>
  );
}
