import { useCallback, useState } from "react";
import { CheckCircle2, RefreshCw, Send, Sparkles } from "lucide-react";
import {
  type AgentOsOverview,
  type ResourcesOverviewData,
  type SystemMetrics,
  formatCompactCount,
  navigateSaios,
  saiosAssetUrl,
  saiosRpc,
  useSaiosInit,
} from "../saios-api";

export function SaiosAgentOsPage() {
  const [overview, setOverview] = useState<AgentOsOverview | null>(null);
  const [metrics, setMetrics] = useState<SystemMetrics | null>(null);
  const [resData, setResData] = useState<ResourcesOverviewData | null>(null);
  const [loading, setLoading] = useState(true);
  const [prompt, setPrompt] = useState("");
  const [useSdk, setUseSdk] = useState(false);
  const [running, setRunning] = useState(false);
  const [runLog, setRunLog] = useState<{ engine: string; sessionId: string; reply: string; eventsCount: number } | null>(null);
  const [error, setError] = useState("");

  const loadAll = useCallback(async () => {
    setError("");
    await Promise.allSettled([
      saiosRpc<SystemMetrics>("system_metrics")
        .then(setMetrics)
        .catch((e) => setError(e instanceof Error ? e.message : String(e))),
      saiosRpc<ResourcesOverviewData>("saios_resources_overview")
        .then(setResData)
        .catch(() => {}),
      saiosRpc<AgentOsOverview>("saios_agent_os_overview")
        .then(setOverview)
        .catch((e) => setError(e instanceof Error ? e.message : String(e))),
    ]);
    setLoading(false);
  }, []);

  useSaiosInit(loadAll);

  const handleExecuteTurn = async () => {
    if (!prompt.trim() || running) return;
    setRunning(true);
    setError("");
    try {
      const res = await saiosRpc<typeof runLog>("dsh_run_agent_turn", {
        prompt: prompt.trim(),
        preferSdkRuntime: useSdk,
      });
      setRunLog(res);
      setPrompt("");
      await loadAll();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setRunning(false);
    }
  };

  const imgAssets = (resData?.items ?? []).filter((i) => i.kind === "image" || i.kind === "dsh-image").slice(0, 6);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <div className="saios-cols-2-rail" style={{ gridTemplateColumns: "minmax(0, 1fr) 330px" }}>
        <section className="saios-hero-banner" style={{ minHeight: 126, padding: "18px 24px" }}>
          <div>
            <h1 className="saios-page-title" style={{ fontSize: 27 }}>saiOS · DSH Agent OS</h1>
            <p className="saios-page-subtitle">
              直接驱动 DeepSeek Harness 运行时与多智能体策略调度，每一步执行可追踪
            </p>
            <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
              <button type="button" onClick={() => navigateSaios("orchestrator")} className="saios-btn-primary is-sm">
                进入 DAG 编排画布 →
              </button>
              <button type="button" onClick={() => void loadAll()} className="saios-btn-ghost is-sm">
                <RefreshCw size={12} /> 刷新
              </button>
            </div>
          </div>
          <img src="/home/starlight.webp" alt="AGI Agent OS" className="saios-hero-art" style={{ width: 136, height: 96 }} />
        </section>

        <section className="saios-panel" style={{ justifyContent: "space-between" }}>
          <div className="saios-panel-head">
            <h2 className="saios-panel-title">今日系统总览</h2>
          </div>
          <div className="saios-grid-4" style={{ textAlign: "center", gap: 6 }}>
            {[
              [loading && !overview ? "…" : String(overview?.harnessRuns ?? 0), "Harness 单"],
              [loading && !metrics ? "…" : String(metrics?.dsh.skillsCount ?? 0), "DSH 技能"],
              [loading && !metrics ? "…" : String(metrics?.inferenceCalls ?? 0), "推理调用"],
              [loading && !metrics ? "…" : formatCompactCount(metrics?.inferenceTokens ?? 0), "Token 量"],
            ].map(([val, lbl]) => (
              <div key={lbl}>
                <div style={{ fontSize: 17, fontWeight: 750, color: "#fff" }}>{val}</div>
                <div style={{ fontSize: 10, color: "var(--saios-muted)" }}>{lbl}</div>
              </div>
            ))}
          </div>
        </section>
      </div>

      {error && <div className="saios-subcard" style={{ borderColor: "rgb(255 91 121 / 55%)", padding: "8px 12px", fontSize: 12, color: "#ffd1dc" }}>⚠ {error}</div>}

      <div className="saios-cols-2-rail" style={{ gridTemplateColumns: "minmax(0, 1fr) 310px" }}>
        <div className="saios-stack">
          <section className="saios-panel">
            <div className="saios-panel-head">
              <h2 className="saios-panel-title">DSH 运行时管线拓扑</h2>
              <span className={`saios-tag ${metrics?.dsh.magpieOnline ? "is-green" : "is-amber"}`}>
                <CheckCircle2 size={11} /> {metrics?.dsh.magpieOnline ? "Magpie + DSH 已挂载" : "离线"}
              </span>
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "1fr auto 1fr auto 1fr auto 1fr", alignItems: "center", gap: 8, overflowX: "auto", padding: "6px 0" }}>
              <div className="saios-dag-node is-done">
                <div style={{ fontSize: 12, fontWeight: 700 }}>指令注入</div>
                <div style={{ fontSize: 10.5, color: "var(--saios-emerald)" }}>DSH / Magpie</div>
              </div>
              <span style={{ color: "#60a5fa" }}>→</span>
              <div className={`saios-dag-node ${running ? "is-active" : "is-done"}`}>
                <div style={{ fontSize: 12, fontWeight: 700 }}>策略路由</div>
                <div style={{ fontSize: 10.5, color: "var(--saios-cyan)" }}>{useSdk ? "SDK Stdio" : "Magpie Gateway"}</div>
              </div>
              <span style={{ color: "#60a5fa" }}>→</span>
              <div className="saios-dag-node is-done">
                <div style={{ fontSize: 12, fontWeight: 700 }}>Tool Normalizer</div>
                <div style={{ fontSize: 10.5, color: "var(--saios-muted)" }}>MCP 工具规范治理</div>
              </div>
              <span style={{ color: "#60a5fa" }}>→</span>
              <div className="saios-dag-node is-done">
                <div style={{ fontSize: 12, fontWeight: 700 }}>账本落盘</div>
                <div style={{ fontSize: 10.5, color: "#9cf7d1" }}>本地可追溯</div>
              </div>
            </div>
          </section>

          <div className="saios-cols-3-even">
            <section className="saios-panel" style={{ justifyContent: "space-between", gridColumn: "span 2" }}>
              <div className="saios-panel-head">
                <h2 className="saios-panel-title" style={{ fontSize: 13 }}>DSH 自主指令执行台</h2>
                <button
                  type="button"
                  onClick={() => setUseSdk((v) => !v)}
                  className={`saios-pill ${useSdk ? "is-active" : ""}`}
                  style={{ height: 24, fontSize: 10.5 }}
                >
                  {useSdk ? "优先 SDK Stdio Runtime" : "Magpie DSH 通道"}
                </button>
              </div>
              {runLog ? (
                <div className="saios-subcard" style={{ gap: 6 }}>
                  <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11, color: "var(--saios-cyan)" }}>
                    <span>引擎：{runLog.engine}</span>
                    <span>事件：{runLog.eventsCount} 条</span>
                  </div>
                  <div style={{ fontSize: 12, whiteSpace: "pre-wrap", lineHeight: 1.6, maxHeight: 200, overflowY: "auto" }}>
                    {runLog.reply}
                  </div>
                </div>
              ) : (
                <div className="saios-subcard" style={{ fontSize: 12, color: "var(--saios-muted)" }}>
                  输入任意创作分析、脚本拆分或工作台诊断指令，直接调度 DSH 运行时返回结构化结果。
                </div>
              )}
              <div style={{ display: "flex", gap: 6 }}>
                <input
                  value={prompt}
                  onChange={(e) => setPrompt(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && void handleExecuteTurn()}
                  placeholder="下发指令给 DSH Agent…"
                  className="saios-input"
                />
                <button type="button" disabled={running || !prompt.trim()} onClick={() => void handleExecuteTurn()} className="saios-btn-primary is-sm">
                  <Send size={12} /> {running ? "执行中" : "执行"}
                </button>
              </div>
            </section>

            <section className="saios-panel">
              <div className="saios-panel-head">
                <h2 className="saios-panel-title" style={{ fontSize: 13 }}>本地生图资产</h2>
                <button type="button" onClick={() => navigateSaios("resources")} className="saios-btn-ghost is-sm" style={{ height: 22, fontSize: 10 }}>
                  全部 ›
                </button>
              </div>
              <div className="saios-grid-3" style={{ gap: 6 }}>
                {(imgAssets.length ? imgAssets.map((a) => saiosAssetUrl(a.path)) : ["/home/starlight.webp", "/home/castle.webp", "/home/video-city.webp"]).map((src, i) => (
                  <div key={i} className="saios-thumb" style={{ height: 54 }}><img src={src} alt="" /></div>
                ))}
              </div>
            </section>
          </div>
        </div>

        <aside className="saios-panel">
          <div className="saios-panel-head">
            <h2 className="saios-panel-title"><Sparkles size={14} /> 运行中 Agent 状态</h2>
          </div>
          {loading && !overview && (
            <div className="saios-subcard" style={{ fontSize: 12, color: "var(--saios-muted)", alignItems: "center", padding: "18px 12px" }}>
              正在同步 DSH Agent 队列状态…
            </div>
          )}
          {(overview?.agents ?? []).map((a, idx) => (
            <div key={a.id} className="saios-subcard" style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
              <img src={idx % 2 === 0 ? "/home/starlight.webp" : "/home/novel.webp"} alt={a.name} className="saios-chat-avatar" />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12.5 }}>
                  <strong style={{ color: "#fff" }}>{a.name}</strong>
                  <span className="saios-tag">{a.supervision}</span>
                </div>
                <div style={{ fontSize: 10.5, color: "var(--saios-muted)", margin: "4px 0" }}>
                  已执行 {a.executed} 次 · 健康度 {a.health}%
                </div>
                <div className="saios-progress-track">
                  <div className="saios-progress-fill" style={{ width: `${a.health}%` }} />
                </div>
              </div>
            </div>
          ))}
        </aside>
      </div>
    </div>
  );
}
