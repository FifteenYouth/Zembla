import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import {
  FolderOpen,
  Settings,
  Trash2,
  X,
  CodeXml,
  PenLine,
  NotebookPen,
} from "lucide-react";
import { z } from "zod";
import { zhCN } from "../i18n/zh-CN";
import type { WorkInfo } from "../ipc/bindings";
import {
  agentApplyChange,
  agentOrganizeApply,
  closeWork,
  createWorkDraft,
  createWorkFolder,
  previewWorkTrash,
  trashWorkEntry,
  type AgentApproval,
  type AgentChange,
  type OrganizeMove,
  type WorkFileEntry,
  type WorkFolder,
  type WorkFolderId,
} from "../ipc/client";
import { AgentSidebar } from "../features/agent/agent-sidebar";
import type { NavigateResult } from "../features/agent/harness";
import { handoffPapyrus, type Child } from "../features/agent/papyrus";
import { initializeAgentPermissions, useAgentPermissions } from "../features/agent/permissions";
import { skillsChangedEvent } from "../features/agent/skills-context";
import { EditorPane } from "../features/editor/EditorPane";
import {
  selectedReference,
  workReference,
} from "../features/agent/composer-attachments";
import {
  getEditorContextSnapshot,
  isMarkdownPath,
  registerFrontmatterSavedListener,
  useEditorStore,
} from "../features/editor/store";
import { useBackup, useBackupTimer } from "../features/settings/backup";
import { rememberPosition, useReadingPosition } from "../features/settings/position";
import {
  openSettingsDialogEvent,
  type SettingsBookTarget,
  type SettingsScope,
  type SettingsSectionId,
} from "../features/settings/settings-controls";
import { SettingsDialog } from "../features/settings/settings-dialog";
import { useAgentNames, usePreferences, normalizeAgentId } from "../features/settings/store";
import { AgentStudioSidebar } from "../features/harness/AgentStudioSidebar";
import { BookMenuPopover } from "../features/harness/BookMenuPopover";
import { FloatingCard } from "../features/harness/FloatingCard";
import { RoleWorkbench } from "../features/harness/RoleWorkbench";
import { Conversation } from "../features/harness/Conversation";
import { InboxPage, Inspector, WorkbenchPage } from "../features/harness/WorkbenchPages";
import { useDeskHistory } from "../features/harness/desk-history";
import { studioId, suspendBook, useDesk } from "../features/harness/desk-run";
import { SearchPane, BottomPanel } from "../features/workspace/EditorPanels";
import { type AgentTargetWork, useHarnessStore } from "../features/harness/store";
import { pick } from "../features/harness/desk-actions";
import { AssistantPickerSheet } from "../features/harness/AssistantPickerSheet";
import { useInteractionStore } from "../features/harness/interaction-state";
import { useAppUpdater } from "../features/settings/updater";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useWorkActions } from "../features/workspace/use-work-actions";
import { useCommandKeys } from "./use-command-keys";
import { StudioMenu, type Menu } from "./studio-menu";
import { QuickOpen } from "../features/workspace/quick-open";
import { useEditorTabs } from "../features/workspace/use-editor-tabs";
import { EditorTabs } from "../features/workspace/editor-tabs";
import { ResizeHandle } from "../features/workspace/resize-handle";
import type { TreeActions } from "../features/workspace/WorkFileTree";
import { AgentRightSidebar } from "../features/workspace/AgentRightSidebar";
import { EditorRightSidebar, type EditorRightSlot } from "../features/workspace/EditorRightSidebar";
import { WorkFileTree } from "../features/workspace/WorkFileTree";
import { useWorkFolders } from "../features/workspace/use-work-folders";
import { useWorkspaceFolder, type WorkspaceArea } from "../features/workspace/useWorkspaceFolder";
import { TitleBar } from "./TitleBar";

const td = zhCN.desk;
const te = zhCN.editor;
const tf = zhCN.workFolders;
const ts = zhCN.studio;
const tw = zhCN.workspace;

const fsChangedPayloadSchema = z.object({
  path: z.string(),
  kind: z.enum(["created", "modified", "removed"]),
});

const fsRenamedPayloadSchema = z.object({
  from: z.string(),
  to: z.string(),
});

function inferAreaFromPath(folders: WorkFolder[] | null, path: string | null): WorkspaceArea {
  if (!folders || !path) return "manuscript";
  const lower = path.toLowerCase();
  const matched = folders.find((f) => f.files.some((item) => item.toLowerCase() === lower));
  if (!matched) return "manuscript";
  return matched.id === "material" ? "entry" : matched.id;
}

