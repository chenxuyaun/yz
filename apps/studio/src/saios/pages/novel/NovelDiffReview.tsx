import { useMemo, useState } from "react";
import { Check, Eye, GitCompare, Sparkles, X } from "lucide-react";
import { buildLineDiff, countNovelWords, type AiProposal } from "./novel-types";

interface NovelDiffReviewProps {
  proposal: AiProposal;
  onAccept: (saveSnapshot: boolean) => void;
  onReject: (rememberReason?: string) => void;
}

export function NovelDiffReview({ proposal, onAccept, onReject }: NovelDiffReviewProps) {
  const [viewMode, setViewMode] = useState<"diff" | "preview">("diff");
  const [rejectNote, setRejectNote] = useState("");
  const [showRejectMemory, setShowRejectMemory] = useState(false);

  const origWords = countNovelWords(proposal.original);
  const nextWords = countNovelWords(proposal.proposed);
  const delta = nextWords - origWords;

  const diffLines = useMemo(
    () => buildLineDiff(proposal.original, proposal.proposed),
    [proposal.original, proposal.proposed],
  );

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10, flex: 1, minHeight: 0 }}>
      <div
        className="saios-subcard"
        style={{
          borderColor: "rgb(46 229 157 / 38%)",
          background: "linear-gradient(155deg, rgb(14 54 68 / 65%), rgb(9 24 52 / 86%))",
          padding: "10px 12px",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <span className="saios-novel-badge is-emerald">
              <Sparkles size={11} /> {proposal.label}
            </span>
            <span style={{ fontSize: 11.5, color: "#cfe0ff" }}>
              {origWords} → {nextWords} 字（{delta >= 0 ? `+${delta}` : delta} 字）
            </span>
            <span style={{ fontSize: 11, color: "var(--saios-muted)" }}>
              {proposal.model} · {proposal.latencyMs}ms
            </span>
          </div>

          <div className="saios-novel-tabs">
            <button
              type="button"
              onClick={() => setViewMode("diff")}
              className={`saios-novel-tab ${viewMode === "diff" ? "is-active" : ""}`}
            >
              <GitCompare size={12} /> Diff 对比
            </button>
            <button
              type="button"
              onClick={() => setViewMode("preview")}
              className={`saios-novel-tab ${viewMode === "preview" ? "is-active" : ""}`}
            >
              <Eye size={12} /> 成品预览
            </button>
          </div>
        </div>

        {proposal.criticNote && (
          <div style={{ fontSize: 11.5, color: "#ffe09e", marginTop: 4 }}>
            审查联动提示：{proposal.criticNote}
          </div>
        )}
        {(proposal.usedContextSources ?? []).length > 0 && (
          <details style={{ marginTop: 4, fontSize: 11, color: "#bed7ff" }}>
            <summary style={{ cursor: "pointer", userSelect: "none" }}>
              本次生成参考来源（{proposal.usedContextSources?.length} 项正史与记忆）
            </summary>
            <div style={{ display: "flex", gap: 4, flexWrap: "wrap", marginTop: 5 }}>
              {proposal.usedContextSources?.map((src, i) => (
                <span key={i} className="saios-novel-badge" style={{ fontSize: 10.5 }}>
                  {src}
                </span>
              ))}
            </div>
          </details>
        )}
      </div>

      {viewMode === "diff" ? (
        <div className="saios-novel-diff-box">
          {diffLines.map((line, idx) => (
            <div
              key={idx}
              className={`saios-novel-diff-line ${
                line.kind === "add" ? "is-add" : line.kind === "del" ? "is-del" : "is-same"
              }`}
            >
              <span style={{ display: "inline-block", width: 16, opacity: 0.7 }}>
                {line.kind === "add" ? "+" : line.kind === "del" ? "-" : " "}
              </span>
              {line.text || " "}
            </div>
          ))}
        </div>
      ) : (
        <div className="saios-novel-diff-box" style={{ whiteSpace: "pre-wrap", color: "#edf3ff" }}>
          {proposal.proposed}
        </div>
      )}

      {showRejectMemory && (
        <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
          <input
            value={rejectNote}
            onChange={(e) => setRejectNote(e.target.value)}
            placeholder="记录一条文风记忆（如：不要用过多排比句 / 保持林澈冷淡口吻）…"
            className="saios-input"
            style={{ flex: 1, fontSize: 12 }}
          />
          <button
            type="button"
            onClick={() => onReject(rejectNote.trim() || undefined)}
            className="saios-btn-primary is-sm"
          >
            确认驳回并沉淀记忆
          </button>
        </div>
      )}

      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <button type="button" onClick={() => onAccept(true)} className="saios-btn-primary is-sm">
          <Check size={13} /> 采纳并留存版本快照
        </button>
        <button type="button" onClick={() => onAccept(false)} className="saios-btn-ghost is-sm">
          仅替换正文
        </button>
        <button
          type="button"
          onClick={() => setShowRejectMemory((v) => !v)}
          className="saios-btn-ghost is-sm"
          style={{ marginLeft: "auto" }}
        >
          驳回并记录文风偏好
        </button>
        <button type="button" onClick={() => onReject()} className="saios-btn-ghost is-sm is-danger">
          <X size={13} /> 直接放弃
        </button>
      </div>
    </div>
  );
}
