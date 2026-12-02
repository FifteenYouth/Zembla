import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as ClientModule from "../../ipc/client";

const ipcMocks = vi.hoisted(() => ({
  openFile: vi.fn(),
  saveFile: vi.fn(),
  confirmAppClose: vi.fn(),
}));

vi.mock("../../ipc/client", async (importOriginal) => {
  const actual = await importOriginal<typeof ClientModule>();
  return {
    ...actual,
    openFile: ipcMocks.openFile,
    saveFile: ipcMocks.saveFile,
    confirmAppClose: ipcMocks.confirmAppClose,
  };
});

import { registerEditorContentGetter, useEditorStore } from "./store";

function openedFile(content: string) {
  return {
    file_id: "f1",
    path: "正文/01-雨夜.md",
    content,
    base_hash: "hash-v1",
    encoding: "UTF-8",
    has_bom: false,
    line_ending: "lf" as const,
    read_only: false,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  registerEditorContentGetter(null);
  useEditorStore.getState().clearEditor();
  useEditorStore.getState().setWorkReadOnly(false);
  useEditorStore.setState({ editorMode: "source", composing: false });
});

describe("切到工作面板前的收尾（T4.0a）", () => {
  it("有未保存修改时先保存，并把编辑器里的最新正文收回 store", async () => {
    ipcMocks.openFile.mockResolvedValue(openedFile("第一段。"));
    ipcMocks.saveFile.mockResolvedValue({
      path: "正文/01-雨夜.md",
      new_hash: "hash-v2",
      bytes_written: true,
      snapshot_created: true,
      saved_at: "2026-11-24T12:00:00Z",
    });

    await useEditorStore.getState().openTargetFile("正文/01-雨夜.md");
    const live = "第一段。\n新增第二段。";
    registerEditorContentGetter(() => live);
    useEditorStore.getState().markDirtyFromEditor();

    const ok = await useEditorStore.getState().flushBeforePanelSwitch();

    expect(ok).toBe(true);
    expect(ipcMocks.saveFile).toHaveBeenCalledTimes(1);
    expect(useEditorStore.getState().initialContent).toBe(live);
    expect(useEditorStore.getState().dirty).toBe(false);
  });

  it("保存失败时返回 false，界面必须留在原处", async () => {
    ipcMocks.openFile.mockResolvedValue(openedFile("第一段。"));
    ipcMocks.saveFile.mockRejectedValue(new Error("磁盘忙"));

    await useEditorStore.getState().openTargetFile("正文/01-雨夜.md");
    registerEditorContentGetter(() => "第一段。改过。");
    useEditorStore.getState().markDirtyFromEditor();

    const ok = await useEditorStore.getState().flushBeforePanelSwitch();

    expect(ok).toBe(false);
    expect(useEditorStore.getState().dirty).toBe(true);
  });

  it("组合输入期间不切走", async () => {
    ipcMocks.openFile.mockResolvedValue(openedFile("第一段。"));
    await useEditorStore.getState().openTargetFile("正文/01-雨夜.md");
    useEditorStore.setState({ composing: true });

    const ok = await useEditorStore.getState().flushBeforePanelSwitch();

    expect(ok).toBe(false);
    expect(ipcMocks.saveFile).not.toHaveBeenCalled();
  });

  it("没有打开任何文件时也能安全通过", async () => {
    const ok = await useEditorStore.getState().flushBeforePanelSwitch();
    expect(ok).toBe(true);
    expect(useEditorStore.getState().initialContent).toBeNull();
  });
});
