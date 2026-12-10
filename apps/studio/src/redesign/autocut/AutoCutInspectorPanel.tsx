/**
 * 云章「智能视频剪辑台」右侧 sticky 质检与导出面板。
 * 遵守《触感微交互与丝滑度红线》：layoutId 共享滑块、AnimatePresence 进出连续态、tabular-nums 数字对齐。
 */
import { useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  Download,
  FileCode2,
  FolderOpen,
  Layers,
  LoaderCircle,
  Send,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  X,
} from "lucide-react";
import {
  formatTimecode,
  type AutoCutAnalyzeParams,
  type AutoCutBatchRenderResult,
  type AutoCutCapabilities,
  type AutoCutExportRatio,
  type AutoCutProjectState,
  type AutoCutQualityIssue,
  type AutoCutSubtitleMode,
  type AutoCutTimelineExportResult,
} from "../../core/video/autocut-engine";
import { formatBytes } from "../../saios/saios-api";
import {
  TACTILE_SPRING,
  TACTILE_TAP,
  TOP_DRAWER_TRANSITION,
} from "../utils/tactile-motion";

const RATIOS: { value: AutoCutExportRatio; label: string }[] = [
  { value: "source", label: "原画幅" },
  { value: "16:9", label: "16:9" },
  { value: "9:16", label: "9:16" },
  { value: "1:1", label: "1:1" },
];

const SUBTITLE_MODES: { value: AutoCutSubtitleMode; label: string }[] = [
  { value: "none", label: "不带字幕" },
  { value: "sidecar", label: "外挂 .srt" },
  { value: "burn", label: "烧录字幕" },
];

interface Props {
  state: AutoCutProjectState;
  capabilities: AutoCutCapabilities | null;
  qualityIssues: AutoCutQualityIssue[];
  keptDurationSec: number;
  rendering: boolean;
  renderProgressPct: number | null;
  batchRendering: boolean;
  batchResult: AutoCutBatchRenderResult | null;
  nleExporting: boolean;
  nleResult: AutoCutTimelineExportResult | null;
  analyzing: boolean;
  onChangeRatio: (ratio: AutoCutExportRatio) => void;
  onChangeSubtitleMode: (mode: AutoCutSubtitleMode) => void;
  onUpdateParams: (patch: Partial<AutoCutAnalyzeParams>) => void;
  onReanalyze: () => void;
  onRenderSingle: () => void;
  onCancelRender: () => void;
  onBatchRender: (ratios: AutoCutExportRatio[]) => void;
  onExportNle: (format: "otio" | "premiere_xml") => void;
  onRevealFile: (path: string) => void;
  onSendToBrowser?: (path: string) => void;
  onJumpToTime: (sec: number) => void;
}

