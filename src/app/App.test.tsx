import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as client from "../ipc/client";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const mocks = vi.hoisted(() => ({
  openWork: vi.fn(),
  recentWorks: vi.fn(),
  listWorkFolders: vi.fn(),
  listEntryCards: vi.fn(),
  createWorkDraft: vi.fn(),
  createWorkFolder: vi.fn(),
  previewWorkTrash: vi.fn(),
  trashWorkEntry: vi.fn(),
  getTheme: vi.fn(),
  setTheme: vi.fn(),
  getAgentSettings: vi.fn(),
  saveAgentSettings: vi.fn(),
  saveAgentKey: vi.fn(),
  discoverAgentModels: vi.fn(),
  testAgentConnection: vi.fn(),
  agentCreateSession: vi.fn(),
  agentListSessions: vi.fn(),
  agentLoadSession: vi.fn(),
  agentUpdateSession: vi.fn(),
  agentComplete: vi.fn(),
  agentReadFile: vi.fn(),
  agentListDirectory: vi.fn(),
  agentSearchText: vi.fn(),
  agentGetShellInfo: vi.fn(),
  agentRunCommand: vi.fn(),
  agentCancelCommand: vi.fn(),
  agentProposeChange: vi.fn(),
  agentApplyChange: vi.fn(),
  agentListFiles: vi.fn(),
  agentDiscardChange: vi.fn(),
  openFile: vi.fn(),
  saveFile: vi.fn(),
  select: vi.fn(),
  listeners: new Map<string, (event: { payload: unknown }) => void>(),
}));

vi.mock("@tauri-apps/plugin-dialog", () => ({ open: mocks.select }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: (name: string, callback: (event: { payload: unknown }) => void) => {
    mocks.listeners.set(name, callback);
    return Promise.resolve(() => {
      mocks.listeners.delete(name);
    });
  },
}));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ minimize: vi.fn(), toggleMaximize: vi.fn(), close: vi.fn() }),
}));
vi.mock("../ipc/client", async (importOriginal) => ({
  ...(await importOriginal<typeof client>()),
  openWork: mocks.openWork,
  recentWorks: mocks.recentWorks,
  listWorkFolders: mocks.listWorkFolders,
  listEntryCards: mocks.listEntryCards,
  createWorkDraft: mocks.createWorkDraft,
  createWorkFolder: mocks.createWorkFolder,
  previewWorkTrash: mocks.previewWorkTrash,
  trashWorkEntry: mocks.trashWorkEntry,
  getTheme: mocks.getTheme,
  setTheme: mocks.setTheme,
  getAgentSettings: mocks.getAgentSettings,
  saveAgentSettings: mocks.saveAgentSettings,
  saveAgentKey: mocks.saveAgentKey,
  discoverAgentModels: mocks.discoverAgentModels,
  testAgentConnection: mocks.testAgentConnection,
  agentCreateSession: mocks.agentCreateSession,
  agentListSessions: mocks.agentListSessions,
  agentLoadSession: mocks.agentLoadSession,
  agentUpdateSession: mocks.agentUpdateSession,
  agentComplete: mocks.agentComplete,
  agentReadFile: mocks.agentReadFile,
  agentListDirectory: mocks.agentListDirectory,
  agentSearchText: mocks.agentSearchText,
  agentGetShellInfo: mocks.agentGetShellInfo,
  agentRunCommand: mocks.agentRunCommand,
  agentCancelCommand: mocks.agentCancelCommand,
  agentProposeChange: mocks.agentProposeChange,
  agentApplyChange: mocks.agentApplyChange,
  agentListFiles: mocks.agentListFiles,
  agentDiscardChange: mocks.agentDiscardChange,
  openFile: mocks.openFile,
  saveFile: mocks.saveFile,
}));

import { App } from "./App";
import { useThemeStore } from "../features/settings/store";
import { registerEditorContentGetter, useEditorStore } from "../features/editor/store";

const firstDraft = "正文/第一卷/雨夜.md";
const secondDraft = "正文/第二卷/雨夜.md";
const manuscriptFolders = ["正文/第一卷", "正文/第二卷"];
const deepSeek = {
  settings: {
    id: "legacy",
    name: "DeepSeek",
    provider: "deep_seek",
    base_url: "",
    model: "deepseek-flash",
    extra_models: [],
    advanced: { temperature: null, max_output_tokens: null, timeout_seconds: 90 },
  },
  endpoint: "https://api.deepseek.com/chat/completions",
  has_key: true,
  key_required: true,
} satisfies client.AgentSettingsStatus;

function manuscript(files = [firstDraft, secondDraft], directories = manuscriptFolders) {
  return { id: "manuscript", directory: "正文", files, directories };
}

let container: HTMLDivElement;
let root: Root;

beforeEach(async () => {
  vi.resetAllMocks();
  mocks.getTheme.mockResolvedValue("apricot");
  await useThemeStore.getState().initialize();
  useEditorStore.getState().clearEditor();
  mocks.recentWorks.mockResolvedValue([]);
  mocks.listEntryCards.mockResolvedValue([
    { path: "设定/林晚.md", title: "林晚", summary: "雨城译者" },
  ]);
  mocks.getAgentSettings.mockResolvedValue([deepSeek]);
  mocks.agentListSessions.mockResolvedValue([]);
  mocks.agentGetShellInfo.mockResolvedValue(null);
  mocks.agentDiscardChange.mockResolvedValue(undefined);
  mocks.select.mockResolvedValue("D:\\雨城");
  mocks.openWork.mockResolvedValue({
    id: "1",
    title: "雨城",
    read_only: false,
    recent_saved: true,
  });
  mocks.listWorkFolders.mockResolvedValue([
    { id: "outline", directory: "大纲", files: ["大纲/_大纲.md"], directories: [] },
    manuscript(),
    { id: "entry", directory: "设定", files: ["设定/林晚.md"], directories: [] },
    {
      id: "material",
      directory: "资料",
      files: ["资料/取材/雨城旧报.md", "资料/笔记.md"],
      directories: [],
    },
    { id: "guide", directory: "指南", files: [], directories: [] },
    { id: "board", directory: "工作台", files: [], directories: [] },
  ]);
  mocks.openFile.mockImplementation((path: string) =>
    Promise.resolve({
      file_id: path,
      path,
      content: "原来的正文。",
      base_hash: "hash-v1",
      encoding: "UTF-8",
      has_bom: false,
      line_ending: "lf",
      read_only: false,
    }),
  );
  mocks.saveFile.mockResolvedValue({ new_hash: "hash-v2", saved_at: "2026-11-24T12:00:00Z" });

  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await actAndFlush(() => root.render(<App />));
  await click("打开作品");
});

afterEach(async () => {
  await actAndFlush(() => root.unmount());
  registerEditorContentGetter(null);
  useEditorStore.getState().clearEditor();
  container.remove();
});

async function actAndFlush(action: () => void) {
  await act(async () => {
    action();
    await Promise.resolve();
  });
}

async function click(label: string) {
  const button = Array.from(container.querySelectorAll("button")).find(
    (item) =>
      !item.closest("[hidden]") &&
      (item.textContent?.trim() === label || item.getAttribute("aria-label") === label),
  );
  expect(button, label).toBeDefined();
  await actAndFlush(() => button?.click());
}

