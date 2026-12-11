/**
 * AI 导演审片 & 多比例批产交付抽屉（P2）：
 * 汇总确定性体检 + WorldState 连贯性审片建议，支持一键「交由 AI 导演自动修复」与一次导出 16:9 / 9:16 / 1:1 成片及 OTIO/XML。
 */
import { AnimatePresence, motion } from "motion/react";
import {
  AlertTriangle,
  CheckCircle2,
  FileCode2,
  Film,
  FolderOpen,
  LoaderCircle,
  RefreshCw,
  ShieldCheck,
  Wand2,
  X,
} from "lucide-react";
import { formatNleTimecode } from "./nle-engine";
import type { NleBatchRatioItem, NleCriticReport } from "./nle-critic";
import type { NleHealthFinding } from "./nle-types";
import { TACTILE_SPRING, TOP_DRAWER_TRANSITION } from "../utils/tactile-motion";

interface Props {
  open: boolean;
  onClose: () => void;
  criticBusy: boolean;
  report: NleCriticReport | null;
  onRunCritic: () => void;
  onSeekTo: (sec: number) => void;
  onFixWithDirector: (finding: NleHealthFinding) => void;
  batchBusy: boolean;
  batchProgressText: string;
  batchResults: NleBatchRatioItem[];
  onBatchRenderAll: () => void;
  onExportTimeline: (format: "otio" | "premiere_xml") => void;
  onRevealOutput: (path: string) => void;
}

