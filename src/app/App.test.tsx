import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as client from "../ipc/client";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const mocks = vi.hoisted(() => ({
  choose: vi.fn(),
  recentWorks: vi.fn(),
  openWork: vi.fn(),
  closeWork: vi.fn(),
  listWorkFolders: vi.fn(),
  openFile: vi.fn(),
  saveFile: vi.fn(),
  createWorkDraft: vi.fn(),
  createWorkFolder: vi.fn(),
  previewWorkTrash: vi.fn(),
  trashWorkEntry: vi.fn(),
  agentReadFile: vi.fn(),
  getTheme: vi.fn(),
  setTheme: vi.fn(),
  appGetVersion: vi.fn(),
  appCheckUpdate: vi.fn(),
  getAgentPermissions: vi.fn(),
  setAgentPermission: vi.fn(),
  getGlobalAgentNames: vi.fn(),
  getWorkAgentNames: vi.fn(),
  getAgentSettings: vi.fn(),
  agentListSessions: vi.fn(),
  agentLoadSession: vi.fn(),
  agentCreateSession: vi.fn(),
  agentLoadPapyrus: vi.fn(),
  agentListAnnotations: vi.fn(),
  skillTreeGet: vi.fn(),
  workPosition: vi.fn(),
}));

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    minimize: vi.fn().mockResolvedValue(undefined),
    toggleMaximize: vi.fn().mockResolvedValue(undefined),
    isMaximized: vi.fn().mockResolvedValue(false),
    close: vi.fn().mockResolvedValue(undefined),
  }),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn().mockResolvedValue(() => {}),
}));

vi.mock("@tauri-apps/plugin-dialog", () => ({
  open: mocks.choose,
}));

vi.mock("../ipc/client", async (importOriginal) => {
  const actual = await importOriginal<typeof client>();
  return {
    ...actual,
    harnessStudioOverview:()=>Promise.resolve({studio_id:"studio",studio_name:"编辑室",works:[],skills:[],memories:[],
      assistants:["Folio","Atlas"].map(name=>({id:"ast_"+name,display_name:name,status:"active",personal_instructions:"",persona_doc_path:"PERSONA.md"}))}),
    recentWorks: mocks.recentWorks,
    openWork: mocks.openWork,
    closeWork: mocks.closeWork,
    listWorkFolders: mocks.listWorkFolders,
    listLooseTexts: () => Promise.resolve(["AGENTS.md"]),
    openFile: mocks.openFile,
    saveFile: mocks.saveFile,
    createWorkDraft: mocks.createWorkDraft,
    createWorkFolder: mocks.createWorkFolder,
    previewWorkTrash: mocks.previewWorkTrash,
    trashWorkEntry: mocks.trashWorkEntry,
    agentReadFile: mocks.agentReadFile,
    getTheme: mocks.getTheme,
    setTheme: mocks.setTheme,
    appGetVersion: mocks.appGetVersion,
    appCheckUpdate: mocks.appCheckUpdate,
    getAgentPermissions: mocks.getAgentPermissions,
    setAgentPermission: mocks.setAgentPermission,
    getGlobalAgentNames: mocks.getGlobalAgentNames,
    getWorkAgentNames: mocks.getWorkAgentNames,
    getAgentSettings: mocks.getAgentSettings,
    agentListSessions: mocks.agentListSessions,
    agentLoadSession: mocks.agentLoadSession,
    agentCreateSession: mocks.agentCreateSession,
    agentLoadPapyrus: mocks.agentLoadPapyrus,
    agentListAnnotations: mocks.agentListAnnotations,
    skillTreeGet: mocks.skillTreeGet,
    workPosition: mocks.workPosition,
  };
});

import { App } from "./App";
import { useEditorStore } from "../features/editor/store";
import { zhCN } from "../i18n/zh-CN";

const sampleWork = {
  id: "work-1",
  title: "雨城余烬",
  path: "D:/Works/雨城余烬",
  read_only: false,
  file_count: 2,
  recent_saved: true,
};

