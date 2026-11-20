import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppErrorException } from "../../ipc/client";
import type * as ClientModule from "../../ipc/client";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const ipcMocks = vi.hoisted(() => ({
  openFile: vi.fn(),
  saveFile: vi.fn(),
  createManuscriptFile: vi.fn(),
  convertFileToUtf8: vi.fn(),
  resolveFileConflict: vi.fn(),
  confirmAppClose: vi.fn(),
}));

vi.mock("../../ipc/client", async (importOriginal) => {
  const actual = await importOriginal<typeof ClientModule>();
  return {
    ...actual,
    openFile: ipcMocks.openFile,
    saveFile: ipcMocks.saveFile,
    createManuscriptFile: ipcMocks.createManuscriptFile,
    convertFileToUtf8: ipcMocks.convertFileToUtf8,
    resolveFileConflict: ipcMocks.resolveFileConflict,
    confirmAppClose: ipcMocks.confirmAppClose,
  };
});

import { syntaxTree } from "@codemirror/language";
import { markdown } from "@codemirror/lang-markdown";
import { EditorState } from "@codemirror/state";
import { StatusBar } from "../../app/StatusBar";
import { EditorPane } from "./EditorPane";
import { computeWikilinkRanges } from "./wikilink-decorations";
import { frontmatterExtension, wikilinkExtension, zemblaSourceHighlight } from "./markdown-source";
import { registerEditorContentGetter, useEditorStore } from "./store";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  useEditorStore.getState().clearEditor();
  useEditorStore.getState().setWorkReadOnly(false);
  useEditorStore.setState({ editorMode: "source", paragraphIndent: true });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  vi.useRealTimers();
  await act(async () => {
    root.unmount();
    await Promise.resolve();
  });
  registerEditorContentGetter(null);
  container.remove();
});

