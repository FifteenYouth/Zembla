/**
 * 流畅拖拽定位 hook（GPU `translate3d`，拖拽时禁用 transition 并钳制在容器/视口内）。
 * 仅将偏移量保存在 React 状态中，不使用 `localStorage`。
 */

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type DragEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";

export interface FloatOffset {
  x: number;
  y: number;
}

interface UseDraggableFloatOptions {
  enabled?: boolean;
  initial?: FloatOffset;
  padding?: number;
  wholeSurface?: boolean;
}

const interactive = "input, select, textarea, a, summary, [contenteditable]";
const excluded = "[data-no-drag], .hc-menu, .context-sheet";
const selectable = ".wb-reply-card, .wb-user, textarea";

function clampOffset(
  card: HTMLElement | null,
  next: FloatOffset,
  padding: number,
  baseRect?: { left: number; top: number; width: number; height: number },
): FloatOffset {
  if (!card) return next;
  const parent = card.offsetParent instanceof HTMLElement ? card.offsetParent : null;
  const boundsW = parent ? parent.clientWidth : window.innerWidth;
  const boundsH = parent ? parent.clientHeight : window.innerHeight;
  const cardW = baseRect?.width ?? card.offsetWidth;
  const cardH = baseRect?.height ?? card.offsetHeight;
  const originX = baseRect?.left ?? card.offsetLeft;
  const originY = baseRect?.top ?? card.offsetTop;
  const minX = padding - originX;
  const maxX = Math.max(minX, boundsW - cardW - padding - originX);
  const minY = padding - originY;
  const maxY = Math.max(minY, boundsH - cardH - padding - originY);
  return {
    x: Math.round(Math.min(maxX, Math.max(minX, next.x))),
    y: Math.round(Math.min(maxY, Math.max(minY, next.y))),
  };
}

export function useDraggableFloat({
  enabled = true,
  initial = { x: 0, y: 0 },
  padding = 8,
  wholeSurface = false,
}: UseDraggableFloatOptions = {}) {
  const cardRef = useRef<HTMLDivElement | null>(null);
  const [offset, setOffset] = useState<FloatOffset>(initial);
  const [dragging, setDragging] = useState(false);
  const moved = useRef(false);
  const dragState = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    holdUntil: number;
    baseOffset: FloatOffset;
    baseRect: { left: number; top: number; width: number; height: number };
  } | null>(null);
  const rafRef = useRef<number | null>(null);
  const pendingOffset = useRef<FloatOffset | null>(null);

  const reset = useCallback(() => {
    setOffset(initial);
  }, [initial]);

  useEffect(() => {
    if (!enabled) return;
    function handleResize() {
      const card = cardRef.current;
      if (!card) return;
      setOffset((prev) => clampOffset(card, prev, padding));
    }
    window.addEventListener("resize", handleResize);
    return () => {
      window.removeEventListener("resize", handleResize);
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, [enabled, padding]);

  const onHandlePointerDown = useCallback(
    (e: ReactPointerEvent<HTMLElement>) => {
      if (!enabled || e.button !== 0) return;
      moved.current = false;
      const target = e.target;
      if (!(target instanceof Element) || !e.currentTarget.contains(target)) return;
      if (target.closest(excluded)) return;
      const button = target.closest("button");
      if (button && !wholeSurface) return;
      const text = wholeSurface && !button && target.closest(selectable);
      if (!text && target.closest(interactive)) return;
      const card = cardRef.current;
      if (!card) return;
      const rect = card.getBoundingClientRect();
      const parentRect =
        card.offsetParent instanceof HTMLElement
          ? card.offsetParent.getBoundingClientRect()
          : { left: 0, top: 0 };
      dragState.current = {
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        // 文字上立即移动仍是选字，按住片刻再拖才移动面板。
        holdUntil: text ? e.timeStamp + 320 : 0,
        baseOffset: offset,
        baseRect: {
          left: rect.left - parentRect.left - offset.x,
          top: rect.top - parentRect.top - offset.y,
          width: rect.width,
          height: rect.height,
        },
      };
      if (!wholeSurface) setDragging(true);
      if (!text) (button ?? e.currentTarget).setPointerCapture?.(e.pointerId);
    },
    [enabled, offset, wholeSurface],
  );

  const onHandlePointerMove = useCallback(
    (e: ReactPointerEvent<HTMLElement>) => {
      const state = dragState.current;
      if (!state || state.pointerId !== e.pointerId) return;
      if (wholeSurface && !moved.current) {
        if (Math.hypot(e.clientX - state.startX, e.clientY - state.startY) < 4) return;
        if (state.holdUntil && (e.buttons !== 1 || e.timeStamp < state.holdUntil)) {
          dragState.current = null;
          return;
        }
        if (state.holdUntil) e.currentTarget.setPointerCapture?.(e.pointerId);
        moved.current = true;
        setDragging(true);
      }
      const raw: FloatOffset = {
        x: state.baseOffset.x + (e.clientX - state.startX),
        y: state.baseOffset.y + (e.clientY - state.startY),
      };
      const clamped = clampOffset(cardRef.current, raw, padding, state.baseRect);
      pendingOffset.current = clamped;
      if (rafRef.current === null) {
        rafRef.current = requestAnimationFrame(() => {
          rafRef.current = null;
          if (pendingOffset.current) {
            setOffset(pendingOffset.current);
          }
        });
      }
    },
    [padding, wholeSurface],
  );

  const endDrag = useCallback((e?: ReactPointerEvent<HTMLElement>) => {
    const state = dragState.current;
    if (!state) return;
    if (e && e.pointerId !== state.pointerId) return;
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (pendingOffset.current) {
      setOffset(pendingOffset.current);
      pendingOffset.current = null;
    }
    dragState.current = null;
    setDragging(false);
  }, []);

  const transformStyle: CSSProperties | undefined = enabled
    ? { transform: `translate3d(${offset.x}px, ${offset.y}px, 0)` }
    : undefined;

  return {
    cardRef,
    offset,
    dragging,
    reset,
    transformStyle,
    handleProps: {
      onPointerDown: onHandlePointerDown,
      onPointerMove: onHandlePointerMove,
      onPointerUp: endDrag,
      onPointerCancel: endDrag,
      onLostPointerCapture: endDrag,
      onDragStartCapture: (e: DragEvent<HTMLElement>) => {
        if (moved.current && dragState.current) e.preventDefault();
      },
      onClickCapture: (e: ReactMouseEvent<HTMLElement>) => {
        if (!moved.current || e.detail === 0) return;
        e.preventDefault();
        e.stopPropagation();
        moved.current = false;
      },
      onDoubleClick: (e: ReactMouseEvent<HTMLElement>) => {
        const target = e.target;
        if (
          target instanceof Element &&
          target.closest(`button, ${interactive}, ${excluded}, ${selectable}`)
        ) {
          return;
        }
        reset();
      },
    },
  };
}