const sampleFolders: client.WorkFolder[] = [
  {
    id: "manuscript",
    directory: "正文",
    directories: ["正文/01-初入雨城"],
    files: ["正文/01-初入雨城/14-雨夜对谈.md"],
  },
  {
    id: "outline",
    directory: "大纲",
    directories: [],
    files: ["大纲/_全书大纲.md"],
  },
  {
    id: "entry",
    directory: "设定",
    directories: [],
    files: [],
  },
];

let container: HTMLDivElement;
let root: Root;

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  useEditorStore.getState().clearEditor();
  useEditorStore.setState({ editorMode: "source" });

  mocks.choose.mockResolvedValue(null);
  mocks.openWork.mockResolvedValue(sampleWork);
  mocks.recentWorks.mockResolvedValue([]);
  mocks.closeWork.mockResolvedValue(undefined);
  mocks.listWorkFolders.mockResolvedValue(sampleFolders);
  mocks.openFile.mockImplementation((path: string) =>
    Promise.resolve({
      file_id: "f-14",
      path,
      content: "# 第十四章 · 雨夜对谈\n\n雨声顺着旧书店的铅皮檐沟灌下来。",
      base_hash: "hash-14",
      encoding: "UTF-8",
      has_bom: false,
      line_ending: "lf",
      read_only: false,
    }),
  );
  mocks.createWorkDraft.mockResolvedValue({
    file_id: "f-15",
    path: "正文/15-渡轮汽笛.md",
    content: "# 渡轮汽笛\n",
    base_hash: "hash-15",
    encoding: "UTF-8",
    has_bom: false,
    line_ending: "lf",
    read_only: false,
  });
  mocks.previewWorkTrash.mockResolvedValue([
    { path: "正文/01-初入雨城/14-雨夜对谈.md", is_dir: false },
  ]);
  mocks.trashWorkEntry.mockResolvedValue(undefined);
  mocks.agentReadFile.mockResolvedValue({
    text: "# 雨夜对谈",
    hash: "hash-14",
    read_only: false,
    total_lines: 1,
    start_line: 1,
    end_line: 1,
    truncated: false,
    entry_refs: [],
  });
  mocks.getTheme.mockResolvedValue("apricot");
  mocks.appGetVersion.mockResolvedValue("1.0.0");
  mocks.appCheckUpdate.mockResolvedValue(null);
  mocks.getAgentPermissions.mockResolvedValue({});
  mocks.setAgentPermission.mockResolvedValue(undefined);
  mocks.getGlobalAgentNames.mockResolvedValue({});
  mocks.getWorkAgentNames.mockResolvedValue({});
  mocks.getAgentSettings.mockResolvedValue([]);
  mocks.agentListSessions.mockResolvedValue([]);
  mocks.agentLoadPapyrus.mockResolvedValue([]);
  mocks.agentListAnnotations.mockResolvedValue([]);
  mocks.skillTreeGet.mockResolvedValue({
    guides_dir: "指南",
    root: {
      id: "指南/SKILL.md",
      name: "全书总纲",
      description: "",
      command: "",
      trigger: "always",
      enabled: true,
      scope_paths: [],
      body: "",
      file_path: "指南/SKILL.md",
      dir_path: "指南",
      depth: 0,
      branch: null,
      is_root: true,
      is_builtin_branch: false,
      children: [],
    },
  });
  mocks.workPosition.mockResolvedValue(null);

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

