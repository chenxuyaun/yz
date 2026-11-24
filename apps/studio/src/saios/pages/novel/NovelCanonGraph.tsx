import { useMemo } from "react";
import { Background, Controls, ReactFlow, type Edge, type Node } from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import type { NovelBook } from "../../saios-api";

interface NovelCanonGraphProps {
  book: NovelBook;
}

export function NovelCanonGraph({ book }: NovelCanonGraphProps) {
  const { nodes, edges } = useMemo(() => {
    const outNodes: Node[] = [];
    const outEdges: Edge[] = [];

    const chars = (book.characterStates ?? []).filter((c) => c.canonStatus !== "deprecated");
    const rules = (book.worldRules ?? []).filter((r) => r.canonStatus !== "deprecated");
    const foreshadows = (book.foreshadows ?? []).filter((f) => f.canonStatus !== "deprecated");

    // 中心书目节点
    outNodes.push({
      id: "book_root",
      position: { x: 340, y: 20 },
      data: { label: `《${book.title}》正史网络` },
      style: {
        background: "linear-gradient(135deg, #1d4ed8, #0f172a)",
        color: "#fff",
        border: "1px solid rgba(142, 184, 255, 0.7)",
        borderRadius: 12,
        padding: "8px 14px",
        fontWeight: 700,
        fontSize: 13,
      },
    });

    chars.slice(0, 12).forEach((c, idx) => {
      const nid = `char_${c.id}`;
      outNodes.push({
        id: nid,
        position: { x: 40 + (idx % 3) * 230, y: 130 + Math.floor(idx / 3) * 110 },
        data: { label: `👤 ${c.name} (${c.role})` },
        style: {
          background: c.canonStatus === "pending" ? "rgba(88, 58, 14, 0.85)" : "rgba(18, 42, 92, 0.9)",
          color: "#edf3ff",
          border:
            c.canonStatus === "pending"
              ? "1px solid rgba(255, 190, 76, 0.65)"
              : "1px solid rgba(46, 229, 157, 0.5)",
          borderRadius: 10,
          padding: "6px 10px",
          fontSize: 12,
        },
      });
      outEdges.push({
        id: `e_root_${nid}`,
        source: "book_root",
        target: nid,
        style: { stroke: "rgba(140, 184, 255, 0.45)" },
      });

      // 自动识别人物关系文本中提到的其他角色
      for (const other of chars) {
        if (other.id !== c.id && other.name && c.relationships.includes(other.name)) {
          outEdges.push({
            id: `e_rel_${c.id}_${other.id}`,
            source: nid,
            target: `char_${other.id}`,
            label: "关系",
            animated: true,
            style: { stroke: "#2ee59d" },
            labelStyle: { fill: "#9cf7d1", fontSize: 10 },
          });
        }
      }
    });

    rules.slice(0, 8).forEach((r, idx) => {
      const nid = `rule_${r.id}`;
      outNodes.push({
        id: nid,
        position: { x: 760, y: 110 + idx * 78 },
        data: { label: `🌐 [${r.category}] ${r.title}` },
        style: {
          background: "rgba(15, 32, 68, 0.9)",
          color: "#bed7ff",
          border: "1px solid rgba(118, 175, 255, 0.45)",
          borderRadius: 10,
          padding: "6px 10px",
          fontSize: 11.5,
        },
      });
      outEdges.push({
        id: `e_root_${nid}`,
        source: "book_root",
        target: nid,
        style: { stroke: "rgba(118, 175, 255, 0.35)" },
      });
    });

    foreshadows.slice(0, 8).forEach((f, idx) => {
      const nid = `fs_${f.id}`;
      outNodes.push({
        id: nid,
        position: { x: 40 + (idx % 3) * 240, y: 420 + Math.floor(idx / 3) * 80 },
        data: { label: `✦ 伏笔：${f.title}` },
        style: {
          background: f.status === "payoff" ? "rgba(15, 72, 56, 0.85)" : "rgba(64, 42, 16, 0.85)",
          color: f.status === "payoff" ? "#9cf7d1" : "#ffe09e",
          border: "1px solid rgba(255, 190, 76, 0.45)",
          borderRadius: 10,
          padding: "6px 10px",
          fontSize: 11.5,
        },
      });
      for (const c of chars) {
        if (c.name && (f.note.includes(c.name) || f.title.includes(c.name))) {
          outEdges.push({
            id: `e_fs_${f.id}_${c.id}`,
            source: `char_${c.id}`,
            target: nid,
            label: f.status === "payoff" ? "已回收" : "关联伏笔",
            style: { stroke: "#ffbe4c" },
            labelStyle: { fill: "#ffe09e", fontSize: 10 },
          });
        }
      }
    });

    return { nodes: outNodes, edges: outEdges };
  }, [book.title, book.characterStates, book.worldRules, book.foreshadows]);

  return (
    <div
      style={{
        height: 480,
        width: "100%",
        borderRadius: 12,
        overflow: "hidden",
        border: "1px solid rgb(104 148 228 / 24%)",
        background: "rgb(5 12 30 / 85%)",
      }}
    >
      <ReactFlow nodes={nodes} edges={edges} fitView>
        <Background gap={18} size={1} color="rgba(120, 160, 230, 0.16)" />
        <Controls />
      </ReactFlow>
    </div>
  );
}
