import { HocuspocusProvider } from "@hocuspocus/provider";
import * as Y from "yjs";
import type { NovelCollabRole } from "../../saios-api";

export const COLLAB_ROLE_META: Record<
  NovelCollabRole,
  { label: string; color: string; desc: string }
> = {
  owner: { label: "所有者", color: "#fbbf24", desc: "全部读写、权限管理与正史确认" },
  editor: { label: "编辑者", color: "#38bdf8", desc: "编辑正文、运行 AI 续写与提交改动" },
  reviewer: { label: "审校者", color: "#a78bfa", desc: "只读正文，可运行 AI 审校与变更影响分析" },
  viewer: { label: "访客只读", color: "#94a3b8", desc: "仅浏览正文与正史，不可修改" },
};

export function canEditChapter(role: NovelCollabRole): boolean {
  return role === "owner" || role === "editor";
}

export function canRunAiWrite(role: NovelCollabRole): boolean {
  return role === "owner" || role === "editor";
}

export function canRunAiReview(role: NovelCollabRole): boolean {
  return role === "owner" || role === "editor" || role === "reviewer";
}

export function canManageCanon(role: NovelCollabRole): boolean {
  return role === "owner" || role === "editor";
}

export function canManageCollab(role: NovelCollabRole): boolean {
  return role === "owner";
}

export interface CollabPeerPresence {
  clientId: number;
  name: string;
  role: NovelCollabRole;
  color: string;
  chapterId: string;
}

export type CollabConnectionState =
  | "local"
  | "broadcast"
  | "connecting"
  | "connected"
  | "auth_failed"
  | "disconnected";

export interface NovelCollabConfig {
  enabled: boolean;
  serverUrl: string; // e.g. ws://127.0.0.1:1234 (empty => local BroadcastChannel CRDT)
  token: string;
  userName: string;
  role: NovelCollabRole;
  color: string;
}

const COLLAB_CFG_KEY = "saios_novel_collab_cfg_v1";

export function loadCollabConfig(): NovelCollabConfig {
  try {
    const raw = localStorage.getItem(COLLAB_CFG_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<NovelCollabConfig>;
      return {
        enabled: Boolean(parsed.enabled),
        serverUrl: parsed.serverUrl ?? "",
        token: parsed.token ?? "",
        userName: parsed.userName || "本地作者",
        role: parsed.role ?? "owner",
        color: parsed.color || "#38bdf8",
      };
    }
  } catch {
    // 忽略损坏配置
  }
  return {
    enabled: false,
    serverUrl: "",
    token: "",
    userName: "本地作者",
    role: "owner",
    color: "#38bdf8",
  };
}

export function saveCollabConfig(cfg: NovelCollabConfig): void {
  try {
    localStorage.setItem(COLLAB_CFG_KEY, JSON.stringify(cfg));
  } catch {
    // 忽略存储配额错误
  }
}

export interface NovelCollabSession {
  ydoc: Y.Doc;
  roomName: string;
  destroy: () => void;
}

/**
 * 创建章节级 Yjs 协作会话：
 * - 若配置了 Hocuspocus WebSocket URL，则接入 HocuspocusProvider（带 token 鉴权与 awareness）；
 * - 否则启用同机多标签页 BroadcastChannel Yjs CRDT 同步，便于本地零配置协作与测试。
 */
export function createNovelCollabSession(opts: {
  bookId: string;
  chapterId: string;
  config: NovelCollabConfig;
  onStatus: (state: CollabConnectionState, detail?: string) => void;
  onPeers: (peers: CollabPeerPresence[]) => void;
}): NovelCollabSession {
  const roomName = `yuncai-novel:${opts.bookId}:${opts.chapterId}`;
  const ydoc = new Y.Doc();
  const wsUrl = opts.config.serverUrl.trim();

  if (wsUrl) {
    opts.onStatus("connecting");
    const provider = new HocuspocusProvider({
      url: wsUrl,
      name: roomName,
      document: ydoc,
      token: opts.config.token || undefined,
      onStatus: ({ status }) => {
        if (status === "connected") opts.onStatus("connected");
        else if (status === "connecting") opts.onStatus("connecting");
        else opts.onStatus("disconnected");
      },
      onAuthenticationFailed: ({ reason }) => {
        opts.onStatus("auth_failed", reason || "Hocuspocus 鉴权失败");
      },
      onAwarenessUpdate: ({ states }) => {
        const peers: CollabPeerPresence[] = [];
        for (const st of states) {
          const user = st.user as Partial<CollabPeerPresence> | undefined;
          if (!user?.name) continue;
          peers.push({
            clientId: st.clientId,
            name: user.name,
            role: (user.role as NovelCollabRole) ?? "editor",
            color: user.color ?? "#38bdf8",
            chapterId: user.chapterId ?? opts.chapterId,
          });
        }
        opts.onPeers(peers);
      },
    });
    provider.setAwarenessField("user", {
      name: opts.config.userName,
      role: opts.config.role,
      color: opts.config.color,
      chapterId: opts.chapterId,
    });
    return {
      ydoc,
      roomName,
      destroy: () => {
        provider.destroy();
        ydoc.destroy();
      },
    };
  }

  // 本地同源多标签页 BroadcastChannel CRDT 同步
  const channel =
    typeof BroadcastChannel !== "undefined" ? new BroadcastChannel(`yuncai-crdt:${roomName}`) : null;
  const selfPeer: CollabPeerPresence = {
    clientId: ydoc.clientID,
    name: opts.config.userName,
    role: opts.config.role,
    color: opts.config.color,
    chapterId: opts.chapterId,
  };
  const peersMap = new Map<number, CollabPeerPresence>([[ydoc.clientID, selfPeer]]);
  opts.onPeers([...peersMap.values()]);
  opts.onStatus(channel ? "broadcast" : "local");

  const onUpdate = (update: Uint8Array, origin: unknown) => {
    if (origin === "remote-bc" || !channel) return;
    channel.postMessage({ type: "yjs-update", update: Array.from(update) });
  };
  ydoc.on("update", onUpdate);

  if (channel) {
    channel.onmessage = (ev: MessageEvent) => {
      const msg = ev.data as { type?: string; update?: number[]; peer?: CollabPeerPresence };
      if (msg?.type === "yjs-update" && Array.isArray(msg.update)) {
        Y.applyUpdate(ydoc, new Uint8Array(msg.update), "remote-bc");
      } else if (msg?.type === "presence" && msg.peer) {
        peersMap.set(msg.peer.clientId, msg.peer);
        opts.onPeers([...peersMap.values()]);
      }
    };
    channel.postMessage({ type: "presence", peer: selfPeer });
    channel.postMessage({ type: "yjs-update", update: Array.from(Y.encodeStateAsUpdate(ydoc)) });
  }

  return {
    ydoc,
    roomName,
    destroy: () => {
      ydoc.off("update", onUpdate);
      channel?.close();
      ydoc.destroy();
    },
  };
}
