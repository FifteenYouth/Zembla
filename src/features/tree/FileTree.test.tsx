import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkTree } from "../../ipc/client";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const ipcMocks = vi.hoisted(() => ({
  listWorkTree: vi.fn(),
  previewTreeImpact: vi.fn(),
  createTreeNode: vi.fn(),
  renameTreeNode: vi.fn(),
  deleteTreeNode: vi.fn(),
  reorderTreeNodes: vi.fn(),
}));

vi.mock(import("../../ipc/client"), async (importOriginal) => ({
  ...(await importOriginal()),
  getAgentSettings: () =>
    Promise.resolve([
      {
        settings: {
          id: "legacy",
          name: "DeepSeek",
          provider: "deep_seek",
          base_url: "",
          model: "deepseek-flash",
          extra_models: [],
          advanced: {
            temperature: null,
            max_output_tokens: null,
            timeout_seconds: 90,
            supports_vision: false,
          },
        },
        endpoint: "https://api.deepseek.com/chat/completions",
        has_key: false,
        key_required: true,
      },
    ]),
  listWorkTree: ipcMocks.listWorkTree,
  previewTreeImpact: ipcMocks.previewTreeImpact,
  createTreeNode: ipcMocks.createTreeNode,
  renameTreeNode: ipcMocks.renameTreeNode,
  deleteTreeNode: ipcMocks.deleteTreeNode,
  reorderTreeNodes: ipcMocks.reorderTreeNodes,
}));

import { FileTree } from "./FileTree";
import { useTreeStore } from "./store";

function makeSampleTree(): WorkTree {
  return {
    work_title: "雨城",
    levels: [
      { key: "volume", name: "部", numbering: "global", style: "chinese" },
      { key: "chapter", name: "章", numbering: "global", style: "chinese" },
    ],
    outline_root: {
      id: "root-id",
      label: "全书",
      title: "雨城",
      kind: "root",
      depth: 0,
      outline_path: "大纲/_大纲.md",
      manuscript_path: null,
      status: "revising",
      chapter_count: 3,
      children: [
        {
          id: "part-1",
          label: "第一部 初入雨城",
          title: "初入雨城",
          kind: "container",
          depth: 1,
          outline_path: "大纲/01-初入雨城/_大纲.md",
          manuscript_path: null,
          status: "revising",
          chapter_count: 3,
          children: [
            {
              id: "ch-1",
              label: "第一章 抵达",
              title: "抵达",
              kind: "chapter",
              depth: 2,
              outline_path: "大纲/01-初入雨城/01-抵达.md",
              manuscript_path: "正文/01-初入雨城/01-抵达.md",
              status: "done",
              chapter_count: 1,
              children: [],
            },
            {
              id: "ch-2",
              label: "第二章 雨夜",
              title: "雨夜",
              kind: "chapter",
              depth: 2,
              outline_path: "大纲/01-初入雨城/02-雨夜.md",
              manuscript_path: "正文/01-初入雨城/02-雨夜.md",
              status: "revising",
              chapter_count: 1,
              children: [],
            },
            {
              id: "ch-3",
              label: "第三章 停电",
              title: "停电",
              kind: "chapter",
              depth: 2,
              outline_path: "大纲/01-初入雨城/03-停电.md",
              manuscript_path: null,
              status: "draft",
              chapter_count: 1,
              children: [],
            },
          ],
        },
      ],
    },
    groups: [
      {
        id: "entries",
        label: "设定",
        file_count: 1,
        items: [
          {
            id: "dir:entries/人物",
            label: "人物",
            path: null,
            is_dir: true,
            file_count: 1,
            status: null,
            children: [
              {
                id: "entry-1",
                label: "林晚",
                path: "设定/人物/林晚.md",
                is_dir: false,
                file_count: 0,
                status: null,
                children: [],
              },
            ],
          },
        ],
      },
      {
        id: "materials",
        label: "资料",
        file_count: 1,
        items: [
          {
            id: "mat-1",
            label: "雨夜偶遇",
            path: "资料/灵感/01-雨夜偶遇.md",
            is_dir: false,
            file_count: 0,
            status: null,
            children: [],
          },
        ],
      },
      {
        id: "guides",
        label: "指南",
        file_count: 1,
        items: [
          {
            id: "guide-1",
            label: "克制的文风",
            path: "指南/克制的文风/SKILL.md",
            is_dir: false,
            file_count: 0,
            status: null,
            children: [],
          },
        ],
      },
      {
        id: "workbench",
        label: "工作台",
        file_count: 1,
        items: [
          {
            id: "board-1",
            label: "人物关系",
            path: "工作台/人物关系.board.json",
            is_dir: false,
            file_count: 0,
            status: null,
            children: [],
          },
        ],
      },
    ],
  };
}

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.clearAllMocks();
  useTreeStore.getState().clearTree();
  useTreeStore.getState().setActiveTab("after");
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

