/**
 * 高清 1080×1440 (3:4) 杂志/瑞士图文卡片 Canvas 2D 渲染与批量 PNG 导出器。
 * 100% 本地离线渲染，零 Python/Playwright 依赖，输出锐利高清套图落盘到 <dataDir>\cards\<slug>\。
 */
import { getAppInfo, writeBytes } from "../../lib/api";
import { inTauri } from "../../lib/api-base";
import { saiosAssetUrl } from "../../saios/saios-api";
import {
  getEditorialTheme,
  type EditorialCardPage,
  type EditorialDeck,
  type EditorialTheme,
} from "./editorial-types";

const OUT_W = 1080;
const OUT_H = 1440;
const PAD_X = 72;
const PAD_Y = 64;

function loadImage(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

function wrapLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines: number,
): string[] {
  const paragraphs = String(text || "").split("\n");
  const lines: string[] = [];
  for (const para of paragraphs) {
    const chars = Array.from(para.trim());
    let cur = "";
    for (const ch of chars) {
      const next = cur + ch;
      if (cur && ctx.measureText(next).width > maxWidth) {
        lines.push(cur);
        cur = ch;
        if (lines.length >= maxLines) return lines;
      } else {
        cur = next;
      }
    }
    if (cur) {
      lines.push(cur);
      if (lines.length >= maxLines) return lines;
    }
  }
  return lines;
}

function drawCoverImage(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  x: number,
  y: number,
  w: number,
  h: number,
) {
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();
  const scale = Math.max(w / img.naturalWidth, h / img.naturalHeight);
  const dw = img.naturalWidth * scale;
  const dh = img.naturalHeight * scale;
  ctx.drawImage(img, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh);
  ctx.restore();
}

function drawBackground(ctx: CanvasRenderingContext2D, theme: EditorialTheme) {
  ctx.fillStyle = theme.paper;
  ctx.fillRect(0, 0, OUT_W, OUT_H);

  if (theme.dark) {
    const grad = ctx.createRadialGradient(OUT_W * 0.24, OUT_H * 0.14, 40, OUT_W * 0.24, OUT_H * 0.14, 720);
    grad.addColorStop(0, "rgba(212,160,74,0.14)");
    grad.addColorStop(1, "rgba(14,13,12,0)");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, OUT_W, OUT_H);
  } else if (theme.mode === "editorial") {
    const grad = ctx.createLinearGradient(0, 0, 0, OUT_H);
    grad.addColorStop(0, "rgba(255,255,255,0.18)");
    grad.addColorStop(1, "rgba(0,0,0,0.03)");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, OUT_W, OUT_H);
  }

  // 轻细纸纹点阵
  if (theme.mode === "editorial") {
    ctx.fillStyle = theme.dark ? "rgba(255,244,214,0.04)" : "rgba(10,10,11,0.03)";
    for (let y = 16; y < OUT_H; y += 24) {
      for (let x = 16; x < OUT_W; x += 24) {
        ctx.fillRect(x, y, 2, 2);
      }
    }
  }
}

