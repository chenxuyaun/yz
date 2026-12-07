import { useState } from "react";
import { AlertCircle, CheckCircle2, Link2, X } from "lucide-react";
import { parsePlatformShareInput, type CreateManualTopicInput, type ParsedLinkPreview } from "../services/topicService";
import { TOPIC_CATEGORIES, type TopicCategory } from "../types/topic";

interface Props {
  open: boolean;
  onClose: () => void;
  onSaveTopic: (input: CreateManualTopicInput, startAnalysis: boolean) => Promise<{ ok: boolean; error?: string }>;
}

export function PasteLinkDialog({ open, onClose, onSaveTopic }: Props) {
  const [rawInput, setRawInput] = useState("");
  const [parsed, setParsed] = useState<ParsedLinkPreview | null>(null);
  const [title, setTitle] = useState("");
  const [summary, setSummary] = useState("");
  const [category, setCategory] = useState<TopicCategory>("AI效率");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  if (!open) return null;

  function handleParse() {
    const res = parsePlatformShareInput(rawInput);
    setParsed(res);
    setError(res.valid ? null : res.error ?? "解析失败");
    if (res.valid) {
      if (res.extractedTitleHint && !title.trim()) {
        setTitle(res.extractedTitleHint);
      }
    }
  }

  async function handleConfirm(startAnalysis: boolean) {
    if (!parsed?.valid || !parsed.platform) {
      setError("请先粘贴有效链接并点击「识别链接」");
      return;
    }
    if (!title.trim()) {
      setError("请填写或确认选题标题");
      return;
    }
    setSaving(true);
    setError(null);
    const res = await onSaveTopic(
      {
        title: title.trim(),
        summary: summary.trim() || "通过粘贴平台链接导入的参考选题",
        category,
        platform: parsed.platform,
        originalUrl: parsed.normalizedUrl,
        notes: "由「粘贴链接拆解」导入；因平台权限限制未抓取实时互动数据。",
      },
      startAnalysis,
    );
    setSaving(false);
    if (!res.ok) {
      setError(res.error ?? "保存失败");
      return;
    }
    setRawInput("");
    setParsed(null);
    setTitle("");
    setSummary("");
    onClose();
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-[#17191D]/30 backdrop-blur-[1px]" onClick={onClose} />
      <div className="relative z-10 w-full max-w-[520px] rounded-2xl border border-[#E9E6E0] bg-white p-6 text-[#17191D] shadow-2xl">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Link2 className="h-4 w-4 text-[#FF7545]" />
            <h2 className="text-[17px] font-bold">粘贴链接拆解</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="grid h-8 w-8 place-items-center rounded-lg text-[#777B83] hover:bg-[#F7F5F1]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <p className="mt-1 text-[12px] text-[#777B83]">
          支持粘贴抖音、小红书作品链接或手机端完整分享口令。
        </p>

        <div className="mt-4 space-y-3.5">
          <div>
            <label className="mb-1.5 block text-[12px] font-medium text-[#525866]">作品链接或分享口令</label>
            <div className="flex gap-2">
              <input
                value={rawInput}
                onChange={(e) => setRawInput(e.target.value)}
                placeholder="https://www.douyin.com/... 或 https://www.xiaohongshu.com/..."
                className="h-10 flex-1 rounded-xl border border-[#E5E2DB] bg-[#FAF8F4] px-3 text-[13px] outline-none focus:border-[#17191D]"
              />
              <button
                type="button"
                onClick={handleParse}
                className="h-10 shrink-0 rounded-xl bg-[#17191D] px-4 text-[12px] font-medium text-white hover:opacity-90"
              >
                识别链接
              </button>
            </div>
          </div>

          {parsed?.valid && (
            <div className="space-y-3 rounded-xl border border-[#E9E6E0] bg-[#FAF8F4] p-3.5">
              <div className="flex items-start gap-2 text-[12px] text-[#525866]">
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
                <div>
                  <span className="font-semibold text-[#17191D]">
                    已识别为{parsed.platform === "douyin" ? "抖音" : "小红书"}链接
                  </span>
                  <p className="mt-0.5 text-[11px] leading-relaxed text-[#777B83]">{parsed.notice}</p>
                </div>
              </div>

              <div>
                <label className="mb-1 block text-[11px] font-medium text-[#525866]">
                  选题标题 <span className="text-[#FF7545]">*</span>
                </label>
                <input
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="补充或确认原作品标题"
                  className="h-9 w-full rounded-lg border border-[#E5E2DB] bg-white px-3 text-[12px] outline-none focus:border-[#17191D]"
                />
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-[#525866]">所属领域</label>
                  <select
                    value={category}
                    onChange={(e) => setCategory(e.target.value as TopicCategory)}
                    className="h-9 w-full rounded-lg border border-[#E5E2DB] bg-white px-2.5 text-[12px] outline-none"
                  >
                    {TOPIC_CATEGORIES.map((c) => (
                      <option key={c} value={c}>{c}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-[#525866]">内容要点（选填）</label>
                  <input
                    value={summary}
                    onChange={(e) => setSummary(e.target.value)}
                    placeholder="原片核心观点或钩子"
                    className="h-9 w-full rounded-lg border border-[#E5E2DB] bg-white px-3 text-[12px] outline-none focus:border-[#17191D]"
                  />
                </div>
              </div>
            </div>
          )}

          {error && (
            <div className="flex items-center gap-1.5 rounded-xl bg-rose-50 px-3 py-2 text-[12px] text-rose-600">
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}
        </div>

        <div className="mt-6 flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="h-9 rounded-xl border border-[#E5E2DB] px-4 text-[12px] font-medium text-[#525866] hover:bg-[#FAF8F4]"
          >
            取消
          </button>
          <button
            type="button"
            disabled={!parsed?.valid || saving}
            onClick={() => { void handleConfirm(false); }}
            className="h-9 rounded-xl border border-[#E5E2DB] bg-white px-4 text-[12px] font-medium text-[#17191D] hover:bg-[#FAF8F4] disabled:opacity-45"
          >
            保存为我的选题
          </button>
          <button
            type="button"
            disabled={!parsed?.valid || saving}
            onClick={() => { void handleConfirm(true); }}
            className="h-9 rounded-xl bg-[#17191D] px-4 text-[12px] font-medium text-white hover:opacity-90 disabled:opacity-45"
          >
            保存并 AI 拆解
          </button>
        </div>
      </div>
    </div>
  );
}
