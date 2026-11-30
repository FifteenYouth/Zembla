import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as client from "../ipc/client";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const mocks = vi.hoisted(() => ({
  openWork: vi.fn(),
  recentWorks: vi.fn(),
  listWorkFolders: vi.fn(),
  createWorkDraft: vi.fn(),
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
  createWorkDraft: mocks.createWorkDraft,
  openFile: mocks.openFile,
  saveFile: mocks.saveFile,
}));

import { App } from "./App";
import { registerEditorContentGetter, useEditorStore } from "../features/editor/store";

const firstDraft = "正文/第一卷/雨夜.md";
const secondDraft = "正文/第二卷/雨夜.md";

let container: HTMLDivElement;
let root: Root;

beforeEach(async () => {
  vi.resetAllMocks();
  useEditorStore.getState().clearEditor();
  mocks.recentWorks.mockResolvedValue([]);
  mocks.select.mockResolvedValue("D:\\雨城");
  mocks.openWork.mockResolvedValue({
    id: "1",
    title: "雨城",
    read_only: false,
    recent_saved: true,
  });
  mocks.listWorkFolders.mockResolvedValue([
    { id: "outline", files: ["大纲/_大纲.md"] },
    { id: "manuscript", files: [firstDraft, secondDraft] },
    { id: "entry", files: [] },
    { id: "material", files: [] },
    { id: "guide", files: [] },
    { id: "board", files: [] },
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
    (item) => item.textContent?.trim() === label || item.getAttribute("aria-label") === label,
  );
  expect(button, label).toBeDefined();
  await actAndFlush(() => button?.click());
}

describe("一级目录导航", () => {
  it("平铺显示同名旧稿并保存到所选原路径", async () => {
    const navigation = container.querySelector('nav[aria-label="作品目录"]');
    expect(
      Array.from(navigation?.querySelectorAll("button") ?? [], (item) => item.textContent),
    ).toEqual(["大纲", "正文", "设定", "资料", "指南", "工作台"]);
    expect(container.querySelector('[role="tree"]')).toBeNull();
    expect(container.textContent).not.toMatch(/Preference|作品结构|版本树/);

    await click("正文");
    expect(container.textContent).toContain("第一卷");
    expect(container.textContent).toContain("第二卷");
    await click(secondDraft);
    expect(mocks.openFile).toHaveBeenLastCalledWith(secondDraft);

    registerEditorContentGetter(() => "只修改第二卷。");
    await actAndFlush(() => useEditorStore.getState().markDirtyFromEditor());
    await click(firstDraft);
    expect(mocks.saveFile).toHaveBeenCalledWith(secondDraft, "只修改第二卷。", "hash-v1", "auto");
    expect(mocks.openFile).toHaveBeenLastCalledWith(firstDraft);
  });

  it("外部新增文稿时刷新列表并保留当前文稿", async () => {
    await click("正文");
    await click(secondDraft);
    const newDraft = "正文/晴天.md";
    mocks.listWorkFolders.mockResolvedValueOnce([
      { id: "manuscript", files: [firstDraft, secondDraft, newDraft] },
    ]);
    await actAndFlush(() => {
      mocks.listeners.get("fs:changed")?.({ payload: { path: newDraft, kind: "created" } });
    });
    expect(
      container.querySelector(`button[aria-label="${secondDraft}"]`)?.getAttribute("aria-current"),
    ).toBe("true");
    expect(container.querySelector(`button[aria-label="${newDraft}"]`)).not.toBeNull();
    expect(mocks.openFile).toHaveBeenCalledTimes(1);
  });

  it("从正文目录创建独立文稿并立即打开", async () => {
    const path = "正文/新稿.md";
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
    await click("正文");
    await click("新建文稿");
    const input = container.querySelector<HTMLInputElement>("#draft-title");
    expect(input).not.toBeNull();
    const valueProperty = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
    await actAndFlush(() => {
      valueProperty?.set?.call(input, "新稿");
      input?.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click("创建");
    expect(mocks.createWorkDraft).toHaveBeenCalledWith("manuscript", "新稿");
    expect(useEditorStore.getState().activePath).toBe(path);
    expect(mocks.openFile).not.toHaveBeenCalled();
  });

  it("上一份文稿保存失败时保留编辑内容和当前路径", async () => {
    await click("正文");
    await click(firstDraft);
    mocks.saveFile.mockRejectedValue(new Error("磁盘忙"));
    registerEditorContentGetter(() => "等保存成功再切换。");
    await actAndFlush(() => useEditorStore.getState().markDirtyFromEditor());
    await click(secondDraft);
    expect(mocks.openFile).toHaveBeenCalledTimes(1);
    expect(useEditorStore.getState().dirty).toBe(true);
    expect(container.textContent).toContain("磁盘忙");
  });
});
