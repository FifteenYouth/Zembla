import { create } from "zustand";
import {
  AppErrorException,
  confirmAppClose,
  convertFileToUtf8,
  createManuscriptFile,
  openFile,
  saveFile,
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

export type EditorMode = "edit" | "source";

const AUTOSAVE_DELAY_MS = 1500;
const CLOSE_SAVE_TIMEOUT_MS = 5000;

let latestOpenToken = 0;
let autoSaveTimer: ReturnType<typeof setTimeout> | null = null;
let contentGetter: (() => string) | null = null;
let frontmatterSavedListener: (() => void) | null = null;
let inFlightSave: Promise<boolean> | null = null;

function clearAutoSaveTimer() {
  if (autoSaveTimer !== null) {
    clearTimeout(autoSaveTimer);
    autoSaveTimer = null;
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

export function registerEditorContentGetter(getter: (() => string) | null) {
  contentGetter = getter;
}

export function registerFrontmatterSavedListener(listener: (() => void) | null) {
  frontmatterSavedListener = listener;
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
  loadSeq: number;
  loading: boolean;
  dirty: boolean;
  saving: boolean;
  converting: boolean;
  composing: boolean;
  lastSavedAt: string | null;
  error: string;
  conflictMessage: string | null;
  closePendingPrompt: boolean;

  setWorkReadOnly: (readOnly: boolean) => void;
  setEditorMode: (mode: EditorMode) => void;
  toggleEditorMode: () => void;
  toggleParagraphIndent: () => void;
  clearTransitionSnapshot: () => void;
  openTargetFile: (path: string | null) => Promise<void>;
  createAndOpenManuscript: (outlinePath: string) => Promise<FileOpenResult | null>;
  convertCurrentToUtf8: () => Promise<void>;
  reloadCurrentFile: () => Promise<void>;
  dismissConflict: () => void;
  clearEditor: () => void;
  markDirtyFromEditor: () => void;
  updateStatusField: (nextStatus: string) => void;
  setComposing: (composing: boolean) => void;
  saveCurrent: (trigger: SaveTrigger) => Promise<boolean>;
  flushBeforeSwitchOrClose: () => Promise<boolean>;
  handleCloseRequested: () => Promise<void>;
  cancelClosePrompt: () => void;
  forceCloseWindow: () => Promise<void>;
}

function applyOpenedFile(
  state: EditorState,
  opened: FileOpenResult,
): Partial<EditorState> {
  const parsed = opened.content !== null ? splitFrontmatter(opened.content) : null;
  return {
    activePath: opened.path,
    fileId: opened.file_id,
    baseHash: opened.base_hash,
    encoding: opened.encoding,
    hasBom: opened.has_bom,
    lineEnding: opened.line_ending,
    fileReadOnly: opened.read_only,
    initialContent: parsed ? parsed.body : null,
    transitionSnapshot: null,
    frontmatter: parsed,
    loadSeq: state.loadSeq + 1,
    loading: false,
    dirty: false,
    saving: false,
    converting: false,
    composing: false,
    error: "",
    conflictMessage: null,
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
  loadSeq: 0,
  loading: false,
  dirty: false,
  saving: false,
  converting: false,
  composing: false,
  lastSavedAt: null,
  error: "",
  conflictMessage: null,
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
      loadSeq: state.loadSeq + 1,
    });
  },

  toggleEditorMode: () => {
    const state = get();
    const nextMode: EditorMode = state.editorMode === "edit" ? "source" : "edit";
    get().setEditorMode(nextMode);
  },

  toggleParagraphIndent: () =>
    set((state) => ({ paragraphIndent: !state.paragraphIndent })),

  clearTransitionSnapshot: () => set({ transitionSnapshot: null }),

  clearEditor: () => {
    latestOpenToken += 1;
    clearAutoSaveTimer();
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
      loading: false,
      dirty: false,
      saving: false,
      converting: false,
      composing: false,
      lastSavedAt: null,
      error: "",
      conflictMessage: null,
      closePendingPrompt: false,
    });
  },

  openTargetFile: async (path) => {
    clearAutoSaveTimer();
    const current = get();
    if (current.activePath === path && current.baseHash !== null && !current.error) {
      return;
    }

    if (current.dirty && current.activePath && !current.fileReadOnly && !current.workReadOnly) {
      await get().flushBeforeSwitchOrClose();
    }

    if (!path) {
      latestOpenToken += 1;
      set({
        activePath: null,
        fileId: null,
        baseHash: null,
        initialContent: null,
        transitionSnapshot: null,
        frontmatter: null,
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
      loading: true,
      error: "",
      conflictMessage: null,
      dirty: false,
    });

    try {
      const opened = await openFile(path);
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
        baseHash: null,
        error: msg,
      });
    }
  },

  createAndOpenManuscript: async (outlinePath) => {
    clearAutoSaveTimer();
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

  markDirtyFromEditor: () => {
    const state = get();
    if (state.fileReadOnly || state.workReadOnly || state.activePath === null) {
      return;
    }
    if (!state.dirty) {
      set({ dirty: true, error: "" });
    }
    // 组合输入期间不调度自动保存，见 05 第 3 节与 09 第 45 条。
    clearAutoSaveTimer();
    if (!get().composing) {
      autoSaveTimer = setTimeout(() => {
        autoSaveTimer = null;
        if (!get().composing && get().dirty) {
          void get().saveCurrent("auto");
        }
      }, AUTOSAVE_DELAY_MS);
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
      return;
    }
    if (get().dirty && !get().fileReadOnly && !get().workReadOnly) {
      clearAutoSaveTimer();
      autoSaveTimer = setTimeout(() => {
        autoSaveTimer = null;
        if (!get().composing && get().dirty) {
          void get().saveCurrent("auto");
        }
      }, AUTOSAVE_DELAY_MS);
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
