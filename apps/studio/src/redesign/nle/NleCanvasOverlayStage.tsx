/**
 * NLE 中央交互画布舞台层（叠加于实时视频/图片合成帧之上）：
 * - 支持 V1 主画面自由平移与四角缩放、V2 贴片/花字拖拽与等比缩放；
 * - 支持中心轴与安全区磁吸辅助线、安全框开关、双击花字原位编辑（兼容中文 IME）；
 * - 右上角支持一键将当前选中元素或当前画面「引用到 AI 导演」。
 */
import { useEffect, useState } from "react";
import { saiosAssetUrl } from "../../saios/saios-api";
import type {
  NleOverlayClip,
  NleRatio,
  NleSelection,
  NleVideoClip,
} from "./nle-types";

interface Props {
  stageRef: React.RefObject<HTMLDivElement | null>;
  ratio: NleRatio;
  activeClip: NleVideoClip | null;
  activeOverlays: NleOverlayClip[];
  selection: NleSelection;
  showSafeGuides: boolean;
  onSelect: (sel: NleSelection) => void;
  onBeginDragHistory: () => void;
  onPreviewUpdateVideo: (id: string, patch: Partial<NleVideoClip>) => void;
  onPreviewUpdateOverlay: (id: string, patch: Partial<NleOverlayClip>) => void;
  onCommitOverlayText: (id: string, nextText: string) => void;
}

type CanvasDrag =
  | {
      kind: "overlay-move";
      id: string;
      startX: number;
      startY: number;
      initX: number;
      initY: number;
    }
  | {
      kind: "overlay-scale";
      id: string;
      startX: number;
      initScale: number;
    }
  | {
      kind: "v1-move";
      id: string;
      startX: number;
      startY: number;
      initOffsetX: number;
      initOffsetY: number;
    }
  | {
      kind: "v1-scale";
      id: string;
      startX: number;
      initScale: number;
    };

function snapAxis(
  val: number,
  targets: readonly number[],
  threshold = 0.018,
): { snapped: number; guide: number | null } {
  for (const t of targets) {
    if (Math.abs(val - t) <= threshold) {
      return { snapped: t, guide: t };
    }
  }
  return { snapped: Math.round(val * 1000) / 1000, guide: null };
}

