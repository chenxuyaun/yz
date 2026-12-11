/**
 * Zoea 范式「AI 视频导演」多轮对话面板：
 * 支持时间线/画布 `Add to Chat` 锚点挂载、自然语言精准改片与影响审计、以及按轮一键撤销。
 */
import { useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import {
  AlertTriangle,
  Blend,
  Bot,
  Clock,
  Film,
  LoaderCircle,
  Mic,
  RotateCcw,
  Send,
  Sparkles,
  Undo2,
  X,
  Zap,
} from "lucide-react";
import { NleIconBtn } from "./NleIconBtn";
import { formatNleTimecode } from "./nle-engine";
import type {
  NleDirectorChatMessage,
  NleDirectorContextAnchor,
  NleProjectState,
} from "./nle-types";
import { TACTILE_SPRING, TOP_DRAWER_TRANSITION } from "../utils/tactile-motion";

interface Props {
  state: NleProjectState;
  messages: NleDirectorChatMessage[];
  anchors: NleDirectorContextAnchor[];
  busy: boolean;
  onSendMessage: (prompt: string) => void;
  onRemoveAnchor: (anchorId: string) => void;
  onUndoMessage: (messageId: string) => void;
  onClearChat: () => void;
  onAddPlayheadAnchor: () => void;
}

const QUICK_INTENTS = [
  {
    id: "extend",
    icon: Clock,
    label: "延长 2 秒 · 顺延全轨",
    prompt: "把引用镜头延长 2 秒，后面字幕配音顺延",
  },
  {
    id: "blur",
    icon: Blend,
    label: "全部模糊填充 · 去黑边",
    prompt: "全部改为模糊填充（blur_fill）去掉黑边",
  },
  {
    id: "align",
    icon: Mic,
    label: "按口播对齐全片节奏",
    prompt: "按口播边界对齐全片画面节奏",
  },
  {
    id: "flash_boom",
    icon: Zap,
    label: "加闪白转场与重击音效",
    prompt: "在当前位置加闪白转场和重击音效",
  },
] as const;

export function NleDirectorChatPanel({
  state,
  messages,
  anchors,
  busy,
  onSendMessage,
  onRemoveAnchor,
  onUndoMessage,
  onClearChat,
  onAddPlayheadAnchor,
}: Props) {
  const [draft, setDraft] = useState("");

  const submit = () => {
    const clean = draft.trim();
    if (!clean || busy) return;
    setDraft("");
    onSendMessage(clean);
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      {/* 顶部引用上下文栏（Add to Chat 锚点） */}
      <div className="rounded-2xl bg-paper-2/85 p-2.5 ring-1 ring-black/5">
        <div className="flex items-center justify-between gap-2">
          <span className="flex items-center gap-1.5 text-[11px] font-semibold text-ink">
            <Sparkles className="h-3.5 w-3.5 text-[#FF7545]" aria-hidden />
            AI 导演工作台
          </span>
          <div className="flex items-center gap-1">
            <NleIconBtn
              icon={<Clock className="h-3.5 w-3.5 text-[#FF7545]" aria-hidden />}
              tooltip="引用当前播放头时间码到对话"
              tooltipSide="bottom"
              onClick={onAddPlayheadAnchor}
            />
            {messages.length > 0 && (
              <NleIconBtn
                icon={<RotateCcw className="h-3.5 w-3.5" aria-hidden />}
                tooltip="清空本工程导演对话"
                tooltipSide="bottom"
                tone="soft"
                onClick={onClearChat}
              />
            )}
          </div>
        </div>

        <AnimatePresence>
          {anchors.length > 0 && (
            <motion.div
              initial={{ opacity: 0, y: -4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -4 }}
              transition={TOP_DRAWER_TRANSITION}
              className="mt-2 flex flex-wrap gap-1"
            >
              {anchors.map((a) => (
                <motion.span
                  key={a.id}
                  layout
                  transition={TACTILE_SPRING}
                  className="inline-flex items-center gap-1 rounded-full bg-[#17191D] px-2 py-0.5 text-[10px] font-medium text-white tabular-nums-strict"
                >
                  <Film className="h-2.5 w-2.5 text-[#FFB86B]" aria-hidden />
                  <span className="max-w-[130px] truncate">{a.label}</span>
                  <span className="opacity-70">{formatNleTimecode(a.startSec)}</span>
                  <button
                    type="button"
                    onClick={() => onRemoveAnchor(a.id)}
                    aria-label="移除引用锚点"
                    className="ml-0.5 rounded-full p-0.5 hover:bg-white/20"
                  >
                    <X className="h-2.5 w-2.5" aria-hidden />
                  </button>
                </motion.span>
              ))}
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      {/* 对话消息流 */}
      <div className="min-h-0 flex-1 space-y-2 overflow-y-auto pr-0.5">
        {messages.length === 0 ? (
          <div className="space-y-2 rounded-2xl bg-paper-2/65 p-3">
            <div className="flex items-start gap-2">
              <div className="grid h-6 w-6 shrink-0 place-items-center rounded-xl bg-[#17191D] text-white">
                <Bot className="h-3.5 w-3.5" aria-hidden />
              </div>
              <div className="text-[11px] leading-relaxed text-ink-2">
                选中镜头点时间线气泡图标引用，直接用自然语言改片。悬停下方图标可执行常用快捷指令：
              </div>
            </div>
            <div className="flex items-center gap-1.5 pt-0.5">
              {QUICK_INTENTS.map((q) => {
                const Icon = q.icon;
                return (
                  <NleIconBtn
                    key={q.id}
                    icon={<Icon className="h-3.5 w-3.5" aria-hidden />}
                    tooltip={q.label}
                    disabled={busy || state.videoTrack.length === 0}
                    onClick={() => onSendMessage(q.prompt)}
                  />
                );
              })}
            </div>
          </div>
        ) : (
          <AnimatePresence initial={false}>
            {messages.map((msg) => (
              <motion.div
                key={msg.id}
                initial={{ opacity: 0, y: 6, scale: 0.98 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, scale: 0.97 }}
                transition={TACTILE_SPRING}
                className={`rounded-2xl p-2.5 text-[11.5px] leading-relaxed ${
                  msg.role === "user"
                    ? "ml-4 bg-[#17191D] text-white"
                    : "bg-white text-ink shadow-sm ring-1 ring-black/6"
                }`}
              >
                {msg.anchors && msg.anchors.length > 0 && (
                  <div className="mb-1.5 flex flex-wrap gap-1">
                    {msg.anchors.map((a) => (
                      <span
                        key={a.id}
                        className="rounded-md bg-white/15 px-1.5 py-0.5 text-[9.5px] text-white/90 tabular-nums-strict"
                      >
                        @{a.label} · {formatNleTimecode(a.startSec)}
                      </span>
                    ))}
                  </div>
                )}

                <div className="whitespace-pre-wrap">{msg.text}</div>

                {msg.impacts && msg.impacts.length > 0 && (
                  <div className="mt-2 space-y-1 border-t border-black/6 pt-1.5">
                    {msg.impacts.map((imp, idx) => (
                      <div key={idx} className="space-y-0.5 text-[10.5px] text-ink-2">
                        <div className="font-medium text-ink">✓ {imp.summary}</div>
                        {imp.warnings && imp.warnings.length > 0 && (
                          <div className="flex items-start gap-1 text-[10px] text-[#C9511F]">
                            <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" aria-hidden />
                            <span>{imp.warnings.join("；")}</span>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}

                {msg.role === "director" && msg.undoSnapshot && (
                  <div className="mt-2 flex items-center justify-between border-t border-black/6 pt-1.5 text-[10px]">
                    <span className="text-ink-3">
                      {msg.usedFallback ? "本地规则引擎已执行" : "AI 导演已执行"}
                    </span>
                    <button
                      type="button"
                      disabled={msg.undone}
                      onClick={() => onUndoMessage(msg.id)}
                      className="tactile-press inline-flex items-center gap-1 rounded-lg bg-paper-2 px-2 py-0.5 font-medium text-ink hover:bg-paper-3 disabled:opacity-45"
                    >
                      <Undo2 className="h-3 w-3" aria-hidden />
                      {msg.undone ? "已撤销此步" : "撤销此步改动"}
                    </button>
                  </div>
                )}
              </motion.div>
            ))}
          </AnimatePresence>
        )}

        {busy && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            className="flex items-center gap-2 rounded-2xl bg-white px-3 py-2 text-[11px] text-ink-2 ring-1 ring-black/6"
          >
            <LoaderCircle className="h-3.5 w-3.5 animate-spin text-[#FF7545]" aria-hidden />
            AI 导演正在推演时间线变更与音画影响...
          </motion.div>
        )}
      </div>

      {/* 底部输入框 */}
      <div className="shrink-0 space-y-1.5 rounded-2xl bg-paper-2/90 p-2 ring-1 ring-black/5">
        <textarea
          rows={2}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              submit();
            }
          }}
          placeholder="直接下达导演指令，例如：把这镜延长2秒 / 全部改模糊填充 / 加标题花字"
          className="tactile-input w-full resize-none rounded-xl bg-white px-2.5 py-1.5 text-[11.5px] leading-snug text-ink"
        />
        <div className="flex items-center justify-between gap-2">
          <span className="text-[10px] text-ink-3 tabular-nums-strict">
            V1 {state.videoTrack.length} 镜 · {state.ratio}
          </span>
          <NleIconBtn
            icon={
              busy ? (
                <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden />
              ) : (
                <Send className="h-3.5 w-3.5" aria-hidden />
              )
            }
            tooltip="执行改片 (Enter)"
            disabled={busy || !draft.trim()}
            onClick={submit}
            className="!bg-[#FF7545] !text-white !ring-0 hover:opacity-92"
          />
        </div>
      </div>
    </div>
  );
}
