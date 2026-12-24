import { usePapyrusView, usePapyrusHandoff, type Child } from "./papyrus";
import { PapyrusPanel } from "./PapyrusPanel";
import {
  ArrowLeft,
  ArrowUp,
  Quote,
  Check,
  ChevronDown,
  Circle,
  GitFork,
  FileText,
  FolderInput,
  Minimize,
  HelpCircle,
  Lightbulb,
  ListChecks,
  LoaderCircle,
  Maximize2,
  MessageSquare,
  Minus,
  Minimize2,
  Plus,
  Paperclip,
  ShieldCheck,
  Square,
  X,
} from "lucide-react";
import { open } from "@tauri-apps/plugin-dialog";
import { Fragment, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useStore } from "zustand";
import { zhCN } from "../../i18n/zh-CN";
import {
  agentProjectMemoryNotes,
  getAgentSettings,
  saveEffortOverride,
  attachmentImport,
  skillTreeGet,
  type AgentApproval,
  type AgentUsage,
  type AgentChange,
  type AgentMessage,
  type AgentSettingsStatus,
  type MessageAttachment,
  type OrganizeMove,
  type ProjectMemoryNote,
  type WorkFolder,
} from "../../ipc/client";
import {
  baseEfforts,
  editableProviderEfforts,
  gatewayEffortProfile,
  reasoningProvider,
  resolveEffort,
} from "./reasoning-effort";
import { skillsChangedEvent } from "../skills/store";
import { useAgentName } from "../settings/store";
import type { WorkspaceArea } from "../workspace/useWorkspaceFolder";
import { FileAreaContextMenu } from "../workspace/file-area-context-menu";
import { isWorkFileDrag, takeWorkFile } from "../workspace/file-drag";
import type { EditorContextSnapshot } from "../editor/store";
import {
  addReference, imageExtension, mentionSelectionEvent, pastedFiles, pasteFile,
  referenceLabel, selectedReference, workReference,
} from "./composer-attachments";
import { AttachmentThumbnail } from "./attachment-thumbnail";
import { ComposerOptions } from "./composer-options";
import { SessionHistory } from "./session-history";
import {
  computeContextBreakdown,
  findArchivedCompactionCutoff,
  formatCompactTokens,
  sliceAfterLatestCompaction,
} from "./context";
import { SessionUsageBar } from "./session-usage-bar";
import { turnUsageFooters, usageText } from "./usage-display";
import { ContextWindowPopover } from "./context-window-popover";
import type {
  AgentPlan,
  ApplyChange,
  NavigateResult,
  ToolName,
} from "./harness";
import { MessageMarkdown } from "./message-markdown";
import { PermissionSelect } from "./permission-select";
import { OrganizePanel } from "./organize-panel";
import { collectAreaSkills, parseSlashCommand, type ScopedSkillItem } from "./skills-context";
import {
  agentSettingsChanged,
  createAgentWorkspace,
  providerModels,
  type AgentConversation,
  type DirectedPapyrusTask,
  type PendingUserQuestion,
} from "./store";
import { StepNote, ThinkingBlock, ToolActivity } from "./tool-process";
import { indexWorkReferences, type ReferenceView } from "./work-reference";
import { MAX_MESSAGE_ATTACHMENTS } from "./attachments";

const t = zhCN.agent;
export const agentPrefillEvent = "zembla-agent-prefill";
const button =
  "inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-sm border border-line px-2.5 text-[12px] hover:bg-bg-muted disabled:opacity-50";
const iconButton =
  "grid size-8 shrink-0 place-items-center rounded-sm text-ink-soft hover:bg-bg-muted hover:text-ink";
const emptySkills: ScopedSkillItem[] = [];
const ATTACHMENT_FILTERS = [
  {
    name: zhCN.agent.attachmentFilterText,
    extensions: ["md", "txt", "pdf", "epub", "docx", "html", "htm", "rtf", "csv", "json", "xml"],
  },
  {
    name: zhCN.agent.attachmentFilterImage,
    extensions: ["png", "jpg", "jpeg", "webp", "gif"],
  },
];
type Panel = "history" | "chat";

function AssistantWelcome({
  area,
  title,
  showActions,
  onStart,
  onOrganize,
}: {
  area: WorkspaceArea;
  title: string;
  showActions: boolean;
  onStart: () => void;
  onOrganize: () => void;
}) {
  const actionClass =
    "rounded-lg border border-line bg-bg-subtle px-3.5 py-3 text-left text-[13px] leading-5 transition-colors hover:border-accent/50 hover:text-accent";
  return (
    <div className="@container/welcome mx-auto max-w-2xl px-1 py-6">
      <h3 className="font-serif text-[21px] leading-snug">{t.greeting(title)}</h3>
      <p className="mt-2 text-[14px] leading-6 text-ink-soft">{t.introductions[area]}</p>
      {showActions && (
        <div className="mt-5 grid gap-3 @lg/welcome:grid-cols-2">
          {area === "preference" ? (
            <>
              <button type="button" onClick={onStart} className={actionClass}>
                <span className="flex items-center gap-2 font-semibold">
                  <Lightbulb size={16} className="text-accent" aria-hidden="true" />
                  {t.inspirationName}
                </span>
                <span className="mt-1.5 block text-ink-soft">{t.inspirationHint}</span>
              </button>
              <button type="button" onClick={onOrganize} className={actionClass}>
                <span className="flex items-center gap-2 font-semibold">
                  <FolderInput size={16} className="text-accent" aria-hidden="true" />
                  {t.slash.organizeName}
                </span>
                <span className="mt-1.5 block text-ink-soft">
                  <code className="mr-2 text-accent">/organize</code>
                  {t.slash.organizeDesc}
                </span>
              </button>
            </>
          ) : (
            <button type="button" onClick={onStart} className={`${actionClass} col-span-full`}>
              {t.prompts[area]}
            </button>
          )}
        </div>
      )}
      <p className="mt-4 text-[12px] leading-5 text-ink-soft">
        {area === "manuscript" ? t.manuscriptDataScope : t.dataScope}
      </p>
    </div>
  );
}