async function enterName(value: string) {
  const input = container.querySelector<HTMLInputElement>("aside form input");
  expect(input).not.toBeNull();
  const valueProperty = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
  await actAndFlush(() => {
    valueProperty?.set?.call(input, value);
    input?.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function sendAgentMessage(message: string) {
  const input = container.querySelector<HTMLTextAreaElement>("aside#writing-assistant textarea");
  if (!input) throw new Error("找不到助手输入框");
  await actAndFlush(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(
      input,
      message,
    );
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await click("发送");
}

function mockAgentConversation() {
  let session: client.AgentSession = {
    summary: { id: "session-1", title: null, updated_at: "2026-11-24T12:00:00Z" },
    preferences: { endpoint: deepSeek.endpoint, model: "deepseek-flash", effort: "default" },
    messages: [],
  };
  mocks.agentCreateSession.mockResolvedValue(session);
  mocks.agentUpdateSession.mockImplementation(
    (_workId, _area, _id, update: { messages: client.AgentMessage[] }) => {
      session = { ...session, messages: [...session.messages, ...update.messages] };
      return Promise.resolve(session);
    },
  );
}

function agentToolReply(name: string, args: Record<string, unknown>) {
  return JSON.stringify({
    role: "assistant",
    content: null,
    tool_calls: [
      { id: name, type: "function", function: { name, arguments: JSON.stringify(args) } },
    ],
  });
}

async function openFileMenu(trigger: HTMLButtonElement) {
  await actAndFlush(() => {
    trigger.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 }),
    );
  });
  const menu = document.body.querySelector('[role="menu"][aria-label="文件操作"]');
  if (!menu) throw new Error("找不到文件区右键菜单");
  return menu;
}

describe("一级目录导航", () => {
  it("助手支持快捷键发送，忽略中文组合输入，写入会话失败时保留草稿", async () => {
    mockAgentConversation();
    mocks.agentUpdateSession.mockRejectedValue(new Error("模拟会话保存失败"));
    await click("写作助手");
    await click("新对话");
    const input = container.querySelector<HTMLTextAreaElement>("#writing-assistant textarea");
    if (!input) throw new Error("找不到消息输入框");
    expect(document.activeElement).toBe(input);
    await actAndFlush(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(
        input,
        "检查开头",
      );
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const enter = (ctrlKey: boolean, isComposing: boolean) =>
      input.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Enter",
          bubbles: true,
          cancelable: true,
          ctrlKey,
          isComposing,
        }),
      );
    await actAndFlush(() => {
      enter(true, true);
      enter(false, false);
    });
    expect(mocks.agentCreateSession).not.toHaveBeenCalled();
    await actAndFlush(() => enter(true, false));
    expect(mocks.agentCreateSession).toHaveBeenCalledOnce();
    expect(mocks.agentComplete).not.toHaveBeenCalled();
    expect(input.value).toBe("检查开头");
  });

  it("Esc 先关闭模型选择，再关闭助手并将焦点还给工具栏", async () => {
    await click("写作助手");
    await click("新对话");
    await click("选择模型");
    const escape = () =>
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      );
    await actAndFlush(escape);
    expect(document.activeElement?.getAttribute("aria-label")).toBe("选择模型");
    expect(document.activeElement?.getAttribute("aria-expanded")).toBe("false");
    await actAndFlush(escape);
    expect(document.activeElement?.getAttribute("aria-label")).toBe("写作助手");
    expect(document.activeElement?.getAttribute("aria-pressed")).toBe("false");
  });

  it("文件栏宽度可用方向键调整，并能双击恢复", async () => {
    const separator = container.querySelector('[role="separator"][aria-orientation="vertical"]');
    if (!separator) throw new Error("找不到文件栏分隔线");
    const original = Number(separator.getAttribute("aria-valuenow"));
    await actAndFlush(() =>
      separator.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })),
    );
    expect(Number(separator.getAttribute("aria-valuenow"))).toBe(original + 10);
    await actAndFlush(() => separator.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })));
    expect(Number(separator.getAttribute("aria-valuenow"))).toBe(original);
  });

  it("渲染助手的 Markdown 和文件引用，并从引用打开原路径", async () => {
    mockAgentConversation();
    const content = [
      "### 改稿建议",
      "",
      `1. **收紧开头**：先读 \`${firstDraft}\`。`,
      `2. *核对照应*：再看 [第二卷](${secondDraft})。`,
      "",
      "- 子目录 `正文/第一卷/`",
      "- 重名文稿 `雨夜.md`，建议新增 `03-停电.md`。",
      "- 文件以外的相对路径 `../私稿.md`。",
      "",
      "<img src=https://example.com/pixel>",
    ].join("\n");
    mocks.agentComplete.mockResolvedValue(JSON.stringify({ role: "assistant", content }));

    await click("写作助手");
    await click("新对话");
    await sendAgentMessage("请给出建议");

    const log = container.querySelector('aside#writing-assistant [role="log"]');
    expect(log?.querySelector("h5")?.textContent).toBe("改稿建议");
    expect(log?.querySelectorAll("ol > li")).toHaveLength(2);
    expect(log?.querySelector("strong")?.textContent).toBe("收紧开头");
    expect(log?.querySelector("em")?.textContent).toBe("核对照应");
    expect(log?.querySelector('span[title="正文/第一卷"]')?.textContent).toBe("第一卷");
    expect(log?.querySelector('span[title="03-停电.md"]')?.textContent).toBe("03-停电.md");
    expect(log?.querySelector('span[title="雨夜.md"]')).not.toBeNull();
    expect(log?.querySelector("code")?.textContent).toBe("../私稿.md");
    expect(log?.querySelector("img")).toBeNull();
    expect(log?.querySelectorAll('button[aria-label="打开文稿 雨夜.md"]')).toHaveLength(2);
    expect(mocks.openFile).not.toHaveBeenCalled();
    const reference = log?.querySelector<HTMLButtonElement>(`button[title="${secondDraft}"]`);
    if (!reference) throw new Error("找不到第二卷的文稿引用");
    await actAndFlush(() => reference.click());
    expect(mocks.openFile).toHaveBeenCalledExactlyOnceWith(secondDraft);
  });

  it("在助手侧栏查看工具输出并核对建议后才调用写入", async () => {
    const hash = "1".repeat(64);
    mockAgentConversation();
    mocks.agentComplete
      .mockResolvedValueOnce(agentToolReply("read_file", { path: firstDraft }))
      .mockResolvedValueOnce(
        agentToolReply("propose_edit", { path: firstDraft, base_hash: hash, content: "新的正文" }),
      )
      .mockResolvedValueOnce(JSON.stringify({ role: "assistant", content: "请确认。" }));
    mocks.agentReadFile.mockResolvedValue({ text: "旧的正文", hash, read_only: false });
    mocks.agentProposeChange.mockResolvedValue({
      id: "draft-1",
      kind: "edit",
      path: firstDraft,
      before: "旧的正文",
      after: "新的正文",
    });
    mocks.agentApplyChange.mockResolvedValue(firstDraft);

    await click("写作助手");
    await click("新对话");
    const assistant = container.querySelector('aside[aria-label="写作助手"]:not([hidden])');
    if (!assistant) throw new Error("找不到写作助手侧栏");
    await sendAgentMessage("帮我修改第一章");
    expect(mocks.agentReadFile).not.toHaveBeenCalled();
    expect(assistant.querySelector('section[aria-label="待确认"]')?.textContent).toContain(
      firstDraft,
    );
    await click("允许一次");
    expect(mocks.agentReadFile).toHaveBeenCalledTimes(1);
    expect(mocks.agentProposeChange).not.toHaveBeenCalled();
    await click("允许一次");
    expect(assistant.querySelector('pre[aria-label="磁盘原文"]')?.textContent).toBe("旧的正文");
    expect(assistant.querySelector('pre[aria-label="建议内容"]')?.textContent).toBe("新的正文");
    expect(assistant.querySelector('[role="log"]')?.textContent).toContain("读取 Markdown 文件");
    expect(mocks.agentApplyChange).not.toHaveBeenCalled();
    await click("确认并应用");
    expect(mocks.agentApplyChange).toHaveBeenCalledWith("1", "manuscript", "draft-1", {
      kind: "write",
    });
    expect(assistant.textContent).toContain("已应用建议");
  });

  it("新建正文需确认，移入回收站需额外核对具体文稿", async () => {
    const hash = "2".repeat(64);
    const reply = JSON.stringify({ role: "assistant", content: "请核对提议。" });
    const createdPath = "正文/新稿.md";
    mockAgentConversation();
    mocks.agentComplete
      .mockResolvedValueOnce(
        agentToolReply("propose_create_file", { name: "新稿.md", content: "首段" }),
      )
      .mockResolvedValueOnce(reply)
      .mockResolvedValueOnce(agentToolReply("read_file", { path: firstDraft }))
      .mockResolvedValueOnce(
        agentToolReply("propose_trash_file", { path: firstDraft, base_hash: hash }),
      )
      .mockResolvedValueOnce(reply);
    mocks.agentReadFile.mockResolvedValue({ text: "旧稿", hash, read_only: false });
    mocks.agentProposeChange
      .mockResolvedValueOnce({
        id: "create",
        kind: "create",
        path: createdPath,
        before: null,
        after: "首段",
      })
      .mockResolvedValueOnce({
        id: "trash",
        kind: "trash",
        path: firstDraft,
        before: "旧稿",
        after: null,
      });
    mocks.agentApplyChange.mockResolvedValueOnce(createdPath).mockResolvedValueOnce(firstDraft);

    await click("写作助手");
    await click("新对话");
    await sendAgentMessage("新建文稿");
    await click("允许一次");
    expect(mocks.agentProposeChange).toHaveBeenLastCalledWith("1", "manuscript", {
      kind: "create",
      name: "新稿.md",
      directory: null,
      content: "首段",
    });
    expect(container.querySelector('pre[aria-label="新文稿内容"]')?.textContent).toBe("首段");
    expect(mocks.agentApplyChange).not.toHaveBeenCalled();
    await click("确认新建文稿");
    expect(mocks.agentApplyChange).toHaveBeenCalledExactlyOnceWith("1", "manuscript", "create", {
      kind: "write",
    });

    await sendAgentMessage("将第一章移入回收站");
    await click("允许一次");
    await click("允许一次");
    const dialog = container.querySelector<HTMLDialogElement>("aside#writing-assistant dialog");
    if (!dialog) throw new Error("找不到删除确认界面");
    dialog.showModal = () => {
      dialog.open = true;
    };
    dialog.close = () => {
      dialog.open = false;
    };
    expect(mocks.agentApplyChange).toHaveBeenCalledTimes(1);
    await click("核对删除范围");
    expect(dialog.open).toBe(true);
    expect(dialog.textContent).toContain(firstDraft);
    expect(mocks.agentApplyChange).toHaveBeenCalledTimes(1);
    await click("返回提议");
    expect(dialog.open).toBe(false);
    expect(mocks.agentApplyChange).toHaveBeenCalledTimes(1);
    await click("核对删除范围");
    await click("确认移入回收站");
    expect(mocks.agentApplyChange).toHaveBeenLastCalledWith("1", "manuscript", "trash", {
      kind: "trash",
      confirmed_path: firstDraft,
    });
  });

  it.each(["自动模式", "完全模式"])("%s 在本轮按权限执行回收，下一轮恢复逐条审批", async (mode) => {
    const hash = "a".repeat(64);
    const approval = JSON.stringify({
      role: "assistant",
      content: JSON.stringify({ aligned: true, safe: true, reason: "已明确指定文件" }),
    });
    mockAgentConversation();
    mocks.agentComplete.mockResolvedValueOnce(agentToolReply("read_file", { path: firstDraft }));
    if (mode === "自动模式") mocks.agentComplete.mockResolvedValueOnce(approval);
    mocks.agentComplete.mockResolvedValueOnce(
      agentToolReply("propose_trash_file", { path: firstDraft, base_hash: hash }),
    );
    if (mode === "自动模式") mocks.agentComplete.mockResolvedValueOnce(approval);
    mocks.agentComplete
      .mockResolvedValueOnce(JSON.stringify({ role: "assistant", content: "文稿已回收。" }))
      .mockResolvedValueOnce(agentToolReply("list_files", {}));
    mocks.agentReadFile.mockResolvedValue({ text: "原稿", hash, read_only: false });
    mocks.agentProposeChange.mockResolvedValue({
      id: "trash",
      kind: "trash",
      path: firstDraft,
      before: "原稿",
      after: null,
    });
    mocks.agentApplyChange.mockResolvedValue(firstDraft);

    await click("写作助手");
    await click("新对话");
    const composer = container.querySelector("#writing-assistant textarea")?.parentElement;
    expect(composer?.querySelector('[aria-label="选择模型"]')).toBeTruthy();
    expect(composer?.querySelector('[aria-label="本轮权限 · 严格模式"]')).toBeTruthy();
    await click("本轮权限 · 严格模式");
    await click(mode);
    await sendAgentMessage(`回收 ${firstDraft}`);
    expect(mocks.agentApplyChange).toHaveBeenCalledExactlyOnceWith("1", "manuscript", "trash", {
      kind: "trash",
      confirmed_path: firstDraft,
    });
    expect(mocks.agentComplete).toHaveBeenCalledTimes(mode === "自动模式" ? 5 : 3);
    expect(composer?.querySelector('[aria-label="本轮权限 · 严格模式"]')).toBeTruthy();
    await sendAgentMessage("列出目录");
    await click("拒绝");
    expect(mocks.agentListFiles).not.toHaveBeenCalled();
    expect(container.textContent).toContain("你已拒绝");
  });

  it("自动模式查目录未通过时交给用户，单次允许后继续审批新建测试章", async () => {
    mockAgentConversation();
    const file = "正文/测试章.md";
    const rejected = JSON.stringify({
      role: "assistant",
      content: JSON.stringify({
        aligned: false,
        safe: true,
        reason: "需要确认目录范围",
      }),
    });
    mocks.agentComplete
      .mockResolvedValueOnce(agentToolReply("list_files", {}))
      .mockResolvedValueOnce(rejected)
      .mockResolvedValueOnce(
        agentToolReply("propose_create_file", { name: "测试章.md", content: "雨停了。" }),
      )
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(JSON.stringify({ role: "assistant", content: "已完成。" }));
    mocks.agentListFiles.mockResolvedValue([firstDraft]);
    mocks.agentProposeChange.mockResolvedValue({
      id: "chapter",
      kind: "create",
      path: file,
      before: null,
      after: "雨停了。",
    });
    mocks.agentApplyChange.mockResolvedValue(file);
    await click("写作助手");
    await click("新对话");
    await click("本轮权限 · 严格模式");
    await click("自动模式");
    await sendAgentMessage("创建一个测试章");
    const request = () => container.querySelector('section[aria-label="待确认"]');
    expect(request()?.textContent).toContain("需要确认目录范围");
    expect(request()?.textContent).toContain("当前作品");
    expect(mocks.agentListFiles).not.toHaveBeenCalled();
    await click("允许一次");
    expect(mocks.agentListFiles).toHaveBeenCalledExactlyOnceWith("1", "manuscript", null);
    expect(request()?.textContent).toContain("无法完成模型审批");
    expect(request()?.textContent).toContain("测试章.md");
    expect(request()?.querySelector("pre")?.textContent).toBe("雨停了。");
    expect(mocks.agentProposeChange).not.toHaveBeenCalled();
    expect(mocks.agentApplyChange).not.toHaveBeenCalled();
    await click("确认新建文稿");
    expect(mocks.agentApplyChange).toHaveBeenCalledExactlyOnceWith("1", "manuscript", "chapter", {
      kind: "write",
    });
    expect(request()).toBeNull();
    expect(container.textContent).toContain("你已允许本次操作");
    expect(container.textContent).not.toContain("模型已批准");
    expect(container.textContent).toContain("已完成。");
  });

  it("完全模式仍然保护编辑器中尚未保存的内容", async () => {
    const hash = "b".repeat(64);
    mockAgentConversation();
    mocks.agentComplete
      .mockResolvedValueOnce(agentToolReply("read_file", { path: firstDraft }))
      .mockResolvedValueOnce(
        agentToolReply("propose_edit", { path: firstDraft, base_hash: hash, content: "新稿" }),
      );
    mocks.agentReadFile.mockResolvedValue({ text: "旧稿", hash, read_only: false });
    mocks.agentProposeChange.mockResolvedValue({
      id: "edit",
      kind: "edit",
      path: firstDraft,
      before: "旧稿",
      after: "新稿",
    });
    mocks.agentDiscardChange.mockResolvedValue(undefined);
    await click("After");
    await click("正文/第一卷");
    await click(firstDraft);
    await click("写作助手");
    await click("新对话");
    await click("本轮权限 · 严格模式");
    await click("完全模式");
    registerEditorContentGetter(() => "未保存的正文");
    await actAndFlush(() => useEditorStore.getState().markDirtyFromEditor());
    await sendAgentMessage("修改当前章");
    expect(mocks.agentApplyChange).not.toHaveBeenCalled();
    expect(mocks.agentDiscardChange).toHaveBeenCalledWith("edit");
    expect(container.textContent).toContain("有未完成的编辑");
  });

  it("切换会话时恢复各自消息、模型与推理强度", async () => {
    const sessions: client.AgentSession[] = ["alpha", "beta"].map((id, index) => ({
      summary: { id, title: id, updated_at: "2026-11-24T12:00:00Z" },
      preferences: {
        endpoint: "https://api.deepseek.com/chat/completions",
        model: index ? "deepseek-v4-pro" : "deepseek-flash",
        effort: index ? "high" : "low",
      },
      messages: [{ role: "assistant", content: `回复 ${id}` }],
    }));
    mocks.agentListSessions.mockResolvedValue(sessions.map(({ summary }) => summary));
    mocks.agentLoadSession.mockImplementation((_workId, _area, id) =>
      Promise.resolve(sessions.find((session) => session.summary.id === id)),
    );
    await click("写作助手");
    const assistant = container.querySelector('aside[aria-label="写作助手"]');
    expect(assistant?.querySelector("textarea")).toBeNull();
    expect(mocks.agentLoadSession).not.toHaveBeenCalled();
    const chooseSession = async (title: string) => {
      const button = Array.from(
        assistant?.querySelectorAll<HTMLButtonElement>("li button") ?? [],
      ).find((node) => node.querySelector("span[title]")?.getAttribute("title") === title);
      if (!button) throw new Error("找不到会话历史");
      await actAndFlush(() => button.click());
    };
    await chooseSession("alpha");
    expect(assistant?.querySelector('button[aria-label="选择模型"]')?.textContent).toBe(
      "deepseek-flash",
    );
    expect(assistant?.querySelector('button[aria-label="推理强度（Effort）"]')?.textContent).toBe(
      "低",
    );
    await click("返回会话历史");
    await chooseSession("beta");
    expect(assistant?.querySelector('button[aria-label="选择模型"]')?.textContent).toBe(
      "deepseek-v4-pro",
    );
    expect(assistant?.querySelector('button[aria-label="推理强度（Effort）"]')?.textContent).toBe(
      "高",
    );
    expect(assistant?.querySelector('[role="log"]')?.textContent).toContain("回复 beta");
    expect(assistant?.querySelector('[role="log"]')?.textContent).not.toContain("回复 alpha");
    await click("关闭写作助手");
    await click("写作助手");
    expect(assistant?.querySelector("textarea")).toBeNull();
  });

  it("新对话从不同服务商选择模型并应用 Effort 滑杆", async () => {
    const gateway = {
      ...deepSeek,
      settings: {
        ...deepSeek.settings,
        id: "gateway",
        name: "写作网关",
        provider: "compatible",
        base_url: "https://example.com/v1",
        model: "writing-demo",
      },
      endpoint: "https://example.com/v1/chat/completions",
    } satisfies client.AgentSettingsStatus;
    mocks.getAgentSettings.mockResolvedValue([deepSeek, gateway]);
    await click("写作助手");
    await click("新对话");
    expect(mocks.agentCreateSession).not.toHaveBeenCalled();
    await click("选择模型");
    expect(container.querySelector('[role="group"][aria-label="选择模型"]')?.textContent).toContain(
      "写作网关",
    );
    expect(container.querySelector('[role="group"][aria-label="写作网关"]')?.textContent).toContain(
      "writing-demo",
    );
    await click("writing-demo");
    await click("推理强度（Effort）");
    const slider = container.querySelector<HTMLInputElement>('aside form input[type="range"]');
    if (!slider) throw new Error("找不到推理强度滑杆");
    await click("细读 · 中");
    expect(slider.value).toBe("2");
    expect(slider.getAttribute("aria-valuetext")).toBe("中 · 细读");
    expect(
      container.querySelector('aside form button[aria-label="推理强度（Effort）"]')?.textContent,
    ).toBe("默认");
    await actAndFlush(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(slider, "3");
      slider.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click("应用");
    expect(
      container.querySelector('aside form button[aria-label="推理强度（Effort）"]')?.textContent,
    ).toBe("高");
    const input = container.querySelector<HTMLTextAreaElement>("aside form textarea");
    if (!input) throw new Error("找不到消息输入框");
    await actAndFlush(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(
        input,
        "继续写",
      );
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    mocks.agentCreateSession.mockRejectedValue(new Error("模拟会话创建失败"));
    await click("发送");
    expect(input.value).toBe("继续写");
    expect(mocks.agentCreateSession).toHaveBeenCalledExactlyOnceWith("1", "manuscript", {
      provider_id: "gateway",
      endpoint: gateway.endpoint,
      model: "writing-demo",
      effort: "high",
    });
  });

  it("切区后打开对应助手，并只加载该区域的会话历史", async () => {
    mocks.agentListSessions.mockImplementation((_workId, area: string) =>
      Promise.resolve([{ id: area, title: `历史 ${area}`, updated_at: "2026-11-24T12:00:00Z" }]),
    );

    for (const [tab, area, title] of [
      ["After", "manuscript", "写作助手"],
      ["Vague", "outline", "剧情助手"],
      ["Before", "entry", "创作助手"],
      ["全部资料", "material", "资料助手"],
      ["Forge", "board", "工作台助手"],
      ["Preference", "preference", "偏好助手"],
      ["After", "manuscript", "写作助手"],
    ] as const) {
      await click(tab);
      expect(container.querySelector("aside#writing-assistant:not([hidden])")).toBeNull();
      await click(title);
      const assistant = container.querySelector(`aside[aria-label="${title}"]:not([hidden])`);
      expect(assistant?.querySelector("h2")?.textContent).toBe(title);
      expect(assistant?.querySelector("li span[title]")?.textContent).toBe(`历史 ${area}`);
      expect(mocks.agentListSessions).toHaveBeenLastCalledWith("1", area);
    }
  });

  it("就地展开同名旧稿并保存到所选原路径", async () => {
    const navigation = container.querySelector('nav[aria-label="工作区分类"]');
    expect(
      Array.from(
        navigation?.querySelectorAll("button[aria-pressed]") ?? [],
        (item) => item.textContent,
      ),
    ).toEqual(["After", "Vague", "Before", "Forge", "Preference"]);
    const outlineIcon = navigation?.querySelector('button[title="Vague · 大纲"] svg');
    const manuscriptIcon = navigation?.querySelector('button[title="After · 正文"] svg');
    expect(outlineIcon?.getAttribute("width")).toBe("20");
    expect(manuscriptIcon).not.toBeNull();
    expect(outlineIcon?.innerHTML).not.toBe(manuscriptIcon?.innerHTML);
    expect(container.querySelector('[role="tree"]')).toBeNull();
    expect(container.textContent).not.toMatch(/作品结构|版本树/);

    await click("Vague");
    await click("大纲/_大纲.md");
    expect(container.querySelector('main [aria-label^="切换编辑与源码模式"]')).not.toBeNull();

    await click("After");
    expect(container.textContent).not.toContain("_大纲.md");
    expect(container.textContent).toContain("第一卷");
    expect(container.textContent).toContain("第二卷");
    expect(container.querySelector(`button[aria-label="${secondDraft}"]`)).toBeNull();
    await click("正文/第二卷");
    await click(secondDraft);
    expect(mocks.openFile).toHaveBeenLastCalledWith(secondDraft);

    registerEditorContentGetter(() => "只修改第二卷。");
    await actAndFlush(() => useEditorStore.getState().markDirtyFromEditor());
    await click("正文/第一卷");
    await click(firstDraft);
    expect(mocks.saveFile).toHaveBeenCalledWith(secondDraft, "只修改第二卷。", "hash-v1", "auto");
    expect(mocks.openFile).toHaveBeenLastCalledWith(firstDraft);
  });

  it("使用独立根目录图标，右键按条目类型显示操作", async () => {
    const manuscriptRoot = container.querySelector<HTMLButtonElement>(
      'section[aria-label="正文"] button',
    );
    if (!manuscriptRoot) throw new Error("找不到正文根目录");
    expect(manuscriptRoot.querySelector(".lucide-book-open-text")).not.toBeNull();
    const rootMenu = await openFileMenu(manuscriptRoot);
    expect(
      Array.from(rootMenu.querySelectorAll('[role="menuitem"]'), (item) => item.textContent),
    ).toEqual(["新建文稿", "新建文件夹"]);
    await actAndFlush(() => {
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      );
    });
    expect(document.body.contains(rootMenu)).toBe(false);
    expect(document.activeElement).toBe(manuscriptRoot);

    const parent = manuscriptFolders[0];
    if (!parent) throw new Error("缺少测试文件夹路径");
    const folder = container.querySelector<HTMLButtonElement>(`button[aria-label="${parent}"]`);
    if (!folder) throw new Error("找不到子文件夹");
    expect(folder.querySelector(".lucide-folder")).not.toBeNull();
    const folderMenu = await openFileMenu(folder);
    expect(
      Array.from(folderMenu.querySelectorAll('[role="menuitem"]'), (item) => item.textContent),
    ).toEqual(["新建文稿", "新建文件夹", "删除文件夹"]);
    await actAndFlush(() => {
      folderMenu.querySelector<HTMLButtonElement>('button[role="menuitem"]')?.click();
    });
    expect(container.querySelector("aside form")?.textContent).toContain(parent);
    await click("取消");

    const file = container.querySelector<HTMLButtonElement>(`button[aria-label="${firstDraft}"]`);
    if (!file) throw new Error("找不到展开的文稿");
    const fileMenu = await openFileMenu(file);
    expect(
      Array.from(fileMenu.querySelectorAll('[role="menuitem"]'), (item) => item.textContent),
    ).toEqual(["删除文件"]);
    expect(mocks.trashWorkEntry).not.toHaveBeenCalled();
    await actAndFlush(() => {
      file.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    });
    expect(document.body.contains(fileMenu)).toBe(false);

    await click("Vague");
    expect(container.querySelector('section[aria-label="大纲"] .lucide-list-tree')).not.toBeNull();
  });

  it("收起导航栏后保留原活动栏和区域切换", async () => {
    await click("收起文件树");
    expect(container.querySelector('aside[aria-label="After"]')?.getAttribute("aria-hidden")).toBe(
      "true",
    );
    await click("Vague");
    expect(container.querySelector('nav button[aria-pressed="true"]')?.textContent).toBe("Vague");
    await click("显示或隐藏作品目录");
    expect(container.querySelector('aside[aria-label="Vague"]')?.getAttribute("aria-hidden")).toBe(
      "false",
    );
    expect(container.querySelector('button[aria-label="大纲/_大纲.md"]')).not.toBeNull();
  });

  it("保留侧栏作品名并在双栏设置页切换模型配置和全局配色", async () => {
    mocks.testAgentConnection.mockResolvedValue("OK");
    const sidebar = container.querySelector('aside[aria-label="After"]');
    expect(sidebar?.querySelector("strong")?.textContent).toBe("雨城");
    expect(sidebar?.textContent).not.toContain("本地作品 · 只在你的磁盘上");

    const dialog = container.querySelector("dialog");
    if (!dialog) throw new Error("找不到设置页");
    // jsdom 暂未实现原生对话框的打开和关闭方法。
    dialog.showModal = () => {
      dialog.open = true;
    };
    dialog.close = () => {
      dialog.open = false;
    };

    await click("收起文件树");
    await click("设置");
    expect(dialog.open).toBe(true);
    const categories = dialog.querySelector('nav[aria-label="设置分类"]');
    expect(categories?.querySelector('[aria-current="page"]')?.textContent).toBe("模型配置");
    expect(dialog.querySelector("section:not([hidden]) h3")?.textContent).toBe("模型配置");
    expect(dialog.querySelector('select[name="provider"]')).not.toBeNull();
    expect(dialog.querySelector('input[name="endpoint"]')).not.toBeNull();
    expect(dialog.querySelector('[aria-label="API Key 状态"]')?.textContent).toContain("已录入");
    await click("测试连接");
    expect(dialog.querySelector('[aria-label="连接输出"]')?.textContent).toContain("OK");
    await click("模型列表");
    const model = dialog.querySelector<HTMLSelectElement>('select[name="model"]');
    const manual = [...dialog.querySelectorAll<HTMLInputElement>("label input")].find(
      (input) => input.closest("label")?.textContent === "手动添加模型 ID",
    );
    if (!model || !manual) throw new Error("找不到模型设置");
    await actAndFlush(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
        manual,
        "my-demo-model",
      );
      manual.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click("添加模型");
    await actAndFlush(() => {
      model.value = "my-demo-model";
      model.dispatchEvent(new Event("change", { bubbles: true }));
    });

    await click("配色");
    expect(categories?.querySelector('[aria-current="page"]')?.textContent).toBe("配色");
    expect(dialog.querySelectorAll("section[id]:not([hidden])")).toHaveLength(1);
    const darkPalette = dialog.querySelector<HTMLInputElement>(
      'section:not([hidden]) input[value="iris"]',
    );
    expect(darkPalette?.checked).toBe(false);
    await actAndFlush(() => darkPalette?.click());
    expect(darkPalette?.checked).toBe(true);
    expect(dialog.querySelectorAll('input[type="radio"]')).toHaveLength(6);
    expect(document.documentElement.dataset.theme).toBe("iris");
    expect(mocks.setTheme).toHaveBeenCalledExactlyOnceWith("iris");

    await click("模型配置");
    expect(dialog.querySelector("section:not([hidden]) h3")?.textContent).toBe("模型配置");
    expect(model.value).toBe("my-demo-model");

    await click("关闭设置");
    expect(dialog.open).toBe(false);
  });

  it("连续切换时立即应用最后选择，并在上次写入结束后保存", async () => {
    let finish: (() => void) | undefined;
    mocks.setTheme.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
    );
    await act(async () => {
      const { choose } = useThemeStore.getState();
      const saving = choose("iris");
      await choose("glacier");
      await choose("bamboo");
      expect(document.documentElement.dataset.theme).toBe("bamboo");
      expect(mocks.setTheme).toHaveBeenCalledTimes(1);
      finish?.();
      await saving;
    });
    expect(mocks.setTheme.mock.calls).toEqual([["iris"], ["bamboo"]]);
    expect(useThemeStore.getState().saving).toBe(false);
  });

  it("启动恢复本机配色，保存失败时恢复之前的主题并提示", async () => {
    mocks.getTheme.mockResolvedValue("lagoon");
    await act(async () => useThemeStore.getState().initialize());
    expect(document.documentElement.dataset.theme).toBe("lagoon");
    mocks.setTheme.mockRejectedValueOnce(new Error("write failed"));
    await act(async () => useThemeStore.getState().choose("bamboo"));
    expect(document.documentElement.dataset.theme).toBe("lagoon");
    expect(useThemeStore.getState().error).toContain("未能保存");
  });

  it("新服务商缺少名称时返回连接页并标记出错的输入框", async () => {
    const dialog = container.querySelector("dialog");
    if (!dialog) throw new Error("找不到设置页");
    dialog.showModal = () => {
      dialog.open = true;
    };
    await click("设置");
    await click("添加服务商");
    await click("高级设置");
    await click("保存模型配置");
    const invalid = dialog.querySelector(
      "[data-provider-panel]:not([hidden]) input[aria-invalid=true]",
    );
    expect(invalid).not.toBeNull();
    expect(document.activeElement).toBe(invalid);
    expect(dialog.querySelector('[role="alert"]')?.textContent).toContain("请输入服务商显示名称");
    expect(mocks.saveAgentSettings).not.toHaveBeenCalled();
  });

  it("新建独立服务商后获取模型和保存高级参数，原有服务商仍可打开", async () => {
    const baseUrl = "https://example.com/v1";
    const apiKey = "test-placeholder";
    mocks.saveAgentKey.mockResolvedValue({
      endpoint: `${baseUrl}/chat/completions`,
      has_key: true,
    });
    mocks.discoverAgentModels.mockResolvedValue(["writing-demo"]);
    mocks.saveAgentSettings.mockImplementation((settings: client.AgentSettings) =>
      Promise.resolve({
        settings,
        endpoint: `${baseUrl}/chat/completions`,
        has_key: true,
        key_required: true,
      }),
    );

    const dialog = container.querySelector("dialog");
    if (!dialog) throw new Error("找不到模型配置");
    dialog.showModal = () => {
      dialog.open = true;
    };
    await click("收起文件树");
    await click("设置");
    await click("添加服务商");
    const panel = dialog.querySelector("[data-provider-panel]:not([hidden])");
    const endpoint = panel?.querySelector<HTMLInputElement>('input[name="endpoint"]');
    const key = panel?.querySelector<HTMLInputElement>('input[type="password"]');
    const name = [...(panel?.querySelectorAll<HTMLInputElement>("label input") ?? [])].find(
      (input) => input.closest("label")?.textContent === "显示名称",
    );
    if (!panel || !endpoint || !key || !name) throw new Error("找不到新增服务商表单");
    await actAndFlush(() => {
      const value = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
      value?.set?.call(endpoint, baseUrl);
      endpoint.dispatchEvent(new Event("input", { bubbles: true }));
      value?.set?.call(name, "写作网关");
      name.dispatchEvent(new Event("input", { bubbles: true }));
    });
    key.value = apiKey;
    await click("保存密钥");

    const profileId: unknown = mocks.saveAgentKey.mock.calls[0]?.[0];
    if (typeof profileId !== "string") throw new Error("没有生成独立的服务商 ID");
    expect(profileId).not.toBe("legacy");
    expect(mocks.saveAgentKey).toHaveBeenCalledExactlyOnceWith(
      profileId,
      "compatible",
      baseUrl,
      apiKey,
    );
    expect(key.value).toBe("");
    expect(mocks.saveAgentSettings).not.toHaveBeenCalled();
    expect(panel.querySelector('[aria-label="API Key 状态"]')?.textContent).toContain("已录入");
    await click("模型列表");
    await click("获取模型列表");
    expect(mocks.discoverAgentModels).toHaveBeenCalledExactlyOnceWith(
      profileId,
      "compatible",
      baseUrl,
    );
    await click("添加模型 writing-demo");
    await click("高级设置");
    const timeout = [...panel.querySelectorAll<HTMLInputElement>('input[type="number"]')].find(
      (input) => input.closest("label")?.textContent === "请求超时（秒）",
    );
    if (!timeout) throw new Error("找不到高级参数");
    await actAndFlush(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
        timeout,
        "180",
      );
      timeout.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click("保存模型配置");
    expect(mocks.saveAgentSettings).toHaveBeenCalledExactlyOnceWith({
      id: profileId,
      name: "写作网关",
      provider: "compatible",
      base_url: baseUrl,
      model: "writing-demo",
      extra_models: ["writing-demo"],
      advanced: { temperature: null, max_output_tokens: null, timeout_seconds: 180 },
    });
    await click("DeepSeek");
    expect(
      dialog.querySelector<HTMLInputElement>(
        '[data-provider-panel]:not([hidden]) input[name="endpoint"]',
      )?.value,
    ).toBe("https://api.deepseek.com");
    await click("写作网关");
    expect(
      dialog.querySelector<HTMLInputElement>(
        '[data-provider-panel]:not([hidden]) input[name="endpoint"]',
      )?.value,
    ).toBe(baseUrl);
  });

  it("切到设定与其他非编辑区域时保留文稿并显示对应面板", async () => {
    await click("After");
    await click("正文/第一卷");
    await click(firstDraft);
    registerEditorContentGetter(() => "切换前保存。");
    await actAndFlush(() => useEditorStore.getState().markDirtyFromEditor());

    for (const [tab, label] of [
      ["Before", "设定"],
      ["全部资料", "资料与灵感"],
      ["Forge", "工作台"],
      ["Preference", "偏好"],
    ] as const) {
      await click(tab);
      expect(container.querySelector("main h1")?.textContent).toBe(label);
      expect(container.querySelector('main [aria-label^="切换编辑与源码模式"]')).toBeNull();
      expect(container.querySelector(`button[aria-label="新建文稿"]`)).toBeNull();
      expect(container.querySelector(`button[aria-label="新建文件夹"]`)).toBeNull();
      if (tab === "Before") {
        expect(container.querySelector('aside button[aria-label="设定/林晚.md"]')).toBeNull();
        expect(container.querySelector('main button[title="设定/林晚.md"]')?.textContent).toContain(
          "雨城译者",
        );
      }
    }

    expect(mocks.saveFile).toHaveBeenCalledWith(firstDraft, "切换前保存。", "hash-v1", "auto");
    await actAndFlush(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "s", ctrlKey: true }));
    });
    expect(mocks.saveFile).toHaveBeenCalledTimes(1);
    expect(mocks.openFile).toHaveBeenCalledTimes(1);

    await click("Vague");
    await click("大纲/_大纲.md");
    expect(container.querySelector('main [aria-label^="切换编辑与源码模式"]')).not.toBeNull();
  });

  it("Before 可收起设定分类，资料档案切换卷宗范围", async () => {
    await click("Before");
    const toggle = [...container.querySelectorAll("aside button")].find(
      (button) => button.textContent?.trim() === "设定分类",
    );
    const settingsSection = toggle?.closest("section");
    const materialsSection = container.querySelector('aside section[aria-label="资料档案"]');
    expect(settingsSection?.parentElement).toBe(materialsSection?.parentElement);
    expect(settingsSection?.querySelector("h2 button svg")).not.toBeNull();
    expect(materialsSection?.querySelector("h2 button svg")).not.toBeNull();
    expect(container.querySelector("aside")?.textContent).not.toContain("设定目录");
    expect(toggle?.getAttribute("aria-expanded")).toBe("true");
    await click("设定分类");
    expect(toggle?.getAttribute("aria-expanded")).toBe("false");
    await click("取材");
    expect(container.querySelector('nav button[aria-pressed="true"]')?.textContent).toBe("Before");
    expect(container.querySelector('main button[title="资料/取材/雨城旧报.md"]')).not.toBeNull();
    expect(container.querySelector('main button[title="资料/笔记.md"]')).toBeNull();
    expect(toggle?.getAttribute("aria-expanded")).toBe("false");
    await click("全部资料");
    expect(container.querySelector('main button[title="资料/笔记.md"]')).not.toBeNull();
  });

  it("输入后立即切区会保存最新内容，并等待保存完成", async () => {
    let finishSave: (() => void) | undefined;
    const saving = new Promise((resolve) => {
      finishSave = () => resolve({ new_hash: "hash-v2", saved_at: "2026-11-24T12:00:00Z" });
    });
    mocks.saveFile.mockReturnValueOnce(saving);
    await click("After");
    await click("正文/第一卷");
    await click(firstDraft);
    const paragraph = container.querySelector("main .ProseMirror p");
    expect(paragraph?.textContent).toBe("原来的正文。");
    await actAndFlush(() => {
      if (paragraph?.firstChild instanceof Text) paragraph.firstChild.appendData("刚加的一句。");
    });

    await click("Before");
    expect(mocks.saveFile).toHaveBeenCalledWith(
      firstDraft,
      expect.stringContaining("刚加的一句。"),
      "hash-v1",
      "auto",
    );
    expect(container.querySelector('nav button[aria-pressed="true"]')?.textContent).toBe("After");
    expect(container.querySelector("main .ProseMirror")?.textContent).toContain("刚加的一句。");

    await actAndFlush(() => finishSave?.());
    expect(container.querySelector("main h1")?.textContent).toBe("设定");
  });

  it("打开的正文被外部移到设定时退出正文编辑并显示设定卡", async () => {
    await click("After");
    await click("正文/第一卷");
    await click(firstDraft);
    const movedPath = "设定/雨夜.md";
    const folders = [{ id: "entry", directory: "设定", files: [movedPath], directories: [] }];
    mocks.listWorkFolders.mockResolvedValue(folders);
    mocks.listEntryCards.mockResolvedValue([{ path: movedPath, title: null, summary: null }]);
    await actAndFlush(() => {
      mocks.listeners.get("fs:renamed")?.({ payload: { from: firstDraft, to: movedPath } });
    });
    expect(container.querySelector("main h1")?.textContent).toBe("设定");
    expect(container.querySelector("main .ProseMirror")).toBeNull();
    expect(container.querySelector(`main button[title="${movedPath}"]`)?.textContent).toContain(
      "雨夜",
    );
    expect(mocks.saveFile).not.toHaveBeenCalled();
  });

  it("外部新增文稿时刷新列表并保留当前文稿", async () => {
    await click("After");
    await click("正文/第二卷");
    await click(secondDraft);
    const newDraft = "正文/晴天.md";
    mocks.listWorkFolders.mockResolvedValueOnce([manuscript([firstDraft, secondDraft, newDraft])]);
    await actAndFlush(() => {
      mocks.listeners.get("fs:changed")?.({ payload: { path: newDraft, kind: "created" } });
    });
    expect(
      container.querySelector(`button[aria-label="${secondDraft}"]`)?.getAttribute("aria-current"),
    ).toBe("true");
    expect(container.querySelector(`button[aria-label="${newDraft}"]`)).not.toBeNull();
    expect(mocks.openFile).toHaveBeenCalledTimes(1);
  });

  it("在正文子目录中新建文件夹和 Markdown 文稿", async () => {
    const parent = "正文/第一卷";
    const path = `${parent}/新稿.md`;
    mocks.createWorkDraft.mockResolvedValue({
      file_id: "new-draft",
      path,
      content: "",
      base_hash: "empty-hash",
      encoding: "UTF-8",
      has_bom: false,
      line_ending: "lf",
      read_only: false,
    });
    mocks.createWorkFolder.mockResolvedValue(undefined);
    const createdFolder = `${parent}/第二幕`;
    mocks.listWorkFolders.mockResolvedValueOnce([
      manuscript([firstDraft, secondDraft], [...manuscriptFolders, createdFolder]),
    ]);
    await click(`新建文件夹：${parent}`);
    await enterName("第二幕");
    await click("创建");
    expect(mocks.createWorkFolder).toHaveBeenCalledWith("manuscript", "第二幕", parent);
    expect(container.querySelector(`button[aria-label="${createdFolder}"]`)).not.toBeNull();

    await click(`新建文稿：${parent}`);
    await enterName("新稿");
    await click("创建");
    expect(mocks.createWorkDraft).toHaveBeenCalledWith("manuscript", "新稿", parent);
    expect(useEditorStore.getState().activePath).toBe(path);
    expect(mocks.openFile).not.toHaveBeenCalled();
  });

  it("确认回收目录前列出子项并保护正在编辑的文稿", async () => {
    const parent = "正文/第一卷";
    const entries = [
      { path: parent, is_dir: true },
      { path: firstDraft, is_dir: false },
    ];
    mocks.previewWorkTrash.mockResolvedValue(entries);
    mocks.trashWorkEntry.mockResolvedValue(undefined);
    const dialog = container.querySelector<HTMLDialogElement>("aside dialog");
    if (!dialog) throw new Error("找不到删除确认");
    dialog.showModal = () => {
      dialog.open = true;
    };
    dialog.close = () => {
      dialog.open = false;
    };

    await click(parent);
    await click(firstDraft);
    registerEditorContentGetter(() => "需要先保存的内容。");
    await actAndFlush(() => useEditorStore.getState().markDirtyFromEditor());
    await click(`删除文件夹：${parent}`);
    expect(dialog.textContent).toContain(firstDraft);
    await click("取消");
    expect(mocks.trashWorkEntry).not.toHaveBeenCalled();

    await click(`删除文件夹：${parent}`);
    mocks.saveFile.mockRejectedValueOnce(new Error("磁盘忙"));
    await click("移入回收站");
    expect(mocks.trashWorkEntry).not.toHaveBeenCalled();
    expect(useEditorStore.getState().activePath).toBe(firstDraft);

    await click(`删除文件夹：${parent}`);
    await click("移入回收站");
    expect(mocks.trashWorkEntry).toHaveBeenCalledWith("manuscript", parent, entries);
    expect(useEditorStore.getState().activePath).toBeNull();
  });

  it("保存失败或输入法组合期间留在当前正文", async () => {
    await click("After");
    await click("正文/第一卷");
    await click(firstDraft);
    registerEditorContentGetter(() => "还在编辑。");
    await actAndFlush(() => {
      useEditorStore.getState().markDirtyFromEditor();
      useEditorStore.getState().setComposing(true);
    });
    await click("Vague");
    expect(mocks.saveFile).not.toHaveBeenCalled();
    expect(container.querySelector('nav button[aria-pressed="true"]')?.textContent).toBe("After");

    mocks.saveFile.mockRejectedValue(new Error("磁盘忙"));
    await actAndFlush(() => useEditorStore.getState().setComposing(false));
    await click("Before");
    expect(container.querySelector('nav button[aria-pressed="true"]')?.textContent).toBe("After");
    expect(
      container.querySelector(`button[aria-label="${firstDraft}"]`)?.getAttribute("aria-current"),
    ).toBe("true");
    expect(container.querySelector("main h1")).toBeNull();
    expect(container.textContent).toContain("磁盘忙");
  });

  it("上一份文稿保存失败时保留编辑内容和当前路径", async () => {
    await click("After");
    await click("正文/第一卷");
    await click(firstDraft);
    mocks.saveFile.mockRejectedValue(new Error("磁盘忙"));
    registerEditorContentGetter(() => "等保存成功再切换。");
    await actAndFlush(() => useEditorStore.getState().markDirtyFromEditor());
    await click("正文/第二卷");
    await click(secondDraft);
    expect(mocks.openFile).toHaveBeenCalledTimes(1);
    expect(useEditorStore.getState().dirty).toBe(true);
    expect(container.textContent).toContain("磁盘忙");
  });

  it("propose_patch 展示变更对比并支持点击停止生成中断本轮", async () => {
    const hash = "c".repeat(64);
    mockAgentConversation();
    mocks.agentComplete
      .mockResolvedValueOnce(agentToolReply("read_file", { path: firstDraft }))
      .mockResolvedValueOnce(
        agentToolReply("propose_patch", {
          path: firstDraft,
          base_hash: hash,
          edits: [{ old_text: "旧句。", new_text: "新句。" }],
        }),
      )
      .mockResolvedValueOnce(JSON.stringify({ role: "assistant", content: "局部修改已准备。" }));
    mocks.agentReadFile.mockResolvedValue({ text: "旧句。", hash, read_only: false });
    mocks.agentApplyChange.mockResolvedValueOnce(firstDraft);
    mocks.agentProposeChange.mockResolvedValue({
      id: "patch-1",
      kind: "edit",
      path: firstDraft,
      before: "旧句。",
      after: "新句。",
      diff: "--- 正文/第一卷/雨夜.md\n+++ 正文/第一卷/雨夜.md\n-旧句。\n+新句。\n",
    });

    await click("写作助手");
    await click("新对话");
    await sendAgentMessage("局部润色");
    await click("允许一次");
    await click("允许一次");
    const assistant = container.querySelector('aside[aria-label="写作助手"]');
    expect(assistant?.querySelector('pre[aria-label="变更对比"]')?.textContent).toContain("+新句。");
    await click("确认并应用");
    expect(mocks.agentApplyChange).toHaveBeenCalledExactlyOnceWith("1", "manuscript", "patch-1", {
      kind: "write",
    });

    let resolvePending: ((value: string) => void) | undefined;
    mocks.agentComplete.mockImplementationOnce(
      () =>
        new Promise<string>((resolve) => {
          resolvePending = resolve;
        }),
    );
    await sendAgentMessage("长任务");
    const stopButton = assistant?.querySelector<HTMLButtonElement>('button[aria-label="停止生成"]');
    expect(stopButton).not.toBeNull();
    await actAndFlush(() => {
      stopButton?.click();
    });
    resolvePending?.(JSON.stringify({ role: "assistant", content: "迟到回复" }));
    await actAndFlush(() => {});
    expect(assistant?.textContent).toContain("已停止本轮执行。");
    expect(assistant?.textContent).not.toContain("迟到回复");
  });
});
