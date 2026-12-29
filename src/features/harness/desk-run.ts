import { create } from "zustand";
import { z } from "zod";
import { zhCN } from "../../i18n/zh-CN";
import {
  agentComplete,
  agentDiscardChange,
  agentReadFile,
  harnessDecideApproval,
  harnessFinishStepAttempt,
  harnessRecordApproval,
  harnessRecordChangeSet,
  harnessStartStepAttempt,
  harnessUpdateChangeSet,
  studioSkillBody,
  type AgentChange,
  type AgentSession,
  type UsageReceipt,
} from "../../ipc/client";
import { currentManuscript, useEditorStore } from "../editor/store";
import type { AgentPermission } from "../agent/harness";
import { readPermission } from "../agent/permissions";
import { toolCallsSchema } from "../agent/tool-calls";
import {
  estimateTokens,
  runCompactionPipeline,
  type CompactionHistoryGroup,
  type CompactionLevel,
  type CompactionSummarySegment,
  type StructuredHandoff,
} from "../agent/runtime/context-engine";
import type { WorkspaceArea } from "../workspace/useWorkspaceFolder";
import { resolveEffectiveHarnessPref, useHarnessStore } from "./store";
import { buildLiveRuntimePrompt, renderAssembledSystemText } from "./runtime-prompt-adapter";
import {
  type InteractionRequest,
  type ParticipantOption,
  useInteractionStore,
} from "./interaction-state";
import {
  buildDeskToolSchemas,
  evaluateDeskToolPermission,
  executeDeskToolCall,
  isWriteDeskTool,
  resolveDeskTools,
  summarizeToolArgs,
  type DeskToolName,
  type DeskToolReceipt,
  type PendingDeskApproval,
  type PendingDeskChange,
} from "./desk-tools";

const t = zhCN.desk;
export const studioId = "@studio";
export const MAX_DELEGATION_DEPTH = 3;

export type State =
  | "ready"
  | "busy"
  | "approval"
  | "paused"
  | "waiting"
  | "failed"
  | "cancelled"
  | "done"
  | "accepted";
export type Route = AgentSession["preferences"];

export type Beat = {
  person: ParticipantOption;
  phase: "part" | "leadPlan" | "summarize";
  reads: number[];
};
export type Reply = { by: string; text: string };
export type Turn = { goal: string; replies: Reply[] };

export interface AssemblyDigest {
  assemblyId: string;
  assemblyHash: string;
  protocolRevision: string;
  segmentCount: number;
  exposedTools: string[];
  strippedForBlindRead: string[];
  estimatedInputTokens: number;
}

export interface TicketUsage {
  inputTokens: number;
  outputTokens: number;
  real: boolean;
}

export interface AbsentMemberRecord {
  name: string;
  reason: string;
}

type WireMessage =
  | { role: "system"; content: string }
  | { role: "user"; content: string }
  | {
      role: "assistant";
      content: string | null;
      tool_calls?: z.infer<typeof toolCallsSchema>;
    }
  | { role: "tool"; tool_call_id: string; content: string };

interface TurnContinuation {
  beatIndex: number;
  messages: WireMessage[];
  remainingCalls: z.infer<typeof toolCallsSchema>;
  allowedTools: DeskToolName[];
  blindRead: boolean;
  blindCutoffChapter: number | null;
  area: WorkspaceArea;
  readOnly: boolean;
}

export interface Ticket {
  revision: number;
  req: InteractionRequest;
  state: State;
  draft: string;
  turns: Turn[];
  steps: Beat[];
  output: Reply[];
  goal: string;
  material?: { text: string; hash: string | null };
  error: string;
  stream: string;
  reasoning: string;
  skill: string;
  route?: Route;
  authorDraft: string;
  applied: boolean;
  // 4A 工具、审批、变更集、预算、缺席与持久化 Run 绑定
  toolTrace: DeskToolReceipt[];
  pendingApproval: PendingDeskApproval | null;
  pendingChanges: PendingDeskChange[];
  absentMembers: AbsentMemberRecord[];
  modelCallsUsed: number;
  depth: number;
  runId?: string;
  stepId?: string;
  attemptId?: string;
  // 4B 装配清单、五级压缩与真实用量
  lastAssembly: AssemblyDigest | null;
  compactionCount: number;
  compactionLevel: CompactionLevel | null;
  handoff: StructuredHandoff | null;
  compactionSummaries: CompactionSummarySegment[];
  immutableConstraints: string[];
  usage: TicketUsage | null;
}

export interface AdvanceOptions {
  readOnly?: boolean;
  permission?: AgentPermission;
  areaForPath?: (path: string) => WorkspaceArea;
  applyChange?: (area: WorkspaceArea, change: AgentChange) => Promise<void>;
  stepTimeoutMs?: number;
}

export function stepsFor(req: InteractionRequest): Beat[] {
  const { participants: people, collaboration: mode } = req;
  const lead = people.find((p) => p.id === req.leadId) ?? people[0];
  if (
    !lead ||
    (people.length === 1) !== (mode === "single") ||
    new Set(people.map((p) => p.id)).size !== people.length ||
    (mode === "author_led" && !people.some((p) => p.kind === "author"))
  )
    throw Error(t.issue);
  if (mode === "synthesis" || mode === "lead_support") {
    const steps: Beat[] =
      mode === "lead_support" ? [{ person: lead, phase: "leadPlan", reads: [] }] : [];
    for (const person of people.filter((p) => p !== lead))
      steps.push({ person, phase: "part", reads: mode === "lead_support" ? [0] : [] });
    return [...steps, { person: lead, phase: "summarize", reads: steps.map((_, i) => i) }];
  }
  return people.map((person, i) => ({
    person,
    phase: "part",
    reads:
      mode === "relay" && i
        ? [i - 1]
        : mode === "discussion" || mode === "author_led"
          ? people.slice(0, i).map((_, j) => j)
          : [],
  }));
}

export function newTicket(req: InteractionRequest): Ticket {
  return {
    revision: 1,
    req,
    state: "ready",
    draft: req.instruction || (req.intent === "question" ? "" : t.defaults[req.intent]),
    steps: stepsFor(req),
    turns: [],
    output: [],
    goal: "",
    error: "",
    stream: "",
    reasoning: "",
    skill: req.skillId ?? "",
    authorDraft: "",
    applied: false,
    toolTrace: [],
    pendingApproval: null,
    pendingChanges: [],
    absentMembers: [],
    modelCallsUsed: 0,
    depth: 0,
    lastAssembly: null,
    compactionCount: 0,
    compactionLevel: null,
    handoff: null,
    compactionSummaries: [],
    immutableConstraints: [],
    usage: null,
  };
}

