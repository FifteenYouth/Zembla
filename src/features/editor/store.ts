import {rememberPosition} from "../settings/position";
import { usePreferences } from "../settings/store";
import { create } from "zustand";
import {
  AppErrorException,
  confirmAppClose,
  convertFileToUtf8,
  createManuscriptFile,
  openFile,
  resolveFileConflict,
  saveFile,
  type ConflictResolutionChoice,
  type FileLineEnding,
  type FileOpenResult,
  type SaveTrigger,
} from "../../ipc/client";
import { zhCN } from "../../i18n/zh-CN";
import {
  reassembleDocument,
  splitFrontmatter,
  updateFrontmatterStatus,
  type ParsedFrontmatter,
} from "./frontmatter";
import { count as countWords, type WordCount } from "./wordcount";

export type EditorMode = "edit" | "source";

const WORDCOUNT_DEBOUNCE_MS = 300;
const CLOSE_SAVE_TIMEOUT_MS = 5000;

let latestOpenToken = 0;
let autoSaveTimer: ReturnType<typeof setTimeout> | null = null;
let wordCountTimer: ReturnType<typeof setTimeout> | null = null;
let wordCountIdleHandle: number | null = null;
let contentGetter: (() => string) | null = null;
let selectionGetter: (() => EditorSelectionInfo | null) | null = null;
let sourceSearchOpener: ((withReplace: boolean) => void) | null = null;
let frontmatterSavedListener: (() => void) | null = null;
let lineRevealer: ((line: number) => void) | null = null;
let inFlightSave: Promise<boolean> | null = null;

function clearAutoSaveTimer() {
  if (autoSaveTimer !== null) {
    clearTimeout(autoSaveTimer);
    autoSaveTimer = null;
  }
}

function clearWordCountSchedule() {
  if (wordCountTimer !== null) {
    clearTimeout(wordCountTimer);
    wordCountTimer = null;
  }
  if (wordCountIdleHandle !== null) {
    if (typeof window !== "undefined" && typeof window.cancelIdleCallback === "function") {
      window.cancelIdleCallback(wordCountIdleHandle);
    }
    wordCountIdleHandle = null;
  }
}

function runWhenIdle(fn: () => void) {
  if (typeof window !== "undefined" && typeof window.requestIdleCallback === "function") {
    wordCountIdleHandle = window.requestIdleCallback(
      () => {
        wordCountIdleHandle = null;
        fn();
      },
      { timeout: 500 },
    );
  } else {
    fn();
  }
}

