import { novelRuntime, type NovelBook, type NovelSyncMergeResult } from "../../saios-api";

export interface NovelSyncConfig {
  enabled: boolean;
  endpointUrl: string;
  authToken: string;
  deviceId: string;
  intervalSec: 0 | 15 | 30 | 60;
  lastSyncedAt: number;
  lastSummary: string;
}

const SYNC_CFG_KEY = "saios_novel_sync_cfg_v1";

function ensureDeviceId(): string {
  const key = "saios_novel_device_id";
  try {
    const existing = localStorage.getItem(key);
    if (existing) return existing;
    const generated = `dev_${Math.random().toString(36).slice(2, 10)}`;
    localStorage.setItem(key, generated);
    return generated;
  } catch {
    return "dev_local";
  }
}

export function defaultSyncConfig(): NovelSyncConfig {
  return {
    enabled: false,
    endpointUrl: "http://127.0.0.1:8796",
    authToken: "",
    deviceId: ensureDeviceId(),
    intervalSec: 0,
    lastSyncedAt: 0,
    lastSummary: "",
  };
}

export function loadSyncConfig(): NovelSyncConfig {
  try {
    const raw = localStorage.getItem(SYNC_CFG_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<NovelSyncConfig>;
      return {
        ...defaultSyncConfig(),
        ...parsed,
        intervalSec:
          parsed.intervalSec === 15 || parsed.intervalSec === 30 || parsed.intervalSec === 60
            ? parsed.intervalSec
            : 0,
      };
    }
  } catch {
    // 忽略损坏配置
  }
  return defaultSyncConfig();
}

export function saveSyncConfig(cfg: NovelSyncConfig): void {
  try {
    localStorage.setItem(SYNC_CFG_KEY, JSON.stringify(cfg));
  } catch {
    // 忽略配额错误
  }
}

function normalizeEndpoint(url: string): string {
  return url.trim().replace(/\/+$/, "");
}

async function rpcRemote<T>(
  baseUrl: string,
  token: string,
  cmd: string,
  args: Record<string, unknown> = {},
): Promise<T> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (token.trim()) {
    headers.Authorization = `Bearer ${token.trim()}`;
  }
  const resp = await fetch(`${baseUrl}/api/saios/rpc/${cmd}`, {
    method: "POST",
    headers,
    body: JSON.stringify(args),
  });
  const payload = (await resp.json()) as { ok?: boolean; data?: T; error?: string };
  if (!resp.ok || payload.ok === false) {
    throw new Error(payload.error || `远端同步服务错误 (${resp.status})`);
  }
  return (payload.data ?? payload) as T;
}

/**
 * 双向云端/局域网实时同步：
 * 1. 从远端拉取书籍列表（saios_novel_list）；
 * 2. 调用本地 Rust `saios_novel_sync_merge` 执行章节级 LWW 合并与快照并集；
 * 3. 将合并后的最新本地书籍推送至远端 `saios_novel_sync_merge`，实现双端最终一致。
 */
export async function runBidirectionalSync(
  endpointUrl: string,
  authToken: string,
  localBooks?: NovelBook[],
): Promise<NovelSyncMergeResult> {
  const base = normalizeEndpoint(endpointUrl);
  if (!base) {
    throw new Error("请先填写云端或局域网同步服务地址");
  }

  const remoteList = await rpcRemote<{ books?: NovelBook[] }>(base, authToken, "saios_novel_list");
  const remoteBooks = Array.isArray(remoteList.books) ? remoteList.books : [];

  const localMerged = await novelRuntime.syncMerge(remoteBooks);
  const booksToPush = localMerged.books?.length ? localMerged.books : (localBooks ?? []);

  if (booksToPush.length) {
    await rpcRemote(base, authToken, "saios_novel_sync_merge", {
      remoteBooks: booksToPush,
    });
  }

  return localMerged;
}