export async function renderEditorialPageToDataUrl(input: {
  page: EditorialCardPage;
  themeId: EditorialDeck["themeId"];
  pageIndex: number;
  totalPages: number;
  authorMark: string;
}): Promise<string> {
  const { page, pageIndex, totalPages, authorMark } = input;
  const theme = getEditorialTheme(input.themeId);
  const isSwiss = theme.mode === "swiss";
  const displayFont = isSwiss
    ? '"Microsoft YaHei", "PingFang SC", sans-serif'
    : '"STSong", "SimSun", "Noto Serif SC", Georgia, serif';
  const bodyFont = '"Microsoft YaHei", "PingFang SC", sans-serif';
  const monoFont = 'Consolas, "SF Mono", monospace';

  const canvas = document.createElement("canvas");
  canvas.width = OUT_W;
  canvas.height = OUT_H;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("无法初始化画布");

  drawBackground(ctx, theme);

  const contentW = OUT_W - PAD_X * 2;
  const pageNum = `${String(pageIndex + 1).padStart(2, "0")} / ${String(totalPages).padStart(2, "0")}`;

  // 1. 顶部刊头
  ctx.fillStyle = theme.accent;
  ctx.fillRect(PAD_X, PAD_Y + 4, 14, 14);
  ctx.font = `600 22px ${monoFont}`;
  ctx.fillStyle = theme.muted;
  ctx.textBaseline = "top";
  ctx.fillText((page.kicker || `ISSUE ${pageNum}`).toUpperCase(), PAD_X + 28, PAD_Y);
  const numW = ctx.measureText(pageNum).width;
  ctx.fillText(pageNum, OUT_W - PAD_X - numW, PAD_Y);

  const headerLineY = PAD_Y + 46;
  ctx.strokeStyle = theme.line;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(PAD_X, headerLineY);
  ctx.lineTo(OUT_W - PAD_X, headerLineY);
  ctx.stroke();

  // 2. 底部页脚
  const footerLineY = OUT_H - PAD_Y - 46;
  ctx.beginPath();
  ctx.moveTo(PAD_X, footerLineY);
  ctx.lineTo(OUT_W - PAD_X, footerLineY);
  ctx.stroke();

  ctx.font = `500 22px ${bodyFont}`;
  ctx.fillStyle = theme.muted;
  ctx.fillText((page.footerNote || "原创图文拆解").slice(0, 30), PAD_X, footerLineY + 18);
  ctx.font = `600 22px ${monoFont}`;
  const authorText = authorMark || "@云章编辑部";
  const authorW = ctx.measureText(authorText).width;
  ctx.fillText(authorText, OUT_W - PAD_X - authorW, footerLineY + 18);

  // 加载配图（如有）
  let loadedImg: HTMLImageElement | null = null;
  if (page.imagePath) {
    const url = saiosAssetUrl(page.imagePath);
    if (url) loadedImg = await loadImage(url);
  }

  // Handraw 手绘整图直出：有图时直接 1080×1440 无遮挡满画幅导出
  if (page.layout === "handraw-full" && loadedImg) {
    drawCoverImage(ctx, loadedImg, 0, 0, OUT_W, OUT_H);
    return canvas.toDataURL("image/png");
  }

  let y = headerLineY + 56;

  // 3. 主体按 6 种版式精确绘制
  if (page.layout === "cover") {
    ctx.font = `700 84px ${displayFont}`;
    ctx.fillStyle = theme.ink;
    const titleLines = wrapLines(ctx, page.title, contentW, 3);
    for (const line of titleLines) {
      ctx.fillText(line, PAD_X, y);
      y += 100;
    }
    y += 14;
    ctx.fillStyle = theme.accent;
    ctx.fillRect(PAD_X, y, 112, 6);
    y += 34;

    if (page.subtitle) {
      ctx.font = `400 32px ${bodyFont}`;
      ctx.fillStyle = theme.muted;
      const subLines = wrapLines(ctx, page.subtitle, contentW, 2);
      for (const line of subLines) {
        ctx.fillText(line, PAD_X, y);
        y += 50;
      }
      y += 26;
    }

    if (loadedImg) {
      const imgH = Math.min(480, Math.max(320, footerLineY - y - 210));
      drawCoverImage(ctx, loadedImg, PAD_X, y, contentW, imgH);
      ctx.strokeStyle = theme.line;
      ctx.lineWidth = 2;
      ctx.strokeRect(PAD_X, y, contentW, imgH);
      y += imgH + 34;

      // 3 列底部要点条
      const items = (page.items ?? []).slice(0, 3);
      if (items.length > 0) {
        ctx.beginPath();
        ctx.moveTo(PAD_X, y);
        ctx.lineTo(OUT_W - PAD_X, y);
        ctx.stroke();
        y += 24;
        const colW = (contentW - 48) / 3;
        items.forEach((it, idx) => {
          const cx = PAD_X + idx * (colW + 24);
          ctx.font = `700 22px ${monoFont}`;
          ctx.fillStyle = theme.accent;
          ctx.fillText(`0${idx + 1} · ${it.title.slice(0, 8)}`, cx, y);
          ctx.font = `400 22px ${bodyFont}`;
          ctx.fillStyle = theme.muted;
          const dLines = wrapLines(ctx, it.detail, colW, 2);
          dLines.forEach((dl, di) => ctx.fillText(dl, cx, y + 34 + di * 30));
        });
      }
    } else {
      // 杂志提要面板
      const boxH = Math.min(440, footerLineY - y - 40);
      ctx.fillStyle = theme.dark ? "rgba(255,255,255,0.04)" : theme.paperAlt;
      ctx.fillRect(PAD_X, y, contentW, boxH);
      ctx.fillStyle = theme.accent;
      ctx.fillRect(PAD_X, y, 8, boxH);
      const items = (page.items ?? []).slice(0, 3);
      let iy = y + 48;
      items.forEach((it, idx) => {
        ctx.font = `700 24px ${monoFont}`;
        ctx.fillStyle = theme.accent;
        ctx.fillText(`0${idx + 1}`, PAD_X + 38, iy + 4);
        ctx.font = `700 30px ${bodyFont}`;
        ctx.fillStyle = theme.ink;
        ctx.fillText(it.title, PAD_X + 94, iy);
        ctx.font = `400 26px ${bodyFont}`;
        ctx.fillStyle = theme.muted;
        const dLines = wrapLines(ctx, it.detail, contentW - 124, 2);
        dLines.forEach((dl, di) => ctx.fillText(dl, PAD_X + 94, iy + 44 + di * 36));
        iy += Math.floor((boxH - 60) / Math.max(1, items.length));
      });
    }
  } else if (page.layout === "checklist") {
    ctx.font = `700 60px ${displayFont}`;
    ctx.fillStyle = theme.ink;
    for (const line of wrapLines(ctx, page.title, contentW, 2)) {
      ctx.fillText(line, PAD_X, y);
      y += 76;
    }
    if (page.subtitle) {
      y += 8;
      ctx.font = `400 28px ${bodyFont}`;
      ctx.fillStyle = theme.muted;
      for (const line of wrapLines(ctx, page.subtitle, contentW, 2)) {
        ctx.fillText(line, PAD_X, y);
        y += 42;
      }
    }
    if (loadedImg) {
      y += 20;
      const bannerH = 268;
      drawCoverImage(ctx, loadedImg, PAD_X, y, contentW, bannerH);
      ctx.strokeStyle = theme.line;
      ctx.lineWidth = 2;
      ctx.strokeRect(PAD_X, y, contentW, bannerH);
      y += bannerH + 26;
    } else {
      y += 38;
    }
    const items = (page.items ?? []).slice(0, loadedImg ? 4 : 5);
    const rowH = Math.floor((footerLineY - y - 24) / Math.max(1, items.length));
    items.forEach((it, idx) => {
      ctx.strokeStyle = theme.line;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(PAD_X, y);
      ctx.lineTo(OUT_W - PAD_X, y);
      ctx.stroke();

      ctx.font = `700 34px ${monoFont}`;
      ctx.fillStyle = theme.accent;
      ctx.fillText(String(idx + 1).padStart(2, "0"), PAD_X, y + 28);

      ctx.font = `700 34px ${bodyFont}`;
      ctx.fillStyle = theme.ink;
      ctx.fillText(it.title.slice(0, 26), PAD_X + 82, y + 26);

      ctx.font = `400 26px ${bodyFont}`;
      ctx.fillStyle = theme.muted;
      const dLines = wrapLines(ctx, it.detail, contentW - 86, 2);
      dLines.forEach((dl, di) => ctx.fillText(dl, PAD_X + 82, y + 76 + di * 38));
      y += rowH;
    });
  } else if (page.layout === "comparison") {
    ctx.font = `700 58px ${displayFont}`;
    ctx.fillStyle = theme.ink;
    for (const line of wrapLines(ctx, page.title, contentW, 2)) {
      ctx.fillText(line, PAD_X, y);
      y += 74;
    }
    if (page.subtitle) {
      y += 8;
      ctx.font = `400 28px ${bodyFont}`;
      ctx.fillStyle = theme.muted;
      ctx.fillText(page.subtitle.slice(0, 34), PAD_X, y);
      y += 48;
    }
    if (loadedImg) {
      y += 14;
      const bannerH = 256;
      drawCoverImage(ctx, loadedImg, PAD_X, y, contentW, bannerH);
      ctx.strokeStyle = theme.line;
      ctx.lineWidth = 2;
      ctx.strokeRect(PAD_X, y, contentW, bannerH);
      y += bannerH + 26;
    } else {
      y += 18;
    }
    const colW = (contentW - 44) / 2;
    ctx.font = `700 25px ${bodyFont}`;
    ctx.fillStyle = theme.muted;
    ctx.fillText(`✕ ${page.leftHeading || "常见误区"}`, PAD_X, y);
    ctx.fillStyle = theme.accent;
    ctx.fillText(`✓ ${page.rightHeading || "高阶做法"}`, PAD_X + colW + 44, y);
    y += 44;

    ctx.strokeStyle = theme.ink;
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(PAD_X, y);
    ctx.lineTo(OUT_W - PAD_X, y);
    ctx.stroke();
    y += 10;

    const rows = (page.comparisons ?? []).slice(0, 4);
    const rowH = Math.floor((footerLineY - y - 24) / Math.max(1, rows.length));
    rows.forEach((row) => {
      ctx.font = `400 27px ${bodyFont}`;
      ctx.fillStyle = theme.muted;
      const lLines = wrapLines(ctx, row.left, colW - 8, 3);
      lLines.forEach((l, li) => ctx.fillText(l, PAD_X, y + 28 + li * 40));

      ctx.fillStyle = theme.accent;
      ctx.fillRect(PAD_X + colW + 24, y + 28, 4, Math.max(88, rowH - 56));

      ctx.font = `600 28px ${bodyFont}`;
      ctx.fillStyle = theme.ink;
      const rLines = wrapLines(ctx, row.right, colW - 12, 3);
      rLines.forEach((r, ri) => ctx.fillText(r, PAD_X + colW + 46, y + 28 + ri * 40));

      y += rowH;
      ctx.strokeStyle = theme.line;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(PAD_X, y);
      ctx.lineTo(OUT_W - PAD_X, y);
      ctx.stroke();
    });
  } else if (page.layout === "data") {
    ctx.font = `700 58px ${displayFont}`;
    ctx.fillStyle = theme.ink;
    for (const line of wrapLines(ctx, page.title, contentW, 2)) {
      ctx.fillText(line, PAD_X, y);
      y += 74;
    }
    if (page.subtitle) {
      y += 8;
      ctx.font = `400 28px ${bodyFont}`;
      ctx.fillStyle = theme.muted;
      ctx.fillText(page.subtitle.slice(0, 36), PAD_X, y);
      y += 58;
    }

    // Hero KPI Block
    const kpiH = 160;
    ctx.fillStyle = theme.dark ? "rgba(255,255,255,0.04)" : theme.paperAlt;
    ctx.fillRect(PAD_X, y, contentW, kpiH);
    ctx.fillStyle = theme.accent;
    ctx.fillRect(PAD_X, y, 8, kpiH);

    ctx.font = `700 96px ${monoFont}`;
    ctx.fillStyle = theme.accent;
    const statText = page.bigStat || "73%";
    ctx.fillText(statText, PAD_X + 38, y + 28);
    const statW = ctx.measureText(statText).width;
    ctx.font = `600 28px ${bodyFont}`;
    ctx.fillStyle = theme.ink;
    const labelLines = wrapLines(ctx, page.bigStatLabel || "", contentW - statW - 90, 2);
    labelLines.forEach((ll, li) => ctx.fillText(ll, PAD_X + statW + 66, y + 46 + li * 42));
    y += kpiH + 64;

    const metrics = (page.metrics ?? []).slice(0, 4);
    const barGap = Math.floor((footerLineY - y - 40) / Math.max(1, metrics.length));
    metrics.forEach((m, idx) => {
      ctx.font = `600 28px ${bodyFont}`;
      ctx.fillStyle = theme.ink;
      ctx.fillText(m.label.slice(0, 24), PAD_X, y);
      ctx.font = `700 28px ${monoFont}`;
      ctx.fillStyle = idx === 0 ? theme.accent : theme.ink;
      const vw = ctx.measureText(m.valueText).width;
      ctx.fillText(m.valueText, OUT_W - PAD_X - vw, y);

      const barY = y + 46;
      ctx.fillStyle = theme.dark ? "rgba(255,255,255,0.08)" : theme.paperAlt;
      ctx.fillRect(PAD_X, barY, contentW, 22);
      ctx.fillStyle = idx === 0 ? theme.accent : theme.ink;
      ctx.globalAlpha = idx === 0 ? 1 : Math.max(0.35, 0.72 - idx * 0.14);
      ctx.fillRect(PAD_X, barY, Math.round((contentW * Math.max(10, Math.min(100, m.percent))) / 100), 22);
      ctx.globalAlpha = 1;
      y += barGap;
    });
  } else if (page.layout === "evidence") {
    ctx.font = `700 56px ${displayFont}`;
    ctx.fillStyle = theme.ink;
    for (const line of wrapLines(ctx, page.title, contentW, 2)) {
      ctx.fillText(line, PAD_X, y);
      y += 72;
    }
    if (page.subtitle) {
      y += 8;
      ctx.font = `400 26px ${bodyFont}`;
      ctx.fillStyle = theme.muted;
      ctx.fillText(page.subtitle.slice(0, 38), PAD_X, y);
      y += 52;
    }
    const imgH = 600;
    ctx.fillStyle = theme.paperAlt;
    ctx.fillRect(PAD_X, y, contentW, imgH);
    if (loadedImg) {
      drawCoverImage(ctx, loadedImg, PAD_X, y, contentW, imgH);
    } else {
      // 无配图时改为克制的杂志提要卡，绝不把丑陋的“暂未放配图”提示导出到成品 PNG 里
      ctx.fillStyle = theme.accent;
      ctx.fillRect(PAD_X, y, 8, imgH);
      ctx.font = `700 44px ${displayFont}`;
      ctx.fillStyle = theme.ink;
      const fallbackLines = wrapLines(ctx, page.title, contentW - 110, 3);
      fallbackLines.forEach((l, li) => ctx.fillText(l, PAD_X + 54, y + 170 + li * 66));
      if (page.subtitle) {
        ctx.font = `400 28px ${bodyFont}`;
        ctx.fillStyle = theme.muted;
        wrapLines(ctx, page.subtitle, contentW - 110, 3).forEach((l, li) =>
          ctx.fillText(l, PAD_X + 54, y + 390 + li * 42),
        );
      }
    }
    ctx.strokeStyle = theme.line;
    ctx.lineWidth = 2;
    ctx.strokeRect(PAD_X, y, contentW, imgH);
    y += imgH + 38;

    const notes = (page.items ?? []).slice(0, 2);
    const colW = (contentW - 36) / 2;
    notes.forEach((it, idx) => {
      const cx = PAD_X + idx * (colW + 36);
      ctx.font = `700 24px ${monoFont}`;
      ctx.fillStyle = theme.accent;
      ctx.fillText(`NOTE 0${idx + 1} · ${it.title.slice(0, 12)}`, cx, y);
      ctx.font = `400 25px ${bodyFont}`;
      ctx.fillStyle = theme.muted;
      wrapLines(ctx, it.detail, colW, 3).forEach((l, li) => ctx.fillText(l, cx, y + 40 + li * 36));
    });
  } else {
    // quote / handraw-full (fallback without image)
    y = loadedImg ? headerLineY + 72 : headerLineY + 220;
    if (loadedImg) {
      const bannerH = 380;
      drawCoverImage(ctx, loadedImg, PAD_X, y, contentW, bannerH);
      ctx.strokeStyle = theme.line;
      ctx.lineWidth = 2;
      ctx.strokeRect(PAD_X, y, contentW, bannerH);
      y += bannerH + 56;
    }
    ctx.font = `700 ${loadedImg ? 56 : 68}px ${displayFont}`;
    ctx.fillStyle = theme.ink;
    const lineStep = loadedImg ? 78 : 94;
    const qLines = wrapLines(ctx, page.title, contentW - 56, 4);
    const blockH = qLines.length * lineStep + (page.subtitle ? 110 : 20);
    ctx.fillStyle = theme.accent;
    ctx.fillRect(PAD_X, y, 10, blockH);

    ctx.fillStyle = theme.ink;
    qLines.forEach((line, i) => {
      ctx.fillText(line, PAD_X + 46, y + i * lineStep);
    });
    let qy = y + qLines.length * lineStep + 26;
    if (page.subtitle) {
      ctx.font = `400 32px ${bodyFont}`;
      ctx.fillStyle = theme.muted;
      wrapLines(ctx, page.subtitle, contentW - 56, 3).forEach((l, li) => {
        ctx.fillText(l, PAD_X + 46, qy + li * 48);
      });
      qy += 170;
    }
    if (page.body) {
      const bodyY = Math.min(footerLineY - 220, Math.max(qy + 60, headerLineY + 760));
      ctx.strokeStyle = theme.line;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(PAD_X, bodyY);
      ctx.lineTo(OUT_W - PAD_X, bodyY);
      ctx.stroke();
      ctx.font = `400 28px ${bodyFont}`;
      ctx.fillStyle = theme.muted;
      wrapLines(ctx, page.body, contentW, 4).forEach((l, li) => {
        ctx.fillText(l, PAD_X, bodyY + 34 + li * 46);
      });
    }
  }

  return canvas.toDataURL("image/png");
}