function formatSavedTime(iso: string): string {
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) {
    const now = new Date();
    return `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
  }
  return `${String(dt.getHours()).padStart(2, "0")}:${String(dt.getMinutes()).padStart(2, "0")}`;
}

export function isMarkdownPath(path: string | null): boolean {
  return path !== null && path.toLowerCase().endsWith(".md");
}

export interface EditorSelectionInfo {
  selection_text: string | null;
  selection_start_line: number | null;
  selection_end_line: number | null;
  surrounding_context: string | null;
}

export interface EditorContextSnapshot extends EditorSelectionInfo {
  active_path: string | null;
  mode: EditorMode;
  dirty: boolean;
  read_only: boolean;
}

export function registerEditorContentGetter(getter: (() => string) | null) {
  contentGetter = getter;
}

export function registerEditorSelectionGetter(getter: (() => EditorSelectionInfo | null) | null) {
  selectionGetter = getter;
}

export function getEditorContextSnapshot(): EditorContextSnapshot {
  const state = useEditorStore.getState();
  const selection = selectionGetter?.() ?? {
    selection_text: null,
    selection_start_line: null,
    selection_end_line: null,
    surrounding_context: null,
  };
  return {
    active_path: state.activePath,
    mode: state.editorMode,
    dirty: state.dirty,
    read_only: state.fileReadOnly || state.workReadOnly,
    ...selection,
  };
}

export function registerSourceSearchOpener(opener: ((withReplace: boolean) => void) | null) {
  sourceSearchOpener = opener;
}

export function registerFrontmatterSavedListener(listener: (() => void) | null) {
  frontmatterSavedListener = listener;
}

export function registerEditorLineRevealer(revealer: ((line: number) => void) | null) {
  lineRevealer = revealer;
}

interface EditorState {
  activePath: string | null;
  fileId: string | null;
  baseHash: string | null;
  encoding: string;
  hasBom: boolean;
  lineEnding: FileLineEnding;
  fileReadOnly: boolean;
  workReadOnly: boolean;
  /** 用户偏好的编辑器模式（默认编辑模式；非 .md 文件自动回退源码模式）。 */
  editorMode: EditorMode;
  /** 编辑模式段首缩进显示开关（默认开启，仅作视觉效果，绝不写入文件）。 */
  paragraphIndent: boolean;
  /** 当前传给活动编辑器的正文内容（有效 frontmatter 已拆至 frontmatter 字段）。 */
  initialContent: string | null;
  /** 切换编辑器模式期间暂存的文本快照，避免异步挂载时闪白。 */
  transitionSnapshot: string | null;
  frontmatter: ParsedFrontmatter | null;
  /** 经 300ms 防抖 / requestIdleCallback 计算的字数统计。 */
  wordCount: WordCount | null;
  /** 编辑模式浮层查找栏开关及聚焦序号。 */
  findBarOpen: boolean;
  findFocusSeq: number;
  /** 从编辑模式按 Ctrl+H 切到源码模式后自动打开查找替换面板。 */
  pendingSourceSearch: "find" | "replace" | null;
  /** 由助手导航或批注跳转请求滚动到的 1-based 目标行号。 */
  pendingRevealLine: number | null;
  loadSeq: number;
  loading: boolean;
  dirty: boolean;
  saving: boolean;
  converting: boolean;
  composing: boolean;
  lastSavedAt: string | null;
  error: string;
  conflictMessage: string | null;
  resolvingConflict: boolean;
  externalNotice: string | null;
  closePendingPrompt: boolean;

  setWorkReadOnly: (readOnly: boolean) => void;
  setEditorMode: (mode: EditorMode) => void;
  toggleEditorMode: () => void;
  toggleParagraphIndent: () => void;
  clearTransitionSnapshot: () => void;
  scheduleWordCount: () => void;
  openFindBar: (withReplace?: boolean) => void;
  closeFindBar: () => void;
  consumePendingSourceSearch: () => "find" | "replace" | null;
  revealLine: (line: number) => void;
  consumePendingRevealLine: () => number | null;
  openTargetFile: (path: string | null, draft?: FileOpenResult) => Promise<void>;
  createAndOpenManuscript: (outlinePath: string) => Promise<FileOpenResult | null>;
  convertCurrentToUtf8: () => Promise<void>;
  reloadCurrentFile: () => Promise<void>;
  dismissConflict: () => void;
  dismissExternalNotice: () => void;
  resolveConflict: (choice: ConflictResolutionChoice) => Promise<void>;
  handleExternalFileChanged: (path: string, kind: "created" | "modified" | "removed") => Promise<void>;
  handleExternalFileRenamed: (from: string, to: string) => void;
  clearEditor: () => void;
  markDirtyFromEditor: () => void;
  updateStatusField: (nextStatus: string) => void;
  setComposing: (composing: boolean) => void;
  saveCurrent: (trigger: SaveTrigger) => Promise<boolean>;
  flushBeforeSwitchOrClose: () => Promise<boolean>;
  /**
   * 切到工作面板前的收尾（见 07 第 7 节 · T4.0a）。
   *
   * 面板会顶掉编辑区，编辑器随之卸载，未落盘的内容只能依靠这里处置：
   * 先取当前正文快照，有未保存修改就立即保存；保存失败或正在组合输入时返回 false，
   * 调用方必须保持原界面不动，绝不静默丢弃修改。
   */
  flushBeforePanelSwitch: () => Promise<boolean>;
  handleCloseRequested: () => Promise<void>;
  cancelClosePrompt: () => void;
  forceCloseWindow: () => Promise<void>;
}

function applyOpenedFile(
  state: EditorState,
  opened: FileOpenResult,
): Partial<EditorState> {
  const parsed = opened.content !== null ? splitFrontmatter(opened.content) : null;
  const body = parsed ? parsed.body : null;
  return {
    activePath: opened.path,
    fileId: opened.file_id,
    baseHash: opened.base_hash,
    encoding: opened.encoding,
    hasBom: opened.has_bom,
    lineEnding: opened.line_ending,
    fileReadOnly: opened.read_only,
    initialContent: body,
    transitionSnapshot: null,
    frontmatter: parsed,
    wordCount: body !== null ? countWords(body) : null,
    findBarOpen: false,
    pendingSourceSearch: null,
    loadSeq: state.loadSeq + 1,
    loading: false,
    dirty: false,
    saving: false,
    converting: false,
    composing: false,
    error: "",
    conflictMessage: null,
    resolvingConflict: false,
  };
}

export const useEditorStore = create<EditorState>((set, get) => ({
  activePath: null,
  fileId: null,
  baseHash: null,
  encoding: "UTF-8",
  hasBom: false,
  lineEnding: "lf",
  fileReadOnly: false,
  workReadOnly: false,
  editorMode: "edit",
  paragraphIndent: true,
  initialContent: null,
  transitionSnapshot: null,
  frontmatter: null,
  wordCount: null,
  findBarOpen: false,
  findFocusSeq: 0,
  pendingSourceSearch: null,
  pendingRevealLine: null,
  loadSeq: 0,
  loading: false,
  dirty: false,
  saving: false,
  converting: false,
  composing: false,
  lastSavedAt: null,
  error: "",
  conflictMessage: null,
  resolvingConflict: false,
  externalNotice: null,
  closePendingPrompt: false,

  setWorkReadOnly: (workReadOnly) => set({ workReadOnly }),

  setEditorMode: (nextMode) => {
    const state = get();
    if (state.composing) return;
    if (nextMode === "edit" && state.activePath && !isMarkdownPath(state.activePath)) {
      return;
    }
    if (state.editorMode === nextMode) return;
    const liveBody = contentGetter ? contentGetter() : state.initialContent;
    set({
      editorMode: nextMode,
      initialContent: liveBody,
      transitionSnapshot: liveBody,
      findBarOpen: false,
      loadSeq: state.loadSeq + 1,
    });
  },

  toggleEditorMode: () => {
    const state = get();
    const nextMode: EditorMode = state.editorMode === "edit" ? "source" : "edit";
    get().setEditorMode(nextMode);
  },

  toggleParagraphIndent: () => {
    const indent=!get().paragraphIndent;
    set({paragraphIndent:indent});
    void usePreferences.getState().update({indent});
  },

  clearTransitionSnapshot: () => set({ transitionSnapshot: null }),

  scheduleWordCount: () => {
    clearWordCountSchedule();
    const state = get();
    if (state.composing || state.activePath === null) {
      return;
    }
    wordCountTimer = setTimeout(() => {
      wordCountTimer = null;
      if (get().composing || get().activePath === null) return;
      runWhenIdle(() => {
        if (get().composing || get().activePath === null) return;
        const text = contentGetter ? contentGetter() : get().initialContent;
        if (text === null) {
          set({ wordCount: null });
          return;
        }
        set({ wordCount: countWords(text) });
      });
    }, WORDCOUNT_DEBOUNCE_MS);
  },

  openFindBar: (withReplace = false) => {
    const state = get();
    if (!state.activePath || state.composing) return;
    const isUnknownBinary = state.fileReadOnly && state.initialContent === null;
    if (isUnknownBinary) return;

    const effectiveMode: EditorMode = isMarkdownPath(state.activePath) ? state.editorMode : "source";
    if (effectiveMode === "source") {
      if (sourceSearchOpener) {
        sourceSearchOpener(withReplace);
      } else {
        set({ pendingSourceSearch: withReplace ? "replace" : "find" });
      }
      return;
    }

    // 编辑模式下按 Ctrl+H 切到源码模式以提供替换（见 05 第 7 节）
    if (withReplace) {
      const liveBody = contentGetter ? contentGetter() : state.initialContent;
      set({
        editorMode: "source",
        initialContent: liveBody,
        transitionSnapshot: liveBody,
        findBarOpen: false,
        pendingSourceSearch: "replace",
        loadSeq: state.loadSeq + 1,
      });
      return;
    }

    set((cur) => ({
      findBarOpen: true,
      findFocusSeq: cur.findFocusSeq + 1,
    }));
  },

  closeFindBar: () => set({ findBarOpen: false }),

  consumePendingSourceSearch: () => {
    const pending = get().pendingSourceSearch;
    if (pending !== null) {
      set({ pendingSourceSearch: null });
    }
    return pending;
  },

  revealLine: (line) => {
    const target = Math.max(1, Math.floor(line));
    if (lineRevealer && !get().loading) {
      lineRevealer(target);
      return;
    }
    set({ pendingRevealLine: target });
  },

  consumePendingRevealLine: () => {
    const pending = get().pendingRevealLine;
    if (pending !== null) {
      set({ pendingRevealLine: null });
    }
    return pending;
  },

  clearEditor: () => {
    latestOpenToken += 1;
    clearAutoSaveTimer();
    clearWordCountSchedule();
    set({
      activePath: null,
      fileId: null,
      baseHash: null,
      encoding: "UTF-8",
      hasBom: false,
      lineEnding: "lf",
      fileReadOnly: false,
      initialContent: null,
      transitionSnapshot: null,
      frontmatter: null,
      wordCount: null,
      findBarOpen: false,
      pendingSourceSearch: null,
      pendingRevealLine: null,
      loading: false,
      dirty: false,
      saving: false,
      converting: false,
      composing: false,
      lastSavedAt: null,
      error: "",
      conflictMessage: null,
      resolvingConflict: false,
      externalNotice: null,
      closePendingPrompt: false,
    });
  },

  openTargetFile: async (path, draft) => {
    const current = get();
    if (current.activePath === path && current.baseHash !== null && !current.error) {
      return;
    }

    if (current.activePath) {
      void rememberPosition();
      const saved = await get().flushBeforeSwitchOrClose();
      if (!saved || get().dirty || get().composing) return;
    }
    clearAutoSaveTimer();
    clearWordCountSchedule();

    if (!path) {
      latestOpenToken += 1;
      set({
        activePath: null,
        fileId: null,
        baseHash: null,
        initialContent: null,
        transitionSnapshot: null,
        frontmatter: null,
        wordCount: null,
        findBarOpen: false,
        pendingSourceSearch: null,
        loading: false,
        dirty: false,
        error: "",
        conflictMessage: null,
      });
      return;
    }

    const token = ++latestOpenToken;
    set({
      activePath: path,
      lastSavedAt: null,
      loading: true,
      error: "",
      conflictMessage: null,
      dirty: false,
      findBarOpen: false,
    });

    try {
      const opened = draft ?? (await openFile(path));
      if (token !== latestOpenToken) {
        return;
      }
      set((state) => applyOpenedFile(state, opened));
    } catch (err) {
      if (token !== latestOpenToken) {
        return;
      }
      const msg = err instanceof Error ? err.message : zhCN.editor.openFailed;
      set({
        loading: false,
        initialContent: null,
        transitionSnapshot: null,
        frontmatter: null,
        wordCount: null,
        baseHash: null,
        error: msg,
      });
    }
  },

  createAndOpenManuscript: async (outlinePath) => {
    clearAutoSaveTimer();
    clearWordCountSchedule();
    const current = get();
    if (current.dirty && current.activePath && !current.fileReadOnly && !current.workReadOnly) {
      await get().flushBeforeSwitchOrClose();
    }
    const token = ++latestOpenToken;
    set({ loading: true, error: "", conflictMessage: null, dirty: false });
    try {
      const opened = await createManuscriptFile(outlinePath);
      if (token !== latestOpenToken) {
        return null;
      }
      set((state) => applyOpenedFile(state, opened));
      return opened;
    } catch (err) {
      if (token !== latestOpenToken) {
        return null;
      }
      const msg = err instanceof Error ? err.message : zhCN.editor.openFailed;
      set({ loading: false, error: msg });
      return null;
    }
  },

  convertCurrentToUtf8: async () => {
    const path = get().activePath;
    if (!path || get().converting) return;
    const token = ++latestOpenToken;
    set({ converting: true, error: "" });
    try {
      const opened = await convertFileToUtf8(path);
      if (token !== latestOpenToken) return;
      set((state) => applyOpenedFile(state, opened));
    } catch (err) {
      if (token !== latestOpenToken) return;
      const msg = err instanceof Error ? err.message : zhCN.editor.openFailed;
      set({ converting: false, error: msg });
    }
  },

  reloadCurrentFile: async () => {
    const path = get().activePath;
    if (!path) return;
    clearAutoSaveTimer();
    clearWordCountSchedule();
    const token = ++latestOpenToken;
    set({ loading: true, error: "", conflictMessage: null });
    try {
      const opened = await openFile(path);
      if (token !== latestOpenToken) return;
      set((state) => applyOpenedFile(state, opened));
    } catch (err) {
      if (token !== latestOpenToken) return;
      const msg = err instanceof Error ? err.message : zhCN.editor.openFailed;
      set({ loading: false, error: msg });
    }
  },

  dismissConflict: () => set({ conflictMessage: null }),

  dismissExternalNotice: () => set({ externalNotice: null }),

  resolveConflict: async (choice) => {
    const state = get();
    if (!state.activePath || state.resolvingConflict) return;
    const bodyContent = contentGetter ? contentGetter() : (state.initialContent ?? "");
    const fullContent = state.frontmatter
      ? reassembleDocument(state.frontmatter, bodyContent)
      : bodyContent;

    set({ resolvingConflict: true, error: "" });
    try {
      const res = await resolveFileConflict(state.activePath, fullContent, choice);
      const notice = res.saved_copy_path
        ? `${zhCN.editor.externalCopySavedPrefix}${res.saved_copy_path}`
        : null;
      set((cur) => ({
        ...applyOpenedFile(cur, res.file),
        lastSavedAt: formatSavedTime(res.saved_at),
        externalNotice: notice,
      }));
      if (frontmatterSavedListener) {
        frontmatterSavedListener();
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : zhCN.editor.saveFailed;
      set({ resolvingConflict: false, error: msg });
    }
  },

  handleExternalFileChanged: async (changedPath, kind) => {
    const state = get();
    if (!state.activePath) return;
    if (state.activePath.toLowerCase() !== changedPath.toLowerCase()) {
      return;
    }

    if (kind === "removed") {
      set({
        dirty: true,
        externalNotice: zhCN.editor.externalRemovedNotice,
      });
      return;
    }

    // 有未保存内容或正在组合输入时绝不覆盖，直接弹出三选项冲突框。
    if (state.dirty || state.composing || inFlightSave) {
      set({ conflictMessage: zhCN.editor.conflictDesc });
      return;
    }

    // 编辑器无未保存修改：校验磁盘哈希是否真的变化，未变则不动光标；变化则平滑重载。
    const targetPath = state.activePath;
    const currentHash = state.baseHash;
    try {
      const latest = await openFile(targetPath);
      const after = get();
      if (after.activePath !== targetPath) return;
      if (after.dirty || after.composing) {
        if (latest.base_hash !== currentHash) {
          set({ conflictMessage: zhCN.editor.conflictDesc });
        }
        return;
      }
      if (latest.base_hash === currentHash) {
        return;
      }
      set((cur) => ({
        ...applyOpenedFile(cur, latest),
        externalNotice: zhCN.editor.externalReloadedNotice,
      }));
    } catch {
      // 文件可能正在被外部编辑器原子替换中，静默忽略瞬时读失败。
    }
  },

  handleExternalFileRenamed: (from, to) => {
    const state = get();
    if (!state.activePath) return;
    if (state.activePath.toLowerCase() === from.toLowerCase()) {
      set({ activePath: to });
    }
  },

  markDirtyFromEditor: () => {
    const state = get();
    if (state.fileReadOnly || state.workReadOnly || state.activePath === null) {
      return;
    }
    if (!state.dirty) {
      set({ dirty: true, error: "" });
    }
    // 组合输入期间不调度字数统计与自动保存，见 05 第 3、5、6 节。
    clearAutoSaveTimer();
    if (!get().composing) {
      get().scheduleWordCount();
      autoSaveTimer = setTimeout(() => {
        autoSaveTimer = null;
        if (!get().composing && get().dirty) {
          void get().saveCurrent("auto");
        }
      }, usePreferences.getState().prefs.save_delay);
    }
  },

  updateStatusField: (nextStatus) => {
    const state = get();
    if (
      state.fileReadOnly ||
      state.workReadOnly ||
      !state.frontmatter ||
      state.frontmatter.status !== "valid"
    ) {
      return;
    }
    const updated = updateFrontmatterStatus(state.frontmatter, nextStatus);
    if (updated === state.frontmatter) {
      return;
    }
    set({ frontmatter: updated, dirty: true, error: "" });
    get().markDirtyFromEditor();
  },

  setComposing: (composing) => {
    set({ composing });
    if (composing) {
      clearAutoSaveTimer();
      clearWordCountSchedule();
      return;
    }
    if (get().dirty && !get().fileReadOnly && !get().workReadOnly) {
      get().scheduleWordCount();
      clearAutoSaveTimer();
      autoSaveTimer = setTimeout(() => {
        autoSaveTimer = null;
        if (!get().composing && get().dirty) {
          void get().saveCurrent("auto");
        }
      }, usePreferences.getState().prefs.save_delay);
    }
  },

  saveCurrent: async (trigger) => {
    clearAutoSaveTimer();
    if (inFlightSave) {
      return inFlightSave;
    }

    const state = get();
    if (!state.activePath || state.baseHash === null || state.fileReadOnly || state.workReadOnly) {
      return true;
    }
    if (state.composing) {
      return false;
    }
    if (trigger === "auto" && !state.dirty) {
      return true;
    }

    const bodyContent = contentGetter ? contentGetter() : state.initialContent;
    if (bodyContent === null) {
      return true;
    }

    const fmSnapshot = state.frontmatter;
    const fullContent = fmSnapshot ? reassembleDocument(fmSnapshot, bodyContent) : bodyContent;
    const hadFrontmatterChange = Boolean(fmSnapshot?.modified);

    const targetPath = state.activePath;
    const expectedHash = state.baseHash;
    set({ saving: true, error: "" });

    const task = (async (): Promise<boolean> => {
      try {
        const res = await saveFile(targetPath, fullContent, expectedHash, trigger);
        if (get().activePath !== targetPath) {
          set({ saving: false });
          return true;
        }
        const liveBody = contentGetter ? contentGetter() : bodyContent;
        const stillSameBody = liveBody === bodyContent;
        const stillSameFm = get().frontmatter === fmSnapshot;
        const stillSameAll = stillSameBody && stillSameFm;

        set((cur) => ({
          baseHash: res.new_hash,
          dirty: !stillSameAll,
          saving: false,
          lastSavedAt: formatSavedTime(res.saved_at),
          conflictMessage: null,
          frontmatter:
            cur.frontmatter && stillSameFm
              ? { ...cur.frontmatter, modified: false }
              : cur.frontmatter,
        }));

        if (hadFrontmatterChange && frontmatterSavedListener) {
          frontmatterSavedListener();
        }
        if (!stillSameAll && !get().composing) {
          get().markDirtyFromEditor();
        }
        return true;
      } catch (err) {
        if (err instanceof AppErrorException && err.code === "CONFLICT") {
          set({
            saving: false,
            conflictMessage: err.message,
          });
          return false;
        }
        const msg = err instanceof Error ? err.message : zhCN.editor.saveFailed;
        set({ saving: false, error: msg });
        return false;
      } finally {
        inFlightSave = null;
      }
    })();

    inFlightSave = task;
    return task;
  },

  flushBeforeSwitchOrClose: async () => {
    clearAutoSaveTimer();
    if (get().composing) {
      return false;
    }
    if (!get().dirty && !inFlightSave) {
      return true;
    }
    return get().saveCurrent("auto");
  },

  flushBeforePanelSwitch: async () => {
    clearAutoSaveTimer();
    const state = get();
    // 组合输入期间不切走：此时正文还在输入法缓冲区里，保存会把半截内容写错。
    if (state.composing) {
      return false;
    }

    const liveBody = contentGetter ? contentGetter() : state.initialContent;

    if (state.dirty && state.activePath && !state.fileReadOnly && !state.workReadOnly) {
      const saved = await get().saveCurrent("auto");
      if (!saved) {
        return false;
      }
    }

    // 把编辑器里的最新正文收回 store：面板切回来时编辑器是重新挂载的，
    // 只认 initialContent，不收回来就会显示上一次读盘时的旧内容。
    // 这里刻意不动 loadSeq：编辑器马上要被卸载，此时重置文档只会多一次无谓重建。
    if (liveBody !== null && liveBody !== get().initialContent) {
      set({ initialContent: liveBody, transitionSnapshot: null });
    }
    return true;
  },

  handleCloseRequested: async () => {
    clearAutoSaveTimer();
    const state = get();
    if (!state.dirty && !inFlightSave) {
      await confirmAppClose();
      return;
    }

    const savePromise = inFlightSave ?? get().saveCurrent("auto");
    let timedOut = false;
    const ok = await Promise.race<boolean>([
      savePromise,
      new Promise<boolean>((resolve) => {
        setTimeout(() => {
          timedOut = true;
          resolve(false);
        }, CLOSE_SAVE_TIMEOUT_MS);
      }),
    ]);

    if (ok && !timedOut && !get().dirty) {
      await confirmAppClose();
    } else {
      set({ closePendingPrompt: true });
    }
  },

  cancelClosePrompt: () => set({ closePendingPrompt: false }),

  forceCloseWindow: async () => {
    set({ closePendingPrompt: false });
    await confirmAppClose();
  },
}));
