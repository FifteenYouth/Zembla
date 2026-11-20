import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkTree } from "../../ipc/client";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const ipcMocks = vi.hoisted(() => ({
  updateHierarchyLevels: vi.fn(),
  previewInsertLevel: vi.fn(),
  executeInsertLevel: vi.fn(),
  previewRemoveLevel: vi.fn(),
  executeRemoveLevel: vi.fn(),
  moveTreeNode: vi.fn(),
  createTreeNode: vi.fn(),
  renameTreeNode: vi.fn(),
  deleteTreeNode: vi.fn(),
  listWorkTree: vi.fn(),
}));

vi.mock("../../ipc/client", () => ({
  updateHierarchyLevels: ipcMocks.updateHierarchyLevels,
  previewInsertLevel: ipcMocks.previewInsertLevel,
  executeInsertLevel: ipcMocks.executeInsertLevel,
  previewRemoveLevel: ipcMocks.previewRemoveLevel,
  executeRemoveLevel: ipcMocks.executeRemoveLevel,
  moveTreeNode: ipcMocks.moveTreeNode,
  createTreeNode: ipcMocks.createTreeNode,
  renameTreeNode: ipcMocks.renameTreeNode,
  deleteTreeNode: ipcMocks.deleteTreeNode,
  listWorkTree: ipcMocks.listWorkTree,
}));

import { PreferencePanel } from "./PreferencePanel";
import { useTreeStore } from "../tree/store";

function makeTree(levels = [
  { key: "volume", name: "卷", numbering: "global", style: "chinese" },
  { key: "chapter", name: "章", numbering: "global", style: "chinese" },
]): WorkTree {
  return {
    work_title: "测试作品",
    levels,
    outline_root: {
      id: "root-id",
      label: "全书",
      title: "测试作品",
      kind: "root",
      depth: 0,
      outline_path: "大纲/_大纲.md",
      manuscript_path: null,
      status: "revising",
      chapter_count: 2,
      children: [
        {
          id: "vol-1",
          label: "第一卷 序曲",
          title: "序曲",
          kind: "container",
          depth: 1,
          outline_path: "大纲/01-序曲/_大纲.md",
          manuscript_path: null,
          status: "revising",
          chapter_count: 2,
          children: [
            {
              id: "ch-1",
              label: "第一章 启程",
              title: "启程",
              kind: "chapter",
              depth: 2,
              outline_path: "大纲/01-序曲/01-启程.md",
              manuscript_path: "正文/01-序曲/01-启程.md",
              status: "done",
              chapter_count: 1,
              children: [],
            },
            {
              id: "ch-2",
              label: "第二章 迷失",
              title: "迷失",
              kind: "chapter",
              depth: 2,
              outline_path: "大纲/01-序曲/02-迷失.md",
              manuscript_path: "正文/01-序曲/02-迷失.md",
              status: "draft",
              chapter_count: 1,
              children: [],
            },
          ],
        },
      ],
    },
    groups: [],
  };
}

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.clearAllMocks();
  useTreeStore.getState().clearTree();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
    await Promise.resolve();
  });
  container.remove();
});

