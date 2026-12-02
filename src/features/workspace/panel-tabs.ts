import type { SidebarTab } from "../tree/store";

/** 主区域显示的工作面板分栏；After 始终是编辑界面，不在此列。 */
export type PanelTab = "before" | "forge" | "preference";

/** 判断某个侧栏分栏是否对应一个工作面板（见 docs/plan/07 第 7 节 · T4.0a）。 */
export function isPanelTab(tab: SidebarTab): tab is PanelTab {
  return tab === "before" || tab === "forge" || tab === "preference";
}
