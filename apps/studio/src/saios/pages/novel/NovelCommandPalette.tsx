import { useEffect, useMemo, useState } from "react";
import { Command, CornerDownLeft, Search, X } from "lucide-react";

export interface NovelCommandItem {
  id: string;
  group: string;
  label: string;
  hint?: string;
  keywords?: string;
  run: () => void;
}

interface NovelCommandPaletteProps {
  open: boolean;
  items: NovelCommandItem[];
  onClose: () => void;
}

export function NovelCommandPalette({ open, items, onClose }: NovelCommandPaletteProps) {
  const [query, setQuery] = useState("");
  const [activeIdx, setActiveIdx] = useState(0);

  useEffect(() => {
    if (open) {
      setQuery("");
      setActiveIdx(0);
    }
  }, [open]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return items.slice(0, 14);
    return items
      .filter((it) =>
        `${it.group} ${it.label} ${it.hint ?? ""} ${it.keywords ?? ""}`
          .toLowerCase()
          .includes(q),
      )
      .slice(0, 14);
  }, [items, query]);

  if (!open) return null;

  const safeIdx = Math.min(activeIdx, Math.max(0, filtered.length - 1));

  return (
    <div
      onClick={onClose}
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 120,
        background: "rgb(2 7 22 / 64%)",
        backdropFilter: "blur(6px)",
        display: "flex",
        alignItems: "flex-start",
        justifyContent: "center",
        paddingTop: "12vh",
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="saios-panel"
        style={{
          width: "min(560px, 92vw)",
          padding: 12,
          gap: 10,
          borderColor: "rgb(118 175 255 / 45%)",
          boxShadow: "0 24px 60px rgb(0 0 0 / 62%)",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <Command size={15} style={{ color: "#8cb8ff", flexShrink: 0 }} />
          <div style={{ position: "relative", flex: 1 }}>
            <Search
              size={13}
              style={{
                position: "absolute",
                left: 10,
                top: "50%",
                transform: "translateY(-50%)",
                color: "var(--saios-muted)",
              }}
            />
            <input
              autoFocus
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setActiveIdx(0);
              }}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.preventDefault();
                  onClose();
                } else if (e.key === "ArrowDown") {
                  e.preventDefault();
                  setActiveIdx((i) => (filtered.length ? (i + 1) % filtered.length : 0));
                } else if (e.key === "ArrowUp") {
                  e.preventDefault();
                  setActiveIdx((i) =>
                    filtered.length ? (i - 1 + filtered.length) % filtered.length : 0,
                  );
                } else if (e.key === "Enter" && filtered[safeIdx]) {
                  e.preventDefault();
                  filtered[safeIdx].run();
                  onClose();
                }
              }}
              placeholder="输入命令或章节名：续写、审校、人物、版本、专注、规划…"
              className="saios-input"
              style={{ paddingLeft: 30, fontSize: 13 }}
            />
          </div>
          <button type="button" onClick={onClose} className="saios-btn-ghost is-icon">
            <X size={13} />
          </button>
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: 4, maxHeight: 340, overflowY: "auto" }}>
          {filtered.length === 0 ? (
            <div style={{ padding: "14px 10px", textAlign: "center", fontSize: 12, color: "var(--saios-muted)" }}>
              未找到匹配的命令或章节
            </div>
          ) : (
            filtered.map((it, idx) => (
              <button
                key={it.id}
                type="button"
                onMouseEnter={() => setActiveIdx(idx)}
                onClick={() => {
                  it.run();
                  onClose();
                }}
                className={`saios-subcard is-clickable ${idx === safeIdx ? "is-active" : ""}`}
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  padding: "8px 10px",
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                  <span className="saios-novel-badge" style={{ fontSize: 10.5 }}>
                    {it.group}
                  </span>
                  <span style={{ fontSize: 12.5, fontWeight: 600, color: "#fff" }}>{it.label}</span>
                  {it.hint && (
                    <span style={{ fontSize: 11, color: "var(--saios-muted)" }}>{it.hint}</span>
                  )}
                </div>
                {idx === safeIdx && <CornerDownLeft size={12} style={{ color: "#8cb8ff" }} />}
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