describe("PreferencePanel", () => {
  it("空白层级时显示提示并可应用模板", async () => {
    const emptyTree = makeTree([]);
    useTreeStore.getState().setTree(emptyTree);

    ipcMocks.updateHierarchyLevels.mockResolvedValue(makeTree());

    await act(async () => {
      root.render(<PreferencePanel />);
      await Promise.resolve();
    });

    expect(container.textContent).toContain("还没有设置作品层级");
    expect(container.textContent).toContain("卷 → 幕 → 章");

    const templateBtn = Array.from(container.querySelectorAll("button")).find(
      (b) => b.textContent?.trim() === "卷 → 幕 → 章",
    );
    expect(templateBtn).toBeDefined();

    await act(async () => {
      templateBtn?.click();
      await Promise.resolve();
    });

    expect(ipcMocks.updateHierarchyLevels).toHaveBeenCalledWith(
      expect.arrayContaining([
        expect.objectContaining({ key: "volume" }),
        expect.objectContaining({ key: "act" }),
        expect.objectContaining({ key: "chapter" }),
      ]),
    );
  });

  it("已配置层级时显示层级标签与作品结构节点", async () => {
    const tree = makeTree();
    useTreeStore.getState().setTree(tree);

    await act(async () => {
      root.render(<PreferencePanel />);
      await Promise.resolve();
    });

    expect(container.textContent).toContain("全书层级");
    expect(container.textContent).toContain("作品结构");
    expect(container.textContent).toContain("第一卷 序曲");
    expect(container.textContent).toContain("第一章 启程");
    expect(container.textContent).toContain("第二章 迷失");
  });

  it("点击插入下一级可弹出预览弹窗", async () => {
    const tree = makeTree();
    useTreeStore.getState().setTree(tree);

    ipcMocks.previewInsertLevel.mockResolvedValue({
      old_levels: tree.levels,
      new_levels: [
        { key: "volume", name: "卷", numbering: "global", style: "chinese", extra: {} },
        { key: "act", name: "幕", numbering: "local", style: "chinese", extra: {} },
        { key: "chapter", name: "章", numbering: "global", style: "chinese", extra: {} },
      ],
      affected_volumes: ["01-序曲"],
      moved_chapters_count: 2,
      warnings: [],
    });

    await act(async () => {
      root.render(<PreferencePanel />);
      await Promise.resolve();
    });

    const insertBtn = Array.from(container.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("插入下一级"),
    );
    expect(insertBtn).toBeDefined();

    await act(async () => {
      insertBtn?.click();
      await Promise.resolve();
    });

    expect(ipcMocks.previewInsertLevel).toHaveBeenCalled();
    expect(container.textContent).toContain("插入全书层级预览");
    expect(container.textContent).toContain("01-序曲");
    expect(container.textContent).toContain("2 章");
  });

  it("点击重命名节点能弹出修改输入框并提交", async () => {
    const tree = makeTree();
    useTreeStore.getState().setTree(tree);
    ipcMocks.renameTreeNode.mockResolvedValue(tree);

    await act(async () => {
      root.render(<PreferencePanel />);
      await Promise.resolve();
    });

    const renameBtn = Array.from(container.querySelectorAll("button")).find((b) =>
      b.getAttribute("title")?.includes("改名"),
    );
    expect(renameBtn).toBeDefined();

    await act(async () => {
      renameBtn?.click();
      await Promise.resolve();
    });

    expect(container.textContent).toContain("保存改名");

    const submitBtn = Array.from(container.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("保存改名"),
    );
    await act(async () => {
      submitBtn?.click();
      await Promise.resolve();
    });

    expect(ipcMocks.renameTreeNode).toHaveBeenCalled();
  });

  it("点击删除节点弹出确认并支持提交", async () => {
    const tree = makeTree();
    useTreeStore.getState().setTree(tree);
    ipcMocks.deleteTreeNode.mockResolvedValue(tree);

    await act(async () => {
      root.render(<PreferencePanel />);
      await Promise.resolve();
    });

    const deleteBtn = Array.from(container.querySelectorAll("button")).find((b) =>
      b.getAttribute("title")?.includes("删除"),
    );
    expect(deleteBtn).toBeDefined();

    await act(async () => {
      deleteBtn?.click();
      await Promise.resolve();
    });

    expect(container.textContent).toContain("删除结构节点");

    const confirmBtn = Array.from(container.querySelectorAll("button")).find(
      (b) =>
        b.textContent?.includes("移入回收站") ||
        b.textContent?.includes("确认删除"),
    );
    expect(confirmBtn).toBeDefined();

    await act(async () => {
      confirmBtn?.click();
      await Promise.resolve();
    });

    expect(ipcMocks.deleteTreeNode).toHaveBeenCalled();
  });
});
