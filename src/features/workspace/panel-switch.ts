/**
 * 工作面板切换守卫（阶段 4 · T4.0a）。
 *
 * 面板会顶掉编辑区，编辑器随之卸载，未落盘的内容只能靠切换前的收尾来处置。
 * 为了避免 tree store 反过来依赖编辑器 store，这里放一个由 App 注册的回调：
 * 返回 false 表示「这次不能切」，调用方必须留在原界面并给出提示。
 */
type PanelSwitchGuard = () => Promise<boolean>;

let guard: PanelSwitchGuard | null = null;

export function registerPanelSwitchGuard(next: PanelSwitchGuard | null) {
  guard = next;
}

export async function runPanelSwitchGuard(): Promise<boolean> {
  if (!guard) return true;
  return guard();
}
