/**
 * 云章内置浏览器「视觉媒体拾取台」网页音视频嗅探脚本与卡片归一化引擎。
 * 适配 Sakugabooru、Mixkit、DOVA-SYNDROME、Pixabay 及通用 HTML5 <video>/<audio>/直链页面。
 */
import type { BrowserDownloadEntry, BrowserSniffedMediaItem } from "./browser-types";

export const BUILD_MEDIA_SNIFFER_JS = `(() => {
  const seen = new Set();
  const items = [];
  const abs = (u) => {
    try { return new URL(u, location.href).href; } catch { return ""; }
  };
  const push = (rawUrl, kindHint, title, thumb, dur, res) => {
    const url = abs(rawUrl);
    if (!url || !url.startsWith("http") || seen.has(url)) return;
    seen.add(url);
    items.push({
      url,
      kindHint: kindHint || "",
      title: (title || "").replace(/\\s+/g, " ").trim().slice(0, 72),
      thumbUrl: thumb ? abs(thumb) : "",
      durationLabel: (dur || "").trim().slice(0, 16),
      resolutionLabel: (res || "").trim().slice(0, 24),
    });
  };

  // 1) Mixkit / HTML5 音视频试听流节点（含 data-audio-player-preview-url-value 等）
  document.querySelectorAll("[data-audio-player-preview-url-value]").forEach((card) => {
    const u = card.getAttribute("data-audio-player-preview-url-value");
    const titleEl = card.querySelector("h2, h3, .item-grid-card__title, [class*='title']");
    const durEl = card.querySelector("[class*='duration'], time");
    if (u) push(u, "audio", titleEl?.textContent || "", "", durEl?.textContent || "", "");
  });

  // 2) 原生 <video> / <audio> / <source>
  document.querySelectorAll("video").forEach((v) => {
    const card = v.closest("article, [class*='card'], [class*='post'], li, div") || document.body;
    const title = v.getAttribute("title") || v.getAttribute("aria-label") || card.querySelector("h1,h2,h3,[class*='title']")?.textContent || "";
    const poster = v.getAttribute("poster") || card.querySelector("img")?.getAttribute("src") || "";
    const res = v.videoWidth && v.videoHeight ? v.videoWidth + "x" + v.videoHeight : "";
    const dur = Number.isFinite(v.duration) && v.duration > 0 ? Math.round(v.duration) + "s" : "";
    const src = v.currentSrc || v.getAttribute("src");
    if (src) push(src, "video", title, poster, dur, res);
    v.querySelectorAll("source").forEach((s) => {
      if (s.getAttribute("src")) push(s.getAttribute("src"), "video", title, poster, dur, res);
    });
  });

  document.querySelectorAll("audio").forEach((a) => {
    const card = a.closest("article, [class*='card'], [class*='track'], li, div") || document.body;
    const title = a.getAttribute("title") || a.getAttribute("aria-label") || card.querySelector("h1,h2,h3,[class*='title'],[class*='name']")?.textContent || "";
    const dur = Number.isFinite(a.duration) && a.duration > 0 ? Math.round(a.duration) + "s" : "";
    const src = a.currentSrc || a.getAttribute("src");
    if (src) push(src, "audio", title, "", dur, "");
    a.querySelectorAll("source").forEach((s) => {
      if (s.getAttribute("src")) push(s.getAttribute("src"), "audio", title, "", dur, "");
    });
  });

  // 3) Sakugabooru 等画廊/切片缩略列表与直链
  document.querySelectorAll("a[href]").forEach((a) => {
    const href = a.getAttribute("href") || "";
    const low = href.split("?")[0].toLowerCase();
    const isVid = /\\.(mp4|webm|mov|mkv|m4v)$/.test(low);
    const isAud = /\\.(mp3|wav|ogg|m4a|aac|flac)$/.test(low);
    if (!isVid && !isAud) return;
    const card = a.closest("article, li, [class*='post'], [class*='card'], div") || a;
    const img = card.querySelector("img");
    const thumb = img?.getAttribute("src") || img?.getAttribute("data-src") || "";
    const title = a.getAttribute("title") || img?.getAttribute("alt") || img?.getAttribute("title") || card.querySelector("h2,h3,[class*='title']")?.textContent || a.textContent || "";
    push(href, isVid ? "video" : "audio", title, thumb, "", "");
  });

  // 4) Sakugabooru post 列表页若只有缩略图 href=/post/show/ID，也读取 data-file_url（若页面注入）
  document.querySelectorAll("article.post-preview, li.post-preview, [data-file-url]").forEach((el) => {
    const fileUrl = el.getAttribute("data-file-url") || el.getAttribute("data-large-file-url") || "";
    if (!fileUrl) return;
    const low = fileUrl.toLowerCase();
    const kind = /\\.(mp4|webm|mov)$/.test(low) ? "video" : /\\.(mp3|wav|ogg)$/.test(low) ? "audio" : "";
    if (!kind) return;
    const img = el.querySelector("img");
    push(fileUrl, kind, img?.getAttribute("title") || img?.getAttribute("alt") || "", img?.getAttribute("src") || "", "", "");
  });

  return JSON.stringify({
    pageTitle: document.title || "",
    host: location.host || "",
    items: items.slice(0, 48),
  });
})()`;

