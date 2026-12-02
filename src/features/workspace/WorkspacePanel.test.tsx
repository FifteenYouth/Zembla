import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

vi.mock("../../ipc/client", () => ({
  listWorkTree: vi.fn(),
  previewTreeImpact: vi.fn(),
  createTreeNode: vi.fn(),
  renameTreeNode: vi.fn(),
  deleteTreeNode: vi.fn(),
  reorderTreeNodes: vi.fn(),
  moveTreeNode: vi.fn(),
  updateHierarchyLevels: vi.fn(),
  executeInsertLevel: vi.fn(),
  executeRemoveLevel: vi.fn(),
  previewInsertLevel: vi.fn(),
  previewRemoveLevel: vi.fn(),
}));

import { zhCN } from "../../i18n/zh-CN";
import { useTreeStore } from "../tree/store";
import { registerPanelSwitchGuard } from "./panel-switch";
import { isPanelTab } from "./panel-tabs";
import { WorkspacePanel } from "./WorkspacePanel";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  useTreeStore.getState().clearTree();
  useTreeStore.getState().setActiveTab("after");
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  registerPanelSwitchGuard(null);
  await act(async () => {
    root.unmount();
    await Promise.resolve();
  });
  container.remove();
});

describe("工作面板（T4.0a）", () => {
  it("把 Before / Forge / Preference 认作工作面板，After 与 Clips 不是", () => {
    expect(isPanelTab("before")).toBe(true);
    expect(isPanelTab("forge")).toBe(true);
    expect(isPanelTab("preference")).toBe(true);
    expect(isPanelTab("after")).toBe(false);
    expect(isPanelTab("clips")).toBe(false);
  });

  it("切到工作面板时先过守卫，守卫拒绝就留在原界面并给出提示", async () => {
    const guard = vi.fn().mockResolvedValue(false);
    registerPanelSwitchGuard(guard);

    await act(async () => {
      await useTreeStore.getState().switchTab("before");
    });

    expect(guard).toHaveBeenCalledTimes(1);
    expect(useTreeStore.getState().activeTab).toBe("after");
    expect(useTreeStore.getState().notice).toBe(zhCN.workspace.panelSwitchBlocked);
  });

  it("守卫放行后切到工作面板，并清掉上一次的「面板隐藏」状态", async () => {
    registerPanelSwitchGuard(vi.fn().mockResolvedValue(true));
    useTreeStore.setState({ panelHidden: true });

    await act(async () => {
      await useTreeStore.getState().switchTab("forge");
    });

    expect(useTreeStore.getState().activeTab).toBe("forge");
    expect(useTreeStore.getState().panelHidden).toBe(false);
  });

  it("面板被选中文件藏起来后，再点同一分栏能把它叫回来", async () => {
    const guard = vi.fn().mockResolvedValue(true);
    registerPanelSwitchGuard(guard);
    useTreeStore.setState({ activeTab: "forge", panelHidden: true });

    await act(async () => {
      await useTreeStore.getState().switchTab("forge");
    });

    expect(guard).toHaveBeenCalledTimes(1);
    expect(useTreeStore.getState().panelHidden).toBe(false);
    expect(useTreeStore.getState().activeTab).toBe("forge");
  });

  it("切到 Clips 这类非面板分栏不触发守卫", async () => {
    const guard = vi.fn().mockResolvedValue(false);
    registerPanelSwitchGuard(guard);

    await act(async () => {
      await useTreeStore.getState().switchTab("clips");
    });

    expect(guard).not.toHaveBeenCalled();
    expect(useTreeStore.getState().activeTab).toBe("clips");
  });

  it("在工作面板下选中文件后，主区域应回到编辑界面", () => {
    useTreeStore.getState().setActiveTab("before");
    expect(useTreeStore.getState().panelHidden).toBe(false);

    useTreeStore.getState().selectResourceNode({
      id: "entry-1",
      label: "林晚",
      path: "设定/人物/林晚.md",
      is_dir: false,
      file_count: 0,
      status: null,
      children: [],
    });

    expect(useTreeStore.getState().panelHidden).toBe(true);
    expect(useTreeStore.getState().selectedPath).toBe("设定/人物/林晚.md");
  });

  it("渲染三种工作面板，且不出现尚未实现的可用按钮", async () => {
    for (const tab of ["before", "forge", "preference"] as const) {
      await act(async () => {
        root.render(<WorkspacePanel tab={tab} />);
        await Promise.resolve();
      });

      const panel = container.querySelector('[data-testid="workspace-panel"]');
      expect(panel).not.toBeNull();
      expect(panel?.getAttribute("data-panel")).toBe(tab);
      expect(container.textContent).toContain(zhCN.workspace.panels.badge);
      expect(container.querySelectorAll("button")).toHaveLength(0);
    }
  });

  it("Preference 面板为版本树留出位置，并说明数据尚未接入", async () => {
    await act(async () => {
      root.render(<WorkspacePanel tab="preference" />);
      await Promise.resolve();
    });

    expect(container.textContent).toContain(zhCN.workspace.panels.versionTreeTitle);
    expect(container.textContent).toContain(zhCN.workspace.panels.versionTreeEmpty);
  });
});