export function NleCanvasOverlayStage({
  stageRef,
  ratio,
  activeClip,
  activeOverlays,
  selection,
  showSafeGuides,
  onSelect,
  onBeginDragHistory,
  onPreviewUpdateVideo,
  onPreviewUpdateOverlay,
  onCommitOverlayText,
}: Props) {
  const [drag, setDrag] = useState<CanvasDrag | null>(null);
  const [guideX, setGuideX] = useState<number | null>(null);
  const [guideY, setGuideY] = useState<number | null>(null);
  const [editingText, setEditingText] = useState<{ id: string; text: string } | null>(null);

  useEffect(() => {
    if (!drag) return;
    const onMove = (e: PointerEvent) => {
      const box = stageRef.current?.getBoundingClientRect();
      if (!box || box.width <= 1 || box.height <= 1) return;

      if (drag.kind === "overlay-move") {
        const rawX = Math.min(0.95, Math.max(0.05, drag.initX + (e.clientX - drag.startX) / box.width));
        const rawY = Math.min(0.95, Math.max(0.05, drag.initY + (e.clientY - drag.startY) / box.height));
        const sx = snapAxis(rawX, [0.5, 0.14, 0.86]);
        const sy = snapAxis(rawY, [0.5, 0.14, 0.84]);
        setGuideX(sx.guide);
        setGuideY(sy.guide);
        onPreviewUpdateOverlay(drag.id, { x: sx.snapped, y: sy.snapped });
      } else if (drag.kind === "overlay-scale") {
        const deltaRatio = (e.clientX - drag.startX) / Math.max(120, box.width * 0.5);
        const nextScale = Math.min(1.0, Math.max(0.15, Math.round((drag.initScale + deltaRatio) * 100) / 100));
        onPreviewUpdateOverlay(drag.id, { scale: nextScale });
      } else if (drag.kind === "v1-move") {
        const rawOx = Math.min(0.45, Math.max(-0.45, drag.initOffsetX + (e.clientX - drag.startX) / box.width));
        const rawOy = Math.min(0.45, Math.max(-0.45, drag.initOffsetY + (e.clientY - drag.startY) / box.height));
        const sx = snapAxis(rawOx, [0]);
        const sy = snapAxis(rawOy, [0]);
        setGuideX(sx.guide === 0 ? 0.5 : null);
        setGuideY(sy.guide === 0 ? 0.5 : null);
        onPreviewUpdateVideo(drag.id, { offsetX: sx.snapped, offsetY: sy.snapped });
      } else if (drag.kind === "v1-scale") {
        const deltaRatio = (e.clientX - drag.startX) / Math.max(120, box.width * 0.45);
        const nextScale = Math.min(2.4, Math.max(0.5, Math.round((drag.initScale + deltaRatio) * 100) / 100));
        onPreviewUpdateVideo(drag.id, { scale: nextScale });
      }
    };

    const onUp = () => {
      setDrag(null);
      setGuideX(null);
      setGuideY(null);
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
  }, [drag, onPreviewUpdateOverlay, onPreviewUpdateVideo, stageRef]);

  const v1Selected = Boolean(activeClip && selection?.kind === "video" && selection.id === activeClip.id);

  return (
    <div
      className="absolute inset-0 z-10"
      onPointerDown={(e) => {
        if (!activeClip || e.target !== e.currentTarget) return;
        onSelect({ kind: "video", id: activeClip.id });
        onBeginDragHistory();
        setDrag({
          kind: "v1-move",
          id: activeClip.id,
          startX: e.clientX,
          startY: e.clientY,
          initOffsetX: activeClip.offsetX ?? 0,
          initOffsetY: activeClip.offsetY ?? 0,
        });
      }}
    >
      {/* 平台安全区参考框 */}
      {showSafeGuides && (
        <div className="pointer-events-none absolute inset-0">
          <div className="absolute inset-y-0 left-1/2 w-px -translate-x-1/2 bg-white/15" />
          <div className="absolute inset-x-0 top-1/2 h-px -translate-y-1/2 bg-white/15" />
          <div
            className={`absolute rounded-lg border border-dashed border-[#FFB86B]/45 ${
              ratio === "9:16" ? "inset-x-[8%] top-[10%] bottom-[18%]" : "inset-[8%]"
            }`}
          />
        </div>
      )}

      {/* 磁吸居中与安全边距参考线 */}
      {guideX !== null && (
        <div
          style={{ left: `${guideX * 100}%` }}
          className="pointer-events-none absolute inset-y-0 w-px bg-[#FF7545]"
        />
      )}
      {guideY !== null && (
        <div
          style={{ top: `${guideY * 100}%` }}
          className="pointer-events-none absolute inset-x-0 h-px bg-[#FF7545]"
        />
      )}

      {/* V1 选中变换控制框与角落等比缩放手柄 */}
      {v1Selected && activeClip && (
        <div className="pointer-events-none absolute inset-1.5 rounded-lg ring-1 ring-[#FF7545]/75">
          <div className="pointer-events-auto absolute top-1.5 left-1.5 flex items-center gap-1.5 rounded-full bg-black/70 px-2 py-0.5 text-[9.5px] text-white tabular-nums-strict backdrop-blur-sm">
            <span>V1 缩放 {Math.round((activeClip.scale ?? 1) * 100)}%</span>
            {((activeClip.scale ?? 1) !== 1 ||
              (activeClip.offsetX ?? 0) !== 0 ||
              (activeClip.offsetY ?? 0) !== 0) && (
              <button
                type="button"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={() => {
                  onBeginDragHistory();
                  onPreviewUpdateVideo(activeClip.id, { scale: 1, offsetX: 0, offsetY: 0 });
                }}
                className="rounded bg-white/20 px-1 py-0.5 text-[9px] hover:bg-[#FF7545]"
              >
                复位
              </button>
            )}
          </div>
          <button
            type="button"
            aria-label="拖动右下角手柄缩放主画面"
            onPointerDown={(e) => {
              e.stopPropagation();
              onBeginDragHistory();
              setDrag({
                kind: "v1-scale",
                id: activeClip.id,
                startX: e.clientX,
                initScale: activeClip.scale ?? 1,
              });
            }}
            className="pointer-events-auto absolute -right-1 -bottom-1 h-3.5 w-3.5 cursor-nwse-resize rounded-full border-2 border-white bg-[#FF7545] shadow"
          />
        </div>
      )}

      {/* V2 贴片 / 画中画 / 可双击改字花字图层 */}
      {activeOverlays.map((ov) => {
        const isSelected = selection?.kind === "overlay" && selection.id === ov.id;
        const ovSrc = ov.sourcePath ? saiosAssetUrl(ov.sourcePath) : "";
        const isEditing = editingText?.id === ov.id;

        if (ov.mediaType === "text") {
          const fontPx = Math.max(12, Math.round((ov.fontSize ?? 28) * 0.58));
          const isHeadline = ov.textStyle === "headline";
          const isBadge = ov.textStyle === "badge";
          const isQuote = ov.textStyle === "quote_bar";
          return (
            <div
              key={ov.id}
              onPointerDown={(e) => {
                if (isEditing) return;
                e.stopPropagation();
                onSelect({ kind: "overlay", id: ov.id });
                onBeginDragHistory();
                setDrag({
                  kind: "overlay-move",
                  id: ov.id,
                  startX: e.clientX,
                  startY: e.clientY,
                  initX: ov.x,
                  initY: ov.y,
                });
              }}
              onDoubleClick={(e) => {
                e.stopPropagation();
                onSelect({ kind: "overlay", id: ov.id });
                setEditingText({ id: ov.id, text: ov.text || ov.label });
              }}
              style={{
                left: `${ov.x * 100}%`,
                top: `${ov.y * 100}%`,
                maxWidth: `${Math.round(ov.scale * 100)}%`,
                opacity: ov.opacity,
                transform: "translate(-50%, -50%)",
                color: ov.textColor || "#FFFFFF",
                backgroundColor: ov.bgColor || "#17191D",
                fontSize: `${fontPx}px`,
              }}
              title="拖动定位 · 双击直接修改花字文字"
              className={`absolute select-none whitespace-pre-wrap text-center font-bold leading-snug shadow-lg ${
                isEditing ? "cursor-text" : "cursor-move"
              } ${
                isBadge
                  ? "rounded-full px-3 py-1"
                  : isQuote
                    ? "rounded-xl border-l-4 border-[#FF7545] px-3.5 py-2 shadow-md"
                    : isHeadline
                      ? "rounded-xl px-4 py-1.5 tracking-wide"
                      : "rounded-lg border-l-4 border-[#FF7545] px-3 py-1 text-left"
              } ${isSelected ? "ring-2 ring-[#FF7545]" : "hover:ring-1 hover:ring-white/60"}`}
            >
              {isEditing ? (
                <textarea
                  autoFocus
                  rows={2}
                  value={editingText.text}
                  onPointerDown={(e) => e.stopPropagation()}
                  onChange={(e) => setEditingText({ id: ov.id, text: e.target.value })}
                  onBlur={() => {
                    onCommitOverlayText(ov.id, editingText.text);
                    setEditingText(null);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      onCommitOverlayText(ov.id, editingText.text);
                      setEditingText(null);
                    } else if (e.key === "Escape") {
                      setEditingText(null);
                    }
                  }}
                  className="min-w-[140px] resize-none rounded bg-black/40 px-1.5 py-0.5 text-center text-white outline-none ring-1 ring-white/50"
                />
              ) : (
                ov.text || ov.label
              )}

              {isSelected && !isEditing && (
                <button
                  type="button"
                  aria-label="拖动角标调整花字宽度缩放"
                  onPointerDown={(e) => {
                    e.stopPropagation();
                    onBeginDragHistory();
                    setDrag({
                      kind: "overlay-scale",
                      id: ov.id,
                      startX: e.clientX,
                      initScale: ov.scale,
                    });
                  }}
                  className="absolute -right-1.5 -bottom-1.5 h-3 w-3 cursor-nwse-resize rounded-full border-2 border-white bg-[#FF7545] shadow"
                />
              )}
            </div>
          );
        }

        return (
          <div
            key={ov.id}
            onPointerDown={(e) => {
              e.stopPropagation();
              onSelect({ kind: "overlay", id: ov.id });
              onBeginDragHistory();
              setDrag({
                kind: "overlay-move",
                id: ov.id,
                startX: e.clientX,
                startY: e.clientY,
                initX: ov.x,
                initY: ov.y,
              });
            }}
            style={{
              left: `${ov.x * 100}%`,
              top: `${ov.y * 100}%`,
              width: `${Math.round(ov.scale * 100)}%`,
              opacity: ov.opacity,
              transform: "translate(-50%, -50%)",
            }}
            title="拖动定位 · 拖动右下角缩放大小"
            className={`absolute cursor-move select-none overflow-visible rounded-lg shadow-lg ${
              isSelected ? "ring-2 ring-[#FF7545]" : "hover:ring-1 hover:ring-white/60"
            }`}
          >
            {ov.mediaType === "image" ? (
              <img
                src={ovSrc}
                alt={ov.label}
                draggable={false}
                className="block w-full rounded-lg object-contain"
              />
            ) : (
              <video
                src={ovSrc}
                muted
                autoPlay
                loop
                playsInline
                className="block w-full rounded-lg object-contain"
              />
            )}
            {isSelected && (
              <button
                type="button"
                aria-label="拖动角标缩放叠加层"
                onPointerDown={(e) => {
                  e.stopPropagation();
                  onBeginDragHistory();
                  setDrag({
                    kind: "overlay-scale",
                    id: ov.id,
                    startX: e.clientX,
                    initScale: ov.scale,
                  });
                }}
                className="absolute -right-1.5 -bottom-1.5 h-3 w-3 cursor-nwse-resize rounded-full border-2 border-white bg-[#FF7545] shadow"
              />
            )}
          </div>
        );
      })}
    </div>
  );
}
