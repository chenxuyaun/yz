import { useState } from "react";
import { AlertCircle, Plus, X } from "lucide-react";
import type { CreateManualTopicInput } from "../services/topicService";
import { TOPIC_CATEGORIES, type TopicCategory, type TopicPlatform } from "../types/topic";

interface Props {
  open: boolean;
  onClose: () => void;
  onCreate: (
    input: CreateManualTopicInput,
    startCreating: boolean,
  ) => Promise<{ ok: boolean; error?: string }>;
}

export function CreateTopicDialog({ open, onClose, onCreate }: Props) {
  const [title, setTitle] = useState("");
  const [summary, setSummary] = useState("");
  const [category, setCategory] = useState<TopicCategory>("AI效率");
  const [platform, setPlatform] = useState<TopicPlatform>("douyin");
  const [originalUrl, setOriginalUrl] = useState("");
  const [notes, setNotes] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  if (!open) return null;

  async function submit(startCreating: boolean) {
    if (!title.trim()) {
      setError("请填写选题标题");
      return;
    }
    setSaving(true);
    setError(null);
    const res = await onCreate(
      {
        title: title.trim(),
        summary: summary.trim(),
        category,
        platform,
        originalUrl: originalUrl.trim() || undefined,
        notes: notes.trim() || undefined,
      },
      startCreating,
    );
    setSaving(false);
    if (!res.ok) {
      setError(res.error ?? "保存失败");
      return;
    }
    setTitle("");
    setSummary("");
    setOriginalUrl("");
    setNotes("");
    onClose();
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-[#17191D]/30 backdrop-blur-[1px]" onClick={onClose} />
      <div className="relative z-10 w-full max-w-[500px] rounded-2xl border border-[#E9E6E0] bg-white p-6 text-[#17191D] shadow-2xl">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Plus className="h-4 w-4 text-[#FF7545]" />
            <h2 className="text-[17px] font-bold">新建我的选题</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="grid h-8 w-8 place-items-center rounded-lg text-[#777B83] hover:bg-[#F7F5F1]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-4 space-y-3.5">
          <div>
            <label className="mb-1 block text-[12px] font-medium text-[#525866]">
              选题标题 <span className="text-[#FF7545]">*</span>
            </label>
            <input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="例如：普通人下班后用 AI 做副业的 3 个真实思路"
              className="h-10 w-full rounded-xl border border-[#E5E2DB] bg-[#FAF8F4] px-3 text-[13px] outline-none focus:border-[#17191D] focus:bg-white"
            />
          </div>

          <div>
            <label className="mb-1 block text-[12px] font-medium text-[#525866]">创作想法 / 核心钩子</label>
            <textarea
              rows={2}
              value={summary}
              onChange={(e) => setSummary(e.target.value)}
              placeholder="准备怎么切入、前 3 秒怎么抓人…"
              className="w-full rounded-xl border border-[#E5E2DB] bg-[#FAF8F4] px-3 py-2 text-[13px] outline-none focus:border-[#17191D] focus:bg-white"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-[12px] font-medium text-[#525866]">所属领域</label>
              <select
                value={category}
                onChange={(e) => setCategory(e.target.value as TopicCategory)}
                className="h-10 w-full rounded-xl border border-[#E5E2DB] bg-[#FAF8F4] px-3 text-[13px] outline-none"
              >
                {TOPIC_CATEGORIES.map((c) => (
                  <option key={c} value={c}>{c}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1 block text-[12px] font-medium text-[#525866]">目标主平台</label>
              <select
                value={platform}
                onChange={(e) => setPlatform(e.target.value as TopicPlatform)}
                className="h-10 w-full rounded-xl border border-[#E5E2DB] bg-[#FAF8F4] px-3 text-[13px] outline-none"
              >
                <option value="douyin">抖音</option>
                <option value="xiaohongshu">小红书</option>
              </select>
            </div>
          </div>

          <div>
            <label className="mb-1 block text-[12px] font-medium text-[#525866]">参考链接（选填）</label>
            <input
              value={originalUrl}
              onChange={(e) => setOriginalUrl(e.target.value)}
              placeholder="https://..."
              className="h-10 w-full rounded-xl border border-[#E5E2DB] bg-[#FAF8F4] px-3 text-[13px] outline-none focus:border-[#17191D] focus:bg-white"
            />
          </div>

          <div>
            <label className="mb-1 block text-[12px] font-medium text-[#525866]">备注（选填）</label>
            <input
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="拍摄风格、语气或素材提醒"
              className="h-10 w-full rounded-xl border border-[#E5E2DB] bg-[#FAF8F4] px-3 text-[13px] outline-none focus:border-[#17191D] focus:bg-white"
            />
          </div>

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
            disabled={saving}
            onClick={() => { void submit(false); }}
            className="h-9 rounded-xl border border-[#E5E2DB] bg-white px-4 text-[12px] font-medium text-[#17191D] hover:bg-[#FAF8F4] disabled:opacity-50"
          >
            保存选题
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={() => { void submit(true); }}
            className="h-9 rounded-xl bg-[#17191D] px-4 text-[12px] font-medium text-white hover:opacity-90 disabled:opacity-50"
          >
            保存并开始创作
          </button>
        </div>
      </div>
    </div>
  );
}
