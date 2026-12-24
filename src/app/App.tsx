import { handoffPapyrus, type Child } from "../features/agent/papyrus";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { initializeAgentPermissions, useAgentPermissions } from "../features/agent/permissions";
import { FolderClosed, IndentIncrease, MessageCircle, PanelLeft, Save } from "lucide-react";
import { listen } from "@tauri-apps/api/event";
import { z } from "zod";
import { useAgentName, useAgentNames, usePreferences } from "../features/settings/store";
import { useAppUpdater } from "../features/settings/updater";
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
  agentOrganizeApply,
  agentListMaterials,
  closeWork,
  createWorkDraft,
  createWorkFolder,
  listWorkFolders,
  trashWorkEntry,
  type WorkFileEntry,
  type WorkFolder,
  type WorkFolderId,
  type AgentApproval,
  type AgentChange,
  type OrganizeMove,
  type AgentMaterialItem,
} from "../ipc/client";
import { AgentSidebar, agentPrefillEvent } from "../features/agent/agent-sidebar";
import type { NavigateResult } from "../features/agent/harness";
import { findSkillNodeById } from "../features/agent/skills-context";
import type { WorkInfo } from "../ipc/bindings";
import { WorkPreferenceView } from "../features/preference/WorkPreferenceView";
import { ForgeWorkspaceView } from "../features/forge/ForgeWorkspaceView";
import { useForgeStore } from "../features/forge/store";
import { SkillEditorPane } from "../features/skills/SkillEditorPane";
import {
  GUIDE_COLLECTION_VIEW_ID,
  skillsChangedEvent,
  useSkillTreeStore,
} from "../features/skills/store";
import { FolderNavigation } from "../features/workspace/FolderNavigation";
import { EntryDialog, type EntryTarget } from "../features/workspace/entry-dialog";
import { EntryLibrary } from "../features/workspace/entry-library";
import { MaterialLibrary, MaterialPreviewDialog } from "../features/workspace/material-library";
import { materialShelfName } from "../features/workspace/material-path";
import { useWorkFolders } from "../features/workspace/use-work-folders";
import {
  isWritingFolder,
  useWorkspaceFolder,
  type WorkspaceArea,
  type WorkspaceView,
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
  const [updatedTitle, setUpdatedTitle] = useState<string | null>(null);
  const workTitle = updatedTitle ?? work?.title;
  useBackupTimer(work);
  const backupError = useBackup((s) => s.error);
  const indent = usePreferences((s) => s.prefs.indent);
  useEffect(() => {
    useEditorStore.setState({ paragraphIndent: indent });
  }, [indent]);
  const workRef = useRef(work);
  useLayoutEffect(() => {
    workRef.current = work;
    return () => {
      workRef.current = null;
    };
  }, [work]);
  const [closing, setClosing] = useState(false);

  const [sidebarVisible, setSidebarVisible] = useState(true);
  const [agentView, setAgentView] = useState<{
    area: WorkspaceArea;
    panel: "history" | "chat";
    expanded?: boolean;
  } | null>(null);
  const [homePanel, setHomePanel] = useState<"history" | "chat">("chat");
  const [applyingAgentChange, setApplyingAgentChange] = useState(false);
  const agentWriteQueue = useRef(Promise.resolve());
  const [folderRevision, setFolderRevision] = useState(0);
  const [selectedEntryDirectory, setEntryDirectory] = useState<string | null>(null);
  const [materialShelf, setMaterialShelf] = useState<string | null>(null);
  const [entryTarget, setEntryTarget] = useState<EntryTarget | null>(null);
  const [materialPreview, setMaterialPreview] = useState<AgentMaterialItem | null>(null);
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
    getSelectedFolder,
    selectFolder,
    followRenamedFile,
    resetFolder,
  } = useWorkspaceFolder();
  useEffect(() => {
    usePreferences.setState({
      work: work && updatedTitle !== null ? { ...work, title: updatedTitle } : work,
      outline: selectedFolder === "outline",
    });
  }, [work, selectedFolder, updatedTitle]);
  useEffect(() => {
    void useAgentNames.getState().loadWork(work?.id ?? null);
  }, [work?.id]);
  useEffect(() => {
    if (!useAgentPermissions.getState().loaded) {
      void initializeAgentPermissions();
    }
  }, []);
  const autoUpdate = usePreferences((s) => s.prefs.auto_update);
  useEffect(() => {
    void useAppUpdater.getState().initVersion();
  }, []);
  useEffect(() => {
    if (!autoUpdate) return;
    const timer = window.setTimeout(() => {
      void useAppUpdater.getState().checkAndStageUpdate(true);
    }, 5000);
    return () => window.clearTimeout(timer);
  }, [autoUpdate]);
  useEffect(() => {
    if (work?.id) {
      void useForgeStore.getState().loadViews(work.id);
    } else {
      useForgeStore.getState().reset();
    }
  }, [work?.id]);
  useReadingPosition(work?.id, work?.path, selectFolder, setDraftNotice);
  const inHome = selectedFolder === "home";
  const canOpenAgent = !inHome && selectedFolder !== "preference";
  const agentArea: WorkspaceArea = inHome
    ? "preference"
    : selectedFolder === "material"
      ? "entry"
      : selectedFolder;
  const agentTitle = useAgentName(agentArea);
  const agentPanel = inHome
    ? homePanel
    : canOpenAgent && agentView?.area === agentArea
      ? agentView.panel
      : "closed";
  const assistantTrigger = useRef<HTMLButtonElement>(null);
  const agentVisible = agentPanel !== "closed";
  const agentExpanded = inHome || (agentVisible && Boolean(agentView?.expanded));
  const restoreAssistantFocus = useRef(false);
  useLayoutEffect(() => {
    if (!agentVisible && restoreAssistantFocus.current) {
      restoreAssistantFocus.current = false;
      assistantTrigger.current?.focus();
    }
  }, [agentVisible]);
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
          if (parsed.data.path.toLowerCase().startsWith(`${tf.folders.board.toLowerCase()}/`)) {
            void useForgeStore.getState().refreshIfLoaded(work.id);
          }
          setFolderRevision((revision) => revision + 1);
        }),
        listen("fs:renamed", (event) => {
          const parsed = fsRenamedPayloadSchema.safeParse(event.payload);
          if (!parsed.success) return;
          void followRenamedFile(parsed.data.from, parsed.data.to, () => active);
          const { from, to } = parsed.data;
          setEntryDirectory((directory) => {
            if (directory === from) return to;
            return directory?.startsWith(`${from}/`)
              ? to + directory.slice(from.length)
              : directory;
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
      } else if (!canEditFiles || !selectedPath || agentExpanded) {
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
  }, [work, canEditFiles, selectedPath, agentExpanded, toggleEditorMode, openFindBar, saveCurrent]);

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
      useForgeStore.getState().reset();
      resetFolder();
      setEntryDirectory(null);
      setMaterialShelf(null);
      setMaterialPreview(null);
      setAgentView(null);
      setHomePanel("chat");
      setDraftNotice("");
      setUpdatedTitle(null);
      workRef.current = null;
      setWork(null);
    } finally {
      endFileAction();
      setClosing(false);
    }
  }

  async function onSelectFolder(folder: WorkspaceView) {
    const changed = await selectFolder(folder);
    if (changed) {
      setAgentView(null);
      if (folder === "home") {
        setHomePanel("chat");
        setSidebarVisible(true);
      }
      setDraftNotice("");
    }
    return changed;
  }

  async function onOpenFile(path: string) {
    const result = await navigateToTarget(path);
    if (workRef.current === work && result.error) setDraftNotice(result.error);
  }

  async function navigateToTarget(targetPath: string, line?: number): Promise<NavigateResult> {
    const source = getSelectedFolder();
    const blocked = { opened: false, error: tw.panelSwitchBlocked };
    const unavailable = { opened: false, error: zhCN.editor.openFailed };
    const stillInSource = () => workRef.current === work && getSelectedFolder() === source;
    if (!work || !stillInSource() || entryCloseRequest.current || materialPreview) return blocked;

    const lower = targetPath.toLowerCase();
    const matchesPath = (path: string) => path.toLowerCase() === lower;
    const findFolder = (folders: WorkFolder[] | null) =>
      folders?.find((folder) => folder.files.some(matchesPath));
    const cachedFolders = folderState.folders;
    const cachedMatch = findFolder(cachedFolders);
    const folders = cachedMatch ? cachedFolders : await listWorkFolders().catch(() => null);
    if (!stillInSource()) return blocked;
    const folder = cachedMatch ?? findFolder(folders);
    const materialFolder = folders?.find((item) => item.id === "material");
    let preview: AgentMaterialItem | undefined;
    if (
      !isMarkdownPath(targetPath) &&
      (folder?.id === "material" ||
        (!folder &&
          materialFolder &&
          lower.startsWith(`${materialFolder.directory.toLowerCase()}/`)))
    ) {
      const items = await agentListMaterials(work.id).catch(() => []);
      if (!stillInSource()) return blocked;
      preview = items.find((item) => matchesPath(item.path));
      if (!preview) return unavailable;
    }
    const targetArea = folder?.id ?? (preview ? "material" : undefined);
    const resolvedPath = folder?.files.find(matchesPath) ?? preview?.path ?? targetPath;
    if (!targetArea) return unavailable;

    let destination: WorkspaceArea = targetArea;
    let skillId: string | undefined;
    if (targetArea === "guide") {
      let { tree } = useSkillTreeStore.getState();
      let node = tree && findSkillNodeById(tree.root, resolvedPath);
      if (!node) {
        await loadSkillTree(work.id, { silent: true });
        if (!stillInSource()) return blocked;
        tree = useSkillTreeStore.getState().tree;
        node = tree && findSkillNodeById(tree.root, resolvedPath);
      }
      if (node?.is_root) destination = "preference";
      else skillId = node?.id;
    }

    if (source !== destination && !(await onSelectFolder(destination))) return blocked;
    if (workRef.current !== work || getSelectedFolder() !== destination) return blocked;
    setDraftNotice("");
    if (isWritingFolder(destination)) {
      if (!beginFileAction()) return blocked;
      try {
        await openTargetFile(resolvedPath);
        const editor = useEditorStore.getState();
        if (editor.activePath?.toLowerCase() !== lower) return blocked;
        if (editor.error) return unavailable;
        if (line !== undefined) editor.revealLine(line);
      } finally {
        endFileAction();
      }
    } else if (destination === "entry") {
      const parent = resolvedPath.slice(0, resolvedPath.lastIndexOf("/"));
      setEntryDirectory(parent);
      setEntryTarget({ kind: "existing", path: resolvedPath });
    } else if (destination === "material") {
      if (materialFolder)
        setMaterialShelf(materialShelfName(resolvedPath, materialFolder.directory));
      if (preview) setMaterialPreview(preview);
      else setEntryTarget({ kind: "material", path: resolvedPath });
    } else if (skillId) {
      selectSkillNode(skillId);
    } else if (destination === "board" || destination === "guide") {
      setEntryTarget({ kind: "existing", path: resolvedPath });
    }
    setAgentView((current) => (current?.expanded ? { ...current, expanded: false } : current));
    return { opened: true, area: destination };
  }

  async function showEntryDirectory(directory: string | null) {
    if (getSelectedFolder() !== "entry" && !(await onSelectFolder("entry"))) return false;
    setEntryDirectory(directory);
    return true;
  }

  async function showMaterialShelf(shelf: string | null) {
    if (getSelectedFolder() === "material" || (await onSelectFolder("material")))
      setMaterialShelf(shelf);
  }

  async function jumpToSkill(skillId?: string) {
    if (getSelectedFolder() !== "guide") {
      const switched = await onSelectFolder("guide");
      if (!switched) return;
    }
    selectSkillNode(skillId ?? GUIDE_COLLECTION_VIEW_ID);
  }

  async function openAgentFromPreference(area: WorkspaceArea, node?: Child) {
    if (area === "preference") {
      if (!await onSelectFolder("home")) return;
      if (node) setHomePanel("chat");
    } else {
      if (!await onSelectFolder(area)) return;
      setAgentView({ area, panel: "chat" });
    }
    if (work && node) handoffPapyrus(work.id, node);
  }

  async function jumpToPreference() {
    if (getSelectedFolder() !== "preference") {
      await onSelectFolder("preference");
    }
  }

  function askMaterialAssistant(path: string) {
    setAgentView({ area: "entry", panel: "chat" });
    window.dispatchEvent(
      new CustomEvent(agentPrefillEvent, {
        detail: { area: "entry", text: zhCN.before.materialAssistantPrefill(path) },
      }),
    );
  }

  function askForgeAtlas(prompt: string) {
    setAgentView({ area: "board", panel: "chat" });
    window.dispatchEvent(
      new CustomEvent(agentPrefillEvent, {
        detail: { area: "board", text: prompt },
      }),
    );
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

  function toggleAgentExpanded() {
    setAgentView((current) => (current ? { ...current, expanded: !current.expanded } : current));
  }

  function applyAgentChange(
    area: WorkspaceArea,
    proposal: AgentChange,
    approval: AgentApproval,
    signal?: AbortSignal,
  ) {
    // 后台会话可以同时提交变更，同一作品的文件动作仍须依次进行。
    const request = agentWriteQueue.current.then(async () => {
      signal?.throwIfAborted();
      if (!work || workRef.current !== work || work.read_only || !beginFileAction()) {
        throw new Error(zhCN.agent.applyFailed);
      }
      const editor = useEditorStore.getState();
      const current = editor.activePath;
      const affectsCurrent = current?.toLowerCase() === proposal.path.toLowerCase();
      let renamedTo: string | null = null;
      try {
        if (affectsCurrent && (editor.dirty || editor.saving || editor.composing)) {
          throw new Error(zhCN.agent.saveFirst);
        }
        if (affectsCurrent) setApplyingAgentChange(true);
        const path = await agentApplyChange(work.id, area, proposal.id, approval);
        if (workRef.current !== work) return;
        const guidesDir = useSkillTreeStore.getState().tree?.guides_dir ?? tf.folders.guide;
        const guidesPrefix = `${guidesDir.toLowerCase()}/`;
        if (
          proposal.path.toLowerCase().startsWith(guidesPrefix) ||
          path.toLowerCase().startsWith(guidesPrefix)
        ) {
          await loadSkillTree(work.id, { silent: true });
          window.dispatchEvent(new CustomEvent(skillsChangedEvent));
        }
        const boardDir =
          folderState.folders?.find((folder) => folder.id === "board")?.directory ?? tf.folders.board;
        const boardPrefix = `${boardDir.toLowerCase()}/`;
        if (
          area === "board" ||
          proposal.path.toLowerCase().startsWith(boardPrefix) ||
          path.toLowerCase().startsWith(boardPrefix)
        ) {
          await useForgeStore.getState().refreshIfLoaded(work.id);
        }
        const latest = useEditorStore.getState();
        if (current && affectsCurrent && latest.activePath === current) {
          if (proposal.kind === "trash") {
            if (latest.dirty || latest.saving || latest.composing) {
              await handleExternalFileChanged(current, "removed");
            } else {
              clearEditor();
            }
          }
          if (proposal.kind === "edit") await handleExternalFileChanged(current, "modified");
          if (proposal.kind === "rename") renamedTo = path;
        }
      } finally {
        setFolderRevision((revision) => revision + 1);
        if (affectsCurrent) setApplyingAgentChange(false);
        endFileAction();
      }
      if (current && renamedTo) {
        await followRenamedFile(current, renamedTo, () => workRef.current === work);
      }
    });
    agentWriteQueue.current = request.catch(() => {});
    return request;
  }
  function organizeWork(moves: OrganizeMove[]) {
    const request = agentWriteQueue.current.then(async () => {
      if (!work || workRef.current !== work || work.read_only || !beginFileAction()) {
        throw new Error(zhCN.agent.applyFailed);
      }
      try {
        await agentOrganizeApply(work.id, moves);
      } finally {
        setFolderRevision((revision) => revision + 1);
        endFileAction();
      }
    });
    agentWriteQueue.current = request.catch(() => {});
    return request;
  }
  const effectiveMode = canSwitchMode ? editorMode : "source";
  const showEditorControls = canEditFiles && !agentExpanded;
  const toolbarLabel = (agentExpanded ? null : selectedLabel) ?? workTitle;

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
      <TitleBar
        workTitle={workTitle}
        activeLabel={selectedLabel}
        homeActive={inHome}
        onSelectHome={work ? () => void onSelectFolder("home") : undefined}
      />

      {work ? (
        <div className="flex min-h-0 flex-1 overflow-hidden">
          <FolderNavigation
            workId={work.id}
            selected={selectedFolder}
            onSelect={onSelectFolder}
            onOpenAgent={(area,node) => void openAgentFromPreference(area,node)}
            onJumpToPreference={() => void jumpToPreference()}
            activePath={selectedPath}
            visible={sidebarVisible}
            onCollapse={() => setSidebarVisible(false)}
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
            onAskAtlas={askForgeAtlas}
          />
          <main className="grid min-h-0 min-w-0 flex-1 grid-cols-[minmax(0,1fr)_auto] grid-rows-[auto_minmax(0,1fr)] bg-bg">
            <div
              className={`@container/document row-start-1 min-w-0 ${agentExpanded ? "col-span-full" : "col-start-1"}`}
            >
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
                  <span title={toolbarLabel} className="truncate font-medium text-ink">
                    {toolbarLabel}
                  </span>
                  {selectedLabel && showEditorControls && (
                    <span className="hidden shrink-0 rounded-sm bg-bg-subtle px-1.5 @min-[650px]/document:inline py-0.5 text-[11px] text-ink-soft">
                      {tf.areas[selectedFolder].cn}
                    </span>
                  )}
                  {showEditorControls &&
                    (selectedStatus === "draft" ||
                      selectedStatus === "revising" ||
                      selectedStatus === "done") && (
                      <span className="hidden shrink-0 text-[11px] text-ink-soft @min-[720px]/document:inline">
                        {zhCN.tree.statusLabels[selectedStatus]}
                      </span>
                    )}
                  {work.read_only && <span className="text-[11px] text-accent">{tw.readonly}</span>}
                </div>

                <div className="ml-auto flex shrink-0 items-center gap-1 @min-[560px]/document:gap-2 @max-[240px]/document:gap-px @max-[240px]/document:[&>button]:w-[26px] @max-[240px]/document:[&>button]:justify-center @max-[240px]/document:[&>button]:px-0">
                  {showEditorControls && saveIndicator && (
                    <span className="hidden text-[11px] text-ink-soft @min-[720px]/document:inline">
                      {saveIndicator}
                    </span>
                  )}

                  {showEditorControls && selectedPath && effectiveMode === "edit" && (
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
                      <span className="hidden @min-[610px]/document:inline">
                        {te.indentToggleLabel}
                      </span>
                    </button>
                  )}

                  {showEditorControls && selectedPath && canSwitchMode && (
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

                  {showEditorControls && selectedPath && !fileReadOnly && !work.read_only && (
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => void saveCurrent("manual")}
                      aria-label={te.saveButton}
                      title={te.saveButton}
                      className="inline-flex h-7 items-center justify-center rounded-sm border border-line bg-bg px-1.5 text-[12px] text-ink hover:bg-bg-muted disabled:opacity-50 @min-[540px]/document:px-2.5"
                    >
                      <Save
                        size={14}
                        strokeWidth={1.5}
                        aria-hidden="true"
                        className="@min-[540px]/document:hidden"
                      />
                      <span className="hidden @min-[540px]/document:inline">{te.saveButton}</span>
                    </button>
                  )}
                  {canOpenAgent && !agentExpanded && (
                    <button
                      type="button"
                      ref={assistantTrigger}
                      aria-label={agentTitle}
                      title={agentTitle}
                      aria-controls="writing-assistant"
                      aria-pressed={agentVisible}
                      onClick={() =>
                        setAgentView(agentVisible ? null : { area: agentArea, panel: "history" })
                      }
                      className={`inline-flex h-7 shrink-0 items-center gap-1 rounded-sm border border-line px-2 text-[12px] hover:bg-bg-muted ${agentVisible ? "bg-accent-soft text-accent" : "bg-bg text-ink"}`}
                    >
                      <MessageCircle size={14} strokeWidth={1.5} aria-hidden="true" />
                      <span className="hidden @min-[450px]/document:inline">
                        {agentTitle}
                      </span>
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={closing}
                    onClick={() => void onCloseWork()}
                    aria-label={tw.closeWork}
                    title={tw.closeWork}
                    className="inline-flex h-7 items-center justify-center rounded-sm border border-line bg-bg px-1.5 text-[12px] text-ink hover:bg-bg-muted disabled:opacity-50 @min-[570px]/document:px-3"
                  >
                    <FolderClosed
                      size={14}
                      strokeWidth={1.5}
                      className="@min-[570px]/document:hidden"
                      aria-hidden="true"
                    />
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
            </div>
            <div
              className={`@container/document col-start-1 row-start-2 min-h-0 min-w-0 ${agentExpanded ? "hidden" : "flex flex-col"}`}
            >
              {selectedFolder === "entry" ? (
                <EntryLibrary
                  key={entryDirectory ?? ""}
                  directory={entryDirectory}
                  folder={entryFolder}
                  onSelectFolder={(path) => void showEntryDirectory(path)}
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
                  onSelectFolder={(path) => void showMaterialShelf(path)}
                  revision={folderRevision}
                  onOpen={(path) => void onOpenFile(path)}
                  onAskAssistant={askMaterialAssistant}
                />
              ) : selectedFolder === "preference" ? (
                <WorkPreferenceView
                  onOpenAgent={(area,node)=>void openAgentFromPreference(area,node)}
                  workId={work.id}
                  readOnly={work.read_only || closing}
                  onTitleUpdated={(nextTitle) => {
                    if (workRef.current === work) setUpdatedTitle(nextTitle);
                  }}
                  onOpenTutorial={(skillId) => void jumpToSkill(skillId)}
                />
              ) : selectedFolder === "guide" ? (
                <SkillEditorPane
                  workId={work.id}
                  readOnly={work.read_only || closing}
                  onOpenPreference={() => void jumpToPreference()}
                />
              ) : selectedFolder === "board" ? (
                <ForgeWorkspaceView
                  workId={work.id}
                  readOnly={work.read_only || closing}
                  onNavigate={(targetPath, line) => void navigateToTarget(targetPath, line)}
                  onAskAtlas={askForgeAtlas}
                />
              ) : selectedFolder === "home" ? null : canEditFiles && selectedPath ? (
                <div
                  inert={closing || applyingAgentChange}
                  className="flex min-h-0 flex-1 flex-col"
                >
                  <EditorPane workId={work.id} area={selectedFolder} />
                </div>
              ) : (
                <div className="flex min-h-0 flex-1 items-center justify-center px-8 py-12">
                  <p className="text-[13px] text-ink-soft">{tf.selectPrompt}</p>
                </div>
              )}
            </div>
            <div
              className={`flex min-h-0 min-w-0 ${agentExpanded ? "col-span-full row-start-2" : "col-start-2 row-span-2 row-start-1"}`}
            >
              <AgentSidebar
                key={work.id}
                workId={work.id}
                area={agentArea}
                folders={folderState.folders}
                onOpenReference={onOpenFile}
                onOpenChild={(node) => void openAgentFromPreference(node.area,node)}
                onNavigate={navigateToTarget}
                panel={agentPanel}
                expanded={agentExpanded}
                {...(canOpenAgent ? { onToggleExpanded: toggleAgentExpanded } : {})}
                activePath={canEditFiles ? selectedPath : null}
                readOnly={work.read_only}
                onOrganize={organizeWork}
                onApply={(proposal, approval, signal) =>
                  applyAgentChange(agentArea, proposal, approval, signal)
                }
                onPanelChange={(panel) => {
                  if (inHome) setHomePanel(panel);
                  else if (canOpenAgent) {
                    setAgentView((current) =>
                      current?.area === agentArea ? { ...current, panel } : { area: agentArea, panel },
                    );
                  }
                }}
                onClose={() => {
                  if (inHome) setHomePanel("history");
                  else {
                    restoreAssistantFocus.current = true;
                    setAgentView(null);
                  }
                }}
              />
            </div>
          </main>
          {entryTarget && (
            <EntryDialog
              target={entryTarget}
              rootDirectory={entryFolder?.directory ?? tf.folders.entry}
              readOnly={work.read_only || selectedFolder === "board" || selectedFolder === "guide"}
              closeRequestRef={entryCloseRequest}
              onClose={() => setEntryTarget(null)}
              onSaved={() => setFolderRevision((revision) => revision + 1)}
            />
          )}
          {materialPreview && (
            <MaterialPreviewDialog
              workId={work.id}
              item={materialPreview}
              onClose={() => setMaterialPreview(null)}
              onAskAssistant={(path) => {
                setMaterialPreview(null);
                askMaterialAssistant(path);
              }}
            />
          )}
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

      <StatusBar workTitle={workTitle} selectedPath={selectedPath} />
    </div>
  );
}
