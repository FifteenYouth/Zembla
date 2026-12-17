import { usePreferences } from "../settings/store";
import { createStore } from "zustand/vanilla";
import { zhCN } from "../../i18n/zh-CN";
import {
  agentCreateSession,
  agentDiscardChange,
  agentListSessions,
  agentLoadSession,
  agentLoadSessionMessages,
  agentUpdateSession,
  getAgentSettings,
  skillTreeGet,
  type AgentChange,
  type AgentEffort,
  type AgentMessage,
  type AgentSession,
  type AgentSessionSummary,
  type MessageAttachment,
} from "../../ipc/client";
import { getEditorContextSnapshot } from "../editor/store";
import type { WorkspaceArea } from "../workspace/useWorkspaceFolder";
import { compactConversation } from "./compaction";
import {
  buildCompactedHistoryPayload,
  emptyTelemetry,
  extractLatestPlan,
  recordStepMetrics,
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

type QuestionDraft = { selected: string[]; customText: string };
export interface PendingUserQuestion {
  request: UserQuestionRequest;
  draft: QuestionDraft;
  setDraft: (update: Partial<QuestionDraft>) => void;
  respond: (answer: UserQuestionAnswer) => void;
}

interface AgentState {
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
  busy: boolean;
  error: string;
  load: () => Promise<void>;
  loadOlder: () => Promise<void>;
  setDraft: (value: string) => void;
  setModelChoice: (providerId: string, model: string) => void;
  setEffortChoice: (effort: AgentEffort) => void;
  stop: () => void;
  options: (model: string, effort: AgentEffort) => Promise<void>;
  compact: (preferences: Preferences) => Promise<boolean>;
  send: (
    text: string,
    activePath: string | null,
    preferences: Preferences,
    permission: AgentPermission,
    apply: ApplyChange,
    onNavigate?: (path: string, line?: number) => Promise<NavigateResult>,
    attachments?: MessageAttachment[],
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
    oldest_seq: prevOldest,
    has_more: previous.has_more ?? prevOldest > 0,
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
  const initial = {
    summary,
    session: null,
    draft: "",
    attachments: [],
    attachmentError: "",
    importingAttachments: false,
    modelChoice: undefined,
    effortChoice: "default" as const,
    pendingTitle: "",
    proposals: [],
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
    busy: false,
    error: "",
  };
  return createStore<AgentState>((set, get) => {
    const setSession = (session: AgentSession, moveToFront = false) => {
      const merged = mergeUpdatedSession(get().session, session);
      const persistedPlan = extractLatestPlan(merged.messages);
      set({
        session: merged,
        summary: merged.summary,
        ...(persistedPlan ? { plan: persistedPlan } : {}),
      });
      if (moveToFront) onActivity();
    };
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
        }
      }
    }
    const append = async (id: string, messages: AgentMessage[]): Promise<AgentSession> => {
      if (messages.length <= APPEND_BATCH_SIZE) {
        return agentUpdateSession(workId, area, id, { action: "append", messages });
      }
      let latest: AgentSession | undefined;
      for (let offset = 0; offset < messages.length; offset += APPEND_BATCH_SIZE) {
        const batch = messages.slice(offset, offset + APPEND_BATCH_SIZE);
        latest = await agentUpdateSession(workId, area, id, { action: "append", messages: batch });
      }
      if (!latest) throw new Error(t.historyFailed);
      return latest;
    };

    return {
      ...initial,
      load: async () => {
        const { summary, session } = get();
        if (!summary || session) return;
        await perform(async (isCurrent) => {
          const session = await agentLoadSession(workId, area, summary.id);
          if (isCurrent()) setSession(session);
        }, t.historyFailed);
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
      stop: () => {
        activeController?.abort();
        get().approvalRequest?.decide(false);
        get().userQuestion?.respond({ answered: false, skipped: true });
      },
      options: async (model, effort) => {
        const session = get().session;
        if (
          !session ||
          (session.preferences.model === model && session.preferences.effort === effort)
        )
          return;
        await perform(async (isCurrent) => {
          const updated = await agentUpdateSession(workId, area, session.summary.id, {
            action: "options",
            model,
            effort,
          });
          if (isCurrent()) setSession(updated);
        }, t.historyFailed);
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
            const notice = await compactConversation({
              messages: session.messages,
              preferences,
              keepRecentTurns: 2,
              contextWindowTokens: provider?.settings.advanced.context_window_tokens ?? null,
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
      ) => {
        if (get().busy || get().userQuestion || get().proposals.length) return false;
        if (text.trim().toLowerCase() === "/compact") {
          const compacted = await get().compact(preferences);
          if (compacted && get().draft === text) set({ draft: "" });
          return compacted;
        }
        const { session: previous, summary } = get();
        if (!text.trim() || (summary && !previous)) return false;
        if (
          previous &&
          (previous.preferences.endpoint !== preferences.endpoint ||
            (previous.preferences.provider_id ?? "legacy") !==
              (preferences.provider_id ?? "legacy"))
        ) {
          set({ error: t.endpointChanged });
          return false;
        }
        const context = getEditorContextSnapshot();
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
            canContinue: false,
            pendingTitle: text.trim().slice(0, 60),
            draft: "",
          });
          onActivity();
          let id: string | undefined;
          try {
            const allSettings =
              typeof getAgentSettings === "function"
                ? await getAgentSettings().catch(() => [])
                : [];
            const providerId = preferences.provider_id ?? "legacy";
            const activeStatus =
              allSettings.find((item) => item.settings.id === providerId) ??
              allSettings.find((item) => item.endpoint === preferences.endpoint);
            const activeAdvanced = activeStatus?.settings.advanced;
            if (!isCurrent() || controller.signal.aborted) return;
            if (
              requestedAttachments.some((item) => item.kind === "image") &&
              !(activeAdvanced?.supports_vision ?? false)
            ) {
              throw new Error(t.visionRequired);
            }
            const enrichedAttachments = requestedAttachments.length
              ? await enrichAttachmentExcerpts(workId, requestedAttachments)
              : [];
            if (!isCurrent() || controller.signal.aborted) return;
            const session = previous ?? (await agentCreateSession(workId, area, preferences));
            if (!isCurrent()) return;
            setSession(session, true);
            if (controller.signal.aborted) return;
            id = session.summary.id;
            const saved = await append(id, [
              {
                role: "user",
                content: text.trim(),
                ...(enrichedAttachments.length ? { attachments: enrichedAttachments } : {}),
              },
            ]);
            if (!isCurrent()) return;
            messageSaved = true;
            setSession(saved, true);
            if (controller.signal.aborted) return;
            const history = await resolveChatImages(
              workId,
              buildCompactedHistoryPayload(saved.messages),
            );
            if (!isCurrent() || controller.signal.aborted) return;
            const skillTree =
              typeof skillTreeGet === "function"
                ? await skillTreeGet(workId).catch(() => null)
                : null;
            if (!isCurrent() || controller.signal.aborted) return;
            let modelContext: unknown[] | undefined;
            let finalReasoning: string | undefined;
            let latestPlanToPersist: AgentPlan | undefined;
            const reply = await runHarness({
              workId,
              area,
              permission,
              preferences: saved.preferences,
              history,
              activePath,
              editorContext,
              skillTree,
              currentPlan: get().plan,
              allowShell: usePreferences.getState().prefs.shell,
              contextWindowTokens: activeAdvanced?.context_window_tokens ?? null,
              autoCompactThreshold: activeAdvanced?.auto_compact_threshold ?? null,
              isCurrent,
              signal: controller.signal,
              onApply: (proposal, approval) => apply(proposal, approval, controller.signal),
              onPlan: (plan) => {
                latestPlanToPersist = plan;
                set({ plan });
              },
              ...(onNavigate ? { onNavigate } : {}),
              onMetrics: (metrics, visibleText) => {
                set({ telemetry: recordStepMetrics(get().telemetry, metrics, visibleText) });
              },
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
              onApproval: (tool, target, fallback) =>
                new Promise<boolean>((resolve) => {
                  if (!isCurrent() || controller.signal.aborted) {
                    resolve(false);
                    return;
                  }
                  const decide = (allow: boolean) => {
                    if (get().approvalRequest?.decide !== decide) return;
                    set({ approvalRequest: null });
                    resolve(allow);
                  };
                  set({
                    approvalRequest: { tool, target, fallback, decide },
                    streaming: "",
                    streamingReasoning: "",
                  });
                }),
              onAskUser: (request) =>
                new Promise<UserQuestionAnswer>((resolve) => {
                  if (!isCurrent() || controller.signal.aborted) {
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
              onProposal: (proposal) => {
                if (!isCurrent() || controller.signal.aborted) {
                  void agentDiscardChange(proposal.id).catch(() => undefined);
                  return;
                }
                set({ proposals: [...get().proposals, proposal] });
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
                  const plan =
                    toolEvent?.tool === "update_plan" ? latestPlanToPersist : undefined;
                  if (plan) latestPlanToPersist = undefined;
                  set({
                    progress: [
                      ...get().progress,
                      {
                        role: "notice",
                        content,
                        ...(toolEvent ? { tool_event: toolEvent } : {}),
                        ...(plan ? { plan } : {}),
                      },
                    ],
                    streaming: "",
                    streamingReasoning: "",
                  });
                })(),
            });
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
            } finally {
              if (activeController === controller) activeController = null;
              if (isCurrent()) {
                if (!messageSaved && !get().draft) set({ draft: startDraft || text });
                set({ running: false, streaming: "", streamingReasoning: "" });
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
        const list = get().proposals;
        const proposal = changeId ? list.find((item) => item.id === changeId) : list[0];
        if (!proposal) return;
        await perform(async (isCurrent) => {
          if (apply) await apply(proposal);
          else await agentDiscardChange(proposal.id);
          if (!isCurrent()) return;
          set({ proposals: get().proposals.filter((item) => item.id !== proposal.id) });
          const content = apply
            ? `${proposal.path} · ${t.applied[proposal.kind]}`
            : `${proposal.path} · ${t.discarded}`;
          set({ progress: [{ role: "notice", content }] });
          const updated = await append(id, [{ role: "notice", content }]);
          if (isCurrent()) {
            setSession(updated, true);
            set({ progress: [] });
          }
        }, t.applyFailed);
      },
      decideAll: async (apply) => {
        const id = get().session?.summary.id;
        if (!id) return;
        const list = get().proposals;
        if (!list.length) return;
        await perform(async (isCurrent) => {
          const targets = apply ? list.filter((item) => item.kind !== "trash") : list;
          if (!targets.length) return;
          const processedIds = new Set<string>();
          const notices: AgentMessage[] = [];
          try {
            for (const proposal of targets) {
              if (apply) {
                await apply(proposal);
                notices.push({
                  role: "notice",
                  content: `${proposal.path} · ${t.applied[proposal.kind]}`,
                });
              } else {
                await agentDiscardChange(proposal.id);
              }
              processedIds.add(proposal.id);
              if (!isCurrent()) return;
            }
            if (!apply) {
              notices.push({ role: "notice", content: t.discarded });
            }
          } finally {
            if (isCurrent() && processedIds.size > 0) {
              set({ proposals: get().proposals.filter((item) => !processedIds.has(item.id)) });
              if (notices.length) {
                const updated = await append(id, notices).catch(() => null);
                if (updated && isCurrent()) {
                  setSession(updated, true);
                }
              }
            }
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
          void agentDiscardChange(proposal.id).catch(() => undefined);
        }
        set(initial);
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
  reset: () => void;
}

function createAgentAreaStore(workId: string, area: WorkspaceArea) {
  let nextKey = 0;
  let revision = 0;
  let refreshing = false;
  let latestSummaries: AgentSessionSummary[] | null = null;

  return createStore<AgentAreaState>((set, get) => {
    function promote(conversation: AgentConversation) {
      const { history } = get();
      if (history[0] === conversation) return;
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
        if (!existing.store.getState().session) existing.store.setState({ summary });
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
        if (active !== get().active) {
          keepDraft(get().active);
          set({ active });
        }
        void active.store.getState().load();
      },
      reset: () => {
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
    },
  };
}
