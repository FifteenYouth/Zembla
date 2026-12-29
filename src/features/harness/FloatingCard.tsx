/**
 * R3 可复用流畅拖拽圆角浮窗卡。
 *
 * 拖拽逻辑抽离至 `./use-draggable-float.ts` 以保持 Fast Refresh 纯净导出。
 */

import { useEffect, type ReactNode } from "react";
import { RotateCcw, X } from "lucide-react";
import { zhCN } from "../../i18n/zh-CN";
import { useDraggableFloat } from "./use-draggable-float";

export interface FloatingCardProps {
  title: ReactNode;
  subtitle?: ReactNode;
  actions?: ReactNode;
  onClose?: () => void;
  closeLabel?: string;
  backdrop?: boolean;
  className?: string;
  bodyClassName?: string;
  ariaLabel?: string;
  testId?: string;
  width?: string;
  height?: string;
  zIndex?: number;
  resettable?: boolean;
  children: ReactNode;
}

export function FloatingCard({
  title,
  subtitle,
  actions,
  onClose,
  closeLabel,
  backdrop = true,
  className = "",
  bodyClassName = "",
  ariaLabel,
  testId,
  width,
  height,
  zIndex,
  resettable = false,
  children,
}: FloatingCardProps) {
  const tr = zhCN.harness.r3;
  const { cardRef, dragging, offset, reset, transformStyle, handleProps } = useDraggableFloat({
    enabled: true,
    padding: 12,
  });

  useEffect(() => {
    if (!onClose) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose?.();
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  const card = (
    <div
      ref={cardRef}
      role="dialog"
      aria-label={ariaLabel}
      data-floating-card=""
      data-dragging={dragging ? "true" : "false"}
      data-testid={testId}
      className={`wb-float-card ${className}`.trim()}
      style={{
        ...transformStyle,
        ...(width ? { width } : {}),
        ...(height ? { height } : {}),
        ...(zIndex !== undefined ? { zIndex } : {}),
      }}
    >
      <header className="wb-float-head" {...handleProps} title={tr.dragHint}>
        <span className="wb-float-grip" aria-hidden="true" />
        <div className="wb-float-title-group">
          <div className="wb-float-title">{title}</div>
          {subtitle && <div className="wb-float-subtitle">{subtitle}</div>}
        </div>
        <div className="wb-float-actions" data-no-drag="">
          {resettable && (offset.x !== 0 || offset.y !== 0) && (
            <button
              type="button"
              className="wb-icon-btn"
              title={tr.resetPosition}
              aria-label={tr.resetPosition}
              onClick={reset}
            >
              <RotateCcw size={14} />
            </button>
          )}
          {actions}
          {onClose && (
            <button
              type="button"
              className="wb-icon-btn"
              title={closeLabel ?? zhCN.settings.close}
              aria-label={closeLabel ?? zhCN.settings.close}
              onClick={onClose}
            >
              <X size={15} />
            </button>
          )}
        </div>
      </header>
      <div className={`wb-float-body ${bodyClassName}`.trim()}>{children}</div>
    </div>
  );

  if (!backdrop) {
    return card;
  }

  return (
    <div
      className="wb-float-layer"
      style={zIndex !== undefined ? { zIndex } : undefined}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) {
          onClose?.();
        }
      }}
    >
      {card}
    </div>
  );
}