describe("App dual-mode studio shell", () => {
  it("renders VS Code file tree in Editor mode and opens a manuscript file", async () => {
    act(() => {
      root.render(<App initialWork={sampleWork} />);
    });
    await flush();

    expect(container.textContent).toContain("雨城余烬");
    expect(container.textContent).toContain("14-雨夜对谈.md");
    expect(container.textContent).toContain(zhCN.studio.emptyEditorTitle);

    const fileBtn = Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find((b) =>
      b.textContent?.includes("14-雨夜对谈.md"),
    );
    expect(fileBtn).toBeDefined();

    act(() => {
      fileBtn?.click();
    });
    await flush();

    expect(mocks.openFile).toHaveBeenCalledWith("正文/01-初入雨城/14-雨夜对谈.md");
    expect(useEditorStore.getState().activePath).toBe("正文/01-初入雨城/14-雨夜对谈.md");
  });

  it("switches smoothly between Editor and Agent modes and displays Agent right sidebar", async () => {
    act(() => {
      root.render(<App initialWork={sampleWork} />);
    });
    await flush();

    const agentTab = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find(
      (b) => b.textContent?.includes(zhCN.studio.modeAgent),
    );
    expect(agentTab).toBeDefined();

    act(() => {
      agentTab?.click();
    });
    await flush();

    expect(agentTab?.getAttribute("aria-selected")).toBe("true");
    expect(container.textContent).toContain(zhCN.studio.agentRight.review);
    expect(container.textContent).toContain(zhCN.studio.agentRight.filesSection);

    // 点击 Agent 右侧栏的作品文件可一键切回 Editor 模式并打开
    const fileEntry = Array.from(
      container.querySelectorAll<HTMLButtonElement>("aside button"),
    ).find((b) => b.textContent?.includes("14-雨夜对谈.md"));
    expect(fileEntry).toBeDefined();
    act(() => {
      fileEntry?.click();
    });
    await flush();

    const editorTab = Array.from(
      container.querySelectorAll<HTMLButtonElement>('[role="tab"]'),
    ).find((b) => b.textContent?.includes(zhCN.studio.modeEditor));
    expect(editorTab?.getAttribute("aria-selected")).toBe("true");
    expect(mocks.openFile).toHaveBeenCalledWith("正文/01-初入雨城/14-雨夜对谈.md");
  });

  it("opens and closes a default draggable floating popup card from the Editor pill rail", async () => {
    act(() => {
      root.render(<App initialWork={sampleWork} />);
    });
    await flush();

    const fab = container.querySelector<HTMLButtonElement>(
      `.right-rail button[aria-label="${zhCN.studio.assistant}"]`,
    );
    expect(fab).not.toBeNull();

    act(() => {
      fab?.click();
    });
    await flush();

    const popup = container.querySelector<HTMLElement>("[data-editor-right-sidebar]");
    expect(popup).not.toBeNull();
    expect(popup?.classList.contains("detached")).toBe(true);
    expect(popup?.textContent).not.toContain(zhCN.studio.floatDesc);
    expect(popup?.querySelector(`.wb-heading button[aria-label="${zhCN.studio.closePanel}"]`)).not.toBeNull();

    const rail = container.querySelector<HTMLElement>("[data-workbench-rail]");
    const railBody = container.querySelector<HTMLElement>(".wb-pill-dock-body");
    const railToggle = container.querySelector<HTMLButtonElement>("[data-rail-toggle]");
    expect(rail?.getAttribute("data-collapsed")).toBe("false");
    expect(railToggle?.getAttribute("aria-expanded")).toBe("true");
    act(() => {
      railToggle?.click();
    });
    expect(rail?.getAttribute("data-collapsed")).toBe("true");
    expect(railBody?.getAttribute("aria-hidden")).toBe("true");
    expect(railToggle?.getAttribute("aria-expanded")).toBe("false");
    act(() => {
      railToggle?.click();
    });
    expect(rail?.getAttribute("data-collapsed")).toBe("false");
    expect(railBody?.getAttribute("aria-hidden")).toBe("false");
    expect(railToggle?.getAttribute("aria-expanded")).toBe("true");

    const closeBtn = popup?.querySelector<HTMLButtonElement>(
      `button[aria-label="${zhCN.studio.closePanel}"]`,
    );
    act(() => {
      closeBtn?.click();
    });
    expect(container.querySelector("[data-editor-right-sidebar]")).toBeNull();
  });
});

