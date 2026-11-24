/**
 * 纯 Canvas 2D 小红书/公众号图文卡片确定性渲染引擎：
 * - 零新增外部依赖，无 html2canvas / foreignObject WebView2 跨域与 Tailwind oklch 故障
 * - 支持 1080×1440 (小红书 3:4)、900×383 (公众号头条 2.35:1 + 居中 383×383 安全区线)、1280×720 (公众号正文 16:9)
 * - 支持 6 套质感排版主题 + 动态吸取 Handraw 42 配色 + 4 种图文混搭布局（纯字 / 上图下文 / 上文下图 / 全幅底图浮层）
 */
import {
  getSocialTheme,
  resolveHandrawAccentColor,
  type SocialCardItem,
  type SocialCardKind,
  type SocialCardThemeId,
} from "./social-publish";

export interface CardDimensions {
  width: number;
  height: number;
  label: string;
}

export function getSocialCardDimensions(kind: SocialCardKind): CardDimensions {
  if (kind === "wechat-cover") {
    return { width: 900, height: 383, label: "公众号头条 900×383 (2.35:1)" };
  }
  if (kind === "wechat-inline") {
    return { width: 1280, height: 720, label: "公众号配图 1280×720 (16:9)" };
  }
  return { width: 1080, height: 1440, label: "小红书 1080×1440 (3:4)" };
}

