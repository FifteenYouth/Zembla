import { useEffect, useState } from "react";
import { IndentIncrease, PanelLeft } from "lucide-react";
import { listen } from "@tauri-apps/api/event";
import { z } from "zod";
import { TitleBar } from "./TitleBar";
import { StatusBar } from "./StatusBar";
import { Welcome } from "../features/welcome/Welcome";
import { FileTree } from "../features/tree/FileTree";
import { useTreeStore } from "../features/tree/store";
import { EditorPane } from "../features/editor/EditorPane";
import {
  isMarkdownPath,
  registerFrontmatterSavedListener,
  useEditorStore,
} from "../features/editor/store";
import { zhCN } from "../i18n/zh-CN";
import { closeWork } from "../ipc/client";
import type { WorkInfo } from "../ipc/bindings";
import type { OutlineTreeNode } from "../ipc/client";

const tw = zhCN.workspace;
const tt = zhCN.tree;
const te = zhCN.editor;

const fsChangedPayloadSchema = z.object({
  path: z.string(),
  kind: z.enum(["created", "modified", "removed"]),
});

const fsRenamedPayloadSchema = z.object({
  from: z.string(),
  to: z.string(),
});

function findOutlineNodeById(node: OutlineTreeNode, id: string): OutlineTreeNode | null {
  if (node.id === id) return node;
  for (const child of node.children) {
    const found = findOutlineNodeById(child, id);
    if (found) return found;
  }
  return null;
}