function button(label: string, selector = "button") {
  const result = Array.from(container.querySelectorAll<HTMLButtonElement>(selector)).find(
    (el) => el.getAttribute("aria-label") === label || el.textContent?.startsWith(label),
  );
  if (!result) throw new Error("Missing " + label);
  return result;
}
async function click(label: string, selector?: string) {
  await act(async () => {
    button(label, selector).click();
    await Promise.resolve();
  });
}
async function command(label: string) {
  await click(zhCN.studio.file, ".studio-menu>div>button");
  await click(label, "[role=menuitem]");
}
function key(value: string, ctrlKey = true, isComposing = false) {
  window.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: value,
      ctrlKey,
      isComposing,
      cancelable: true,
      bubbles: true,
    }),
  );
}
describe("工作区文件菜单", () => {
  const path = "正文/01-初入雨城/14-雨夜对谈.md";
  it("直接进入空编辑器，通过文件菜单打开、关闭作品并释放会话", async () => {
    mocks.choose.mockResolvedValue(sampleWork.path);
    act(() => root.render(<App />));
    await flush();
    expect(container.querySelector(".studio-editor")).toBeTruthy();
    expect(container.textContent).not.toContain("还没有打开作品");
    await command(zhCN.workActions.openFolder);
    expect(mocks.openWork).toHaveBeenCalledWith(sampleWork.path);
    expect(container.textContent).toContain(sampleWork.title);
    await click("AGENTS.md", "[role=treeitem]");
    expect(mocks.openFile).toHaveBeenCalledWith("AGENTS.md");
    await command(zhCN.studio.closeFolder);
    expect(mocks.closeWork).toHaveBeenCalledOnce();
    expect(container.querySelector("[role=tree]")).toBeNull();
    expect(useEditorStore.getState().activePath).toBeNull();
  });
  it("组合输入不触发快捷键，取消选择或锁冲突时保留文稿和旧作品", async () => {
    act(() => root.render(<App initialWork={sampleWork} />));
    await flush();
    await click("14-雨夜", "[role=treeitem]");
    act(() => {
      key("k", true, true);
      key("o", true, true);
    });
    expect(mocks.choose).not.toHaveBeenCalled();
    act(() => {
      key("k");
      key("o");
    });
    await flush();
    expect(mocks.choose).toHaveBeenCalledOnce();
    expect(mocks.openWork).not.toHaveBeenCalled();
    mocks.choose.mockResolvedValue("D:/Works/锁定作品");
    mocks.openWork.mockRejectedValueOnce(new Error("已占用"));
    await command(zhCN.workActions.openFolder);
    expect(container.textContent).toContain("已占用");
    expect(mocks.closeWork).not.toHaveBeenCalled();
    expect(useEditorStore.getState().activePath).toBe(path);
  });
  it("保存失败时不切换作品、不关闭文稿", async () => {
    act(() => root.render(<App initialWork={sampleWork} />));
    await flush();
    await click("14-雨夜", "[role=treeitem]");
    mocks.choose.mockResolvedValue("D:/Works/山海");
    mocks.saveFile.mockRejectedValue(new Error("保存失败"));
    act(() => useEditorStore.setState({ dirty: true }));
    await command(zhCN.workActions.openFolder);
    await command(zhCN.studio.closeFolder);
    expect(mocks.saveFile).toHaveBeenCalled();
    expect(mocks.openWork).not.toHaveBeenCalled();
    expect(mocks.closeWork).not.toHaveBeenCalled();
    expect(useEditorStore.getState()).toMatchObject({ activePath: path, dirty: true });
  });
  it("切换标签和前进后退后，关闭活动文稿会回到相邻标签", async () => {
    act(() => root.render(<App initialWork={sampleWork} />));
    await flush();
    await click("14-雨夜", "[role=treeitem]");
    await click("AGENTS.md", "[role=treeitem]");
    expect(container.querySelectorAll(".editor-tabs [role=tab]")).toHaveLength(2);
    await click(zhCN.studio.back);
    expect(useEditorStore.getState().activePath).toBe(path);
    await click(zhCN.studio.forward);
    expect(useEditorStore.getState().activePath).toBe("AGENTS.md");
    await command(zhCN.studio.closeEditor);
    expect(useEditorStore.getState().activePath).toBe(path);
    expect(container.querySelector(".breadcrumbs span")?.getAttribute("title")).toBe(path);
    expect(container.querySelector(".editor-tabs")).toBeNull();
    await click(zhCN.studio.closeTab("14-雨夜对谈.md"));
    expect(useEditorStore.getState().activePath).toBeNull();
  });
  it("助手输入框下没有常驻统计或文件行，稿件与用量随圆环展开", async () => {
    act(() => root.render(<App initialWork={sampleWork} />));
    await flush();
    await click("14-雨夜", "[role=treeitem]");
    await click(zhCN.studio.assistant, ".right-rail button");
    const chat = container.querySelector("#writing-assistant")!;
    expect(chat.lastElementChild?.matches("form.studio-composer")).toBe(true);
    expect(
      chat.querySelector(".studio-composer")?.lastElementChild?.matches(".composer-card"),
    ).toBe(true);
    const trigger = chat.querySelector<HTMLButtonElement>(".context-meter>button")!;
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    act(() => trigger.click());
    const sheet = chat.querySelector(".context-sheet")!;
    expect(sheet.textContent).toContain(path);
    expect(sheet.textContent).toContain(zhCN.agent.contextWindow.cacheLabel);
    expect(sheet.textContent).toContain(zhCN.agent.usageEmpty);
    act(() => {
      trigger.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      );
    });
    expect(chat.querySelector(".context-sheet")).toBeNull();
    expect(chat.hasAttribute("hidden")).toBe(false);
  });
  it("收起助手、切换视图和角色时保留各自草稿，切换作品清空旧上下文", async () => {
    act(() => root.render(<App initialWork={sampleWork} />));
    await flush();
    await click(zhCN.studio.assistant, ".right-rail button");
    const composer = () =>
      container.querySelector<HTMLTextAreaElement>("#writing-assistant textarea");
    const input = composer()!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(
        input,
        "草稿甲",
      );
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click(zhCN.studio.closePanel, "[data-editor-right-sidebar] button");
    await click(zhCN.studio.assistant, ".right-rail button");
    expect(composer()?.value).toBe("草稿甲");
    await click("Agent", "[role=tab]");
    expect(composer()?.value).toBe("草稿甲");
    await click(zhCN.harness.r3.freeTalkSection + " " + zhCN.harness.r3.newChatBtn);
    expect(composer()?.value).toBe("");
    await click("Editor", "[role=tab]");
    expect(composer()?.value).toBe("草稿甲");
    mocks.choose.mockResolvedValue("D:/作品乙");
    mocks.openWork.mockResolvedValue({
      ...sampleWork,
      path: "D:/作品乙",
      title: "作品乙",
      id: "other",
    });
    await command(zhCN.workActions.openFolder);
    await click(zhCN.studio.assistant, ".right-rail button");
    expect(composer()?.value).toBe("");
  });
});

