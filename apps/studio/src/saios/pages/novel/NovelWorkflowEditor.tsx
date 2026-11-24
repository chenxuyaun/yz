import { useCallback, useMemo, useState } from "react";
import {
  addEdge,
  Background,
  Controls,
  Handle,
  Position,
  ReactFlow,
  useEdgesState,
  useNodesState,
  type Connection,
  type Edge,
  type Node,
  type NodeProps,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { GitBranch, Play, Plus, RotateCcw, Save, Trash2 } from "lucide-react";
import type {
  NovelBook,
  NovelChapter,
  NovelWorkflowEdgeSpec,
  NovelWorkflowGraph,
  NovelWorkflowNodeSpec,
} from "../../saios-api";

export type WorkflowNodeStatus = "idle" | "running" | "done" | "error";

export interface WorkflowNodeData extends Record<string, unknown> {
  label: string;
  mode: string;
  instruction: string;
  enabled: boolean;
  status?: WorkflowNodeStatus;
  summary?: string;
}

const MODE_OPTIONS: Array<{ value: string; label: string; color: string; producesText: boolean }> = [
  { value: "outline", label: "章节细纲", color: "#38bdf8", producesText: false },
  { value: "continue", label: "智能续写", color: "#34d399", producesText: true },
  { value: "deslop", label: "去 AI 味精修", color: "#fbbf24", producesText: true },
  { value: "critic", label: "四级审校体检", color: "#f472b6", producesText: false },
  { value: "canon_sync", label: "同步正史设定", color: "#a78bfa", producesText: false },
  { value: "impact_analysis", label: "变更影响分析", color: "#fb923c", producesText: false },
  { value: "character_sim", label: "角色认知推演", color: "#2dd4bf", producesText: false },
];

export const WORKFLOW_TEMPLATES: NovelWorkflowGraph[] = [
  {
    id: "tpl_three_step",
    name: "标准三步闭环（大纲→续写→审校）",
    nodes: [
      {
        id: "n1",
        type: "workflowStep",
        position: { x: 40, y: 110 },
        data: { label: "1. 梳理细纲", mode: "outline", instruction: "补全本章场景节拍", enabled: true },
      },
      {
        id: "n2",
        type: "workflowStep",
        position: { x: 310, y: 110 },
        data: { label: "2. 承接续写", mode: "continue", instruction: "按细纲推进 800 字", enabled: true },
      },
      {
        id: "n3",
        type: "workflowStep",
        position: { x: 580, y: 110 },
        data: { label: "3. 逻辑审校", mode: "critic", instruction: "核查正史与人物一致性", enabled: true },
      },
    ],
    edges: [
      { id: "e1_2", source: "n1", target: "n2" },
      { id: "e2_3", source: "n2", target: "n3" },
    ],
  },
  {
    id: "tpl_polish_canon",
    name: "深度精修流（续写→去AI味→正史→影响）",
    nodes: [
      {
        id: "p1",
        type: "workflowStep",
        position: { x: 30, y: 110 },
        data: { label: "1. 场景扩写", mode: "continue", instruction: "强化动作与环境细节", enabled: true },
      },
      {
        id: "p2",
        type: "workflowStep",
        position: { x: 270, y: 110 },
        data: { label: "2. 去 AI 味", mode: "deslop", instruction: "删除抽象总结与套话", enabled: true },
      },
      {
        id: "p3",
        type: "workflowStep",
        position: { x: 510, y: 40 },
        data: { label: "3. 正史提炼", mode: "canon_sync", instruction: "提取新增设定与伏笔", enabled: true },
      },
      {
        id: "p4",
        type: "workflowStep",
        position: { x: 510, y: 185 },
        data: { label: "4. 影响评估", mode: "impact_analysis", instruction: "检查后续章节因果冲击", enabled: true },
      },
    ],
    edges: [
      { id: "ep1_2", source: "p1", target: "p2" },
      { id: "ep2_3", source: "p2", target: "p3" },
      { id: "ep2_4", source: "p2", target: "p4" },
    ],
  },
  {
    id: "tpl_character_driven",
    name: "角色驱动推演（模拟→细纲→续写）",
    nodes: [
      {
        id: "c1",
        type: "workflowStep",
        position: { x: 40, y: 110 },
        data: { label: "1. 角色认知推演", mode: "character_sim", instruction: "推演主角当下动机与隐瞒", enabled: true },
      },
      {
        id: "c2",
        type: "workflowStep",
        position: { x: 310, y: 110 },
        data: { label: "2. 冲突细纲", mode: "outline", instruction: "围绕心理博弈生成冲突节拍", enabled: true },
      },
      {
        id: "c3",
        type: "workflowStep",
        position: { x: 580, y: 110 },
        data: { label: "3. 正文生成", mode: "continue", instruction: "落笔对话与神态交锋", enabled: true },
      },
    ],
    edges: [
      { id: "ec1_2", source: "c1", target: "c2" },
      { id: "ec2_3", source: "c2", target: "c3" },
    ],
  },
];

/** 对工作流节点按有向边进行拓扑排序（遇到环时按原有顺序兜底）。 */
export function topoSortWorkflowNodes<T extends { id: string }>(
  nodes: T[],
  edges: Array<{ source: string; target: string }>,
): T[] {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const inDegree = new Map<string, number>(nodes.map((n) => [n.id, 0]));
  const adj = new Map<string, string[]>(nodes.map((n) => [n.id, []]));

  for (const e of edges) {
    if (!byId.has(e.source) || !byId.has(e.target) || e.source === e.target) continue;
    adj.get(e.source)?.push(e.target);
    inDegree.set(e.target, (inDegree.get(e.target) ?? 0) + 1);
  }

  const queue: string[] = [];
  for (const n of nodes) {
    if ((inDegree.get(n.id) ?? 0) === 0) queue.push(n.id);
  }

  const sorted: T[] = [];
  const visited = new Set<string>();
  while (queue.length > 0) {
    const id = queue.shift()!;
    if (visited.has(id)) continue;
    visited.add(id);
    const node = byId.get(id);
    if (node) sorted.push(node);
    for (const next of adj.get(id) ?? []) {
      const deg = (inDegree.get(next) ?? 1) - 1;
      inDegree.set(next, deg);
      if (deg <= 0) queue.push(next);
    }
  }

  for (const n of nodes) {
    if (!visited.has(n.id)) sorted.push(n);
  }
  return sorted;
}

function WorkflowStepNode({ data, selected }: NodeProps<Node<WorkflowNodeData>>) {
  const modeMeta = MODE_OPTIONS.find((m) => m.value === data.mode) ?? MODE_OPTIONS[1];
  const status = data.status ?? "idle";
  const statusColor =
    status === "running"
      ? "#38bdf8"
      : status === "done"
        ? "#34d399"
        : status === "error"
          ? "#f87171"
          : "rgba(148,163,184,0.45)";

  return (
    <div
      style={{
        minWidth: 205,
        maxWidth: 230,
        borderRadius: 10,
        padding: "10px 12px",
        background: selected ? "#172554" : "#0f172a",
        border: `1.5px solid ${selected ? modeMeta.color : statusColor}`,
        boxShadow: status === "running" ? `0 0 14px ${modeMeta.color}55` : "0 4px 12px rgba(0,0,0,0.35)",
        color: "#e2e8f0",
        opacity: data.enabled ? 1 : 0.48,
      }}
    >
      <Handle type="target" position={Position.Left} style={{ background: modeMeta.color, width: 9, height: 9 }} />
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 6, marginBottom: 4 }}>
        <span style={{ fontSize: 10, fontWeight: 700, color: modeMeta.color }}>{modeMeta.label}</span>
        <span style={{ fontSize: 10, color: statusColor }}>
          {status === "running" ? "运行中…" : status === "done" ? "✓ 完成" : status === "error" ? "✕ 失败" : data.enabled ? "已启用" : "已跳过"}
        </span>
      </div>
      <div style={{ fontSize: 12.5, fontWeight: 700, color: "#fff", marginBottom: 3 }}>{data.label}</div>
      <div
        style={{
          fontSize: 10.5,
          color: "#94a3b8",
          whiteSpace: "nowrap",
          overflow: "hidden",
          textOverflow: "ellipsis",
        }}
      >
        {data.instruction || "使用默认模式提示词"}
      </div>
      <Handle type="source" position={Position.Right} style={{ background: modeMeta.color, width: 9, height: 9 }} />
    </div>
  );
}

