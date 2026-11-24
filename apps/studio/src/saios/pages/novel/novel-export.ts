import { invoke } from "@tauri-apps/api/core";
import { open as openDialog, save as saveDialog } from "@tauri-apps/plugin-dialog";
import { Document, HeadingLevel, Packer, Paragraph, TextRun } from "docx";
import { downloadTextFile, isTauriEnv, type NovelBook } from "../../saios-api";

function bytesToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

async function saveFileWithNativeOrWeb(
  filename: string,
  extName: string,
  ext: string,
  content: string | Uint8Array,
  mime: string,
): Promise<boolean> {
  if (isTauriEnv()) {
    const targetPath = await saveDialog({
      defaultPath: filename,
      filters: [{ name: extName, extensions: [ext] }],
    });
    if (!targetPath) return false;
    const bytes = typeof content === "string" ? new TextEncoder().encode(content) : content;
    await invoke("saios_novel_write_export", {
      path: targetPath,
      contentBase64: bytesToBase64(bytes),
    });
    return true;
  }

  if (typeof content === "string") {
    downloadTextFile(filename, content, mime);
    return true;
  }

  const blob = new Blob([content.slice()], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
  return true;
}

export async function exportNovelMarkdown(book: NovelBook): Promise<boolean> {
  const md = [
    `# ${book.title}`,
    "",
    book.genre ? `> 题材：${book.genre}` : "",
    book.summary ? `\n${book.summary}\n` : "",
    ...book.chapters.flatMap((c) => [`\n## ${c.title}\n`, c.content || c.outline || ""]),
  ]
    .filter(Boolean)
    .join("\n");
  return saveFileWithNativeOrWeb(`${book.title}.md`, "Markdown 文档", "md", md, "text/markdown;charset=utf-8");
}

export async function exportNovelTxt(book: NovelBook): Promise<boolean> {
  const lines: string[] = [
    book.title,
    "=".repeat(Math.max(8, book.title.length * 2)),
  ];
  if (book.genre) {
    lines.push(`题材：${book.genre}`);
  }
  if (book.summary) {
    lines.push("", book.summary);
  }
  for (const ch of book.chapters) {
    lines.push("", "", ch.title, "-".repeat(Math.max(6, ch.title.length)), ch.content || ch.outline || "");
  }
  return saveFileWithNativeOrWeb(
    `${book.title}.txt`,
    "纯文本文件",
    "txt",
    lines.join("\n"),
    "text/plain;charset=utf-8",
  );
}

export async function exportNovelDocx(book: NovelBook): Promise<boolean> {
  const children: Paragraph[] = [
    new Paragraph({
      text: book.title,
      heading: HeadingLevel.TITLE,
      spacing: { after: 200 },
    }),
  ];

  if (book.genre) {
    children.push(
      new Paragraph({
        children: [
          new TextRun({
            text: `题材：${book.genre}`,
            italics: true,
            color: "666666",
            size: 22,
          }),
        ],
        spacing: { after: 200 },
      }),
    );
  }

  if (book.summary) {
    for (const para of book.summary.split(/\n+/)) {
      if (!para.trim()) continue;
      children.push(
        new Paragraph({
          children: [new TextRun({ text: para.trim(), size: 22 })],
          spacing: { after: 140 },
        }),
      );
    }
  }

  for (const ch of book.chapters) {
    children.push(
      new Paragraph({
        text: ch.title,
        heading: HeadingLevel.HEADING_1,
        spacing: { before: 320, after: 160 },
      }),
    );
    const body = ch.content || ch.outline || "";
    for (const para of body.split(/\n+/)) {
      const trimmed = para.trim();
      if (!trimmed) continue;
      children.push(
        new Paragraph({
          children: [new TextRun({ text: trimmed, size: 24 })],
          spacing: { after: 160, line: 360 },
        }),
      );
    }
  }

  const doc = new Document({
    sections: [{ children }],
  });
  const blob = await Packer.toBlob(doc);
  const bytes = new Uint8Array(await blob.arrayBuffer());
  return saveFileWithNativeOrWeb(
    `${book.title}.docx`,
    "Word 文档",
    "docx",
    bytes,
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  );
}

export async function exportNovelBundle(book: NovelBook): Promise<boolean> {
  const payload = JSON.stringify(
    { schema: "yuncai-novel-bundle-v1", exportedAt: Date.now(), book },
    null,
    2,
  );
  return saveFileWithNativeOrWeb(
    `${book.title}.yuncai-novel.json`,
    "云章小说项目包",
    "json",
    payload,
    "application/json;charset=utf-8",
  );
}

export async function pickAndReadNovelBundle(triggerWebInput: () => void): Promise<string | null> {
  if (!isTauriEnv()) {
    triggerWebInput();
    return null;
  }
  const selected = await openDialog({
    multiple: false,
    filters: [{ name: "云章小说项目包", extensions: ["json"] }],
  });
  if (!selected || typeof selected !== "string") return null;
  return invoke<string>("saios_novel_read_import", { path: selected });
}