describe("全应用右键菜单", () => {
  const path = "正文/01-初入雨城/14-雨夜对谈.md";

  beforeEach(() => {
    if (!HTMLDialogElement.prototype.showModal) {
      HTMLDialogElement.prototype.showModal = function () {
        this.setAttribute("open", "");
      };
    }
    if (!HTMLDialogElement.prototype.close) {
      HTMLDialogElement.prototype.close = function () {
        this.removeAttribute("open");
      };
    }
  });

  it("文件树右键文件、空白区均弹出液态玻璃菜单，并支持带确认的安全回收站删除", async () => {
    act(() => root.render(<App initialWork={sampleWork} />));
    await flush();

    // 右键文件
    const fileBtn = button("14-雨夜", "[role=treeitem]");
    act(() => {
      fileBtn.dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 80, clientY: 120 }),
      );
    });
    const fileMenu = document.body.querySelector<HTMLElement>(".studio-context-menu");
    expect(fileMenu).not.toBeNull();
    expect(fileMenu?.textContent).toContain(zhCN.studio.contextMenu.openFile);
    expect(fileMenu?.textContent).toContain(zhCN.studio.contextMenu.referenceInAgent);
    expect(fileMenu?.textContent).toContain(zhCN.studio.contextMenu.copyPath);
    expect(fileMenu?.textContent).toContain(zhCN.workFolders.deleteFile);

    // 点击删除文件触发预览并打开安全确认对话框
    const deleteItem = Array.from(
      fileMenu?.querySelectorAll<HTMLButtonElement>("[role=menuitem]") ?? [],
    ).find((el) => el.textContent?.includes(zhCN.workFolders.deleteFile));
    await act(async () => {
      deleteItem?.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(mocks.previewWorkTrash).toHaveBeenCalledWith("manuscript", path);
    const trashDialog = container.querySelector<HTMLDialogElement>("dialog.studio-dialog");
    expect(trashDialog).not.toBeNull();
    expect(trashDialog?.textContent).toContain(zhCN.studio.contextMenu.fileTrashTitle);
    const confirmBtn = Array.from(trashDialog?.querySelectorAll("button") ?? []).find((el) =>
      el.textContent?.includes(zhCN.workFolders.trashConfirm),
    );
    await act(async () => {
      confirmBtn?.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(mocks.trashWorkEntry).toHaveBeenCalledWith("manuscript", path, [
      { path, is_dir: false },
    ]);

    // 右键文件树空白处
    const treeScroll = container.querySelector<HTMLElement>(".tree-scroll")!;
    act(() => {
      treeScroll.dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 40, clientY: 260 }),
      );
    });
    const emptyMenu = document.body.querySelector<HTMLElement>(".studio-context-menu");
    expect(emptyMenu?.textContent).toContain(zhCN.studio.newDraft);
    expect(emptyMenu?.textContent).toContain(zhCN.studio.refresh);
    expect(emptyMenu?.textContent).toContain(zhCN.studio.collapse);
  });

  it("标签页与编辑器正文右键菜单完整可用（含关闭其他标签与无选区菜单）", async () => {
    act(() => root.render(<App initialWork={sampleWork} />));
    await flush();

    await click("14-雨夜", "[role=treeitem]");
    await click("AGENTS.md", "[role=treeitem]");
    expect(container.querySelectorAll(".editor-tabs [role=tab]")).toHaveLength(2);

    // 右键第一个标签并选择「关闭其他标签」
    const firstTab = container.querySelectorAll<HTMLElement>(".editor-tabs > div")[0]!;
    act(() => {
      firstTab.dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 200, clientY: 50 }),
      );
    });
    const tabMenu = document.body.querySelector<HTMLElement>(".studio-context-menu");
    expect(tabMenu?.textContent).toContain(zhCN.studio.contextMenu.closeOtherTabs);
    const closeOthers = Array.from(
      tabMenu?.querySelectorAll<HTMLButtonElement>("[role=menuitem]") ?? [],
    ).find((el) => el.textContent?.includes(zhCN.studio.contextMenu.closeOtherTabs));
    await act(async () => {
      closeOthers?.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(useEditorStore.getState().activePath).toBe(path);
    expect(container.querySelector(".editor-tabs")).toBeNull();

    // 在编辑器正文无选区右键弹出编辑器菜单
    const cmContent = container.querySelector<HTMLElement>(".cm-content")!;
    act(() => {
      cmContent.dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 360, clientY: 200 }),
      );
    });
    const editorMenu = document.body.querySelector<HTMLElement>(".studio-context-menu");
    expect(editorMenu?.textContent).toContain(zhCN.agent.mentionFile);
    expect(editorMenu?.textContent).toContain(zhCN.studio.contextMenu.find);
    expect(editorMenu?.textContent).toContain(zhCN.studio.contextMenu.saveFile);
  });
});
