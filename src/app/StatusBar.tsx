import { zhCN } from "../i18n/zh-CN";

const t = zhCN.statusbar;

/** 底部状态栏，高 26px。见 docs/plan/07-界面与视觉.md 第 4 节。 */
export function StatusBar() {
  return (
    <footer className="flex h-[26px] shrink-0 items-center justify-between border-t border-line bg-bg-subtle px-3 text-[11px] text-ink-faint">
      <span>{t.noWork}</span>
      <span>{t.ready}</span>
    </footer>
  );
}
