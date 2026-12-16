import { useEffect, useLayoutEffect, useRef, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import type { LucideIcon } from "lucide-react";

interface MenuAction {
  label: string;
  Icon: LucideIcon;
  destructive?: boolean;
  run: () => void;
}

export function FileAreaContextMenu({
  x,
  y,
  trigger,
  above = false,
  label,
  actions,
  onClose,
}: {
  x: number;
  y: number;
  trigger: HTMLElement;
  above?: boolean;
  label: string;
  actions: readonly MenuAction[];
  onClose: () => void;
}) {
  const menuRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const menu = menuRef.current;
    if (!menu) return;
    const { width, height } = menu.getBoundingClientRect();
    menu.style.left = `${Math.max(8, Math.min(x, window.innerWidth - width - 8))}px`;
    const top = above ? y - height - 6 : y;
    menu.style.top = `${Math.max(8, Math.min(top, window.innerHeight - height - 8))}px`;
    menu
      .querySelector<HTMLButtonElement>('button[role="menuitem"]')
      ?.focus({ preventScroll: true });
  }, [above, trigger, x, y]);

  useEffect(() => {
    function dismissOutside(event: PointerEvent) {
      if (event.target instanceof Node && !menuRef.current?.contains(event.target)) onClose();
    }
    document.addEventListener("pointerdown", dismissOutside, true);
    window.addEventListener("resize", onClose);
    window.addEventListener("scroll", onClose, true);
    return () => {
      document.removeEventListener("pointerdown", dismissOutside, true);
      window.removeEventListener("resize", onClose);
      window.removeEventListener("scroll", onClose, true);
    };
  }, [onClose]);

  function closeAndRestoreFocus() {
    onClose();
    trigger.focus({ preventScroll: true });
  }

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    event.stopPropagation();
    if (event.key === "Escape" || event.key === "Tab") {
      if (event.key === "Escape") event.preventDefault();
      closeAndRestoreFocus();
      return;
    }

    const items = Array.from(
      event.currentTarget.querySelectorAll<HTMLButtonElement>("[role=menuitem]"),
    );
    const current = items.findIndex((item) => item === document.activeElement);
    let next: number;
    switch (event.key) {
      case "ArrowDown":
        next = (current + 1) % items.length;
        break;
      case "ArrowUp":
        next = (current + items.length - 1) % items.length;
        break;
      case "Home":
        next = 0;
        break;
      case "End":
        next = items.length - 1;
        break;
      default:
        return;
    }
    event.preventDefault();
    items[next]?.focus();
  }

  return createPortal(
    <div
      ref={menuRef}
      role="menu"
      aria-label={label}
      onContextMenu={(event) => {
        event.preventDefault();
        event.stopPropagation();
      }}
      onKeyDown={handleKeyDown}
      className="fixed z-40 min-w-[168px] rounded-[8px] border border-line bg-bg p-1 text-[12.5px] text-ink shadow-pop"
    >
      {actions.map(({ label, Icon, destructive, run }, index) => (
        <div key={label} role="none">
          {destructive && index > 0 && <div role="separator" className="mx-1 my-1 h-px bg-line" />}
          <button
            type="button"
            role="menuitem"
            tabIndex={-1}
            onClick={() => {
              closeAndRestoreFocus();
              run();
            }}
            className={`flex min-h-8 w-full items-center gap-2 rounded-sm px-2.5 py-1.5 text-left hover:bg-bg-muted focus-visible:bg-bg-muted ${destructive ? "text-danger" : ""}`}
          >
            <Icon size={14} strokeWidth={1.5} aria-hidden="true" />
            {label}
          </button>
        </div>
      ))}
    </div>,
    document.body,
  );
}