describe("EditorPane & EditorStore (T3.1 & T3.3)", () => {
  it("opens file in CodeMirror, autosaves after 1500ms, and updates baseHash", async () => {
    ipcMocks.openFile.mockResolvedValue({
      file_id: "f1",
      path: "正文/01-雨夜.md",
      content: "# 雨夜\n\n第一段。",
      base_hash: "hash-v1",
      encoding: "UTF-8",
      has_bom: true,
      line_ending: "crlf",
      read_only: false,
    });
    ipcMocks.saveFile.mockResolvedValue({
      path: "正文/01-雨夜.md",
      new_hash: "hash-v2",
      bytes_written: true,
      snapshot_created: true,
      saved_at: "2026-11-18T11:20:00Z",
    });

    await act(async () => {
      root.render(<EditorPane />);
      await useEditorStore.getState().openTargetFile("正文/01-雨夜.md");
      await Promise.resolve();
    });

    const cmText = container.querySelector(".cm-content")?.textContent ?? "";
    expect(cmText).toContain("第一段。");

    const liveDoc = "# 雨夜\n\n第一段。\n新增第二段。";
    registerEditorContentGetter(() => liveDoc);

    await act(async () => {
      useEditorStore.getState().markDirtyFromEditor();
      await vi.advanceTimersByTimeAsync(1500);
    });

    expect(ipcMocks.saveFile).toHaveBeenCalledWith(
      "正文/01-雨夜.md",
      liveDoc,
      "hash-v1",
      "auto",
    );
    expect(useEditorStore.getState().baseHash).toBe("hash-v2");
    expect(useEditorStore.getState().dirty).toBe(false);
  });

  it("pauses autosave during IME composition and resumes after compositionend", async () => {
    ipcMocks.openFile.mockResolvedValue({
      file_id: "f1",
      path: "正文/01-雨夜.md",
      content: "原文",
      base_hash: "hash-1",
      encoding: "UTF-8",
      has_bom: false,
      line_ending: "lf",
      read_only: false,
    });
    ipcMocks.saveFile.mockResolvedValue({
      path: "正文/01-雨夜.md",
      new_hash: "hash-2",
      bytes_written: true,
      snapshot_created: false,
      saved_at: "2026-11-18T11:21:00Z",
    });

    await act(async () => {
      root.render(<EditorPane />);
      await useEditorStore.getState().openTargetFile("正文/01-雨夜.md");
    });

    registerEditorContentGetter(() => "原文中文输入");

    await act(async () => {
      useEditorStore.getState().setComposing(true);
      useEditorStore.getState().markDirtyFromEditor();
      await vi.advanceTimersByTimeAsync(3000);
    });

    expect(ipcMocks.saveFile).not.toHaveBeenCalled();

    await act(async () => {
      useEditorStore.getState().setComposing(false);
      await vi.advanceTimersByTimeAsync(1500);
    });

    expect(ipcMocks.saveFile).toHaveBeenCalledTimes(1);
    expect(ipcMocks.saveFile).toHaveBeenCalledWith(
      "正文/01-雨夜.md",
      "原文中文输入",
      "hash-1",
      "auto",
    );
  });

  it("displays 3-option conflict dialog on CONFLICT and resolves keep_both / keep_editor / use_disk (T3.5)", async () => {
    ipcMocks.openFile.mockResolvedValue({
      file_id: "f1",
      path: "正文/01-雨夜.md",
      content: "旧版本",
      base_hash: "hash-1",
      encoding: "UTF-8",
      has_bom: false,
      line_ending: "lf",
      read_only: false,
    });
    ipcMocks.saveFile.mockRejectedValue(
      new AppErrorException({
        code: "CONFLICT",
        message: "文件已被外部修改，当前编辑内容与磁盘不一致。",
        detail: null,
      }),
    );
    ipcMocks.resolveFileConflict.mockResolvedValue({
      file: {
        file_id: "f1",
        path: "正文/01-雨夜.md",
        content: "本地编辑",
        base_hash: "hash-both",
        encoding: "UTF-8",
        has_bom: false,
        line_ending: "lf",
        read_only: false,
      },
      saved_copy_path: "正文/01-雨夜.外部修改.md",
      saved_at: "2026-11-20T11:30:00Z",
    });

    await act(async () => {
      root.render(<EditorPane />);
      await useEditorStore.getState().openTargetFile("正文/01-雨夜.md");
    });

    registerEditorContentGetter(() => "本地编辑");
    await act(async () => {
      useEditorStore.getState().markDirtyFromEditor();
      await useEditorStore.getState().saveCurrent("manual");
    });

    const dialog = container.querySelector('[data-testid="external-conflict-dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog?.textContent).toContain("保留编辑器内容");
    expect(dialog?.textContent).toContain("采用磁盘内容");
    expect(dialog?.textContent).toContain("两边都保留");

    const keepBothBtn = Array.from(dialog?.querySelectorAll("button") ?? []).find((b) =>
      b.textContent?.includes("两边都保留"),
    );
    await act(async () => {
      keepBothBtn?.click();
      await Promise.resolve();
    });

    expect(ipcMocks.resolveFileConflict).toHaveBeenCalledWith(
      "正文/01-雨夜.md",
      "本地编辑",
      "keep_both",
    );
    expect(useEditorStore.getState().baseHash).toBe("hash-both");
    expect(container.querySelector('[data-testid="external-change-notice"]')?.textContent).toContain(
      "正文/01-雨夜.外部修改.md",
    );
  });

  it("auto-reloads clean file on external modification and skips reload when hash is unchanged (T3.5)", async () => {
    ipcMocks.openFile
      .mockResolvedValueOnce({
        file_id: "f1",
        path: "正文/01-雨夜.md",
        content: "原始文本",
        base_hash: "hash-same",
        encoding: "UTF-8",
        has_bom: false,
        line_ending: "lf",
        read_only: false,
      })
      .mockResolvedValueOnce({
        file_id: "f1",
        path: "正文/01-雨夜.md",
        content: "原始文本",
        base_hash: "hash-same",
        encoding: "UTF-8",
        has_bom: false,
        line_ending: "lf",
        read_only: false,
      })
      .mockResolvedValueOnce({
        file_id: "f1",
        path: "正文/01-雨夜.md",
        content: "外部更新后的文本",
        base_hash: "hash-external",
        encoding: "UTF-8",
        has_bom: false,
        line_ending: "lf",
        read_only: false,
      });

    await act(async () => {
      root.render(<EditorPane />);
      await useEditorStore.getState().openTargetFile("正文/01-雨夜.md");
    });

    const seqBefore = useEditorStore.getState().loadSeq;
    // 哈希未变（如系统触碰元数据）：绝不重载编辑器，避免光标跳动。
    await act(async () => {
      await useEditorStore.getState().handleExternalFileChanged("正文/01-雨夜.md", "modified");
    });
    expect(useEditorStore.getState().loadSeq).toBe(seqBefore);
    expect(container.querySelector('[data-testid="external-change-notice"]')).toBeNull();

    // 哈希确实变化且编辑器无未保存改动：自动重载并显示提示。
    await act(async () => {
      await useEditorStore.getState().handleExternalFileChanged("正文/01-雨夜.md", "modified");
    });
    expect(useEditorStore.getState().baseHash).toBe("hash-external");
    expect(container.querySelector(".cm-content")?.textContent).toContain("外部更新后的文本");
    expect(container.querySelector('[data-testid="external-change-notice"]')?.textContent).toContain(
      "已自动重新加载",
    );

    // 若编辑器有未保存修改时再次收到外部事件：弹出三选项冲突框，不覆盖内存内容。
    await act(async () => {
      useEditorStore.getState().markDirtyFromEditor();
      await useEditorStore.getState().handleExternalFileChanged("正文/01-雨夜.md", "modified");
    });
    expect(container.querySelector('[data-testid="external-conflict-dialog"]')).not.toBeNull();
  });

  it("shows read-only encoding banner for non-UTF-8 files and converts on click", async () => {
    ipcMocks.openFile.mockResolvedValue({
      file_id: "f-gbk",
      path: "资料/笔记/旧稿.md",
      content: "旧编码文本",
      base_hash: "hash-gbk",
      encoding: "GBK",
      has_bom: false,
      line_ending: "crlf",
      read_only: true,
    });
    ipcMocks.convertFileToUtf8.mockResolvedValue({
      file_id: "f-gbk",
      path: "资料/笔记/旧稿.md",
      content: "旧编码文本",
      base_hash: "hash-utf8",
      encoding: "UTF-8",
      has_bom: false,
      line_ending: "crlf",
      read_only: false,
    });

    await act(async () => {
      root.render(<EditorPane />);
      await useEditorStore.getState().openTargetFile("资料/笔记/旧稿.md");
    });

    expect(container.textContent).toContain("该文件不是 UTF-8 编码（猜测为 GBK），转换后才能编辑。");

    const convertBtn = Array.from(container.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("转换为 UTF-8"),
    );
    await act(async () => {
      convertBtn?.click();
      await Promise.resolve();
    });

    expect(ipcMocks.convertFileToUtf8).toHaveBeenCalledWith("资料/笔记/旧稿.md");
    expect(useEditorStore.getState().fileReadOnly).toBe(false);
    expect(useEditorStore.getState().encoding).toBe("UTF-8");
  });

  it("flushes dirty changes before confirming window close and prompts on save failure", async () => {
    ipcMocks.openFile.mockResolvedValue({
      file_id: "f1",
      path: "正文/01-雨夜.md",
      content: "初始",
      base_hash: "hash-1",
      encoding: "UTF-8",
      has_bom: false,
      line_ending: "lf",
      read_only: false,
    });
    ipcMocks.saveFile.mockResolvedValueOnce({
      path: "正文/01-雨夜.md",
      new_hash: "hash-2",
      bytes_written: true,
      snapshot_created: false,
      saved_at: "2026-11-18T11:25:00Z",
    });
    ipcMocks.confirmAppClose.mockResolvedValue(null);

    await act(async () => {
      root.render(<EditorPane />);
      await useEditorStore.getState().openTargetFile("正文/01-雨夜.md");
    });

    registerEditorContentGetter(() => "关闭前修改");
    await act(async () => {
      useEditorStore.getState().markDirtyFromEditor();
      await useEditorStore.getState().handleCloseRequested();
    });

    expect(ipcMocks.saveFile).toHaveBeenCalledTimes(1);
    expect(ipcMocks.confirmAppClose).toHaveBeenCalledTimes(1);

    ipcMocks.saveFile.mockRejectedValueOnce(new Error("disk busy"));
    await act(async () => {
      useEditorStore.getState().markDirtyFromEditor();
      await useEditorStore.getState().handleCloseRequested();
    });

    expect(useEditorStore.getState().closePendingPrompt).toBe(true);
    expect(ipcMocks.confirmAppClose).toHaveBeenCalledTimes(1);
  });

  it("parses YAML frontmatter without SetextHeading2 and removes heading underline", () => {
    const doc = [
      "---",
      "status: done",
      'pov: "[[林晚]]"',
      "---",
      "",
      "# 旧书店",
      "",
      "- [[陈溯]]与 `[[代码]]`。",
    ].join("\n");
    const state = EditorState.create({
      doc,
      extensions: [markdown({ extensions: [frontmatterExtension, wikilinkExtension] })],
    });
    const nodeNames: string[] = [];
    syntaxTree(state).iterate({
      enter: (node) => {
        nodeNames.push(node.name);
      },
    });
    expect(nodeNames).toContain("Frontmatter");
    expect(nodeNames).not.toContain("SetextHeading2");
    expect(nodeNames).toContain("ATXHeading1");
    expect(nodeNames.filter((n) => n === "Wikilink")).toHaveLength(1);
    expect(
      zemblaSourceHighlight.specs.filter((spec) => spec.textDecoration === "underline"),
    ).toHaveLength(0);
  });

  it("extracts frontmatter into PropertiesBar, hides raw YAML from editor, and preserves it on save", async () => {
    const rawDoc = [
      "---",
      "# 保留注释",
      "status: done",
      'pov: "[[林晚]]"',
      'characters: ["[[林晚]]", "[[陈溯]]"]',
      'places: ["[[旧书店]]"]',
      "---",
      "",
      "# 旧书店",
      "",
      "- 门铃铜片已经氧化。",
    ].join("\n");

    ipcMocks.openFile.mockResolvedValue({
      file_id: "f-ch2",
      path: "大纲/01-初入雨城/01-抵达之前/02-旧书店.md",
      content: rawDoc,
      base_hash: "hash-ch2-1",
      encoding: "UTF-8",
      has_bom: false,
      line_ending: "lf",
      read_only: false,
    });
    ipcMocks.saveFile.mockResolvedValue({
      path: "大纲/01-初入雨城/01-抵达之前/02-旧书店.md",
      new_hash: "hash-ch2-2",
      bytes_written: true,
      snapshot_created: true,
      saved_at: "2026-11-20T06:30:00Z",
    });

    await act(async () => {
      root.render(<EditorPane />);
      await useEditorStore
        .getState()
        .openTargetFile("大纲/01-初入雨城/01-抵达之前/02-旧书店.md");
      await Promise.resolve();
    });

    const cmText = container.querySelector(".cm-content")?.textContent ?? "";
    expect(cmText).toContain("# 旧书店");
    expect(cmText).not.toContain("status: done");
    expect(cmText).not.toContain('pov: "[[林晚]]"');

    const propBar = container.querySelector('[data-testid="frontmatter-properties-bar"]');
    expect(propBar?.textContent).toContain("文档属性");
    expect(propBar?.textContent).toContain("定稿");
    expect(propBar?.textContent).toContain("林晚");
    expect(propBar?.textContent).toContain("陈溯");
    expect(propBar?.textContent).toContain("旧书店");

    const toggleBtn = propBar?.querySelector<HTMLButtonElement>("button[aria-expanded]");
    await act(async () => {
      toggleBtn?.click();
      await Promise.resolve();
    });
    const revisingRadio = Array.from(
      propBar?.querySelectorAll<HTMLButtonElement>('button[role="radio"]') ?? [],
    ).find((b) => b.textContent?.includes("修改中"));
    expect(revisingRadio).toBeTruthy();

    await act(async () => {
      revisingRadio?.click();
      await vi.advanceTimersByTimeAsync(1500);
    });

    expect(ipcMocks.saveFile).toHaveBeenCalledTimes(1);
    const savedContent = ipcMocks.saveFile.mock.calls[0]?.[1] as string;
    expect(savedContent).toContain("# 保留注释");
    expect(savedContent).toContain("status: revising");
    expect(savedContent).toContain('pov: "[[林晚]]"');
    expect(savedContent.endsWith("# 旧书店\n\n- 门铃铜片已经氧化。")).toBe(true);
  });

  it("keeps invalid frontmatter in CodeMirror and shows warning notice", async () => {
    const broken = "---\ntitle: [unclosed\n---\n\n# 正文";
    ipcMocks.openFile.mockResolvedValue({
      file_id: "f-broken",
      path: "大纲/01-坏文件.md",
      content: broken,
      base_hash: "hash-broken",
      encoding: "UTF-8",
      has_bom: false,
      line_ending: "lf",
      read_only: false,
    });

    await act(async () => {
      root.render(<EditorPane />);
      await useEditorStore.getState().openTargetFile("大纲/01-坏文件.md");
      await Promise.resolve();
    });

    expect(container.textContent).toContain("文档属性（frontmatter）格式有误");
    expect(container.querySelector(".cm-content")?.textContent).toContain("title: [unclosed");
  });

  it("keeps unmodified bytes exact when saving in Milkdown Edit Mode and toggles mode cleanly (T3.3)", async () => {
    vi.useRealTimers();
    // 包含混用列表符 * 和 +；未修改直接保存或往返切换时必须逐字节保留原文本。
    const rawUnnormalized = "# 混合格式\n\n* 第一项\n+ 第二项\n\n见[[林晚]]。";
    ipcMocks.openFile.mockResolvedValue({
      file_id: "f-edit",
      path: "正文/01-测试.md",
      content: rawUnnormalized,
      base_hash: "hash-edit-1",
      encoding: "UTF-8",
      has_bom: false,
      line_ending: "lf",
      read_only: false,
    });
    ipcMocks.saveFile.mockResolvedValue({
      path: "正文/01-测试.md",
      new_hash: "hash-edit-1",
      bytes_written: false,
      snapshot_created: false,
      saved_at: "2026-11-20T08:00:00Z",
    });

    useEditorStore.setState({ editorMode: "edit", paragraphIndent: true });

    await act(async () => {
      root.render(<EditorPane />);
      await useEditorStore.getState().openTargetFile("正文/01-测试.md");
      await new Promise((r) => setTimeout(r, 80));
    });

    // 互斥挂载：编辑模式下只挂 Milkdown，不挂 CodeMirror；且默认启用视觉段首缩进。
    expect(container.querySelector('[data-testid="edit-editor-milkdown"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="source-editor-cm"]')).toBeNull();
    expect(container.querySelector(".zembla-prose.zembla-indent")).not.toBeNull();

    // 切换段首缩进开关仅影响视觉类名，不标 dirty。
    await act(async () => {
      useEditorStore.getState().toggleParagraphIndent();
      await Promise.resolve();
    });
    expect(container.querySelector(".zembla-prose.zembla-indent")).toBeNull();
    expect(useEditorStore.getState().dirty).toBe(false);

    // 未修改文件在编辑模式下直接手动保存：必须逐字节输出原文（不把 * / + 改成 -）。
    await act(async () => {
      await useEditorStore.getState().saveCurrent("manual");
    });
    expect(ipcMocks.saveFile).toHaveBeenCalledWith(
      "正文/01-测试.md",
      rawUnnormalized,
      "hash-edit-1",
      "manual",
    );

    // 两种模式来回切换 5 次，始终互斥挂载且未改动内容一字不变。
    for (let i = 0; i < 5; i++) {
      await act(async () => {
        useEditorStore.getState().toggleEditorMode();
        await new Promise((r) => setTimeout(r, 40));
      });
      const mode = useEditorStore.getState().editorMode;
      if (mode === "source") {
        expect(container.querySelector('[data-testid="source-editor-cm"]')).not.toBeNull();
        expect(container.querySelector('[data-testid="edit-editor-milkdown"]')).toBeNull();
      } else {
        expect(container.querySelector('[data-testid="edit-editor-milkdown"]')).not.toBeNull();
        expect(container.querySelector('[data-testid="source-editor-cm"]')).toBeNull();
      }
    }
    expect(useEditorStore.getState().initialContent).toBe(rawUnnormalized);
  });

  it("renders protected outline TOC card in Edit Mode and preserves markers when editing overview (T3.3)", async () => {
    vi.useRealTimers();
    const outlineDoc = [
      "---",
      "status: revising",
      "---",
      "",
      "# 雨城",
      "",
      "全书概述。",
      "",
      "## 各部",
      "",
      "<!-- zembla:toc -->",
      "### 初入雨城",
      "",
      "旧概述。",
      "<!-- /zembla:toc -->",
    ].join("\n");

    ipcMocks.openFile.mockResolvedValue({
      file_id: "f-root-outline",
      path: "大纲/_大纲.md",
      content: outlineDoc,
      base_hash: "hash-out-1",
      encoding: "UTF-8",
      has_bom: false,
      line_ending: "lf",
      read_only: false,
    });
    ipcMocks.saveFile.mockResolvedValue({
      path: "大纲/_大纲.md",
      new_hash: "hash-out-2",
      bytes_written: true,
      snapshot_created: true,
      saved_at: "2026-11-20T08:05:00Z",
    });

    useEditorStore.setState({ editorMode: "edit" });

    await act(async () => {
      root.render(<EditorPane />);
      await useEditorStore.getState().openTargetFile("大纲/_大纲.md");
      await new Promise((r) => setTimeout(r, 80));
    });

    const tocCard = container.querySelector('[data-testid="outline-toc-protected"]');
    expect(tocCard).not.toBeNull();
    expect(tocCard?.textContent).toContain("初入雨城");

    const textarea = tocCard?.querySelector<HTMLTextAreaElement>('textarea[aria-label="初入雨城"]');
    expect(textarea?.value).toBe("旧概述。");

    await act(async () => {
      if (textarea) {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(
          textarea,
          "更新后的第一部概述。",
        );
        textarea.dispatchEvent(new Event("input", { bubbles: true }));
      }
      await Promise.resolve();
    });

    await act(async () => {
      await useEditorStore.getState().saveCurrent("manual");
    });

    expect(ipcMocks.saveFile).toHaveBeenCalledTimes(1);
    const saved = ipcMocks.saveFile.mock.calls[0]?.[1] as string;
    expect(saved).toContain("<!-- zembla:toc -->");
    expect(saved).toContain("<!-- /zembla:toc -->");
    expect(saved).toContain("### 初入雨城");
    expect(saved).toContain("更新后的第一部概述。");
    expect(saved).toContain("status: revising");
  });

  it("hides [[ ]] brackets and path prefixes in Edit Mode while preserving raw Markdown", async () => {
    vi.useRealTimers();
    const ranges = computeWikilinkRanges(
      "见[[林晚]]、[[人物/阿青]]、[[旧书店|旧铺子]]、[[雨夜#二]]与\\[[转义]]。",
    );
    expect(ranges.map((r) => ({ label: "见[[林晚]]、[[人物/阿青]]、[[旧书店|旧铺子]]、[[雨夜#二]]与\\[[转义]]。".slice(r.labelFrom, r.labelTo), target: r.target }))).toEqual([
      { label: "林晚", target: "林晚" },
      { label: "阿青", target: "人物/阿青" },
      { label: "旧铺子", target: "旧书店" },
      { label: "雨夜", target: "雨夜#二" },
    ]);

    const prose = "# 抵达\n\n林晚认出了[[周伯]]，提到[[人物/阿青]]与[[旧书店|旧铺子]]。";
    ipcMocks.openFile.mockResolvedValue({
      file_id: "f-wiki",
      path: "正文/01-抵达.md",
      content: prose,
      base_hash: "hash-wiki-1",
      encoding: "UTF-8",
      has_bom: false,
      line_ending: "lf",
      read_only: false,
    });
    ipcMocks.saveFile.mockResolvedValue({
      path: "正文/01-抵达.md",
      new_hash: "hash-wiki-1",
      bytes_written: false,
      snapshot_created: false,
      saved_at: "2026-11-20T10:00:00Z",
    });

    useEditorStore.setState({ editorMode: "edit" });
    await act(async () => {
      root.render(<EditorPane />);
      await useEditorStore.getState().openTargetFile("正文/01-抵达.md");
      await new Promise((r) => setTimeout(r, 80));
    });

    const labels = Array.from(container.querySelectorAll(".zembla-wikilink-label")).map(
      (el) => el.textContent,
    );
    expect(labels).toEqual(["周伯", "阿青", "旧铺子"]);
    expect(container.querySelectorAll(".zembla-wikilink-syntax").length).toBeGreaterThanOrEqual(6);

    // 底层保存依然保留完整 [[...]] 原文。
    await act(async () => {
      await useEditorStore.getState().saveCurrent("manual");
    });
    expect(ipcMocks.saveFile).toHaveBeenCalledWith("正文/01-抵达.md", prose, "hash-wiki-1", "manual");
  });

  it("computes debounced word count on StatusBar and skips counting during IME composition (T3.4)", async () => {
    ipcMocks.openFile.mockResolvedValue({
      file_id: "f-wc",
      path: "正文/01-抵达.md",
      content: "---\nstatus: done\n---\n\n# 抵达\n\n雨夜，林晚走进旧书店。",
      base_hash: "hash-wc-1",
      encoding: "UTF-8",
      has_bom: false,
      line_ending: "lf",
      read_only: false,
    });

    await act(async () => {
      root.render(
        <>
          <EditorPane />
          <StatusBar workTitle="雨城" selectedPath="正文/01-抵达.md" />
        </>,
      );
      await useEditorStore.getState().openTargetFile("正文/01-抵达.md");
      await Promise.resolve();
    });

    // 抵达(2) + 雨夜林晚走进旧书店(9) = 11 字，含标点 13
    expect(container.querySelector('[data-testid="statusbar-wordcount"]')?.textContent).toBe(
      "11 字 · 含标点 13",
    );

    // 组合输入期间改动不刷新字数；compositionend 后 300ms 刷新。
    registerEditorContentGetter(() => "# 抵达\n\n雨夜，林晚走进旧书店，看见周伯。");
    await act(async () => {
      useEditorStore.getState().setComposing(true);
      useEditorStore.getState().markDirtyFromEditor();
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(container.querySelector('[data-testid="statusbar-wordcount"]')?.textContent).toBe(
      "11 字 · 含标点 13",
    );

    await act(async () => {
      useEditorStore.getState().setComposing(false);
      await vi.advanceTimersByTimeAsync(350);
    });
    expect(container.querySelector('[data-testid="statusbar-wordcount"]')?.textContent).toBe(
      "15 字 · 含标点 18",
    );
  });

  it("supports FindBar highlighting, navigation, and switching to Source Replace in Edit Mode (T3.4)", async () => {
    vi.useRealTimers();
    ipcMocks.openFile.mockResolvedValue({
      file_id: "f-find",
      path: "正文/02-旧书店.md",
      content: "# 旧书店\n\n林晚推开门。灯下的林晚放下雨伞。",
      base_hash: "hash-find-1",
      encoding: "UTF-8",
      has_bom: false,
      line_ending: "lf",
      read_only: false,
    });

    useEditorStore.setState({ editorMode: "edit" });
    await act(async () => {
      root.render(<EditorPane />);
      await useEditorStore.getState().openTargetFile("正文/02-旧书店.md");
      await new Promise((r) => setTimeout(r, 80));
    });

    await act(async () => {
      useEditorStore.getState().openFindBar(false);
      await Promise.resolve();
    });

    const findBar = container.querySelector('[data-testid="edit-find-bar"]');
    expect(findBar).not.toBeNull();
    const input = findBar?.querySelector<HTMLInputElement>("input");
    expect(input).not.toBeNull();

    await act(async () => {
      if (input) {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
          input,
          "林晚",
        );
        input.dispatchEvent(new Event("input", { bubbles: true }));
      }
      await new Promise((r) => setTimeout(r, 30));
    });

    expect(container.querySelector('[data-testid="find-match-count"]')?.textContent).toBe("1 / 2");
    expect(container.querySelectorAll(".zembla-search-match-active")).toHaveLength(1);
    expect(container.querySelectorAll(".zembla-search-match")).toHaveLength(1);

    // 点「替换」切到源码模式并自动打开 CodeMirror 查找替换面板。
    const replaceBtn = Array.from(findBar?.querySelectorAll("button") ?? []).find((b) =>
      b.textContent?.includes("替换"),
    );
    await act(async () => {
      replaceBtn?.click();
      await new Promise((r) => setTimeout(r, 50));
    });

    expect(useEditorStore.getState().editorMode).toBe("source");
    expect(container.querySelector(".cm-panel.cm-search")).not.toBeNull();
  });
});