/** 应用外壳：未打开作品时显示欢迎页，打开后显示左侧文件树与编辑/源码双模式编辑器。 */
export function App() {
  const [work, setWork] = useState<WorkInfo | null>(null);
  const [closing, setClosing] = useState(false);

  const tree = useTreeStore((s) => s.tree);
  const selectedNodeId = useTreeStore((s) => s.selectedNodeId);
  const selectedLabel = useTreeStore((s) => s.selectedLabel);
  const selectedPath = useTreeStore((s) => s.selectedPath);
  const selectedTarget = useTreeStore((s) => s.selectedTarget);
  const selectedStatus = useTreeStore((s) => s.selectedStatus);
  const sidebarVisible = useTreeStore((s) => s.sidebarVisible);
  const loadTree = useTreeStore((s) => s.loadTree);
  const clearTree = useTreeStore((s) => s.clearTree);
  const toggleSidebar = useTreeStore((s) => s.toggleSidebar);

  const dirty = useEditorStore((s) => s.dirty);
  const saving = useEditorStore((s) => s.saving);
  const lastSavedAt = useEditorStore((s) => s.lastSavedAt);
  const fileReadOnly = useEditorStore((s) => s.fileReadOnly);
  const editorMode = useEditorStore((s) => s.editorMode);
  const paragraphIndent = useEditorStore((s) => s.paragraphIndent);
  const closePendingPrompt = useEditorStore((s) => s.closePendingPrompt);
  const setWorkReadOnly = useEditorStore((s) => s.setWorkReadOnly);
  const setEditorMode = useEditorStore((s) => s.setEditorMode);
  const toggleEditorMode = useEditorStore((s) => s.toggleEditorMode);
  const toggleParagraphIndent = useEditorStore((s) => s.toggleParagraphIndent);
  const openFindBar = useEditorStore((s) => s.openFindBar);
  const openTargetFile = useEditorStore((s) => s.openTargetFile);
  const createAndOpenManuscript = useEditorStore((s) => s.createAndOpenManuscript);
  const saveCurrent = useEditorStore((s) => s.saveCurrent);
  const flushBeforeSwitchOrClose = useEditorStore((s) => s.flushBeforeSwitchOrClose);
  const clearEditor = useEditorStore((s) => s.clearEditor);
  const handleExternalFileChanged = useEditorStore((s) => s.handleExternalFileChanged);
  const handleExternalFileRenamed = useEditorStore((s) => s.handleExternalFileRenamed);
  const handleCloseRequested = useEditorStore((s) => s.handleCloseRequested);
  const cancelClosePrompt = useEditorStore((s) => s.cancelClosePrompt);
  const forceCloseWindow = useEditorStore((s) => s.forceCloseWindow);

  useEffect(() => {
    setWorkReadOnly(work?.read_only ?? false);
    if (work) {
      void loadTree();
    } else {
      clearTree();
      clearEditor();
    }
  }, [work, loadTree, clearTree, clearEditor, setWorkReadOnly]);

  useEffect(() => {
    if (!work) return;
    registerFrontmatterSavedListener(() => {
      void loadTree({ preserveSelection: true });
    });
    return () => registerFrontmatterSavedListener(null);
  }, [work, loadTree]);

  useEffect(() => {
    if (!work) return;
    void openTargetFile(selectedPath);
  }, [work, selectedPath, openTargetFile]);

  useEffect(() => {
    if (!work) return;
    let active = true;
    const unlisteners: Array<() => void> = [];
    try {
      void Promise.all([
        listen("fs:changed", (event) => {
          const parsed = fsChangedPayloadSchema.safeParse(event.payload);
          if (!parsed.success) return;
          void handleExternalFileChanged(parsed.data.path, parsed.data.kind);
          void loadTree({ preserveSelection: true });
        }),
        listen("fs:renamed", (event) => {
          const parsed = fsRenamedPayloadSchema.safeParse(event.payload);
          if (!parsed.success) return;
          handleExternalFileRenamed(parsed.data.from, parsed.data.to);
          void loadTree({ preserveSelection: true });
        }),
      ])
        .then((fns) => {
          if (active) {
            unlisteners.push(...fns);
          } else {
            fns.forEach((fn) => fn());
          }
        })
        .catch(() => {
          // 非 Tauri 环境忽略。
        });
    } catch {
      // 非 Tauri 环境忽略。
    }
    return () => {
      active = false;
      unlisteners.forEach((fn) => fn());
    };
  }, [work, handleExternalFileChanged, handleExternalFileRenamed, loadTree]);

  useEffect(() => {
    if (!work) return;
    function onKeyDown(event: KeyboardEvent) {
      // 中文输入法组合期间绝不触发快捷键或保存，见 05 第 3 节。
      if (event.isComposing || event.keyCode === 229) return;
      if ((event.ctrlKey || event.metaKey) && event.key === "\\") {
        event.preventDefault();
        toggleSidebar();
      } else if ((event.ctrlKey || event.metaKey) && event.key === "/") {
        event.preventDefault();
        toggleEditorMode();
      } else if ((event.ctrlKey || event.metaKey) && !event.shiftKey && event.key.toLowerCase() === "f") {
        event.preventDefault();
        openFindBar(false);
      } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "h") {
        event.preventDefault();
        openFindBar(true);
      } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        void saveCurrent("manual");
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [work, toggleSidebar, toggleEditorMode, openFindBar, saveCurrent]);

  useEffect(() => {
    let unlisten: (() => void) | null = null;
    let active = true;
    try {
      void listen("app:close-requested", () => {
        void handleCloseRequested();
      })
        .then((fn) => {
          if (active) {
            unlisten = fn;
          } else {
            fn();
          }
        })
        .catch(() => {
          // 非 Tauri 运行环境（如 vitest）忽略监听错误。
        });
    } catch {
      // 忽略非 Tauri 环境。
    }
    return () => {
      active = false;
      if (unlisten) unlisten();
    };
  }, [handleCloseRequested]);

  async function onCloseWork() {
    if (closing) return;
    setClosing(true);
    try {
      await flushBeforeSwitchOrClose();
      await closeWork();
      clearEditor();
      clearTree();
      setWork(null);
    } finally {
      setClosing(false);
    }
  }

  async function onCreateManuscript() {
    if (!tree || !selectedNodeId) return;
    const node = findOutlineNodeById(tree.outline_root, selectedNodeId);
    if (!node?.outline_path) return;
    const opened = await createAndOpenManuscript(node.outline_path);
    if (opened) {
      await loadTree({ preserveSelection: true });
    }
  }

  const viewLabel =
    selectedTarget === "outline"
      ? tw.outlineView
      : selectedTarget === "manuscript"
        ? tw.manuscriptView
        : tw.fileView;

  const canSwitchMode = isMarkdownPath(selectedPath);
  const effectiveMode = canSwitchMode ? editorMode : "source";

  const saveIndicator = selectedPath
    ? saving
      ? te.saving
      : fileReadOnly || work?.read_only
        ? te.readOnlyBadge
        : dirty
          ? te.unsaved
          : lastSavedAt
            ? `${te.savedAtPrefix} ${lastSavedAt}`
            : null
    : null;

  return (
    <div className="flex h-full flex-col">
      <TitleBar workTitle={work?.title} activeLabel={selectedLabel} />

      {work ? (
        <div className="flex min-h-0 flex-1 overflow-hidden">
          <FileTree />
          <main className="flex min-w-0 flex-1 flex-col bg-bg">
            <div className="flex h-9 shrink-0 items-center justify-between border-b border-line px-6 text-[12px] text-ink-soft">
              <div className="flex min-w-0 items-center gap-2.5">
                <button
                  type="button"
                  title={tt.toggleSidebar}
                  aria-label={tt.toggleSidebar}
                  aria-pressed={sidebarVisible}
                  onClick={toggleSidebar}
                  className="flex h-6 w-6 items-center justify-center rounded-sm text-ink-soft hover:bg-bg-muted hover:text-ink"
                >
                  <PanelLeft size={15} strokeWidth={1.5} />
                </button>
                <span className="truncate font-medium text-ink">{selectedLabel ?? work.title}</span>
                {selectedLabel && (
                  <span className="rounded-sm bg-bg-subtle px-1.5 py-0.5 text-[11px] text-ink-soft">
                    {viewLabel}
                  </span>
                )}
                {selectedStatus && (
                  <span className="text-[11px] text-ink-faint">
                    {tt.statusLabels[selectedStatus]}
                  </span>
                )}
                {work.read_only && <span className="text-[11px] text-accent">{tw.readonly}</span>}
              </div>

              <div className="flex shrink-0 items-center gap-2">
                {saveIndicator && <span className="text-[11px] text-ink-faint">{saveIndicator}</span>}

                {selectedPath && effectiveMode === "edit" && (
                  <button
                    type="button"
                    title={te.indentToggleTitle}
                    aria-label={te.indentToggleLabel}
                    aria-pressed={paragraphIndent}
                    onClick={toggleParagraphIndent}
                    className={`inline-flex h-7 items-center gap-1 rounded-sm px-2 text-[11.5px] transition-colors ${
                      paragraphIndent
                        ? "bg-accent-soft text-accent"
                        : "text-ink-soft hover:bg-bg-muted hover:text-ink"
                    }`}
                  >
                    <IndentIncrease size={13} strokeWidth={1.5} />
                    <span>{te.indentToggleLabel}</span>
                  </button>
                )}

                {selectedPath && canSwitchMode && (
                  <div
                    role="group"
                    aria-label={te.modeToggleLabel}
                    title={te.modeToggleLabel}
                    className="inline-flex items-center rounded-[6px] bg-bg-muted/80 p-[2px]"
                  >
                    <button
                      type="button"
                      aria-pressed={editorMode === "edit"}
                      onClick={() => setEditorMode("edit")}
                      className={`h-[24px] rounded-[5px] px-2.5 text-[11.5px] transition-colors ${
                        editorMode === "edit"
                          ? "bg-bg font-medium text-ink"
                          : "text-ink-soft hover:text-ink"
                      }`}
                    >
                      {te.editModeLabel}
                    </button>
                    <button
                      type="button"
                      aria-pressed={editorMode === "source"}
                      onClick={() => setEditorMode("source")}
                      className={`h-[24px] rounded-[5px] px-2.5 text-[11.5px] transition-colors ${
                        editorMode === "source"
                          ? "bg-bg font-medium text-ink"
                          : "text-ink-soft hover:text-ink"
                      }`}
                    >
                      {te.sourceModeLabel}
                    </button>
                  </div>
                )}

                {selectedPath && !fileReadOnly && !work.read_only && (
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => void saveCurrent("manual")}
                    className="h-7 rounded-sm border border-line bg-bg px-2.5 text-[12px] text-ink hover:bg-bg-muted disabled:opacity-50"
                  >
                    {te.saveButton}
                  </button>
                )}
                <button
                  type="button"
                  disabled={closing}
                  onClick={() => void onCloseWork()}
                  className="h-7 rounded-sm border border-line bg-bg px-3 text-[12px] text-ink hover:bg-bg-muted disabled:opacity-50"
                >
                  {tw.closeWork}
                </button>
              </div>
            </div>

            {selectedPath ? (
              <EditorPane />
            ) : (
              <div className="flex min-h-0 flex-1 items-center justify-center overflow-y-auto px-8 py-12">
                <div className="w-full max-w-[68ch] text-left">
                  {selectedLabel ? (
                    <>
                      <h1 className="font-[family-name:var(--font-serif)] text-[26px] leading-snug font-semibold tracking-[0.02em] text-ink">
                        {selectedLabel}
                      </h1>
                      <p className="mt-2 text-[13px] text-ink-soft">
                        {selectedTarget === "manuscript" ? tw.missingManuscript : tw.missingOutline}
                      </p>
                      {selectedTarget === "manuscript" && !work.read_only && (
                        <button
                          type="button"
                          onClick={() => void onCreateManuscript()}
                          className="mt-4 h-8 rounded-sm bg-accent px-3.5 text-[12.5px] font-medium text-white hover:opacity-90"
                        >
                          {tw.createManuscript}
                        </button>
                      )}
                    </>
                  ) : (
                    <p className="text-[13px] text-ink-soft">{tw.selectPrompt}</p>
                  )}
                </div>
              </div>
            )}
          </main>
        </div>
      ) : (
        <main className="min-h-0 flex-1 overflow-auto">
          <Welcome work={work} onWorkChange={setWork} />
        </main>
      )}

      {closePendingPrompt && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 px-6"
          role="dialog"
          aria-modal="true"
          aria-labelledby="close-save-dialog-title"
        >
          <div className="w-full max-w-[460px] rounded-[10px] border border-line bg-bg p-6 text-left shadow-pop">
            <h2 id="close-save-dialog-title" className="text-[15px] font-semibold text-ink">
              {te.closeSaveTitle}
            </h2>
            <p className="mt-2 text-[13px] text-ink-soft">{te.closeSaveDesc}</p>
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={cancelClosePrompt}
                className="h-7 rounded-sm border border-line bg-bg px-3 text-[12px] text-ink hover:bg-bg-muted"
              >
                {te.closeCancel}
              </button>
              <button
                type="button"
                onClick={() => void forceCloseWindow()}
                className="h-7 rounded-sm bg-danger px-3 text-[12px] font-medium text-white hover:opacity-90"
              >
                {te.closeForce}
              </button>
              <button
                type="button"
                onClick={() => {
                  cancelClosePrompt();
                  void handleCloseRequested();
                }}
                className="h-7 rounded-sm bg-accent px-3 text-[12px] font-medium text-white hover:opacity-90"
              >
                {te.closeRetrySave}
              </button>
            </div>
          </div>
        </div>
      )}

      <StatusBar workTitle={work?.title} selectedPath={selectedPath} />
    </div>
  );
}
