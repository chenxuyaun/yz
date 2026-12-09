import { useMemo, useState } from "react";
import { ArrowRight, CheckCircle2, Eye, Loader2, Sparkles } from "lucide-react";
import type { TopicResearchItem } from "../creator-flow/script-planner";
import { computeChineseTextDiff } from "./text-diff";

interface ScriptDiffReviewPanelProps {
  researchFacts: TopicResearchItem[];
  rawArticle: string;
  articleDraft: string;
  deslopEngine?: string;
  deslopping: boolean;
  resplitting: boolean;
  planning: boolean;
  onChangeArticle: (next: string) => void;
  onRunDeslop: () => void;
  onApproveAndSplit: () => void;
}

/**
 * 创作 ADE「Plan 审校闸门」面板：
 * 集中展示 ① 查证事实 + ②③ 原稿 vs 160 去 AI 味精修稿高亮 Diff + 手动编辑定稿 + 批准进入 Build 拆镜。
 */
export function ScriptDiffReviewPanel({
  researchFacts,
  rawArticle,
  articleDraft,
  deslopEngine,
  deslopping,
  resplitting,
  planning,
  onChangeArticle,
  onRunDeslop,
  onApproveAndSplit,
}: ScriptDiffReviewPanelProps) {
  const [showDiff, setShowDiff] = useState(true);

  const diff = useMemo(
    () => computeChineseTextDiff(rawArticle || articleDraft, articleDraft),
    [articleDraft, rawArticle],
  );

  return (
    <div className="mb-4 rounded-2xl border border-[#EFECE6] bg-[#FAF8F4] p-3.5">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[12.5px] font-semibold text-[#17191D]">
            Plan 审校闸门 · ① 查证事实 &amp; ②③ 完整口播定稿
          </span>
          {researchFacts.length > 0 && (
            <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[10.5px] font-medium text-emerald-700 ring-1 ring-emerald-200">
              已联网查证 {researchFacts.length} 条资料
            </span>
          )}
          {deslopEngine && (
            <span className="rounded-full bg-[#FFF0E8] px-2 py-0.5 text-[10.5px] font-medium text-[#D95525] ring-1 ring-[#FFD9C7]">
              {deslopEngine === "ronghua-160"
                ? "160 服务器去 AI 味"
                : deslopEngine === "llm-deslop"
                  ? "深度去 AI 味"
                  : "反套话清理"}
            </span>
          )}
          {diff.clearedCliches.length > 0 && (
            <span className="rounded-full bg-amber-50 px-2 py-0.5 text-[10.5px] font-medium text-amber-800 ring-1 ring-amber-200">
              已清除 {diff.clearedCliches.length} 处 AI 套话
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {diff.changed && (
            <button
              type="button"
              onClick={() => setShowDiff((prev) => !prev)}
              className={`inline-flex h-7 items-center gap-1 rounded-lg border px-2 text-[11px] font-medium transition-colors ${
                showDiff
                  ? "border-[#FF7545]/50 bg-[#FFF8F4] text-[#D95525]"
                  : "border-[#E5E2DB] bg-white text-[#525866] hover:text-[#17191D]"
              }`}
            >
              <Eye className="h-3 w-3" />
              <span>{showDiff ? "隐藏 Diff" : "对比 Diff"}</span>
            </button>
          )}
          <button
            type="button"
            disabled={deslopping || planning}
            onClick={onRunDeslop}
            className="inline-flex h-7 items-center gap-1 rounded-lg border border-[#E5E2DB] bg-white px-2.5 text-[11px] font-medium text-[#17191D] hover:border-[#FF7545] hover:text-[#FF7545] disabled:opacity-45"
          >
            {deslopping ? <Loader2 className="h-3 w-3 animate-spin" /> : <Sparkles className="h-3 w-3 text-[#FF7545]" />}
            <span>{deslopping ? "去 AI 味中…" : "160 去 AI 味精修"}</span>
          </button>
          <button
            type="button"
            disabled={resplitting || planning}
            onClick={onApproveAndSplit}
            className="inline-flex h-7 items-center gap-1 rounded-lg bg-[#17191D] px-2.5 text-[11px] font-medium text-white hover:opacity-90 disabled:opacity-45"
          >
            {resplitting ? <Loader2 className="h-3 w-3 animate-spin" /> : <CheckCircle2 className="h-3 w-3 text-emerald-400" />}
            <span>{resplitting ? "拆镜中…" : "批准定稿并拆镜"}</span>
            {!resplitting && <ArrowRight className="h-3 w-3" />}
          </button>
        </div>
      </div>

      {researchFacts.length > 0 && (
        <div className="mb-2 max-h-20 space-y-1 overflow-y-auto rounded-xl border border-[#ECE8E0] bg-white/80 px-2.5 py-1.5 text-[11px] text-[#525866]">
          {researchFacts.slice(0, 4).map((f, fi) => (
            <div key={fi} className="truncate">
              <span className="mr-1 font-semibold text-[#17191D]">[{fi + 1}]</span>
              {f.title}
              {f.snippet ? ` — ${f.snippet}` : ""}
            </div>
          ))}
        </div>
      )}

      {showDiff && diff.changed && (
        <div className="mb-2 rounded-xl border border-[#E7E2D8] bg-white px-3 py-2 text-[12px] leading-relaxed text-[#383E4A]">
          <div className="mb-1 flex items-center justify-between text-[10.5px] text-[#8C93A4]">
            <span>原稿 → 去 AI 味精修 Diff（红删 / 绿增）</span>
            <span>
              -{diff.removedChars} / +{diff.addedChars} 字
            </span>
          </div>
          <div className="max-h-24 overflow-y-auto">
            {diff.segments.map((seg, idx) => {
              if (seg.kind === "removed") {
                return (
                  <span key={idx} className="rounded bg-rose-50 px-0.5 text-rose-600 line-through">
                    {seg.text}
                  </span>
                );
              }
              if (seg.kind === "added") {
                return (
                  <span key={idx} className="rounded bg-emerald-50 px-0.5 font-medium text-emerald-700">
                    {seg.text}
                  </span>
                );
              }
              return <span key={idx}>{seg.text}</span>;
            })}
          </div>
        </div>
      )}

      <textarea
        rows={4}
        value={articleDraft}
        onChange={(e) => onChangeArticle(e.target.value)}
        placeholder="这里显示基于查证资料写出的完整口播正文，你可以先像改文章一样改顺口、点「160 去 AI 味精修」，满意后再点「批准定稿并拆镜」…"
        className="w-full rounded-xl border border-[#E5E2DB] bg-white px-3 py-2 text-[12.5px] leading-relaxed text-[#17191D] outline-none focus:border-[#FF7545]"
      />
    </div>
  );
}
