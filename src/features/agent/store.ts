import { usePreferences } from "../settings/store";
import { createStore } from "zustand/vanilla";
import { zhCN } from "../../i18n/zh-CN";
import {
  agentCreateSession,
  agentDiscardChange,
  agentListSessions,
  agentLoadSession,
  agentUpdateSession,
  getAgentSettings,
  skillTreeGet,
  type AgentChange,
  type AgentEffort,
  type AgentMessage,
  type AgentSession,
  type AgentSessionSummary,
} from "../../ipc/client";
import type { WorkspaceArea } from "../workspace/useWorkspaceFolder";
import { compactConversation } from "./compaction";
import {
  buildCompactedHistoryPayload,
  emptyTelemetry,
  recordStepMetrics,
  type SessionTelemetry,
} from "./context";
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
export const agentSettingsChanged = "zembla-agent-settings-changed";
export const providerModels = {
  deep_seek: ["deepseek-flash", "deepseek-v4-pro"],
  open_ai: ["gpt-5.4-mini", "gpt-5.4"],
  compatible: [],
} as const;
type Preferences = AgentSession["preferences"];

interface AgentState {
  sessions: AgentSessionSummary[];
  session: AgentSession | null;
  proposals: Record<string, AgentChange[]>;
  plans: Record<string, AgentPlan>;
  telemetry: Record<string, SessionTelemetry>;
  progress: AgentMessage[];
  streaming: string;
  streamingReasoning: string;
  activeTool: ToolName | null;
  activeToolTarget: string | null;
  reviewing: boolean;
  compacting: boolean;
  approvalRequest: {
    tool: ToolName;
    target: string;
    fallback: ApprovalFallback | undefined;
    decide: (allow: boolean) => void;
  } | null;
  userQuestion: {
    request: UserQuestionRequest;
    respond: (answer: UserQuestionAnswer) => void;
  } | null;
  initialized: boolean;
  busy: boolean;
  error: string;
  initialize: () => Promise<void>;
  select: (id: string) => Promise<void>;
  start: () => void;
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
  ) => Promise<boolean>;
  decide: (changeId?: string, apply?: (proposal: AgentChange) => Promise<void>) => Promise<void>;
  decideAll: (apply?: (proposal: AgentChange) => Promise<void>) => Promise<void>;
  reset: () => void;
}

