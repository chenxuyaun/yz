import { useCallback, useEffect, useState } from "react";
import {
  Check,
  Copy,
  Download,
  Film,
  Image as ImageIcon,
  Loader2,
  Palette,
  RefreshCw,
  X,
} from "lucide-react";
import {
  downloadTextFile,
  navigateWithContext,
  type NovelScriptStoryboard,
  saiosRpc,
} from "../../saios-api";
import {
  buildStoryboardComicIdea,
  clampShotDuration,
  formatStoryboardToMarkdown,
} from "./novel-agi-helpers";

export function NovelScriptPanel({
  bookId,
  bookTitle,
  chapterId,
  chapterTitle,
  returnThreadId,
  onClose,
}: {
  bookId: string;
  bookTitle: string;
  chapterId: string;
  chapterTitle: string;
  returnThreadId?: string;
  onClose: () => void;
}) {
  const [targetDuration, setTargetDuration] = useState(30);
  const [styleHint, setStyleHint] = useState("国漫电影质感，光影对比强烈");
  const [storyboard, setStoryboard] = useState<NovelScriptStoryboard | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);

  const generate = useCallback(async () => {
    setBusy(true);
    setError("");
    try {
      const res = await saiosRpc<{ storyboard: NovelScriptStoryboard }>(
        "saios_novel_to_script",
        {
          bookId,
          chapterId,
          targetDurationSecs: targetDuration,
          styleHint: styleHint.trim() || null,
        },
      );
      setStoryboard(res.storyboard);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }, [bookId, chapterId, styleHint, targetDuration]);

  useEffect(() => {
    void generate();
  }, [generate]);

  const handleCopy = async () => {
    if (!storyboard) return;
    try {
      await navigator.clipboard.writeText(formatStoryboardToMarkdown(storyboard));
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore
    }
  };

  return (
    <div
      role="dialog"
      aria-label="小说转漫剧剧本分镜"
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 80,
        background: "rgb(2 8 22 / 78%)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: 20,
      }}
    >
      <div
        className="saios-card"
        style={{
          width: "min(880px, 95vw)",
          maxHeight: "88vh",
          display: "flex",
          flexDirection: "column",
          gap: 12,
          padding: 18,
          overflow: "hidden",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <Film size={17} color="#38bdf8" />
            <strong style={{ fontSize: 15 }}>小说转漫剧剧本 · 《{bookTitle}》 {chapterTitle}</strong>
          </div>
          <button type="button" onClick={onClose} className="saios-btn-ghost is-icon" aria-label="关闭">
            <X size={15} />
          </button>
        </div>

        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
          <select
            aria-label="目标短片总时长"
            value={targetDuration}
            onChange={(e) => setTargetDuration(Number(e.target.value))}
            className="saios-select"
            style={{ width: 120 }}
          >
            <option value={20}>约 20 秒</option>
            <option value={30}>约 30 秒</option>
            <option value={60}>约 60 秒</option>
          </select>
          <input
            value={styleHint}
            onChange={(e) => setStyleHint(e.target.value)}
            placeholder="视觉与运镜风格提示…"
            className="saios-input"
            style={{ flex: 1, minWidth: 200 }}
          />
          <button
            type="button"
            disabled={busy}
            onClick={() => void generate()}
            className="saios-btn-primary is-sm"
          >
            {busy ? <Loader2 size={12} className="saios-spin" /> : <RefreshCw size={12} />}
            {busy ? "正在改编分镜…" : "重新改编"}
          </button>
        </div>

        {error && (
          <div style={{ fontSize: 12, color: "#fda4af", padding: "6px 10px", borderRadius: 7, background: "rgb(136 19 55 / 35%)" }}>
            ⚠ {error}
          </div>
        )}

        <div style={{ flex: 1, overflowY: "auto", display: "flex", flexDirection: "column", gap: 9 }}>
          {busy && !storyboard ? (
            <div style={{ padding: 36, textAlign: "center", color: "#93c5fd", fontSize: 13 }}>
              <Loader2 size={18} className="saios-spin" style={{ display: "inline", marginRight: 8 }} />
              正在结合正史人物设定将本章改编为漫剧分镜剧本…
            </div>
          ) : storyboard ? (
            storyboard.scenes.map((sc) => {
              const dur = clampShotDuration(sc.durationSecs);
              return (
                <div
                  key={`panel-shot-${sc.sceneNo}`}
                  className="saios-subcard"
                  style={{ padding: 11, display: "flex", flexDirection: "column", gap: 6 }}
                >
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                    <strong style={{ fontSize: 13, color: "#bae6fd" }}>
                      镜 {sc.sceneNo}｜{sc.location} · {sc.timeOfDay}
                    </strong>
                    <span className="saios-tag" style={{ fontSize: 10.5 }}>
                      {sc.cameraShot} · {dur}s
                    </span>
                  </div>
                  <div style={{ fontSize: 12.5, color: "#e2e8f0", lineHeight: 1.6 }}>{sc.action}</div>
                  {sc.narration && (
                    <div style={{ fontSize: 11.5, color: "#94a3b8", fontStyle: "italic" }}>旁白：{sc.narration}</div>
                  )}
                  {sc.dialogue.length > 0 && (
                    <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                      {sc.dialogue.map((d, i) => (
                        <div key={`${d.speaker}-${i}`} style={{ fontSize: 12, color: "#fde68a" }}>
                          <strong>{d.speaker}</strong>（{d.emotion || "平静"}）：「{d.line}」
                        </div>
                      ))}
                    </div>
                  )}
                  <div style={{ fontSize: 11, color: "#7dd3fc", background: "rgb(4 12 28 / 70%)", padding: "5px 8px", borderRadius: 6 }}>
                    生图词：{sc.imagePrompt}
                  </div>
                  <div style={{ fontSize: 11, color: "#a5b4fc", background: "rgb(4 12 28 / 70%)", padding: "5px 8px", borderRadius: 6 }}>
                    动态运镜：{sc.videoPrompt}
                  </div>
                  <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        navigateWithContext("dialogue", {
                          sessionId: returnThreadId,
                          prompt: `画一张 ${sc.imagePrompt}`,
                        });
                      }}
                      className="saios-btn-primary is-sm"
                      style={{ height: 24, fontSize: 11 }}
                    >
                      <ImageIcon size={11} /> 去对话画这镜关键帧
                    </button>
                  </div>
                </div>
              );
            })
          ) : null}
        </div>

        {storyboard && (
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", paddingTop: 6, borderTop: "1px solid var(--saios-line)" }}>
            <button type="button" onClick={() => void handleCopy()} className="saios-btn-ghost is-sm">
              {copied ? <Check size={12} /> : <Copy size={12} />}
              {copied ? "已复制 Markdown" : "复制剧本 Markdown"}
            </button>
            <button
              type="button"
              onClick={() =>
                downloadTextFile(
                  `${storyboard.title || bookTitle}-漫剧剧本.md`,
                  formatStoryboardToMarkdown(storyboard),
                  "text/markdown;charset=utf-8",
                )
              }
              className="saios-btn-ghost is-sm"
            >
              <Download size={12} /> 导出剧本 .md
            </button>
            <button
              type="button"
              onClick={() => {
                onClose();
                navigateWithContext("comic", {
                  storyIdea: buildStoryboardComicIdea(storyboard),
                  returnThreadId,
                });
              }}
              className="saios-btn-ghost is-sm"
            >
              <Palette size={12} /> 送往 AI 漫画分镜
            </button>
            <button
              type="button"
              onClick={() => {
                onClose();
                // P2 一键视频化：直接送结构化分镜场次，视频页自动生成时间轴
                navigateWithContext("video", {
                  title: storyboard.title || `${bookTitle} 漫剧`,
                  scenes: storyboard.scenes,
                  scriptText: formatStoryboardToMarkdown(storyboard),
                  returnThreadId,
                });
              }}
              className="saios-btn-primary is-sm"
              style={{ marginLeft: "auto" }}
            >
              <Film size={12} /> 一键生成视频时间轴
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