export function AgentSidebar({
  workId,
  area,
  folders,
  onOpenReference,
  onOpenChild,
  onNavigate,
  panel,
  activePath,
  readOnly,
  onPanelChange,
  onApply,
  onOrganize,
  onClose,
  expanded = false,
  onToggleExpanded,
}: {
  workId: string;
  area: WorkspaceArea;
  folders: WorkFolder[] | null;
  onOpenReference: (path: string) => Promise<void>;
  onOpenChild?: (node: Child) => void;
  onNavigate?: (path: string, line?: number) => Promise<NavigateResult>;
  panel: Panel | "closed";
  activePath: string | null;
  readOnly: boolean;
  onPanelChange: (panel: Panel) => void;
  onApply: ApplyChange;
  onOrganize: (moves: OrganizeMove[]) => Promise<void>;
  onClose: () => void;
  expanded?: boolean;
  onToggleExpanded?: (() => void) | undefined;
}) {
  const title = useAgentName(area);
  const guideName = useAgentName("guide");
  const [workspace] = useState(() => createAgentWorkspace(workId));
  const papyrus = usePapyrusView();
  const papyrusOpen = papyrus.work===workId && papyrus.open;
  const papyrusSelected = papyrus.work===workId ? papyrus.selected : null;
  const handoff = usePapyrusHandoff((s)=>s.target);
  const directory = workspace.area(area);
  const { active, initialized, history: directoryHistory } = useStore(directory);
  useEffect(() => {
    if (!initialized || panel!=="chat" || handoff?.work!==workId || (handoff.area!==area && !(area==="entry" && handoff.area==="material"))) return;
    const match = [active,...directoryHistory].find((c)=>c.store.getState().summary?.id===handoff.session);
    if (!match) return;
    directory.getState().select(match);
    usePapyrusView.setState({work:workId, open:true, selected:handoff.id});
    usePapyrusHandoff.setState({target:null});
  },[handoff,area,active,directory,directoryHistory,initialized,panel,workId]);
  const { store } = active;
  const {
    session,
    summary,
    draft: message,
    attachments,
    attachmentError,
    importingAttachments,
    pendingTitle,
    modelChoice,
    effortChoice,
    pendingEffort,
    pendingModel,
    livePermission,
    queue,
    processing,
    queuePaused,
    proposals: sessionProposals,
    organization,
    plan: sessionPlan,
    telemetry,
    progress,
    streaming,
    streamingReasoning,
    activeTool,
    activeToolTarget,
    reviewing,
    compacting,
    loadingOlder,
    canContinue,
    approvalRequest,
    userQuestion,
    running,
    steerable,
    managing,
    busy,
    error,
  } = useStore(store);
  const permission = livePermission;
  const canAppend = running && !compacting;
  const lookup = useMemo(
    () => indexWorkReferences(panel === "chat" ? folders : null, area),
    [folders, area, panel],
  );
  const references = { lookup, onOpen: onOpenReference };
  const [decisionsOpen, setDecisionsOpen] = useState(false);
  const [decisionDraft, setDecisionDraft] = useState("");
  const [memoryNotes, setMemoryNotes] = useState<ProjectMemoryNote[]>([]);
  const [memoryNotesError, setMemoryNotesError] = useState("");
  const [memoryNotesBusy, setMemoryNotesBusy] = useState(false);

  async function loadMemoryNotes(remove?: ProjectMemoryNote) {
    setMemoryNotesBusy(true);
    setMemoryNotesError("");
    try {
      setMemoryNotes(await agentProjectMemoryNotes(workId, remove));
    } catch {
      setMemoryNotesError(t.passageLoadFailed);
    } finally {
      setMemoryNotesBusy(false);
    }
  }
  const [editingDecision, setEditingDecision] = useState<string | undefined>();
  const [providers, setProviders] = useState<AgentSettingsStatus[]>([]);
  const [configError, setConfigError] = useState("");
  const [areaSkills, setAreaSkills] = useState<{
    area: WorkspaceArea;
    skills: ScopedSkillItem[];
  }>();
  const [slashSelection, setSlashSelection] = useState({ key: "", index: 0 });
  const [slashDismissedFor, setSlashDismissedFor] = useState<{ key: string; message: string }>();
  const loadingSession = !!summary && !session;
  const [addMenu, setAddMenu] = useState<{ x: number; y: number; trigger: HTMLElement }>();
  const [dropActive, setDropActive] = useState(false);
  const headerButton = useRef<HTMLButtonElement>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  const output = useRef<HTMLDivElement>(null);
  const followOutput = useRef(true);
  const viewKey = `${area}:${active.key}`;
  useEffect(() => {
    function onMention(event: Event) {
      const { area: target, snapshot } = (event as CustomEvent<{
        area: WorkspaceArea;
        snapshot: EditorContextSnapshot;
      }>).detail;
      if (target !== area || readOnly) return;
      const item = selectedReference(snapshot);
      if (!item) return;
      if ((busy && !canAppend) || loadingSession || importingAttachments) directory.getState().start();
      addReference(directory.getState().active.store, item);
      onPanelChange("chat");
      requestAnimationFrame(() => composer.current?.focus());
    }
    window.addEventListener(mentionSelectionEvent, onMention);
    return () => window.removeEventListener(mentionSelectionEvent, onMention);
  }, [area, busy, canAppend, directory, importingAttachments, loadingSession, onPanelChange, readOnly]);
  const hasProposals = sessionProposals.length > 0;
  const fallback = approvalRequest?.fallback;
  const change = fallback?.change;
  const approvalHint = approvalRequest && reviewHint(approvalRequest.tool, change, guideName);
  const preferences = pendingModel
    ? { ...pendingModel, provider_id: pendingModel.provider.id, endpoint: pendingModel.provider.endpoint, native_effort: true }
    : session?.preferences;
  const messages = [...(session?.messages ?? []), ...progress];
  const visible = panel !== "closed";
  const currentView = useRef<{
    active: AgentConversation;
    panel: typeof panel;
    onNavigate: typeof onNavigate;
  } | null>(null);
  const fillWorkspace = expanded && !onToggleExpanded;
  const sessionTitle = summary?.title ?? (pendingTitle || (fillWorkspace ? title : t.fresh));


  useEffect(() => () => workspace.reset(), [workspace]);
  useLayoutEffect(() => {
    currentView.current = { active, panel, onNavigate };
    return () => {
      currentView.current = null;
    };
  }, [active, panel, onNavigate]);
  useEffect(() => {
    if (visible) void directory.getState().refresh();
  }, [directory, visible]);
  useEffect(() => {
    if (!visible) return;
    let request = 0;
    function refresh() {
      const current = ++request;
      void getAgentSettings().then(
        (settings) => {
          if (current !== request) return;
          setProviders(settings.filter((item) => !item.settings.disabled));
          setConfigError("");
        },
        (err: unknown) => {
          if (current !== request) return;
          setProviders([]);
          setConfigError(err instanceof Error ? err.message : t.setup);
        },
      );
    }
    refresh();
    window.addEventListener(agentSettingsChanged, refresh);
    return () => {
      request++;
      window.removeEventListener(agentSettingsChanged, refresh);
    };
  }, [visible]);

  useEffect(() => {
    if (!visible || typeof skillTreeGet !== "function") return;
    let request = 0;
    function refreshSkills() {
      const current = ++request;
      void skillTreeGet(workId)
        .then((tree) => {
          if (current === request)
            setAreaSkills({ area, skills: collectAreaSkills(tree, area).slashSkills });
        })
        .catch(() => {
          if (current === request) setAreaSkills({ area, skills: [] });
        });
    }
    refreshSkills();
    window.addEventListener(skillsChangedEvent, refreshSkills);
    return () => {
      request++;
      window.removeEventListener(skillsChangedEvent, refreshSkills);
    };
  }, [workId, area, visible]);

  useEffect(() => {
    function handlePrefill(event: Event) {
      const detail = (event as CustomEvent<{ area?: WorkspaceArea; text?: string }>).detail;
      if (!detail?.text || (detail.area && detail.area !== area)) return;
      directory.getState().start(detail.text);
      onPanelChange("chat");
      requestAnimationFrame(() => composer.current?.focus());
    }
    window.addEventListener(agentPrefillEvent, handlePrefill);
    return () => window.removeEventListener(agentPrefillEvent, handlePrefill);
  }, [area, onPanelChange, directory]);

  useEffect(() => {
    followOutput.current = true;
  }, [active, panel]);
  useEffect(() => {
    if (panel === "history" || (panel === "chat" && readOnly)) headerButton.current?.focus();
    else if (panel === "chat") composer.current?.focus();
  }, [active, panel, readOnly]);
  useEffect(() => {
    const area = output.current;
    if (area && (approvalRequest || followOutput.current)) area.scrollTop = area.scrollHeight;
  }, [
    session?.messages,
    progress,
    streaming,
    streamingReasoning,
    activeTool,
    approvalRequest,
    userQuestion?.request,
    sessionProposals.length,
    busy,
    error,
    panel,
  ]);

  const selected = preferences
    ? providers.find(
        (profile) =>
          profile.settings.id === (preferences.provider_id ?? "legacy") &&
          profile.endpoint === preferences.endpoint,
      )
    : (providers.find((profile) => profile.settings.id === modelChoice?.providerId) ??
      providers.find((profile) => profile.settings.preferred) ??
      providers.find((profile) => profile.has_key || !profile.key_required) ??
      providers[0]);
  const providerId = selected?.settings.id ?? "";
  const endpoint = selected?.endpoint ?? "";
  const ready = !!selected && (selected.has_key || !selected.key_required);
  const supportsVision = selected?.settings.advanced.supports_vision ?? false;
  const model =
    preferences?.model ??
    ((modelChoice?.providerId === providerId && modelChoice.model) ||
      selected?.settings.model ||
      "");
  const provider = selected?.settings.provider;
  const directProfile = reasoningProvider(provider, endpoint);
  const effortProfile = directProfile ?? (provider === "compatible"
    ? gatewayEffortProfile(model, selected?.settings.name ?? "")
    : undefined);
  const presetEfforts = baseEfforts(effortProfile);
  const overrideEfforts = selected?.settings.effort_overrides?.find(
    (entry) => entry.endpoint === endpoint && entry.model === model,
  )?.levels ?? null;
  const editableEfforts = editableProviderEfforts(directProfile);
  const effortChoices = overrideEfforts === null
    ? presetEfforts
    : ["default" as const, ...overrideEfforts.filter((level) => editableEfforts.includes(level))];
  const effort = resolveEffort(
    pendingModel?.effort ?? pendingEffort ?? preferences?.effort ?? effortChoice, effortChoices, provider,
    pendingEffort !== undefined || !preferences || preferences.native_effort === true,
  );
  const choices = providers.map(({ settings }) => ({
    id: settings.id,
    name: settings.name,
    models: [
      ...new Set([
        settings.model,
        ...providerModels[settings.provider],
        ...settings.extra_models,
        ...(settings.id === providerId && model ? [model] : []),
      ]),
    ],
  }));
  const sendEnabled =
    initialized &&
    ready &&
    !readOnly &&
    (canAppend || (!busy && !hasProposals && !userQuestion)) &&
    !loadingSession &&
    !importingAttachments &&
    !!model &&
    (!!message.trim() || attachments.length > 0);
  const slashSkills = areaSkills?.area === area ? areaSkills.skills : emptySkills;
  const parsedCommand = useMemo(
    () => parseSlashCommand(message, slashSkills, area),
    [message, slashSkills, area],
  );
  const organizing = parsedCommand?.kind === "builtin" && parsedCommand.command === "organize";
  const builtins = useMemo(() => [
    { command: "compact", name: t.slash.compactName, description: t.slash.compactDesc },
    ...(area === "preference" ? [
      { command: "organize", name: t.slash.organizeName, description: t.slash.organizeDesc },
    ] : []),
  ], [area]);
  const slashEntries = useMemo(
    () => [
      ...builtins.map((item) => ({
        ...item,
        kind: "builtin" as const,
        breadcrumb: t.slash.builtinBadge,
        badge: t.slash.builtinBadge,
      })),
      ...slashSkills.filter((skill) => !builtins.some((item) => item.command === skill.command.toLowerCase())).map((item) => ({
        kind: "skill" as const,
        command: item.command,
        name: item.name,
        description: item.description,
        breadcrumb: item.breadcrumb,
        badge: item.trigger === "manual" ? t.slash.triggerManual : t.slash.triggerAlways,
      })),
    ],
    [slashSkills, builtins],
  );
  const slashPrefixMatch = !readOnly && /^\/([^\s]*)$/.exec(message);
  const slashQuery = slashPrefixMatch ? (slashPrefixMatch[1] ?? "").toLowerCase() : null;
  const filteredSlashEntries = useMemo(() => {
    if (slashQuery === null) return [];
    if (!slashQuery) return slashEntries;
    return slashEntries.filter(
      (item) =>
        item.command.toLowerCase().includes(slashQuery) ||
        item.name.toLowerCase().includes(slashQuery),
    );
  }, [slashEntries, slashQuery]);
  const slashMenuOpen =
    slashQuery !== null &&
    !(slashDismissedFor?.key === viewKey && slashDismissedFor.message === message) &&
    filteredSlashEntries.length > 0;
  const slashSelectedIdx = slashSelection.key === viewKey ? slashSelection.index : 0;
  const safeSlashIdx =
    filteredSlashEntries.length > 0 ? Math.min(slashSelectedIdx, filteredSlashEntries.length - 1) : 0;
  const activeSlashSkill = parsedCommand?.kind === "skill" ? parsedCommand.skill : null;

  function applySlashCompletion(command: string) {
    const nextValue = command === "compact" ? "/compact" : `/${command} `;
    store.getState().setDraft(nextValue);
    setSlashDismissedFor({ key: viewKey, message: nextValue });
    setSlashSelection({ key: viewKey, index: 0 });
    composer.current?.focus();
  }

  function prefillOrganize(previous = "") {
    if (!organizing) store.getState().setDraft("/organize " + (slashMenuOpen ? "" : message || previous));
    composer.current?.focus();
  }

  function compactSession() {
    if (!model || !endpoint) return;
    void store.getState().compact({ provider_id: providerId, endpoint, model, effort });
  }

  const attachmentDisabled = (busy && !canAppend) || readOnly || loadingSession || importingAttachments;
  async function importAttachments(files?: File[], workPath?: string) {
    if (attachmentDisabled || store.getState().importingAttachments) return;
    store.setState({ importingAttachments: true, attachmentError: "" });
    const errors: string[] = [];
    const failure = (err: unknown) => err instanceof Error ? err.message : t.attachmentFailed;
    try {
      if (workPath) {
        if (attachments.length >= MAX_MESSAGE_ATTACHMENTS) {
          errors.push(t.attachmentLimit);
          return;
        }
        if (imageExtension.test(workPath) && !supportsVision) {
          errors.push(t.visionRequired);
          return;
        }
        const materials = folders?.find((folder) => folder.id === "material");
        const isMaterial = !!materials && workPath.startsWith(materials.directory + "/");
        const reference = await workReference(workId, area, workPath, isMaterial);
        addReference(store, reference);
        return;
      }
      const picked = files ?? await open({
        multiple: true,
        title: t.selectAttachments,
        filters: ATTACHMENT_FILTERS,
      });
      if (!picked) return;
      const candidates = (Array.isArray(picked) ? picked : [picked]).filter((item) => {
        const image = typeof item === "string" ? imageExtension.test(item)
          : item.type.startsWith("image/") || imageExtension.test(item.name);
        if (supportsVision || !image) return true;
        if (!errors.includes(t.visionRequired)) errors.push(t.visionRequired);
        return false;
      });
      const capacity = MAX_MESSAGE_ATTACHMENTS - store.getState().attachments.length;
      if (candidates.length > capacity) errors.push(t.attachmentLimit);
      const imported: MessageAttachment[] = [];
      const paths: string[] = [];
      for (const candidate of candidates.slice(0, capacity)) {
        if (typeof candidate === "string") paths.push(candidate);
        else {
          try {
            imported.push(await pasteFile(workId, candidate));
          } catch (error) {
            errors.push(candidate.name + "：" + failure(error));
          }
        }
      }
      if (paths.length) {
        const result = await attachmentImport(workId, paths);
        imported.push(...result.imported);
        for (const item of result.rejected) errors.push(item.name + "：" + item.message);
      }
      store.setState((state) => ({ attachments: [...state.attachments, ...imported] }));
    } catch (error) {
      errors.push(failure(error));
    } finally {
      store.setState({ importingAttachments: false, ...(errors.length && { attachmentError: errors.join("；") }) });
      if (currentView.current?.active === active) composer.current?.focus();
    }
  }
  const { compactionCount, activeMessages } = sliceAfterLatestCompaction(messages);
  const canCompact =
    !readOnly &&
    Boolean(session) &&
    activeMessages.some((entry) => entry.role === "user" || entry.role === "assistant");
  const contextBreakdown = useMemo(
    () =>
      computeContextBreakdown({
        model,
        contextWindowTokens: selected?.settings.advanced.context_window_tokens ?? null,
        autoCompactThreshold: selected?.settings.advanced.auto_compact_threshold ?? null,
        messages: session?.messages ?? [],
        pendingProgress: progress,
        streaming,
        telemetry,
      }),
    [model, selected, session?.messages, progress, streaming, telemetry],
  );

  function readSession(conversation: AgentConversation) {
    if (conversation.store.getState().managing) return;
    directory.getState().select(conversation);
    onPanelChange("chat");
  }

  function submitPrompt(
    promptText: string,
    sentAttachments: MessageAttachment[],
    mode: "steer" | "queue" | "resume" = "queue",
    directedTask?: DirectedPapyrusTask,
  ) {
    if (
      !initialized ||
      !ready ||
      readOnly ||
      (!canAppend && (busy || hasProposals || userQuestion)) ||
      loadingSession ||
      importingAttachments ||
      !model
    ) {
      return;
    }
    if (!promptText.trim() && sentAttachments.length === 0) return;
    followOutput.current = true;
    void store
      .getState()
      .send(
        promptText.trim() ? promptText : t.defaultAttachmentPrompt,
        activePath,
        { provider_id: providerId, endpoint, model, effort },
        permission,
        onApply,
        onNavigate
          ? async (path, line) => {
              const view = currentView.current;
              if (view?.active !== active || view.panel !== "chat" || !view.onNavigate) {
                return { opened: false, error: t.backgroundNavigation };
              }
              return view.onNavigate(path, line);
            }
          : undefined,
        sentAttachments,
        mode === "resume" || canAppend ? mode : undefined,
        undefined,
        directedTask,
      );
  }

  return (
    <aside
      id="writing-assistant"
      aria-label={title}
      hidden={!visible}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (
          event.key !== "Escape" ||
          event.defaultPrevented ||
          event.nativeEvent.isComposing ||
          event.keyCode === 229
        )
          return;
        if (event.target instanceof Element && event.target.closest("dialog")) return;
        event.preventDefault();
        onClose();
      }}
      className={`min-h-0 flex-col bg-bg text-ink ${expanded ? "min-w-0 flex-1" : "w-[clamp(320px,31vw,420px)] shrink-0 border-l border-line"} ${visible ? "flex" : "hidden"}`}
    >
      <header className="flex min-h-11 shrink-0 items-center gap-1 border-b border-line bg-panel/60 px-3">
        {panel === "chat" && (
          <button
            ref={fillWorkspace ? headerButton : undefined}
            type="button"
            aria-label={t.backToHistory}
            title={t.backToHistory}
            className={iconButton}
            onClick={() => onPanelChange("history")}
          >
            <ArrowLeft size={16} strokeWidth={1.6} aria-hidden="true" />
          </button>
        )}
        <h2
          className="min-w-0 flex-1 truncate pl-1 font-serif text-[16px] font-semibold"
          title={panel === "chat" ? sessionTitle : title}
        >
          {panel === "chat" ? sessionTitle : title}
        </h2>
        {fillWorkspace && panel === "history" && (
          <button
            ref={headerButton}
            type="button"
            aria-label={t.backToChat}
            title={t.backToChat}
            className={iconButton}
            onClick={() => readSession(active)}
          >
            <MessageSquare size={16} strokeWidth={1.6} aria-hidden="true" />
          </button>
        )}
        {panel === "chat" && (
          <button type="button" className={button} aria-expanded={decisionsOpen}
            onClick={() => {
              if (!decisionsOpen) {
                void store.getState().refreshDecisions();
                void loadMemoryNotes();
              }
              setDecisionsOpen(!decisionsOpen);
            }}>{t.decisionsTitle}</button>
        )}
        <button type="button" title={t.papyrus.title} aria-label={t.papyrus.title} aria-expanded={papyrusOpen}
          className={iconButton} onClick={() => usePapyrusView.setState({work:workId,open:!papyrusOpen})}>
          <GitFork size={16} aria-hidden="true"/>
        </button>
        {onToggleExpanded && (
          <button
            type="button"
            aria-label={expanded ? t.collapsePanel : t.expandPanel}
            title={expanded ? t.collapsePanel : t.expandPanel}
            className={iconButton}
            onClick={onToggleExpanded}
          >
            {expanded ? (
              <Minimize2 size={16} strokeWidth={1.6} aria-hidden="true" />
            ) : (
              <Maximize2 size={16} strokeWidth={1.6} aria-hidden="true" />
            )}
          </button>
        )}
        {!fillWorkspace && (
          <button
            ref={headerButton}
            type="button"
            aria-label={t.close(title)}
            title={t.close(title)}
            className={iconButton}
            onClick={onClose}
          >
            <X size={16} strokeWidth={1.6} aria-hidden="true" />
          </button>
        )}
      </header>

      {papyrusOpen && <PapyrusPanel work={workId} readOnly={readOnly}
        selected={papyrusSelected} select={(selected)=>usePapyrusView.setState({selected})} openOwner={onOpenChild}
        activeSession={panel==="chat" ? session?.summary.id : undefined}
        canAssign={initialized && ready && !busy && !loadingSession && !importingAttachments && !hasProposals && !userQuestion && !message.trim() && !attachments.length}
        assign={(node, task) =>
          submitPrompt(t.papyrus.directedPrompt(node.name, task), [], "queue", {
            id: node.id,
            name: node.name,
            text: task,
          })
        } />}
      {panel === "chat" && decisionsOpen && (
        <section aria-label={t.decisionsTitle} className="shrink-0 max-h-64 overflow-y-auto border-b border-line p-3 text-[12px]">
          <p className="mb-2 text-ink-soft">{t.decisionsIntro}</p>
          {!session && <p className="text-ink-soft">{t.decisionsNeedsSession}</p>}
          {session && <>
            <ul className="space-y-2">{(session.decisions ?? []).map((decision) => (
              <li key={decision.id} className="rounded border border-line p-2">
                <p className="whitespace-pre-wrap">{decision.content}</p>
                {!readOnly && <div className="mt-1 flex gap-2">
                  <button type="button" disabled={busy} className={button} onClick={() => { setEditingDecision(decision.id); setDecisionDraft(decision.content); }}>{t.decisionsEdit}</button>
                  <button type="button" disabled={busy} className={button} onClick={() => void store.getState().removeDecision(decision.id)}>{t.decisionsRemove}</button>
                </div>}
              </li>
            ))}</ul>
            {!readOnly && <div className="mt-2 space-y-2">
              <textarea aria-label={t.decisionsPlaceholder} placeholder={t.decisionsPlaceholder} maxLength={1000} value={decisionDraft} onChange={(event) => setDecisionDraft(event.target.value)} className="w-full rounded border border-line bg-bg p-2" />
              <button type="button" className={button} disabled={busy || !decisionDraft.trim()} onClick={() => { void store.getState().saveDecision(decisionDraft, editingDecision).then((saved) => { if (saved) { setDecisionDraft(""); setEditingDecision(undefined); } }); }}>{editingDecision ? t.decisionsUpdate : t.decisionsSave}</button>
              {editingDecision && <button type="button" className={button} onClick={() => { setDecisionDraft(""); setEditingDecision(undefined); }}>{t.decisionsCancel}</button>}
            </div>}
          </>}
          <div className="mt-3 border-t border-line/70 pt-3">
            <h3 className="font-semibold text-ink">{t.passageSectionTitle}</h3>
            <p className="mt-1 mb-2 text-ink-soft">{t.passageSectionIntro}</p>
            {memoryNotesError && <p className="mb-2 text-danger">{memoryNotesError}</p>}
            {memoryNotes.length === 0 ? (
              <p className="text-ink-soft">{t.passageEmpty}</p>
            ) : (
              <ul className="space-y-2">
                {memoryNotes.map((note, index) => (
                  <li key={`${note.path}:${note.start_line}-${note.end_line}:${index}`} className="rounded border border-line p-2">
                    <p className="font-medium text-ink">{note.summary}</p>
                    <p className="mt-1 text-ink-soft">“{note.quote}”</p>
                    <div className="mt-1 flex items-center justify-between gap-2 text-[11px] text-ink-faint">
                      <span className="truncate font-mono" title={`${note.path}:L${note.start_line}-${note.end_line}`}>
                        {`${note.path}:L${note.start_line}-${note.end_line}`}
                      </span>
                      {!readOnly && (
                        <button
                          type="button"
                          disabled={memoryNotesBusy}
                          className={button}
                          onClick={() => void loadMemoryNotes(note)}
                        >
                          {t.passageRemove}
                        </button>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>
      )}

      {panel === "history" && (
        <SessionHistory
          key={area}
          directory={directory}
          readOnly={readOnly}
          onRead={readSession}
          onStart={() => {
            directory.getState().start();
            onPanelChange("chat");
          }}
        />
      )}

      {panel === "chat" && (
        <>
          <div
            key={viewKey}
            ref={output}
            onScroll={(event) => {
              const area = event.currentTarget;
              followOutput.current = area.scrollHeight - area.clientHeight - area.scrollTop < 48;
            }}
            className="selectable min-h-0 flex-1 space-y-5 overflow-y-auto overscroll-contain px-4 py-5"
          >
            <div role="log" aria-label={t.output} aria-busy={busy} className="space-y-5">
              {session?.has_more && (session.oldest_seq ?? 0) > 0 && (
                <div className="flex justify-center">
                  <button
                    type="button"
                    disabled={busy || loadingOlder}
                    onClick={() => void store.getState().loadOlder()}
                    className="rounded-full border border-line bg-bg-subtle px-3 py-1 text-[11.5px] text-ink-soft hover:border-accent/40 hover:text-ink disabled:opacity-50"
                  >
                    {loadingOlder
                      ? t.loadingOlderMessages
                      : t.loadOlderMessages(session.oldest_seq ?? 0)}
                  </button>
                </div>
              )}
              {!messages.length && !busy && !loadingSession && (
                <AssistantWelcome
                  area={area}
                  title={title}
                  showActions={!readOnly && !message && (ready || area === "preference")}
                  onStart={() => {
                    store.getState().setDraft(t.prompts[area]);
                    composer.current?.focus();
                  }}
                  onOrganize={() => prefillOrganize()}
                />
              )}
              <Messages
                key={viewKey}
                workId={workId}
                entries={messages}
                committedLength={busy ? session?.messages.length ?? 0 : messages.length}
                roundUsage={session?.round_usage ?? {}}
                oldestSeq={session?.oldest_seq ?? 0}
                assistantTitle={title}
                activeTool={reviewing ? null : activeTool}
                activeToolTarget={reviewing ? null : activeToolTarget}
                busy={busy}
                references={references}
              />
              {sessionPlan?.steps.some((step) => step.status === "pending" || step.status === "in_progress") &&
                <PlanCard plan={sessionPlan} />}
              {organization && area === "preference" && folders && (
                <OrganizePanel
                  key={viewKey + ":" + messages.length}
                  plan={organization}
                  folders={folders}
                  busy={busy || readOnly || hasProposals || !!userQuestion}
                  onChange={(next) => store.setState({ organization: next })}
                  onRevise={() => prefillOrganize(organization.request)}
                  onConfirm={(moves) => void store.getState().confirmOrganization(moves.length, () => onOrganize(moves))}
                />
              )}
              {streamingReasoning && !streaming && (
                <ThinkingBlock content={streamingReasoning} streaming references={references} />
              )}
              {streaming && (
                <Message
                  workId={workId}
                  entry={{
                    role: "assistant",
                    content: streaming,
                    ...(streamingReasoning ? { reasoning: streamingReasoning } : {}),
                  }}
                  assistantTitle={title}
                  references={references}
                />
              )}
            </div>
            {approvalRequest && (
              <section
                aria-label={t.pendingApproval}
                aria-live="polite"
                className="rounded-lg border border-line bg-bg-subtle p-3"
              >
                <h3 className="flex items-center gap-2 text-[13px] font-semibold">
                  <ShieldCheck size={15} className="text-accent" aria-hidden="true" />
                  {(approvalRequest.tool === "update_agent_memory" || approvalRequest.tool === "propose_work_decision" || approvalRequest.tool === "record_project_passage")
                    ? t.tools[approvalRequest.tool]
                    : change
                      ? t.proposal[change.kind]
                      : t.tools[approvalRequest.tool]}
                  {fallback && (
                    <span className="ml-auto shrink-0 text-[11px] text-accent">
                      {t.reviewNeeded}
                    </span>
                  )}
                </h3>
                <p className="mt-2 rounded-sm bg-bg px-2 py-1.5 font-mono text-[12px] wrap-anywhere">
                  {approvalRequest.target}
                </p>
                {fallback && fallback.reason !== approvalHint && (
                  <p className="mt-2 border-l-2 border-accent/60 pl-2 text-[13px] leading-5 wrap-anywhere">
                    {fallback.reason}
                  </p>
                )}
                {change && (
                  <div className="mt-3 space-y-2">
                    <ChangePreview
                      proposal={change}
                      creationLabel={
                        approvalRequest.tool === "propose_work_decision"
                          ? t.decisionContent
                          : approvalRequest.tool === "record_project_passage"
                            ? t.passageContent
                            : t.creationContent
                      }
                    />
                  </div>
                )}
                <p className="mt-2 text-[12px] leading-5 text-ink-soft">
                  {approvalHint}
                </p>
                <div className="mt-3 flex justify-end gap-2">
                  <button
                    type="button"
                    className={button}
                    onClick={() => approvalRequest.decide(false)}
                  >
                    {t.deny}
                  </button>
                  <button
                    type="button"
                    disabled={readOnly && approvalRequest.tool !== "update_agent_memory"}
                    className={`h-8 rounded-sm px-3 text-[12px] text-white hover:opacity-90 disabled:opacity-50 ${change?.kind === "trash" ? "bg-danger" : "bg-accent"}`}
                    onClick={() => approvalRequest.decide(true)}
                  >
                    {approvalRequest.tool === "propose_work_decision"
                      ? t.decisionsSave
                      : approvalRequest.tool === "record_project_passage"
                        ? t.passageSave
                        : approvalRequest.tool === "update_agent_memory"
                          ? t.confirmMemoryWrite
                          : change
                            ? proposalConfirmLabel(change.kind)
                            : t.allowOnce}
                  </button>
                </div>
              </section>
            )}
            {userQuestion && (
              <UserQuestionCard
                key={userQuestion.request.question}
                question={userQuestion}
                disabled={readOnly}
              />
            )}
            {sessionProposals.length === 1 && sessionProposals[0] && (
              <Proposal
                key={sessionProposals[0].id}
                proposal={sessionProposals[0]}
                disabled={busy}
                readOnly={readOnly}
                onDecide={(approval) =>
                  void store
                    .getState()
                    .decide(
                      sessionProposals[0]?.id,
                      approval ? (item) => onApply(item, approval) : undefined,
                    )
                }
              />
            )}
            {sessionProposals.length > 1 && (
              <ChangeSetPanel
                proposals={sessionProposals}
                disabled={busy}
                readOnly={readOnly}
                onDecideOne={(changeId, approval) =>
                  void store
                    .getState()
                    .decide(changeId, approval ? (item) => onApply(item, approval) : undefined)
                }
                onDecideAll={(applyAll) =>
                  void store
                    .getState()
                    .decideAll(applyAll ? (item) => onApply(item, { kind: "write" }) : undefined)
                }
              />
            )}
            {busy &&
              !approvalRequest &&
              !userQuestion &&
              !streaming &&
              !streamingReasoning &&
              (!activeTool || reviewing) && (
              <p role="status" className="flex items-center gap-2 text-[12px] text-ink-soft">
                <LoaderCircle
                  size={14}
                  className="text-accent motion-safe:animate-spin"
                  aria-hidden="true"
                />{" "}
                {reviewing && activeTool ? `${t.reviewing} · ${t.tools[activeTool]}` : t.working}
              </p>
            )}
            {error && (
              <p
                role="alert"
                className="rounded-sm bg-danger/5 px-3 py-2 text-[12px] wrap-anywhere text-danger"
              >
                {error}
              </p>
            )}
            {loadingSession && error && (
              <button type="button" className={button} onClick={() => void store.getState().load()}>
                {t.retryHistory}
              </button>
            )}
            {!busy &&
              !readOnly &&
              ready &&
              initialized &&
              canContinue &&
              !approvalRequest &&
              !userQuestion &&
              !hasProposals && (
                <div className="flex items-center justify-between gap-2 rounded-lg border border-accent/35 bg-accent-soft/45 px-3 py-2 text-[12px]">
                  <span className="text-ink">{t.continueBannerTitle}</span>
                  <button
                    type="button"
                    onClick={() => submitPrompt(t.continuePrompt, [], "resume")}
                    className="shrink-0 rounded-sm bg-accent px-2.5 py-1 font-medium text-white hover:opacity-90"
                  >
                    {t.continueButton}
                  </button>
                </div>
              )}
          </div>

          <form
            key={`composer:${viewKey}`}
            className="shrink-0 space-y-2 border-t border-line bg-bg-subtle/55 px-3 pt-3 pb-2"
            onSubmit={(event) => {
              event.preventDefault();
              if (!sendEnabled) return;
              if (!parsedCommand && /^\/organize(?:\s|$)/i.test(message.trimStart())) {
                store.setState({ error: t.organize.unavailable });
                return;
              }
              const sentAttachments = parsedCommand?.kind === "builtin" ? [] : attachments;
              if (canAppend && parsedCommand?.kind === "builtin") {
                store.setState({ error: t.waitForCommand });
                return;
              }
              submitPrompt(message, sentAttachments, "queue");
            }}
          >
            {queue.length > 0 && (
              <section aria-label={t.queued(queue.length)} className="space-y-1 rounded-lg border border-line bg-panel px-2 py-1.5 text-[12px]">
                <div className="flex items-center justify-between px-1 font-medium text-ink-soft">
                  <span>{queuePaused ? t.queuePaused : t.queued(queue.length)}</span>
                  {!busy && !hasProposals && !readOnly && (
                    <button type="button" className="text-accent hover:underline" onClick={() => store.getState().resumeQueue()}>{t.resumeQueue}</button>
                  )}
                </div>
                <ol className="max-h-28 overflow-auto">
                  {queue.map((item, index) => (
                    <li key={item.id} className="flex items-center gap-2 px-1 py-0.5">
                      <span className="shrink-0 text-ink-soft">{item.mode === "steer" ? t.steer : index + 1}</span>
                      <span className="min-w-0 flex-1 truncate" title={item.text}>{item.text}</span>
                      {item.attachments.length > 0 && <Paperclip size={13} />}
                      {item.mode === "queue" && canAppend && steerable && !pendingModel && !queuePaused && !readOnly && (
                        <button type="button" title={t.steerHint} aria-label={t.steerItemLabel(item.text)}
                          className="rounded p-1 text-accent hover:bg-accent-soft" onClick={() => store.getState().promoteQueued(item)}>
                          <ArrowUp size={14} />
                        </button>
                      )}
                      <button type="button" aria-label={t.removeQueued} title={t.removeQueued}
                        className="rounded p-1 text-ink-soft hover:bg-bg-muted hover:text-danger" disabled={processing.includes(item)}
                        onClick={() => store.getState().removeQueued(item)}><X size={13} /></button>
                    </li>
                  ))}
                </ol>
              </section>
            )}
            {pendingModel && <p className="text-[12px] text-ink-soft">{t.modelNextTurn}</p>}
            {(readOnly || !ready) && (
              <p className="selectable max-h-20 overflow-y-auto px-1 text-[12px] wrap-anywhere text-ink-soft">
                {readOnly
                  ? t.readOnlyHistory
                  : preferences && !selected
                    ? t.endpointChanged
                    : configError || (providers.length ? t.setup : t.noModels)}
              </p>
            )}
            {hasProposals && (
              <p role="status" className="px-1 text-[12px] text-accent">
                {t.pendingHint}
              </p>
            )}
            <div
              className="relative rounded-lg border border-line bg-bg transition-colors focus-within:border-accent/70 focus-within:ring-2 focus-within:ring-accent/10"
              onDragOver={(event) => {
                if (!isWorkFileDrag(event.dataTransfer) && !event.dataTransfer.types.includes("Files")) return;
                event.preventDefault();
                event.dataTransfer.dropEffect = attachmentDisabled ? "none" : "copy";
                setDropActive(!attachmentDisabled && isWorkFileDrag(event.dataTransfer));
              }}
              onDragLeave={(event) => {
                if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) {
                  setDropActive(false);
                }
              }}
              onDrop={(event) => {
                setDropActive(false);
                const path = takeWorkFile(event.dataTransfer);
                const files = Array.from(event.dataTransfer.files ?? []);
                if (!path && !files.length) return;
                event.preventDefault();
                if (path) void importAttachments(undefined, path);
                else void importAttachments(files);
              }}
            >
              {dropActive && (
                <div className="pointer-events-none absolute inset-0 z-20 grid place-items-center rounded-lg border border-dashed border-accent bg-bg/95 text-[13px] text-accent">
                  {t.referenceDrop}
                </div>
              )}
              {slashMenuOpen && !addMenu && (
                <div
                  role="listbox"
                  aria-label={t.slash.menuLabel}
                  className="absolute right-0 bottom-full left-0 z-20 mb-1.5 max-h-56 overflow-y-auto rounded-lg border border-line bg-bg p-1 shadow-pop"
                >
                  <div className="px-2 py-1 text-[11px] font-medium text-ink-faint">
                    {t.slash.menuLabel}
                  </div>
                  {filteredSlashEntries.map((item, idx) => {
                    const selectedItem = idx === safeSlashIdx;
                    return (
                      <button
                        key={`${item.kind}:${item.command}`}
                        type="button"
                        role="option"
                        aria-selected={selectedItem}
                        onMouseDown={(event) => {
                          event.preventDefault();
                          applySlashCompletion(item.command);
                        }}
                        className={`flex w-full flex-col gap-0.5 rounded-md px-2.5 py-1.5 text-left transition-colors ${
                          selectedItem ? "bg-accent-soft text-accent" : "text-ink hover:bg-bg-subtle"
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2 text-[12.5px]">
                          <span className="font-medium">
                            <span className="font-mono">/{item.command}</span>
                            <span className="ml-1.5 text-ink-soft">· {item.name}</span>
                          </span>
                          <span className="shrink-0 rounded-sm border border-line bg-bg px-1.5 py-0.5 text-[10.5px] text-ink-soft">
                            {item.badge}
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-2 text-[11px] text-ink-soft">
                          <span className="truncate">{item.description || item.breadcrumb}</span>
                          <span className="shrink-0 text-ink-faint">{item.breadcrumb}</span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
              {organizing && (
                <p className="border-b border-line/70 px-3 py-2 text-[12px] text-ink-soft">{t.slash.organizeHint}</p>
              )}
              {activeSlashSkill && (
                <div className="flex items-center justify-between gap-2 border-b border-line/70 px-3 py-1.5 text-[11.5px] text-accent">
                  <span className="truncate">
                    {t.slash.activeBanner(activeSlashSkill.command, activeSlashSkill.name)}
                  </span>
                  {activeSlashSkill.scope_paths.length > 0 && (
                    <span className="shrink-0 truncate text-ink-soft">
                      {t.slash.scopeHint(activeSlashSkill.scope_paths)}
                    </span>
                  )}
                </div>
              )}
              {(attachments.length > 0 || attachmentError) && (
                <div className="space-y-1.5 border-b border-line/70 px-3 py-2">
                  {attachments.length > 0 && (
                    <ul aria-label={t.attachments} className="flex max-h-[min(25vh,180px)] flex-wrap items-center gap-2 overflow-y-auto">
                      {attachments.map((item, index) => (
                        <li
                          key={item.path + ":" + index}
                          className={item.kind === "image"
                            ? "relative"
                            : "flex min-w-0 max-w-full items-center gap-1.5 rounded-md border border-line bg-bg-subtle px-2 py-1 text-[11.5px] text-ink-soft"}
                        >
                          <AttachmentSummary workId={workId} item={item} />
                          <button
                            type="button"
                            aria-label={`${t.removeAttachment} ${item.name}`}
                            title={t.removeAttachment}
                            disabled={attachmentDisabled}
                            className={item.kind === "image"
                              ? "absolute top-1 right-1 grid size-5 place-items-center rounded-full bg-black/65 text-white shadow-sm hover:bg-black/85 disabled:opacity-50"
                              : "grid size-4 shrink-0 place-items-center rounded-sm text-ink-soft hover:bg-bg hover:text-ink disabled:opacity-50"}
                            onClick={() =>
                              store.setState((state) => ({
                                attachments: state.attachments.filter((attachment) => attachment !== item),
                                attachmentError: "",
                              }))
                            }
                          >
                            <X size={12} aria-hidden="true" />
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                  {attachmentError && (
                    <p role="alert" className="text-[11.5px] wrap-anywhere text-danger">
                      {attachmentError}
                    </p>
                  )}
                </div>
              )}
              <textarea
                ref={composer}
                onPaste={(event) => {
                  const files = pastedFiles(event.clipboardData);
                  if (!files.length) return;
                  event.preventDefault();
                  void importAttachments(files);
                }}
                aria-label={t.input}
                aria-keyshortcuts="Enter Control+Enter"
                onKeyDown={(event) => {
                  if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                  if (event.key === "Enter") {
                    if (event.shiftKey || event.altKey) return;
                    event.preventDefault();
                    if (event.repeat) return;
                  }
                  if (slashMenuOpen) {
                    if (event.key === "ArrowDown") {
                      event.preventDefault();
                      setSlashSelection({
                        key: viewKey,
                        index: (safeSlashIdx + 1) % filteredSlashEntries.length,
                      });
                      return;
                    }
                    if (event.key === "ArrowUp") {
                      event.preventDefault();
                      setSlashSelection({
                        key: viewKey,
                        index:
                          (safeSlashIdx - 1 + filteredSlashEntries.length) %
                          filteredSlashEntries.length,
                      });
                      return;
                    }
                    if (event.key === "Escape") {
                      event.preventDefault();
                      event.stopPropagation();
                      setSlashDismissedFor({ key: viewKey, message });
                      return;
                    }
                    if ((event.key === "Enter" && !event.ctrlKey) || event.key === "Tab") {
                      const picked = filteredSlashEntries[safeSlashIdx];
                      if (picked) {
                        event.preventDefault();
                        applySlashCompletion(picked.command);
                        return;
                      }
                    }
                  }
                  if (event.key === "Enter" && sendEnabled) {
                    event.currentTarget.form?.requestSubmit();
                  }
                }}
                placeholder={t.inputPlaceholder}
                value={message}
                maxLength={16000}
                rows={2}
                disabled={readOnly || loadingSession || managing}
                onChange={(event) => {
                  store.getState().setDraft(event.currentTarget.value);
                  setSlashDismissedFor(undefined);
                  setSlashSelection({ key: viewKey, index: 0 });
                }}
                title={area === "manuscript" ? t.manuscriptDataScope : t.dataScope}
                className="block min-h-18 max-h-[min(26vh,176px)] w-full resize-none [field-sizing:content] bg-transparent px-3.5 pt-3 pb-2 text-[14px] leading-6 text-ink outline-none placeholder:text-ink-soft"
              />
              <div className="@container/composer relative z-10 flex items-center justify-between gap-1 px-2 pb-2">
                <button
                  type="button"
                  aria-label={t.addContext}
                  title={t.addContext}
                  aria-haspopup="menu"
                  aria-expanded={!!addMenu}
                  disabled={attachmentDisabled}
                  onClick={(event) => {
                    const trigger = event.currentTarget;
                    const { left, top } = trigger.getBoundingClientRect();
                    setAddMenu(addMenu ? undefined : { x: left, y: top, trigger });
                  }}
                  className="inline-flex size-8 shrink-0 items-center justify-center rounded-sm text-ink-soft hover:bg-bg-muted hover:text-ink disabled:opacity-50"
                >
                  {importingAttachments ? (
                    <LoaderCircle
                      size={15}
                      className="motion-safe:animate-spin"
                      aria-hidden="true"
                    />
                  ) : (
                    <Plus size={18} strokeWidth={1.8} aria-hidden="true" />
                  )}
                </button>
                {addMenu && (
                  <FileAreaContextMenu
                    {...addMenu}
                    above
                    label={t.addContext}
                    onClose={() => setAddMenu(undefined)}
                    actions={[
                      { section: t.slash.add, label: t.attachFiles, Icon: Paperclip, run: () => void importAttachments() },
                      {
                        section: t.slash.commands, label: t.slash.compactLabel, command: "compact",
                        description: t.slash.compactHint, Icon: Minimize,
                        disabled: busy || !canCompact || !ready || hasProposals || !!userQuestion,
                        run: compactSession,
                      },
                      ...(area === "preference" ? [{
                        label: t.slash.organizeLabel, command: "organize",
                        description: t.slash.organizeDesc, Icon: FolderInput,
                        run: prefillOrganize,
                      }] : []),
                    ]}
                  />
                )}
                <ComposerOptions
                  groups={choices}
                  showProviderHint={!!preferences || canAppend}
                  providerId={providerId}
                  model={model}
                  effort={effort}
                  effortChoices={effortChoices}
                  profileName={effortProfile?.name ?? zhCN.agent.effortUnknownProvider}
                  profileNote={directProfile?.note || undefined}
                  inferred={!!effortProfile && !directProfile}
                  editableEfforts={editableEfforts}
                  hasEffortOverride={overrideEfforts !== null}
                  onEffortOverride={async (levels) => {
                    await saveEffortOverride(providerId, endpoint, model, levels);
                    window.dispatchEvent(new Event(agentSettingsChanged));
                  }}
                  disabled={(busy && !canAppend) || readOnly || loadingSession}
                  onModel={(id, name) => {
                    if (id === providerId && name === model) return;
                    if (session || canAppend) {
                      const target = providers.find((item) => item.settings.id === id);
                      if (target) void store.getState().options(name, "default", { id, endpoint: target.endpoint });
                    } else {
                      store.getState().setModelChoice(id, name);
                      store.getState().setEffortChoice("default");
                    }
                  }}
                  onEffort={(value) => {
                    if (session || canAppend) void store.getState().options(model, value);
                    else store.getState().setEffortChoice(value);
                  }}
                />
                <PermissionSelect
                  value={permission}
                  disabled={readOnly || (busy && !canAppend)}
                  onSelect={(next) => {
                    store.getState().setPermission(next);
                  }}
                />
                <ContextWindowPopover
                  model={model}
                  breakdown={contextBreakdown}
                  telemetry={telemetry}
                  compactionCount={compactionCount}
                  compacting={compacting}
                  canCompact={canCompact}
                  disabled={busy || readOnly || !ready}
                  onCompact={compactSession}
                />
                {running ? (
                  <button
                    type="button"
                    aria-label={t.stop}
                    title={t.stop}
                    onClick={() => store.getState().stop()}
                    className="inline-flex size-8 shrink-0 items-center justify-center rounded-full bg-danger text-white transition-colors hover:opacity-90"
                  >
                    <Square size={13} fill="currentColor" aria-hidden="true" />
                  </button>
                ) : null}
                {(!running || canAppend) && (
                  <button
                    type="submit"
                    aria-label={t.send}
                    title={running ? t.queueHint : t.sendShortcut}
                    disabled={!sendEnabled}
                    className="inline-flex size-8 shrink-0 items-center justify-center rounded-full bg-accent text-white transition-colors hover:opacity-90 disabled:bg-bg-muted disabled:text-ink-soft"
                  >
                    <ArrowUp size={17} aria-hidden="true" />
                  </button>
                )}
              </div>
            </div>
            {activePath && (
              <span
                title={activePath}
                className="flex min-w-0 flex-1 items-center justify-end gap-1.5 pr-1 text-[12px] text-ink-soft"
              >
                <FileText size={13} className="shrink-0" aria-hidden="true" />
                <span className="truncate">{activePath.split("/").at(-1)}</span>
              </span>
            )}
          </form>
          <SessionUsageBar telemetry={telemetry} />
        </>
      )}
    </aside>
  );
}

function Messages({
  workId,
  entries, roundUsage, oldestSeq, committedLength,
  assistantTitle,
  activeTool,
  activeToolTarget,
  busy,
  references,
}: {
  workId: string;
  entries: AgentMessage[];
  roundUsage: Record<string, AgentUsage>;
  committedLength: number;
  oldestSeq: number;
  assistantTitle: string;
  activeTool: ToolName | null;
  activeToolTarget: string | null;
  busy: boolean;
  references: ReferenceView;
}) {
  const [showArchived, setShowArchived] = useState(false);
  const archivedCutoff = useMemo(() => findArchivedCompactionCutoff(entries), [entries]);
  const groups: { index: number; entries: AgentMessage[] }[] = [];
  let lastQuestion = -1;
  for (const [index, entry] of entries.entries()) {
    if (entry.role === "user") lastQuestion = index;
    const previous = groups.at(-1);
    const isToolNotice = entry.role === "notice" && Boolean(entry.tool_event);
    const prevIsToolNotice =
      previous?.entries[0]?.role === "notice" && Boolean(previous.entries[0]?.tool_event);
    if (isToolNotice && prevIsToolNotice) {
      previous.entries.push(entry);
    } else {
      groups.push({ index, entries: [entry] });
    }
  }
  const lastGroup = groups.at(-1);
  const activeInLastGroup =
    lastGroup?.entries[0]?.role === "notice" && Boolean(lastGroup.entries[0]?.tool_event);

  const usageAfter = turnUsageFooters(entries, roundUsage, oldestSeq, showArchived ? 0 : archivedCutoff, committedLength);

  function renderGroup(group: (typeof groups)[number], entry: AgentMessage) {
    if (entry.role === "notice" && entry.compaction) {
      return <CompactionDivider entry={entry} />;
    }
    if (entry.role === "notice" && entry.reasoning) {
      return (
        <ThinkingBlock
          content={entry.reasoning}
          references={references}
        />
      );
    }
    if (entry.role === "notice" && !entry.tool_event) {
      return <StepNote content={entry.content} references={references} />;
    }
    if (entry.role !== "notice")
      return (
        <Message
          workId={workId}
          entry={entry}
          assistantTitle={assistantTitle}
          references={references}
        />
      );
    return (
      <ToolActivity
        entries={group.entries}
        activeTool={group === lastGroup ? activeTool : null}
        activeToolTarget={group === lastGroup ? activeToolTarget : null}
        references={references}
        expanded={group === lastGroup || (busy && group.index > lastQuestion)}
      />
    );
  }

  return (
    <>
      {archivedCutoff > 0 && (
        <div className="flex justify-center">
          <button
            type="button"
            onClick={() => setShowArchived((prev) => !prev)}
            className="rounded-full border border-line bg-bg-subtle px-3 py-1 text-[11.5px] text-ink-soft hover:border-accent/40 hover:text-ink"
          >
            {showArchived ? t.hideArchivedMessages : t.showArchivedMessages(archivedCutoff)}
          </button>
        </div>
      )}
      {groups.map((group) => {
        if (!showArchived && group.index < archivedCutoff) return null;
        const entry = group.entries[0];
        if (!entry) return null;
        const receipt = usageAfter.get(group.index + group.entries.length - 1);
        return (
          <Fragment key={oldestSeq + group.index}>
            {renderGroup(group, entry)}
            {receipt && (
              <div role="note" aria-label={t.roundUsageLabel} title={t.roundUsageTitle}
                className="flex items-center gap-2 px-1 text-[11px] text-ink-soft tabular-nums">
                <span className="h-px min-w-3 flex-1 bg-line/70" aria-hidden="true" />
                <span>{t.roundUsageLabel} {usageText(receipt)}</span>
              </div>
            )}
          </Fragment>
        );
      })}
      {activeTool && !activeInLastGroup && (
        <ToolActivity
          entries={[]}
          activeTool={activeTool}
          activeToolTarget={activeToolTarget}
          expanded
          references={references}
        />
      )}
    </>
  );
}

function CompactionDivider({ entry }: { entry: AgentMessage }) {
  const rec = entry.compaction;
  if (!rec) return null;
  const tc = t.contextWindow;
  return (
    <details className="group my-1 rounded-lg border border-line bg-bg-subtle/60 px-3 py-2 text-[12px]">
      <summary className="flex cursor-pointer list-none items-center gap-2 text-ink-soft hover:text-ink [&::-webkit-details-marker]:hidden">
        <span className="h-px flex-1 bg-line" aria-hidden="true" />
        <span className="shrink-0 font-medium text-accent">{tc.dividerTitle}</span>
        <span className="shrink-0 text-[11px] tabular-nums text-ink-soft">
          {tc.dividerStats(
            rec.compacted_count,
            formatCompactTokens(rec.before_tokens),
            formatCompactTokens(rec.after_tokens),
          )}
        </span>
        <span className="shrink-0 text-[11px] text-ink-faint group-open:hidden">
          {tc.expandSummary}
        </span>
        <ChevronDown
          size={12}
          className="shrink-0 text-ink-faint transition-transform group-open:rotate-180"
          aria-hidden="true"
        />
        <span className="h-px flex-1 bg-line" aria-hidden="true" />
      </summary>
      <div className="mt-2 rounded-md border border-line/70 bg-bg px-3 py-2 text-[12px] leading-5 whitespace-pre-wrap text-ink-soft">
        {rec.summary}
      </div>
    </details>
  );
}

function Message({
  workId,
  entry,
  assistantTitle,
  references,
}: {
  workId: string;
  entry: AgentMessage;
  assistantTitle: string;
  references: ReferenceView;
}) {
  return (
    <article
      className={
        entry.role === "user"
          ? "ml-auto w-fit max-w-[94%] rounded-lg rounded-br-sm bg-accent-soft px-3.5 py-2.5"
          : "px-1"
      }
    >
      <h3
        className={
          entry.role === "user" ? "sr-only" : "mb-1.5 text-[12px] font-semibold text-accent"
        }
      >
        {entry.role === "user" ? t.user : assistantTitle}
      </h3>
      {entry.role === "assistant" && entry.reasoning && (
        <div className="mb-2">
          <ThinkingBlock content={entry.reasoning} references={references} />
        </div>
      )}
      <div className="text-[14px] leading-6">
        {entry.role === "user" ? (
          <p className="wrap-anywhere whitespace-pre-wrap">{entry.content}</p>
        ) : (
          <MessageMarkdown content={entry.content} references={references} />
        )}
      </div>
      {entry.role === "user" && entry.attachments && entry.attachments.length > 0 && (
        <ul aria-label={t.attachments} className="mt-2 flex flex-wrap items-center gap-2">
          {entry.attachments.map((item, index) => (
            <li
              key={item.path + ":" + index}
              className={item.kind === "image"
                ? undefined
                : "flex min-w-0 max-w-full items-center gap-1.5 rounded-md border border-line bg-bg/70 px-2 py-1 text-[11.5px] text-ink-soft"}
            >
              <AttachmentSummary workId={workId} item={item} />
            </li>
          ))}
        </ul>
      )}
    </article>
  );
}

function AttachmentSummary({ workId, item }: { workId: string; item: MessageAttachment }) {
  if (item.kind === "image") {
    return <AttachmentThumbnail key={item.hash} workId={workId} path={item.path} name={item.name} />;
  }
  const label = referenceLabel(item);
  const Icon = item.kind === "selection" ? Quote : FileText;
  const title = label && item.excerpt ? item.path + "\n" + item.excerpt : item.path;
  return (
    <>
      <Icon size={13} strokeWidth={1.6} className={label ? "shrink-0 text-accent" : "shrink-0"} aria-hidden="true" />
      <span className="min-w-0 max-w-48 truncate" title={title}>
        {item.name}
        {item.kind === "selection" && item.excerpt && (
          <span className="ml-1.5 text-ink-soft">{item.excerpt.slice(0, 40)}</span>
        )}
      </span>
      <span className="shrink-0 tabular-nums text-ink-faint">
        {label || (item.extension.toUpperCase() + " · " + formatAttachmentSize(item.size_bytes))}
      </span>
    </>
  );
}

function reviewHint(
  tool: ToolName,
  change: Pick<AgentChange, "kind" | "before" | "after"> | undefined,
  guideName: string,
): string {
  if (tool === "list_files" || tool === "list_directory") return t.reviewList;
  if (tool === "read_file") return t.reviewRead;
  if (tool === "search_text") return t.reviewSearch;
  if (tool === "get_editor_context") return t.reviewEditor;
  if (
    tool === "get_work_overview" ||
    tool === "search_entries" ||
    tool === "find_backlinks" ||
    tool === "check_links" ||
    tool === "count_words" ||
    tool === "list_guides" ||
    tool === "read_guide"
  ) {
    return t.reviewWriting;
  }
  if (tool === "list_snapshots" || tool === "read_snapshot" || tool === "diff_snapshots") {
    return t.reviewSnapshots;
  }
  if (tool === "create_work_checkpoint") return t.reviewCheckpoint;
  if (tool === "list_annotations") return t.reviewAnnotationRead;
  if (tool === "add_annotation" || tool === "resolve_annotation") return t.reviewAnnotationWrite;
  if (tool === "navigate_to") return t.reviewNavigate;
  if (tool === "web_search") return t.reviewWebSearch;
  if (tool === "web_fetch") return t.reviewWebFetch;
  if (tool === "list_materials" || tool === "extract_material") return t.reviewMaterialRead;
  if (tool === "delegate_research") return t.reviewResearch;
  if (tool === "delegate_guide") return t.reviewGuideDelegate(guideName);
  if (tool === "update_agent_memory") return t.reviewMemoryWrite;
  if (tool === "propose_work_decision") return t.decisionsApprovalReason;
  if (tool === "run_command") return t.reviewShell;
  if (change?.kind === "trash") return t.trashDescription;
  if (change?.kind === "rename") return t.reviewRename;
  if (change?.kind === "create_dir") return t.reviewCreateDir;
  if (change) return t.reviewWrite;
  if (tool === "propose_restore_snapshot") return t.reviewRestoreSnapshot;
  if (tool === "propose_frontmatter_edit") return t.reviewFrontmatter;
  if (tool === "propose_rename_or_move") return t.reviewRename;
  if (tool === "propose_create_directory") return t.reviewCreateDir;
  return t.reviewChange;
}

function proposalConfirmLabel(kind: AgentChange["kind"]): string {
  if (kind === "trash") return t.confirmTrash;
  if (kind === "create") return t.confirmCreate;
  if (kind === "rename") return t.confirmRename;
  if (kind === "create_dir") return t.confirmCreateDir;
  return t.apply;
}

function formatAttachmentSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatProposalPath(
  proposal: Pick<AgentChange, "path" | "target_path">,
): string {
  return proposal.target_path ? `${proposal.path} → ${proposal.target_path}` : proposal.path;
}

function UserQuestionCard({
  question,
  disabled,
}: {
  question: PendingUserQuestion;
  disabled: boolean;
}) {
  const { request, draft: { selected, customText }, setDraft, respond } = question;
  const trimmed = customText.trim();
  const canSubmit = !disabled && (selected.length > 0 || trimmed.length > 0);

  function toggleOption(label: string) {
    if (request.multi_select) {
      setDraft({
        selected: selected.includes(label) ? selected.filter((item) => item !== label) : [...selected, label],
      });
    } else {
      setDraft({ selected: selected[0] === label ? [] : [label] });
    }
  }

  return (
    <section
      aria-label={t.questionTitle}
      aria-live="polite"
      className="space-y-3 rounded-lg border border-accent/40 bg-bg-subtle p-3.5"
    >
      <h3 className="flex items-center gap-2 text-[13px] font-semibold">
        <HelpCircle size={15} className="text-accent" aria-hidden="true" />
        {t.questionTitle}
      </h3>
      <p className="text-[14px] leading-6 text-ink">{request.question}</p>
      {request.options && request.options.length > 0 && (
        <div className="space-y-1.5">
          {request.options.map((option) => {
            const active = selected.includes(option.label);
            return (
              <button
                key={option.label}
                type="button"
                aria-label={option.label}
                aria-pressed={active}
                disabled={disabled}
                onClick={() => toggleOption(option.label)}
                className={`w-full rounded-sm border px-2.5 py-2 text-left transition-colors ${
                  active
                    ? "border-accent bg-accent-soft text-accent"
                    : "border-line bg-bg text-ink hover:bg-bg-muted"
                }`}
              >
                <span className="block text-[13px] font-medium">{option.label}</span>
                {option.description && (
                  <span className="mt-0.5 block text-[11px] text-ink-soft">
                    {option.description}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      )}
      {request.allow_custom && (
        <input
          type="text"
          value={customText}
          disabled={disabled}
          onChange={(event) => setDraft({ customText: event.currentTarget.value })}
          placeholder={t.customAnswerPlaceholder}
          className="w-full rounded-sm border border-line bg-bg px-2.5 py-1.5 text-[13px] text-ink outline-none focus:border-accent"
        />
      )}
      <div className="flex justify-end gap-2">
        <button
          type="button"
          className={button}
          onClick={() => respond({ answered: false, skipped: true })}
        >
          {t.skipQuestion}
        </button>
        <button
          type="button"
          disabled={!canSubmit}
          className="h-8 rounded-sm bg-accent px-3 text-[12px] text-white hover:opacity-90 disabled:opacity-50"
          onClick={() =>
            respond({
              answered: true,
              ...(selected.length ? { selected } : {}),
              ...(trimmed ? { text: trimmed } : {}),
            })
          }
        >
          {t.submitAnswer}
        </button>
      </div>
    </section>
  );
}

function ChangePreview({
  proposal,
  creationLabel = t.creationContent,
}: {
  proposal: Pick<AgentChange, "kind" | "before" | "after" | "diff">;
  creationLabel?: string;
}) {
  if (proposal.diff) {
    return (
      <div className="min-w-0">
        <p className="mb-1 text-[11px] text-ink-soft">{t.diff}</p>
        <pre
          tabIndex={0}
          aria-label={t.diff}
          className="max-h-48 overflow-auto rounded-sm border border-line bg-bg p-2 font-mono text-[12px] break-words whitespace-pre-wrap"
        >
          {proposal.diff}
        </pre>
      </div>
    );
  }
  return (
    <>
      {[
        { label: t.before, text: proposal.before },
        { label: proposal.kind === "create" ? creationLabel : t.after, text: proposal.after },
      ].map(
        ({ label, text }) =>
          text !== null && (
            <div key={label} className="min-w-0">
              <p className="mb-1 text-[11px] text-ink-soft">{label}</p>
              <pre
                tabIndex={0}
                aria-label={label}
                className="max-h-36 overflow-auto rounded-sm border border-line bg-bg p-2 text-[12px] break-words whitespace-pre-wrap"
              >
                {text || t.emptyDocument}
              </pre>
            </div>
          ),
      )}
    </>
  );
}

function TrashConfirmDialog({
  dialogRef,
  path,
  disabled,
  readOnly,
  onConfirm,
}: {
  dialogRef: React.RefObject<HTMLDialogElement | null>;
  path: string;
  disabled: boolean;
  readOnly: boolean;
  onConfirm: () => void;
}) {
  const titleId = useId();
  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      className="m-auto w-[calc(100%_-_3rem)] max-w-[460px] rounded-[10px] border border-line bg-bg p-6 text-ink shadow-pop backdrop:bg-ink/35"
    >
      <h4 id={titleId} className="text-[15px] font-semibold">
        {t.confirmTrash}
      </h4>
      <p className="mt-2 text-[12px] text-ink-soft">{t.trashDescription}</p>
      <p className="mt-2 rounded-sm bg-bg-subtle px-3 py-2 text-[12px] break-all">{path}</p>
      <div className="mt-4 flex justify-end gap-2">
        <button type="button" onClick={() => dialogRef.current?.close()} className={button}>
          {t.cancelTrash}
        </button>
        <button
          type="button"
          disabled={disabled || readOnly}
          onClick={() => {
            dialogRef.current?.close();
            onConfirm();
          }}
          className="h-8 rounded-sm bg-danger px-3 text-[12px] text-white enabled:hover:opacity-90 disabled:opacity-50"
        >
          {t.confirmTrash}
        </button>
      </div>
    </dialog>
  );
}

function Proposal({
  proposal,
  disabled,
  readOnly,
  onDecide,
}: {
  proposal: AgentChange;
  disabled: boolean;
  readOnly: boolean;
  onDecide: (approval?: AgentApproval) => void;
}) {
  const title = t.proposal[proposal.kind];
  const trashDialog = useRef<HTMLDialogElement>(null);
  const isTrash = proposal.kind === "trash";
  return (
    <section
      aria-label={title}
      className="space-y-3 rounded-lg border border-line bg-bg-subtle/60 px-3.5 py-3"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="font-serif text-[16px] font-semibold">{title}</h3>
          <p className="mt-1 text-[12px] wrap-anywhere text-ink-soft">
            {formatProposalPath(proposal)}
          </p>
        </div>
        <span className="shrink-0 rounded-full bg-accent-soft px-2 py-1 text-[11px] font-semibold text-accent">
          {t.pendingApproval}
        </span>
      </div>
      {proposal.recovery_blocked && (
        <p role="alert" className="text-[12px] text-danger">
          上次处理可能中断，或文件已发生变化。请先检查文件；这条修改不能直接应用，可查看预览后舍弃并重新生成。
        </p>
      )}
      <ChangePreview proposal={proposal} />
      <div className="flex justify-end gap-2">
        <button type="button" disabled={disabled} onClick={() => onDecide()} className={button}>
          {t.discard}
        </button>
        {isTrash ? (
          <button
            type="button"
            disabled={disabled || readOnly || proposal.recovery_blocked}
            onClick={() => trashDialog.current?.showModal()}
            className={button}
          >
            {t.reviewTrash}
          </button>
        ) : (
          <button
            type="button"
            disabled={disabled || readOnly || proposal.recovery_blocked}
            onClick={() => onDecide({ kind: "write" })}
            className="h-8 rounded-sm bg-accent px-2.5 text-[12px] text-white hover:opacity-90 disabled:opacity-50"
          >
            {proposalConfirmLabel(proposal.kind)}
          </button>
        )}
      </div>
      {isTrash && (
        <TrashConfirmDialog
          dialogRef={trashDialog}
          path={proposal.path}
          disabled={disabled}
          readOnly={readOnly}
          onConfirm={() => onDecide({ kind: "trash", confirmed_path: proposal.path })}
        />
      )}
    </section>
  );
}

function ChangeSetItem({
  proposal,
  disabled,
  readOnly,
  onDecide,
}: {
  proposal: AgentChange;
  disabled: boolean;
  readOnly: boolean;
  onDecide: (approval?: AgentApproval) => void;
}) {
  const trashDialog = useRef<HTMLDialogElement>(null);
  const isTrash = proposal.kind === "trash";
  const hasPreview = Boolean(proposal.diff || proposal.before !== null || proposal.after !== null);

  return (
    <li className="space-y-2 rounded-md border border-line bg-bg px-3 py-2.5">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <span className="inline-block rounded-sm bg-bg-subtle px-1.5 py-0.5 text-[11px] font-medium text-ink-soft">
            {t.proposal[proposal.kind]}
          </span>
          <p className="mt-1 text-[12px] wrap-anywhere text-ink">{formatProposalPath(proposal)}</p>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            disabled={disabled}
            onClick={() => onDecide()}
            className="rounded-sm border border-line px-2 py-1 text-[11px] text-ink-soft hover:bg-bg-muted disabled:opacity-50"
          >
            {t.discardItem}
          </button>
          {isTrash ? (
            <button
              type="button"
              disabled={disabled || readOnly || proposal.recovery_blocked}
              onClick={() => trashDialog.current?.showModal()}
              className="rounded-sm border border-danger/40 px-2 py-1 text-[11px] text-danger hover:bg-danger/10 disabled:opacity-50"
            >
              {t.reviewTrash}
            </button>
          ) : (
            <button
              type="button"
              disabled={disabled || readOnly || proposal.recovery_blocked}
              onClick={() => onDecide({ kind: "write" })}
              className="rounded-sm bg-accent px-2 py-1 text-[11px] text-white hover:opacity-90 disabled:opacity-50"
            >
              {t.applyItem}
            </button>
          )}
        </div>
      </div>
      {proposal.recovery_blocked && (
        <p role="alert" className="text-[12px] text-danger">上次处理可能中断，或文件已变化。请检查文件；此修改不能直接应用，可查看预览后舍弃并重新生成。</p>
      )}
      {hasPreview && (
        <details className="text-[12px]">
          <summary className="cursor-pointer text-[11px] text-ink-soft hover:text-ink">
            {t.diff}
          </summary>
          <div className="mt-2 space-y-2">
            <ChangePreview proposal={proposal} />
          </div>
        </details>
      )}
      {isTrash && (
        <TrashConfirmDialog
          dialogRef={trashDialog}
          path={proposal.path}
          disabled={disabled}
          readOnly={readOnly}
          onConfirm={() => onDecide({ kind: "trash", confirmed_path: proposal.path })}
        />
      )}
    </li>
  );
}

function PlanCard({ plan }: { plan: AgentPlan }) {
  const doneCount = plan.steps.filter((step) => step.status === "done").length;
  return (
    <details
      open
      aria-label={plan.title ?? t.planTitle}
      className="group rounded-lg border border-line bg-bg-subtle/60 text-ink"
    >
      <summary className="flex cursor-pointer list-none items-center gap-2 rounded-lg px-3 py-2 text-[12px] font-semibold hover:bg-bg-muted [&::-webkit-details-marker]:hidden">
        <ListChecks size={14} className="shrink-0 text-accent" aria-hidden="true" />
        <span className="min-w-0 flex-1 truncate">{plan.title ?? t.planTitle}</span>
        <span className="shrink-0 rounded-sm bg-bg px-1.5 py-0.5 text-[11px] font-normal text-ink-soft">
          {t.planProgress(doneCount, plan.steps.length)}
        </span>
        <ChevronDown
          size={13}
          className="shrink-0 text-ink-soft transition-transform group-open:rotate-180"
          aria-hidden="true"
        />
      </summary>
      <ul className="space-y-1.5 border-t border-line/70 px-3 py-2.5 text-[12px]">
        {plan.steps.map((step, index) => (
          <li key={`${index}-${step.title}`} className="flex items-start gap-2">
            {step.status === "done" ? (
              <Check size={13} className="mt-0.5 shrink-0 text-accent" aria-hidden="true" />
            ) : step.status === "in_progress" ? (
              <LoaderCircle
                size={13}
                className="mt-0.5 shrink-0 text-accent motion-safe:animate-spin"
                aria-hidden="true"
              />
            ) : step.status === "skipped" ? (
              <Minus size={13} className="mt-0.5 shrink-0 text-ink-faint" aria-hidden="true" />
            ) : (
              <Circle size={13} className="mt-0.5 shrink-0 text-ink-faint" aria-hidden="true" />
            )}
            <span
              className={`min-w-0 flex-1 wrap-anywhere ${
                step.status === "done" || step.status === "skipped"
                  ? "text-ink-soft line-through"
                  : step.status === "in_progress"
                    ? "font-medium text-ink"
                    : "text-ink-soft"
              }`}
            >
              {step.title}
            </span>
            <span className="shrink-0 text-[10.5px] text-ink-faint">
              {t.planStatus[step.status]}
            </span>
          </li>
        ))}
      </ul>
    </details>
  );
}

function ChangeSetPanel({
  proposals,
  disabled,
  readOnly,
  onDecideOne,
  onDecideAll,
}: {
  proposals: AgentChange[];
  disabled: boolean;
  readOnly: boolean;
  onDecideOne: (changeId: string, approval?: AgentApproval) => void;
  onDecideAll: (applyAll: boolean) => void;
}) {
  const title = t.changeSetTitle(proposals.length);
  const hasTrash = proposals.some((item) => item.kind === "trash");
  const hasNonTrash = proposals.some((item) => item.kind !== "trash" && !item.recovery_blocked);

  return (
    <section
      aria-label={title}
      className="space-y-3 rounded-lg border border-line bg-bg-subtle/60 px-3.5 py-3"
    >
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-serif text-[16px] font-semibold">{title}</h3>
        <span className="shrink-0 rounded-full bg-accent-soft px-2 py-1 text-[11px] font-semibold text-accent">
          {t.pendingApproval}
        </span>
      </div>
      {hasTrash && (
        <p className="text-[12px] text-danger">{t.trashRequiresIndividualConfirm}</p>
      )}
      <ul className="space-y-2">
        {proposals.map((item) => (
          <ChangeSetItem
            key={item.id}
            proposal={item}
            disabled={disabled}
            readOnly={readOnly}
            onDecide={(approval) => onDecideOne(item.id, approval)}
          />
        ))}
      </ul>
      <div className="flex justify-end gap-2">
        <button
          type="button"
          disabled={disabled}
          onClick={() => onDecideAll(false)}
          className={button}
        >
          {t.discardAll}
        </button>
        {hasNonTrash && (
          <button
            type="button"
            disabled={disabled || readOnly}
            onClick={() => onDecideAll(true)}
            className="h-8 rounded-sm bg-accent px-2.5 text-[12px] text-white hover:opacity-90 disabled:opacity-50"
          >
            {t.applyAll}
          </button>
        )}
      </div>
    </section>
  );
}