export function AutoCutInspectorPanel({
  state,
  capabilities,
  qualityIssues,
  keptDurationSec,
  rendering,
  renderProgressPct,
  batchRendering,
  batchResult,
  nleExporting,
  nleResult,
  analyzing,
  onChangeRatio,
  onChangeSubtitleMode,
  onUpdateParams,
  onReanalyze,
  onRenderSingle,
  onCancelRender,
  onBatchRender,
  onExportNle,
  onRevealFile,
  onSendToBrowser,
  onJumpToTime,
}: Props) {
  const [batchOpen, setBatchOpen] = useState(false);
  const [batchRatios, setBatchRatios] = useState<AutoCutExportRatio[]>(["16:9", "9:16"]);
  const [advancedOpen, setAdvancedOpen] = useState(false);

  const hasSource = Boolean(state.sourcePath && !state.sourceMissing && state.segments.length > 0);
  const blockingErrorCount = qualityIssues.filter((i) => i.severity === "error").length;

  const toggleBatchRatio = (r: AutoCutExportRatio) => {
    setBatchRatios((prev) =>
      prev.includes(r) ? prev.filter((item) => item !== r) : [...prev, r],
    );
  };

  return (
    <aside className="flex w-full shrink-0 flex-col gap-3.5 lg:sticky lg:top-4 lg:w-[372px] lg:self-start">
      {/* 导出参数与质检主卡 */}
      <section className="tactile-card rounded-[22px] p-4">
        <div className="mb-3 flex items-center justify-between">
          <div>
            <h2 className="text-[14px] font-semibold text-ink">质检与成片导出</h2>
            <p className="mt-0.5 text-[11.5px] text-ink-3 tabular-nums-strict">
              预计输出 {state.segments.length} 段 · {formatTimecode(keptDurationSec)}
              {state.probe ? ` / 原片 ${formatTimecode(state.probe.durationSec)}` : ""}
            </p>
          </div>
          {capabilities && (
            <span
              className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[10.5px] font-medium ${
                capabilities.ffmpegAvailable
                  ? "bg-jade/12 text-jade"
                  : "bg-cinnabar/12 text-cinnabar"
              }`}
            >
              <ShieldCheck className="h-3.5 w-3.5" aria-hidden />
              {capabilities.ffmpegAvailable ? "本地 FFmpeg 就绪" : "缺少 FFmpeg"}
            </span>
          )}
        </div>

        {/* 输出画幅分段控制器 */}
        <div className="mb-3.5 space-y-1.5">
          <div className="text-[11.5px] font-medium text-ink-2">成片画幅</div>
          <div className="relative grid grid-cols-4 gap-1 rounded-2xl bg-paper-2 p-1">
            {RATIOS.map((item) => {
              const active = state.ratio === item.value;
              return (
                <button
                  key={item.value}
                  type="button"
                  onClick={() => onChangeRatio(item.value)}
                  className={`tactile-press relative z-10 rounded-xl py-1.5 text-[11.5px] font-medium tabular-nums-strict transition-colors ${
                    active ? "text-white" : "text-ink-2 hover:text-ink"
                  }`}
                >
                  {active && (
                    <motion.span
                      layoutId="autocut-ratio-pill"
                      transition={TACTILE_SPRING}
                      aria-hidden="true"
                      className="pointer-events-none absolute inset-0 -z-10 rounded-xl bg-[#17191D] shadow-sm"
                    />
                  )}
                  {item.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* 字幕模式分段控制器 */}
        <div className="mb-4 space-y-1.5">
          <div className="flex items-center justify-between text-[11.5px]">
            <span className="font-medium text-ink-2">字幕输出</span>
            <span className="text-ink-3 tabular-nums-strict">
              {state.transcript.length > 0 ? `${state.transcript.length} 条台词` : "暂无字幕"}
            </span>
          </div>
          <div className="relative grid grid-cols-3 gap-1 rounded-2xl bg-paper-2 p-1">
            {SUBTITLE_MODES.map((item) => {
              const active = state.subtitleMode === item.value;
              return (
                <button
                  key={item.value}
                  type="button"
                  onClick={() => onChangeSubtitleMode(item.value)}
                  className={`tactile-press relative z-10 rounded-xl py-1.5 text-[11.5px] font-medium transition-colors ${
                    active ? "text-white" : "text-ink-2 hover:text-ink"
                  }`}
                >
                  {active && (
                    <motion.span
                      layoutId="autocut-sub-pill"
                      transition={TACTILE_SPRING}
                      aria-hidden="true"
                      className="pointer-events-none absolute inset-0 -z-10 rounded-xl bg-[#17191D] shadow-sm"
                    />
                  )}
                  {item.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* FR-07 导出前质检条 */}
        {qualityIssues.length > 0 && (
          <div className="mb-4 space-y-1.5 rounded-2xl bg-paper-2/90 p-3">
            <div className="flex items-center gap-1.5 text-[11.5px] font-medium text-ink">
              <AlertTriangle className="h-3.5 w-3.5 text-amber-600" aria-hidden />
              <span>导出前质检提示（{qualityIssues.length}）</span>
            </div>
            <div className="max-h-32 space-y-1.5 overflow-y-auto pr-0.5">
              {qualityIssues.map((issue, idx) => (
                <div
                  key={`${issue.code}-${idx}`}
                  className="flex items-start justify-between gap-2 rounded-xl bg-white px-2.5 py-2 text-[11px] text-ink-2 shadow-[0_1px_2px_rgba(17,19,24,0.04)]"
                >
                  <span className="leading-relaxed">
                    <span
                      className={
                        issue.severity === "error"
                          ? "mr-1 font-semibold text-cinnabar"
                          : "mr-1 font-semibold text-amber-700"
                      }
                    >
                      {issue.severity === "error" ? "拦截" : "注意"}
                    </span>
                    {issue.message}
                  </span>
                  {typeof issue.timeSec === "number" && (
                    <button
                      type="button"
                      onClick={() => onJumpToTime(issue.timeSec ?? 0)}
                      className="tactile-press shrink-0 rounded-lg bg-paper-2 px-1.5 py-0.5 font-mono text-[10px] text-ink-2 hover:text-ink tabular-nums-strict"
                    >
                      {formatTimecode(issue.timeSec)}
                    </button>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}

        {/* 主导出按钮 / 进度与取消 */}
        <div className="space-y-2">
          {rendering ? (
            <div className="space-y-2 rounded-2xl bg-paper-2 p-3">
              <div className="flex items-center justify-between text-[12px]">
                <span className="inline-flex items-center gap-1.5 font-medium text-ink">
                  <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden />
                  正在合成成片 MP4...
                </span>
                <span className="font-mono text-ink-2 tabular-nums-strict">
                  {renderProgressPct !== null ? `${renderProgressPct}%` : "处理中"}
                </span>
              </div>
              <motion.button
                whileTap={TACTILE_TAP}
                type="button"
                onClick={onCancelRender}
                className="flex w-full items-center justify-center gap-1.5 rounded-xl bg-white py-2 text-[12px] font-medium text-cinnabar shadow-sm ring-1 ring-black/6 hover:bg-cinnabar/5"
              >
                <X className="h-3.5 w-3.5" aria-hidden />
                取消导出并清理临时文件
              </motion.button>
            </div>
          ) : (
            <motion.button
              whileTap={TACTILE_TAP}
              type="button"
              disabled={!hasSource || blockingErrorCount > 0 || !capabilities?.ffmpegAvailable}
              onClick={onRenderSingle}
              className="flex w-full items-center justify-center gap-2 rounded-2xl bg-[#17191D] px-4 py-2.5 text-[13px] font-medium text-white shadow-[0_6px_18px_rgba(23,25,29,0.18)] transition hover:opacity-92 disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Download className="h-4 w-4" aria-hidden />
              导出成片 MP4（本地 0 费用）
            </motion.button>
          )}

          {/* 次级批量 & NLE 导出动作 */}
          <div className="grid grid-cols-3 gap-1.5">
            <motion.button
              whileTap={TACTILE_TAP}
              type="button"
              disabled={!hasSource || blockingErrorCount > 0}
              onClick={() => setBatchOpen((v) => !v)}
              className="flex items-center justify-center gap-1 rounded-xl bg-paper-2 px-2 py-1.5 text-[11px] font-medium text-ink-2 transition hover:bg-paper-3/70 hover:text-ink disabled:opacity-40"
            >
              <Layers className="h-3.5 w-3.5" aria-hidden />
              多画幅批导
            </motion.button>
            <motion.button
              whileTap={TACTILE_TAP}
              type="button"
              disabled={!hasSource || nleExporting}
              onClick={() => onExportNle("otio")}
              className="flex items-center justify-center gap-1 rounded-xl bg-paper-2 px-2 py-1.5 text-[11px] font-medium text-ink-2 transition hover:bg-paper-3/70 hover:text-ink disabled:opacity-40"
            >
              <FileCode2 className="h-3.5 w-3.5" aria-hidden />
              导出 .otio
            </motion.button>
            <motion.button
              whileTap={TACTILE_TAP}
              type="button"
              disabled={!hasSource || nleExporting}
              onClick={() => onExportNle("premiere_xml")}
              className="flex items-center justify-center gap-1 rounded-xl bg-paper-2 px-2 py-1.5 text-[11px] font-medium text-ink-2 transition hover:bg-paper-3/70 hover:text-ink disabled:opacity-40"
            >
              <FileCode2 className="h-3.5 w-3.5" aria-hidden />
              导出 PR XML
            </motion.button>
          </div>
        </div>

        {/* 多画幅批量导出抽屉 */}
        <AnimatePresence initial={false}>
          {batchOpen && (
            <motion.div
              initial={{ opacity: 0, y: -6, scale: 0.98 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: -6, scale: 0.98 }}
              transition={TOP_DRAWER_TRANSITION}
              className="mt-3 space-y-2.5 rounded-2xl bg-paper-2 p-3"
            >
              <div className="flex items-center justify-between text-[11.5px]">
                <span className="font-medium text-ink">一次批量派生多种画幅</span>
                <span className="text-ink-3 tabular-nums-strict">已选 {batchRatios.length} 个</span>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {(["16:9", "9:16", "1:1"] as AutoCutExportRatio[]).map((r) => {
                  const selected = batchRatios.includes(r);
                  return (
                    <button
                      key={r}
                      type="button"
                      onClick={() => toggleBatchRatio(r)}
                      className={`tactile-press rounded-xl px-2.5 py-1 text-[11.5px] font-medium tabular-nums-strict transition ${
                        selected
                          ? "bg-[#17191D] text-white"
                          : "bg-white text-ink-2 hover:text-ink"
                      }`}
                    >
                      {r}
                    </button>
                  );
                })}
              </div>
              <motion.button
                whileTap={TACTILE_TAP}
                type="button"
                disabled={batchRendering || batchRatios.length === 0 || !hasSource}
                onClick={() => onBatchRender(batchRatios)}
                className="flex w-full items-center justify-center gap-1.5 rounded-xl bg-[#17191D] py-2 text-[12px] font-medium text-white disabled:opacity-40"
              >
                {batchRendering ? (
                  <>
                    <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden />
                    正在批量导出...
                  </>
                ) : (
                  <>开始批量生成（{batchRatios.length} 个比例）</>
                )}
              </motion.button>
              {batchResult && (
                <div className="space-y-1 text-[11px]">
                  <div className="text-ink-2 tabular-nums-strict">
                    完成：成功 {batchResult.succeeded} / 失败 {batchResult.failed}
                  </div>
                  {batchResult.items.map((item) => (
                    <div
                      key={item.ratio}
                      className="flex items-center justify-between rounded-xl bg-white px-2.5 py-1.5"
                    >
                      <span className="font-mono text-ink">{item.ratio}</span>
                      {item.ok && item.result ? (
                        <button
                          type="button"
                          onClick={() => onRevealFile(item.result!.outputPath)}
                          className="tactile-press text-indigo-ink hover:underline"
                        >
                          定位成品
                        </button>
                      ) : (
                        <span className="truncate text-cinnabar">{item.error || "失败"}</span>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </motion.div>
          )}
        </AnimatePresence>

        {/* 最近导出成片回执 */}
        <AnimatePresence>
          {state.lastRender && (
            <motion.div
              initial={{ opacity: 0, y: 6, scale: 0.98 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 4, scale: 0.98 }}
              transition={TOP_DRAWER_TRANSITION}
              className="mt-3.5 space-y-2 rounded-2xl bg-paper-2 p-3"
            >
              <div className="flex items-center justify-between text-[12px]">
                <span className="inline-flex items-center gap-1.5 font-medium text-jade">
                  <CheckCircle2 className="h-4 w-4" aria-hidden />
                  {state.lastRender.verified ? "成片已通过 ffprobe 核验" : "已导出成片"}
                </span>
                <span className="font-mono text-[11px] text-ink-3 tabular-nums-strict">
                  {state.lastRender.width}×{state.lastRender.height} ·{" "}
                  {formatBytes(state.lastRender.fileSize)}
                </span>
              </div>
              <div className="truncate font-mono text-[10.5px] text-ink-2" title={state.lastRender.outputPath}>
                {state.lastRender.outputPath}
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => onRevealFile(state.lastRender!.outputPath)}
                  className="tactile-press inline-flex flex-1 items-center justify-center gap-1 rounded-xl bg-white py-1.5 text-[11.5px] font-medium text-ink shadow-sm hover:bg-paper"
                >
                  <FolderOpen className="h-3.5 w-3.5" aria-hidden />
                  打开文件位置
                </button>
                {onSendToBrowser && (
                  <button
                    type="button"
                    onClick={() => onSendToBrowser(state.lastRender!.outputPath)}
                    className="tactile-press inline-flex flex-1 items-center justify-center gap-1 rounded-xl bg-[#FF7545] py-1.5 text-[11.5px] font-medium text-white shadow-sm hover:opacity-92"
                  >
                    <Send className="h-3.5 w-3.5" aria-hidden />
                    送入平台发布
                  </button>
                )}
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        {/* NLE 工程导出回执 */}
        {nleResult && (
          <div className="mt-2.5 flex items-center justify-between rounded-xl bg-paper-2 px-3 py-2 text-[11px] text-ink-2">
            <span className="truncate">
              已导出 {nleResult.format === "otio" ? "OTIO" : "Premiere XML"}（{nleResult.clipCount} 段）
            </span>
            <button
              type="button"
              onClick={() => onRevealFile(nleResult.path)}
              className="tactile-press shrink-0 font-medium text-indigo-ink hover:underline"
            >
              定位文件
            </button>
          </div>
        )}
      </section>

      {/* 可折叠：高级分析阈值 + 能力诚实状态 + 运行日志 */}
      <section className="tactile-card rounded-[22px] p-3.5">
        <button
          type="button"
          onClick={() => setAdvancedOpen((v) => !v)}
          className="tactile-press flex w-full items-center justify-between text-left text-[12.5px] font-medium text-ink"
        >
          <span className="inline-flex items-center gap-1.5">
            <SlidersHorizontal className="h-3.5 w-3.5 text-ink-2" aria-hidden />
            高阶检测参数与执行日志
          </span>
          <ChevronDown
            className={`h-4 w-4 text-ink-3 transition-transform duration-200 ${
              advancedOpen ? "rotate-180" : ""
            }`}
            aria-hidden
          />
        </button>

        <AnimatePresence initial={false}>
          {advancedOpen && (
            <motion.div
              initial={{ opacity: 0, y: -6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -6 }}
              transition={TOP_DRAWER_TRANSITION}
              className="mt-3 space-y-3 border-t border-black/6 pt-3 text-[11.5px]"
            >
              <div className="grid grid-cols-2 gap-2">
                <label className="space-y-1">
                  <span className="text-ink-3">静音阈值 (dB)</span>
                  <input
                    type="number"
                    step="1"
                    value={state.params.noiseDb}
                    onChange={(e) => onUpdateParams({ noiseDb: Number(e.target.value) })}
                    className="tactile-input w-full rounded-xl bg-paper-2 px-2.5 py-1.5 font-mono text-ink tabular-nums-strict"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-ink-3">最短静音 (秒)</span>
                  <input
                    type="number"
                    step="0.05"
                    min="0.1"
                    value={state.params.minSilenceSec}
                    onChange={(e) => onUpdateParams({ minSilenceSec: Number(e.target.value) })}
                    className="tactile-input w-full rounded-xl bg-paper-2 px-2.5 py-1.5 font-mono text-ink tabular-nums-strict"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-ink-3">保留停顿间隙 (秒)</span>
                  <input
                    type="number"
                    step="0.05"
                    min="0"
                    value={state.params.targetGapSec}
                    onChange={(e) => onUpdateParams({ targetGapSec: Number(e.target.value) })}
                    className="tactile-input w-full rounded-xl bg-paper-2 px-2.5 py-1.5 font-mono text-ink tabular-nums-strict"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-ink-3">前后保护留白 (秒)</span>
                  <input
                    type="number"
                    step="0.02"
                    min="0"
                    value={state.params.padSec}
                    onChange={(e) => onUpdateParams({ padSec: Number(e.target.value) })}
                    className="tactile-input w-full rounded-xl bg-paper-2 px-2.5 py-1.5 font-mono text-ink tabular-nums-strict"
                  />
                </label>
              </div>

              <label className="flex items-center justify-between rounded-xl bg-paper-2 px-3 py-2">
                <span className="text-ink-2">同时检测画面镜头切点</span>
                <input
                  type="checkbox"
                  checked={state.params.detectScenes}
                  onChange={(e) => onUpdateParams({ detectScenes: e.target.checked })}
                  className="h-4 w-4 accent-[#17191D]"
                />
              </label>

              <button
                type="button"
                disabled={!state.sourcePath || analyzing}
                onClick={onReanalyze}
                className="tactile-press flex w-full items-center justify-center gap-1.5 rounded-xl bg-paper-2 py-2 font-medium text-ink hover:bg-paper-3/70 disabled:opacity-40"
              >
                <Sparkles className="h-3.5 w-3.5" aria-hidden />
                按新参数重新分析素材
              </button>

              {capabilities && (
                <div className="space-y-1 rounded-xl bg-paper-2/80 p-2.5 text-[11px] text-ink-3">
                  <div>
                    语音转写：{capabilities.speechConfigured ? `已配 (${capabilities.speechModel || "模型中心"})` : "未配置（可手动导入 .srt/.vtt）"}
                  </div>
                  <div>
                    JEV 结构化复核：{capabilities.jevEnabled ? `已启用 ${capabilities.jevModel}（仅传结构摘要）` : "未启用"}
                  </div>
                </div>
              )}

              {state.logs.length > 0 && (
                <div className="max-h-36 space-y-1 overflow-y-auto rounded-xl bg-paper-2/70 p-2 font-mono text-[10.5px] text-ink-2">
                  {state.logs.map((l, idx) => (
                    <div key={`${l.step}-${idx}`} className="flex justify-between gap-2">
                      <span className="truncate">
                        [{l.status}] {l.step}: {l.detail}
                      </span>
                      <span className="shrink-0 text-ink-3 tabular-nums-strict">{l.durationMs}ms</span>
                    </div>
                  ))}
                </div>
              )}
            </motion.div>
          )}
        </AnimatePresence>
      </section>
    </aside>
  );
}
