import { useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronRight, Trash2 } from "lucide-react";
import type { RecentWorkInfo } from "../ipc/bindings";
import { zhCN } from "../i18n/zh-CN";

const t = zhCN.studio;
export type Command = {
  label: string;
  run: () => void;
  key?: string;
  disabled?: boolean;
  recent?: boolean;
};
export type Menu = { label: string; items: (Command | null)[] };

export function StudioMenu({
  menus,
  recent,
  current,
  openRecent,
  trash,
}: {
  menus: Menu[];
  recent: RecentWorkInfo[];
  current: string | undefined;
  openRecent: (path: string) => void;
  trash: (item: RecentWorkInfo) => void;
}) {
  const [index, setIndex] = useState(-1);
  const [history, setHistory] = useState(false);
  const root = useRef<HTMLElement>(null);
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const menu = menus[index];

  function show(n: number) {
    setIndex(n);
    setHistory(false);
  }
  function dismiss(restore = false) {
    if (restore) buttons.current[index]?.focus();
    show(-1);
  }
  useEffect(() => {
    function outside(e: Event) {
      if (!(e.target instanceof Node) || !root.current?.contains(e.target)) show(-1);
    }
    function alt(e: KeyboardEvent) {
      if (
        !e.isComposing &&
        e.keyCode !== 229 &&
        e.altKey &&
        e.key.toLowerCase() === "f" &&
        !document.querySelector("dialog[open],[aria-modal=true]")
      ) {
        e.preventDefault();
        show(0);
      }
    }
    document.addEventListener("pointerdown", outside);
    window.addEventListener("blur", outside);
    window.addEventListener("keydown", alt);
    return () => {
      document.removeEventListener("pointerdown", outside);
      window.removeEventListener("blur", outside);
      window.removeEventListener("keydown", alt);
    };
  }, []);
  useEffect(() => {
    if (index >= 0)
      root.current?.querySelector<HTMLButtonElement>("[role=menuitem]:enabled")?.focus();
  }, [index, history]);
  let content: ReactNode;
  if (history)
    content = (
      <>
        <button role="menuitem" onClick={() => setHistory(false)}>
          ‹ {t.recent}
        </button>
        <hr />
        {recent.map((item) => (
          <div className="recent-row" key={item.path}>
            <button
              role="menuitem"
              title={item.path}
              disabled={item.path === current}
              onClick={() => {
                dismiss();
                openRecent(item.path);
              }}
            >
              <span>
                {item.title}
                <small>{item.path}</small>
              </span>
            </button>
            {!current && (
              <button
                role="menuitem"
                title={zhCN.workActions.deleteWork}
                aria-label={zhCN.workActions.deleteWork}
                onClick={() => {
                  dismiss();
                  trash(item);
                }}
              >
                <Trash2 size={14} />
              </button>
            )}
          </div>
        ))}
      </>
    );
  else
    content = menu?.items.map((item, i) =>
      item ? (
        <button
          key={item.label}
          role="menuitem"
          disabled={item.disabled}
          aria-haspopup={item.recent ? "menu" : undefined}
          onClick={() => {
            if (item.recent) {
              setHistory(true);
              return;
            }
            dismiss();
            item.run();
          }}
        >
          {item.label}
          {item.recent ? <ChevronRight size={14} /> : item.key && <kbd>{item.key}</kbd>}
        </button>
      ) : (
        <hr key={i} />
      ),
    );
  return (
    <nav
      className="studio-menu"
      ref={root}
      aria-label={t.menu}
      onKeyDown={(e) => {
        if (!menu || e.nativeEvent.isComposing) return;
        const items = Array.from(
          e.currentTarget.querySelectorAll<HTMLButtonElement>("[role=menuitem]:enabled"),
        );
        const at = items.indexOf(document.activeElement as HTMLButtonElement);
        const right = e.key === "ArrowRight";
        switch (e.key) {
          case "Tab":
          case "Escape":
            if (history) setHistory(false);
            else dismiss(true);
            break;
          case "ArrowLeft":
          case "ArrowRight":
            if (history) setHistory(false);
            else if (right && items[at]?.hasAttribute("aria-haspopup")) setHistory(true);
            else show((index + (right ? 1 : -1) + menus.length) % menus.length);
            break;
          case "ArrowDown":
            items[(at + 1) % items.length]?.focus();
            break;
          case "ArrowUp":
            items[(at + items.length - 1) % items.length]?.focus();
            break;
          case "Home":
            items[0]?.focus();
            break;
          case "End":
            items.at(-1)?.focus();
            break;
          default:
            return;
        }
        e.preventDefault();
        e.stopPropagation();
      }}
    >
      {menus.map((m, n) => (
        <div key={m.label}>
          <button
            ref={(node) => {
              buttons.current[n] = node;
            }}
            aria-expanded={n === index}
            aria-haspopup="menu"
            onMouseEnter={() => {
              if (menu && n !== index) show(n);
            }}
            onClick={() => show(n === index ? -1 : n)}
          >
            {m.label}
          </button>
          {n === index && (
            <div role="menu" aria-label={m.label} className="studio-popover">
              {content}
            </div>
          )}
        </div>
      ))}
    </nav>
  );
}
