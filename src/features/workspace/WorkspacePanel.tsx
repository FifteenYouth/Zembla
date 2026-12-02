import { Archive, GitBranch, LayoutGrid, SlidersHorizontal } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { zhCN } from "../../i18n/zh-CN";
import type { PanelTab } from "./panel-tabs";

const t = zhCN.workspace;
const panels = t.panels;

const PANEL_ICONS: Record<PanelTab, LucideIcon> = {
  before: Archive,
  forge: LayoutGrid,
  preference: SlidersHorizontal,
};

const PANEL_META: Record<PanelTab, { eyebrow: string; title: string }> = {
  before: { eyebrow: "BEFORE", title: panels.before.title },
  forge: { eyebrow: "FORGE", title: panels.forge.title },
  preference: { eyebrow: "PREFERENCE", title: panels.preference.title },
};

interface WorkspacePanelProps {
  tab: PanelTab;
}

/**
 * 工作面板容器（阶段 4 · T4.0a）。
 *
 * 见 docs/plan/07-界面与视觉.md 第 7 节：切到 Before / Forge / Preference 时，
 * 右侧主区域显示对应工作面板，不显示 Markdown 编辑器；切回作品文件时恢复编辑界面。
 *
 * 本阶段只交付入口、切换与基础容器。面板内部的具体功能随后续任务接入，
 * 因此这里不放任何尚未实现的可用按钮，避免界面出现点了没反应的假入口。
 */
export function WorkspacePanel({ tab }: WorkspacePanelProps) {
  const Icon = PANEL_ICONS[tab];
  const meta = PANEL_META[tab];
  const body = panels[tab];

  return (
    <div
      data-testid="workspace-panel"
      data-panel={tab}
      className="flex min-h-0 flex-1 flex-col overflow-y-auto bg-bg px-8 py-10"
    >
      <div className="mx-auto w-full max-w-[68ch]">
        <div className="flex items-center gap-2 text-[10px] font-semibold tracking-[0.17em] text-ink-faint select-none">
          <Icon size={14} strokeWidth={1.5} />
          <span>{panels.eyebrow}</span>
          <span className="rounded-[4px] bg-bg-subtle px-1.5 py-[1px] text-[10px] font-medium tracking-normal text-ink-soft">
            {panels.badge}
          </span>
        </div>

        <h1 className="mt-3 font-[family-name:var(--font-serif)] text-[26px] leading-snug font-semibold tracking-[0.02em] text-ink">
          {meta.title}
        </h1>
        <p className="mt-2 text-[12.5px] leading-[1.75] text-ink-soft">{body.summary}</p>

        <ul className="mt-7 m-0 list-none space-y-3 p-0">
          {body.items.map((item) => (
            <li
              key={item.title}
              className="rounded-[8px] border border-line bg-bg-subtle px-4 py-3"
            >
              <h2 className="text-[12.5px] font-semibold text-ink">{item.title}</h2>
              <p className="mt-1 text-[12px] leading-[1.75] text-ink-soft">{item.desc}</p>
            </li>
          ))}
        </ul>

        {tab === "preference" && (
          <section
            aria-label={panels.versionTreeTitle}
            className="mt-4 rounded-[8px] border border-dashed border-line px-4 py-5"
          >
            <div className="flex items-center gap-2 text-[12.5px] font-semibold text-ink">
              <GitBranch size={15} strokeWidth={1.5} className="text-ink-faint" />
              <span>{panels.versionTreeTitle}</span>
            </div>
            <p className="mt-1.5 text-[12px] leading-[1.75] text-ink-soft">
              {panels.versionTreeDesc}
            </p>
            <p className="mt-2 text-[11.5px] text-ink-faint">{panels.versionTreeEmpty}</p>
          </section>
        )}

        <p className="mt-8 text-[11.5px] leading-[1.7] text-ink-faint">{panels.footnote}</p>
      </div>
    </div>
  );
}
