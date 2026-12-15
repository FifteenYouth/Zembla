import { useEffect, useMemo, useRef, useState } from "react";
import { FolderClosed, IndentIncrease, MessageCircle, PanelLeft, Save } from "lucide-react";
import { listen } from "@tauri-apps/api/event";
import { z } from "zod";
import { usePreferences } from "../features/settings/store";
import { useBackupTimer, useBackup } from "../features/settings/backup";
import { useReadingPosition, rememberPosition } from "../features/settings/position";
import { WelcomeSettings } from "../features/settings/settings-dialog";
import { TitleBar } from "./TitleBar";
import { StatusBar } from "./StatusBar";
import { Welcome } from "../features/welcome/Welcome";
import { EditorPane } from "../features/editor/EditorPane";
import {
  isMarkdownPath,
  registerFrontmatterSavedListener,
  useEditorStore,
} from "../features/editor/store";
import { zhCN } from "../i18n/zh-CN";
import {
  agentApplyChange,
  closeWork,
  createWorkDraft,
  createWorkFolder,
  listWorkFolders,
  trashWorkEntry,
  type WorkFileEntry,
  type WorkFolderId,
  type AgentApproval,
  type AgentChange,
} from "../ipc/client";
import { AgentSidebar, agentPrefillEvent } from "../features/agent/agent-sidebar";
import type { AgentPermission, NavigateResult } from "../features/agent/harness";
import { findSkillNodeById } from "../features/agent/skills-context";
import type { WorkInfo } from "../ipc/bindings";
import { WorkPreferenceView } from "../features/preference/WorkPreferenceView";
import { SkillEditorPane } from "../features/skills/SkillEditorPane";
import { skillsChangedEvent, useSkillTreeStore } from "../features/skills/store";
import { FolderNavigation } from "../features/workspace/FolderNavigation";
import { EntryDialog, type EntryTarget } from "../features/workspace/entry-dialog";
import { EntryLibrary } from "../features/workspace/entry-library";
import { MaterialLibrary } from "../features/workspace/material-library";
import { useWorkFolders } from "../features/workspace/use-work-folders";
import {
  isWritingFolder,
  useWorkspaceFolder,
  type WorkspaceArea,
} from "../features/workspace/useWorkspaceFolder";

const tw = zhCN.workspace;
const tf = zhCN.workFolders;
const te = zhCN.editor;

const fsChangedPayloadSchema = z.object({
  path: z.string(),
  kind: z.enum(["created", "modified", "removed"]),
});

const fsRenamedPayloadSchema = z.object({
  from: z.string(),
  to: z.string(),
});

