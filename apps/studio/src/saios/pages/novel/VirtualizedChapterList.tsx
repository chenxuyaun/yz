import { useRef } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { CheckCircle2, Trash2 } from "lucide-react";
import type { NovelChapter } from "../../saios-api";
import { chapterStatusMeta, countNovelWords } from "./novel-types";

interface VirtualizedChapterListProps {
  chapters: NovelChapter[];
  activeChapterId?: string;
  canDelete: boolean;
  onSelect: (chapterId: string) => void;
  onDelete: (chapterId: string) => void;
}

export function VirtualizedChapterList({
  chapters,
  activeChapterId,
  canDelete,
  onSelect,
  onDelete,
}: VirtualizedChapterListProps) {
  const parentRef = useRef<HTMLDivElement | null>(null);

  const virtualizer = useVirtualizer({
    count: chapters.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => 56,
    overscan: 8,
  });

  return (
    <div ref={parentRef} style={{ flex: 1, overflowY: "auto", minHeight: 0 }}>
      <div
        style={{
          height: virtualizer.getTotalSize(),
          width: "100%",
          position: "relative",
        }}
      >
        {virtualizer.getVirtualItems().map((vItem) => {
          const c = chapters[vItem.index];
          if (!c) return null;
          const meta = chapterStatusMeta(c.status);
          return (
            <div
              key={c.id}
              style={{
                position: "absolute",
                top: 0,
                left: 0,
                width: "100%",
                transform: `translateY(${vItem.start}px)`,
                paddingBottom: 6,
              }}
            >
              <div
                onClick={() => onSelect(c.id)}
                className={`saios-subcard is-clickable ${activeChapterId === c.id ? "is-active" : ""}`}
                style={{ flexDirection: "row", alignItems: "center", gap: 8, padding: "8px 10px" }}
              >
                <CheckCircle2 size={14} style={{ color: meta.dotColor, flexShrink: 0 }} />
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div
                    style={{
                      fontSize: 12.5,
                      fontWeight: 700,
                      color: "#fff",
                      whiteSpace: "nowrap",
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                    }}
                  >
                    {c.title}
                  </div>
                  <div style={{ fontSize: 10.5, color: "var(--saios-muted)", display: "flex", gap: 6 }}>
                    <span>{c.volume || "第一卷"}</span>
                    <span>·</span>
                    <span>{countNovelWords(c.content)} 字</span>
                    <span>·</span>
                    <span>{meta.label}</span>
                  </div>
                </div>
                {canDelete && (
                  <button
                    type="button"
                    aria-label="删除章节"
                    onClick={(e) => {
                      e.stopPropagation();
                      onDelete(c.id);
                    }}
                    className="saios-btn-ghost is-icon is-danger"
                    style={{ width: 22, height: 22, border: 0 }}
                  >
                    <Trash2 size={11} />
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
