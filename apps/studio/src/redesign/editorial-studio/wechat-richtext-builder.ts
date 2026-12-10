/**
 * 微信公众号个人订阅号「杂志级内联富文本 HTML」排版引擎。
 * 遵循微信公众平台编辑器白名单与 doocs/md 最佳实践：
 * 1. 100% 内联 style="..."，绝不使用 <style> 标签、CSS class 或外部字体；
 * 2. 统一使用 <section> / <p> / <table>，避免移动端 flex/grid 折叠与 <pre> 截断；
 * 3. 嵌套层级克制（<= 4 层），防止被微信编辑器裁剪；
 * 4. 剪贴板写入优先使用 ClipboardItem('text/html' + 'text/plain')，自动降级到 Range + execCommand('copy')。
 */
import {
  EDITORIAL_THEMES,
  type EditorialCardPage,
  type EditorialDeck,
  type EditorialTheme,
} from "./editorial-types";

export interface WechatRichTextOptions {
  /** 是否在每页含图区域插入柔和的「建议插入 P# 配图」占位提示框，方便在公众号编辑器里对照贴图 */
  includeImagePlaceholders?: boolean;
  /** 是否在文末附上互动提问与关注引导尾注 */
  includeClosingPrompt?: boolean;
}

export interface WechatRichTextResult {
  title: string;
  html: string;
  plainText: string;
  charCount: number;
}

