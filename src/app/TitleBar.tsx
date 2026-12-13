import { useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Minus, Square, X, Copy } from "lucide-react";
import appIcon from "../assets/app-icon.png";
import { zhCN } from "../i18n/zh-CN";

const t = zhCN.titlebar;

/**
 * 自绘标题栏。
 *
 * 见 docs/plan/07-界面与视觉.md 第 1 节：高 40px，`data-tauri-drag-region`
 * 铺在空白处，按钮必须是原生 `<button>` 且不参与拖拽 —— 否则点不动。
 */
export function TitleBar({
  workTitle,
  activeLabel,
}: {
  workTitle?: string | undefined;
  activeLabel?: string | null | undefined;
} = {}) {
  const [maximized, setMaximized] = useState(false);

  async function onMinimize() {
    await getCurrentWindow().minimize();
  }

  async function onToggleMaximize() {
    const win = getCurrentWindow();
    await win.toggleMaximize();
    setMaximized(await win.isMaximized());
  }

  async function onClose() {
    await getCurrentWindow().close();
  }

  return (
    <header
      data-tauri-drag-region
      className="flex h-10 shrink-0 items-center justify-between border-b border-line bg-bg-subtle pl-3 select-none"
    >
      <div data-tauri-drag-region className="flex min-w-0 items-center gap-2">
        <img
          src={appIcon}
          alt=""
          draggable={false}
          data-tauri-drag-region
          className="pointer-events-none h-5 w-5 shrink-0 rounded-[4px] object-cover"
        />
        <div data-tauri-drag-region className="flex min-w-0 items-baseline gap-2 whitespace-nowrap">
          <span
            data-tauri-drag-region
            className="font-[family-name:var(--font-mark)] text-[18px] leading-none font-semibold tracking-[0.02em] italic text-ink"
          >
            <span className="text-accent">Z</span>
            {zhCN.app.name.slice(1)}
          </span>
          <span className="text-[11px] tracking-[0.18em] text-ink-soft">{zhCN.app.tagline}</span>
          {workTitle && (
            <span data-tauri-drag-region title={activeLabel ? `${workTitle} · ${activeLabel}` : workTitle} className="ml-2 truncate text-[12px] text-ink-soft">
              {workTitle}
              {activeLabel ? ` · ${activeLabel}` : ""}
            </span>
          )}
        </div>
      </div>

      {/* 按钮区：不加 data-tauri-drag-region，点击才不会被拖拽吃掉 */}
      <div className="flex h-full shrink-0">
        <button
          type="button"
          aria-label={t.minimize}
          title={t.minimize}
          onClick={() => void onMinimize()}
          className="flex w-11 items-center justify-center text-ink-soft hover:bg-bg-muted"
        >
          <Minus size={16} strokeWidth={1.5} />
        </button>
        <button
          type="button"
          aria-label={maximized ? t.restore : t.maximize}
          title={maximized ? t.restore : t.maximize}
          onClick={() => void onToggleMaximize()}
          className="flex w-11 items-center justify-center text-ink-soft hover:bg-bg-muted"
        >
          {maximized ? (
            <Copy size={16} strokeWidth={1.5} />
          ) : (
            <Square size={16} strokeWidth={1.5} />
          )}
        </button>
        <button
          type="button"
          aria-label={t.close}
          title={t.close}
          onClick={() => void onClose()}
          className="flex w-11 items-center justify-center text-ink-soft hover:bg-danger hover:text-white"
        >
          <X size={16} strokeWidth={1.5} />
        </button>
      </div>
    </header>
  );
}