describe("FileTree (T2.3 & T2.4)", () => {
  it("groups outline/manuscript under After, entries under Before, materials under Clips, and guides/workbench under Forge", async () => {
    useTreeStore.getState().setTree(makeSampleTree());

    await act(async () => {
      root.render(<FileTree />);
      await Promise.resolve();
    });

    const text = container.textContent ?? "";
    expect(text).toContain("After");
    expect(text).toContain("Before");
    expect(text).toContain("Forge");
    expect(text).toContain("大纲");
    expect(text).toContain("正文");
    expect(text).toContain("全书");
    expect(text).toContain("第一章 抵达");
    expect(text).not.toContain("设定");
    expect(text).not.toContain("指南");

    const doneDot = container.querySelector('[data-status="done"]');
    const revDot = container.querySelector('[data-status="revising"]');
    const draftDot = container.querySelector('[data-status="draft"]');
    expect(doneDot?.className).toContain("bg-ok");
    expect(revDot?.className).toContain("bg-accent");
    expect(draftDot?.className).toContain("bg-ink-faint");

    const outlineSection = container.querySelector('section[aria-label="大纲"]');
    const outlineCh2 = Array.from(outlineSection?.querySelectorAll("button") ?? []).find(
      (b) => b.textContent?.trim() === "第二章 雨夜",
    );
    await act(async () => {
      outlineCh2?.click();
      await Promise.resolve();
    });
    expect(useTreeStore.getState().selectedTarget).toBe("outline");
    expect(useTreeStore.getState().selectedPath).toBe("大纲/01-初入雨城/02-雨夜.md");
    expect(outlineCh2?.closest("div")?.className).toContain("bg-accent-soft");

    const manuscriptSection = container.querySelector('section[aria-label="正文"]');
    const manuscriptCh2 = Array.from(manuscriptSection?.querySelectorAll("button") ?? []).find(
      (b) => b.textContent?.trim() === "第二章 雨夜",
    );
    await act(async () => {
      manuscriptCh2?.click();
      await Promise.resolve();
    });
    expect(useTreeStore.getState().selectedTarget).toBe("manuscript");
    expect(useTreeStore.getState().selectedPath).toBe("正文/01-初入雨城/02-雨夜.md");

    // 活动栏切换：Before 只看设定，资料与灵感移到 Clips。
    const beforeTab = container.querySelector<HTMLButtonElement>('button[title^="Before"]');
    await act(async () => {
      beforeTab?.click();
      await Promise.resolve();
    });
    expect(useTreeStore.getState().activeTab).toBe("before");
    expect(container.textContent).toContain("设定");
    expect(container.querySelector('section[aria-label="资料"]')).toBeNull();

    const peopleBtn = Array.from(container.querySelectorAll("button")).find(
      (b) => b.textContent?.trim() === "人物",
    );
    await act(async () => {
      peopleBtn?.click();
      await Promise.resolve();
    });
    const linWanBtn = Array.from(container.querySelectorAll("button")).find(
      (b) => b.textContent?.trim() === "林晚",
    );
    await act(async () => {
      linWanBtn?.click();
      await Promise.resolve();
    });
    expect(useTreeStore.getState().selectedTarget).toBe("file");
    expect(useTreeStore.getState().selectedPath).toBe("设定/人物/林晚.md");

    const clipsTab = container.querySelector<HTMLButtonElement>('button[title^="Clips"]');
    await act(async () => {
      clipsTab?.click();
      await Promise.resolve();
    });
    expect(useTreeStore.getState().activeTab).toBe("clips");
    expect(container.querySelector('section[aria-label="资料"]')).not.toBeNull();
    expect(container.textContent).toContain("雨夜偶遇");
    expect(container.querySelector('section[aria-label="设定"]')).toBeNull();

    const forgeTab = container.querySelector<HTMLButtonElement>('button[title^="Forge"]');
    await act(async () => {
      forgeTab?.click();
      await Promise.resolve();
    });
    expect(useTreeStore.getState().activeTab).toBe("forge");
    expect(container.textContent).toContain("指南");
    expect(container.textContent).toContain("工作台");
  });

  it("supports create, rename with affected link preview, reorder, and delete confirmation (T2.4)", async () => {
    const initialTree = makeSampleTree();
    useTreeStore.getState().setTree(initialTree);

    ipcMocks.createTreeNode.mockResolvedValue({
      tree: initialTree,
      target_path: "大纲/02-第二部/_大纲.md",
      path_length_warning: false,
    });
    ipcMocks.previewTreeImpact.mockResolvedValue({
      affected_links: [{ path: "正文/01-初入雨城/01-抵达.md", match_count: 2 }],
      delete_targets: ["大纲/01-初入雨城/02-雨夜.md", "正文/01-初入雨城/02-雨夜.md"],
    });
    ipcMocks.renameTreeNode.mockResolvedValue({
      tree: initialTree,
      target_path: "大纲/01-初入雨城/02-暴雨夜.md",
      path_length_warning: false,
    });
    ipcMocks.deleteTreeNode.mockResolvedValue(initialTree);
    ipcMocks.reorderTreeNodes.mockResolvedValue(initialTree);

    await act(async () => {
      root.render(<FileTree />);
      await Promise.resolve();
    });

    // 1. 点击「大纲」分组的 + 新建按钮并提交
    const addOutlineBtn = container.querySelector<HTMLButtonElement>(
      'button[aria-label="新建大纲"]',
    );
    await act(async () => {
      addOutlineBtn?.click();
      await Promise.resolve();
    });
    const input = container.querySelector<HTMLInputElement>("#tree-node-name");
    expect(input).toBeTruthy();
    await act(async () => {
      if (input) {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
          input,
          "第二部",
        );
        input.dispatchEvent(new Event("input", { bubbles: true }));
      }
      await Promise.resolve();
    });
    const submitBtn = container.querySelector<HTMLButtonElement>(
      'div[role="dialog"] button[type="submit"]',
    );
    await act(async () => {
      submitBtn?.click();
      await Promise.resolve();
    });
    expect(ipcMocks.createTreeNode).toHaveBeenCalledWith(null, "outline", "第二部");

    // 2. 右键「第二章 雨夜」打开菜单，点击「上移」触发重编号排序
    const manuscriptSection = container.querySelector('section[aria-label="正文"]');
    const ch2Btn = Array.from(manuscriptSection?.querySelectorAll("button") ?? []).find(
      (b) => b.textContent?.trim() === "第二章 雨夜",
    );
    await act(async () => {
      ch2Btn
        ?.closest("div")
        ?.dispatchEvent(
          new MouseEvent("contextmenu", { bubbles: true, clientX: 40, clientY: 120 }),
        );
      await Promise.resolve();
    });
    const moveUpItem = Array.from(container.querySelectorAll('div[role="menu"] button')).find((b) =>
      b.textContent?.includes("上移"),
    ) as HTMLButtonElement | undefined;
    expect(moveUpItem).toBeTruthy();
    await act(async () => {
      moveUpItem?.click();
      await Promise.resolve();
    });
    expect(ipcMocks.reorderTreeNodes).toHaveBeenCalledWith("大纲/01-初入雨城/_大纲.md", [
      "大纲/01-初入雨城/02-雨夜.md",
      "大纲/01-初入雨城/01-抵达.md",
      "大纲/01-初入雨城/03-停电.md",
    ]);

    // 3. 右键「第二章 雨夜」点击「改名」，检查是否列出受影响的 [[链接]] 文件
    await act(async () => {
      ch2Btn
        ?.closest("div")
        ?.dispatchEvent(
          new MouseEvent("contextmenu", { bubbles: true, clientX: 40, clientY: 120 }),
        );
      await Promise.resolve();
    });
    const renameItem = Array.from(container.querySelectorAll('div[role="menu"] button')).find((b) =>
      b.textContent?.includes("改名"),
    ) as HTMLButtonElement | undefined;
    await act(async () => {
      renameItem?.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(ipcMocks.previewTreeImpact).toHaveBeenCalledWith("大纲/01-初入雨城/02-雨夜.md");
    expect(container.textContent).toContain("将更新 1 个文件中的 2 处 [[链接]]：");
    expect(container.textContent).toContain("正文/01-初入雨城/01-抵达.md（2）");

    const cancelBtn = Array.from(container.querySelectorAll('div[role="dialog"] button')).find(
      (b) => b.textContent?.trim() === "取消",
    ) as HTMLButtonElement | undefined;
    await act(async () => {
      cancelBtn?.click();
      await Promise.resolve();
    });

    // 4. 右键「第二章 雨夜」点击「删除」，确认框列出大纲+正文两个待删除文件并执行删除
    await act(async () => {
      ch2Btn
        ?.closest("div")
        ?.dispatchEvent(
          new MouseEvent("contextmenu", { bubbles: true, clientX: 40, clientY: 120 }),
        );
      await Promise.resolve();
    });
    const deleteItem = Array.from(container.querySelectorAll('div[role="menu"] button')).find((b) =>
      b.textContent?.includes("删除"),
    ) as HTMLButtonElement | undefined;
    await act(async () => {
      deleteItem?.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(container.textContent).toContain("大纲/01-初入雨城/02-雨夜.md");
    expect(container.textContent).toContain("正文/01-初入雨城/02-雨夜.md");
    const confirmDelete = container.querySelector<HTMLButtonElement>(
      'div[role="dialog"] button[type="submit"]',
    );
    await act(async () => {
      confirmDelete?.click();
      await Promise.resolve();
    });
    expect(ipcMocks.deleteTreeNode).toHaveBeenCalledWith("大纲/01-初入雨城/02-雨夜.md");
  });

  it("expands and renders a 60-chapter work cleanly", async () => {
    const chapters = Array.from({ length: 60 }, (_, idx) => {
      const n = idx + 1;
      return {
        id: `ch-${n}`,
        label: `第${n}章 章节${n}`,
        title: `章节${n}`,
        kind: "chapter" as const,
        depth: 2,
        outline_path: `大纲/01-正篇/${String(n).padStart(2, "0")}-章节${n}.md`,
        manuscript_path: `正文/01-正篇/${String(n).padStart(2, "0")}-章节${n}.md`,
        status: "draft" as const,
        chapter_count: 1,
        children: [],
      };
    });

    const sixtyTree: WorkTree = {
      work_title: "长篇六十章",
      levels: [
        { key: "volume", name: "部", numbering: "global", style: "chinese" },
        { key: "chapter", name: "章", numbering: "global", style: "chinese" },
      ],
      outline_root: {
        id: "root-60",
        label: "全书",
        title: "全书",
        kind: "root",
        depth: 0,
        outline_path: "大纲/_大纲.md",
        manuscript_path: null,
        status: "draft",
        chapter_count: 60,
        children: [
          {
            id: "part-60",
            label: "第一部 正篇",
            title: "正篇",
            kind: "container",
            depth: 1,
            outline_path: "大纲/01-正篇/_大纲.md",
            manuscript_path: null,
            status: "draft",
            chapter_count: 60,
            children: chapters,
          },
        ],
      },
      groups: [],
    };

    useTreeStore.getState().setTree(sixtyTree);
    await act(async () => {
      root.render(<FileTree />);
      await Promise.resolve();
    });

    expect(container.textContent).toContain("第60章 章节60");
    expect(container.querySelectorAll('[role="treeitem"]').length).toBe(123);
  });
});
