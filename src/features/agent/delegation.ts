import { zhCN } from "../../i18n/zh-CN";
import { type AgentChangeRequest, type AgentSession } from "../../ipc/client";
import type { WorkspaceArea } from "../workspace/useWorkspaceFolder";
import { delegationTurn, openPapyrus, roster, type ChildKind, type WorkerRun } from "./papyrus";
import {
  runGuideSubagent,
  runResearchSubagent,
  type GuideDocumentMap,
  type GuideSubagentBranch,
  type WorkerHooks,
} from "./subagent";
import { toolArgs, toolsForArea, type ToolName } from "./tools/registry";

const tp = zhCN.agent.papyrus;

function formatReadToolTarget(tool: ToolName, args: unknown): string {
  if (!args || typeof args !== "object") return zhCN.agent.tools[tool];
  const record = args as Record<string, unknown>;
  const str = (key: string) => (typeof record[key] === "string" && record[key] ? record[key] : undefined);
  const num = (key: string) => (typeof record[key] === "number" ? record[key] : undefined);
  const path = str("path");
  if (path) {
    return tp.toolReadLines(path, num("start_line"), num("end_line"));
  }
  const query = str("query");
  if (query) {
    return tp.toolSearch(query, str("directory"));
  }
  const directory = str("directory");
  if (directory) {
    return tp.toolDirectory(directory, str("pattern"));
  }
  return str("target") ?? str("branch") ?? str("shelf") ?? str("command") ?? zhCN.agent.tools[tool];
}

type Options = {
  workId: string;
  area: WorkspaceArea;
  session: string;
  signal: () => AbortSignal | undefined;
  preferences: () => AgentSession["preferences"];
  windowTokens: number;
  role: string;
  guideName: string;
  isCurrent: () => boolean;
  authorize: (
    tool: ToolName,
    target: string,
    args: unknown,
    scope: WorkspaceArea,
    signal: AbortSignal,
  ) => Promise<void>;
  propose: (
    scope: WorkspaceArea,
    tool: ToolName,
    req: AgentChangeRequest,
    docs: GuideDocumentMap,
    signal: AbortSignal,
  ) => Promise<unknown>;
  progress: (kind: ChildKind, step: number, max: number, tool: ToolName) => void;
};

