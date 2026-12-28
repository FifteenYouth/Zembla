import { readPermission, savePermission, useAgentPermissions } from "./permissions";
import { usePreferences } from "../settings/store";
import { createStore } from "zustand/vanilla";
import { zhCN } from "../../i18n/zh-CN";
import {
  agentCreateSession,
  agentDiscardChange,
  agentListSessions,
  agentLoadSession,
  agentLoadSessionMessages,
  agentManageSession,
  agentProposeChange,
  agentUpdateSession,
  getAgentSettings,
  skillTreeGet,
  type AgentChange,
  type AgentChangeRequest,
  type AgentRecoveryRecord,
  type AgentEffort,
  type AgentMessage,
  type UsageReceipt,
  type AgentSession,
  type AgentSessionManagement,
  type AgentSessionSummary,
  type MessageAttachment,
} from "../../ipc/client";
import { getEditorContextSnapshot } from "../editor/store";
import type { WorkspaceArea } from "../workspace/useWorkspaceFolder";
import type { InferenceEvent } from "./live-inference";
import { compactConversation } from "./compaction";
import { effectiveModelAdvanced } from "./reasoning-effort";
import { suggestOrganization, type Organization } from "./organize";
import { closePapyrus, removePapyrusSession } from "./papyrus";
import { parseSlashCommand } from "./skills-context";
import {
  buildCompactedHistoryPayload,
  emptyTelemetry,
  extractLatestPlan,
  recordStepMetrics,
  restoreUsage,
  updateInference,
  type StepMetrics,
  type SessionTelemetry,
} from "./context";
import {
  enrichAttachmentExcerpts,
  resolveChatImages,
} from "./attachments";
import {
  runHarness,
  type AgentPermission,
  type AgentPlan,
  type ApplyChange,
  type ApprovalFallback,
  type NavigateResult,
  type ToolName,
  type UserQuestionAnswer,
  type UserQuestionRequest,
} from "./harness";

const t = zhCN.agent;
const APPEND_BATCH_SIZE = 48;
export const agentSettingsChanged = "zembla-agent-settings-changed";
export const providerModels = {
  deep_seek: ["deepseek-flash", "deepseek-v4-pro"],
  open_ai: ["gpt-5.4-mini", "gpt-5.4"],
  compatible: [],
} as const;
type Preferences = AgentSession["preferences"];
type ProviderRoute = { id: string; endpoint: string };
type ModelSelection = { provider: ProviderRoute; model: string; effort: AgentEffort };

type QuestionDraft = { selected: string[]; customText: string };
export interface PendingUserQuestion {
  request: UserQuestionRequest;
  draft: QuestionDraft;
  setDraft: (update: Partial<QuestionDraft>) => void;
  respond: (answer: UserQuestionAnswer) => void;
}

export interface DirectedPapyrusTask {
  id: string;
  name: string;
  text: string;
}

interface FollowUp {
  id: string;
  text: string;
  activePath: string | null;
  context: ReturnType<typeof getEditorContextSnapshot>;
  preferences: Preferences;
  permission: AgentPermission;
  apply: ApplyChange;
  onNavigate: ((path: string, line?: number) => Promise<NavigateResult>) | undefined;
  attachments: MessageAttachment[];
  mode: "steer" | "queue";
  directedTask?: DirectedPapyrusTask | undefined;
}

interface AgentState {
  queue: FollowUp[];
  queuePaused: boolean;
  processing: FollowUp[];
  livePermission: AgentPermission;
  pendingEffort: AgentEffort | undefined;
  pendingModel: ModelSelection | undefined;
  setPermission: (permission: AgentPermission) => void;
  resumeQueue: () => void;
  removeQueued: (item: FollowUp) => void;
  promoteQueued: (item: FollowUp) => void;
  summary: AgentSessionSummary | null;
  session: AgentSession | null;
  draft: string;
  attachments: MessageAttachment[];
  attachmentError: string;
  importingAttachments: boolean;
  modelChoice: { providerId: string; model: string } | undefined;
  effortChoice: AgentEffort;
  pendingTitle: string;
  proposals: AgentChange[];
  organization: Organization | null;
  confirmOrganization: (count: number, apply: () => Promise<void>) => Promise<void>;
  plan: AgentPlan | null;
  telemetry: SessionTelemetry;
  progress: AgentMessage[];
  streaming: string;
  streamingReasoning: string;
  activeTool: ToolName | null;
  activeToolTarget: string | null;
  reviewing: boolean;
  compacting: boolean;
  loadingOlder: boolean;
  canContinue: boolean;
  approvalRequest: {
    tool: ToolName;
    target: string;
    fallback: ApprovalFallback | undefined;
    decide: (allow: boolean) => void;
  } | null;
  userQuestion: PendingUserQuestion | null;
  running: boolean;
  steerable: boolean;
  managing: boolean;
  busy: boolean;
  error: string;
  load: () => Promise<void>;
  loadOlder: () => Promise<void>;
  refreshDecisions: () => Promise<void>;
  saveDecision: (content: string, id?: string) => Promise<boolean>;
  removeDecision: (id: string) => Promise<void>;
  setDraft: (value: string) => void;
  setModelChoice: (providerId: string, model: string) => void;
  setEffortChoice: (effort: AgentEffort) => void;
  stop: () => void;
  options: (model: string, effort: AgentEffort, provider?: ProviderRoute) => Promise<void>;
  compact: (preferences: Preferences) => Promise<boolean>;
  send: (
    text: string,
    activePath: string | null,
    preferences: Preferences,
    permission: AgentPermission,
    apply: ApplyChange,
    onNavigate?: (path: string, line?: number) => Promise<NavigateResult>,
    attachments?: MessageAttachment[],
    mode?: FollowUp["mode"] | "resume",
    queued?: FollowUp,
    directedTask?: DirectedPapyrusTask,
  ) => Promise<boolean>;
  decide: (changeId?: string, apply?: (proposal: AgentChange) => Promise<void>) => Promise<void>;
  decideAll: (apply?: (proposal: AgentChange) => Promise<void>) => Promise<void>;
  reset: () => void;
}

function mergeUpdatedSession(previous: AgentSession | null, next: AgentSession): AgentSession {
  if (!previous || previous.summary.id !== next.summary.id) return next;
  const prevOldest = previous.oldest_seq ?? 0;
  const nextOldest = next.oldest_seq ?? 0;
  if (nextOldest <= prevOldest) return next;
  const extraPrefixCount = nextOldest - prevOldest;
  if (extraPrefixCount > previous.messages.length) return next;
  return {
    ...next,
    messages: [...previous.messages.slice(0, extraPrefixCount), ...next.messages],
    round_usage: { ...previous.round_usage, ...next.round_usage },
    oldest_seq: prevOldest,
    has_more: previous.has_more ?? prevOldest > 0,
  };
}