type Desk = {
  drafts: Record<string, string>;
  tickets: Record<string, Ticket>;
  current: Record<string, string>;
  open: (req: InteractionRequest) => void;
  select: (work: string, id: string) => void;
  patch: (id: string, v: Partial<Ticket>) => void;
};

export const useDesk = create<Desk>((set, get) => ({
  drafts: {},
  tickets: {},
  current: {},
  open(req) {
    if (!get().tickets[req.id])
      set((s) => ({
        tickets: { ...s.tickets, [req.id]: newTicket(req) },
        current: { ...s.current, [req.workId]: req.id },
      }));
    get().select(req.workId, req.id);
  },
  select(work, id) {
    const req = get().tickets[id]?.req;
    if (id && req?.workId !== work) return;
    set((s) => ({ current: { ...s.current, [work]: id } }));
    if (useInteractionStore.getState().mode === "editor") {
      useInteractionStore.setState({ activeRequest: req ?? null });
      return;
    }
    useInteractionStore.setState({
      activeRequest: req ?? null,
      agentFocus: {
        workId: work === studioId ? null : work,
        participantIds: req?.participantIds ?? [],
        ...(req ? { requestId: req.id } : {}),
      },
    });
  },
  patch(id, v) {
    const prev = get().tickets[id];
    if (!prev) return;
    const volatileOnly = Object.keys(v).every((k) => k === "stream" || k === "reasoning");
    const revision = volatileOnly ? prev.revision : prev.revision + 1;
    const status: InteractionRequest["status"] =
      v.state === "busy" || v.state === "approval"
        ? "started"
        : v.state === "accepted" || v.state === "done"
          ? "completed"
          : v.state === "cancelled"
            ? "cancelled"
            : prev.req.status;
    const req = { ...prev.req, status, ...(v.skill !== undefined ? { skillId: v.skill } : {}) };
    set((s) => ({ tickets: { ...s.tickets, [id]: { ...prev, ...v, revision, req } } }));
    if (useInteractionStore.getState().activeRequest?.id === id)
      useInteractionStore.setState({ activeRequest: req });
  },
}));

const active = new Map<string, AbortController>();
const continuations = new Map<string, TurnContinuation>();

export function halt(id: string, state: "paused" | "cancelled") {
  active.get(id)?.abort();
  active.delete(id);
  if (state === "cancelled") {
    continuations.delete(id);
    const job = useDesk.getState().tickets[id];
    if (job?.runId && job.stepId && job.attemptId && job.req.workId !== studioId) {
      void harnessFinishStepAttempt({
        expected_work_id: job.req.workId,
        run_id: job.runId,
        step_id: job.stepId,
        attempt_id: job.attemptId,
        outcome: "interrupted",
        artifact_kind: null,
        artifact_title: null,
        artifact_content_json: null,
        evidence_ids: [],
        idempotency_key: `interrupt:${job.attemptId}:${Date.now()}`,
      }).catch(() => {});
    }
  }
  useDesk.getState().patch(id, {
    state,
    stream: "",
    reasoning: "",
    ...(state === "cancelled" ? { pendingApproval: null } : {}),
  });
}

export function suspendBook(work: string) {
  for (const [id, item] of Object.entries(useDesk.getState().tickets))
    if (item.req.workId === work && (item.state === "busy" || item.state === "approval"))
      halt(id, "paused");
}

async function materials(req: InteractionRequest, files: string[]) {
  const { path, materialScope: scope } = req;
  if (scope === "none") return { text: "", hash: null };
  if (scope === "work") return { text: files.join("\n"), hash: null };
  if (!path || !files.includes(path)) throw Error(t.missing);
  const state = useEditorStore.getState();
  const hash = state.activePath === path && !state.dirty ? state.baseHash : null;
  if (scope === "selection") {
    if (!req.selectionText) throw Error(t.missing);
    return { text: req.selectionText, hash };
  }
  if (state.activePath === path) {
    const text = currentManuscript(path);
    if (text === null) throw Error(t.missing);
    return { text, hash };
  }
  const doc = await agentReadFile(req.workId, "manuscript", path);
  if (doc.truncated) throw Error(t.truncated);
  return { text: doc.text, hash: doc.hash };
}

function isPrivateRead(req: InteractionRequest, beat: Beat): boolean {
  return (
    beat.person.kind === "temporary" ||
    req.collaboration === "independent_review" ||
    (req.collaboration === "synthesis" && beat.phase === "part")
  );
}

