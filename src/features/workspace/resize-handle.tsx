import { useRef } from "react";
import { zhCN } from "../../i18n/zh-CN";
export function ResizeHandle({
  side,
  width,
  change,
}: {
  side: "left" | "right";
  width: number;
  change: (width: number) => void;
}) {
  const origin = useRef(0);
  const left = side === "left";
  const min = left ? 185 : 264;
  const max = left ? 380 : 540;
  function resize(n: number) {
    change(Math.min(max, Math.max(min, n)));
  }
  return (
    <div
      role="separator"
      tabIndex={0}
      aria-orientation="vertical"
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={width}
      aria-label={left ? zhCN.studio.resizeLeft : zhCN.studio.resizeRight}
      className="resize-handle"
      onPointerDown={(e) => {
        origin.current = width - (left ? 1 : -1) * e.clientX;
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={(e) => {
        if (e.currentTarget.hasPointerCapture(e.pointerId))
          resize(origin.current + (left ? 1 : -1) * e.clientX);
      }}
      onDoubleClick={() => change(left ? 235 : 288)}
      onKeyDown={(e) => {
        if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
          e.preventDefault();
          resize(width + ((e.key === "ArrowLeft") === left ? -10 : 10));
        }
      }}
    />
  );
}