async function loadModelHistory(
  workId: string,
  area: WorkspaceArea,
  session: AgentSession,
  signal: AbortSignal,
): Promise<AgentMessage[]> {
  let before = session.oldest_seq ?? 0;
  // 按字节分页可能把摘要前需保留的轮次分到上一页。只统计最新摘要之前的对话。
  let remaining: number | undefined;
  function completePage(messages: AgentMessage[]) {
    for (let i = messages.length - 1; i >= 0; i--) {
      const message = messages[i]!;
      if (remaining === undefined) {
        if (message.compaction) remaining = message.compaction.kept_recent_count ?? 0;
      } else if (message.role !== "notice") {
        remaining--;
      }
      if (remaining === 0) return true;
    }
    return false;
  }
  if (!before || completePage(session.messages)) return session.messages;
  const pages = [session.messages];
  const total = before + session.messages.length;
  while (before > 0 && !signal.aborted) {
    const page = await agentLoadSessionMessages(workId, area, session.summary.id, before, 256);
    if (
      page.total_messages !== total ||
      !page.messages.length ||
      page.oldest_seq + page.messages.length !== before
    ) {
      throw new Error(t.historyIncomplete);
    }
    pages.push(page.messages);
    before = page.oldest_seq;
    if (completePage(page.messages)) break;
  }
  return pages.reverse().flat();
}

function preparingPreview(id: string, request: AgentChangeRequest, target: string): AgentChange {
  const kind: AgentChange["kind"] = request.kind === "patch" || request.kind === "frontmatter_edit" || request.kind === "restore_snapshot"
    ? "edit" : request.kind === "rename_or_move" ? "rename" : request.kind === "create_directory" ? "create_dir" : request.kind;
  return {
    id: `recovery:${id}`,
    path: request.kind === "create" || request.kind === "create_directory" ? target : request.path,
    kind,
    before: null,
    after: request.kind === "edit" || request.kind === "create" ? request.content : null,
    ...(request.kind === "rename_or_move" ? { target_path: request.destination } : {}),
  };
}