export function assembleBeatContext(
  job: Ticket,
  beat: Beat,
  skillBody = "",
  opts: { readOnly?: boolean; permission?: AgentPermission } = {},
) {
  const { req } = job;
  const { studio, workOverviews, studioPrefs, bookPrefsByWork } = useHarnessStore.getState();
  const book = workOverviews[req.workId];
  if (book && book.work_id !== req.workId) throw Error(t.stale);
  const p = beat.person;
  const assignment =
    book?.assignments.find(
      (a) =>
        a.id === p.assignmentId &&
        a.assistant_id === p.assistantId &&
        a.work_role_id === p.roleId &&
        a.status === "active",
    ) ?? null;
  const role =
    book?.roles.find((r) => r.id === assignment?.work_role_id && r.status === "active") ?? null;
  const assistant =
    studio?.assistants.find((a) => a.id === p.assistantId && a.status === "active") ?? null;
  if (
    p.kind === "author" ||
    (p.kind === "assignment" && (!role || !assignment)) ||
    (p.assistantId && !assistant)
  )
    throw Error(t.missing);

  const privateRead = isPrivateRead(req, beat);
  if (
    job.skill &&
    !studio?.skills.some((s) => s.id === job.skill && s.enabled && s.owner_scope_kind === "studio")
  )
    throw Error(t.missing);

  const allowedTools = resolveDeskTools({
    workId: req.workId,
    studioId,
    req,
    person: p,
    blindRead: privateRead,
    readOnly: opts.readOnly === true,
  });

  // 合并编辑室技能与本书已启用的技能绑定（4B 多作用域技能可见范围过滤 + 版本解析）
  const activeStudioSkills = (studio?.skills ?? []).filter((s) => s.enabled);
  const boundWorkSkillIds = new Set(
    (book?.skill_bindings ?? []).filter((b) => b.enabled).map((b) => b.id),
  );
  const scopedSkills = activeStudioSkills.filter(
    (s) => s.id === job.skill || boundWorkSkillIds.has(s.id) || s.trigger_mode === "always",
  );
  const loadedSkillBodies: Record<string, string> = {};
  if (job.skill && skillBody) {
    loadedSkillBodies[job.skill] = skillBody;
  }

  // 七层记忆接入（4B）：盲读隔离时严格清空私密/跨书记忆；正常请求按身份、作品、岗位、任职、目标、话题过滤
  const studioMemories = privateRead
    ? []
    : (studio?.memories.filter(
        (m) =>
          m.status === "active" &&
          (m.scope_kind === "author" ||
            (m.scope_kind === "assistant" && m.owner_id === assistant?.id)),
      ) ?? []);

  const workMemories = privateRead
    ? []
    : (book?.memories.filter((m) => m.status === "active") ?? []);

  const bookPrefs = bookPrefsByWork[req.workId];
  const citeOriginal = resolveEffectiveHarnessPref("citeOriginal", studioPrefs, bookPrefs).value;
  const extraConstraints = [
    ...job.immutableConstraints,
    ...(citeOriginal ? ["引用正文或设定事实必须给出可核对的路径与出处，未核读内容保留未知。"] : []),
  ];

  // 失效传播：过滤掉已遗忘或已撤权记忆后方才传递交接摘要
  const forgottenOrExcludedIds = new Set([
    ...(studio?.memories ?? [])
      .filter((m) => m.status === "forgotten" || m.status === "excluded" || m.status === "superseded")
      .map((m) => `memory:${m.id}`),
    ...(book?.memories ?? [])
      .filter((m) => m.status === "forgotten" || m.status === "excluded" || m.status === "superseded")
      .map((m) => `memory:${m.id}`),
  ]);
  const cleanHandoff = job.handoff
    ? {
        ...job.handoff,
        decidedAndRejected: job.handoff.decidedAndRejected.filter(
          (line) => ![...forgottenOrExcludedIds].some((id) => line.includes(id)),
        ),
      }
    : null;

  const assembled = buildLiveRuntimePrompt({
    workId: req.workId,
    roleKind: role?.kind === "editor_in_chief" ? "editor_in_chief" : "standard",
    role,
    assignment,
    assistant,
    fallbackRoleName: p.subtitle,
    fallbackAssistantName: p.name,
    goalText: job.goal,
    taskType: req.intent,
    extraConstraints,
    blindRead: privateRead,
    blindCutoffChapter: privateRead ? 1 : null,
    studioMemories,
    workMemories,
    skills: scopedSkills,
    loadedSkillBodies,
    toolNames: allowedTools,
    approvalMode: opts.permission ?? "strict",
    handoff: cleanHandoff,
    evidencePath: req.path,
    evidenceSummary:
      job.material?.text && req.materialScope !== "none"
        ? job.material.text.slice(0, 6000)
        : null,
    evidenceVersion: job.material?.hash ?? null,
  });

  const digest: AssemblyDigest = {
    assemblyId: assembled.manifest.promptAssemblyId,
    assemblyHash: assembled.manifest.assemblyHash,
    protocolRevision: assembled.manifest.protocolRevision,
    segmentCount: assembled.segments.length,
    exposedTools: assembled.exposedTools.map((tool) => tool.name),
    strippedForBlindRead: assembled.strippedForBlindRead,
    estimatedInputTokens: assembled.manifest.budget.estimatedInput,
  };

  useHarnessStore.getState().recordLiveAssembly({
    workId: req.workId,
    roleName: role?.name ?? p.subtitle,
    assistantName: assistant?.display_name ?? p.name,
    protocolRevision: assembled.manifest.protocolRevision,
    segments: assembled.segments.map((s) => ({
      label: `${s.meta.kind} (${s.meta.sourceId})`,
      summary: `${s.estimatedTokens} tok · rev ${s.meta.sourceRevision}`,
    })),
    visibleMaterials: req.path ? [req.path] : [],
    excludedMaterials: assembled.strippedForBlindRead,
    activeTools: digest.exposedTools,
    activeMemories: [...studioMemories, ...workMemories].map((m) => `${m.scope_kind}:${m.topic}`),
    updatedAt: new Date().toISOString(),
  });

  const messages: WireMessage[] = [
    { role: "system", content: renderAssembledSystemText(assembled) + "\n" + t.context },
    {
      role: "user",
      content: JSON.stringify({
        action: t.intents[req.intent],
        request: job.goal,
        step: t[beat.phase],
        members: beat.phase === "leadPlan" ? req.participants.map((m) => m.name) : undefined,
        material: job.material?.text,
        material_path: req.path,
        material_hash: job.material?.hash,
        previous: beat.reads.map((i) => job.output[i]).filter(Boolean),
        absent_members:
          beat.phase === "summarize" && job.absentMembers.length > 0
            ? job.absentMembers
            : undefined,
        compacted_summaries:
          job.compactionSummaries.length > 0
            ? job.compactionSummaries.map((s) => s.summaryText)
            : undefined,
        history: job.turns.map((turn) => ({
          goal: turn.goal,
          replies: turn.replies.filter((_, i) => i === job.output.length || beat.reads.includes(i)),
        })),
      }),
    },
  ];

  const exposedNames = assembled.exposedTools.map((tool) => tool.name) as DeskToolName[];
  return {
    messages,
    tools: buildDeskToolSchemas(exposedNames),
    allowedTools: exposedNames,
    blindRead: privateRead,
    blindCutoffChapter: privateRead ? 1 : null,
    digest,
  };
}

export function promptFor(job: Ticket, beat: Beat, skillBody = "") {
  const ctx = assembleBeatContext(job, beat, skillBody);
  return JSON.stringify({ messages: ctx.messages, tools: ctx.tools });
}

const assistantTurnSchema = z.object({
  role: z.literal("assistant"),
  content: z.string().nullish(),
  tool_calls: toolCallsSchema.optional(),
  reasoning_content: z.string().nullish(),
});

function resolveMaxModelCalls(workId: string): number {
  const { studioPrefs, bookPrefsByWork } = useHarnessStore.getState();
  const raw = resolveEffectiveHarnessPref(
    "maxModelCalls",
    studioPrefs,
    bookPrefsByWork[workId],
  ).value;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 60;
}

function resolveMaxParallelRoles(workId: string): number {
  const { studioPrefs, bookPrefsByWork } = useHarnessStore.getState();
  const raw = resolveEffectiveHarnessPref(
    "maxParallelRoles",
    studioPrefs,
    bookPrefsByWork[workId],
  ).value;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 2;
}

