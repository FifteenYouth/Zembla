import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { WorkTree } from "../../ipc/client";
import { FileTree } from "./FileTree";
import { useTreeStore } from "./store";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

function makeSampleTree(): WorkTree {
  return {
    work_title: "雨城",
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

describe("FileTree (T2.3)", () => {
  it("groups outline/manuscript under After, entries/materials under Before, and guides/workbench under Forge", async () => {
    useTreeStore.getState().setTree(makeSampleTree());

    await act(async () => {
      root.render(<FileTree />);
      await Promise.resolve();
    });

    // After 页签默认激活，内含独立的「大纲」与「正文」两个分组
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

    // 校验状态圆点颜色令牌
    const doneDot = container.querySelector('[data-status="done"]');
    const revDot = container.querySelector('[data-status="revising"]');
    const draftDot = container.querySelector('[data-status="draft"]');
    expect(doneDot?.className).toContain("bg-ok");
    expect(revDot?.className).toContain("bg-accent");
    expect(draftDot?.className).toContain("bg-ink-faint");

    // 在「大纲」区块点击「第二章 雨夜」，选中大纲文件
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

    // 在「正文」区块点击「第二章 雨夜」，选中正文文件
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

    // 切换到 Before：仅显示「设定」和「资料」
    const beforeTab = container.querySelector<HTMLButtonElement>(
      'button[role="tab"]:nth-of-type(2)',
    );
    await act(async () => {
      beforeTab?.click();
      await Promise.resolve();
    });
    expect(useTreeStore.getState().activeTab).toBe("before");
    expect(container.textContent).toContain("设定");
    expect(container.textContent).toContain("资料");
    expect(container.textContent).not.toContain("正文");
    expect(container.textContent).not.toContain("工作台");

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

    // 切换到 Forge：仅显示「指南」和「工作台」
    const forgeTab = container.querySelector<HTMLButtonElement>(
      'button[role="tab"]:nth-of-type(3)',
    );
    await act(async () => {
      forgeTab?.click();
      await Promise.resolve();
    });
    expect(useTreeStore.getState().activeTab).toBe("forge");
    expect(container.textContent).toContain("指南");
    expect(container.textContent).toContain("克制的文风");
    expect(container.textContent).toContain("工作台");
    expect(container.textContent).toContain("人物关系");
    expect(container.textContent).not.toContain("设定");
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
    // After 含 大纲（62 项）+ 正文（61 项）= 123 项，均在 DOM 中流畅渲染
    expect(container.querySelectorAll('[role="treeitem"]').length).toBe(123);
  });
});