function inferKind(url: string, kindHint?: string): "video" | "audio" | "image" {
  const low = url.split("?")[0].toLowerCase();
  if (/\.(mp3|wav|ogg|m4a|aac|flac)$/.test(low) || kindHint === "audio") return "audio";
  if (/\.(png|jpe?g|webp|gif)$/.test(low) || kindHint === "image") return "image";
  return "video";
}

function inferFormatLabel(url: string, kind: "video" | "audio" | "image"): string {
  const m = url.split("?")[0].match(/\.([a-z0-9]{2,5})$/i);
  if (m) return m[1].toUpperCase();
  return kind === "audio" ? "MP3" : kind === "image" ? "IMG" : "MP4";
}

function inferTitleFromUrl(url: string): string {
  try {
    const seg = decodeURIComponent(new URL(url).pathname.split("/").pop() || "");
    return seg.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").trim().slice(0, 42) || "网页媒体片段";
  } catch {
    return "网页媒体片段";
  }
}

export function parseSniffedMediaPayload(raw: unknown, fallbackHost = "web"): BrowserSniffedMediaItem[] {
  let obj: { host?: string; items?: unknown[] } | null = null;
  if (typeof raw === "string") {
    try {
      obj = JSON.parse(raw) as { host?: string; items?: unknown[] };
    } catch {
      return [];
    }
  } else if (raw && typeof raw === "object") {
    obj = raw as { host?: string; items?: unknown[] };
  }
  if (!obj || !Array.isArray(obj.items)) return [];

  const host = (obj.host || fallbackHost || "web").replace(/^www\./, "");
  const out: BrowserSniffedMediaItem[] = [];
  const seen = new Set<string>();

  for (let i = 0; i < obj.items.length; i++) {
    const row = obj.items[i] as Record<string, unknown>;
    const url = typeof row?.url === "string" ? row.url.trim() : "";
    if (!url || !url.startsWith("http") || seen.has(url)) continue;
    seen.add(url);
    const kind = inferKind(url, typeof row.kindHint === "string" ? row.kindHint : undefined);
    const rawTitle = typeof row.title === "string" ? row.title.trim() : "";
    const title = rawTitle || inferTitleFromUrl(url);
    out.push({
      id: `sniff-${i}-${url.slice(-16)}`,
      url,
      kind,
      title,
      thumbUrl: typeof row.thumbUrl === "string" && row.thumbUrl.startsWith("http") ? row.thumbUrl : undefined,
      durationLabel: typeof row.durationLabel === "string" && row.durationLabel ? row.durationLabel : undefined,
      resolutionLabel:
        typeof row.resolutionLabel === "string" && row.resolutionLabel ? row.resolutionLabel : undefined,
      formatLabel: inferFormatLabel(url, kind),
      sourceHost: host,
    });
  }
  return out;
}

export function downloadsToCollectorItems(downloads: readonly BrowserDownloadEntry[]): BrowserSniffedMediaItem[] {
  return downloads
    .filter((d) => d.kind === "video" || d.kind === "audio" || d.kind === "image")
    .map((d) => ({
      id: `dl-${d.path}`,
      url: d.path,
      kind: d.kind as "video" | "audio" | "image",
      title: d.fileName.replace(/\.[^.]+$/, ""),
      formatLabel: inferFormatLabel(d.fileName, d.kind as "video" | "audio" | "image"),
      sourceHost: "已下载",
      localPath: d.path,
      sizeBytes: d.sizeBytes,
    }));
}

export function formatBytesCompact(bytes?: number): string {
  if (!bytes || bytes <= 0) return "";
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)}MB`;
  return `${Math.max(1, Math.round(bytes / 1024))}KB`;
}
