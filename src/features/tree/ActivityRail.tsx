import { Archive, BookOpen, LayoutGrid, Paperclip, Settings2, SlidersHorizontal } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { zhCN } from "../../i18n/zh-CN";
import { useTreeStore, type SidebarTab } from "./store";

const t = zhCN.tree;

/**
 * 活动栏（左侧窄轨）。
 *
 * 见 docs/plan/07-界面与视觉.md 第 4 节：宽 86px，只放「工作区域」切换，
 * 图标在上（20px）、英文名在下（衬线 11px），选中项左侧 3px 赤陶竖条。
 * 中文副标题放在 title 里，避免窄轨里两行字挤在一起。
 *
 * 活动栏不参与折叠：折叠只收起右边的导航栏，切换入口始终在。
 *
 * 文案刻意保持英文（After / Before / Clips / Forge / Preference），这是作品里给作者自己看的
 * 工作区域名，和界面其他中文文案分开，见 i18n 的 tabs / tabMeta。
 */

const RAIL_ICONS: Record<SidebarTab, LucideIcon> = {
  after: BookOpen,
  before: Archive,
  clips: Paperclip,
  forge: LayoutGrid,
  preference: SlidersHorizontal,
};

const RAIL_ORDER: readonly SidebarTab[] = [
  "after",
  "before",
  "clips",
  "forge",
  "preference",
];

export function ActivityRail() {
  const activeTab = useTreeStore((s) => s.activeTab);
  const setActiveTab = useTreeStore((s) => s.setActiveTab);

  return (
    <nav
      aria-label={t.sidebarTabsLabel}
      className="flex h-full w-[86px] shrink-0 flex-col items-center gap-[5px] border-r border-rail-line bg-rail px-[9px] pt-[19px] pb-[14px]"
    >
      <div className="mb-[11px] text-[10px] leading-none font-semibold tracking-[0.17em] text-ink-faint select-none">
        SPACE
      </div>

      {RAIL_ORDER.map((tab) => {
        const Icon = RAIL_ICONS[tab];
        const active = activeTab === tab;
        const meta = t.tabMeta[tab];
        return (
          <button
            key={tab}
            type="button"
            aria-pressed={active}
            title={`${meta.en} · ${meta.cn}`}
            onClick={() => setActiveTab(tab)}
            className={`relative flex min-h-[67px] w-[66px] flex-col items-center justify-center gap-[6px] rounded-[9px] border-0 text-[11px] transition-colors duration-150 ${
              active
                ? "bg-bg text-accent shadow-[0_1px_3px_rgba(108,74,50,0.07)] before:absolute before:top-1/2 before:-left-[9px] before:h-[31px] before:w-[3px] before:-translate-y-1/2 before:rounded-r-[3px] before:bg-accent"
                : "text-ink-soft hover:bg-bg-muted/70 hover:text-ink"
            }`}
          >
            <Icon size={20} strokeWidth={1.5} className="shrink-0" />
            <span className="font-[family-name:var(--font-serif)] text-[11px] font-medium">
              {meta.en}
            </span>
          </button>
        );
      })}

      <div className="my-[9px] h-px w-[36px] shrink-0 bg-rail-line" aria-hidden="true" />
      <div className="flex-1" />

      {/* 设置入口要等设置页接入，先留位置并明确禁用，避免点了没反应。 */}
      <button
        type="button"
        disabled
        aria-disabled="true"
        title="设置（阶段 4 接入）"
        aria-label="设置（阶段 4 接入）"
        className="flex h-[42px] w-[42px] items-center justify-center rounded-[8px] text-ink-soft opacity-60 disabled:cursor-default"
      >
        <Settings2 size={19} strokeWidth={1.5} />
      </button>
    </nav>
  );
}