export function App({
  initialWork = null,
  startupFailed = false,
}: { initialWork?: WorkInfo | null; startupFailed?: boolean } = {}) {
  const [work, setWork] = useState<WorkInfo | null>(initialWork);
  const workRef = useRef(work);
  useLayoutEffect(() => {
    workRef.current = work;
    return () => {
      workRef.current = null;
    };
  }, [work]);

  useBackupTimer(work);
  const backupError = useBackup((s) => s.error);
  const measureWidth = usePreferences((s) => (s.prefs.width / 68) * 650);
  const indent = usePreferences((s) => s.prefs.indent);
  useEffect(() => {
    useEditorStore.setState({ paragraphIndent: indent });
  }, [indent]);

  const mode = useInteractionStore((s) => s.mode);
  const setMode = useInteractionStore((s) => s.setMode);
  const setEditorFocus = useInteractionStore((s) => s.setEditorFocus);
  const editorTicket = useRef<string | null>(null);
  const [explorer, setExplorer] = useState<"files" | "search">("files");
  const [terminal, setTerminal] = useState(false);
  const [seed, setSeed] = useState<{ text: string; path: string | null } | null>(null);
  const [newGoal, setNewGoal] = useState<string | null>(null);
  const [leftOpen, setLeftOpen] = useState(true);
  const [editorRightOpen, setEditorRightOpen] = useState(false);
  const [editorRightSlot, setEditorRightSlot] = useState<EditorRightSlot>("resources");
  const [agentRightOpen, setAgentRightOpen] = useState(true);
  const [agentPanel, setAgentPanel] = useState<"history" | "chat">("chat");
  const [quick, setQuick] = useState(false);
  const [bookMenuOpen, setBookMenuOpen] = useState(false);
  const [agentFreeTalk, setAgentFreeTalk] = useState(false);
  const [staffingModalWork, setStaffingModalWork] = useState<AgentTargetWork | null>(null);
  const [leftWidth, setLeftWidth] = useState(235);
  const [chosen, setChosen] = useState<WorkspaceArea | null>(null);
  const [startup, setStartup] = useState(startupFailed);
  const tree = useRef<TreeActions>(null);
  const agentTargetWork = useHarnessStore((s) => s.agentTargetWork);
  const agentStageView = useHarnessStore((s) => s.agentStageView);
  const setAgentStageView = useHarnessStore((s) => s.setAgentStageView);
  const studioWorks = useHarnessStore((s) => s.studio?.works);
  const nav = useEditorTabs();
  const [epoch, setEpoch] = useState(0);

  const [closing, setClosing] = useState(false);
  const [folderRevision, setFolderRevision] = useState(0);
  const [notice, setNotice] = useState("");
  useDeskHistory(work, setNotice);
  const settingsDialogRef = useRef<HTMLDialogElement>(null);
  const [settingsMounted, setSettingsMounted] = useState(false);
  const [settingsPage, setSettingsPage] = useState<SettingsSectionId>("general");
  const [settingsScope, setSettingsScope] = useState<SettingsScope>("studio");
  const [settingsBookTarget, setSettingsBookTarget] = useState<SettingsBookTarget | null>(null);
  const [pendingTrash, setPendingTrash] = useState<{
    folder: WorkFolderId;
    path: string;
    isDir: boolean;
    entries: WorkFileEntry[];
  } | null>(null);
  const [trashBusy, setTrashBusy] = useState(false);
  const [trashError, setTrashError] = useState("");
  const trashDialogRef = useRef<HTMLDialogElement>(null);
  const agentWriteQueue = useRef(Promise.resolve());

  const folderState = useWorkFolders(work, folderRevision);
  const { beginFileAction, endFileAction, followRenamedFile } = useWorkspaceFolder();

  const activePath = useEditorStore((s) => s.activePath);
  const wordCount = useEditorStore((s) => s.wordCount?.chars ?? 0);
  const dirty = useEditorStore((s) => s.dirty);
  const saving = useEditorStore((s) => s.saving);
  const lastSavedAt = useEditorStore((s) => s.lastSavedAt);
  const fileReadOnly = useEditorStore((s) => s.fileReadOnly);
  const editorMode = useEditorStore((s) => s.editorMode);
  const closePendingPrompt = useEditorStore((s) => s.closePendingPrompt);
  const setWorkReadOnly = useEditorStore((s) => s.setWorkReadOnly);
  const loading = useEditorStore((s) => s.loading);
  const conflict = useEditorStore((s) => s.conflictMessage);
  const files = useMemo(
    () => [
      ...new Set([
        ...(folderState.folders ?? []).flatMap((folder) => folder.files),
        ...folderState.loose,
      ]),
    ],
    [folderState.folders, folderState.loose],
  );
  const toggleEditorMode = useEditorStore((s) => s.toggleEditorMode);
  const openFindBar = useEditorStore((s) => s.openFindBar);
  const openTargetFile = useEditorStore((s) => s.openTargetFile);
  const saveCurrent = useEditorStore((s) => s.saveCurrent);
  const flushBeforeSwitchOrClose = useEditorStore((s) => s.flushBeforeSwitchOrClose);
  const clearEditor = useEditorStore((s) => s.clearEditor);
  const handleExternalFileChanged = useEditorStore((s) => s.handleExternalFileChanged);
  const handleCloseRequested = useEditorStore((s) => s.handleCloseRequested);
  const cancelClosePrompt = useEditorStore((s) => s.cancelClosePrompt);
  const forceCloseWindow = useEditorStore((s) => s.forceCloseWindow);

  const activeArea = inferAreaFromPath(folderState.folders, activePath);
  const canSwitchEditorMode = isMarkdownPath(activePath);

  useEffect(
    () => () => {
      useInteractionStore.setState({
        mode: "editor",
        editorFocus: null,
        overlay: "none",
        pickerContext: null,
      });
    },
    [],
  );
  useEffect(
    () => () => {
      if (!work) suspendBook(studioId);
    },
    [work],
  );
  useEffect(
    () =>
      useInteractionStore.subscribe((state, previous) => {
        if (state.mode === previous.mode) return;
        const key = work?.id ?? studioId;
        const desk = useDesk.getState();
        if (state.mode === "agent") {
          editorTicket.current = desk.current[key] ?? "";
          const target = useHarnessStore.getState().agentTargetWork?.workId ?? key;
          desk.select(target, desk.current[target] ?? "");
        } else if (editorTicket.current !== null) {
          desk.select(key, editorTicket.current);
          editorTicket.current = null;
        }
      }),
    [work],
  );

  useEffect(() => {
    setEditorFocus(
      work
        ? {
            workId: work.id,
            path: activePath,
          }
        : null,
    );
  }, [activePath, setEditorFocus, work]);

  useEffect(() => {
    usePreferences.setState({ work, outline: activeArea === "outline" });
  }, [work, activeArea]);

  useEffect(() => {
    void useAgentNames.getState().loadWork(work?.id ?? null);
  }, [work?.id]);

  useEffect(() => {
    void useHarnessStore.getState().loadStudio();
    void useHarnessStore.getState().loadPreferences();
  }, []);

  useEffect(() => {
    const hs = useHarnessStore.getState();
    if (!work) hs.selectAgentTargetWork(null);
    hs.syncDefaultAgentTargetIfUnbound(
      work ? { workId: work.id, title: work.title, path: work.path } : null,
    );
    if (work) {
      void hs.loadWork(work.id);
      void hs.loadPreferences();
    } else {
      hs.setAgentStageView("chat");
    }
  }, [work]);

  useEffect(() => {
    void useHarnessStore.getState().loadPathProvenance(work ? activePath : null);
  }, [work, activePath]);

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

  useReadingPosition(work?.id, work?.path, setNotice);

  useEffect(() => {
    setWorkReadOnly(work?.read_only ?? false);
    if (!work) clearEditor();
  }, [work, clearEditor, setWorkReadOnly]);

  useEffect(() => {
    if (!work) return;
    registerFrontmatterSavedListener(() => setFolderRevision((r) => r + 1));
    return () => registerFrontmatterSavedListener(null);
  }, [work]);

  useEffect(() => {
    if (settingsMounted) settingsDialogRef.current?.showModal();
  }, [settingsMounted]);

  useEffect(() => {
    if (pendingTrash && !trashDialogRef.current?.open) {
      trashDialogRef.current?.showModal();
    }
  }, [pendingTrash]);

  const { visit, update } = nav;
  useEffect(() => {
    if (activePath && !loading) visit(activePath);
  }, [activePath, loading, visit]);

  // 监听磁盘热变化
  useEffect(() => {
    if (!work) return;
    let active = true;
    const unlisteners: Array<() => void> = [];
    try {
      void Promise.all([
        listen("fs:changed", (event) => {
          const parsed = fsChangedPayloadSchema.safeParse(event.payload);
          if (!parsed.success || !active || workRef.current !== work) return;
          void handleExternalFileChanged(parsed.data.path, parsed.data.kind);
          setFolderRevision((r) => r + 1);
        }),
        listen("fs:renamed", (event) => {
          const parsed = fsRenamedPayloadSchema.safeParse(event.payload);
          if (!parsed.success || !active || workRef.current !== work) return;
          update(parsed.data.from, parsed.data.to);
          followRenamedFile(parsed.data.from, parsed.data.to, () => active);
          setFolderRevision((r) => r + 1);
        }),
      ])
        .then((fns) => {
          if (active) unlisteners.push(...fns);
          else fns.forEach((fn) => fn());
        })
        .catch(() => {});
    } catch {
      // 非 Tauri 测试环境忽略
    }
    return () => {
      active = false;
      unlisteners.forEach((fn) => fn());
    };
  }, [work, handleExternalFileChanged, followRenamedFile, update]);

  // 关窗 5s 防丢稿拦截
  useEffect(() => {
    let unlisten: (() => void) | null = null;
    let active = true;
    try {
      void listen("app:close-requested", () => {
        if (document.querySelector("dialog[open][data-pending-settings]")) return;
        const openSettings = document.querySelector<HTMLDialogElement>(
          "dialog[open][data-settings]",
        );
        if (openSettings) {
          (openSettings.querySelector<HTMLDialogElement>("dialog[open]") ?? openSettings).close();
        } else if (usePreferences.getState().prefs.remember) {
          void rememberPosition().then(handleCloseRequested);
        } else {
          void handleCloseRequested();
        }
      })
        .then((fn) => {
          if (active) unlisten = fn;
          else fn();
        })
        .catch(() => {});
    } catch {
      // 非 Tauri 测试环境忽略
    }
    return () => {
      active = false;
      if (unlisten) unlisten();
    };
  }, [handleCloseRequested]);

  // WorkManager 在加载成功后才交换会话。失败或取消导入时，旧文稿和助手仍然可用。
  async function changeWork<T extends WorkInfo | null>(open: () => Promise<T>): Promise<T> {
    if (!beginFileAction()) throw new Error(tw.panelSwitchBlocked);
    setClosing(true);
    try {
      const editor = useEditorStore.getState();
      if (
        editor.loading ||
        editor.converting ||
        editor.resolvingConflict ||
        editor.composing ||
        editor.conflictMessage
      )
        throw new Error(tw.panelSwitchBlocked);
      await rememberPosition();
      const saved = await flushBeforeSwitchOrClose();
      const latest = useEditorStore.getState();
      if (!saved || latest.dirty || latest.composing || latest.saving || latest.conflictMessage) {
        setMode("editor");
        throw new Error(latest.error || tw.panelSwitchBlocked);
      }
      const next = await open();
      workRef.current = next;
      clearEditor();
      nav.reset();
      setWork(next);
      setEpoch((n) => n + 1);
      editorTicket.current = null;
      setChosen(null);
      setEditorRightOpen(false);
      setExplorer("files");
      setTerminal(false);
      setSeed(null);
      setNewGoal(null);
      setStartup(false);
      setMode("editor");

      setAgentPanel("chat");
      setEditorRightSlot("resources");
      setNotice("");
      setPendingTrash(null);
      setTrashError("");
      setSettingsMounted(false);
      return next;
    } finally {
      endFileAction();
      setClosing(false);
    }
  }
  const actions = useWorkActions(work, changeWork);
  async function onCloseWork() {
    try {
      actions.dismiss();
      await changeWork(async () => {
        await closeWork();
        return null;
      });
    } catch (e) {
      setNotice(e instanceof Error ? e.message : zhCN.workActions.unknownError);
    }
  }
  async function closeTab(path: string, all = false) {
    if (path !== activePath) {
      nav.update(path);
      return;
    }
    if (!beginFileAction()) return;
    try {
      const index = nav.tabs.indexOf(path);
      const next = all ? null : (nav.tabs[index + 1] ?? nav.tabs[index - 1] ?? null);
      await openTargetFile(next);
      if (useEditorStore.getState().activePath !== next) {
        setMode("editor");
        return;
      }
      if (all) nav.reset();
      else nav.update(path);
    } finally {
      endFileAction();
    }
  }

  async function closeTabSubset(pathsToClose: string[], fallbackActive: string) {
    if (!pathsToClose.length) return;
    if (activePath && pathsToClose.includes(activePath)) {
      const result = await openFileInEditor(fallbackActive);
      if (!result.opened) return;
    }
    for (const p of pathsToClose) {
      if (p !== fallbackActive) nav.update(p);
    }
  }

  function closeOtherTabs(keepPath: string) {
    const others = displayTabs.filter((p) => p !== keepPath);
    void closeTabSubset(others, keepPath);
  }

  function closeRightTabs(anchorPath: string) {
    const idx = displayTabs.indexOf(anchorPath);
    if (idx < 0 || idx >= displayTabs.length - 1) return;
    const right = displayTabs.slice(idx + 1);
    void closeTabSubset(right, anchorPath);
  }

  async function requestTrashEntry(folder: WorkFolderId, path: string, isDir: boolean) {
    if (!work || work.read_only || trashBusy) return;
    const editor = useEditorStore.getState();
    const targetLower = path.toLowerCase();
    const affectsActive =
      editor.activePath !== null &&
      (editor.activePath.toLowerCase() === targetLower ||
        editor.activePath.toLowerCase().startsWith(`${targetLower}/`));
    if (affectsActive && (editor.dirty || editor.saving || editor.composing)) {
      setNotice(tf.saveBeforeTrash);
      return;
    }
    setNotice("");
    setTrashError("");
    try {
      const entries = await previewWorkTrash(folder, path);
      setPendingTrash({ folder, path, isDir, entries });
    } catch (err) {
      setNotice(err instanceof Error ? err.message : tf.previewTrashFailed);
    }
  }

  async function confirmTrashEntry() {
    if (!pendingTrash || trashBusy || !work || work.read_only) return;
    if (!beginFileAction()) return;
    setTrashBusy(true);
    setTrashError("");
    try {
      const editor = useEditorStore.getState();
      const targetLower = pendingTrash.path.toLowerCase();
      const affectsActive =
        editor.activePath !== null &&
        (editor.activePath.toLowerCase() === targetLower ||
          editor.activePath.toLowerCase().startsWith(`${targetLower}/`));
      if (affectsActive && (editor.dirty || editor.saving || editor.composing)) {
        setTrashError(tf.saveBeforeTrash);
        return;
      }
      await trashWorkEntry(pendingTrash.folder, pendingTrash.path, pendingTrash.entries);
      for (const entry of pendingTrash.entries) {
        if (!entry.is_dir) nav.update(entry.path);
      }
      if (affectsActive) clearEditor();
      setFolderRevision((r) => r + 1);
      trashDialogRef.current?.close();
      setPendingTrash(null);
    } catch (err) {
      setTrashError(err instanceof Error ? err.message : tf.trashFailed);
    } finally {
      setTrashBusy(false);
      endFileAction();
    }
  }

  async function attachDirectReference(detail: {
    area?: WorkspaceArea;
    snapshot?: ReturnType<typeof getEditorContextSnapshot>;
    path?: string;
  }) {
    if (!work) return;
    setEditorRightSlot("assistant");
    setEditorRightOpen(true);
    setMode("editor");
    try {
      const targetPath = detail.path ?? detail.snapshot?.active_path ?? null;
      const snap = detail.snapshot ?? getEditorContextSnapshot();
      const refArea = detail.area ?? inferAreaFromPath(folderState.folders, targetPath);
      const ref =
        detail.snapshot?.selection_text?.trim() && !detail.path
          ? selectedReference(snap)
          : targetPath
            ? await workReference(work.id, refArea, targetPath, refArea === "material")
            : undefined;
      if (!ref) return;
      if (!detail.path && !snap.dirty && ref.kind === "selection") {
        ref.hash = useEditorStore.getState().baseHash ?? "";
      }
      const desk = useDesk.getState();
      const currentTicketId = desk.current[work.id] ?? "";
      const existingTicket = currentTicketId ? desk.tickets[currentTicketId] : undefined;
      if (existingTicket) {
        const dup = existingTicket.attachments.some(
          (a) => a.path === ref.path && a.kind === ref.kind && a.excerpt === ref.excerpt,
        );
        if (!dup) {
          desk.patch(existingTicket.req.id, {
            attachments: [...existingTicket.attachments, ref],
          });
        }
      } else {
        const prev = desk.composer[work.id];
        const prevList = prev?.attachments ?? [];
        const dup = prevList.some(
          (a) => a.path === ref.path && a.kind === ref.kind && a.excerpt === ref.excerpt,
        );
        if (!dup) {
          useDesk.setState((s) => ({
            composer: {
              ...s.composer,
              [work.id]: { ...prev, attachments: [...prevList, ref] },
            },
          }));
        }
      }
    } catch (err) {
      setNotice(err instanceof Error ? err.message : te.openFailed);
    }
  }

  function referenceFileInAgent(path: string) {
    if (work) void attachDirectReference({ path });
  }

  function openStaffingFloat(target: AgentTargetWork) {
    setStaffingModalWork(target);
    void useHarnessStore.getState().loadWork(target.workId);
  }

  async function openFileInEditor(
    targetPath: string,
    line?: number,
    historyIndex?: number,
  ): Promise<NavigateResult> {
    if (!work || workRef.current !== work) return { opened: false, error: te.openFailed };
    setNotice("");
    setMode("editor");
    if (!beginFileAction()) return { opened: false, error: tw.panelSwitchBlocked };
    try {
      await openTargetFile(targetPath);
      const editor = useEditorStore.getState();
      if (editor.activePath !== targetPath) return { opened: false, error: tw.panelSwitchBlocked };
      nav.visit(targetPath, historyIndex);
      if (editor.error) return { opened: false, error: editor.error };
      if (line !== undefined) editor.revealLine(line);
      const area = inferAreaFromPath(folderState.folders, targetPath);
      return { opened: true, area };
    } finally {
      endFileAction();
    }
  }

  async function onCreateDraft(folder: WorkFolderId, title: string, parent: string | null) {
    if (!beginFileAction()) throw new Error(tf.createFailed);
    setNotice("");
    try {
      const saved = await flushBeforeSwitchOrClose();
      if (!saved || useEditorStore.getState().dirty) throw new Error(tf.saveBeforeCreate);
      const draft = await createWorkDraft(folder, title, parent);
      setFolderRevision((r) => r + 1);
      setMode("editor");
      await openTargetFile(draft.path, draft);
    } finally {
      endFileAction();
    }
  }

  async function onCreateFolder(folder: WorkFolderId, title: string, parent: string | null) {
    if (!beginFileAction()) throw new Error(tf.createFolderFailed);
    try {
      await createWorkFolder(folder, title, parent);
      setFolderRevision((r) => r + 1);
    } finally {
      endFileAction();
    }
  }

  function applyAgentChange(
    area: WorkspaceArea,
    proposal: AgentChange,
    approval: AgentApproval,
    signal?: AbortSignal,
    changeSetId?: string,
  ) {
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
        const path = await agentApplyChange(
          work.id,
          area,
          proposal.id,
          approval,
          proposal.path,
          proposal.preview_hash ?? null,
          changeSetId ?? null,
        );
        if (workRef.current !== work) return;
        const guidesPrefix = `${tf.folders.guide.toLowerCase()}/`;
        if (
          proposal.path.toLowerCase().startsWith(guidesPrefix) ||
          path.toLowerCase().startsWith(guidesPrefix)
        ) {
          window.dispatchEvent(new CustomEvent(skillsChangedEvent));
        }
        if (proposal.kind === "trash") nav.update(proposal.path);
        if (proposal.kind === "rename") nav.update(proposal.path, path);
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
        setFolderRevision((r) => r + 1);
        endFileAction();
      }
      if (current && renamedTo) {
        followRenamedFile(current, renamedTo, () => workRef.current === work);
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
        setFolderRevision((r) => r + 1);
        endFileAction();
      }
    });
    agentWriteQueue.current = request.catch(() => {});
    return request;
  }

  function showSettings(
    page: SettingsSectionId,
    scope: SettingsScope = "studio",
    bookTarget: SettingsBookTarget | null = null,
  ) {
    setSettingsPage(page);
    setSettingsScope(scope);
    setSettingsBookTarget(bookTarget);
    if (settingsMounted)
      window.dispatchEvent(
        new CustomEvent(openSettingsDialogEvent, {
          detail: { section: page, scope, bookTarget: bookTarget ?? undefined },
        }),
      );
    else setSettingsMounted(true);
  }
  function openSettings() {
    showSettings("general", "studio", null);
  }
  function openBookPreferences(target: SettingsBookTarget) {
    showSettings("chief", "book", target);
  }

  function onSelectEditorRightSlot(slot: EditorRightSlot) {
    if (editorRightOpen && editorRightSlot === slot) {
      setEditorRightOpen(false);
    } else {
      setEditorRightSlot(slot);
      setEditorRightOpen(true);
    }
  }

  function openChildSession(node: Child) {
    if (!work) return;
    setMode("agent");
    setAgentStageView("tools");
    setChosen(node.area);
    setAgentPanel("chat");
    handoffPapyrus(work.id, node);
  }

  const rightOpen = mode === "editor" ? editorRightOpen : agentRightOpen;
  const saveStatus = activePath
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

  const agentArea = normalizeAgentId(mode === "agent" ? (chosen ?? activeArea) : activeArea);
  const locked = actions.busy || closing;
  const hasFile = !!activePath && !loading;
  const openFolder = () => {
    setNotice("");
    setStartup(false);
    void actions.chooseFolder("open");
  };
  const openPath = (path: string) => {
    void openFileInEditor(path).then((res) => {
      if (!res.opened && res.error) setNotice(res.error);
    });
  };
  const quickOpen = () => {
    if (!work) openFolder();
    else setQuick(true);
  };
  const toggleLeft = () => {
    setLeftOpen((v) => !v);
  };
  const toggleRight = () => {
    if (mode === "editor") setEditorRightOpen((v) => !v);
    else setAgentRightOpen((v) => !v);
  };
  function showAssistant() {
    setEditorRightSlot("assistant");
    setEditorRightOpen(true);
  }
  function create(kind: "draft" | "folder") {
    setMode("editor");
    setLeftOpen(true);
    setExplorer("files");
    tree.current?.create(kind);
  }
  function step(n: number) {
    const path = nav.trail[nav.index + n];
    if (path) void openFileInEditor(path, undefined, nav.index + n);
  }
  function cycle(n: number) {
    const path =
      nav.tabs[(nav.tabs.indexOf(activePath ?? "") + n + nav.tabs.length) % nav.tabs.length];
    if (path) openPath(path);
  }
  const menus: Menu[] = [
    {
      label: ts.file,
      items: [
        {
          label: mode === "agent" ? zhCN.agent.fresh : ts.newDraft,
          key: "Ctrl+N",
          disabled: mode === "editor" && (!work || work.read_only),
          run: () => {
            if (mode === "agent") {
              if (agentStageView === "tools") window.dispatchEvent(new Event("zembla-new-session"));
              else {
                useDesk.getState().select(work?.id ?? studioId, "");
                goChat();
              }
            } else create("draft");
          },
        },
        { label: ts.newFolder, disabled: !work || work.read_only, run: () => create("folder") },
        { label: ts.newWork, run: () => void actions.chooseFolder("create") },
        null,
        { label: ts.openFile, key: "Ctrl+O", disabled: !work, run: quickOpen },
        { label: zhCN.workActions.openFolder, key: "Ctrl+K Ctrl+O", run: openFolder },
        { label: ts.recent, recent: true, disabled: !actions.recent.length, run: () => {} },
        null,
        {
          label: te.saveButton,
          key: "Ctrl+S",
          disabled: !hasFile || fileReadOnly || work?.read_only === true,
          run: () => void saveCurrent("manual"),
        },
        { label: zhCN.settings.title, key: "Ctrl+,", run: openSettings },
        null,
        {
          label: ts.closeEditor,
          key: "Ctrl+W",
          disabled: !hasFile,
          run: () => {
            if (activePath) void closeTab(activePath);
          },
        },
        {
          label: ts.closeAll,
          key: "Ctrl+K Ctrl+W",
          disabled: !nav.tabs.length,
          run: () => {
            if (activePath) void closeTab(activePath, true);
            else nav.reset();
          },
        },
        { label: ts.closeFolder, key: "Ctrl+K F", disabled: !work, run: () => void onCloseWork() },
        null,
        { label: ts.exit, key: "Alt+F4", run: () => void getCurrentWindow().close() },
      ],
    },
    {
      label: ts.edit,
      items: [
        {
          label: ts.find,
          key: "Ctrl+F",
          disabled: !hasFile,
          run: () => {
            setMode("editor");
            openFindBar(false);
          },
        },
        {
          label: ts.replace,
          key: "Ctrl+H",
          disabled: !hasFile,
          run: () => {
            setMode("editor");
            openFindBar(true);
          },
        },
        null,
        {
          label: ts.switchMode,
          key: "Ctrl+/",
          disabled: !canSwitchEditorMode,
          run: () => {
            setMode("editor");
            toggleEditorMode();
          },
        },
      ],
    },
    {
      label: ts.view,
      items: [
        {
          label: ts.explorer,
          key: "Ctrl+Shift+E",
          run: () => {
            setMode("editor");
            setLeftOpen(true);
            setExplorer("files");
          },
        },
        {
          label: td.searchAll,
          key: "Ctrl+Shift+F",
          disabled: !work,
          run: () => {
            setMode("editor");
            setExplorer("search");
            setLeftOpen(true);
          },
        },
        {
          label: td.terminal,
          key: "Ctrl+`",
          disabled: !work,
          run: () => {
            setMode("editor");
            setTerminal((v) => !v);
          },
        },
        {
          label: td.find,
          key: "Ctrl+Shift+I",
          run: () => pick(work?.id ?? studioId, mode === "editor" ? "editor-file" : "agent"),
        },
        { label: ts.toggleLeftSidebar, key: "Ctrl+B", run: toggleLeft },
        { label: ts.toggleRightSidebar, key: "Ctrl+Shift+B", disabled: !work, run: toggleRight },
        null,
        { label: ts.modeAgent, key: "Ctrl+Shift+A", run: () => setMode("agent") },
        { label: ts.modeEditor, key: "Ctrl+Shift+D", run: () => setMode("editor") },
      ],
    },
    {
      label: ts.go,
      items: [
        { label: ts.search, key: "Ctrl+P", disabled: !work, run: quickOpen },
        null,
        { label: ts.next, key: "Ctrl+Tab", disabled: nav.tabs.length < 2, run: () => cycle(1) },
        {
          label: ts.previous,
          key: "Ctrl+Shift+Tab",
          disabled: nav.tabs.length < 2,
          run: () => cycle(-1),
        },
      ],
    },
  ];
  useCommandKeys(menus, locked || !!conflict || closePendingPrompt);
  const alert =
    actions.message || notice || backupError || (startup ? zhCN.settings.reopenFailed : "");
  const agent = mode === "agent" && !conflict;
  const showLeft = leftOpen;

  const workId = work?.id ?? studioId;
  const targetId = work ? (agentTargetWork?.workId ?? workId) : workId;
  const remote = agent && targetId !== workId;
  const page =
    remote && !["team", "memory", "skills", "records", "roles", "inbox"].includes(agentStageView)
      ? "tasks"
      : agentStageView;
  const chat = agent && page === "chat";
  const tools = agent && page === "tools";
  const allKnownWorks = useMemo<AgentTargetWork[]>(() => {
    const map = new Map<string, AgentTargetWork>();
    for (const w of actions.recent) {
      map.set(w.id, { workId: w.id, title: w.title, path: w.path });
    }
    for (const w of studioWorks ?? []) {
      map.set(w.work_id, { workId: w.work_id, title: w.title, path: w.path });
    }
    if (work) {
      map.set(work.id, { workId: work.id, title: work.title, path: work.path });
    }
    return [...map.values()];
  }, [actions.recent, studioWorks, work]);
  function goChat() {
    setAgentFreeTalk(false);
    useHarnessStore
      .getState()
      .selectAgentTargetWork(work ? { workId: work.id, title: work.title, path: work.path } : null);
    setAgentStageView("chat");
    setMode("agent");
  }
  const chatWorkId = agent && agentFreeTalk ? studioId : workId;
  const chatFiles = chatWorkId === studioId ? [] : files;
  const conversation = (
    <Conversation
      key={chatWorkId}
      workId={chatWorkId}
      title={chatWorkId === studioId ? td.noWork : (work?.title ?? td.noWork)}
      files={chatFiles}
      path={chatWorkId === studioId ? null : activePath}
      editor={!agent}
      readOnly={chatWorkId === studioId ? false : !!work?.read_only}
      modelSettings={() => showSettings("model")}
      expand={goChat}
      navigate={openFileInEditor}
      folders={chatWorkId === studioId ? [] : (folderState.folders ?? [])}
      organize={organizeWork}
      area={(path) => inferAreaFromPath(folderState.folders, path)}
      apply={(area, p, signal, changeSetId) =>
        applyAgentChange(
          area,
          p,
          p.kind === "trash" ? { kind: "trash", confirmed_path: p.path } : { kind: "write" },
          signal,
          changeSetId,
        )
      }
      goal={(text) => {
        setNewGoal(text);
        goChat();
        setAgentStageView("tasks");
      }}
      forge={(text, path) => {
        setSeed({ text, path });
        goChat();
        setAgentStageView("forge");
      }}
    />
  );
  const displayTabs =
    activePath && !nav.tabs.includes(activePath) ? [...nav.tabs, activePath] : nav.tabs;

  return (
    <div
      className="studio wb-shell"
      data-mode={agent ? "agent" : "editor"}
      style={{ "--left": `${leftWidth}px` } as React.CSSProperties}
      onContextMenu={(event) => {
        if (event.shiftKey) return;
        const target = event.target;
        if (
          target instanceof Element &&
          target.closest("input, textarea, [contenteditable='true'], .cm-editor")
        ) {
          return;
        }
        event.preventDefault();
      }}
    >
      <div className="wb-titlebar-host" inert={locked || closePendingPrompt || !!conflict}>
        <TitleBar
          settings={openSettings}
          appearance={() => showSettings("palette")}
          path={agent ? null : activePath}
          title={
            agent && page !== "roles"
              ? (agentTargetWork?.title ?? work?.title ?? td.noWork)
              : work?.title
          }
          mode={agent ? "agent" : "editor"}
          onModeChange={(nextMode) => {
            setBookMenuOpen(false);
            setMode(nextMode);
          }}
          left={showLeft}
          right={rightOpen}
          onLeft={toggleLeft}
          onRight={toggleRight}
          bookMenuOpen={bookMenuOpen}
          onBookMenu={() => setBookMenuOpen((v) => !v)}
          search={
            agent
              ? () => {
                  setLeftOpen(true);
                  requestAnimationFrame(() => {
                    const input = document.querySelector<HTMLInputElement>(
                      ".wb-nav [data-nav-search]",
                    );
                    input?.focus();
                  });
                }
              : quickOpen
          }
          back={!agent && nav.index > 0 ? () => step(-1) : undefined}
          forward={!agent && nav.index < nav.trail.length - 1 ? () => step(1) : undefined}
          menu={
            <StudioMenu
              menus={menus}
              recent={actions.recent}
              current={work?.path}
              openRecent={(path) => void actions.openPath(path)}
              trash={actions.setTrash}
            />
          }
        />
        <BookMenuPopover
          open={bookMenuOpen}
          onClose={() => setBookMenuOpen(false)}
          mode={agent ? "agent" : "editor"}
          editorWork={work}
          agentTargetWork={agentTargetWork}
          recentWorks={actions.recent}
          studioWorks={studioWorks ?? []}
          onOpenStaffing={openStaffingFloat}
          onOpenBookPrefs={(target) =>
            openBookPreferences({ workId: target.workId, title: target.title })
          }
          onQuickOpenFile={quickOpen}
          onSelectAgentTarget={(target) => {
            setAgentFreeTalk(target === null);
            useHarnessStore.getState().selectAgentTargetWork(target);
            const nextId = target?.workId ?? studioId;
            useDesk.getState().select(nextId, useDesk.getState().current[nextId] ?? "");
            setAgentStageView(target && target.workId !== work?.id ? "tasks" : "chat");
          }}
          onSwitchEditorWork={(path) => void actions.openPath(path)}
          onOpenFolder={openFolder}
          onNewWork={() => void actions.chooseFolder("create")}
        />
      </div>
      {alert && (
        <div className="studio-notice" role="alert">
          {alert}
          <button
            aria-label={ts.closeMessage}
            onClick={() => {
              actions.dismiss();
              setNotice("");
              setStartup(false);
              useBackup.setState({ error: "" });
            }}
          >
            <X size={14} />
          </button>
        </div>
      )}
      {agent && work && agentTargetWork && agentTargetWork.workId !== work.id && (
        <div
          className="wb-context-banner"
          role="status"
          data-harness-context-banner=""
        >
          <span>{zhCN.harness.contextBanner(agentTargetWork.title, work.title)}</span>
          <div className="wb-context-banner-actions">
            <button type="button" onClick={() => setMode("editor")}>
              {zhCN.harness.returnToEditor(work.title)}
            </button>
            <button
              type="button"
              className="wb-context-banner-primary"
              onClick={() => void actions.openPath(agentTargetWork.path)}
            >
              {zhCN.harness.switchEditorToWork(agentTargetWork.title)}
            </button>
          </div>
        </div>
      )}
      <div className="studio-body" key={epoch} inert={closing || closePendingPrompt}>
        <div className="navigation" hidden={!showLeft}>
          {work && !agent && explorer === "search" && (
            <SearchPane
              key={work.id}
              workId={work.id}
              open={(path, line) => void openFileInEditor(path, line)}
            />
          )}
          {!work && showLeft && !agent && (
            <aside className="studio-tree">
              <header>
                <strong>{ts.explorer}</strong>
              </header>
              <p>{ts.noFolder}</p>
              <button className="open-directory" onClick={openFolder}>
                <FolderOpen size={15} />
                {zhCN.workActions.openFolder}
              </button>
            </aside>
          )}
          {work && (
            <div hidden={agent || !showLeft || explorer !== "files"} className="tree-host">
              <WorkFileTree
                actions={tree}
                workTitle={work.title}
                folders={folderState.folders}
                files={files}
                error={folderState.error}
                activePath={activePath}
                readOnly={work.read_only}
                onRetry={folderState.retry}
                onSelectFile={openPath}
                onReferenceFile={referenceFileInAgent}
                onRequestTrash={(folder, path, isDir) =>
                  void requestTrashEntry(folder, path, isDir)
                }
                onCreateDraft={onCreateDraft}
                onCreateFolder={onCreateFolder}
              />
            </div>
          )}
          {agent && showLeft && (
            <AgentStudioSidebar
              editorWork={work}
              recentWorks={actions.recent}
              agentFreeTalk={agentFreeTalk}
              onFreeTalkChange={setAgentFreeTalk}
              onOpenBookPreferences={(target) =>
                openBookPreferences({ workId: target.workId, title: target.title })
              }
              onOpenStaffing={openStaffingFloat}
              onOpenSettingsSection={(sec) => showSettings(sec, "studio", null)}
              onSwitchEditorWork={(path) => void actions.openPath(path)}
            />
          )}
          <footer className="sidebar-foot">
            <button onClick={openSettings}>
              <Settings size={15} />
              {zhCN.settings.title}
            </button>
            <span>
              {work?.read_only
                ? te.readOnlyBadge
                : (saveStatus ?? (work ? zhCN.statusbar.local : ""))}
            </span>
          </footer>
        </div>
        {showLeft && <ResizeHandle side="left" width={leftWidth} change={setLeftWidth} />}
        <main
          className="studio-editor"
          hidden={agent}
          style={{ "--measure": measureWidth + "px" } as React.CSSProperties}
        >
          {work && displayTabs.length > 1 && (
            <EditorTabs
              active={activePath ?? ""}
              paths={displayTabs}
              dirty={dirty}
              readOnly={work.read_only}
              open={openPath}
              close={(path) => void closeTab(path)}
              closeOthers={closeOtherTabs}
              closeRight={closeRightTabs}
              closeAll={() => {
                if (activePath) void closeTab(activePath, true);
                else nav.reset();
              }}
              onReferenceFile={referenceFileInAgent}
            />
          )}
          {work && activePath ? (
            <>
              <div className="breadcrumbs">
                <span title={activePath}>{activePath.split("/").join(" / ")}</span>
                {displayTabs.length === 1 && (
                  <button
                    className="single-close"
                    title={ts.closeEditor}
                    aria-label={ts.closeTab(activePath.split("/").at(-1) ?? activePath)}
                    onClick={() => void closeTab(activePath)}
                  >
                    <X />
                  </button>
                )}
                <small>
                  {wordCount.toLocaleString()} {zhCN.statusbar.wordCountUnit}
                </small>
                {canSwitchEditorMode && (
                  <button onClick={toggleEditorMode} title={ts.switchMode}>
                    {editorMode === "edit" ? <CodeXml /> : <PenLine />}
                    {editorMode === "edit" ? te.sourceModeLabel : te.editModeLabel}
                  </button>
                )}
              </div>
              <div className="manuscript" inert={loading}>
                <EditorPane workId={work.id} area={activeArea} mentionArea={agentArea} />
              </div>
            </>
          ) : (
            <div className="empty-canvas">
              <NotebookPen strokeWidth={1.1} />
              <button onClick={quickOpen}>
                {work ? ts.emptyEditorTitle : ts.openHint}
                <kbd>{work ? "Ctrl+P" : "Ctrl+K Ctrl+O"}</kbd>
              </button>
              {!work && (
                <div className="wb-controls">
                  <button onClick={() => void actions.chooseFolder("create")}>{td.start}</button>
                  <button onClick={goChat}>{td.brainstorm}</button>
                </div>
              )}
            </div>
          )}
          {work && (
            <BottomPanel
              key={work.id}
              workId={work.id}
              hidden={!terminal}
              close={() => setTerminal(false)}
              settings={() => showSettings("privacy")}
              readOnly={work.read_only}
            />
          )}
        </main>
        {chat && (
          <div className="wb-stage" data-zero-work-studio={!work || agentFreeTalk ? "" : undefined}>
            {conversation}
            {agentRightOpen && <Inspector id={chatWorkId} files={chatFiles} open={openPath} />}
          </div>
        )}
        {agent && page === "inbox" && (
          <InboxPage
            works={allKnownWorks}
            onJumpToTicket={(targetWorkId, ticketId, targetBook) => {
              if (targetWorkId === studioId) {
                useHarnessStore.getState().selectAgentTargetWork(null);
                useDesk.getState().select(studioId, ticketId);
                setAgentStageView("chat");
              } else {
                if (targetBook) {
                  useHarnessStore.getState().selectAgentTargetWork(targetBook);
                }
                useDesk.getState().select(targetWorkId, ticketId);
                setAgentStageView(targetWorkId === workId ? "chat" : "tasks");
              }
            }}
            onOpenGoal={(targetWorkId, targetBook) => {
              if (targetBook) {
                useHarnessStore.getState().selectAgentTargetWork(targetBook);
              }
              setAgentStageView("tasks");
              void useHarnessStore.getState().loadWork(targetWorkId);
            }}
          />
        )}
        {agent && page === "roles" && work && (
          <RoleWorkbench key={work.id} work={work} onBackToChat={() => setAgentStageView("chat")} />
        )}
        {agent && !chat && !tools && page !== "roles" && page !== "inbox" && (
          <WorkbenchPage
            key={page + targetId}
            id={targetId}
            view={page}
            work={work}
            files={files}
            open={openPath}
            initial={newGoal}
            clear={() => setNewGoal(null)}
            seed={seed}
          />
        )}
        {!agent && (
          <EditorRightSidebar
            workId={workId}
            hasWork={!!work}
            files={files}
            readOnly={!!work?.read_only}
            ask={(text) => pick(workId, "forge", undefined, text)}
            slot={editorRightSlot}
            open={editorRightOpen}
            select={onSelectEditorRightSlot}
            close={() => setEditorRightOpen(false)}
            folders={folderState.folders}
            openFile={openPath}
            onReferenceFile={referenceFileInAgent}
            searchOpen={showLeft && explorer === "search"}
            terminalOpen={terminal}
            onToggleSearch={() => {
              if (!work) return;
              setExplorer("search");
              setLeftOpen(explorer !== "search" || !leftOpen);
            }}
            onQuickOpen={quickOpen}
            onOpenStaffing={() => {
              if (work) {
                openStaffingFloat({ workId: work.id, title: work.title, path: work.path });
              }
            }}
            onOpenCollab={() => pick(chatWorkId, work ? "editor-file" : "agent")}
            onToggleTerminal={() => {
              if (work) setTerminal((v) => !v);
            }}
          >
            {editorRightSlot === "assistant" && conversation}
          </EditorRightSidebar>
        )}
        {work && tools && (
          <div className="wb-stage wb-tool-session">
            <AgentSidebar
              sessionNav={null}
              workTitle={work.title}
              workId={work.id}
              area={agentArea}
              folders={folderState.folders}
              onOpenReference={async (path) => {
                await openFileInEditor(path);
              }}
              onOpenChild={openChildSession}
              onNavigate={openFileInEditor}
              onOpenRoleWorkbench={() => setAgentStageView("roles")}
              panel={tools ? agentPanel : "closed"}
              activePath={activePath}
              readOnly={work.read_only}
              onPanelChange={(panel) => {
                setAgentPanel(panel);
              }}
              onApply={(proposal, approval, signal) =>
                applyAgentChange(agentArea, proposal, approval, signal)
              }
              onSettings={() => showSettings("model")}
              onOrganize={organizeWork}
              onClose={() => {
                if (agent) setMode("editor");
                else setEditorRightOpen(false);
              }}
              expanded={tools}
              companion={(paths, review) =>
                tools && agentRightOpen ? (
                  <AgentRightSidebar
                    workId={work.id}
                    files={files}
                    paths={paths}
                    review={review}
                    activePath={activePath}
                    readOnly={work.read_only}
                    open={openPath}
                    onReferenceFile={referenceFileInAgent}
                    onChild={openChildSession}
                    onOpenRoleWorkbench={() => setAgentStageView("roles")}
                  />
                ) : null
              }
            />
          </div>
        )}
      </div>
      {quick && <QuickOpen files={files} open={openPath} close={() => setQuick(false)} />}
      {settingsMounted && (
        <SettingsDialog
          initialPage={settingsPage}
          initialScope={settingsScope}
          initialBookTarget={settingsBookTarget}
          id="workspace-settings"
          dialogRef={settingsDialogRef}
        />
      )}
      <AssistantPickerSheet
        files={chatFiles}
        workId={chatWorkId}
        onDirectReference={(detail) => {
          void attachDirectReference(detail);
        }}
        onConfirm={(req) => {
          if (req.workId !== chatWorkId) return;
          useDesk.getState().open(req);
          if (agent) {
            setAgentStageView("chat");
            setMode("agent");
          } else {
            showAssistant();
          }
        }}
      />
      {staffingModalWork && (
        <FloatingCard
          title={`${staffingModalWork.title} · ${zhCN.harness.r3.openStaffing}`}
          ariaLabel={`${staffingModalWork.title} · ${zhCN.harness.r3.openStaffing}`}
          testId="staffing-float-card"
          width="min(920px, calc(100vw - 48px))"
          height="min(680px, calc(100vh - 72px))"
          zIndex={45}
          resettable
          bodyClassName="p-0 flex flex-col min-h-0"
          onClose={() => setStaffingModalWork(null)}
        >
          <RoleWorkbench
            key={staffingModalWork.workId}
            floating
            work={{
              id: staffingModalWork.workId,
              title: staffingModalWork.title,
              path: staffingModalWork.path,
              read_only: work?.id === staffingModalWork.workId ? work.read_only : true,
              recent_saved: true,
            }}
            onBackToChat={() => setStaffingModalWork(null)}
            onToggleFullscreen={
              work?.id === staffingModalWork.workId
                ? () => {
                    setStaffingModalWork(null);
                    setMode("agent");
                    setAgentStageView("roles");
                  }
                : undefined
            }
          />
        </FloatingCard>
      )}
      {actions.dialogs}
      {pendingTrash && (
        <dialog
          ref={trashDialogRef}
          aria-labelledby="tree-trash-dialog-title"
          className="studio-dialog"
          onKeyDown={(event) => event.stopPropagation()}
          onCancel={(event) => {
            event.preventDefault();
            if (!trashBusy) {
              trashDialogRef.current?.close();
              setPendingTrash(null);
              setTrashError("");
            }
          }}
        >
          <div className="studio-dialog-head">
            <div className="studio-dialog-icon studio-dialog-icon-danger">
              <Trash2 size={16} aria-hidden="true" />
            </div>
            <h2 id="tree-trash-dialog-title">
              {pendingTrash.isDir ? ts.contextMenu.folderTrashTitle : ts.contextMenu.fileTrashTitle}
            </h2>
          </div>
          <p className="studio-dialog-desc">
            {ts.contextMenu.trashItemsCount(pendingTrash.entries.length)}
          </p>
          <ul className="studio-dialog-box space-y-1 font-mono text-[11.5px] text-ink-soft">
            {pendingTrash.entries.map((entry) => (
              <li key={entry.path} className="break-all">
                {entry.path}
              </li>
            ))}
          </ul>
          {trashError && (
            <p role="alert" className="agent-alert mt-3">
              {trashError}
            </p>
          )}
          <div className="studio-dialog-actions">
            <button
              type="button"
              autoFocus
              disabled={trashBusy}
              className="agent-btn"
              onClick={() => {
                trashDialogRef.current?.close();
                setPendingTrash(null);
                setTrashError("");
              }}
            >
              {tf.cancel}
            </button>
            <button
              type="button"
              disabled={trashBusy}
              className="agent-btn-danger"
              onClick={() => void confirmTrashEntry()}
            >
              {tf.trashConfirm}
            </button>
          </div>
        </dialog>
      )}
      {closing && (
        <div className="studio-busy" role="status">
          {ts.working}
        </div>
      )}
      {/* 关窗未保存拦截对话框 */}
      {closePendingPrompt && (
        <div className="fixed inset-0 z-50 grid place-items-center bg-black/30 p-4 backdrop-blur-[3px]">
          <div className="studio-dialog m-0 max-w-sm">
            <h2>{te.closeSaveTitle}</h2>
            <p className="studio-dialog-desc">{te.closeSaveDesc}</p>
            <div className="studio-dialog-actions">
              <button type="button" onClick={cancelClosePrompt} className="agent-btn">
                {te.closeCancel}
              </button>
              <button
                type="button"
                onClick={() => void forceCloseWindow()}
                className="agent-btn-danger"
              >
                {te.closeForce}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
