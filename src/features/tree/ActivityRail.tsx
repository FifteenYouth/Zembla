import {
  Archive,
  BookOpen,
  LayoutGrid,
  Paperclip,
  Settings2,
  SlidersHorizontal,
} from "lucide-react";
import { useId, useRef, type ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { zhCN } from "../../i18n/zh-CN";
import { SettingsDialog } from "../settings/settings-dialog";
import { useTreeStore, type SidebarTab } from "./store";

const t = zhCN.tree;

const RAIL_ICONS: Record<SidebarTab, LucideIcon> = {
  after: BookOpen,
  before: Archive,
  clips: Paperclip,
  forge: LayoutGrid,
  preference: SlidersHorizontal,
};

const RAIL_ORDER: readonly SidebarTab[] = ["after", "before", "clips", "forge", "preference"];

export function ActivityRail() {
  const activeTab = useTreeStore((s) => s.activeTab);
  const switchTab = useTreeStore((s) => s.switchTab);

  return (
    <ActivityRailView
      selected={activeTab}
      onSelect={(tab) => void switchTab(tab)}
      items={RAIL_ORDER.map((tab) => {
        const Icon = RAIL_ICONS[tab];
        return { id: tab, ...t.tabMeta[tab], icon: <Icon size={20} strokeWidth={1.5} /> };
      })}
    />
  );
}

type RailItem<T extends string> = { id: T; en: string; cn: string; icon: ReactNode };

/** 活动栏保持可见，导航栏可以独立折叠。 */
export function ActivityRailView<T extends string>({
  selected,
  items,
  disabled,
  onSelect,
}: {
  selected: T | null;
  items: readonly RailItem<T>[];
  disabled?: boolean;
  onSelect: (item: T) => void;
}) {
  const settingsId = useId();
  const settingsRef = useRef<HTMLDialogElement>(null);

  return (
    <>
      <nav
        aria-label={t.sidebarTabsLabel}
        className="flex h-full w-[86px] shrink-0 flex-col items-center gap-2.5 border-r border-rail-line bg-rail pt-[19px] pb-[14px]"
      >
        <div className="flex min-h-0 w-full flex-col items-center gap-[5px] overflow-x-hidden overflow-y-auto [scrollbar-width:thin]">
          <div className="mb-[11px] shrink-0 text-[10px] leading-none font-semibold tracking-[0.17em] text-ink-faint select-none">
            {t.railTitle}
          </div>
          {items.map(({ id, en, cn, icon }) => (
            <button
              key={id}
              type="button"
              aria-pressed={id === selected}
              title={`${en} · ${cn}`}
              disabled={disabled}
              onClick={() => onSelect(id)}
              className={`relative flex min-h-[67px] w-[66px] shrink-0 flex-col items-center justify-center gap-[6px] rounded-[9px] border-0 text-[11px] transition-colors duration-150 focus-visible:outline-offset-[-2px] ${
                id === selected
                  ? "bg-bg text-accent shadow-[0_1px_3px_rgba(108,74,50,0.07)] before:absolute before:top-1/2 before:-left-[6px] before:h-[31px] before:w-[3px] before:-translate-y-1/2 before:rounded-r-[3px] before:bg-accent"
                  : "text-ink-soft hover:bg-bg-muted/70 hover:text-ink"
              }`}
            >
              <span aria-hidden="true" className="shrink-0">
                {icon}
              </span>
              <span className="font-[family-name:var(--font-serif)] text-[11px] font-medium">
                {en}
              </span>
            </button>
          ))}
          <div className="my-[9px] h-px w-[36px] shrink-0 bg-rail-line" aria-hidden="true" />
        </div>
        <button
          type="button"
          title={zhCN.settings.title}
          aria-label={zhCN.settings.title}
          aria-haspopup="dialog"
          aria-controls={settingsId}
          onClick={() => settingsRef.current?.showModal()}
          className="mt-auto flex h-[42px] w-[42px] shrink-0 items-center justify-center rounded-[8px] text-ink-soft hover:bg-bg-muted/70 hover:text-ink"
        >
          <Settings2 size={19} strokeWidth={1.5} aria-hidden="true" />
        </button>
      </nav>
      <SettingsDialog id={settingsId} dialogRef={settingsRef} />
    </>
  );
}