const NODE_TYPES = { workflowStep: WorkflowStepNode };

export interface WorkflowStepOutput {
  nodeId: string;
  label: string;
  mode: string;
  model: string;
  output: string;
}

interface NovelWorkflowEditorProps {
  book: NovelBook;
  chapter: NovelChapter;
  canWrite: boolean;
  aiBusy: boolean;
  onSaveWorkflow: (graph: NovelWorkflowGraph) => void;
  onExecuteStep: (params: {
    mode: string;
    instruction: string;
    currentText: string;
    outline: string;
  }) => Promise<{ generated: string; model: string; totalTokens?: number }>;
  onFinishWorkflow: (result: {
    finalText: string | null;
    outlineText: string | null;
    logs: string[];
    stepOutputs?: WorkflowStepOutput[];
  }) => void;
  onSendToExternalOrchestrator: () => void;
}

export function NovelWorkflowEditor({
  book,
  chapter,
  canWrite,
  aiBusy,
  onSaveWorkflow,
  onExecuteStep,
  onFinishWorkflow,
  onSendToExternalOrchestrator,
}: NovelWorkflowEditorProps) {
  const initialGraph: NovelWorkflowGraph = useMemo(() => {
    return book.customWorkflows?.[0] ?? WORKFLOW_TEMPLATES[0];
  }, [book.customWorkflows]);

  const [workflowId, setWorkflowId] = useState(initialGraph.id);
  const [workflowName, setWorkflowName] = useState(initialGraph.name);
  const [nodes, setNodes, onNodesChange] = useNodesState<Node<WorkflowNodeData>>(
    initialGraph.nodes.map((n) => ({
      id: n.id,
      type: "workflowStep",
      position: n.position,
      data: { ...n.data, status: "idle" as WorkflowNodeStatus },
    })),
  );
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>(
    initialGraph.edges.map((e) => ({ id: e.id, source: e.source, target: e.target, animated: true })),
  );
  const [selectedNodeId, setSelectedNodeId] = useState<string>(initialGraph.nodes[0]?.id ?? "");
  const [running, setRunning] = useState(false);
  const [runLogs, setRunLogs] = useState<string[]>([]);
  const [stepOutputs, setStepOutputs] = useState<WorkflowStepOutput[]>([]);

  const selectedNode = useMemo(
    () => nodes.find((n) => n.id === selectedNodeId) ?? null,
    [nodes, selectedNodeId],
  );

  const onConnect = useCallback((connection: Connection) => {
    setEdges((eds) => addEdge({ ...connection, animated: true }, eds));
  }, [setEdges]);

  const applyTemplate = (tpl: NovelWorkflowGraph) => {
    setWorkflowId(tpl.id);
    setWorkflowName(tpl.name);
    setNodes(
      tpl.nodes.map((n) => ({
        id: n.id,
        type: "workflowStep",
        position: n.position,
        data: { ...n.data, status: "idle" },
      })),
    );
    setEdges(tpl.edges.map((e) => ({ id: e.id, source: e.source, target: e.target, animated: true })));
    setSelectedNodeId(tpl.nodes[0]?.id ?? "");
    setRunLogs([]);
  };

  const handleAddNode = () => {
    const idx = nodes.length + 1;
    const id = `wf_${Date.now().toString(36)}`;
    const newNode: Node<WorkflowNodeData> = {
      id,
      type: "workflowStep",
      position: { x: 80 + ((idx * 90) % 520), y: 70 + ((idx * 55) % 180) },
      data: {
        label: `节点 ${idx}`,
        mode: "continue",
        instruction: "",
        enabled: true,
        status: "idle",
      },
    };
    setNodes((prev) => [...prev, newNode]);
    if (selectedNodeId) {
      setEdges((prev) => [
        ...prev,
        { id: `e_${selectedNodeId}_${id}`, source: selectedNodeId, target: id, animated: true },
      ]);
    }
    setSelectedNodeId(id);
  };

  const handleDeleteSelected = () => {
    if (!selectedNodeId) return;
    setNodes((prev) => prev.filter((n) => n.id !== selectedNodeId));
    setEdges((prev) => prev.filter((e) => e.source !== selectedNodeId && e.target !== selectedNodeId));
    setSelectedNodeId("");
  };

  const updateSelectedNodeData = (patch: Partial<WorkflowNodeData>) => {
    if (!selectedNodeId) return;
    setNodes((prev) =>
      prev.map((n) => (n.id === selectedNodeId ? { ...n, data: { ...n.data, ...patch } } : n)),
    );
  };

  const handleSave = () => {
    const graph: NovelWorkflowGraph = {
      id: workflowId || `wf_${Date.now()}`,
      name: workflowName.trim() || "自定义工作流",
      nodes: nodes.map(
        (n): NovelWorkflowNodeSpec => ({
          id: n.id,
          type: n.type,
          position: n.position,
          data: {
            label: n.data.label,
            mode: n.data.mode,
            instruction: n.data.instruction,
            enabled: n.data.enabled,
          },
        }),
      ),
      edges: edges.map(
        (e): NovelWorkflowEdgeSpec => ({
          id: e.id,
          source: e.source,
          target: e.target,
        }),
      ),
    };
    onSaveWorkflow(graph);
  };

  const handleRunWorkflow = async () => {
    if (running || aiBusy || !canWrite) return;
    const ordered = topoSortWorkflowNodes(nodes, edges).filter((n) => n.data.enabled);
    if (!ordered.length) return;

    setRunning(true);
    setRunLogs([]);
    setStepOutputs([]);
    setNodes((prev) => prev.map((n) => ({ ...n, data: { ...n.data, status: "idle" } })));

    let workingText = chapter.content;
    let workingOutline = chapter.outline;
    let producedText = false;
    let producedOutline = false;
    const logs: string[] = [];
    const outputs: WorkflowStepOutput[] = [];
    const upstreamNotes: string[] = [];

    try {
      for (const step of ordered) {
        setNodes((prev) =>
          prev.map((n) => (n.id === step.id ? { ...n, data: { ...n.data, status: "running" } } : n)),
        );
        try {
          const upstreamContext = upstreamNotes.length
            ? `\n\n[上游节点参考]\n${upstreamNotes.slice(-2).join("\n---\n")}`
            : "";
          const effectiveInstruction = `${step.data.instruction || ""}${upstreamContext}`.trim();
          const res = await onExecuteStep({
            mode: step.data.mode,
            instruction: effectiveInstruction,
            currentText: workingText,
            outline: workingOutline,
          });
          const modeMeta = MODE_OPTIONS.find((m) => m.value === step.data.mode);
          const generatedText = res.generated.trim();
          if (step.data.mode === "outline") {
            workingOutline = generatedText;
            producedOutline = true;
          } else if (modeMeta?.producesText) {
            workingText =
              step.data.mode === "continue" && workingText.trim()
                ? `${workingText.trim()}\n\n${generatedText}`
                : generatedText;
            producedText = true;
          } else if (generatedText) {
            // 审校 / 正史同步 / 影响分析 / 角色推演：不再丢弃结果，向下游传递摘要并保留完整输出供作者查看。
            upstreamNotes.push(
              `【${step.data.label}（${modeMeta?.label ?? step.data.mode}）】${generatedText.slice(0, 600)}`,
            );
          }
          outputs.push({
            nodeId: step.id,
            label: step.data.label,
            mode: step.data.mode,
            model: res.model,
            output: generatedText,
          });
          setStepOutputs([...outputs]);
          const logEntry = `[✓] ${step.data.label} (${modeMeta?.label ?? step.data.mode}) · ${res.model} · ${generatedText.length} 字`;
          logs.push(logEntry);
          setRunLogs([...logs]);
          setNodes((prev) =>
            prev.map((n) =>
              n.id === step.id
                ? { ...n, data: { ...n.data, status: "done", summary: generatedText.slice(0, 80) } }
                : n,
            ),
          );
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          logs.push(`[✕] ${step.data.label} 失败：${msg}`);
          setRunLogs([...logs]);
          setNodes((prev) =>
            prev.map((n) => (n.id === step.id ? { ...n, data: { ...n.data, status: "error" } } : n)),
          );
          break;
        }
      }

      onFinishWorkflow({
        finalText: producedText ? workingText : null,
        outlineText: producedOutline ? workingOutline : null,
        logs,
        stepOutputs: outputs,
      });
    } finally {
      setRunning(false);
    }
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10, height: "100%", minHeight: 520 }}>
      <div className="saios-card" style={{ padding: "10px 12px", display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center", justifyContent: "space-between" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <span style={{ fontSize: 13, fontWeight: 700, color: "#fff" }}>小说原生工作流编排</span>
          <select
            value={workflowId}
            onChange={(e) => {
              const tpl = WORKFLOW_TEMPLATES.find((t) => t.id === e.target.value);
              if (tpl) applyTemplate(tpl);
            }}
            className="saios-input"
            style={{ width: 250, fontSize: 12 }}
          >
            {WORKFLOW_TEMPLATES.map((t) => (
              <option key={t.id} value={t.id}>
                模板：{t.name}
              </option>
            ))}
            {!WORKFLOW_TEMPLATES.some((t) => t.id === workflowId) && (
              <option value={workflowId}>当前：{workflowName}</option>
            )}
          </select>
          <button type="button" onClick={handleAddNode} className="saios-btn-ghost is-sm">
            <Plus size={12} /> 添加节点
          </button>
          <button
            type="button"
            onClick={() => applyTemplate(WORKFLOW_TEMPLATES[0])}
            className="saios-btn-ghost is-sm"
            title="重置为默认三步闭环"
          >
            <RotateCcw size={12} /> 重置
          </button>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
          <button type="button" onClick={handleSave} className="saios-btn-ghost is-sm">
            <Save size={12} /> 保存到本书
          </button>
          <button
            type="button"
            disabled={running || aiBusy || !canWrite}
            onClick={() => void handleRunWorkflow()}
            className="saios-btn-primary is-sm"
          >
            <Play size={12} /> {running ? "工作流执行中…" : "运行当前章节工作流"}
          </button>
          <button type="button" onClick={onSendToExternalOrchestrator} className="saios-btn-ghost is-sm">
            <GitBranch size={12} /> 送往外部编排台
          </button>
        </div>
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "1fr 290px", gap: 10, flex: 1, minHeight: 430 }}>
        <div
          style={{
            borderRadius: 12,
            overflow: "hidden",
            border: "1px solid var(--saios-border)",
            background: "rgba(9, 13, 24, 0.92)",
            minHeight: 420,
          }}
        >
          <ReactFlow
            nodes={nodes}
            edges={edges}
            nodeTypes={NODE_TYPES}
            onNodesChange={onNodesChange}
            onEdgesChange={onEdgesChange}
            onConnect={onConnect}
            onNodeClick={(_ev, node) => setSelectedNodeId(node.id)}
            fitView
          >
            <Background gap={18} size={1} color="rgba(148,163,184,0.12)" />
            <Controls />
          </ReactFlow>
        </div>

        <aside className="saios-card" style={{ padding: 12, display: "flex", flexDirection: "column", gap: 10 }}>
          <div style={{ fontSize: 12.5, fontWeight: 700, color: "#fff" }}>节点属性与执行日志</div>
          {selectedNode ? (
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <label style={{ fontSize: 11, color: "var(--saios-muted)" }}>
                节点标题
                <input
                  value={selectedNode.data.label}
                  onChange={(e) => updateSelectedNodeData({ label: e.target.value })}
                  className="saios-input"
                  style={{ marginTop: 4 }}
                />
              </label>
              <label style={{ fontSize: 11, color: "var(--saios-muted)" }}>
                AI 执行模式
                <select
                  value={selectedNode.data.mode}
                  onChange={(e) => updateSelectedNodeData({ mode: e.target.value })}
                  className="saios-input"
                  style={{ marginTop: 4 }}
                >
                  {MODE_OPTIONS.map((m) => (
                    <option key={m.value} value={m.value}>
                      {m.label}
                    </option>
                  ))}
                </select>
              </label>
              <label style={{ fontSize: 11, color: "var(--saios-muted)" }}>
                节点指令 / 提示词补充
                <textarea
                  value={selectedNode.data.instruction}
                  onChange={(e) => updateSelectedNodeData({ instruction: e.target.value })}
                  rows={3}
                  className="saios-input"
                  style={{ marginTop: 4, resize: "vertical" }}
                  placeholder="例如：保持冷峻克制文风，重点描写人物动作反馈"
                />
              </label>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, color: "#cbd5e1", cursor: "pointer" }}>
                  <input
                    type="checkbox"
                    checked={selectedNode.data.enabled}
                    onChange={(e) => updateSelectedNodeData({ enabled: e.target.checked })}
                  />
                  启用该节点
                </label>
                <button type="button" onClick={handleDeleteSelected} className="saios-btn-ghost is-sm is-danger">
                  <Trash2 size={12} /> 删除
                </button>
              </div>
            </div>
          ) : (
            <div style={{ fontSize: 12, color: "var(--saios-muted)" }}>点击左侧画布中的节点以编辑属性，或拖拽端口连线。</div>
          )}

          <div style={{ borderTop: "1px solid var(--saios-border)", paddingTop: 8, marginTop: "auto" }}>
            <div style={{ fontSize: 11, fontWeight: 700, color: "var(--saios-muted)", marginBottom: 6 }}>
              拓扑执行顺序（共 {topoSortWorkflowNodes(nodes, edges).filter((n) => n.data.enabled).length} 步）
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 4, maxHeight: 150, overflowY: "auto" }}>
              {runLogs.length ? (
                runLogs.map((l, i) => (
                  <div key={i} style={{ fontSize: 11, color: l.startsWith("[✕]") ? "#fca5a5" : "#a7f3d0" }}>
                    {l}
                  </div>
                ))
              ) : (
                topoSortWorkflowNodes(nodes, edges).map((n, idx) => (
                  <div key={n.id} style={{ fontSize: 11, color: n.data.enabled ? "#cbd5e1" : "#64748b" }}>
                    {idx + 1}. {n.data.label} {!n.data.enabled && "(跳过)"}
                  </div>
                ))
              )}
            </div>
            {stepOutputs.length > 0 && (
              <div style={{ marginTop: 8, display: "flex", flexDirection: "column", gap: 6, maxHeight: 200, overflowY: "auto" }}>
                <div style={{ fontSize: 11, fontWeight: 700, color: "#93c5fd" }}>
                  各节点生成产出（{stepOutputs.length}）
                </div>
                {stepOutputs.map((item) => (
                  <details key={`${item.nodeId}_${item.mode}`} className="saios-subcard" style={{ padding: "6px 8px" }}>
                    <summary style={{ fontSize: 11, fontWeight: 700, color: "#e2e8f0", cursor: "pointer" }}>
                      {item.label} · {item.output.length} 字
                    </summary>
                    <pre
                      style={{
                        margin: "6px 0 0",
                        whiteSpace: "pre-wrap",
                        wordBreak: "break-word",
                        fontSize: 11,
                        lineHeight: 1.5,
                        color: "#cbd5e1",
                        fontFamily: "inherit",
                      }}
                    >
                      {item.output}
                    </pre>
                  </details>
                ))}
              </div>
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}