function createAgentSessionStore(
  workId: string,
  area: WorkspaceArea,
  summary: AgentSessionSummary | null,
  onActivity: () => void,
  onSettled: () => void,
) {
  let generation = 0;
  let activeController: AbortController | null = null;
  let interrupt = new AbortController();
  let recoveryRecords: AgentRecoveryRecord[] = [];
  const recoveryIds = new Map<string, string>();
  let permissionTouched = false;
  const initialPermission = readPermission(workId, area, summary?.id);
  const permissionError = useAgentPermissions.getState().loadError;
  const initial = {
    summary,
    queue: [],
    processing: [],
    queuePaused: false,
    livePermission: initialPermission,
    pendingEffort: undefined,
    pendingModel: undefined,
    session: null,
    draft: "",
    attachments: [],
    attachmentError: "",
    importingAttachments: false,
    modelChoice: undefined,
    effortChoice: "default" as const,
    pendingTitle: "",
    proposals: [],
    organization: null,
    plan: null,
    telemetry: emptyTelemetry(),
    progress: [],
    streaming: "",
    streamingReasoning: "",
    activeTool: null,
    activeToolTarget: null,
    reviewing: false,
    compacting: false,
    loadingOlder: false,
    canContinue: false,
    approvalRequest: null,
    userQuestion: null,
    running: false,
    steerable: false,
    managing: false,
    busy: false,
    error: permissionError,
  };
  return createStore<AgentState>((set, get) => {
    if (!useAgentPermissions.getState().loaded) {
      const unsubscribe = useAgentPermissions.subscribe((permState) => {
        if (!permState.loaded) return;
        unsubscribe();
        if (!permissionTouched && !get().running) {
          set({
            livePermission: readPermission(workId, area, get().summary?.id),
            ...(permState.loadError && !get().error ? { error: permState.loadError } : {}),
          });
        }
      });
    }
    function acceptReceipt(id: string, receipt: UsageReceipt) {
      const current = get().session;
      // Concurrent child completions or a delayed channel can deliver an older
      // snapshot. Counts + settled rows monotonically version these snapshots.
      if (!current || current.summary.id !== id) return;
      const prev = current.usage;
      const newer = !prev || receipt.session.requests + receipt.session.settled >= prev.requests + prev.settled;
      const rounds = { ...current.round_usage };
      for (const [k, u] of Object.entries(receipt.rounds)) {
        const old = rounds[k];
        if (!old || u.requests + u.settled >= old.requests + old.settled) rounds[k] = u;
      }
      set({session: {...current, usage:newer ? receipt.session : prev, round_usage:rounds},
        ...(newer ? {telemetry: restoreUsage(get().telemetry, receipt.session)} : {})});
    }
    const setSession = (session: AgentSession, moveToFront = false) => {
      const previous=get().session;
      let merged = mergeUpdatedSession(previous, session);
      if (previous?.usage && merged.usage && previous.summary.id===merged.summary.id &&
          previous.usage.requests + previous.usage.settled > merged.usage.requests + merged.usage.settled) {
        merged = {...merged, usage:previous.usage, round_usage:{...merged.round_usage,...previous.round_usage}};
      }
      set({
        session: merged,
        summary: merged.summary,
        ...(merged.usage ? {telemetry:restoreUsage(get().telemetry, merged.usage)} : {}),
      });
      if (moveToFront) onActivity();
    };
    function saveMode(value: AgentPermission, id?: string, setDefault = true) {
      void savePermission(workId, area, id, value, setDefault).then((ok) => {
        if (!ok) set({ error: t.permissionSaveFailed });
      });
    }
    function interruptForSteering() {
      interrupt.abort();
      // Steering is never approval of a pending operation.
      get().approvalRequest?.decide(false);
      get().userQuestion?.respond({ answered: false, skipped: true });
    }
    async function saveOptions(id: string, model: string, effort: AgentEffort,
      provider: ProviderRoute | undefined, isCurrent: () => boolean) {
      const updated = await agentUpdateSession(workId, area, id, {
        action: "options", model, effort, ...(provider ? { provider } : {}),
      });
      if (!isCurrent()) return;
      setSession(updated);
      set({ queue: get().queue.map((item) => ({
        ...item, preferences: { ...updated.preferences, effort },
      })) });
    }

    function drain() {
      const state = get();
      if (state.busy || state.queuePaused || state.proposals.length || state.userQuestion || !state.queue.length) return;
      const next = state.queue.find((item) => item.mode === "steer") ?? state.queue[0]!;
      set({ queue: state.queue.filter((item) => item !== next) });
      void get().send(next.text, next.activePath, next.preferences, next.permission, next.apply,
        next.onNavigate, next.attachments, undefined, next);
    }

    async function perform(task: (isCurrent: () => boolean) => Promise<void>, fallback: string) {
      if (get().busy) return;
      const current = ++generation;
      const isCurrent = () => current === generation;
      set({
        busy: true,
        error: "",
        streaming: "",
        streamingReasoning: "",
        progress: [],
        activeTool: null,
        activeToolTarget: null,
      });
      try {
        await task(isCurrent);
      } catch (err) {
        if (isCurrent()) set({ error: err instanceof Error ? err.message : fallback });
      } finally {
        if (isCurrent()) {
          set({ busy: false, activeTool: null, activeToolTarget: null, reviewing: false });
          if (get().queue.length) {
            if (get().error) set({ queuePaused: true });
            else drain();
          }
        }
      }
    }
    const append = async (id: string, messages: AgentMessage[], continuing = false): Promise<AgentSession> => {
      const action = continuing ? "continue_turn" : "append";
      if (messages.length <= APPEND_BATCH_SIZE) {
        return agentUpdateSession(workId, area, id, { action, messages });
      }
      let latest: AgentSession | undefined;
      for (let offset = 0; offset < messages.length; offset += APPEND_BATCH_SIZE) {
        const batch = messages.slice(offset, offset + APPEND_BATCH_SIZE);
        latest = await agentUpdateSession(workId, area, id, { action, messages: batch });
      }
      if (!latest) throw new Error(t.historyFailed);
      return latest;
    };

    async function saveRecovery(id: string, records: AgentRecoveryRecord[]) {
      const currentGeneration = generation;
      const updated = await agentUpdateSession(workId, area, id, { action: "recovery", records });
      if (currentGeneration !== generation) throw new Error("会话已关闭。");
      recoveryRecords = records;
      setSession(updated);
    }

    async function restoreRecovery(session: AgentSession, isCurrent: () => boolean) {
      recoveryRecords = session.recovery ?? [];
      recoveryIds.clear();
      const restored: AgentChange[] = [];
      for (const record of recoveryRecords) {
        let proposal: AgentChange | undefined;
        if (record.state === "pending" || record.state === "preparing") {
          let candidate: AgentChange | undefined;
          try {
            candidate = await agentProposeChange(workId, record.area, record.request as AgentChangeRequest);
            const old = record.preview;
            const samePreview = candidate.kind === old.kind && candidate.path === old.path &&
              candidate.before === old.before && candidate.after === old.after &&
              (candidate.diff ?? null) === (old.diff ?? null) &&
              (candidate.target_path ?? null) === (old.target_path ?? null);
            if (record.state === "preparing") {
              if (!isCurrent()) throw new Error("会话已关闭");
              await saveRecovery(session.summary.id, recoveryRecords.map((item) => item.id === record.id
                ? { ...item, preview: candidate!, state: "pending" as const } : item));
              proposal = candidate;
            } else if (samePreview) proposal = candidate;
            else await agentDiscardChange(candidate.id);
          } catch {
            if (candidate) await agentDiscardChange(candidate.id).catch(() => undefined);
            // 保留原预览供作者检查，绝不能把校验失败的提案当作可直接应用。
          }
        }
        if (!isCurrent()) {
          if (proposal) await agentDiscardChange(proposal.id).catch(() => undefined);
          for (const item of restored) if (!item.recovery_blocked) {
            await agentDiscardChange(item.id).catch(() => undefined);
          }
          return;
        }
        proposal ??= { ...record.preview, id: `recovery:${record.id}`, recovery_blocked: true };
        recoveryIds.set(proposal.id, record.id);
        restored.push(proposal);
      }
      if (isCurrent()) set({ proposals: restored });
    }

    async function processProposal(id: string, proposal: AgentChange, isCurrent: () => boolean, apply?: (proposal: AgentChange) => Promise<void>) {
      const recoveryId = recoveryIds.get(proposal.id);
      if (!recoveryId) throw new Error("无法确认这条修改的保存状态，请重新生成。");
      if (proposal.recovery_blocked && apply) throw new Error("请先检查文件，不能直接应用这条修改。");
      if (!proposal.recovery_blocked) {
        await saveRecovery(id, recoveryRecords.map((record) =>
          record.id === recoveryId ? { ...record, state: "in_flight" as const } : record));
        if (!isCurrent()) return;
        try {
          if (apply) await apply(proposal);
          else await agentDiscardChange(proposal.id);
          if (!isCurrent()) return;
        } catch (error) {
          await agentDiscardChange(proposal.id).catch(() => undefined);
          if (isCurrent()) set({ proposals: get().proposals.map((item) =>
            item.id === proposal.id ? { ...item, recovery_blocked: true } : item) });
          throw error;
        }
      }
      try {
        await saveRecovery(id, recoveryRecords.filter((record) => record.id !== recoveryId));
      } catch (error) {
        if (!proposal.recovery_blocked) await agentDiscardChange(proposal.id).catch(() => undefined);
        if (isCurrent()) set({ proposals: get().proposals.map((item) =>
          item.id === proposal.id ? { ...item, recovery_blocked: true } : item) });
        throw error;
      }
      if (!isCurrent()) return;
      recoveryIds.delete(proposal.id);
      set({ proposals: get().proposals.filter((item) => item.id !== proposal.id) });
    }

    return {
      ...initial,
      load: async () => {
        const { summary, session } = get();
        if (!summary || session) return;
        await perform(async (isCurrent) => {
          const session = await agentLoadSession(workId, area, summary.id);
          if (isCurrent()) {
            if (session.recovery?.length) await restoreRecovery(session, isCurrent);
            if (isCurrent()) {
              setSession(get().session ?? session);
              const lastPlan = session.latest_plan ?? extractLatestPlan(session.messages);
              const plan = lastPlan?.steps.some((step) => step.status === "pending" || step.status === "in_progress")
                ? { ...(lastPlan.title ? { title: lastPlan.title } : {}), steps: lastPlan.steps }
                : null;
              const unanswered = session.has_unanswered_user ??
                (session.messages.findLast((message) => message.role !== "notice")?.role === "user");
              set({ plan, canContinue: !!unanswered || !!plan });
            }
          }
        }, t.historyFailed);
      },
      refreshDecisions: async () => {
        const session = get().session;
        if (!session || get().busy) return;
        await perform(async (isCurrent) => {
          const updated = await agentLoadSession(workId, area, session.summary.id);
          if (isCurrent()) setSession(updated);
        }, t.decisionsSaveFailed);
      },
      saveDecision: async (content, decisionId) => {
        const session = get().session;
        if (!session || get().busy || !content.trim()) return false;
        let saved = false;
        await perform(async (isCurrent) => {
          const updated = await agentUpdateSession(workId, area, session.summary.id, {
            action: "save_decision", id: decisionId ?? null, content: content.trim(),
          });
          if (isCurrent()) { setSession(updated); saved = true; }
        }, t.decisionsSaveFailed);
        return saved;
      },
      removeDecision: async (decisionId) => {
        const session = get().session;
        if (!session || get().busy) return;
        await perform(async (isCurrent) => {
          const updated = await agentUpdateSession(workId, area, session.summary.id, { action: "remove_decision", id: decisionId });
          if (isCurrent()) setSession(updated);
        }, t.decisionsSaveFailed);
      },
      loadOlder: async () => {
        const currentSession = get().session;
        const currentOldest = currentSession?.oldest_seq ?? 0;
        if (
          !currentSession ||
          !currentSession.has_more ||
          currentOldest === 0 ||
          get().busy ||
          get().loadingOlder
        ) {
          return;
        }
        const requestGeneration = generation;
        const sessionId = currentSession.summary.id;
        set({ loadingOlder: true, error: "" });
        try {
          const page = await agentLoadSessionMessages(workId, area, sessionId, currentOldest);
          const latest = get().session;
          if (
            requestGeneration !== generation ||
            !latest ||
            latest.summary.id !== sessionId ||
            (latest.oldest_seq ?? 0) !== currentOldest
          ) {
            return;
          }
          set({
            session: {
              ...latest,
              messages: [...page.messages, ...latest.messages],
              round_usage: { ...page.round_usage, ...latest.round_usage },
              total_messages: Math.max(
                latest.total_messages ?? latest.messages.length,
                page.total_messages,
              ),
              oldest_seq: page.oldest_seq,
              has_more: page.has_more,
            },
          });
        } catch (err) {
          if (requestGeneration === generation) {
            set({ error: err instanceof Error ? err.message : t.historyFailed });
          }
        } finally {
          if (requestGeneration === generation) {
            set({ loadingOlder: false });
          }
        }
      },
      setDraft: (draft) => set({ draft }),
      setModelChoice: (providerId, model) => set({ modelChoice: { providerId, model } }),
      setEffortChoice: (effortChoice) => set({ effortChoice }),
      setPermission: (livePermission) => {
        permissionTouched = true;
        saveMode(livePermission, get().summary?.id);
        set({ livePermission, queue: get().queue.map((item) => get().processing.includes(item) ? item : ({ ...item, permission: livePermission })) });
      },
      resumeQueue: () => { set({ queuePaused: false }); drain(); },
      promoteQueued: (item) => {
        const s = get();
        const current = s.queue.find(p => p.id === item.id);
        if (!current || !s.running || !s.steerable || s.compacting || s.pendingModel || s.queuePaused ||
          current.mode !== "queue" || s.processing.includes(current)) return;
        set({ queue: s.queue.map(p => p === current ? {...p, mode: "steer" as const} : p) });
        interruptForSteering();
      },
      removeQueued: (item) => {
        if (!get().processing.some(p => p.id === item.id)) set({ queue: get().queue.filter(p => p.id !== item.id) });
      },
      stop: () => {
        set({ queuePaused: true });
        activeController?.abort();
        get().approvalRequest?.decide(false);
        get().userQuestion?.respond({ answered: false, skipped: true });
      },
      options: async (model, effort, provider) => {
        const { session, running, pendingModel } = get();
        const route = provider ?? pendingModel?.provider;
        if (running) {
          if (route) set({ pendingModel: { model, effort, provider: route } });
          else set({ pendingEffort: effort });
          return;
        }
        if (!session) return;
        const current = session.preferences;
        if (current.native_effort && current.model === model && current.effort === effort &&
          (!provider || (provider.id === (current.provider_id ?? "legacy") && provider.endpoint === current.endpoint))) return;
        await perform((isCurrent) =>
          saveOptions(session.summary.id, model, effort, provider, isCurrent), t.historyFailed);
      },
      confirmOrganization: async (count, apply) => {
        const { session, organization, busy } = get();
        if (!session || !organization || busy || area !== "preference" || count < 1) return;
        await perform(async (isCurrent) => {
          await apply();
          if (!isCurrent()) return;
          set({ organization: null });
          const updated = await append(session.summary.id, [
            { role: "notice", content: t.organize.done(count) },
          ]);
          if (isCurrent()) setSession(updated, true);
        }, t.applyFailed);
      },
      compact: async (preferences) => {
        const session = get().session;
        if (!session || get().busy || get().compacting) {
          if (!session) set({ error: t.contextWindow.nothingToCompact });
          return false;
        }
        const id = session.summary.id;
        let compacted = false;
        await perform(async (isCurrent) => {
          const controller = new AbortController();
          activeController = controller;
          set({ compacting: true, running: true });
          try {
            const settings =
              typeof getAgentSettings === "function"
                ? await getAgentSettings().catch(() => [])
                : [];
            const provider =
              settings.find((item) => item.settings.id === (preferences.provider_id ?? "legacy")) ??
              settings.find((item) => item.endpoint === preferences.endpoint);
            const messages = await loadModelHistory(workId, area, session, controller.signal);
            if (!isCurrent() || controller.signal.aborted) return;
            const scoped = {...preferences, onUsage:(receipt:UsageReceipt)=>acceptReceipt(id,receipt),usage_scope:{work_id:workId,area,session_id:id,
              through_seq: Math.max(0,(session.total_messages ?? messages.length)-1)}};
            const activeAdvanced = effectiveModelAdvanced(provider?.settings, preferences.model);
            const notice = await compactConversation({
              messages,
              preferences: scoped,
              keepRecentTurns: 2,
              contextWindowTokens: activeAdvanced.context_window_tokens ?? null,
              maxOutputTokens: activeAdvanced.max_output_tokens ?? null,
              mode: "manual",
              signal: controller.signal,
            });
            if (!isCurrent() || controller.signal.aborted) return;
            const updated = await append(id, [notice]);
            if (isCurrent()) {
              setSession(updated, true);
              set({
                telemetry: {
                  ...get().telemetry,
                  lastPromptTokens: null,
                  lastCompletionTokens: null,
                },
              });
              compacted = true;
            }
          } catch (err) {
            if (!controller.signal.aborted) throw err;
          } finally {
            if (activeController === controller) activeController = null;
            if (isCurrent()) set({ compacting: false, running: false });
          }
        }, t.contextWindow.compactFailed);
        return compacted;
      },
      send: async (
        text,
        activePath,
        preferences,
        permission,
        apply,
        onNavigate,
        requestedAttachments = [],
        mode,
        queued,
        directedTask,
      ) => {
        if (mode && mode !== "resume" && get().running && !get().compacting && text.trim()) {
          const submitMode = mode === "steer" && !get().steerable ? "queue" : mode;
          const item: FollowUp = {
            id: crypto.randomUUID(), mode: submitMode, text, activePath, preferences, permission, apply, onNavigate,
            context: getEditorContextSnapshot(), attachments: requestedAttachments,
            ...(directedTask ? { directedTask } : {}),
          };
          set({ queue: [...get().queue, item], draft: "",
            attachments: get().attachments.filter((attachment) => !requestedAttachments.includes(attachment)) });
          if (submitMode === "steer") {
            interruptForSteering();
          }
          return true;
        }
        if (get().busy || get().userQuestion || get().proposals.length) return false;
        const command = parseSlashCommand(text, [], area);
        if (command?.kind === "builtin" && command.command === "compact") {
          const compacted = await get().compact(preferences);
          if (compacted && get().draft === text) set({ draft: "" });
          return compacted;
        }
        const { session: previous, summary, canContinue, plan: priorPlan } = get();
        if (!text.trim() || (summary && !previous)) return false;
        if (
          previous &&
          (previous.preferences.endpoint !== preferences.endpoint ||
            (previous.preferences.provider_id ?? "legacy") !==
              (preferences.provider_id ?? "legacy"))
        ) {
          set({ error: t.endpointChanged,
            ...(queued ? { queue: [queued, ...get().queue], queuePaused: true } : {}),
          });
          return false;
        }
        const context = queued?.context ?? getEditorContextSnapshot();
        const editorContext =
          activePath && context.active_path === activePath
            ? context
            : {
                ...context,
                active_path: null,
                dirty: false,
                selection_text: null,
                selection_start_line: null,
                selection_end_line: null,
                surrounding_context: null,
              };
        let messageSaved = false;
        await perform(async (isCurrent) => {
          const controller = new AbortController();
          activeController = controller;
          const startDraft = get().draft;
          set({
            running: true,
            steerable: command?.kind !== "builtin",
            plan: mode === "resume" ? priorPlan : null,
            queuePaused: get().queuePaused && get().queue.length > 0,
            livePermission: permission,
            canContinue: false,
            pendingTitle: text.trim().slice(0, 60),
            ...(queued ? {} : {
              draft: "",
              attachments: get().attachments.filter((item) => !requestedAttachments.includes(item)),
            }),
          });
          interrupt = new AbortController();
          onActivity();
          const onInference = (event: InferenceEvent) => {
            if (isCurrent()) set({ telemetry: updateInference(get().telemetry, event) });
          };
          const onMetrics = (metrics: StepMetrics, visibleText: string) => {
            if (isCurrent() && !controller.signal.aborted) {
              const next=recordStepMetrics(get().telemetry, metrics, visibleText);
              const ledger=get().session?.usage;
              set({ telemetry: ledger ? restoreUsage(next, ledger) : next });
            }
          };
          let id = previous?.summary.id;
          try {
            const allSettings =
              typeof getAgentSettings === "function"
                ? await getAgentSettings().catch(() => [])
                : [];
            const providerId = preferences.provider_id ?? "legacy";
            const activeStatus =
              allSettings.find((item) => item.settings.id === providerId) ??
              allSettings.find((item) => item.endpoint === preferences.endpoint);
            const activeAdvanced = effectiveModelAdvanced(activeStatus?.settings, preferences.model);
            if (!isCurrent() || controller.signal.aborted) return;
            const organize = command?.kind === "builtin" && command.command === "organize" ? command : null;
            const attachments = organize ? [] : requestedAttachments;
            if (
              attachments.some((item) => item.kind === "image") &&
              !(activeAdvanced?.supports_vision ?? false)
            ) {
              throw new Error(t.visionRequired);
            }
            const enrichedAttachments = attachments.length
              ? await enrichAttachmentExcerpts(workId, attachments)
              : [];
            if (!isCurrent() || controller.signal.aborted) return;
            const session = previous ?? (await agentCreateSession(workId, area, preferences));
            if (!isCurrent()) return;
            id = session.summary.id;
            saveMode(get().livePermission ?? permission, id, false);
            setSession(session, true);
            if (controller.signal.aborted) return;
            const prior = organize ? [] : await loadModelHistory(workId, area, session, controller.signal);
            if (!isCurrent() || controller.signal.aborted) return;
            const request: AgentMessage = {
              role: "user",
              content: text.trim(),
              ...(enrichedAttachments.length ? { attachments: enrichedAttachments } : {}),
            };
            const saved = await append(id, [request], mode === "resume");
            if (!isCurrent()) return;
            messageSaved = true;
            setSession(saved, true);
            if (controller.signal.aborted) return;
            // Retain the persisted route but send the effective effort resolved by the composer.
            const requestPreferences = {
              ...saved.preferences, effort: preferences.effort,
              onUsage:(receipt:UsageReceipt)=>acceptReceipt(session.summary.id,receipt),
              usage_scope: {work_id: workId, area, session_id: id,
                through_seq: Math.max(0, (saved.total_messages ?? saved.messages.length) - 1)},
            };
            if (organize) {
              set({ organization: null });
              try {
                const result = await suggestOrganization(workId, organize.remainder, requestPreferences, controller.signal, {
                  contextWindow: activeAdvanced?.context_window_tokens,
                  maxOutput: activeAdvanced?.max_output_tokens,
                  onInference,
                  onMetrics,
                  onProgress: (streaming) => {
                    if (isCurrent() && !controller.signal.aborted) set({ streaming });
                  },
                });
                if (isCurrent() && !controller.signal.aborted) {
                  set({
                    organization: result.plan,
                    streaming: "",
                    progress: [{ role: "assistant", content: result.text }],
                  });
                }
              } catch (error) {
                if (!controller.signal.aborted) throw error;
                if (isCurrent()) set({ progress: [{ role: "notice", content: t.stopped }] });
              }
              return;
            }
            const history = await resolveChatImages(
              workId,
              buildCompactedHistoryPayload([...prior, request]),
              activeAdvanced?.supports_vision === false ? { maxImageTurns: 0 } : undefined,
            );
            if (!isCurrent() || controller.signal.aborted) return;
            const skillTree =
              typeof skillTreeGet === "function"
                ? await skillTreeGet(workId).catch(() => null)
                : null;
            if (!isCurrent() || controller.signal.aborted) return;
            let modelContext: unknown[] | undefined;
            let finalReasoning: string | undefined;
            let skipPlanNotice = false;
            const completedAutoChanges = new Set<string>();
            const activeDirected = directedTask ?? queued?.directedTask;
            const reply = await runHarness({
              directedTask: activeDirected
                ? { id: activeDirected.id, text: activeDirected.text }
                : undefined,
              sessionId: saved.summary.id,
              workId,
              area,
              permission,
              getPermission: () => get().livePermission ?? permission,
              getEffort: () => get().pendingEffort ?? requestPreferences.effort,
              steering: {
                signal: () => interrupt.signal,
                take: async () => {
                  interrupt = new AbortController();
                  const pending = get().queue.filter((item) => item.mode === "steer");
                  if (!pending.length) return [];
                  set({ processing: pending, streaming: "", streamingReasoning: "" });
                  const updates: AgentMessage[] = [];
                  for (const item of pending) {
                    if (item.attachments.some((a) => a.kind === "image") && !activeAdvanced?.supports_vision) {
                      throw new Error(t.visionRequired);
                    }
                    const enriched = await enrichAttachmentExcerpts(workId, item.attachments);
                    updates.push({ role: "user", content: item.text.trim(), ...(enriched.length ? { attachments: enriched } : {}) });
                  }
                  const payload = await resolveChatImages(workId, buildCompactedHistoryPayload(updates));
                  if (!isCurrent() || controller.signal.aborted) return [];
                  const updated = await append(id!, [...get().progress, ...updates], true);
                  if (!isCurrent()) return [];
                  setSession(updated, true);
                  set({ progress: [], processing: [], queue: get().queue.filter((item) => !pending.includes(item)) });
                  return payload;
                },
              },
              preferences: requestPreferences,
              history,
              activePath,
              editorContext,
              skillTree,
              currentPlan: get().plan,
              workDecisions: saved.decisions ?? [],
              onWorkDecision: async (content) => {
                const updated = await agentUpdateSession(workId, area, id!, {
                  action: "save_decision", id: null, content,
                });
                if (isCurrent()) setSession(updated, true);
              },
              allowShell: usePreferences.getState().prefs.shell,
              contextWindowTokens: activeAdvanced?.context_window_tokens ?? null,
              maxOutputTokens: activeAdvanced?.max_output_tokens ?? null,
              autoCompactThreshold: activeAdvanced?.auto_compact_threshold ?? null,
              isCurrent,
              signal: controller.signal,
              onApply: (proposal, approval, childSignal) => apply(proposal, approval, childSignal ?? controller.signal),
              onPlan: async (plan) => {
                const previousPlan = get().plan;
                const target = plan.title ?? t.planTitle;
                const summary = t.toolPlanSteps(plan.steps.length);
                const notice: AgentMessage = {
                  role: "notice", content: [t.tools.update_plan, target, summary].join(" · "),
                  tool_event: { tool: "update_plan", target, status: "ok", summary, shell: null }, plan,
                };
                const buffered = get().progress;
                set({ plan });
                try {
                  const updated = await append(id!, [...buffered, notice]);
                  if (isCurrent()) {
                    setSession(updated, true);
                    set({ progress: [] });
                    skipPlanNotice = true;
                  }
                } catch (error) {
                  if (isCurrent()) set({ plan: previousPlan });
                  throw error;
                }
              },
              ...(onNavigate ? { onNavigate } : {}),
              onInference,
              onMetrics,
              onCompacted: (notice) => {
                set({
                  progress: [...get().progress, notice],
                  telemetry: {
                    ...get().telemetry,
                    lastPromptTokens: null,
                    lastCompletionTokens: null,
                  },
                  streaming: "",
                  streamingReasoning: "",
                });
              },
              onStepLimitReached: () => {
                if (isCurrent()) set({ canContinue: true });
              },
              onApproval: (tool, target, fallback, operationSignal) =>
                new Promise<boolean>((resolve) => {
                  if (!isCurrent() || controller.signal.aborted || interrupt.signal.aborted) {
                    resolve(false);
                    return;
                  }
                  if (operationSignal?.aborted) { resolve(false); return; }
                  const abort = () => decide(false);
                  const decide = (allow: boolean) => {
                    operationSignal?.removeEventListener("abort", abort);
                    if (get().approvalRequest?.decide !== decide) return;
                    set({ approvalRequest: null });
                    resolve(allow);
                  };
                  set({
                    approvalRequest: { tool, target, fallback, decide },
                    streaming: "",
                    streamingReasoning: "",
                  });
                  operationSignal?.addEventListener("abort", abort, { once: true });
                }),
              onAskUser: (request) =>
                new Promise<UserQuestionAnswer>((resolve) => {
                  if (!isCurrent() || controller.signal.aborted || interrupt.signal.aborted) {
                    resolve({ answered: false, skipped: true });
                    return;
                  }
                  const respond = (answer: UserQuestionAnswer) => {
                    if (get().userQuestion?.respond !== respond) return;
                    set({ userQuestion: null });
                    resolve(answer);
                  };
                  const setDraft = (update: Partial<QuestionDraft>) => {
                    const pending = get().userQuestion;
                    if (pending?.respond !== respond) return;
                    set({ userQuestion: { ...pending, draft: { ...pending.draft, ...update } } });
                  };
                  set({
                    userQuestion: { request, respond, setDraft, draft: { selected: [], customText: "" } },
                    streaming: "",
                    streamingReasoning: "",
                  });
                }),
              onProposalIntent: async (request, targetArea, target) => {
                if (!isCurrent() || controller.signal.aborted) throw new Error(t.stopped);
                const recoveryId = crypto.randomUUID();
                const record: AgentRecoveryRecord = {
                  id: recoveryId, area: targetArea, request,
                  preview: preparingPreview(recoveryId, request, target), state: "preparing",
                };
                await saveRecovery(id!, [...recoveryRecords, record]);
                return recoveryId;
              },
              onProposalAbandoned: async (intentId) => {
                await saveRecovery(id!, recoveryRecords.filter((record) => record.id !== intentId));
              },
              onAutoApplyStart: async (intentId, proposal) => {
                if (!isCurrent() || controller.signal.aborted) throw new Error(t.stopped);
                if (!recoveryRecords.some((item) => item.id === intentId)) throw new Error("修改记录已失效。");
                await saveRecovery(id!, recoveryRecords.map((item) => item.id === intentId
                  ? { ...item, preview: proposal, state: "in_flight" as const } : item));
              },
              onAutoApplyComplete: (intentId) => {
                completedAutoChanges.add(intentId);
                return Promise.resolve();
              },
              onAutoApplyUncertain: (intentId, proposal) => {
                if (!isCurrent()) return;
                const blocked = { ...proposal, id: `recovery:${intentId}`, recovery_blocked: true };
                recoveryIds.set(blocked.id, intentId);
                set({ proposals: [...get().proposals, blocked] });
              },
              onProposal: async (proposal, request, targetArea, intentId) => {
                if (!isCurrent() || controller.signal.aborted) {
                  await agentDiscardChange(proposal.id).catch(() => undefined);
                  return;
                }
                const recoveryId = intentId ?? crypto.randomUUID();
                const record: AgentRecoveryRecord = {
                  id: recoveryId, area: targetArea, request, preview: proposal, state: "pending",
                };
                try {
                  const next = intentId
                    ? recoveryRecords.map((item) => item.id === intentId ? record : item)
                    : [...recoveryRecords, record];
                  if (intentId && !recoveryRecords.some((item) => item.id === intentId)) throw new Error("待确认修改的记录已失效。");
                  await saveRecovery(id!, next);
                } catch (error) {
                  await agentDiscardChange(proposal.id).catch(() => undefined);
                  throw error;
                }
                if (!isCurrent()) {
                  await agentDiscardChange(proposal.id).catch(() => undefined);
                  return;
                }
                recoveryIds.set(proposal.id, record.id);
                set({ proposals: [...get().proposals, proposal] });
              },
              onStepCheckpoint: async () => {
                if (!isCurrent()) return;
                const buffered = get().progress;
                if (!buffered.length) return;
                const updated = await append(id!, buffered);
                if (isCurrent()) {
                  setSession(updated, true);
                  set({ progress: [] });
                  if (completedAutoChanges.size) {
                    await saveRecovery(id!, recoveryRecords.filter((record) => !completedAutoChanges.has(record.id)));
                    completedAutoChanges.clear();
                  }
                }
              },
              onContext: (context) => {
                modelContext = context;
              },
              onText: (delta) => set({ streaming: get().streaming + delta }),
              onReasoning: (delta) =>
                set({ streamingReasoning: get().streamingReasoning + delta }),
              onStepThinking: (reasoning) =>
                set({
                  progress: [...get().progress, { role: "notice", content: t.thinking, reasoning }],
                  streamingReasoning: "",
                }),
              onFinalReasoning: (reasoning) => {
                finalReasoning = reasoning;
              },
              onTool: (activeTool, reviewing = false, activeToolTarget = null) =>
                set({ activeTool, reviewing, activeToolTarget }),
              onNotice: (content, toolEvent) =>
                (() => {
                  if (toolEvent?.tool === "update_plan" && toolEvent.status === "ok" && skipPlanNotice) {
                    skipPlanNotice = false;
                    return;
                  }
                  set({
                    progress: [
                      ...get().progress,
                      {
                        role: "notice",
                        content,
                        ...(toolEvent ? { tool_event: toolEvent } : {}),
                      },
                    ],
                    streaming: "",
                    streamingReasoning: "",
                  });
                })(),
            });
            if (reply === null && isCurrent() && !interrupt.signal.aborted) set({ queuePaused: true });
            if (reply !== null && isCurrent() && !controller.signal.aborted) {
              set({
                progress: [
                  ...get().progress,
                  {
                    role: "assistant",
                    content: reply,
                    ...(finalReasoning ? { reasoning: finalReasoning } : {}),
                    model_context: modelContext,
                  },
                ],
                streaming: "",
                streamingReasoning: "",
              });
            }
          } finally {
            try {
              const { progress } = get();
              if (isCurrent() && id && progress.length) {
                const updated = await append(id, progress);
                if (isCurrent()) {
                  setSession(updated, true);
                  set({ progress: [] });
                }
              }
              while (isCurrent() && id && (get().pendingModel || get().pendingEffort !== undefined)) {
                const { pendingModel, pendingEffort } = get();
                await saveOptions(id, pendingModel?.model ?? preferences.model,
                  pendingModel?.effort ?? pendingEffort ?? preferences.effort, pendingModel?.provider, isCurrent);
                if (isCurrent() && pendingModel === get().pendingModel && pendingEffort === get().pendingEffort) {
                  set({ pendingModel: undefined, pendingEffort: undefined });
                }
              }
            } finally {
              if (activeController === controller) activeController = null;
              if (isCurrent()) {
                const visible = new Set(recoveryIds.values());
                const uncertain = recoveryRecords.filter((record) => record.state === "in_flight" && !visible.has(record.id));
                if (uncertain.length) {
                  const blocked = uncertain.map((record) => {
                    const proposal = { ...record.preview, id: `recovery:${record.id}`, recovery_blocked: true };
                    recoveryIds.set(proposal.id, record.id);
                    return proposal;
                  });
                  set({ proposals: [...get().proposals, ...blocked] });
                }
                if (!messageSaved) {
                  set({ plan: priorPlan });
                  if (queued) set({ canContinue, queue: [queued, ...get().queue], queuePaused: true });
                  else set({ canContinue, draft: get().draft || startDraft || text,
                    attachments: [...requestedAttachments, ...get().attachments] });
                }
                set({ processing: [] });
                set({ running: false, steerable: false, pendingModel: undefined, pendingEffort: undefined, streaming: "", streamingReasoning: "" });
                onSettled();
              }
            }
          }
        }, t.requestFailed);
        return messageSaved;
      },
      decide: async (changeId, apply) => {
        const id = get().session?.summary.id;
        if (!id) return;
        const proposal = changeId ? get().proposals.find((item) => item.id === changeId) : get().proposals[0];
        if (!proposal) return;
        await perform(async (isCurrent) => {
          await processProposal(id, proposal, isCurrent, apply);
          if (!isCurrent()) return;
          const content = apply ? `${proposal.path} · ${t.applied[proposal.kind]}` : `${proposal.path} · ${t.discarded}`;
          const updated = await append(id, [{ role: "notice", content }]);
          if (isCurrent()) setSession(updated, true);
        }, t.applyFailed);
      },
      decideAll: async (apply) => {
        const id = get().session?.summary.id;
        if (!id) return;
        const targets = apply ? get().proposals.filter((item) => item.kind !== "trash" && !item.recovery_blocked) : get().proposals;
        if (!targets.length) return;
        await perform(async (isCurrent) => {
          for (const proposal of targets) {
            await processProposal(id, proposal, isCurrent, apply);
            if (!isCurrent()) return;
            const content = apply ? `${proposal.path} · ${t.applied[proposal.kind]}` : `${proposal.path} · ${t.discarded}`;
            const updated = await append(id, [{ role: "notice", content }]);
            if (isCurrent()) setSession(updated, true);
          }
        }, t.applyFailed);
      },
      reset: () => {
        generation++;
        activeController?.abort();
        activeController = null;
        get().approvalRequest?.decide(false);
        get().userQuestion?.respond({ answered: false, skipped: true });
        for (const proposal of get().proposals) {
          if (!proposal.recovery_blocked) void agentDiscardChange(proposal.id).catch(() => undefined);
        }
        recoveryIds.clear();
        recoveryRecords = [];
        permissionTouched = false;
        set({ ...initial, livePermission: readPermission(workId, area, summary?.id), error: useAgentPermissions.getState().loadError });
      },
    };
  });
}

