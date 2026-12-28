import { useEffect, useLayoutEffect, useRef, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import type { LucideIcon } from "lucide-react";

export interface MenuAction {
  label: string;
  Icon: LucideIcon;
  section?: string;
  divider?: boolean;
  shortcut?: string;
  command?: string;
  description?: string;
  disabled?: boolean;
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
  trigger?: HTMLElement | null;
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
      .querySelector<HTMLButtonElement>('button[role="menuitem"]:enabled')
      ?.focus({ preventScroll: true });
  }, [above, trigger, x, y]);

  useEffect(() => {
    function dismissOutside(event: PointerEvent) {
      if (!(event.target instanceof Node) || menuRef.current?.contains(event.target)) return;
      if (above && trigger?.contains(event.target)) return;
      onClose();
    }
    document.addEventListener("pointerdown", dismissOutside, true);
    window.addEventListener("blur", onClose);
    window.addEventListener("resize", onClose);
    window.addEventListener("scroll", onClose, true);
    return () => {
      document.removeEventListener("pointerdown", dismissOutside, true);
      window.removeEventListener("blur", onClose);
      window.removeEventListener("resize", onClose);
      window.removeEventListener("scroll", onClose, true);
    };
  }, [above, onClose, trigger]);

  function closeAndRestoreFocus() {
    onClose();
    trigger?.focus({ preventScroll: true });
  }

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    event.stopPropagation();
    if (event.key === "Escape" || event.key === "Tab") {
      if (event.key === "Escape") event.preventDefault();
      closeAndRestoreFocus();
      return;
    }

    const items = Array.from(
      event.currentTarget.querySelectorAll<HTMLButtonElement>("[role=menuitem]:enabled"),
    );
    if (!items.length) return;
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

  const wide = actions.some((item) => item.section || item.description);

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
      className={`studio-popover studio-context-menu ${wide ? "studio-context-menu-wide" : ""}`}
    >
      {actions.map(
        (
          { label: itemLabel, Icon, section, divider, shortcut, command, description, disabled, destructive, run },
          index,
        ) => (
          <div key={`${itemLabel}:${index}`} role="none">
            {section && <div className="studio-context-section">{section}</div>}
            {(divider || (destructive && index > 0 && !section)) && (
              <div role="separator" className="studio-context-sep" />
            )}
            <button
              type="button"
              role="menuitem"
              disabled={disabled}
              tabIndex={-1}
              data-destructive={destructive ? "true" : undefined}
              onClick={() => {
                closeAndRestoreFocus();
                run();
              }}
              className="studio-context-item"
            >
              <Icon size={14} strokeWidth={1.65} aria-hidden="true" className="shrink-0" />
              <span className="shrink-0">{itemLabel}</span>
              {command && <span className="studio-context-cmd">/{command}</span>}
              {description && <span className="studio-context-desc">{description}</span>}
              {shortcut && !description && <kbd className="studio-context-kbd">{shortcut}</kbd>}
            </button>
          </div>
        ),
      )}
    </div>,
    document.body,
  );
}