function dataUrlToBytes(dataUrl: string): Uint8Array {
  const b64 = dataUrl.split(",")[1] ?? "";
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

export async function exportEditorialDeckToPngs(deck: EditorialDeck): Promise<{
  folderPath: string | null;
  filePaths: string[];
}> {
  const slug =
    deck.topic
      .replace(/[\\/:*?"<>|\s]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 24) || `deck-${Date.now()}`;
  const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, "");
  let folderPath: string | null = null;
  if (inTauri) {
    const info = await getAppInfo();
    const root = info?.dataDir ?? "云章";
    folderPath = `${root}\\cards\\${stamp}-${slug}`;
  }

  const filePaths: string[] = [];
  for (let i = 0; i < deck.pages.length; i += 1) {
    const page = deck.pages[i];
    const dataUrl = await renderEditorialPageToDataUrl({
      page,
      themeId: deck.themeId,
      pageIndex: i,
      totalPages: deck.pages.length,
      authorMark: deck.authorMark,
    });
    const fileName = `${String(i + 1).padStart(2, "0")}-${page.layout}.png`;
    if (inTauri && folderPath) {
      const fullPath = `${folderPath}\\${fileName}`;
      await writeBytes(fullPath, dataUrlToBytes(dataUrl));
      filePaths.push(fullPath);
    } else {
      const a = document.createElement("a");
      a.href = dataUrl;
      a.download = fileName;
      a.click();
      filePaths.push(fileName);
    }
  }
  return { folderPath, filePaths };
}