export function NleReviewDrawer({
  open,
  onClose,
  criticBusy,
  report,
  onRunCritic,
  onSeekTo,
  onFixWithDirector,
  batchBusy,
  batchProgressText,
  batchResults,
  onBatchRenderAll,
  onExportTimeline,
  onRevealOutput,
}: Props) {
  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={TOP_DRAWER_TRANSITION}
          onClick={onClose}
          className="fixed inset-0 z-50 flex justify-end bg-black/25 p-3 backdrop-blur-[2px]"
        >
          <motion.aside
            initial={{ x: 32, opacity: 0, scale: 0.98 }}
            animate={{ x: 0, opacity: 1, scale: 1 }}
            exit={{ x: 32, opacity: 0, scale: 0.98 }}
            transition={TACTILE_SPRING}
            onClick={(e) => e.stopPropagation()}
            className="tactile-popover flex h-full w-full max-w-[420px] flex-col overflow-hidden rounded-[22px] bg-paper p-4 shadow-2xl ring-1 ring-black/8"
          >
            {/* 抽屉头 */}
            <div className="flex items-center justify-between gap-2 border-b border-black/6 pb-3">
              <div className="flex items-center gap-2">
                <div className="grid h-8 w-8 place-items-center rounded-xl bg-[#17191D] text-white">
                  <ShieldCheck className="h-4 w-4 text-[#FF7545]" aria-hidden />
                </div>
                <div>
                  <h2 className="text-[13.5px] font-semibold text-ink">
                    AI 导演审片与批产交付
                  </h2>
                  <p className="text-[11px] text-ink-3">
                    音画体检 · WorldState 连贯性 · 多比例交付
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={onClose}
                className="tactile-press rounded-xl p-1.5 text-ink-3 hover:bg-paper-2 hover:text-ink"
              >
                <X className="h-4 w-4" aria-hidden />
              </button>
            </div>

            <div className="mt-3 min-h-0 flex-1 space-y-3 overflow-y-auto pr-0.5">
              {/* 1. 审片评分与重检按钮 */}
              <div className="flex items-center justify-between gap-3 rounded-2xl bg-white p-3 ring-1 ring-black/6">
                <div className="flex items-center gap-2.5">
                  <span
                    className={`grid h-10 w-10 place-items-center rounded-xl font-mono text-[15px] font-bold tabular-nums-strict ${
                      !report
                        ? "bg-paper-2 text-ink-3"
                        : report.verdict === "PASS"
                          ? "bg-jade/15 text-jade"
                          : report.verdict === "NEEDS_FIX"
                            ? "bg-cinnabar/15 text-cinnabar"
                            : "bg-amber-500/15 text-amber-800"
                    }`}
                  >
                    {report ? report.score : "--"}
                  </span>
                  <div>
                    <div className="text-[12px] font-semibold text-ink">
                      {!report
                        ? "点击右侧开始全片审片"
                        : report.verdict === "PASS"
                          ? "全片状态良好，可直接交付"
                          : report.verdict === "NEEDS_FIX"
                            ? "发现阻塞项，建议先修复"
                            : "存在可优化项，建议交由导演微调"}
                    </div>
                    <div className="text-[10.5px] text-ink-3 tabular-nums-strict">
                      {report
                        ? `${report.findings.length} 条建议 · ${report.llmUsed ? "已含大模型连续性审片" : "规则 + 本地探针"}`
                        : "检测黑边、音画脱节、JEV 切点与设定一致性"}
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  disabled={criticBusy}
                  onClick={onRunCritic}
                  className="tactile-press inline-flex shrink-0 items-center gap-1 rounded-xl bg-[#17191D] px-3 py-1.5 text-[11px] font-medium text-white disabled:opacity-45"
                >
                  {criticBusy ? (
                    <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden />
                  ) : (
                    <RefreshCw className="h-3.5 w-3.5" aria-hidden />
                  )}
                  {criticBusy ? "审片中..." : "开始审片"}
                </button>
              </div>

              {/* WorldState 引用标签 */}
              {report && report.worldStateRefs.length > 0 && (
                <div className="rounded-2xl bg-white/80 p-2.5 ring-1 ring-black/5">
                  <div className="mb-1 text-[10.5px] font-medium text-ink-2">
                    已注入的 WorldState 设定与记忆参考
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {report.worldStateRefs.map((r, i) => (
                      <span
                        key={i}
                        className="rounded-full bg-paper-2 px-2 py-0.5 text-[10px] text-ink-2"
                      >
                        {r}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              {/* 审片发现列表 */}
              {report && (
                <div className="space-y-2">
                  {report.findings.length === 0 ? (
                    <div className="flex items-center gap-2 rounded-2xl bg-jade/10 p-3 text-[11.5px] font-medium text-jade">
                      <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden />
                      未发现黑边、音画脱节或转场异常，可以放心导出。
                    </div>
                  ) : (
                    report.findings.map((f) => (
                      <div
                        key={f.id}
                        className="space-y-1.5 rounded-2xl bg-white p-3 ring-1 ring-black/6"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="flex items-start gap-1.5">
                            <AlertTriangle
                              className={`mt-0.5 h-3.5 w-3.5 shrink-0 ${
                                f.severity === "blocker"
                                  ? "text-cinnabar"
                                  : f.severity === "warn"
                                    ? "text-amber-600"
                                    : "text-ink-3"
                              }`}
                              aria-hidden
                            />
                            <span className="text-[12px] font-semibold text-ink">{f.title}</span>
                          </div>
                          {typeof f.timeSec === "number" && (
                            <button
                              type="button"
                              onClick={() => onSeekTo(f.timeSec!)}
                              className="tactile-press shrink-0 rounded-lg bg-paper-2 px-1.5 py-0.5 font-mono text-[10px] text-[#FF7545] tabular-nums-strict"
                            >
                              @{formatNleTimecode(f.timeSec)}
                            </button>
                          )}
                        </div>
                        {f.detail && (
                          <p className="text-[11px] leading-relaxed text-ink-2">{f.detail}</p>
                        )}
                        {f.fixPrompt && (
                          <button
                            type="button"
                            onClick={() => onFixWithDirector(f)}
                            className="tactile-press inline-flex items-center gap-1 rounded-xl bg-[#FFF4EE] px-2.5 py-1 text-[10.5px] font-medium text-[#D95525] ring-1 ring-[#FF7545]/25 hover:bg-[#FFE9DD]"
                          >
                            <Wand2 className="h-3 w-3" aria-hidden />
                            交由 AI 导演自动修复
                          </button>
                        )}
                      </div>
                    ))
                  )}
                </div>
              )}

              {/* 2. 多比例批量成片 & 跨软件交换导出 */}
              <div className="space-y-2 rounded-2xl bg-white p-3 ring-1 ring-black/6">
                <div className="flex items-center gap-1.5 text-[12px] font-semibold text-ink">
                  <Film className="h-3.5 w-3.5 text-[#FF7545]" aria-hidden />
                  多端画幅一键交付 & 工程导出
                </div>
                <p className="text-[10.5px] leading-relaxed text-ink-3">
                  自动按不同比例启用模糊填充（blur_fill），一次导出 9:16 竖屏 + 16:9 横屏 + 1:1 方形三条成片。
                </p>
                <button
                  type="button"
                  disabled={batchBusy}
                  onClick={onBatchRenderAll}
                  className="tactile-press flex w-full items-center justify-center gap-1.5 rounded-xl bg-[#FF7545] py-2 text-[11.5px] font-semibold text-white shadow-sm disabled:opacity-45"
                >
                  {batchBusy && <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden />}
                  {batchBusy ? batchProgressText || "正在批量渲染..." : "一键导出 9:16 + 16:9 + 1:1 三端成片"}
                </button>

                {batchResults.length > 0 && (
                  <div className="space-y-1 pt-1">
                    {batchResults.map((b) => (
                      <div
                        key={b.ratio}
                        className="flex items-center justify-between gap-2 rounded-xl bg-paper-2 px-2.5 py-1.5 text-[10.5px]"
                      >
                        <span className="font-mono font-semibold text-ink">{b.ratio}</span>
                        <span className="truncate font-mono text-ink-3">{b.result.outputPath}</span>
                        <button
                          type="button"
                          onClick={() => onRevealOutput(b.result.outputPath)}
                          className="tactile-press shrink-0 rounded-lg bg-white px-2 py-0.5 font-medium text-ink ring-1 ring-black/6"
                        >
                          <FolderOpen className="h-3 w-3" aria-hidden />
                        </button>
                      </div>
                    ))}
                  </div>
                )}

                <div className="grid grid-cols-2 gap-1.5 pt-1">
                  <button
                    type="button"
                    onClick={() => onExportTimeline("otio")}
                    className="tactile-press inline-flex items-center justify-center gap-1 rounded-xl bg-paper-2 py-1.5 text-[11px] font-medium text-ink-2 hover:text-ink"
                  >
                    <FileCode2 className="h-3.5 w-3.5" aria-hidden />
                    导出 .otio
                  </button>
                  <button
                    type="button"
                    onClick={() => onExportTimeline("premiere_xml")}
                    className="tactile-press inline-flex items-center justify-center gap-1 rounded-xl bg-paper-2 py-1.5 text-[11px] font-medium text-ink-2 hover:text-ink"
                  >
                    <FileCode2 className="h-3.5 w-3.5" aria-hidden />
                    导出 Premiere XML
                  </button>
                </div>
              </div>
            </div>
          </motion.aside>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