export function createAgentStore(workId: string, area: WorkspaceArea) {
  let generation = 0;
  let activeController: AbortController | null = null;
  const initial = {
    sessions: [],
    session: null,
    proposals: {} as Record<string, AgentChange[]>,
    plans: {} as Record<string, AgentPlan>,
    telemetry: {} as Record<string, SessionTelemetry>,
    progress: [],
    streaming: "",
    streamingReasoning: "",
    activeTool: null,
    activeToolTarget: null,
    reviewing: false,
    compacting: false,
    approvalRequest: null,
    userQuestion: null,
    initialized: false,
    busy: false,
    error: "",
  };
  return createStore<AgentState>((set, get) => {
    const setSession = (session: AgentSession, moveToFront = false) => {
      const sessions = get().sessions;
      set({
        session,
        sessions: moveToFront
          ? [session.summary, ...sessions.filter(({ id }) => id !== session.summary.id)]
          : sessions.map((item) => (item.id === session.summary.id ? session.summary : item)),
      });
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
    const append = (id: string, messages: AgentMessage[]) =>
      agentUpdateSession(workId, area, id, { action: "append", messages });

    return {
      ...initial,
      initialize: async () => {
        if (get().initialized) return;
        await perform(async (isCurrent) => {
          const sessions = await agentListSessions(workId, area);
          if (isCurrent()) set({ sessions, initialized: true });
        }, t.historyFailed);
      },
      select: async (id) => {
        if (get().session?.summary.id === id) return;
        await perform(async (isCurrent) => {
          const session = await agentLoadSession(workId, area, id);
          if (isCurrent()) setSession(session);
        }, t.historyFailed);
      },
      start: () => {
        if (!get().busy) {
          set({ session: null, error: "", progress: [], streaming: "", streamingReasoning: "" });
        }
      },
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
        set({ compacting: true });
        try {
          await perform(async (isCurrent) => {
            const controller = new AbortController();
            activeController = controller;
            try {
              const notice = await compactConversation({
                messages: session.messages,
                preferences,
                keepRecentTurns: 2,
                mode: "manual",
                signal: controller.signal,
              });
              if (!isCurrent()) return;
              const updated = await append(id, [notice]);
              if (isCurrent()) {
                setSession(updated, true);
                compacted = true;
              }
            } finally {
              if (activeController === controller) activeController = null;
            }
          }, t.contextWindow.compactFailed);
        } finally {
          set({ compacting: false });
        }
        return compacted;
      },
      send: async (text, activePath, preferences, permission, apply, onNavigate) => {
        if (text.trim().toLowerCase() === "/compact") {
          return get().compact(preferences);
        }
        const previous = get().session;
        if (
          !text.trim() ||
          get().userQuestion ||
          (previous && (get().proposals[previous.summary.id]?.length ?? 0) > 0)
        ) {
          return false;
        }
        if (
          previous &&
          (previous.preferences.endpoint !== preferences.endpoint ||
            (previous.preferences.provider_id ?? "legacy") !==
              (preferences.provider_id ?? "legacy"))
        ) {
          set({ error: t.endpointChanged });
          return false;
        }
        let messageSaved = false;
        await perform(async (isCurrent) => {
          const allSettings =
            typeof getAgentSettings === "function"
              ? await getAgentSettings().catch(() => [])
              : [];
          const activeAdvanced = allSettings.find(
            (item) =>
              item.settings.id === (preferences.provider_id ?? "legacy") ||
              item.endpoint === preferences.endpoint,
          )?.settings.advanced;
          const session = previous ?? (await agentCreateSession(workId, area, preferences));
          if (!isCurrent()) return;
          setSession(session, true);
          const id = session.summary.id;
          const saved = await append(id, [{ role: "user", content: text.trim() }]);
          if (!isCurrent()) return;
          messageSaved = true;
          setSession(saved, true);
          const history = buildCompactedHistoryPayload(saved.messages);
          const skillTree =
            typeof skillTreeGet === "function"
              ? await skillTreeGet(workId).catch(() => null)
              : null;
          if (!isCurrent()) return;
          let modelContext: unknown[] | undefined;
          let finalReasoning: string | undefined;
          const controller = new AbortController();
          activeController = controller;
          try {
            const reply = await runHarness({
              workId,
              area,
              permission,
              preferences: saved.preferences,
              history,
              activePath,
              skillTree,
              allowShell: usePreferences.getState().prefs.shell,
              contextWindowTokens: activeAdvanced?.context_window_tokens ?? null,
              autoCompactThreshold: activeAdvanced?.auto_compact_threshold ?? null,
              isCurrent,
              signal: controller.signal,
              onApply: apply,
              onPlan: (plan) => {
                set({ plans: { ...get().plans, [id]: plan } });
              },
              ...(onNavigate ? { onNavigate } : {}),
              onMetrics: (metrics, visibleText) => {
                const current = get().telemetry[id] ?? emptyTelemetry();
                set({
                  telemetry: {
                    ...get().telemetry,
                    [id]: recordStepMetrics(current, metrics, visibleText),
                  },
                });
              },
              onCompacted: (notice) => {
                set({ progress: [...get().progress, notice], streaming: "", streamingReasoning: "" });
              },
              onApproval: (tool, target, fallback) =>
                new Promise<boolean>((resolve) => {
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
                  const respond = (answer: UserQuestionAnswer) => {
                    if (get().userQuestion?.respond !== respond) return;
                    set({ userQuestion: null });
                    resolve(answer);
                  };
                  set({
                    userQuestion: { request, respond },
                    streaming: "",
                    streamingReasoning: "",
                  });
                }),
              onProposal: (proposal) => {
                const existing = get().proposals[id] ?? [];
                set({ proposals: { ...get().proposals, [id]: [...existing, proposal] } });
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
                set({
                  progress: [
                    ...get().progress,
                    { role: "notice", content, ...(toolEvent ? { tool_event: toolEvent } : {}) },
                  ],
                  streaming: "",
                  streamingReasoning: "",
                }),
            });
            if (reply !== null && isCurrent()) {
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
            if (activeController === controller) activeController = null;
            const { progress } = get();
            if (isCurrent() && progress.length) {
              const updated = await append(id, progress);
              if (isCurrent()) {
                setSession(updated, true);
                set({ progress: [] });
              }
            }
          }
        }, t.requestFailed);
        return messageSaved;
      },
      decide: async (changeId, apply) => {
        const id = get().session?.summary.id;
        if (!id) return;
        const list = get().proposals[id] ?? [];
        const proposal = changeId ? list.find((item) => item.id === changeId) : list[0];
        if (!proposal) return;
        await perform(async (isCurrent) => {
          if (apply) await apply(proposal);
          else await agentDiscardChange(proposal.id);
          if (!isCurrent()) return;
          const remaining = (get().proposals[id] ?? []).filter((item) => item.id !== proposal.id);
          const proposals = { ...get().proposals };
          if (remaining.length) proposals[id] = remaining;
          else delete proposals[id];
          set({ proposals });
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
        const list = get().proposals[id] ?? [];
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
              const remaining = (get().proposals[id] ?? []).filter(
                (item) => !processedIds.has(item.id),
              );
              const proposals = { ...get().proposals };
              if (remaining.length) proposals[id] = remaining;
              else delete proposals[id];
              set({ proposals });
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
        for (const proposal of Object.values(get().proposals).flat()) {
          void agentDiscardChange(proposal.id).catch(() => undefined);
        }
        set(initial);
      },
    };
  });
}
