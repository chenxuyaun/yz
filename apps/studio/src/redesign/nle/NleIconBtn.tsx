/**
 * 轻量触感图标按钮（内置悬停文字浮标 Tooltip + title/aria-label 无障碍兜底）。
 */
import type { ButtonHTMLAttributes, ReactNode } from "react";

interface Props extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> {
  icon: ReactNode;
  tooltip: string;
  tooltipSide?: "top" | "bottom";
  active?: boolean;
  tone?: "default" | "accent" | "danger" | "soft";
  badge?: number | string;
}

export function NleIconBtn({
  icon,
  tooltip,
  tooltipSide = "top",
  active = false,
  tone = "default",
  badge,
  className = "",
  ...rest
}: Props) {
  const toneClass = active
    ? "bg-[#17191D] text-white shadow-sm"
    : tone === "accent"
      ? "bg-[#FFF4EE] text-[#D95525] ring-1 ring-[#FF7545]/25 hover:bg-[#FFE9DD]"
      : tone === "danger"
        ? "bg-white text-cinnabar ring-1 ring-black/6 hover:bg-cinnabar/10"
        : tone === "soft"
          ? "bg-paper-2 text-ink-2 hover:bg-white hover:text-ink"
          : "bg-white text-ink-2 shadow-sm ring-1 ring-black/6 hover:text-ink";

  const posClass =
    tooltipSide === "bottom"
      ? "top-full mt-1.5 origin-top translate-y-0.5 group-hover/nlebtn:translate-y-0"
      : "bottom-full mb-1.5 origin-bottom -translate-y-0.5 group-hover/nlebtn:translate-y-0";

  return (
    <button
      type="button"
      title={tooltip}
      aria-label={tooltip}
      {...rest}
      className={`tactile-press group/nlebtn relative inline-flex h-7 min-w-7 items-center justify-center gap-1 rounded-xl px-1.5 text-[11px] font-medium transition disabled:pointer-events-none disabled:opacity-35 ${toneClass} ${className}`}
    >
      {icon}
      {badge !== undefined && badge !== "" && (
        <span className="font-mono text-[10px] leading-none tabular-nums-strict">{badge}</span>
      )}
      <span
        role="tooltip"
        className={`pointer-events-none absolute left-1/2 z-50 -translate-x-1/2 whitespace-nowrap rounded-lg bg-[#17191D] px-2 py-1 text-[10.5px] font-medium text-white opacity-0 shadow-lg transition-all duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] group-hover/nlebtn:opacity-100 group-focus-visible/nlebtn:opacity-100 ${posClass}`}
      >
        {tooltip}
      </span>
    </button>
  );
}