async function executeSingleBeat(params: {
  id: string;
  beatIndex: number;
  beat: Beat;
  skillBody: string;
  ctrl: AbortController;
  live: () => boolean;
  opts: AdvanceOptions;
  resumeFrom?: TurnContinuation;
}): Promise<
  | { status: "completed"; text: string; usage: TicketUsage | null }
  | { status: "approval"; approval: PendingDeskApproval; continuation: TurnContinuation }
> {
  const { id, beatIndex, beat, skillBody, ctrl, live, opts, resumeFrom } = params;
  const job = () => useDesk.getState().tickets[id]!;
  const patch = (v: Partial<Ticket>) => {
    if (live()) useDesk.getState().patch(id, v);
  };

  const item = job();
  if (!item.route) throw Error(t.noModel);

  const area: WorkspaceArea =
    resumeFrom?.area ??
    (item.req.path && opts.areaForPath ? opts.areaForPath(item.req.path) : "manuscript");
  const readOnly = resumeFrom?.readOnly ?? opts.readOnly === true;
  const permission: AgentPermission =
    opts.permission ?? readPermission(item.req.workId, area, id);

  let messages: WireMessage[];
  let allowedTools: DeskToolName[];
  let blindRead: boolean;
  let blindCutoffChapter: number | null;
  let toolSchemas: ReturnType<typeof buildDeskToolSchemas>;

  if (resumeFrom) {
    messages = [...resumeFrom.messages];
    allowedTools = resumeFrom.allowedTools;
    blindRead = resumeFrom.blindRead;
    blindCutoffChapter = resumeFrom.blindCutoffChapter;
    toolSchemas = buildDeskToolSchemas(allowedTools);
  } else {
    const assembled = assembleBeatContext(item, beat, skillBody, { readOnly, permission });
    messages = assembled.messages;
    allowedTools = assembled.allowedTools;
    blindRead = assembled.blindRead;
    blindCutoffChapter = assembled.blindCutoffChapter;
    toolSchemas = assembled.tools;
    patch({ lastAssembly: assembled.digest });
  }

  const maxCalls = resolveMaxModelCalls(item.req.workId);
  let lastUsage: TicketUsage | null;

  // 若恢复时还有剩余未执行的工具调用，先跑完工具再继续问模型
  let pendingBatch = resumeFrom?.remainingCalls ? [...resumeFrom.remainingCalls] : [];

  while (live()) {
    if (pendingBatch.length > 0) {
      while (pendingBatch.length > 0 && live()) {
        const call = pendingBatch.shift()!;
        const toolName = call.function.name as DeskToolName;
        const known = allowedTools.includes(toolName);

        let parsedArgs: unknown;
        try {
          parsedArgs = call.function.arguments.trim() ? JSON.parse(call.function.arguments) : {};
        } catch {
          parsedArgs = {};
        }

        if (known) {
          const currentRoute = job().route;
          const check = await evaluateDeskToolPermission({
            permission,
            toolName,
            parsedArgs,
            goal: job().goal,
            area,
            activePath: item.req.path,
            ...(currentRoute ? { route: currentRoute } : {}),
            signal: ctrl.signal,
          });
          if (!live()) {
            throw new Error("cancelled");
          }
          if (!check.allowed) {
            let decisionId: string | undefined;
            const currentJob = job();
            if (
              currentJob.runId &&
              currentJob.stepId &&
              currentJob.attemptId &&
              currentJob.req.workId !== studioId
            ) {
              try {
                const rec = await harnessRecordApproval({
                  expected_work_id: currentJob.req.workId,
                  run_id: currentJob.runId,
                  step_id: currentJob.stepId,
                  attempt_id: currentJob.attemptId,
                  operation_id: `op_${call.id.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 24) || "tool"}`,
                  capability_id: `cap_${toolName}`,
                  target_summary: summarizeToolArgs(toolName, call.function.arguments),
                  target_revision: currentJob.material?.hash ?? "live",
                  approval_mode: permission,
                  idempotency_key: `apr:${currentJob.attemptId}:${call.id}`,
                });
                decisionId = rec.id;
              } catch {
                // 非 Tauri 或临时会话不阻塞前端审批流
              }
            }
            const approval: PendingDeskApproval = {
              toolCallId: call.id,
              toolName,
              rawArgs: call.function.arguments,
              argsSummary: summarizeToolArgs(toolName, call.function.arguments),
              risk: isWriteDeskTool(toolName) ? "workspace_write" : "read_only",
              ...(check.reviewReason ? { reviewReason: check.reviewReason } : {}),
              ...(decisionId ? { approvalDecisionId: decisionId } : {}),
            };
            const continuation: TurnContinuation = {
              beatIndex,
              messages,
              remainingCalls: [call, ...pendingBatch],
              allowedTools,
              blindRead,
              blindCutoffChapter,
              area,
              readOnly,
            };
            return { status: "approval", approval, continuation };
          }
        }

        const res = await executeDeskToolCall({
          workId: item.req.workId,
          area,
          toolCallId: call.id,
          toolName,
          rawArgs: call.function.arguments,
          allowedTools,
          blindRead,
          blindCutoffChapter,
          readOnly,
        });
        if (!live()) throw new Error("cancelled");

        let proposedChange = res.proposedChange;
        if (proposedChange) {
          const cur = job();
          if (cur.runId && cur.stepId && cur.attemptId && cur.req.workId !== studioId) {
            try {
              const cs = await harnessRecordChangeSet({
                expected_work_id: cur.req.workId,
                run_id: cur.runId,
                step_id: cur.stepId,
                attempt_id: cur.attemptId,
                target_path: proposedChange.change.path,
                operation_kind: proposedChange.change.kind,
                base_hash: cur.material?.hash ?? "live",
                patch_json: JSON.stringify({ change_id: proposedChange.change.id }),
                idempotency_key: `cs:${cur.attemptId}:${call.id}`,
              });
              proposedChange = { ...proposedChange, changeSetId: cs.id };
            } catch {
              // 忽略无 Tauri 场景
            }
          }
          // 仅完全模式或自动模式审批通过且宿主提供 applyChange 时自动落盘；严格模式永远留给作者二次确认
          if (permission !== "strict" && opts.applyChange) {
            try {
              await opts.applyChange(proposedChange.area, proposedChange.change);
              proposedChange = { ...proposedChange, status: "applied" };
              res.receipt.status = "applied";
              res.receipt.outputSummary = `已写入并创建快照：${proposedChange.change.path}`;
              if (proposedChange.changeSetId && cur.req.workId !== studioId) {
                void harnessUpdateChangeSet(
                  cur.req.workId,
                  proposedChange.changeSetId,
                  "applied",
                  null,
                ).catch(() => {});
              }
            } catch (err) {
              const errMsg = err instanceof Error ? err.message : String(err);
              proposedChange = { ...proposedChange, status: "stale", error: errMsg };
              res.receipt.status = "failed";
              res.receipt.ok = false;
              res.receipt.error = errMsg;
              res.receipt.outputSummary = errMsg;
              if (proposedChange.changeSetId && cur.req.workId !== studioId) {
                void harnessUpdateChangeSet(
                  cur.req.workId,
                  proposedChange.changeSetId,
                  "stale",
                  null,
                ).catch(() => {});
              }
            }
          }
          patch({
            pendingChanges: [...job().pendingChanges, proposedChange],
            ...(proposedChange.status === "applied" ? { applied: true } : {}),
          });
        }

        patch({ toolTrace: [...job().toolTrace, res.receipt] });
        messages.push({
          role: "tool",
          tool_call_id: call.id,
          content: res.toolMessageContent,
        });
      }
    }

    const used = job().modelCallsUsed;
    if (used >= maxCalls) {
      throw new Error(`本次委托已达到模型调用上限（${maxCalls} 次），已安全暂停。`);
    }

    patch({ modelCallsUsed: used + 1, stream: "", reasoning: "" });
    const payload = JSON.stringify({ messages, tools: toolSchemas });
    let capturedUsage: UsageReceipt | null = null;
    const activeRoute = job().route!;

    const raw = await agentComplete(
      payload,
      {
        ...activeRoute,
        onUsage: (receipt) => {
          capturedUsage = receipt;
        },
      },
      (delta) => {
        if (live()) patch({ stream: job().stream + delta });
      },
      (delta) => {
        if (live()) patch({ reasoning: job().reasoning + delta });
      },
      ctrl.signal,
    );
    if (!live()) throw new Error("cancelled");

    const parsed = assistantTurnSchema.safeParse(JSON.parse(raw));
    if (!parsed.success) throw Error(t.noText);

    const turnData = parsed.data;
    const textContent = (turnData.content ?? "").trim();

    if (capturedUsage) {
      const u = capturedUsage as UsageReceipt;
      const outTok = u.session.speed_output;
      const inTok = Math.max(0, u.session.tokens - outTok);
      lastUsage = {
        inputTokens: inTok,
        outputTokens: outTok,
        real: u.session.reported > 0 || u.session.tokens > 0,
      };
    } else {
      lastUsage = {
        inputTokens: estimateTokens(payload),
        outputTokens: estimateTokens(textContent || raw),
        real: false,
      };
    }
    patch({ usage: lastUsage });

    if (turnData.tool_calls && turnData.tool_calls.length > 0) {
      messages.push({
        role: "assistant",
        content: turnData.content ?? null,
        tool_calls: turnData.tool_calls,
      });
      pendingBatch = [...turnData.tool_calls];
      continue;
    }

    if (!textContent) throw Error(t.noText);
    return { status: "completed", text: textContent, usage: lastUsage };
  }

  throw new Error("cancelled");
}