export function App({
  initialWork = null,
  startupFailed = false,
}: { initialWork?: WorkInfo | null; startupFailed?: boolean } = {}) {
  const [work, setWork] = useState<WorkInfo | null>(initialWork);
  useBackupTimer(work);
  const backupError = useBackup((s) => s.error);
  const indent = usePreferences((s) => s.prefs.indent);
  useEffect(() => {
    useEditorStore.setState({ paragraphIndent: indent });
  }, [indent]);
  const workRef = useRef(work);
  useEffect(() => {
    workRef.current = work;
  }, [work]);
  const [closing, setClosing] = useState(false);

  const [sidebarVisible, setSidebarVisible] = useState(true);
  const [agentView, setAgentView] = useState<{
    area: WorkspaceArea;
    panel: "history" | "chat";
  } | null>(null);
  const [agentPermission, setAgentPermission] = useState<AgentPermission>("strict");
  const [applyingAgentChange, setApplyingAgentChange] = useState(false);
  const [folderRevision, setFolderRevision] = useState(0);
  const [selectedEntryDirectory, setEntryDirectory] = useState<string | null>(null);
  const [materialShelf, setMaterialShelf] = useState<string | null>(null);
  const [entryTarget, setEntryTarget] = useState<EntryTarget | null>(null);
  const entryCloseRequest = useRef<(() => void) | null>(null);
  const folderState = useWorkFolders(work, folderRevision);
  const entryFolder = folderState.folders?.find((folder) => folder.id === "entry");
  // 没有根目录卡片时，直接打开第一个有内容的分类。
  const entryDirectory = useMemo(() => {
    if (!entryFolder || selectedEntryDirectory) return selectedEntryDirectory;
    const parents = new Set(entryFolder.files.map((path) => path.slice(0, path.lastIndexOf("/"))));
    if (parents.has(entryFolder.directory)) return null;
    return (
      entryFolder.directories.find((dir) => parents.has(dir)) ?? entryFolder.directories[0] ?? null
    );
  }, [entryFolder, selectedEntryDirectory]);
  const [draftNotice, setDraftNotice] = useState("");
  const {
    beginFileAction,
    endFileAction,
    selectedFolder,
    selectFolder,
    followRenamedFile,
    resetFolder,
  } = useWorkspaceFolder();
  useEffect(() => {
    usePreferences.setState({ work, outline: selectedFolder === "outline" });
  }, [work, selectedFolder]);
  useReadingPosition(work?.id, work?.path, selectFolder, setDraftNotice);
  const agentPanel = agentView?.area === selectedFolder ? agentView.panel : "closed";
  const assistantTrigger = useRef<HTMLButtonElement>(null);
  const agentVisible = agentPanel !== "closed";
  const canEditFiles = isWritingFolder(selectedFolder);
  const selectedPath = useEditorStore((s) => s.activePath);
  const selectedLabel = selectedPath?.split("/").at(-1) ?? null;
  const selectedStatus = useEditorStore((s) => s.frontmatter?.fields.status);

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
  const saveCurrent = useEditorStore((s) => s.saveCurrent);
  const flushBeforeSwitchOrClose = useEditorStore((s) => s.flushBeforeSwitchOrClose);
  const clearEditor = useEditorStore((s) => s.clearEditor);
  const handleExternalFileChanged = useEditorStore((s) => s.handleExternalFileChanged);
  const handleCloseRequested = useEditorStore((s) => s.handleCloseRequested);
  const cancelClosePrompt = useEditorStore((s) => s.cancelClosePrompt);
  const forceCloseWindow = useEditorStore((s) => s.forceCloseWindow);

  useEffect(() => {
    setWorkReadOnly(work?.read_only ?? false);
    if (!work) clearEditor();
  }, [work, clearEditor, setWorkReadOnly]);

  const loadSkillTree = useSkillTreeStore((s) => s.load);
  const selectSkillNode = useSkillTreeStore((s) => s.select);
  const resetSkillTree = useSkillTreeStore((s) => s.reset);
  const workId = work?.id ?? null;

  useEffect(() => {
    if (!workId) {
      resetSkillTree();
      return;
    }
    void loadSkillTree(workId);
  }, [workId, loadSkillTree, resetSkillTree]);

  useEffect(() => {
    if (!workId || folderRevision === 0) return;
    void loadSkillTree(workId, { silent: true });
  }, [workId, folderRevision, loadSkillTree]);

  useEffect(() => {
    if (!work) return;
    registerFrontmatterSavedListener(() => setFolderRevision((revision) => revision + 1));
    return () => registerFrontmatterSavedListener(null);
  }, [work]);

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
          setFolderRevision((revision) => revision + 1);
        }),
        listen("fs:renamed", (event) => {
          const parsed = fsRenamedPayloadSchema.safeParse(event.payload);
          if (!parsed.success) return;
          void followRenamedFile(parsed.data.from, parsed.data.to, () => active);
          const { from, to } = parsed.data;
          setEntryDirectory((directory) => {
            if (directory === from) return to;
            return directory?.startsWith(`${from}/`) ? to + directory.slice(from.length) : directory;
          });
          setFolderRevision((revision) => revision + 1);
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
  }, [work, handleExternalFileChanged, followRenamedFile]);

  useEffect(() => {
    if (!work) return;
    function onKeyDown(event: KeyboardEvent) {
      // 中文输入法组合期间绝不触发快捷键或保存，见 05 第 3 节。
      if (event.isComposing || event.keyCode === 229) return;
      if ((event.ctrlKey || event.metaKey) && event.key === "\\") {
        event.preventDefault();
        setSidebarVisible((visible) => !visible);
      } else if (!canEditFiles || !selectedPath) {
        return;
      } else if ((event.ctrlKey || event.metaKey) && event.key === "/") {
        event.preventDefault();
        toggleEditorMode();
      } else if (
        (event.ctrlKey || event.metaKey) &&
        !event.shiftKey &&
        event.key.toLowerCase() === "f"
      ) {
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
  }, [work, canEditFiles, selectedPath, toggleEditorMode, openFindBar, saveCurrent]);

  useEffect(() => {
    let unlisten: (() => void) | null = null;
    let active = true;
    try {
      void listen("app:close-requested", () => {
        if (entryCloseRequest.current) entryCloseRequest.current();
        else if (document.querySelector("dialog[open][data-pending-settings]")) return;
        else if (document.querySelector("dialog[open][data-settings]")) {
          const settings = document.querySelector<HTMLDialogElement>("dialog[open][data-settings]");
          (settings?.querySelector<HTMLDialogElement>("dialog[open]") ?? settings)?.close();
        } else if (usePreferences.getState().prefs.remember)
          void rememberPosition().then(handleCloseRequested);
        else void handleCloseRequested();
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
    if (closing || !beginFileAction()) return;
    setClosing(true);
    try {
      await rememberPosition();
      const saved = await flushBeforeSwitchOrClose();
      if (!saved || useEditorStore.getState().dirty) return;
      try {
        await closeWork();
      } catch (error) {
        setDraftNotice(error instanceof Error ? error.message : zhCN.welcome.unknownError);
        return;
      }
      clearEditor();
      resetFolder();
      setEntryDirectory(null);
      setMaterialShelf(null);
      setAgentView(null);
      setDraftNotice("");
      setWork(null);
    } finally {
      endFileAction();
      setClosing(false);
    }
  }

  async function onSelectFolder(folder: WorkspaceArea) {
    const changed = await selectFolder(folder);
    if (changed) {
      setAgentView(null);
      setDraftNotice("");
    }
    return changed;
  }

  async function onOpenFile(path: string) {
    if (selectedFolder === "entry" || selectedFolder === "material") {
      if (folderState.folders?.find((folder) => folder.id === selectedFolder)?.files.includes(path)) {
        setEntryTarget({ kind: selectedFolder === "entry" ? "existing" : "material", path });
      }
      return;
    }
    if (!canEditFiles || !beginFileAction()) return;
    setDraftNotice("");
    try {
      await openTargetFile(path);
    } finally {
      endFileAction();
    }
  }

  async function navigateToTarget(targetPath: string, line?: number): Promise<NavigateResult> {
    if (!work) return { opened: false, error: zhCN.workspace.panelSwitchBlocked };
    const folders = folderState.folders ?? (await listWorkFolders().catch(() => null));
    const lower = targetPath.toLowerCase();
    const matchedFolder = folders?.find((folder) =>
      folder.files.some((file) => file.toLowerCase() === lower),
    );
    const resolvedPath =
      matchedFolder?.files.find((file) => file.toLowerCase() === lower) ?? targetPath;
    const rawId = matchedFolder?.id;
    const targetArea: WorkspaceArea | undefined = rawId;

    if (targetArea === "guide") {
      if (selectedFolder !== "guide") {
        const switched = await onSelectFolder("guide");
        if (!switched) {
          return { opened: false, error: zhCN.workspace.panelSwitchBlocked };
        }
      }
      const tree = useSkillTreeStore.getState().tree;
      const matchedNode = tree ? findSkillNodeById(tree.root, resolvedPath) : null;
      if (matchedNode?.is_root) {
        await onSelectFolder("preference");
        return { opened: true, area: "preference" };
      }
      if (matchedNode) {
        selectSkillNode(matchedNode.id);
      }
      return { opened: true, area: "guide" };
    }

    if (targetArea === "entry" || targetArea === "material") {
      setEntryTarget({
        kind: targetArea === "entry" ? "existing" : "material",
        path: resolvedPath,
      });
      return { opened: true, area: targetArea };
    }

    if (targetArea === "outline" || targetArea === "manuscript") {
      if (selectedFolder !== targetArea) {
        const switched = await onSelectFolder(targetArea);
        if (!switched) {
          return { opened: false, error: zhCN.workspace.panelSwitchBlocked };
        }
      }
      if (!beginFileAction()) {
        return { opened: false, error: zhCN.workspace.panelSwitchBlocked };
      }
      setDraftNotice("");
      try {
        await openTargetFile(resolvedPath);
        if (useEditorStore.getState().activePath?.toLowerCase() !== lower) {
          return { opened: false, error: zhCN.editor.openFailed };
        }
        if (line !== undefined) {
          useEditorStore.getState().revealLine(line);
        }
        return { opened: true, area: targetArea };
      } finally {
        endFileAction();
      }
    }

    return {
      opened: false,
      ...(targetArea ? { area: targetArea } : {}),
      error: zhCN.workspace.selectPrompt,
    };
  }

  async function showEntryDirectory(directory: string | null) {
    if (selectedFolder !== "entry" && !(await onSelectFolder("entry"))) return false;
    setEntryDirectory(directory);
    return true;
  }

  async function showMaterialShelf(shelf: string | null) {
    if (selectedFolder === "material" || (await onSelectFolder("material")))
      setMaterialShelf(shelf);
  }

  async function jumpToSkill(skillId?: string) {
    if (selectedFolder !== "guide") {
      const switched = await onSelectFolder("guide");
      if (!switched) return;
    }
    if (skillId) {
      selectSkillNode(skillId);
    }
  }

  async function jumpToPreference() {
    if (selectedFolder !== "preference") {
      await onSelectFolder("preference");
    }
  }

  async function onCreateDraft(folder: WorkFolderId, title: string, parent: string | null) {
    if (!canEditFiles || folder !== selectedFolder || !beginFileAction()) {
      throw new Error(tf.createFailed);
    }
    setDraftNotice("");
    try {
      const saved = await flushBeforeSwitchOrClose();
      if (!saved || useEditorStore.getState().dirty) throw new Error(tf.saveBeforeCreate);
      const draft = await createWorkDraft(folder, title, parent);
      setFolderRevision((revision) => revision + 1);
      await openTargetFile(draft.path, draft);
      if (useEditorStore.getState().activePath !== draft.path) {
        setDraftNotice(tf.draftCreated);
      }
    } finally {
      endFileAction();
    }
  }

  async function onCreateFolder(folder: WorkFolderId, title: string, parent: string | null) {
    const available =
      (folder === selectedFolder && canEditFiles) ||
      (folder === "entry" && (selectedFolder === "entry" || selectedFolder === "material"));
    if (!available || !beginFileAction()) {
      throw new Error(tf.createFolderFailed);
    }
    try {
      await createWorkFolder(folder, title, parent);
      setFolderRevision((revision) => revision + 1);
    } finally {
      endFileAction();
    }
  }

  async function onTrash(folder: WorkFolderId, path: string, confirmed: WorkFileEntry[]) {
    const available =
      (folder === selectedFolder && canEditFiles) ||
      (folder === "entry" && (selectedFolder === "entry" || selectedFolder === "material"));
    if (!available || !beginFileAction()) {
      throw new Error(tf.trashFailed);
    }
    try {
      const active = useEditorStore.getState().activePath?.toLowerCase();
      if (
        active &&
        confirmed.some((entry) => !entry.is_dir && entry.path.toLowerCase() === active)
      ) {
        await openTargetFile(null);
        if (useEditorStore.getState().activePath !== null) throw new Error(tf.saveBeforeTrash);
      }
      await trashWorkEntry(folder, path, confirmed);
      if (folder === "entry") {
        setEntryDirectory((directory) =>
          directory === path || directory?.startsWith(`${path}/`) ? null : directory,
        );
      }
    } finally {
      setFolderRevision((revision) => revision + 1);
      endFileAction();
    }
  }

  const canSwitchMode = isMarkdownPath(selectedPath);

  async function applyAgentChange(proposal: AgentChange, approval: AgentApproval) {
    if (!work || work.read_only || !beginFileAction()) throw new Error(zhCN.agent.applyFailed);
    try {
      const editor = useEditorStore.getState();
      const current = editor.activePath;
      if (
        current?.toLowerCase() === proposal.path.toLowerCase() &&
        (editor.dirty || editor.saving || editor.composing)
      ) {
        throw new Error(zhCN.agent.saveFirst);
      }
      setApplyingAgentChange(true);
      const path = await agentApplyChange(work.id, selectedFolder, proposal.id, approval);
      const guidesDir = (useSkillTreeStore.getState().tree?.guides_dir ?? "指南").toLowerCase();
      const guidesPrefix = `${guidesDir}/`;
      const isGuideChange =
        proposal.path.toLowerCase().startsWith(guidesPrefix) ||
        path.toLowerCase().startsWith(guidesPrefix);
      if (isGuideChange) {
        await loadSkillTree(work.id, { silent: true });
        if (typeof window !== "undefined") {
          window.dispatchEvent(new CustomEvent(skillsChangedEvent));
        }
      }
      if (current?.toLowerCase() === proposal.path.toLowerCase()) {
        if (proposal.kind === "trash") clearEditor();
        if (proposal.kind === "edit") await handleExternalFileChanged(current, "modified");
        if (proposal.kind === "rename") {
          await followRenamedFile(current, path, () => workRef.current?.id === work.id);
        }
      }
    } finally {
      setFolderRevision((revision) => revision + 1);
      setApplyingAgentChange(false);
      endFileAction();
    }
  }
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
          <FolderNavigation
            workId={work.id}
            selected={selectedFolder}
            onSelect={onSelectFolder}
            onJumpToSkill={(skillId) => void jumpToSkill(skillId)}
            onJumpToPreference={() => void jumpToPreference()}
            activePath={selectedPath}
            visible={sidebarVisible}
            onCollapse={() => setSidebarVisible(false)}
            workTitle={work.title}
            folderState={folderState}
            readOnly={work.read_only || closing}
            canEditFiles={canEditFiles}
            entryDirectory={entryDirectory}
            onSelectEntryDirectory={(directory) => void showEntryDirectory(directory)}
            onCreateEntry={(parent) => {
              void showEntryDirectory(parent).then((shown) => {
                if (shown) setEntryTarget({ kind: "new", parent });
              });
            }}
            materialShelf={materialShelf}
            onSelectMaterialShelf={(shelf) => void showMaterialShelf(shelf)}
            onOpen={onOpenFile}
            onCreate={onCreateDraft}
            onCreateFolder={onCreateFolder}
            onTrash={onTrash}
          />
          <main className="@container/document flex min-w-0 flex-1 flex-col bg-bg">
            <div className="flex min-h-9 shrink-0 flex-wrap items-center justify-between gap-x-2 gap-y-1 border-b border-line px-2 py-1 text-[12px] whitespace-nowrap text-ink-soft @max-[240px]/document:px-1 @min-[560px]/document:px-4">
              <div className="flex min-w-0 flex-1 items-center gap-2 @max-[320px]/document:basis-full">
                <button
                  type="button"
                  title={tf.toggle}
                  aria-label={tf.toggle}
                  aria-pressed={sidebarVisible}
                  onClick={() => setSidebarVisible((visible) => !visible)}
                  className="flex size-6 shrink-0 items-center justify-center rounded-sm text-ink-soft hover:bg-bg-muted hover:text-ink"
                >
                  <PanelLeft size={15} strokeWidth={1.5} />
                </button>
                <span title={selectedLabel ?? work.title} className="truncate font-medium text-ink">{selectedLabel ?? work.title}</span>
                {selectedLabel && canEditFiles && (
                  <span className="hidden shrink-0 rounded-sm bg-bg-subtle px-1.5 @min-[650px]/document:inline py-0.5 text-[11px] text-ink-soft">
                    {tf.areas[selectedFolder].cn}
                  </span>
                )}
                {(selectedStatus === "draft" ||
                  selectedStatus === "revising" ||
                  selectedStatus === "done") && (
                  <span className="hidden shrink-0 text-[11px] text-ink-soft @min-[720px]/document:inline">
                    {zhCN.tree.statusLabels[selectedStatus]}
                  </span>
                )}
                {work.read_only && <span className="text-[11px] text-accent">{tw.readonly}</span>}
              </div>

              <div className="ml-auto flex shrink-0 items-center gap-1 @min-[560px]/document:gap-2 @max-[240px]/document:gap-px @max-[240px]/document:[&>button]:w-[26px] @max-[240px]/document:[&>button]:justify-center @max-[240px]/document:[&>button]:px-0">
                {saveIndicator && (
                  <span className="hidden text-[11px] text-ink-soft @min-[720px]/document:inline">{saveIndicator}</span>
                )}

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
                    <span className="hidden @min-[610px]/document:inline">{te.indentToggleLabel}</span>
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
                      className={`h-[24px] rounded-[5px] px-2 @max-[380px]/document:px-1.5 text-[11.5px] transition-colors ${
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
                      className={`h-[24px] rounded-[5px] px-2 @max-[380px]/document:px-1.5 text-[11.5px] transition-colors ${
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
                    aria-label={te.saveButton}
                    title={te.saveButton}
                    className="inline-flex h-7 items-center justify-center rounded-sm border border-line bg-bg px-1.5 text-[12px] text-ink hover:bg-bg-muted disabled:opacity-50 @min-[540px]/document:px-2.5"
                  >
                    <Save size={14} strokeWidth={1.5} aria-hidden="true" className="@min-[540px]/document:hidden" />
                    <span className="hidden @min-[540px]/document:inline">{te.saveButton}</span>
                  </button>
                )}
                <button
                  type="button"
                  ref={assistantTrigger}
                  aria-label={zhCN.agent.titles[selectedFolder]}
                  title={zhCN.agent.titles[selectedFolder]}
                  aria-controls="writing-assistant"
                  aria-pressed={agentVisible}
                  onClick={() =>
                    setAgentView(agentVisible ? null : { area: selectedFolder, panel: "history" })
                  }
                  className={`inline-flex h-7 shrink-0 items-center gap-1 rounded-sm border border-line px-2 text-[12px] hover:bg-bg-muted ${agentVisible ? "bg-accent-soft text-accent" : "bg-bg text-ink"}`}
                >
                  <MessageCircle size={14} strokeWidth={1.5} aria-hidden="true" />
                  <span className="hidden @min-[450px]/document:inline">{zhCN.agent.titles[selectedFolder]}</span>
                </button>
                <button
                  type="button"
                  disabled={closing}
                  onClick={() => void onCloseWork()}
                  aria-label={tw.closeWork}
                  title={tw.closeWork}
                  className="inline-flex h-7 items-center justify-center rounded-sm border border-line bg-bg px-1.5 text-[12px] text-ink hover:bg-bg-muted disabled:opacity-50 @min-[570px]/document:px-3"
                >
                  <FolderClosed size={14} strokeWidth={1.5} className="@min-[570px]/document:hidden" aria-hidden="true" />
                  <span className="hidden @min-[570px]/document:inline">{tw.closeWork}</span>
                </button>
              </div>
            </div>

            {backupError && (
              <button
                role="alert"
                className="bg-panel px-4 py-2 text-xs text-danger"
                onClick={() => useBackup.setState({ error: "" })}
              >
                {backupError} · {zhCN.settings.closeBackup}
              </button>
            )}
            {draftNotice && (
              <p
                role="status"
                className="shrink-0 border-b border-line px-6 py-2 text-[12px] text-ink-soft"
              >
                {draftNotice}
              </p>
            )}
            {selectedFolder === "entry" ? (
              <EntryLibrary
                key={entryDirectory ?? ""}
                directory={entryDirectory}
                revision={folderRevision}
                readOnly={work.read_only || closing}
                onOpen={(path) => setEntryTarget({ kind: "existing", path })}
                onCreate={() => setEntryTarget({ kind: "new", parent: entryDirectory })}
                onTrash={(path, entries) => onTrash("entry", path, entries)}
              />
            ) : selectedFolder === "material" ? (
              <MaterialLibrary
                workId={work.id}
                folder={folderState.folders?.find((folder) => folder.id === "material")}
                shelf={materialShelf}
                revision={folderRevision}
                onOpen={(path) => void onOpenFile(path)}
                onAskAssistant={(path) => {
                  setAgentView({ area: "material", panel: "chat" });
                  window.dispatchEvent(
                    new CustomEvent(agentPrefillEvent, {
                      detail: {
                        area: "material",
                        text: zhCN.before.materialAssistantPrefill(path),
                      },
                    }),
                  );
                }}
              />
            ) : selectedFolder === "preference" ? (
              <WorkPreferenceView
                workId={work.id}
                readOnly={work.read_only || closing}
                onTitleUpdated={(nextTitle) =>
                  setWork((current) => (current ? { ...current, title: nextTitle } : current))
                }
                onOpenTutorial={(skillId) => void jumpToSkill(skillId)}
              />
            ) : selectedFolder === "guide" ? (
              <SkillEditorPane
                workId={work.id}
                readOnly={work.read_only || closing}
                onOpenPreference={() => void jumpToPreference()}
              />
            ) : !canEditFiles ? (
              <div className="flex min-h-0 flex-1 justify-center overflow-auto px-8 py-12">
                <div className="w-full max-w-[68ch]">
                  <h1 className="font-[family-name:var(--font-serif)] text-[26px] leading-snug font-semibold tracking-[0.02em] text-ink">
                    {tf.areas[selectedFolder].cn}
                  </h1>
                  <p className="mt-2 text-[13px] text-ink-soft">{tf.panelPending}</p>
                </div>
              </div>
            ) : selectedPath ? (
              <div inert={closing || applyingAgentChange} className="flex min-h-0 flex-1 flex-col">
                <EditorPane workId={work.id} area={selectedFolder} />
              </div>
            ) : (
              <div className="flex min-h-0 flex-1 items-center justify-center px-8 py-12">
                <p className="text-[13px] text-ink-soft">{tf.selectPrompt}</p>
              </div>
            )}
          </main>
          {entryTarget && (
            <EntryDialog
              target={entryTarget}
              rootDirectory={entryFolder?.directory ?? tf.folders.entry}
              readOnly={work.read_only}
              closeRequestRef={entryCloseRequest}
              onClose={() => setEntryTarget(null)}
              onSaved={() => setFolderRevision((revision) => revision + 1)}
            />
          )}
          <AgentSidebar
            key={`${work.id}:${selectedFolder}`}
            workId={work.id}
            area={selectedFolder}
            folders={folderState.folders}
            onOpenReference={onOpenFile}
            onNavigate={navigateToTarget}
            panel={agentPanel}
            activePath={canEditFiles ? selectedPath : null}
            readOnly={work.read_only}
            permission={agentPermission}
            onPermissionChange={setAgentPermission}
            onApply={applyAgentChange}
            onPanelChange={(panel) =>
              setAgentView((current) =>
                current?.area === selectedFolder ? { area: selectedFolder, panel } : current,
              )
            }
            onClose={() => {
              setAgentView(null);
              assistantTrigger.current?.focus();
            }}
          />
        </div>
      ) : (
        <main className="relative min-h-0 flex-1 overflow-auto">
          <WelcomeSettings />
          {startupFailed && (
            <p role="alert" className="p-3 text-danger">
              {zhCN.settings.startupError}
            </p>
          )}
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
