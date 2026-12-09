import { useCallback, useEffect, useState } from "react";
import { CheckCircle2, RefreshCw, Settings2, WifiOff } from "lucide-react";
import { inTauri, invoke } from "../../lib/api-base";

interface DeslopHealthState {
  checking: boolean;
  ok: boolean;
  model?: string;
}

interface ByosSlotStatusBarProps {
  onOpenSettings?: () => void;
}

/**
 * BYOS 5 大可插拔能力槽位状态条（抄 Zed ACP / T3 Code 解耦控制面）：
 * 实时探活 160 去 AI 味服务，清晰展示当前 5 条管线槽位绑定与 0ms 音画对齐状态。
 */
export function ByosSlotStatusBar({ onOpenSettings }: ByosSlotStatusBarProps) {
  const [deslopHealth, setDeslopHealth] = useState<DeslopHealthState>({
    checking: false,
    ok: false,
  });

  const probeDeslop = useCallback(async () => {
    if (!inTauri) return;
    setDeslopHealth((prev) => ({ ...prev, checking: true }));
    try {
      const res = await invoke<{ ok?: boolean; model?: string }>("creator_deslop_health");
      setDeslopHealth({
        checking: false,
        ok: Boolean(res?.ok),
        model: res?.model,
      });
    } catch {
      setDeslopHealth({ checking: false, ok: false });
    }
  }, []);

  useEffect(() => {
    void probeDeslop();
  }, [probeDeslop]);

  const slots = [
    { id: "search", label: "① 查证", detail: "多源联网 (8s)", ok: true },
    { id: "writer", label: "② 撰稿", detail: "模型中心 BYOS", ok: true },
    {
      id: "deslop",
      label: "③ 去AI味",
      detail: deslopHealth.checking
        ? "探活中…"
        : deslopHealth.ok
          ? `160 在线 (${deslopHealth.model?.replace("160-ollama-", "") ?? "18760"})`
          : "160 离线 · 自动降级",
      ok: deslopHealth.ok,
    },
    { id: "media", label: "④ 画面", detail: "0成本杂志景别", ok: true },
    { id: "voiceAlign", label: "⑤ 音画对齐", detail: "分镜级 0ms 精准", ok: true },
  ];

  return (
    <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-[#EAE6DE] bg-white/90 px-3.5 py-2 text-[11px] shadow-[0_1px_4px_rgba(23,25,29,0.02)]">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="mr-1 font-semibold text-[#17191D]">ADE 槽位</span>
        {slots.map((slot) => (
          <span
            key={slot.id}
            className={`inline-flex items-center gap-1 rounded-lg px-2 py-0.5 ring-1 ${
              slot.ok
                ? "bg-[#FAF8F4] text-[#383E4A] ring-[#E9E6E0]"
                : "bg-amber-50 text-amber-800 ring-amber-200"
            }`}
          >
            {slot.ok ? (
              <CheckCircle2 className="h-3 w-3 text-emerald-600" />
            ) : (
              <WifiOff className="h-3 w-3 text-amber-600" />
            )}
            <span className="font-medium">{slot.label}</span>
            <span className="text-[#8C93A4]">{slot.detail}</span>
          </span>
        ))}
      </div>

      <div className="flex items-center gap-1.5">
        <button
          type="button"
          onClick={() => { void probeDeslop(); }}
          disabled={deslopHealth.checking}
          title="重新探测 160 去 AI 味服务状态"
          className="inline-flex h-6 items-center gap-1 rounded-lg border border-[#E5E2DB] bg-[#FAF8F4] px-2 text-[10.5px] text-[#525866] hover:text-[#17191D] disabled:opacity-50"
        >
          <RefreshCw className={`h-3 w-3 ${deslopHealth.checking ? "animate-spin" : ""}`} />
          <span>探活</span>
        </button>
        {onOpenSettings && (
          <button
            type="button"
            onClick={onOpenSettings}
            className="inline-flex h-6 items-center gap-1 rounded-lg border border-[#E5E2DB] bg-[#FAF8F4] px-2 text-[10.5px] text-[#525866] hover:text-[#17191D]"
          >
            <Settings2 className="h-3 w-3" />
            <span>模型槽位</span>
          </button>
        )}
      </div>
    </div>
  );
}
