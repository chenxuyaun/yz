import { useSortable } from "@dnd-kit/react/sortable";
import { CheckCircle2, GripVertical, Trash2 } from "lucide-react";
import type { NovelChapter } from "../../saios-api";
import { chapterStatusMeta, countNovelWords } from "./novel-types";

interface SortableChapterItemProps {
  chapter: NovelChapter;
  index: number;
  volumeName: string;
  active: boolean;
  canDelete: boolean;
  onSelect: () => void;
  onDelete: () => void;
}

export function SortableChapterItem({
  chapter,
  index,
  volumeName,
  active,
  canDelete,
  onSelect,
  onDelete,
}: SortableChapterItemProps) {
  const { ref, handleRef, isDragging } = useSortable({
    id: chapter.id,
    index,
    group: volumeName,
  });

  const meta = chapterStatusMeta(chapter.status);

  return (
    <div
      ref={ref}
      onClick={onSelect}
      className={`saios-subcard is-clickable ${active ? "is-active" : ""}`}
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        padding: "8px 10px",
        opacity: isDragging ? 0.55 : 1,
      }}
    >
      <span
        ref={handleRef}
        onClick={(e) => e.stopPropagation()}
        title="拖动调整章节顺序"
        style={{
          cursor: "grab",
          color: "var(--saios-muted)",
          display: "inline-flex",
          alignItems: "center",
          flexShrink: 0,
        }}
      >
        <GripVertical size={13} />
      </span>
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
          {chapter.title}
        </div>
        <div style={{ fontSize: 10.5, color: "var(--saios-muted)", display: "flex", gap: 6 }}>
          <span>{countNovelWords(chapter.content)} 字</span>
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
            onDelete();
          }}
          className="saios-btn-ghost is-icon is-danger"
          style={{ width: 22, height: 22, border: 0 }}
        >
          <Trash2 size={11} />
        </button>
      )}
    </div>
  );
}
