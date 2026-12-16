import { useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Copy, House, Minus, Square, X } from "lucide-react";
import appIcon from "../assets/app-icon.png";
import { zhCN } from "../i18n/zh-CN";

const t = zhCN.titlebar;
const homeMeta = zhCN.workFolders.areas.home;

/**
 * 自绘标题栏。
 *
 * 见 docs/plan/07-界面与视觉.md 第 1 节：高 40px，`data-tauri-drag-region`
 * 铺在空白处，按钮必须是原生 `<button>` 且不参与拖拽 —— 否则点不动。
 */
export function TitleBar({
  workTitle,
  activeLabel,
  homeActive = false,
  onSelectHome,
}: {
  workTitle?: string | undefined;
  activeLabel?: string | null | undefined;
  homeActive?: boolean | undefined;
  onSelectHome?: (() => void) | undefined;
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
      className="grid h-10 shrink-0 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2 border-b border-line bg-bg-subtle pl-3 select-none sm:grid-cols-[minmax(230px,1fr)_minmax(0,auto)_minmax(230px,1fr)]"
    >
      <div data-tauri-drag-region className="flex min-w-0 items-center gap-2.5">
        <div data-tauri-drag-region className="flex shrink-0 items-center gap-2 whitespace-nowrap">
          <img
            src={appIcon}
            alt=""
            draggable={false}
            data-tauri-drag-region
            className="pointer-events-none h-[19px] w-[19px] shrink-0 rounded-[4px] object-cover"
          />
          <span
            data-tauri-drag-region
            className="font-[family-name:var(--font-mark)] text-[17px] leading-none font-semibold tracking-[0.02em] italic text-ink"
          >
            <span className="text-accent">Z</span>
            {zhCN.app.name.slice(1)}
          </span>
          <span aria-hidden="true" data-tauri-drag-region className="text-[10px] leading-none text-ink-faint/60">
            ·
          </span>
          <span data-tauri-drag-region className="text-[11px] leading-none tracking-[0.14em] text-ink-faint">
            {zhCN.app.tagline}
          </span>
        </div>
        {onSelectHome && (
          <>
            <span aria-hidden="true" data-tauri-drag-region className="h-3.5 w-px shrink-0 bg-line" />
            <button
              type="button"
              aria-pressed={homeActive}
              title={`${homeMeta.en} · ${homeMeta.cn}`}
              onClick={onSelectHome}
              className={`inline-flex h-7 shrink-0 items-center gap-1.5 rounded-[6px] border px-2.5 text-[12px] leading-none transition-colors duration-150 focus-visible:outline-offset-[-2px] ${
                homeActive
                  ? "border-line bg-bg text-accent shadow-[0_1px_2px_rgba(108,74,50,0.08)]"
                  : "border-transparent text-ink-soft hover:bg-bg-muted/80 hover:text-ink"
              }`}
            >
              <House size={14} strokeWidth={1.6} aria-hidden="true" className="shrink-0" />
              <span className="font-[family-name:var(--font-serif)] font-medium">{homeMeta.en}</span>
            </button>
          </>
        )}
      </div>

      <div
        data-tauri-drag-region
        className="flex min-w-0 max-w-full items-center justify-self-center whitespace-nowrap"
      >
        {workTitle && (
          <div
            data-tauri-drag-region
            title={activeLabel ? `${workTitle} · ${activeLabel}` : workTitle}
            className="flex min-w-0 items-center gap-1.5"
          >
            <span
              data-tauri-drag-region
              className="max-w-[180px] shrink-0 truncate text-[12.5px] leading-none font-medium text-ink"
            >
              {workTitle}
            </span>
            {activeLabel && (
              <>
                <span
                  aria-hidden="true"
                  data-tauri-drag-region
                  className="shrink-0 text-[11px] leading-none text-ink-faint"
                >
                  ·
                </span>
                <span
                  data-tauri-drag-region
                  className="min-w-0 truncate text-[12px] leading-none text-ink-soft"
                >
                  {activeLabel}
                </span>
              </>
            )}
          </div>
        )}
      </div>

      {/* 按钮区：不加 data-tauri-drag-region，点击才不会被拖拽吃掉 */}
      <div className="flex h-full shrink-0 justify-self-end">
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
