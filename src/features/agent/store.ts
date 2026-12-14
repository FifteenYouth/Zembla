import { createStore } from "zustand/vanilla";
import { zhCN } from "../../i18n/zh-CN";
import {
  agentCreateSession,
  agentDiscardChange,
  agentListSessions,
  agentLoadSession,
  agentUpdateSession,
  type AgentChange,
  type AgentEffort,
  type AgentMessage,
  type AgentSession,
  type AgentSessionSummary,
} from "../../ipc/client";
import type { WorkspaceArea } from "../workspace/useWorkspaceFolder";
import {
  runHarness,
  type AgentPermission,
  type ApplyChange,
  type ApprovalFallback,
  type ChatMessage,
  type ToolName,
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
  proposals: Record<string, AgentChange>;
  progress: AgentMessage[];
  streaming: string;
  activeTool: ToolName | null;
  reviewing: boolean;
  approvalRequest: {
    tool: ToolName;
    target: string;
    fallback: ApprovalFallback | undefined;
    decide: (allow: boolean) => void;
  } | null;
  initialized: boolean;
  busy: boolean;
  error: string;
  initialize: () => Promise<void>;
  select: (id: string) => Promise<void>;
  start: () => void;
  stop: () => void;
  options: (model: string, effort: AgentEffort) => Promise<void>;
  send: (
    text: string,
    activePath: string | null,
    preferences: Preferences,
    permission: AgentPermission,
    apply: ApplyChange,
  ) => Promise<boolean>;
  decide: (apply?: (proposal: AgentChange) => Promise<void>) => Promise<void>;
  reset: () => void;
}

export function createAgentStore(workId: string, area: WorkspaceArea) {
  let generation = 0;
  let activeController: AbortController | null = null;
  const initial = {
    sessions: [],
    session: null,
    proposals: {},
    progress: [],
    streaming: "",
    activeTool: null,
    reviewing: false,
    approvalRequest: null,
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
      set({ busy: true, error: "", streaming: "", progress: [], activeTool: null });
      try {
        await task(isCurrent);
      } catch (err) {
        if (isCurrent()) set({ error: err instanceof Error ? err.message : fallback });
      } finally {
        if (isCurrent()) set({ busy: false, activeTool: null, reviewing: false });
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
        if (!get().busy) set({ session: null, error: "", progress: [], streaming: "" });
      },
      stop: () => {
        activeController?.abort();
        get().approvalRequest?.decide(false);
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
      send: async (text, activePath, preferences, permission, apply) => {
        const previous = get().session;
        if (!text.trim() || (previous && get().proposals[previous.summary.id])) return false;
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
          const session = previous ?? (await agentCreateSession(workId, area, preferences));
          if (!isCurrent()) return;
          setSession(session, true);
          const id = session.summary.id;
          const saved = await append(id, [{ role: "user", content: text.trim() }]);
          if (!isCurrent()) return;
          messageSaved = true;
          setSession(saved, true);
          const history: ChatMessage[] = saved.messages.flatMap(
            ({ role, content, model_context }) =>
              role === "notice" ? [] : [{ role, content, model_context }],
          );
          let modelContext: unknown[] | undefined;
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
              isCurrent,
              signal: controller.signal,
              onApply: apply,
              onApproval: (tool, target, fallback) =>
                new Promise<boolean>((resolve) => {
                  const decide = (allow: boolean) => {
                    if (get().approvalRequest?.decide !== decide) return;
                    set({ approvalRequest: null });
                    resolve(allow);
                  };
                  set({ approvalRequest: { tool, target, fallback, decide }, streaming: "" });
                }),
              onProposal: (proposal) => set({ proposals: { ...get().proposals, [id]: proposal } }),
              onContext: (context) => {
                modelContext = context;
              },
              onText: (delta) => set({ streaming: get().streaming + delta }),
              onTool: (activeTool, reviewing = false) => set({ activeTool, reviewing }),
              onNotice: (content) =>
                set({ progress: [...get().progress, { role: "notice", content }], streaming: "" }),
            });
            if (reply !== null && isCurrent()) {
              set({
                progress: [
                  ...get().progress,
                  { role: "assistant", content: reply, model_context: modelContext },
                ],
                streaming: "",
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
      decide: async (apply) => {
        const id = get().session?.summary.id;
        if (!id) return;
        const proposal = get().proposals[id];
        if (!proposal) return;
        await perform(async (isCurrent) => {
          if (apply) await apply(proposal);
          else await agentDiscardChange(proposal.id);
          if (!isCurrent()) return;
          const proposals = { ...get().proposals };
          delete proposals[id];
          set({ proposals });
          const content = apply ? t.applied[proposal.kind] : t.discarded;
          set({ progress: [{ role: "notice", content }] });
          const updated = await append(id, [{ role: "notice", content }]);
          if (isCurrent()) {
            setSession(updated, true);
            set({ progress: [] });
          }
        }, t.applyFailed);
      },
      reset: () => {
        generation++;
        activeController?.abort();
        activeController = null;
        get().approvalRequest?.decide(false);
        for (const proposal of Object.values(get().proposals)) {
          void agentDiscardChange(proposal.id).catch(() => undefined);
        }
        set(initial);
      },
    };
  });
}