/** 批准或拒绝当前暂停等待的工具调用，并从原位置续跑。 */
export async function decideToolApproval(
  id: string,
  approved: boolean,
  files: string[],
  route?: Route,
  opts: AdvanceOptions = {},
  denyReason = "作者拒绝执行该工具操作。",
) {
  const current = useDesk.getState().tickets[id];
  const cont = continuations.get(id);
  if (!current || current.state !== "approval" || !current.pendingApproval || !cont) return;

  const approval = current.pendingApproval;
  if (approval.approvalDecisionId && current.req.workId !== studioId) {
    void harnessDecideApproval(
      current.req.workId,
      approval.approvalDecisionId,
      approved ? "approved" : "denied",
      "author",
      approved ? null : denyReason,
    ).catch(() => {});
  }

  const [headCall, ...restCalls] = cont.remainingCalls;
  if (!headCall) {
    continuations.delete(id);
    useDesk.getState().patch(id, { pendingApproval: null, state: "paused" });
    return;
  }

  if (!approved) {
    const receipt: DeskToolReceipt = {
      toolCallId: headCall.id,
      toolName: approval.toolName,
      argsSummary: approval.argsSummary,
      status: "rejected",
      ok: false,
      outputSummary: denyReason,
      error: denyReason,
    };
    const nextMessages: WireMessage[] = [
      ...cont.messages,
      {
        role: "tool",
        tool_call_id: headCall.id,
        content: JSON.stringify({
          ok: false,
          denied: true,
          reason: denyReason,
          instruction: "作者已明确拒绝此操作，严禁换一种工具或路径偷偷实现同一被拒效果。",
        }),
      },
    ];
    continuations.set(id, {
      ...cont,
      messages: nextMessages,
      remainingCalls: restCalls,
    });
    useDesk.getState().patch(id, {
      pendingApproval: null,
      toolTrace: [...current.toolTrace, receipt],
      state: "paused",
    });
    await advance(id, files, route ?? current.route, opts);
    return;
  }

  // 作者已批准该单次工具调用：立刻执行该调用，然后把剩余调用交回主循环
  const res = await executeDeskToolCall({
    workId: current.req.workId,
    area: cont.area,
    toolCallId: headCall.id,
    toolName: approval.toolName,
    rawArgs: headCall.function.arguments,
    allowedTools: cont.allowedTools,
    blindRead: cont.blindRead,
    blindCutoffChapter: cont.blindCutoffChapter,
    readOnly: cont.readOnly,
  });

  let proposedChange = res.proposedChange;
  if (proposedChange && current.runId && current.stepId && current.attemptId && current.req.workId !== studioId) {
    try {
      const cs = await harnessRecordChangeSet({
        expected_work_id: current.req.workId,
        run_id: current.runId,
        step_id: current.stepId,
        attempt_id: current.attemptId,
        target_path: proposedChange.change.path,
        operation_kind: proposedChange.change.kind,
        base_hash: current.material?.hash ?? "live",
        patch_json: JSON.stringify({ change_id: proposedChange.change.id }),
        idempotency_key: `cs:${current.attemptId}:${headCall.id}`,
      });
      proposedChange = { ...proposedChange, changeSetId: cs.id };
    } catch {
      // 忽略无 Tauri 场景
    }
  }

  const nextMessages: WireMessage[] = [
    ...cont.messages,
    { role: "tool", tool_call_id: headCall.id, content: res.toolMessageContent },
  ];
  continuations.set(id, {
    ...cont,
    messages: nextMessages,
    remainingCalls: restCalls,
  });
  useDesk.getState().patch(id, {
    pendingApproval: null,
    toolTrace: [...current.toolTrace, res.receipt],
    ...(proposedChange
      ? { pendingChanges: [...current.pendingChanges, proposedChange] }
      : {}),
    state: "paused",
  });
  await advance(id, files, route ?? current.route, opts);
}

