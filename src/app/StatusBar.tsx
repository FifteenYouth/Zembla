import { zhCN } from "../i18n/zh-CN";

const t = zhCN.statusbar;

/** 底部状态栏，高 26px。 */
export function StatusBar({
  workTitle,
  selectedPath,
}: {
  workTitle?: string | undefined;
  selectedPath?: string | null | undefined;
}) {
  return (
    <footer className="flex h-[26px] shrink-0 items-center justify-between border-t border-line bg-bg-subtle px-3 text-[11px] text-ink-faint tabular-nums">
      <span className="truncate">
        {workTitle ?? t.noWork}
        {selectedPath ? ` · ${selectedPath}` : ""}
      </span>
      <span className="shrink-0">{t.ready}</span>
    </footer>
  );
}