export interface AgentConversation {
  key: number;
  store: ReturnType<typeof createAgentSessionStore>;
}

interface AgentAreaState {
  active: AgentConversation;
  history: AgentConversation[];
  initialized: boolean;
  error: string;
  refresh: () => Promise<void>;
  start: (draft?: string) => void;
  select: (conversation: AgentConversation) => void;
  manage: (conversation: AgentConversation, action: AgentSessionManagement) => Promise<boolean>;
  reset: () => void;
}

function createAgentAreaStore(workId: string, area: WorkspaceArea) {
  let nextKey = 0;
  let revision = 0;
  let refreshing = false;
  let lifetime = 0;
  let latestSummaries: AgentSessionSummary[] | null = null;

  return createStore<AgentAreaState>((set, get) => {
    function promote(conversation: AgentConversation) {
      const { history } = get();
      set({ history: [conversation, ...history.filter((item) => item !== conversation)] });
    }

    function mergeHistory() {
      if (!latestSummaries) return;
      const { history } = get();
      const byId = new Map<string, AgentConversation>();
      for (const conversation of history) {
        const { summary, running } = conversation.store.getState();
        // 创建已在数据库提交、IPC 还未返回时，先保留唯一的临时条目。
        if (!summary && running) return;
        if (summary) byId.set(summary.id, conversation);
      }
      const added = latestSummaries.flatMap((summary) => {
        const existing = byId.get(summary.id);
        if (!existing) return [createConversation(summary)];
        if (!existing.store.getState().session && !existing.store.getState().managing) {
          existing.store.setState({ summary });
        }
        return [];
      });
      if (added.length) set({ history: [...history, ...added] });
    }

    function createConversation(summary: AgentSessionSummary | null = null): AgentConversation {
      const key = nextKey++;
      const conversation = {
        key,
        store: createAgentSessionStore(
          workId,
          area,
          summary,
          () => {
            promote(conversation);
            mergeHistory();
          },
          mergeHistory,
        ),
      };
      return conversation;
    }

    function keepDraft(conversation: AgentConversation) {
      const { draft, attachments, importingAttachments } = conversation.store.getState();
      if ((draft.trim() || attachments.length || importingAttachments) && !get().history.includes(conversation)) {
        promote(conversation);
      }
    }

    return {
      active: createConversation(),
      history: [],
      initialized: false,
      error: "",
      refresh: async () => {
        if (refreshing) return;
        refreshing = true;
        const current = ++revision;
        set({ error: "" });
        try {
          const summaries = await agentListSessions(workId, area);
          if (current !== revision) return;
          latestSummaries = summaries;
          mergeHistory();
          set({ initialized: true });
        } catch (err) {
          if (current === revision) {
            set({ error: err instanceof Error ? err.message : t.historyFailed });
          }
        } finally {
          if (current === revision) refreshing = false;
        }
      },
      start: (draft = "") => {
        keepDraft(get().active);
        const active = createConversation();
        active.store.getState().setDraft(draft);
        set({ active });
      },
      select: (active) => {
        if (active.store.getState().managing) return;
        if (active !== get().active) {
          keepDraft(get().active);
          set({ active });
        }
        void active.store.getState().load();
      },
      manage: async (conversation, action) => {
        const { summary, busy, proposals, loadingOlder, importingAttachments, queue } = conversation.store.getState();
        if (!get().history.includes(conversation) || busy || loadingOlder || importingAttachments ||
            queue.length || proposals.length || (!summary && action.action !== "delete")) return false;
        const current = lifetime;
        conversation.store.setState({ busy: true, managing: true });
        set({ error: "" });
        try {
          const updated = summary ? await agentManageSession(workId, area, summary.id, action) : null;
          if (current !== lifetime) return false;
          // A list request started before the write may carry stale metadata or
          // contain the just-deleted session. Do not merge that snapshot later.
          const refreshAgain = refreshing;
          revision++;
          refreshing = false;
          if (summary && latestSummaries) {
            latestSummaries = latestSummaries.flatMap((item) =>
              item.id !== summary.id ? [item] : updated ? [updated] : []);
          }
          if (updated) {
            const { session } = conversation.store.getState();
            conversation.store.setState({ summary: updated, session: session && { ...session, summary: updated } });
            set(({ history }) => ({ history: [...history] }));
          } else {
            set(({ active, history }) => ({
              active: active === conversation ? createConversation() : active,
              history: history.filter((item) => item !== conversation),
            }));
            if (summary) removePapyrusSession(workId, summary.id);
            conversation.store.getState().reset();
          }
          if (refreshAgain) void get().refresh();
          return true;
        } catch (err) {
          if (current === lifetime) set({ error: err instanceof Error ? err.message : t.manageFailed });
          return false;
        } finally {
          if (current === lifetime) conversation.store.setState({ busy: false, managing: false });
        }
      },
      reset: () => {
        lifetime++;
        revision++;
        refreshing = false;
        latestSummaries = null;
        const { active, history } = get();
        for (const conversation of new Set([active, ...history])) {
          conversation.store.getState().reset();
        }
        set({ active: createConversation(), history: [], initialized: false, error: "" });
      },
    };
  });
}

export function createAgentWorkspace(workId: string) {
  const areas = new Map<WorkspaceArea, ReturnType<typeof createAgentAreaStore>>();
  return {
    area(area: WorkspaceArea) {
      let store = areas.get(area);
      if (!store) {
        store = createAgentAreaStore(workId, area);
        areas.set(area, store);
      }
      return store;
    },
    reset() {
      for (const store of areas.values()) store.getState().reset();
      closePapyrus(workId);
    },
  };
}
