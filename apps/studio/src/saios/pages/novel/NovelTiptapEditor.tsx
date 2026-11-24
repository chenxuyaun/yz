import { useEffect, useMemo, useRef, useState } from "react";
import Collaboration from "@tiptap/extension-collaboration";
import { EditorContent, useEditor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { Sparkles, Wand2 } from "lucide-react";
import type * as Y from "yjs";

interface NovelTiptapEditorProps {
  chapterKey: string;
  value: string;
  placeholder?: string;
  aiBusy?: boolean;
  editable?: boolean;
  collabDoc?: Y.Doc | null;
  onChange: (nextText: string) => void;
  onSelectionChange?: (selectedText: string) => void;
  onQuickAiAction?: (action: "rewrite" | "deslop" | "expand" | "handoff", selectedText: string) => void;
}

function escapeHtml(s: string): string {
  return s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function plainTextToHtml(text: string): string {
  if (!text) return "<p></p>";
  return text
    .split(/\r?\n/)
    .map((line) => (line.length > 0 ? `<p>${escapeHtml(line)}</p>` : "<p></p>"))
    .join("");
}

export function NovelTiptapEditor({
  chapterKey,
  value,
  placeholder,
  aiBusy,
  editable = true,
  collabDoc = null,
  onChange,
  onSelectionChange,
  onQuickAiAction,
}: NovelTiptapEditorProps) {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const lastEmittedRef = useRef(value);
  const lastChapterKeyRef = useRef(chapterKey);
  const [bubble, setBubble] = useState<{ top: number; left: number; text: string } | null>(null);

  const extensions = useMemo(() => {
    if (collabDoc) {
      return [
        StarterKit.configure({ undoRedo: false }),
        Collaboration.configure({ document: collabDoc, field: "prosemirror" }),
      ];
    }
    return [StarterKit];
  }, [collabDoc]);

  const editor = useEditor(
    {
      extensions,
      editable,
      content: collabDoc ? undefined : plainTextToHtml(value),
      editorProps: {
        attributes: {
          "data-placeholder": placeholder ?? "",
        },
      },
      onUpdate: ({ editor: ed }) => {
        const next = ed.getText({ blockSeparator: "\n" });
        lastEmittedRef.current = next;
        onChange(next);
      },
      onSelectionUpdate: ({ editor: ed }) => {
        const { from, to, empty } = ed.state.selection;
        if (empty || to <= from) {
          setBubble(null);
          onSelectionChange?.("");
          return;
        }
        const selected = ed.state.doc.textBetween(from, to, "\n").trim();
        onSelectionChange?.(selected);
        if (!selected || !wrapRef.current) {
          setBubble(null);
          return;
        }
        try {
          const coords = ed.view.coordsAtPos(from);
          const rect = wrapRef.current.getBoundingClientRect();
          const top = Math.max(8, coords.top - rect.top - 42);
          const left = Math.max(8, Math.min(rect.width - 250, coords.left - rect.left));
          setBubble({ top, left, text: selected });
        } catch {
          setBubble(null);
        }
      },
    },
    [extensions],
  );

  useEffect(() => {
    if (!editor) return;
    editor.setEditable(editable);
    if (!editable) setBubble(null);
  }, [editor, editable]);

  useEffect(() => {
    if (!editor) return;
    const chapterChanged = lastChapterKeyRef.current !== chapterKey;
    const externalChanged = value !== lastEmittedRef.current;
    if (collabDoc) {
      // 协作房间初次建立且 Yjs 片段为空时注入初始正文；
      // 外部显式改写（如采纳 AI 提案、恢复版本快照）也要同步回文档，不再被 collabDoc 吞掉。
      const fragment = collabDoc.getXmlFragment("prosemirror");
      if (fragment.length === 0 && value.trim()) {
        lastChapterKeyRef.current = chapterKey;
        lastEmittedRef.current = value;
        editor.commands.setContent(plainTextToHtml(value), { emitUpdate: false });
        return;
      }
      if (externalChanged && !chapterChanged) {
        const current = editor.getText({ blockSeparator: "\n" });
        if (current !== value) {
          lastEmittedRef.current = value;
          editor.commands.setContent(plainTextToHtml(value), { emitUpdate: false });
          setBubble(null);
          onSelectionChange?.("");
        }
      }
      lastChapterKeyRef.current = chapterKey;
      return;
    }
    if (chapterChanged || externalChanged) {
      lastChapterKeyRef.current = chapterKey;
      lastEmittedRef.current = value;
      editor.commands.setContent(plainTextToHtml(value), { emitUpdate: false });
      setBubble(null);
      onSelectionChange?.("");
    }
  }, [chapterKey, value, editor, collabDoc, onSelectionChange]);

  return (
    <div ref={wrapRef} className="saios-novel-editor-wrap">
      {bubble && editable && onQuickAiAction && (
        <div
          className="saios-novel-bubble"
          style={{ top: bubble.top, left: bubble.left }}
          onMouseDown={(e) => e.preventDefault()}
        >
          <button
            type="button"
            disabled={aiBusy}
            onClick={() => onQuickAiAction("rewrite", bubble.text)}
            className="saios-btn-primary is-sm"
            style={{ padding: "3px 8px", fontSize: 11 }}
          >
            <Wand2 size={11} /> 局部改写
          </button>
          <button
            type="button"
            disabled={aiBusy}
            onClick={() => onQuickAiAction("deslop", bubble.text)}
            className="saios-btn-ghost is-sm"
            style={{ padding: "3px 8px", fontSize: 11 }}
          >
            <Sparkles size={11} /> 去 AI 味
          </button>
          <button
            type="button"
            disabled={aiBusy}
            onClick={() => onQuickAiAction("expand", bubble.text)}
            className="saios-btn-ghost is-sm"
            style={{ padding: "3px 8px", fontSize: 11 }}
          >
            扩写细节
          </button>
          <button
            type="button"
            onClick={() => onQuickAiAction("handoff", bubble.text)}
            className="saios-btn-ghost is-sm"
            style={{ padding: "3px 8px", fontSize: 11 }}
          >
            交给对话
          </button>
        </div>
      )}
      <EditorContent editor={editor} style={{ flex: 1, display: "flex", flexDirection: "column" }} />
    </div>
  );
}
