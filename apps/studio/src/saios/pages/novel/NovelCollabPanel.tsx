import { useState } from "react";
import { Cloud, RefreshCw, Shield, Users, Wifi, X } from "lucide-react";
import type { NovelBook, NovelCollabMember, NovelCollabRole } from "../../saios-api";
import {
  COLLAB_ROLE_META,
  type CollabConnectionState,
  type CollabPeerPresence,
  type NovelCollabConfig,
} from "./novel-collab";
import type { NovelSyncConfig } from "./novel-sync";

interface NovelCollabPanelProps {
  open: boolean;
  onClose: () => void;
  book: NovelBook | null;
  syncConfig: NovelSyncConfig;
  syncBusy: boolean;
  onUpdateSyncConfig: (next: NovelSyncConfig) => void;
  onRunSyncNow: () => Promise<void>;
  collabConfig: NovelCollabConfig;
  collabStatus: CollabConnectionState;
  collabDetail: string;
  peers: CollabPeerPresence[];
  onUpdateCollabConfig: (next: NovelCollabConfig) => void;
  onUpdateBookMembers: (members: NovelCollabMember[]) => void;
}

export function NovelCollabPanel({
  open,
  onClose,
  book,
  syncConfig,
  syncBusy,
  onUpdateSyncConfig,
  onRunSyncNow,
  collabConfig,
  collabStatus,
  collabDetail,
  peers,
  onUpdateCollabConfig,
  onUpdateBookMembers,
}: NovelCollabPanelProps) {
  const [tab, setTab] = useState<"sync" | "collab">("sync");
  const [newMemberName, setNewMemberName] = useState("");
  const [newMemberRole, setNewMemberRole] = useState<NovelCollabRole>("editor");

  if (!open) return null;

  const members = book?.collabMembers ?? [];
  const statusLabel: Record<CollabConnectionState, string> = {
    local: "本地单机",
    broadcast: "同机多标签实时同步中",
    connecting: "正在连接协作服务…",
    connected: "实时协作已连接",
    auth_failed: "鉴权失败",
    disconnected: "连接已断开",
  };

  const handleAddMember = () => {
    const name = newMemberName.trim();
    if (!name) return;
    const next: NovelCollabMember = {
      id: `mem_${Date.now().toString(36)}`,
      name,
      role: newMemberRole,
      color: COLLAB_ROLE_META[newMemberRole].color,
    };
    onUpdateBookMembers([...members, next]);
    setNewMemberName("");
  };

  return (
    <div
      role="dialog"
      aria-label="跨设备同步与多人协作面板"
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 70,
        background: "rgba(3, 7, 18, 0.72)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: 16,
      }}
      onClick={onClose}
    >
      <div
        className="saios-card"
        style={{
          width: "min(680px, 100%)",
          maxHeight: "88vh",
          overflowY: "auto",
          padding: 18,
          display: "flex",
          flexDirection: "column",
          gap: 14,
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <Cloud size={16} style={{ color: "#38bdf8" }} />
            <span style={{ fontSize: 15, fontWeight: 700, color: "#fff" }}>
              多端同步与多人协作
            </span>
          </div>
          <button type="button" onClick={onClose} className="saios-btn-ghost is-icon is-sm" aria-label="关闭">
            <X size={14} />
          </button>
        </div>

        <div style={{ display: "flex", gap: 8 }}>
          <button
            type="button"
            onClick={() => setTab("sync")}
            className={tab === "sync" ? "saios-btn-primary is-sm" : "saios-btn-ghost is-sm"}
          >
            <RefreshCw size={12} /> 多端同步
          </button>
          <button
            type="button"
            onClick={() => setTab("collab")}
            className={tab === "collab" ? "saios-btn-primary is-sm" : "saios-btn-ghost is-sm"}
          >
            <Users size={12} /> 实时多人协作与权限
          </button>
        </div>

        {tab === "sync" ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <div className="saios-subcard" style={{ padding: 12, display: "flex", flexDirection: "column", gap: 8 }}>
              <label style={{ fontSize: 12, color: "var(--saios-muted)" }}>
                远端同步服务地址（兼容云章 HTTP Bridge / 云端同步网关）
                <input
                  value={syncConfig.endpointUrl}
                  onChange={(e) => onUpdateSyncConfig({ ...syncConfig, endpointUrl: e.target.value })}
                  placeholder="http://127.0.0.1:8796"
                  className="saios-input"
                  style={{ marginTop: 4 }}
                />
              </label>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 160px", gap: 8 }}>
                <label style={{ fontSize: 12, color: "var(--saios-muted)" }}>
                  访问令牌（Bearer Token，可选）
                  <input
                    type="password"
                    value={syncConfig.authToken}
                    onChange={(e) => onUpdateSyncConfig({ ...syncConfig, authToken: e.target.value })}
                    placeholder="留空则无鉴权直连"
                    className="saios-input"
                    style={{ marginTop: 4 }}
                  />
                </label>
                <label style={{ fontSize: 12, color: "var(--saios-muted)" }}>
                  自动轮询间隔
                  <select
                    value={syncConfig.intervalSec}
                    onChange={(e) =>
                      onUpdateSyncConfig({
                        ...syncConfig,
                        intervalSec: Number(e.target.value) as 0 | 15 | 30 | 60,
                      })
                    }
                    className="saios-input"
                    style={{ marginTop: 4 }}
                  >
                    <option value={0}>手动同步</option>
                    <option value={15}>每 15 秒</option>
                    <option value={30}>每 30 秒</option>
                    <option value={60}>每 60 秒</option>
                  </select>
                </label>
              </div>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: 4 }}>
                <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, color: "#cbd5e1" }}>
                  <input
                    type="checkbox"
                    checked={syncConfig.enabled}
                    onChange={(e) => onUpdateSyncConfig({ ...syncConfig, enabled: e.target.checked })}
                  />
                  启用后台自动双向同步（设备 ID：{syncConfig.deviceId}）
                </label>
                <button
                  type="button"
                  disabled={syncBusy}
                  onClick={() => void onRunSyncNow()}
                  className="saios-btn-primary is-sm"
                >
                  <RefreshCw size={12} /> {syncBusy ? "同步中…" : "立即双向同步"}
                </button>
              </div>
            </div>
            {syncConfig.lastSummary && (
              <div style={{ fontSize: 12, color: "#a7f3d0" }}>
                最近同步结果：{syncConfig.lastSummary}
              </div>
            )}
          </div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <div className="saios-subcard" style={{ padding: 12, display: "flex", flexDirection: "column", gap: 8 }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12.5, fontWeight: 700, color: "#fff" }}>
                  <input
                    type="checkbox"
                    checked={collabConfig.enabled}
                    onChange={(e) => onUpdateCollabConfig({ ...collabConfig, enabled: e.target.checked })}
                  />
                  启用当前章节 Yjs 实时协作
                </label>
                <span style={{ fontSize: 11.5, color: "#38bdf8", display: "inline-flex", alignItems: "center", gap: 4 }}>
                  <Wifi size={12} /> {statusLabel[collabStatus]}
                  {collabDetail ? `（${collabDetail}）` : ""}
                </span>
              </div>

              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
                <label style={{ fontSize: 12, color: "var(--saios-muted)" }}>
                  实时协作服务地址（留空则使用本机多标签同步）
                  <input
                    value={collabConfig.serverUrl}
                    onChange={(e) => onUpdateCollabConfig({ ...collabConfig, serverUrl: e.target.value })}
                    placeholder="ws://127.0.0.1:1234"
                    className="saios-input"
                    style={{ marginTop: 4 }}
                  />
                </label>
                <label style={{ fontSize: 12, color: "var(--saios-muted)" }}>
                  协作令牌（Token，可选）
                  <input
                    type="password"
                    value={collabConfig.token}
                    onChange={(e) => onUpdateCollabConfig({ ...collabConfig, token: e.target.value })}
                    placeholder="房间访问密钥（可选）"
                    className="saios-input"
                    style={{ marginTop: 4 }}
                  />
                </label>
              </div>

              <div style={{ display: "grid", gridTemplateColumns: "1fr 180px", gap: 8 }}>
                <label style={{ fontSize: 12, color: "var(--saios-muted)" }}>
                  当前协作者昵称
                  <input
                    value={collabConfig.userName}
                    onChange={(e) => onUpdateCollabConfig({ ...collabConfig, userName: e.target.value })}
                    className="saios-input"
                    style={{ marginTop: 4 }}
                  />
                </label>
                <label style={{ fontSize: 12, color: "var(--saios-muted)" }}>
                  当前协作者权限
                  <select
                    value={collabConfig.role}
                    onChange={(e) =>
                      onUpdateCollabConfig({ ...collabConfig, role: e.target.value as NovelCollabRole })
                    }
                    className="saios-input"
                    style={{ marginTop: 4 }}
                  >
                    {(Object.keys(COLLAB_ROLE_META) as NovelCollabRole[]).map((role) => (
                      <option key={role} value={role}>
                        {COLLAB_ROLE_META[role].label}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <div style={{ fontSize: 11.5, color: "var(--saios-muted)" }}>
                权限说明：{COLLAB_ROLE_META[collabConfig.role].desc}
              </div>
            </div>

            <div className="saios-subcard" style={{ padding: 12, display: "flex", flexDirection: "column", gap: 8 }}>
              <div style={{ fontSize: 12, fontWeight: 700, color: "#fff", display: "flex", alignItems: "center", gap: 6 }}>
                <Shield size={13} style={{ color: "#fbbf24" }} /> 本书协作成员权限表（{members.length} 人） · 在线感知（{peers.length}）
              </div>
              <div style={{ display: "flex", gap: 6 }}>
                <input
                  value={newMemberName}
                  onChange={(e) => setNewMemberName(e.target.value)}
                  placeholder="添加协作者昵称…"
                  className="saios-input"
                />
                <select
                  value={newMemberRole}
                  onChange={(e) => setNewMemberRole(e.target.value as NovelCollabRole)}
                  className="saios-input"
                  style={{ width: 130 }}
                >
                  {(Object.keys(COLLAB_ROLE_META) as NovelCollabRole[]).map((r) => (
                    <option key={r} value={r}>
                      {COLLAB_ROLE_META[r].label}
                    </option>
                  ))}
                </select>
                <button type="button" onClick={handleAddMember} className="saios-btn-ghost is-sm">
                  添加成员
                </button>
              </div>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                {members.map((m) => (
                  <span
                    key={m.id}
                    style={{
                      fontSize: 11,
                      padding: "3px 8px",
                      borderRadius: 999,
                      border: `1px solid ${COLLAB_ROLE_META[m.role]?.color ?? "#94a3b8"}66`,
                      color: "#e2e8f0",
                    }}
                  >
                    {m.name} · {COLLAB_ROLE_META[m.role]?.label ?? m.role}
                  </span>
                ))}
                {peers.map((p) => (
                  <span
                    key={p.clientId}
                    style={{
                      fontSize: 11,
                      padding: "3px 8px",
                      borderRadius: 999,
                      background: "rgba(56, 189, 248, 0.14)",
                      color: "#bae6fd",
                    }}
                  >
                    ● 在线：{p.name} ({COLLAB_ROLE_META[p.role]?.label ?? p.role})
                  </span>
                ))}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