/** 作者对一条待确认写入提案执行最终确认（交 Rust 复核边界、快照与 base_hash 并原子写入）。 */
export async function confirmDeskChange(
  ticketId: string,
  changeId: string,
  applyChange: (area: WorkspaceArea, change: AgentChange) => Promise<void>,
): Promise<{ ok: boolean; error?: string }> {
  const ticket = useDesk.getState().tickets[ticketId];
  if (!ticket) return { ok: false, error: "委托不存在。" };
  const target = ticket.pendingChanges.find((c) => c.change.id === changeId);
  if (!target || target.status !== "pending") {
    return { ok: false, error: "该变更提案已处理或不存在。" };
  }
  try {
    await applyChange(target.area, target.change);
    if (target.changeSetId && ticket.req.workId !== studioId) {
      void harnessUpdateChangeSet(ticket.req.workId, target.changeSetId, "applied", null).catch(
        () => {},
      );
    }
    const nextChanges = ticket.pendingChanges.map((c) => {
      if (c.change.id !== changeId) return c;
      const { error: _ignored, ...rest } = c;
      void _ignored;
      return { ...rest, status: "applied" as const };
    });
    const nextTrace = ticket.toolTrace.map((r) =>
      r.changeId === changeId
        ? { ...r, status: "applied" as const, outputSummary: `已写入并创建快照：${target.change.path}` }
        : r,
    );
    useDesk.getState().patch(ticketId, {
      pendingChanges: nextChanges,
      toolTrace: nextTrace,
      applied: true,
    });
    return { ok: true };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (target.changeSetId && ticket.req.workId !== studioId) {
      void harnessUpdateChangeSet(ticket.req.workId, target.changeSetId, "stale", null).catch(
        () => {},
      );
    }
    const nextChanges = ticket.pendingChanges.map((c) =>
      c.change.id === changeId ? { ...c, status: "stale" as const, error: msg } : c,
    );
    useDesk.getState().patch(ticketId, { pendingChanges: nextChanges });
    return { ok: false, error: msg };
  }
}

/** 放弃一条待确认写入提案，通知 Rust 回收临时提案。 */
export async function discardDeskChange(ticketId: string, changeId: string) {
  const ticket = useDesk.getState().tickets[ticketId];
  if (!ticket) return;
  const target = ticket.pendingChanges.find((c) => c.change.id === changeId);
  if (!target) return;
  await agentDiscardChange(changeId).catch(() => {});
  if (target.changeSetId && ticket.req.workId !== studioId) {
    void harnessUpdateChangeSet(ticket.req.workId, target.changeSetId, "rejected", null).catch(
      () => {},
    );
  }
  const nextChanges = ticket.pendingChanges.map((c) =>
    c.change.id === changeId ? { ...c, status: "discarded" as const } : c,
  );
  useDesk.getState().patch(ticketId, { pendingChanges: nextChanges });
}

/** 执行五级可恢复上下文压缩（4B）：保留禁改原句、作者否定、证据出处、待答问题与剩余预算。 */
export async function compactDeskTicket(ticketId: string, force = true) {
  const ticket = useDesk.getState().tickets[ticketId];
  if (!ticket) return null;
  const { studio, workOverviews } = useHarnessStore.getState();
  const book = workOverviews[ticket.req.workId];

  const revokedOrForgottenKeys = new Set<string>([
    ...(studio?.memories ?? [])
      .filter((m) => m.status === "forgotten" || m.status === "excluded" || m.status === "superseded")
      .map((m) => `memory:${m.id}`),
    ...(book?.memories ?? [])
      .filter((m) => m.status === "forgotten" || m.status === "excluded" || m.status === "superseded")
      .map((m) => `memory:${m.id}`),
  ]);

  const groups: CompactionHistoryGroup[] = ticket.turns.map((turn, idx) => {
    const text = `${turn.goal}\n${turn.replies.map((r) => `${r.by}: ${r.text}`).join("\n")}`;
    return {
      groupId: `turn_${idx}`,
      turnIndex: idx,
      estimatedTokens: estimateTokens(text),
      dependencyKeys: [],
      preview: text.slice(0, 160),
    };
  });

  const maxCalls = resolveMaxModelCalls(ticket.req.workId);
  const remainingCalls = Math.max(0, maxCalls - ticket.modelCallsUsed);
  const openQuestionIds =
    book?.runs
      .flatMap((r) => r.open_questions)
      .filter((q) => q.status === "open")
      .map((q) => q.id) ?? [];
  const verifiedEvidenceRefs = [
    ...(ticket.req.path ? [`${ticket.req.path}@${ticket.material?.hash ?? "live"}`] : []),
    ...ticket.toolTrace
      .filter((r) => r.ok && r.hostReceiptId)
      .map((r) => `${r.toolName}:${r.hostReceiptId}`),
  ];
  const decidedAndRejected = [
    ...(ticket.handoff?.decidedAndRejected ?? []),
    ...ticket.toolTrace
      .filter((r) => r.status === "rejected")
      .map((r) => `作者拒绝 ${r.argsSummary}: ${r.error ?? "已拒"}`),
    ...ticket.pendingChanges
      .filter((c) => c.status === "discarded")
      .map((c) => `作者放弃写入 ${c.change.path}`),
  ];
  const appliedChangeSetIds = ticket.pendingChanges
    .filter((c) => c.status === "applied")
    .map((c) => c.changeSetId ?? c.change.id);

  const handoff: StructuredHandoff = {
    goalRevision: 1,
    immutableAuthorQuotes: [
      ...(ticket.handoff?.immutableAuthorQuotes ?? []),
      ...ticket.immutableConstraints,
      ...(ticket.req.selectionText ? [ticket.req.selectionText.slice(0, 240)] : []),
    ].filter((v, i, arr) => v && arr.indexOf(v) === i),
    scopeSummary: ticket.goal || ticket.req.instruction || t.intents[ticket.req.intent],
    decidedAndRejected: decidedAndRejected.filter((v, i, arr) => arr.indexOf(v) === i),
    verifiedEvidenceRefs: verifiedEvidenceRefs.filter((v, i, arr) => arr.indexOf(v) === i),
    pendingQuestionIds: openQuestionIds,
    pendingApprovalIds: ticket.pendingApproval ? [ticket.pendingApproval.toolCallId] : [],
    appliedChangeSetIds,
    nextStepAndStopCondition: `剩余调用预算 ${remainingCalls}/${maxCalls} 次；待核对交付并等待作者验收。`,
    estimatedTokens: 280,
  };

  const result = await runCompactionPipeline({
    window: {
      windowTokens: 64_000,
      reservedOutputTokens: 4_096,
      safetyMarginTokens: 1_024,
      softThresholdPercent: 80,
    },
    immutableFixedTokens: ticket.lastAssembly?.estimatedInputTokens ?? 1_200,
    groups,
    existingSummaries: ticket.compactionSummaries,
    handoff,
    revokedOrForgottenKeys,
    keepRecentGroups: 2,
    forceSemanticCompaction: force,
    summarizeOlder: (older) => {
      const summaryText = older
        .map((g) => `[第 ${g.turnIndex + 1} 轮] ${g.preview}`)
        .join("\n");
      return Promise.resolve({
        segmentId: `cmp_${ticket.compactionCount + 1}`,
        coveredGroupIds: older.map((g) => g.groupId),
        summaryText,
        estimatedTokens: estimateTokens(summaryText),
        invalidatedBy: [],
      });
    },
  });

  const retainedIndexes = new Set(result.retainedGroups.map((g) => g.turnIndex));
  const retainedTurns = ticket.turns.filter((_, idx) => retainedIndexes.has(idx));

  useDesk.getState().patch(ticketId, {
    turns: retainedTurns,
    handoff: result.handoff,
    compactionSummaries: result.summaries,
    compactionCount: ticket.compactionCount + 1,
    compactionLevel: result.levelReached,
  });

  return result;
}

