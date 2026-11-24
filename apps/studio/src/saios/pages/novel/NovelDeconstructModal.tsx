import { useCallback, useEffect, useRef, useState } from "react";
import {
  FileText,
  Layers,
  Loader2,
  Sparkles,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import {
  type NovelBook,
  type NovelDeconstructTemplate,
  saiosRpc,
} from "../../saios-api";

export function NovelDeconstructModal({
  onClose,
  onBookCreated,
}: {
  onClose: () => void;
  onBookCreated: (book: NovelBook, allBooks: NovelBook[]) => void;
}) {
  const [tab, setTab] = useState<"extract" | "library">("extract");
  const [title, setTitle] = useState("");
  const [sourceKind, setSourceKind] = useState<"novel" | "script">("novel");
  const [rawText, setRawText] = useState("");
  const [templates, setTemplates] = useState<NovelDeconstructTemplate[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [creatingForId, setCreatingForId] = useState<string | null>(null);
  const [newTitle, setNewTitle] = useState("");
  const [newPremise, setNewPremise] = useState("");
  const fileRef = useRef<HTMLInputElement | null>(null);

  const loadTemplates = useCallback(async () => {
    try {
      const res = await saiosRpc<{ templates?: NovelDeconstructTemplate[] }>(
        "saios_novel_templates_list",
      );
      setTemplates(res.templates ?? []);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  useEffect(() => {
    void loadTemplates();
  }, [loadTemplates]);

  const handleFilePick = async (file?: File) => {
    if (!file) return;
    try {
      const text = await file.text();
      setRawText(text);
      if (!title.trim()) {
        setTitle(file.name.replace(/\.(txt|md)$/i, ""));
      }
      if (file.name.includes("剧本")) {
        setSourceKind("script");
      }
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "读取文件失败");
    }
  };

  const handleDeconstruct = async () => {
    if (busy || rawText.trim().length < 40) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const res = await saiosRpc<{
        template: NovelDeconstructTemplate;
        templates?: NovelDeconstructTemplate[];
      }>("saios_novel_deconstruct", {
        title: title.trim() || null,
        sourceKind,
        rawText,
      });
      if (res.templates) setTemplates(res.templates);
      setNotice(`已完成拆解并保存到模板库：《${res.template.name}》`);
      setTab("library");
      setCreatingForId(res.template.id);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteTemplate = async (id: string) => {
    try {
      const res = await saiosRpc<{ templates?: NovelDeconstructTemplate[] }>(
        "saios_novel_template_delete",
        { id },
      );
      setTemplates(res.templates ?? []);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const handleCreateBook = async (templateId: string) => {
    if (busy || (!newTitle.trim() && !newPremise.trim())) return;
    setBusy(true);
    setError("");
    try {
      const res = await saiosRpc<{ book: NovelBook; books?: NovelBook[] }>(
        "saios_novel_template_create_book",
        {
          templateId,
          newTitle: newTitle.trim(),
          newPremise: newPremise.trim(),
        },
      );
      onBookCreated(res.book, res.books ?? [res.book]);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-label="智能拆书与拆剧本模板库"
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 80,
        background: "rgb(2 8 22 / 78%)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: 20,
      }}
    >
      <div
        className="saios-card"
        style={{
          width: "min(820px, 95vw)",
          maxHeight: "88vh",
          display: "flex",
          flexDirection: "column",
          gap: 12,
          padding: 18,
          overflow: "hidden",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <Layers size={17} color="#fbbf24" />
            <strong style={{ fontSize: 15 }}>智能拆书 / 拆剧本 · 结构模板库</strong>
            <span className="saios-tag" style={{ fontSize: 10.5 }}>
              仅提炼钩子/节奏/节拍骨架 · 零原文复制
            </span>
          </div>
          <button type="button" onClick={onClose} className="saios-btn-ghost is-icon" aria-label="关闭">
            <X size={15} />
          </button>
        </div>

        <div className="saios-novel-tabs" style={{ alignSelf: "flex-start" }}>
          <button
            type="button"
            onClick={() => setTab("extract")}
            className={`saios-novel-tab ${tab === "extract" ? "is-active" : ""}`}
          >
            <FileText size={12} /> 新建拆书 / 拆剧本
          </button>
          <button
            type="button"
            onClick={() => setTab("library")}
            className={`saios-novel-tab ${tab === "library" ? "is-active" : ""}`}
          >
            <Layers size={12} /> 骨架模板库 ({templates.length})
          </button>
        </div>

        {error && (
          <div style={{ fontSize: 12, color: "#fda4af", padding: "6px 10px", borderRadius: 7, background: "rgb(136 19 55 / 35%)" }}>
            ⚠ {error}
          </div>
        )}
        {notice && (
          <div style={{ fontSize: 12, color: "#86efac", padding: "6px 10px", borderRadius: 7, background: "rgb(22 101 52 / 35%)" }}>
            ✓ {notice}
          </div>
        )}

        {tab === "extract" ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 10, overflowY: "auto", flex: 1 }}>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
              <input
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="参考样本名称（如：都市异能黄金三章样本）"
                className="saios-input"
                style={{ flex: 1, minWidth: 220 }}
              />
              <select
                aria-label="样本类型"
                value={sourceKind}
                onChange={(e) => setSourceKind(e.target.value as "novel" | "script")}
                className="saios-select"
                style={{ width: 130 }}
              >
                <option value="novel">小说拆书</option>
                <option value="script">短剧/漫剧拆剧本</option>
              </select>
              <input
                ref={fileRef}
                type="file"
                accept=".txt,.md,text/plain,text/markdown"
                style={{ display: "none" }}
                onChange={(e) => {
                  void handleFilePick(e.target.files?.[0]);
                  e.target.value = "";
                }}
              />
              <button
                type="button"
                onClick={() => fileRef.current?.click()}
                className="saios-btn-ghost is-sm"
              >
                <Upload size={12} /> 导入 .txt / .md
              </button>
            </div>

            <textarea
              rows={11}
              value={rawText}
              onChange={(e) => setRawText(e.target.value)}
              placeholder="粘贴小说章节或剧本文本（至少 40 字；超长全本将自动抽样开篇+中段转折+高潮段，安全分析结构与节奏）…"
              className="saios-textarea"
              style={{ flex: 1, minHeight: 220 }}
            />

            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
              <span style={{ fontSize: 11.5, color: "var(--saios-muted)" }}>
                已输入 {rawText.trim().length.toLocaleString()} 字
              </span>
              <button
                type="button"
                disabled={busy || rawText.trim().length < 40}
                onClick={() => void handleDeconstruct()}
                className="saios-btn-primary is-sm"
              >
                {busy ? <Loader2 size={13} className="saios-spin" /> : <Sparkles size={13} />}
                {busy ? "正在拆解结构骨架…" : "开始拆书并沉淀模板"}
              </button>
            </div>
          </div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 10, overflowY: "auto", flex: 1 }}>
            {templates.length === 0 ? (
              <div style={{ fontSize: 12.5, color: "var(--saios-muted)", padding: 24, textAlign: "center" }}>
                模板库暂无骨架。请先切换到「新建拆书 / 拆剧本」导入样本提炼可复用骨架。
              </div>
            ) : (
              templates.map((tpl) => {
                const openForm = creatingForId === tpl.id;
                return (
                  <div
                    key={tpl.id}
                    className="saios-subcard"
                    style={{ padding: 12, display: "flex", flexDirection: "column", gap: 7 }}
                  >
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 7, flexWrap: "wrap" }}>
                        <strong style={{ fontSize: 13.5, color: "#fef3c7" }}>{tpl.name}</strong>
                        <span className="saios-tag" style={{ fontSize: 10.5 }}>
                          {tpl.sourceKind === "script" ? "剧本骨架" : "小说骨架"} · {tpl.genre}
                        </span>
                      </div>
                      <div style={{ display: "flex", gap: 6 }}>
                        <button
                          type="button"
                          onClick={() => {
                            setCreatingForId(openForm ? null : tpl.id);
                            setNewTitle("");
                            setNewPremise("");
                          }}
                          className="saios-btn-primary is-sm"
                        >
                          <Sparkles size={12} /> 按此骨架开新书
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDeleteTemplate(tpl.id)}
                          className="saios-btn-ghost is-icon is-danger"
                          aria-label="删除模板"
                        >
                          <Trash2 size={12} />
                        </button>
                      </div>
                    </div>

                    <div style={{ fontSize: 12, color: "#fde68a" }}>
                      <strong>核心钩子：</strong>{tpl.coreHook}
                    </div>
                    <div style={{ fontSize: 12, color: "#cbd5e1" }}>
                      <strong>节奏曲线：</strong>{tpl.pacingCurve}
                    </div>
                    {tpl.chapterBeatTemplate.length > 0 && (
                      <div style={{ fontSize: 11.5, color: "#94a3b8" }}>
                        <strong>节拍公式：</strong>{tpl.chapterBeatTemplate.join(" → ")}
                      </div>
                    )}
                    {tpl.styleFingerprint.length > 0 && (
                      <div style={{ display: "flex", gap: 5, flexWrap: "wrap" }}>
                        {tpl.styleFingerprint.map((s, i) => (
                          <span key={`${s}-${i}`} className="saios-tag" style={{ fontSize: 10.5 }}>
                            {s}
                          </span>
                        ))}
                      </div>
                    )}

                    {openForm && (
                      <div
                        style={{
                          marginTop: 4,
                          padding: 10,
                          borderRadius: 8,
                          background: "rgb(6 14 32 / 86%)",
                          border: "1px solid rgb(56 189 248 / 35%)",
                          display: "flex",
                          flexDirection: "column",
                          gap: 7,
                        }}
                      >
                        <div style={{ fontSize: 11.5, color: "#7dd3fc" }}>
                          输入全新原创创意，系统仅复用上述节奏与节拍公式生成 100% 原创新书：
                        </div>
                        <input
                          value={newTitle}
                          onChange={(e) => setNewTitle(e.target.value)}
                          placeholder="新书书名（可留空由 AI 拟定）"
                          className="saios-input"
                        />
                        <textarea
                          rows={2}
                          value={newPremise}
                          onChange={(e) => setNewPremise(e.target.value)}
                          placeholder="新书核心脑洞（主角身份、金手指/困境、开篇冲突）"
                          className="saios-textarea"
                        />
                        <div style={{ display: "flex", gap: 8 }}>
                          <button
                            type="button"
                            disabled={busy || (!newTitle.trim() && !newPremise.trim())}
                            onClick={() => void handleCreateBook(tpl.id)}
                            className="saios-btn-primary is-sm"
                          >
                            {busy ? <Loader2 size={12} className="saios-spin" /> : <Sparkles size={12} />}
                            {busy ? "正在生成原创新书…" : "确认生成原创新书"}
                          </button>
                          <button
                            type="button"
                            onClick={() => setCreatingForId(null)}
                            className="saios-btn-ghost is-sm"
                          >
                            取消
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        )}
      </div>
    </div>
  );
}