function escapeHtml(raw: string): string {
  return String(raw ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function nl2brHtml(raw: string): string {
  return escapeHtml(raw).replace(/\r?\n/g, "<br/>");
}

function resolvePalette(theme: EditorialTheme): {
  accent: string;
  surface: string;
  border: string;
  ink: string;
  muted: string;
  badgeBg: string;
  badgeText: string;
} {
  // 微信公众号阅读底色以白色/夜间自适应为主，暗色卡片主题转为稳重深墨高亮配色，确保白底/暗黑模式均清晰可读
  if (theme.dark) {
    return {
      accent: "#B8862B",
      surface: "#F8F5EE",
      border: "#E6D9BE",
      ink: "#1E1D1B",
      muted: "#6B655B",
      badgeBg: "#1E1D1B",
      badgeText: "#F3E6CC",
    };
  }
  return {
    accent: theme.accent,
    surface: theme.paper,
    border: theme.accentSoft,
    ink: "#1F2227",
    muted: "#666B75",
    badgeBg: theme.accent,
    badgeText: theme.accentOn,
  };
}

function renderImagePlaceholder(pageIdx: number, page: EditorialCardPage, border: string, muted: string): string {
  const hint = page.imagePrompt?.trim()
    ? `配图位 P${pageIdx + 1}：建议上传已导出的第 ${pageIdx + 1} 张图（${page.imagePrompt.trim().slice(0, 34)}）`
    : `配图位 P${pageIdx + 1}：建议上传已导出的第 ${pageIdx + 1} 张杂志配图`;
  return `<section style="margin:14px 0;padding:12px 14px;border:1px dashed ${border};border-radius:8px;background:#FAFAFA;text-align:center;font-size:12px;line-height:1.6;color:${muted};">${escapeHtml(hint)}</section>`;
}

function renderPageSection(
  page: EditorialCardPage,
  index: number,
  palette: ReturnType<typeof resolvePalette>,
  includeImagePlaceholders: boolean,
): string {
  const num = String(index + 1).padStart(2, "0");
  const titleText = page.title.replace(/\r?\n/g, " ").trim();
  const blocks: string[] = [];

  if (index === 0 || page.layout === "cover") {
    blocks.push(
      `<section style="margin:0 0 24px 0;padding:18px 18px 16px 18px;background:${palette.surface};border-left:4px solid ${palette.accent};border-radius:6px;">` +
        `<p style="margin:0 0 8px 0;font-size:11px;letter-spacing:1.4px;color:${palette.accent};font-weight:bold;">${escapeHtml(page.kicker || `ISSUE ${num}`)}</p>` +
        `<p style="margin:0 0 10px 0;font-size:20px;line-height:1.45;font-weight:bold;color:${palette.ink};">${nl2brHtml(page.title)}</p>` +
        (page.subtitle
          ? `<p style="margin:0;font-size:15px;line-height:1.75;color:${palette.muted};">${nl2brHtml(page.subtitle)}</p>`
          : "") +
        `</section>`,
    );
    if (includeImagePlaceholders) {
      blocks.push(renderImagePlaceholder(index, page, palette.border, palette.muted));
    }
    return blocks.join("\n");
  }

  // 非封面页通用小节头
  blocks.push(
    `<section style="margin:28px 0 12px 0;padding-bottom:8px;border-bottom:1px solid ${palette.border};">` +
      `<p style="margin:0 0 4px 0;font-size:11px;letter-spacing:1.2px;color:${palette.accent};font-weight:bold;">${escapeHtml(page.kicker || `PART ${num}`)}</p>` +
      `<p style="margin:0;font-size:18px;line-height:1.45;font-weight:bold;color:${palette.ink};">${escapeHtml(titleText)}</p>` +
      `</section>`,
  );

  if (page.subtitle?.trim()) {
    blocks.push(
      `<p style="margin:0 0 14px 0;font-size:15px;line-height:1.8;color:${palette.ink};">${nl2brHtml(page.subtitle.trim())}</p>`,
    );
  }

  if (includeImagePlaceholders && (page.imagePath || page.imagePrompt || page.layout === "handraw-full")) {
    blocks.push(renderImagePlaceholder(index, page, palette.border, palette.muted));
  }

  if (page.layout === "checklist" && page.items && page.items.length > 0) {
    const cards = page.items.map((item, idx) => {
      const idxLabel = String(idx + 1).padStart(2, "0");
      return (
        `<section style="margin:0 0 10px 0;padding:12px 14px;background:${palette.surface};border-radius:8px;border:1px solid ${palette.border};">` +
        `<p style="margin:0 0 4px 0;font-size:15px;line-height:1.6;font-weight:bold;color:${palette.ink};">` +
        `<span style="display:inline-block;margin-right:8px;padding:1px 6px;border-radius:4px;background:${palette.badgeBg};color:${palette.badgeText};font-size:11px;vertical-align:middle;">${idxLabel}</span>` +
        `${escapeHtml(item.title)}</p>` +
        (item.detail
          ? `<p style="margin:0;font-size:14px;line-height:1.75;color:${palette.muted};">${nl2brHtml(item.detail)}</p>`
          : "") +
        `</section>`
      );
    });
    blocks.push(cards.join("\n"));
  } else if (page.layout === "comparison" && page.comparisons && page.comparisons.length > 0) {
    const leftHead = escapeHtml(page.leftHeading || "常见误区");
    const rightHead = escapeHtml(page.rightHeading || "更优做法");
    const rows = page.comparisons
      .map(
        (pair) =>
          `<tr>` +
          `<td style="width:50%;padding:10px 12px;vertical-align:top;border-top:1px solid ${palette.border};font-size:14px;line-height:1.7;color:${palette.muted};background:#FFFFFF;">${nl2brHtml(pair.left)}</td>` +
          `<td style="width:50%;padding:10px 12px;vertical-align:top;border-top:1px solid ${palette.border};border-left:1px solid ${palette.border};font-size:14px;line-height:1.7;color:${palette.ink};font-weight:500;background:${palette.surface};">${nl2brHtml(pair.right)}</td>` +
          `</tr>`,
      )
      .join("");
    blocks.push(
      `<table style="width:100%;border-collapse:collapse;margin:12px 0;border:1px solid ${palette.border};">` +
        `<thead><tr>` +
        `<th style="width:50%;padding:9px 12px;text-align:left;font-size:13px;color:${palette.muted};background:#F6F6F6;">${leftHead}</th>` +
        `<th style="width:50%;padding:9px 12px;text-align:left;font-size:13px;color:${palette.badgeText};background:${palette.badgeBg};">${rightHead}</th>` +
        `</tr></thead>` +
        `<tbody>${rows}</tbody>` +
        `</table>`,
    );
  } else if (page.layout === "data") {
    if (page.bigStat) {
      blocks.push(
        `<section style="margin:12px 0;padding:14px 16px;background:${palette.surface};border-radius:8px;border-left:4px solid ${palette.accent};">` +
          `<p style="margin:0;font-size:28px;line-height:1.2;font-weight:bold;color:${palette.accent};">${escapeHtml(page.bigStat)}</p>` +
          (page.bigStatLabel
            ? `<p style="margin:6px 0 0 0;font-size:14px;line-height:1.65;color:${palette.ink};">${escapeHtml(page.bigStatLabel)}</p>`
            : "") +
          `</section>`,
      );
    }
    if (page.metrics && page.metrics.length > 0) {
      const bars = page.metrics
        .map((m) => {
          const pct = Math.max(8, Math.min(100, Math.round(m.percent || 50)));
          return (
            `<section style="margin:0 0 10px 0;">` +
            `<p style="margin:0 0 4px 0;font-size:13.5px;line-height:1.5;color:${palette.ink};"><strong>${escapeHtml(m.label)}</strong> · <span style="color:${palette.accent};font-weight:bold;">${escapeHtml(m.valueText)}</span></p>` +
            `<section style="width:100%;height:7px;background:#EFECE6;border-radius:4px;overflow:hidden;"><section style="width:${pct}%;height:7px;background:${palette.accent};border-radius:4px;"></section></section>` +
            `</section>`
          );
        })
        .join("\n");
      blocks.push(`<section style="margin:12px 0;">${bars}</section>`);
    }
  } else if (page.layout === "tech-card") {
    if (page.flowNodes?.length) {
      blocks.push(
        `<section style="margin:12px 0;padding:10px 12px;background:${palette.surface};border:1px solid ${palette.border};border-radius:6px;font-size:13.5px;color:${palette.ink};font-weight:bold;">模式示意：${escapeHtml(page.flowNodes.join(" → "))}</section>`,
      );
    }
    if (page.items?.length) {
      const steps = page.items
        .map(
          (item, i) =>
            `<p style="margin:0 0 8px 0;font-size:14.5px;line-height:1.75;color:${palette.ink};"><strong>${i + 1}. ${escapeHtml(item.title)}</strong>${item.detail ? `：${nl2brHtml(item.detail)}` : ""}</p>`,
        )
        .join("\n");
      blocks.push(`<section style="margin:10px 0;">${steps}</section>`);
    }
    if (page.prosItems?.length || page.consItems?.length) {
      const pros = (page.prosItems ?? []).map((p) => `✓ ${escapeHtml(p)}`).join("<br/>");
      const cons = (page.consItems ?? []).map((c) => `× ${escapeHtml(c)}`).join("<br/>");
      blocks.push(
        `<table style="width:100%;border-collapse:collapse;margin:10px 0;border:1px solid ${palette.border};">` +
          `<tr><td style="width:50%;padding:8px 10px;border-right:1px solid ${palette.border};font-size:13px;line-height:1.6;color:${palette.ink};vertical-align:top;"><strong>适用场景</strong><br/>${pros}</td>` +
          `<td style="width:50%;padding:8px 10px;font-size:13px;line-height:1.6;color:${palette.muted};vertical-align:top;"><strong>避免使用</strong><br/>${cons}</td></tr>` +
          `</table>`,
      );
    }
    if (page.goldenRule?.trim()) {
      blocks.push(
        `<section style="margin:10px 0;padding:10px 14px;background:${palette.surface};border-left:4px solid ${palette.accent};font-size:13.5px;line-height:1.7;color:${palette.ink};"><strong>黄金法则：</strong>${nl2brHtml(page.goldenRule.trim())}</section>`,
      );
    }
    if (page.promptExample?.trim()) {
      blocks.push(
        `<section style="margin:10px 0;padding:10px 14px;background:${palette.surface};border:1px solid ${palette.border};border-radius:6px;font-size:12.5px;line-height:1.65;color:${palette.muted};"><strong>试试这个 Prompt：</strong><br/>${nl2brHtml(page.promptExample.trim())}</section>`,
      );
    }
  } else if (page.layout === "quote") {
    blocks.push(
      `<section style="margin:14px 0;padding:16px 18px;background:${palette.surface};border-left:4px solid ${palette.accent};border-radius:6px;">` +
        `<p style="margin:0;font-size:16px;line-height:1.8;font-weight:bold;color:${palette.ink};">“${nl2brHtml(page.subtitle || titleText)}”</p>` +
        (page.body
          ? `<p style="margin:10px 0 0 0;font-size:14.5px;line-height:1.85;color:${palette.muted};">${nl2brHtml(page.body)}</p>`
          : "") +
        `</section>`,
    );
  } else {
    // evidence / handraw-full / 通用补充段落与要点
    if (page.body?.trim()) {
      blocks.push(
        `<p style="margin:0 0 12px 0;font-size:15px;line-height:1.85;color:${palette.ink};">${nl2brHtml(page.body.trim())}</p>`,
      );
    }
    if (page.items && page.items.length > 0) {
      const notes = page.items
        .map(
          (item) =>
            `<p style="margin:0 0 8px 0;padding-left:10px;border-left:3px solid ${palette.border};font-size:14.5px;line-height:1.75;color:${palette.ink};"><strong>${escapeHtml(item.title)}</strong>${item.detail ? `：${nl2brHtml(item.detail)}` : ""}</p>`,
        )
        .join("\n");
      blocks.push(`<section style="margin:10px 0;">${notes}</section>`);
    }
  }

  if (page.footerNote?.trim()) {
    blocks.push(
      `<p style="margin:8px 0 0 0;font-size:12.5px;line-height:1.6;color:${palette.muted};">— ${escapeHtml(page.footerNote.trim())}</p>`,
    );
  }

  return blocks.join("\n");
}

function buildPlainTextFromDeck(deck: EditorialDeck): string {
  const lines: string[] = [];
  if (deck.postTitle?.trim()) {
    lines.push(deck.postTitle.trim(), "");
  }
  if (deck.postBody?.trim()) {
    lines.push(deck.postBody.trim(), "");
  }
  deck.pages.forEach((p, i) => {
    lines.push(`【${String(i + 1).padStart(2, "0")}】${p.title.replace(/\r?\n/g, " ").trim()}`);
    if (p.subtitle?.trim()) lines.push(p.subtitle.trim());
    if (p.body?.trim()) lines.push(p.body.trim());
    if (p.items?.length) {
      p.items.forEach((it, idx) => lines.push(`${idx + 1}. ${it.title}${it.detail ? `：${it.detail}` : ""}`));
    }
    if (p.comparisons?.length) {
      p.comparisons.forEach((c) => lines.push(`- ${c.left}  =>  ${c.right}`));
    }
    if (p.metrics?.length) {
      p.metrics.forEach((m) => lines.push(`- ${m.label}：${m.valueText}`));
    }
    lines.push("");
  });
  return lines.join("\n").trim();
}

/**
 * 将云章 6 页杂志图文一键转换为微信公众号编辑器原生兼容的内联富文本 HTML。
 */
export function buildWechatRichTextFromDeck(
  deck: EditorialDeck,
  options?: WechatRichTextOptions,
): WechatRichTextResult {
  const theme = EDITORIAL_THEMES.find((t) => t.id === deck.themeId) ?? EDITORIAL_THEMES[0];
  const palette = resolvePalette(theme);
  const includeImagePlaceholders = options?.includeImagePlaceholders ?? true;
  const includeClosingPrompt = options?.includeClosingPrompt ?? true;

  const sections: string[] = [];

  // 如果用户编辑了导语正文，放到封面后作为开篇引子（避免与页面重复空段落）
  deck.pages.forEach((page, idx) => {
    sections.push(renderPageSection(page, idx, palette, includeImagePlaceholders));
    if (idx === 0 && deck.postBody?.trim()) {
      const leadParagraphs = deck.postBody
        .split(/\n{2,}/)
        .map((p) => p.trim())
        .filter(Boolean)
        .slice(0, 3);
      if (leadParagraphs.length > 0) {
        sections.push(
          `<section style="margin:18px 0 22px 0;">` +
            leadParagraphs
              .map(
                (para) =>
                  `<p style="margin:0 0 12px 0;font-size:15.5px;line-height:1.85;color:${palette.ink};letter-spacing:0.3px;">${nl2brHtml(para)}</p>`,
              )
              .join("") +
            `</section>`,
        );
      }
    }
  });

  if (includeClosingPrompt) {
    const authorLine = deck.authorMark?.trim() || "云章";
    sections.push(
      `<section style="margin:30px 0 6px 0;padding-top:14px;border-top:1px solid ${palette.border};text-align:center;">` +
        `<p style="margin:0;font-size:13px;line-height:1.7;color:${palette.muted};">如果你对这篇内容有不同观察，欢迎在评论区聊聊 · ${escapeHtml(authorLine)}</p>` +
        `</section>`,
    );
  }

  const html =
    `<section style="font-family:-apple-system,BlinkMacSystemFont,'PingFang SC','Hiragino Sans GB','Microsoft YaHei',sans-serif;font-size:15.5px;line-height:1.85;color:${palette.ink};padding:4px 2px;word-break:break-word;">` +
    sections.join("\n") +
    `</section>`;

  const plainText = buildPlainTextFromDeck(deck);
  return {
    title: (deck.postTitle || deck.topic || "未命名图文").trim(),
    html,
    plainText,
    charCount: plainText.replace(/\s+/g, "").length,
  };
}

/**
 * 将带内联样式的微信公众号富文本写入系统剪贴板（可直接 Ctrl+V 粘贴到 mp.weixin.qq.com 编辑器不丢样式）。
 * 优先使用 ClipboardItem(text/html + text/plain)，环境不支持时自动降级到 Range + execCommand('copy')。
 */
export async function copyWechatRichTextToClipboard(
  html: string,
  plainText: string,
): Promise<"clipboard-item" | "exec-command" | "plain-fallback"> {
  if (
    typeof navigator !== "undefined" &&
    navigator.clipboard &&
    typeof navigator.clipboard.write === "function" &&
    typeof ClipboardItem !== "undefined"
  ) {
    try {
      const item = new ClipboardItem({
        "text/html": new Blob([html], { type: "text/html" }),
        "text/plain": new Blob([plainText], { type: "text/plain" }),
      });
      await navigator.clipboard.write([item]);
      return "clipboard-item";
    } catch {
      // fall through to DOM selection copy
    }
  }

  if (typeof document !== "undefined" && document.body) {
    const container = document.createElement("div");
    container.innerHTML = html;
    container.style.position = "fixed";
    container.style.left = "-9999px";
    container.style.top = "0";
    container.style.opacity = "0";
    container.style.pointerEvents = "none";
    document.body.appendChild(container);
    try {
      const range = document.createRange();
      range.selectNodeContents(container);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
      const ok = document.execCommand("copy");
      selection?.removeAllRanges();
      if (ok) return "exec-command";
    } catch {
      // fall through
    } finally {
      document.body.removeChild(container);
    }
  }

  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(plainText);
  }
  return "plain-fallback";
}