export function makeDelegation(opt: Options) {
  const turn = delegationTurn(opt.workId, { area: opt.area, session: opt.session }, opt.signal);
  const allowed = new Set(toolsForArea(opt.area).map((t) => t.function.name));
  // One approval card and one recovery-record writer per parent Session. Only
  // serialize tool approvals/writes, never an entire model request or child tree.
  let tail: Promise<unknown> = Promise.resolve();
  function serial<T>(signal: AbortSignal, fn: () => Promise<T>): Promise<T> {
    const next = tail
      .catch(() => {})
      .then(() => {
        signal.throwIfAborted();
        if (!opt.isCurrent()) throw new Error(tp.errSessionClosed);
        return fn();
      });
    tail = next;
    return next;
  }
  type Task = {
    name: string;
    task: string;
    max_steps?: number | undefined;
    agent_id?: string | undefined;
  };
  type Extra = {
    focus?: string[] | undefined;
    branch?: GuideSubagentBranch | undefined;
    direct?: boolean;
  };
  async function one(parent: WorkerRun | null, kind: ChildKind, job: Task, extra: Extra = {}) {
    const { agent_id, value } = await turn.run(
      {
        parent,
        kind,
        name: job.name,
        task: job.task,
        maxSteps: job.max_steps ?? 6,
        existing: job.agent_id,
        direct: extra.direct,
      },
      async (run) => {
        const scope: WorkspaceArea = kind === "guide" ? "guide" : opt.area;
        const propose = (tool: ToolName, req: AgentChangeRequest, docs: GuideDocumentMap) =>
          serial(run.signal, () => opt.propose(scope, tool, req, docs, run.signal)) as Promise<
            Record<string, unknown> | undefined
          >;
        const worker: WorkerHooks = {
          run,
          delegate: (args) => batch(run, kind, args),
          ...(kind === "domain"
            ? {
                domain: {
                  role: opt.role,
                  allowed,
                  propose,
                  authorizeRead: (tool, args) =>
                    serial(run.signal, () =>
                      opt.authorize(tool, formatReadToolTarget(tool, args), args, scope, run.signal),
                    ),
                },
              }
            : {}),
        };
        const common = {
          workId: opt.workId,
          preferences: opt.preferences(),
          windowTokens: opt.windowTokens,
          maxSteps: job.max_steps,
          signal: run.signal,
          worker,
          onProgress: (step: number, max: number, tool: ToolName) =>
            opt.progress(kind, step, max, tool),
        };
        return kind === "guide"
          ? runGuideSubagent({
              ...common,
              callerArea: opt.area,
              instruction: job.task,
              targetBranch: extra.branch,
              isCurrent: () => opt.isCurrent() && !run.signal.aborted,
              proposeGuideChange: propose,
            })
          : runResearchSubagent({
              ...common,
              area: opt.area,
              goal: job.task,
              focusPaths: extra.focus,
            });
      },
      (result) => ("findings" in result ? result.findings : result.summary),
      (result) => result.limited === true,
    );
    return { agent_id, ...value };
  }
  async function batch(parent: WorkerRun | null, kind: ChildKind, args: unknown) {
    const { tasks } = toolArgs.delegate_agents.parse(args);
    if (parent) {
      if (!parent.canDelegate()) throw new Error(tp.errDelegateLimit);
      await serial(parent.signal, () =>
        opt.authorize(
          "delegate_agents",
          tasks.map((t) => `${t.name}: ${t.task}`).join("；"),
          { tasks },
          kind === "guide" ? "guide" : opt.area,
          parent.signal,
        ),
      );
    }
    // Promise.allSettled, not a fail-fast aggregate that leaves siblings detached.
    const results = await Promise.allSettled(tasks.map((task) => one(parent, kind, task)));
    return {
      agents: results.map((r, i) => {
        if (r.status === "rejected")
          return { name: tasks[i]?.name, error: String(r.reason).slice(0, 300) };
        const v = r.value;
        const text = "findings" in v ? v.findings : v.summary;
        // Keep every sibling's identity/result even when one returns a very long report.
        // The complete child-tool reply must fit the parent's 24 KiB context budget.
        const summary = text.length <= 850 ? text : text.slice(0, 849) + "…";
        return {
          agent_id: v.agent_id,
          name: tasks[i]?.name,
          steps_used: v.steps_used,
          status: v.limited ? "step_limit" : "completed",
          summary,
          ...("changes" in v
            ? {
                changes: v.changes
                  .slice(0, 3)
                  .map((c) => ({ path: c.path.slice(0, 100), status: c.status })),
                change_count: v.changes.length,
              }
            : {
                sources: v.files_read.slice(0, 3).map((p) => p.slice(0, 100)),
                source_count: v.files_read.length,
              }),
        };
      }),
    };
  }
  return {
    async direct(id: string, task: string) {
      await openPapyrus(opt.workId);
      const n = roster(opt.workId).find(
        (n) =>
          n.id === id &&
          n.session === opt.session &&
          n.area === (opt.area === "material" ? "entry" : opt.area),
      );
      if (!n || !task.trim() || task.length > 1200) throw new Error(tp.errInvalidDirectTask);
      const signal = opt.signal() ?? new AbortController().signal;
      await opt.authorize(
        n.kind === "guide"
          ? "delegate_guide"
          : n.kind === "research"
            ? "delegate_research"
            : "delegate_agents",
        `${n.name}: ${task}`,
        { task, agent_id: id },
        opt.area,
        signal,
      );
      const result = await one(
        null,
        n.kind,
        { name: n.name, task, agent_id: id },
        { direct: true },
      );
      return "findings" in result ? result.findings : result.summary;
    },
    batch: (args: unknown) => batch(null, opt.area === "guide" ? "guide" : "domain", args),
    research: (goal: string, focus?: string[], max_steps?: number) =>
      one(null, "research", { name: goal.slice(0, 60), task: goal, max_steps }, { focus }),
    guide: (instruction: string, branch?: GuideSubagentBranch, max_steps?: number) =>
      one(null, "guide", { name: opt.guideName, task: instruction, max_steps }, { branch }),
  };
}