export async function advance(
  id: string,
  files: string[],
  route?: Route,
  opts: AdvanceOptions = {},
) {
  const { patch } = useDesk.getState();
  const job = () => useDesk.getState().tickets[id]!;
  const start = job();
  if (
    !start ||
    active.has(id) ||
    start.state === "cancelled" ||
    start.state === "accepted" ||
    start.state === "approval"
  )
    return;
  if (start.depth > MAX_DELEGATION_DEPTH) {
    patch(id, { state: "failed", error: `子任务调用深度超过上限（${MAX_DELEGATION_DEPTH}）。` });
    return;
  }
  const fresh = start.state === "ready" || start.state === "done";
  if (fresh && !start.draft.trim()) return;
  const ctrl = new AbortController();
  active.set(id, ctrl);
  const live = () => active.get(id) === ctrl;
  const update = (v: Partial<Ticket>) => {
    if (live()) patch(id, v);
  };
  try {
    update({
      state: "busy",
      stream: "",
      reasoning: "",
      error: "",
      ...(route ? { route } : {}),
      ...(fresh
        ? {
            goal: start.draft.trim(),
            draft: "",
            output: [],
            applied: false,
            absentMembers: [],
          }
        : {}),
    });
    if (!start.material) update({ material: await materials(start.req, files) });
    if (!live()) return;
    const skillBody = job().skill ? await studioSkillBody(job().skill) : "";

    while (live()) {
      const item = job();
      const idx = item.output.length;
      const beat = item.steps[idx];
      if (!beat) {
        const finalTurns = [...item.turns, { goal: item.goal, replies: item.output }];
        update({
          turns: finalTurns,
          state: "done",
          stream: "",
          reasoning: "",
        });
        // 若该委托绑定到持久化 WorkflowRun/Step/Attempt，提交带证据交付物
        if (item.runId && item.stepId && item.attemptId && item.req.workId !== studioId) {
          const evidenceIds = item.toolTrace
            .filter((r) => r.ok && r.hostReceiptId)
            .map((r) => r.hostReceiptId!);
          void harnessFinishStepAttempt({
            expected_work_id: item.req.workId,
            run_id: item.runId,
            step_id: item.stepId,
            attempt_id: item.attemptId,
            outcome: "completed",
            artifact_kind: item.req.intent,
            artifact_title: `${item.req.participants.map((p) => p.name).join("·")}交付`,
            artifact_content_json: JSON.stringify({
              goal: item.goal,
              replies: item.output,
              absentMembers: item.absentMembers,
              toolReceipts: item.toolTrace.length,
            }),
            evidence_ids: evidenceIds,
            idempotency_key: `finish:${item.attemptId}`,
          })
            .then(() => useHarnessStore.getState().loadWork(item.req.workId))
            .catch(() => {});
        }
        return;
      }

      // 优先恢复挂起的工具审批续跑上下文
      const savedCont = continuations.get(id);
      if (savedCont && savedCont.beatIndex === idx) {
        continuations.delete(id);
        const res = await executeSingleBeat({
          id,
          beatIndex: idx,
          beat,
          skillBody,
          ctrl,
          live,
          opts,
          resumeFrom: savedCont,
        });
        if (!live()) return;
        if (res.status === "approval") {
          continuations.set(id, res.continuation);
          update({ state: "approval", pendingApproval: res.approval, stream: "", reasoning: "" });
          return;
        }
        const output = [...job().output, { by: beat.person.name, text: res.text }];
        update({ output, stream: "", reasoning: "", authorDraft: "" });
        if (item.req.collaboration === "author_led" && output.length < item.steps.length) {
          update({
            state: item.steps[output.length]?.person.kind === "author" ? "waiting" : "paused",
          });
          return;
        }
        continue;
      }

      // 作者本人步骤：挂起等待作者输入，释放并发槽且不消耗模型
      if (beat.person.kind === "author") {
        if (
          start.state !== "waiting" ||
          start.output.length !== item.output.length ||
          !item.authorDraft.trim()
        ) {
          update({ state: "waiting" });
          return;
        }
        const output = [...item.output, { by: beat.person.name, text: item.authorDraft.trim() }];
        update({ output, stream: "", reasoning: "", authorDraft: "" });
        if (item.req.collaboration === "author_led" && output.length < item.steps.length) {
          update({
            state: item.steps[output.length]?.person.kind === "author" ? "waiting" : "paused",
          });
          return;
        }
        continue;
      }

      // 并行独立审读 / 汇总分头审读阶段（4A.3）：受 maxParallelRoles 限制并行执行，记录缺席者
      const canParallel =
        (item.req.collaboration === "independent_review" ||
          (item.req.collaboration === "synthesis" && beat.phase === "part")) &&
        beat.reads.length === 0;
      if (canParallel) {
        const batch: { index: number; beat: Beat }[] = [];
        for (let k = idx; k < item.steps.length; k += 1) {
          const candidate = item.steps[k]!;
          if (
            candidate.phase === "part" &&
            candidate.reads.length === 0 &&
            candidate.person.kind !== "author"
          ) {
            batch.push({ index: k, beat: candidate });
          } else {
            break;
          }
        }
        if (batch.length > 1) {
          const limit = resolveMaxParallelRoles(item.req.workId);
          type ParallelSlotResult =
            | { ok: true; text: string }
            | { ok: false; reason: string }
            | { approval: PendingDeskApproval; continuation: TurnContinuation };
          const results: (ParallelSlotResult | undefined)[] = Array.from(
            { length: batch.length },
            () => undefined,
          );

          let cursor = 0;
          const worker = async () => {
            while (live()) {
              const slot = cursor++;
              if (slot >= batch.length) return;
              const entry = batch[slot]!;
              try {
                const res = await executeSingleBeat({
                  id,
                  beatIndex: entry.index,
                  beat: entry.beat,
                  skillBody,
                  ctrl,
                  live,
                  opts,
                });
                if (res.status === "approval") {
                  results[slot] = { approval: res.approval, continuation: res.continuation };
                } else {
                  results[slot] = { ok: true, text: res.text };
                }
              } catch (err) {
                results[slot] = {
                  ok: false,
                  reason: err instanceof Error ? err.message : String(err),
                };
              }
            }
          };

          await Promise.all(
            Array.from({ length: Math.min(limit, batch.length) }, () => worker()),
          );
          if (!live()) return;

          // 如果任意分支进入审批，先挂起第一条待审批项
          const pendingIdx = results.findIndex((r) => r && "approval" in r);
          if (pendingIdx >= 0) {
            const pending = results[pendingIdx] as {
              approval: PendingDeskApproval;
              continuation: TurnContinuation;
            };
            continuations.set(id, pending.continuation);
            update({
              state: "approval",
              pendingApproval: pending.approval,
              stream: "",
              reasoning: "",
            });
            return;
          }

          const successCount = results.filter((r) => r && "ok" in r && r.ok).length;
          if (successCount === 0) {
            const firstErr = (results[0] as { ok: false; reason: string } | undefined)?.reason;
            throw new Error(firstErr || t.noText);
          }

          const nextOutput = [...job().output];
          const nextAbsent = [...job().absentMembers];
          for (let j = 0; j < batch.length; j += 1) {
            const b = batch[j]!.beat;
            const r = results[j] as { ok: true; text: string } | { ok: false; reason: string };
            if (r.ok) {
              nextOutput.push({ by: b.person.name, text: r.text });
            } else {
              // 缺席者绝不能算作同意：明确记录缺席并在交付中留出覆盖缺口提示
              nextAbsent.push({ name: b.person.name, reason: r.reason });
              nextOutput.push({
                by: b.person.name,
                text: `[缺席 · 未完成（不计入同意）：${r.reason}]`,
              });
            }
          }
          update({ output: nextOutput, absentMembers: nextAbsent, stream: "", reasoning: "" });
          continue;
        }
      }

      // 常规单步执行
      const res = await executeSingleBeat({
        id,
        beatIndex: idx,
        beat,
        skillBody,
        ctrl,
        live,
        opts,
      });
      if (!live()) return;
      if (res.status === "approval") {
        continuations.set(id, res.continuation);
        update({ state: "approval", pendingApproval: res.approval, stream: "", reasoning: "" });
        return;
      }

      const output = [...job().output, { by: beat.person.name, text: res.text }];
      update({ output, stream: "", reasoning: "", authorDraft: "" });
      if (item.req.collaboration === "author_led" && output.length < item.steps.length) {
        update({
          state: item.steps[output.length]?.person.kind === "author" ? "waiting" : "paused",
        });
        return;
      }
    }
  } catch (e) {
    if (!live()) return;
    const msg = e instanceof Error ? e.message : String(e);
    update({ state: "failed", error: msg, stream: "", reasoning: "" });
    const failedJob = job();
    if (failedJob.runId && failedJob.stepId && failedJob.attemptId && failedJob.req.workId !== studioId) {
      void harnessFinishStepAttempt({
        expected_work_id: failedJob.req.workId,
        run_id: failedJob.runId,
        step_id: failedJob.stepId,
        attempt_id: failedJob.attemptId,
        outcome: "failed",
        artifact_kind: null,
        artifact_title: null,
        artifact_content_json: null,
        evidence_ids: [],
        idempotency_key: `fail:${failedJob.attemptId}:${Date.now()}`,
      })
        .then(() => useHarnessStore.getState().loadWork(failedJob.req.workId))
        .catch(() => {});
    }
  } finally {
    if (live()) active.delete(id);
  }
}

