import { useEffect, useState, type ReactNode } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  ArrowLeft,
  ArrowRight,
  ChevronDown,
  Maximize2,
  Minus,
  PanelLeft,
  PanelRight,
  PenLine,
  Search,
  Sparkles,
  Contrast,
  Settings,
  X,
} from "lucide-react";

import { zhCN } from "../i18n/zh-CN";

const t = zhCN.studio;
const tw = zhCN.titlebar;
export type StudioMode = "editor" | "agent";
export function TitleBar({
  menu,
  settings,
  appearance,
  path,
  title,
  mode,
  onModeChange,
  left,
  right,
  onLeft,
  onRight,
  search,
  onBookMenu,
  bookMenuOpen = false,
  back,
  forward,
}: {
  menu: ReactNode;
  settings: () => void;
  appearance: () => void;
  path: string | null;
  title: string | undefined;
  mode: StudioMode;
  onModeChange: (mode: StudioMode) => void;
  left: boolean;
  right: boolean;
  onLeft: () => void;
  onRight: () => void;
  search: () => void;
  onBookMenu?: (() => void) | undefined;
  bookMenuOpen?: boolean;
  back: (() => void) | undefined;
  forward: (() => void) | undefined;
}) {
  const [maximized, setMaximized] = useState(false);
  useEffect(() => {
    if (!("__TAURI_INTERNALS__" in window)) return;
    const sync = () => void getCurrentWindow().isMaximized().then(setMaximized);
    sync();
    window.addEventListener("resize", sync);
    return () => window.removeEventListener("resize", sync);
  }, []);
  return (
    <header className="studio-title studio-title-redesign" data-studio-title="">
      <div className="tb-leading">
        <div className="traffic-lights">
          <button
            aria-label={tw.close}
            title={tw.close}
            onClick={() => void getCurrentWindow().close()}
          >
            <X />
          </button>
          <button
            aria-label={tw.minimize}
            title={tw.minimize}
            onClick={() => void getCurrentWindow().minimize()}
          >
            <Minus />
          </button>
          <button
            aria-label={maximized ? tw.restore : tw.maximize}
            title={maximized ? tw.restore : tw.maximize}
            onClick={() => void getCurrentWindow().toggleMaximize()}
          >
            <Maximize2 />
          </button>
        </div>
        <div className="studio-brand" aria-label={zhCN.app.name}>
          <img className="workbench-icon" src="/icon.png" alt="" />
          <span className="studio-brand-name">{zhCN.app.name}</span>
        </div>
        {menu}
        <button
          className="tb-icon"
          title={t.toggleLeftSidebar}
          aria-label={t.toggleLeftSidebar}
          aria-pressed={left}
          onClick={onLeft}
        >
          <PanelLeft />
        </button>
        <button
          className="tb-path"
          aria-expanded={onBookMenu ? bookMenuOpen : undefined}
          title={path ?? title ?? zhCN.workActions.openFolder}
          onClick={onBookMenu ?? search}
        >
          <span className="tb-path-inner">
            {title ?? zhCN.app.name}
            {path && (
              <>
                {" "}
                / <strong>{path.split("/").at(-1)}</strong>
              </>
            )}
          </span>
          {onBookMenu && <ChevronDown size={12} className="tb-path-chevron" aria-hidden="true" />}
        </button>
        <div className="title-drag" data-tauri-drag-region />
      </div>
      <div role="tablist" aria-label={t.modeSwitchAria} className="mode-switch" data-mode={mode}>
        <button role="tab" aria-selected={mode === "editor"} onClick={() => onModeChange("editor")}>
          <PenLine />
          {t.modeEditor}
        </button>
        <button
          role="tab"
          aria-selected={mode === "agent"}
          onClick={() => onModeChange("agent")}
        >
          <Sparkles />
          {t.modeAgent}
        </button>
      </div>
      <div className="tb-trailing">
        <div className="title-drag" data-tauri-drag-region />
        <button
          className="tb-icon"
          aria-label={t.back}
          title={t.back}
          disabled={!back}
          onClick={back}
        >
          <ArrowLeft />
        </button>
        <button
          className="tb-icon"
          aria-label={t.forward}
          title={t.forward}
          disabled={!forward}
          onClick={forward}
        >
          <ArrowRight />
        </button>
        <button
          className="tb-icon"
          aria-label={t.search}
          title={t.search}
          disabled={!title}
          onClick={search}
        >
          <Search />
        </button>
        <span className="tb-rule" />
        <button
          className="tb-icon"
          title={zhCN.settings.paletteHeading}
          aria-label={zhCN.settings.paletteHeading}
          onClick={appearance}
        >
          <Contrast />
        </button>
        <button
          className="tb-icon"
          title={zhCN.settings.title}
          aria-label={zhCN.settings.title}
          onClick={settings}
        >
          <Settings />
        </button>
        <button
          className="tb-icon"
          title={t.toggleRightSidebar}
          aria-label={t.toggleRightSidebar}
          aria-pressed={right}
          disabled={!title}
          onClick={onRight}
        >
          <PanelRight />
        </button>
      </div>
    </header>
  );
}