/** 面向 CJK + 英文混排的确定性断行，支持显式换行与最大行数省略。 */
export function wrapCanvasText(
  text: string,
  maxWidth: number,
  measure: (segment: string) => number,
  maxLines = 12,
): string[] {
  const paragraphs = text.replace(/\r\n/g, "\n").split("\n");
  const lines: string[] = [];

  for (const para of paragraphs) {
    const trimmed = para.trim();
    if (!trimmed) {
      if (lines.length > 0 && lines.length < maxLines) lines.push("");
      continue;
    }
    let current = "";
    for (const ch of Array.from(trimmed)) {
      const next = current + ch;
      if (measure(next) <= maxWidth || current.length === 0) {
        current = next;
      } else {
        lines.push(current);
        current = ch;
        if (lines.length >= maxLines) break;
      }
    }
    if (lines.length >= maxLines) {
      const last = lines[maxLines - 1];
      lines[maxLines - 1] = last.length > 1 ? `${last.slice(0, -1)}…` : `${last}…`;
      return lines.slice(0, maxLines);
    }
    if (current) lines.push(current);
  }
  return lines.slice(0, maxLines);
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function drawCoverImage(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  x: number,
  y: number,
  w: number,
  h: number,
  radius: number,
) {
  ctx.save();
  drawRoundedRect(ctx, x, y, w, h, radius);
  ctx.clip();
  const iw = img.naturalWidth || img.width || 1;
  const ih = img.naturalHeight || img.height || 1;
  const scale = Math.max(w / iw, h / ih);
  const dw = iw * scale;
  const dh = ih * scale;
  const dx = x + (w - dw) / 2;
  const dy = y + (h - dh) / 2;
  ctx.drawImage(img, dx, dy, dw, dh);
  ctx.restore();
}

function drawBackgroundPattern(
  ctx: CanvasRenderingContext2D,
  pattern: string,
  width: number,
  height: number,
  color: string,
) {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.globalAlpha = 0.28;
  if (pattern === "dots") {
    const step = 36;
    for (let y = 24; y < height; y += step) {
      for (let x = 24; x < width; x += step) {
        ctx.beginPath();
        ctx.arc(x, y, 2, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  } else if (pattern === "grid") {
    const step = 48;
    ctx.lineWidth = 1;
    for (let x = 0; x < width; x += step) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, height);
      ctx.stroke();
    }
    for (let y = 0; y < height; y += step) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
      ctx.stroke();
    }
  } else if (pattern === "lines") {
    ctx.lineWidth = 1;
    for (let y = 80; y < height; y += 54) {
      ctx.beginPath();
      ctx.moveTo(44, y);
      ctx.lineTo(width - 44, y);
      ctx.stroke();
    }
  }
  ctx.restore();
}

const FONT_STACK =
  '"PingFang SC", "Microsoft YaHei", "Hiragino Sans GB", "Noto Sans SC", sans-serif';

export interface RenderCardOptions {
  card: SocialCardItem;
  themeId: SocialCardThemeId;
  handrawColorId: string;
  image?: HTMLImageElement | null;
  /** 仅预览时绘制公众号居中 383×383 转发安全区虚线，导出 PNG 时关闭 */
  showSafeZoneGuide?: boolean;
}

export function renderSocialCardToCanvas(
  canvas: HTMLCanvasElement,
  options: RenderCardOptions,
): void {
  const { card, themeId, handrawColorId, image, showSafeZoneGuide = false } = options;
  const dims = getSocialCardDimensions(card.kind);
  if (canvas.width !== dims.width) canvas.width = dims.width;
  if (canvas.height !== dims.height) canvas.height = dims.height;

  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  const theme = getSocialTheme(themeId);
  const { accent, accentSoft } = resolveHandrawAccentColor(handrawColorId, theme);
  const { width, height } = dims;

  // 1. 底层背景与纸纹
  ctx.fillStyle = theme.bg;
  ctx.fillRect(0, 0, width, height);
  drawBackgroundPattern(ctx, theme.pattern, width, height, theme.border);

  // 2. 公众号 900×383 横版封面专属排版（居中安全区友好）
  if (card.kind === "wechat-cover") {
    const pad = 28;
    const hasImg = Boolean(image);
    if (hasImg && image && card.layoutMode === "full-bleed") {
      drawCoverImage(ctx, image, 0, 0, width, height, 0);
      const grad = ctx.createLinearGradient(0, 0, width, height);
      grad.addColorStop(0, "rgba(15, 20, 32, 0.78)");
      grad.addColorStop(0.5, "rgba(15, 20, 32, 0.62)");
      grad.addColorStop(1, "rgba(15, 20, 32, 0.78)");
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, width, height);
    } else {
      drawRoundedRect(ctx, pad, pad, width - pad * 2, height - pad * 2, 20);
      ctx.fillStyle = theme.paper;
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = theme.border;
      ctx.stroke();

      // 左侧装饰色条
      drawRoundedRect(ctx, pad, pad, 12, height - pad * 2, 6);
      ctx.fillStyle = accent;
      ctx.fill();

      // 若有配图且非全幅，放到右侧（或左图右字），确保中央文字清晰
      if (hasImg && image) {
        const imgW = 260;
        const imgH = height - pad * 2 - 36;
        drawCoverImage(ctx, image, width - pad - imgW - 20, pad + 18, imgW, imgH, 14);
      }
    }

    const isDarkOverlay = Boolean(hasImg && card.layoutMode === "full-bleed");
    const fg = isDarkOverlay ? "#FFFFFF" : theme.ink;
    const subFg = isDarkOverlay ? "rgba(255,255,255,0.86)" : theme.muted;

    const textMaxW = hasImg && card.layoutMode !== "full-bleed" ? width - 360 : 520;
    const centerX = hasImg && card.layoutMode !== "full-bleed" ? pad + 44 : width / 2;
    const alignCenter = !(hasImg && card.layoutMode !== "full-bleed");

    // 角标 pill
    ctx.font = `700 18px ${FONT_STACK}`;
    const badgeText = card.badge || "深度拆解";
    const badgeW = ctx.measureText(badgeText).width + 30;
    const badgeX = alignCenter ? centerX - badgeW / 2 : centerX;
    drawRoundedRect(ctx, badgeX, 66, badgeW, 34, 17);
    ctx.fillStyle = isDarkOverlay ? accent : accentSoft;
    ctx.fill();
    ctx.fillStyle = isDarkOverlay ? "#FFFFFF" : accent;
    ctx.textBaseline = "middle";
    ctx.textAlign = "center";
    ctx.fillText(badgeText, badgeX + badgeW / 2, 83);

    // 居中主标题（落入 383×383 转发安全区）
    ctx.font = `800 44px ${FONT_STACK}`;
    ctx.fillStyle = fg;
    ctx.textAlign = alignCenter ? "center" : "left";
    const titleLines = wrapCanvasText(card.title || "公众号封面标题", textMaxW, (s) => ctx.measureText(s).width, 2);
    let ty = 148;
    for (const line of titleLines) {
      ctx.fillText(line, centerX, ty);
      ty += 58;
    }

    if (card.subtitle) {
      ctx.font = `500 21px ${FONT_STACK}`;
      ctx.fillStyle = subFg;
      const subLines = wrapCanvasText(card.subtitle, textMaxW, (s) => ctx.measureText(s).width, 2);
      for (const line of subLines) {
        ctx.fillText(line, centerX, ty + 10);
        ty += 32;
      }
    }

    // 预览安全区虚线（正中 383×383）
    if (showSafeZoneGuide) {
      ctx.save();
      const sqX = Math.round((width - 383) / 2);
      ctx.setLineDash([8, 6]);
      ctx.strokeStyle = "rgba(56, 189, 248, 0.85)";
      ctx.lineWidth = 2;
      ctx.strokeRect(sqX, 2, 383, 379);
      ctx.font = `600 13px ${FONT_STACK}`;
      ctx.fillStyle = "rgba(56, 189, 248, 0.95)";
      ctx.textAlign = "center";
      ctx.fillText("↑ 居中 383×383 转发安全区（导出不显示此虚线）↑", width / 2, height - 12);
      ctx.restore();
    }
    return;
  }

  // 3. 公众号 1280×720 正文信息卡（16:9）
  if (card.kind === "wechat-inline") {
    const pad = 44;
    const cardX = pad;
    const cardY = pad;
    const cardW = width - pad * 2;
    const cardH = height - pad * 2;

    if (image && card.layoutMode === "full-bleed") {
      drawCoverImage(ctx, image, 0, 0, width, height, 0);
      ctx.fillStyle = "rgba(15, 20, 32, 0.68)";
      ctx.fillRect(0, 0, width, height);
    } else {
      drawRoundedRect(ctx, cardX, cardY, cardW, cardH, 24);
      ctx.fillStyle = theme.paper;
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = theme.border;
      ctx.stroke();
    }

    const darkOverlay = Boolean(image && card.layoutMode === "full-bleed");
    const fg = darkOverlay ? "#FFFFFF" : theme.ink;
    const subFg = darkOverlay ? "rgba(255,255,255,0.85)" : theme.muted;

    const showSideImage = Boolean(image && card.layoutMode !== "text-only" && card.layoutMode !== "full-bleed");
    const contentX = cardX + 52;
    const contentW = showSideImage ? cardW - 460 : cardW - 104;

    if (showSideImage && image) {
      const imgW = 360;
      const imgH = cardH - 88;
      drawCoverImage(ctx, image, cardX + cardW - imgW - 44, cardY + 44, imgW, imgH, 18);
    }

    // Badge
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.font = `700 20px ${FONT_STACK}`;
    const badgeW = ctx.measureText(card.badge || "核心要点").width + 32;
    drawRoundedRect(ctx, contentX, cardY + 44, badgeW, 38, 19);
    ctx.fillStyle = darkOverlay ? accent : accentSoft;
    ctx.fill();
    ctx.fillStyle = darkOverlay ? "#FFFFFF" : accent;
    ctx.fillText(card.badge || "核心要点", contentX + 16, cardY + 63);

    // Title
    ctx.font = `800 44px ${FONT_STACK}`;
    ctx.fillStyle = fg;
    let y = cardY + 132;
    const titleLines = wrapCanvasText(card.title || "要点卡片", contentW, (s) => ctx.measureText(s).width, 2);
    for (const line of titleLines) {
      ctx.fillText(line, contentX, y);
      y += 58;
    }

    // Bullets
    y += 14;
    ctx.font = `500 26px ${FONT_STACK}`;
    for (const b of card.bullets.slice(0, 4)) {
      if (y > cardY + cardH - 120) break;
      ctx.fillStyle = accent;
      ctx.beginPath();
      ctx.arc(contentX + 8, y, 6, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = fg;
      const bLines = wrapCanvasText(b, contentW - 32, (s) => ctx.measureText(s).width, 2);
      for (const bl of bLines) {
        ctx.fillText(bl, contentX + 26, y);
        y += 38;
      }
      y += 10;
    }

    if (card.highlight) {
      const boxY = cardY + cardH - 104;
      drawRoundedRect(ctx, contentX, boxY, contentW, 60, 14);
      ctx.fillStyle = darkOverlay ? "rgba(255,255,255,0.14)" : accentSoft;
      ctx.fill();
      ctx.fillStyle = darkOverlay ? "#FFFFFF" : accent;
      ctx.font = `700 22px ${FONT_STACK}`;
      ctx.fillText(`★ ${card.highlight}`, contentX + 20, boxY + 30);
    }

    if (card.footer) {
      ctx.font = `500 18px ${FONT_STACK}`;
      ctx.fillStyle = subFg;
      ctx.textAlign = "right";
      ctx.fillText(card.footer, cardX + cardW - 44, cardY + cardH - 22);
    }
    return;
  }

  // 4. 小红书 1080×1440（3:4 封面与内容卡，四周 72px 安全留白）
  const outerPad = 56;
  const cardX = outerPad;
  const cardY = outerPad;
  const cardW = width - outerPad * 2;
  const cardH = height - outerPad * 2;
  const isCover = card.kind === "xhs-cover";

  const isFullBleed = Boolean(image && card.layoutMode === "full-bleed");
  if (isFullBleed && image) {
    drawCoverImage(ctx, image, 0, 0, width, height, 0);
    const grad = ctx.createLinearGradient(0, 0, 0, height);
    grad.addColorStop(0, "rgba(12, 16, 28, 0.72)");
    grad.addColorStop(0.45, "rgba(12, 16, 28, 0.32)");
    grad.addColorStop(1, "rgba(12, 16, 28, 0.84)");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, width, height);
  } else {
    drawRoundedRect(ctx, cardX, cardY, cardW, cardH, 36);
    ctx.fillStyle = theme.paper;
    ctx.fill();
    ctx.lineWidth = 3;
    ctx.strokeStyle = theme.border;
    ctx.stroke();

    // 顶部装饰细条
    drawRoundedRect(ctx, cardX + 44, cardY, 160, 10, 5);
    ctx.fillStyle = accent;
    ctx.fill();
  }

  const fg = isFullBleed ? "#FFFFFF" : theme.ink;
  const subFg = isFullBleed ? "rgba(255,255,255,0.88)" : theme.muted;
  const innerX = cardX + 64;
  const innerW = cardW - 128;

  // 顶部角标 + 页码/品牌
  let cursorY = cardY + 76;
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  ctx.font = `800 28px ${FONT_STACK}`;
  const badgeTxt = card.badge || (isCover ? "干货收藏" : "要点拆解");
  const badgeW = ctx.measureText(badgeTxt).width + 44;
  drawRoundedRect(ctx, innerX, cursorY - 26, badgeW, 52, 26);
  ctx.fillStyle = isFullBleed ? accent : accentSoft;
  ctx.fill();
  ctx.fillStyle = isFullBleed ? "#FFFFFF" : accent;
  ctx.fillText(badgeTxt, innerX + 22, cursorY);

  if (card.footer) {
    ctx.font = `600 24px ${FONT_STACK}`;
    ctx.fillStyle = subFg;
    ctx.textAlign = "right";
    ctx.fillText(card.footer, cardX + cardW - 64, cursorY);
  }
  ctx.textAlign = "left";
  cursorY += 74;

  // 上图下文模式：先画一张圆角 Handraw / 本地插画区
  if (image && card.layoutMode === "top-image") {
    const imgH = isCover ? 520 : 420;
    drawCoverImage(ctx, image, innerX, cursorY, innerW, imgH, 26);
    ctx.save();
    drawRoundedRect(ctx, innerX, cursorY, innerW, imgH, 26);
    ctx.strokeStyle = theme.border;
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.restore();
    cursorY += imgH + 46;
  }

  // 主标题（封面超大字，正文卡中大字）
  const titleFontSize = isCover ? 74 : 56;
  const titleLineHeight = isCover ? 96 : 74;
  ctx.font = `900 ${titleFontSize}px ${FONT_STACK}`;
  ctx.fillStyle = fg;
  const titleLines = wrapCanvasText(
    card.title || (isCover ? "封面主标题" : "卡片要点"),
    innerW,
    (s) => ctx.measureText(s).width,
    3,
  );
  for (const line of titleLines) {
    ctx.fillText(line, innerX, cursorY + titleFontSize * 0.4);
    cursorY += titleLineHeight;
  }

  // 下划线荧光笔触装饰
  drawRoundedRect(ctx, innerX, cursorY - 6, Math.min(220, innerW * 0.35), 10, 5);
  ctx.fillStyle = accent;
  ctx.fill();
  cursorY += 32;

  // 副标题
  if (card.subtitle) {
    ctx.font = `600 ${isCover ? 34 : 30}px ${FONT_STACK}`;
    ctx.fillStyle = subFg;
    const subLines = wrapCanvasText(card.subtitle, innerW, (s) => ctx.measureText(s).width, 3);
    for (const line of subLines) {
      ctx.fillText(line, innerX, cursorY + 14);
      cursorY += isCover ? 48 : 42;
    }
    cursorY += 18;
  }

  const bottomReserve =
    (image && card.layoutMode === "bottom-image" ? 450 : 0) + (card.highlight ? 130 : 40);
  const bulletLimitY = cardY + cardH - bottomReserve;

  // 要点列表
  if (card.bullets.length > 0 && cursorY < bulletLimitY) {
    const bulletFont = isCover ? 32 : 34;
    const bulletStep = isCover ? 46 : 50;
    ctx.font = `500 ${bulletFont}px ${FONT_STACK}`;
    card.bullets.slice(0, 5).forEach((item, idx) => {
      if (cursorY > bulletLimitY - 24) return;
      // 序号徽章
      const pillY = cursorY - 2;
      drawRoundedRect(ctx, innerX, pillY, 38, 38, 12);
      ctx.fillStyle = isFullBleed ? accent : accentSoft;
      ctx.fill();
      ctx.fillStyle = isFullBleed ? "#FFFFFF" : accent;
      ctx.font = `800 22px ${FONT_STACK}`;
      ctx.textAlign = "center";
      ctx.fillText(String(idx + 1), innerX + 19, pillY + 19);

      ctx.textAlign = "left";
      ctx.font = `500 ${bulletFont}px ${FONT_STACK}`;
      ctx.fillStyle = fg;
      const bLines = wrapCanvasText(item, innerW - 56, (s) => ctx.measureText(s).width, 3);
      for (const bl of bLines) {
        ctx.fillText(bl, innerX + 54, cursorY + 18);
        cursorY += bulletStep;
      }
      cursorY += 16;
    });
  }

  // 上文下图模式：底部画插画区
  if (image && card.layoutMode === "bottom-image") {
    const imgH = 380;
    const imgY = cardY + cardH - imgH - (card.highlight ? 150 : 60);
    drawCoverImage(ctx, image, innerX, Math.max(cursorY + 8, imgY), innerW, imgH, 24);
  }

  // 底部高亮金句盒
  if (card.highlight) {
    const boxH = 92;
    const boxY = cardY + cardH - boxH - 46;
    drawRoundedRect(ctx, innerX, boxY, innerW, boxH, 20);
    ctx.fillStyle = isFullBleed ? "rgba(255,255,255,0.16)" : accentSoft;
    ctx.fill();
    drawRoundedRect(ctx, innerX, boxY, 10, boxH, 5);
    ctx.fillStyle = accent;
    ctx.fill();
    ctx.font = `700 29px ${FONT_STACK}`;
    ctx.fillStyle = isFullBleed ? "#FFFFFF" : theme.ink;
    const hlLines = wrapCanvasText(card.highlight, innerW - 44, (s) => ctx.measureText(s).width, 2);
    const startY = hlLines.length === 1 ? boxY + boxH / 2 : boxY + 29;
    hlLines.forEach((line, idx) => {
      ctx.fillText(line, innerX + 28, startY + idx * 34);
    });
  }
}

export function loadImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("图片加载失败"));
    img.src = src;
  });
}

export async function renderSocialCardToPngBase64(
  options: Omit<RenderCardOptions, "showSafeZoneGuide">,
): Promise<string> {
  const canvas = document.createElement("canvas");
  renderSocialCardToCanvas(canvas, { ...options, showSafeZoneGuide: false });
  const dataUrl = canvas.toDataURL("image/png");
  const idx = dataUrl.indexOf(",");
  return idx >= 0 ? dataUrl.slice(idx + 1) : dataUrl;
}