/** 4A.3 / 4A.4：直接从持久化 WorkflowRun 派遣一个步骤进入统一执行路径，自动记录 Attempt / Artifact。 */
export async function dispatchWorkflowStep(params: {
  workId: string;
  runId: string;
  stepId: string;
  stepTitle: string;
  goalText: string;
  participant: ParticipantOption;
  files: string[];
  route?: Route;
  opts?: AdvanceOptions;
}): Promise<string> {
  const { workId, runId, stepId, stepTitle, goalText, participant, files, route, opts } = params;
  let attemptId: string | undefined;
  if (workId !== studioId) {
    try {
      const attempt = await harnessStartStepAttempt({
        expected_work_id: workId,
        run_id: runId,
        step_id: stepId,
        assistant_id: participant.assistantId ?? null,
        assignment_id: participant.assignmentId ?? null,
        context_snapshot_id: null,
        prompt_assembly_id: null,
        tool_grant_id: null,
      });
      attemptId = attempt.id;
      await useHarnessStore.getState().loadWork(workId);
    } catch {
      // 无 Tauri 测试环境中降级仅在前端执行
    }
  }

  const req: InteractionRequest = {
    id: crypto.randomUUID(),
    workId,
    source: "agent",
    path: null,
    selectionText: null,
    selectionStartLine: null,
    selectionEndLine: null,
    materialScope: files.length > 0 ? "work" : "none",
    participants: [participant],
    participantIds: [participant.id],
    intent: "plan",
    collaboration: "single",
    instruction: `${goalText}\n当前步骤：${stepTitle}`,
    status: "confirmed",
    createdAt: new Date().toISOString(),
  };
  useDesk.getState().open(req);
  useDesk.getState().patch(req.id, {
    runId,
    stepId,
    ...(attemptId ? { attemptId } : {}),
  });
  if (route) {
    await advance(req.id, files, route, opts);
  }
  return req.id;
}
