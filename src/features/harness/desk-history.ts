import { stepMetricsSchema } from "../agent/context";
import { teamProposalSchema } from "./folio-protocol";
import { attemptSchema, progress } from "./attempts";
import { useEffect } from "react";
import { z } from "zod";
import {
  messageAttachmentSchema,
  deskThreads,
  harnessReconcileRuns,
  saveDeskThread,
} from "../../ipc/client";
import {
  newTicket,
  reconcileDeskTicketWrites,
  suspendBook,
  useDesk,
  type Ticket,
} from "./desk-run";
import { useInteractionStore, type InteractionRequest } from "./interaction-state";
import { useHarnessStore } from "./store";
import { zhCN } from "../../i18n/zh-CN";

const reply = z.object({ by: z.string(), text: z.string() });
const toolReceipt = z.object({
  toolCallId: z.string(),
  toolName: z.string(),
  argsSummary: z.string(),
  status: z.enum(["pending", "approved", "rejected", "executed", "proposed", "applied", "failed"]),
  ok: z.boolean(),
  outputSummary: z.string(),
  hostReceiptId: z.string().optional(),
  changeId: z.string().optional(),
  targetPath: z.string().optional(),
  error: z.string().optional(),
});
const absentMember = z.object({ name: z.string(), reason: z.string() });
const handoffSchema = z.object({
  goalRevision: z.number().int(),
  immutableAuthorQuotes: z.array(z.string()),
  scopeSummary: z.string(),
  decidedAndRejected: z.array(z.string()),
  verifiedEvidenceRefs: z.array(z.string()),
  pendingQuestionIds: z.array(z.string()),
  pendingApprovalIds: z.array(z.string()),
  appliedChangeSetIds: z.array(z.string()),
  nextStepAndStopCondition: z.string(),
  estimatedTokens: z.number(),
});
const summarySegment = z.object({
  segmentId: z.string(),
  coveredGroupIds: z.array(z.string()),
  summaryText: z.string(),
  estimatedTokens: z.number(),
  invalidatedBy: z.array(z.string()),
});
const usageSchema = z.object({
  inputTokens: z.number(),
  outputTokens: z.number(),
  real: z.boolean(),
});
const isolationOverrideSchema = z.object({
  peerVisibility: z.enum(["shared", "sealed", "lead_only"]).optional(),
  storyCutoffChapter: z.number().int().positive().nullable().optional(),
  storyCutoffAnchor: z.string().nullable().optional(),
  memoryInheritance: z.enum(["inherit", "isolated"]).optional(),
});
const agentChangeSchema = z.object({
  id: z.string(),
  path: z.string(),
  kind: z.enum(["create", "edit", "trash", "rename", "create_dir"]),
  before: z.string().nullable(),
  after: z.string().nullable(),
  diff: z.string().nullable().optional(),
  target_path: z.string().nullable().optional(),
  preview_hash: z.string().optional(),
  recovery_blocked: z.boolean().optional(),
});
const pendingChangeSchema = z.object({
  change: agentChangeSchema,
  area: z.enum(["outline", "manuscript", "entry", "material", "guide", "board", "preference"]),
  toolCallId: z.string(),
  toolName: z.enum([
    "read_file",
    "list_files",
    "list_directory",
    "search_text",
    "get_editor_context",
    "get_work_overview",
    "search_entries",
    "find_backlinks",
    "check_links",
    "count_words",
    "list_snapshots",
    "list_annotations",
    "list_guides",
    "read_guide",
    "add_annotation",
    "propose_patch",
    "propose_edit",
    "propose_frontmatter_edit",
    "propose_create_file",
    "propose_rename_or_move",
    "propose_create_directory",
    "propose_restore_snapshot",
    "delete_file",
  ]),
  changeSetId: z.string().optional(),
  baseHash: z.string().optional(),
  receiptConfirmed: z.boolean().optional(),
  status: z.enum(["pending", "reconciling", "applied", "discarded", "stale"]),
  error: z.string().optional(),
});
const member = z
  .object({
    id: z.string(),
    kind: z.enum(["assistant", "assignment", "temporary", "author"]),
    name: z.string(),
    subtitle: z.string(),
    assistantId: z.string().optional(),
    assignmentId: z.string().optional(),
    roleId: z.string().optional(),
    roleName: z.string().optional(),
  })
  .refine((p) =>
    p.kind === "assignment"
      ? !!p.assignmentId && !!p.roleId && !!p.assistantId && p.id === "assignment:" + p.assignmentId
      : p.kind === "assistant"
        ? !!p.assistantId && p.id === "assistant:" + p.assistantId
        : p.id.startsWith(p.kind + ":") && !p.assistantId && !p.assignmentId,
  );
const packet = z.object({
  text: z.string(),
  attachments: z.array(messageAttachmentSchema).max(8),
  permission: z.enum(["strict", "auto", "full"]).optional(),
  onlyPlan: z.boolean().optional(),
  vision: z.boolean().optional(),
  windowTokens: z.number().nullable().optional(),
  reservedOutput: z.number().nullable().optional(),
  threshold: z.number().nullable().optional(),
});
const turnSchema = z.object({
  goal: z.string(),
  replies: z.array(reply),
  memoryKeys: z.array(z.string()).default([]),
  attachments: z.array(messageAttachmentSchema).default([]),
});
const snapshot = z.object({
  revision: z.number().int().positive(),
  goal: z.string(),
  draft: z.string(),
  authorDraft: z.string(),
  applied: z.boolean(),
  skill: z.string(),
  req: z.object({
    id: z.string().uuid(),
    workId: z.string(),
    source: z.enum(["editor-file", "editor-selection", "agent", "forge"]),
    createdAt: z.string(),
    path: z.string().nullable(),
    selectionText: z.string().nullable(),
    selectionStartLine: z.number().nullable(),
    selectionEndLine: z.number().nullable(),
    materialScope: z.enum(["none", "selection", "file", "work"]),
    participants: z.array(member).min(1),
    intent: z.enum(["question", "review", "rewrite", "continue", "research", "plan", "forge"]),
    collaboration: z.enum([
      "single",
      "discussion",
      "independent_review",
      "relay",
      "lead_support",
      "author_led",
      "synthesis",
    ]),
    leadId: z.string().optional(),
    isolation: isolationOverrideSchema.optional(),
    goalId: z.string().optional(),
  }),
  material: z.object({ text: z.string(), hash: z.string().nullable() }).optional(),
  output: z.array(reply),
  parentId: z.string().uuid().nullable().default(null),
  childLimit: z.number().int().min(1).max(10).default(6),
  childArea: z
    .enum(["outline", "manuscript", "entry", "material", "guide", "board", "preference"])
    .nullable()
    .default(null),
  depth: z.number().int().min(0).max(3).default(0),
  researchOnly: z.boolean().default(false),
  teamRunId: z.string().optional(),
  metrics: z.array(stepMetricsSchema).default([]),
  team: teamProposalSchema.nullable().default(null),
  teamState: z
    .enum(["none", "suggested", "created", "scheduled", "executed", "accepted", "declined"])
    .default("none"),
  lockedRoles: z.array(z.string()).default([]),
  selfRoles: z.array(z.string()).default([]),
  attempts: z.array(attemptSchema).optional(),
  turns: z.array(turnSchema),
  archivedTurns: z.array(turnSchema).default([]),
  deliveries: z
    .array(
      z.object({
        id: z.string(),
        kind: z.enum(["question", "review", "rewrite", "continue", "research", "plan", "forge"]),
        by: z.string(),
        text: z.string(),
        path: z.string().nullable(),
        original: z.string(),
        hash: z.string().nullable(),
        status: z.enum(["ready", "proposed", "stale"]),
      }),
    )
    .default([]),
  attachments: z.array(messageAttachmentSchema).default([]),
  sentAttachments: z.array(messageAttachmentSchema).default([]),
  queue: z.array(packet).default([]),
  additions: z.array(packet).default([]),
  visibility: z.enum(["normal", "archived", "removed"]).default("normal"),
  pinned: z.boolean().default(false),
  title: z.string().default(""),
  partial: z.string().default(""),
  onlyPlan: z.boolean().default(false),
  state: z.enum([
    "ready",
    "busy",
    "approval",
    "paused",
    "waiting",
    "failed",
    "cancelled",
    "done",
    "accepted",
  ]),
  toolTrace: z.array(toolReceipt).optional(),
  pendingChanges: z.array(pendingChangeSchema).optional(),
  absentMembers: z.array(absentMember).optional(),
  modelCallsUsed: z.number().int().nonnegative().optional(),
  compactionCount: z.number().int().nonnegative().optional(),
  handoff: handoffSchema.nullable().optional(),
  compactionSummaries: z.array(summarySegment).optional(),
  immutableConstraints: z.array(z.string()).optional(),
  usage: usageSchema.nullable().optional(),
  runId: z.string().optional(),
  stepId: z.string().optional(),
  attemptId: z.string().optional(),
  persistenceState: z.enum(["durable", "degraded", "reconcile_required"]).optional(),
  persistenceNotice: z.string().optional(),
  unknownWriteChangeIds: z.array(z.string()).optional(),
  lateReceiptsBlocked: z.number().int().nonnegative().optional(),
});

export function restoreTicket(work: string, raw: string): Ticket {
  const v = snapshot.parse(JSON.parse(raw));
  if (work !== v.req.workId) throw Error(zhCN.desk.stale);
  const { leadId, isolation, goalId, ...request } = v.req;
  const {
    material,
    toolTrace,
    pendingChanges,
    absentMembers,
    modelCallsUsed,
    compactionCount,
    handoff,
    compactionSummaries,
    immutableConstraints,
    usage,
    runId,
    stepId,
    attemptId,
    persistenceState,
    persistenceNotice,
    unknownWriteChangeIds,
    lateReceiptsBlocked,
    turns,
    attempts,
    teamRunId,
    ...saved
  } = v;
  const cleanIsolation = isolation
    ? {
        ...(isolation.peerVisibility !== undefined
          ? { peerVisibility: isolation.peerVisibility }
          : {}),
        ...(isolation.storyCutoffChapter !== undefined
          ? { storyCutoffChapter: isolation.storyCutoffChapter }
          : {}),
        ...(isolation.storyCutoffAnchor !== undefined
          ? { storyCutoffAnchor: isolation.storyCutoffAnchor }
          : {}),
        ...(isolation.memoryInheritance !== undefined
          ? { memoryInheritance: isolation.memoryInheritance }
          : {}),
      }
    : undefined;
  const req: InteractionRequest = {
    ...request,
    skillId: v.skill,
    participants: v.req.participants.map((p) => ({
      id: p.id,
      kind: p.kind,
      name: p.name,
      subtitle: p.subtitle,
      ...(p.assistantId ? { assistantId: p.assistantId } : {}),
      ...(p.assignmentId ? { assignmentId: p.assignmentId } : {}),
      ...(p.roleId ? { roleId: p.roleId } : {}),
      ...(p.roleName ? { roleName: p.roleName } : {}),
    })),
    participantIds: v.req.participants.map((p) => p.id),
    status:
      v.state === "accepted" || v.state === "done"
        ? "completed"
        : v.state === "cancelled"
          ? "cancelled"
          : "confirmed",
    ...(leadId ? { leadId } : {}),
    ...(cleanIsolation ? { isolation: cleanIsolation } : {}),
    ...(goalId ? { goalId } : {}),
  };
  const base = newTicket(req);
  if (
    v.output.length > base.steps.length ||
    (v.state === "waiting" && base.steps[v.output.length]?.person.kind !== "author") ||
    (v.req.leadId && !req.participantIds.includes(v.req.leadId)) ||
    (v.req.materialScope === "none" && material?.text)
  )
    throw Error(zhCN.desk.missing);
  if (attempts && (attempts.length !== base.steps.length || attempts.some((a, i) => a.index !== i)))
    throw Error(zhCN.desk.missing);
  const restoredAttempts =
    attempts?.map((a) => (a.state === "running" ? { ...a, state: "paused" as const } : a)) ??
    base.attempts.map((a, i) =>
      v.output[i] ? { ...a, state: "completed" as const, text: v.output[i].text } : a,
    );
  const pending = restoredAttempts.find((a) => a.state === "approval")?.approval;
  // 工作流审批需重新核对宿主代次。普通多分支的待批只恢复卡片，不恢复授权。
  const restoredState = v.state === "busy" || v.state === "approval" ? "paused" : v.state;
  const restoredChanges = (pendingChanges ?? []).map((item) => {
    const isStaleRestartPending = item.status === "pending";
    return {
      change: {
        id: item.change.id,
        path: item.change.path,
        kind: item.change.kind,
        before: item.change.before,
        after: item.change.after,
        ...(item.change.diff !== undefined ? { diff: item.change.diff } : {}),
        ...(item.change.target_path !== undefined ? { target_path: item.change.target_path } : {}),
        ...(item.change.preview_hash !== undefined ? { preview_hash: item.change.preview_hash } : {}),
        ...(item.change.recovery_blocked !== undefined
          ? { recovery_blocked: item.change.recovery_blocked }
          : {}),
      },
      area: item.area,
      toolCallId: item.toolCallId,
      toolName: item.toolName,
      // 重启后进程内旧临时提案句柄已失效，只允许查阅或重新生成，绝不能再直接确认写入
      status: isStaleRestartPending ? ("stale" as const) : item.status,
      ...(item.changeSetId ? { changeSetId: item.changeSetId } : {}),
      ...(item.baseHash ? { baseHash: item.baseHash } : {}),
      ...(item.receiptConfirmed !== undefined ? { receiptConfirmed: item.receiptConfirmed } : {}),
      ...(isStaleRestartPending
        ? { error: "重启后旧提案句柄已失效，请重新生成后再确认写入。" }
        : item.error
          ? { error: item.error }
          : {}),
    };
  });
  const restoredUnknown = [
    ...new Set([
      ...(unknownWriteChangeIds ?? []),
      ...restoredChanges.filter((c) => c.status === "reconciling").map((c) => c.change.id),
    ]),
  ];
  return {
    ...base,
    ...saved,
    ...(teamRunId ? { teamRunId } : {}),
    req,
    ...progress(base, restoredAttempts),
    restored: true,
    deliveries: (saved.deliveries ?? []).map((d) =>
      (d.kind === "rewrite" || d.kind === "continue") &&
      !d.original &&
      material?.text &&
      d.hash === material.hash
        ? { ...d, original: material.text }
        : d,
    ),
    state:
      pending && (base.steps.length > 1 || !!saved.parentId) && !runId && v.state !== "cancelled"
        ? "approval"
        : restoredState,
    pendingApproval: pending ?? null,
    queuePaused: true,
    turns: turns.map((turn) => ({
      goal: turn.goal,
      attachments: turn.attachments,
      replies: turn.replies,
      ...(turn.memoryKeys ? { memoryKeys: turn.memoryKeys } : {}),
    })),
    toolTrace: (toolTrace ?? []).map((r) => ({
      toolCallId: r.toolCallId,
      toolName: r.toolName,
      argsSummary: r.argsSummary,
      status: r.status,
      ok: r.ok,
      outputSummary: r.outputSummary,
      ...(r.hostReceiptId ? { hostReceiptId: r.hostReceiptId } : {}),
      ...(r.changeId ? { changeId: r.changeId } : {}),
      ...(r.targetPath ? { targetPath: r.targetPath } : {}),
      ...(r.error ? { error: r.error } : {}),
    })),
    pendingChanges: restoredChanges,
    absentMembers: absentMembers ?? [],
    modelCallsUsed: modelCallsUsed ?? 0,
    compactionCount: compactionCount ?? 0,
    handoff: handoff ?? null,
    compactionSummaries: compactionSummaries ?? [],
    immutableConstraints: immutableConstraints ?? [],
    usage: usage ?? null,
    persistenceState:
      restoredUnknown.length > 0 ? "reconcile_required" : (persistenceState ?? "durable"),
    persistenceNotice: persistenceNotice ?? "",
    unknownWriteChangeIds: restoredUnknown,
    lateReceiptsBlocked: lateReceiptsBlocked ?? 0,
    ...(runId ? { runId } : {}),
    ...(stepId ? { stepId } : {}),
    ...(attemptId ? { attemptId } : {}),
    ...(material ? { material } : {}),
  };
}

export function serializeTicket(job: Ticket) {
  const {
    req,
    revision,
    goal,
    draft,
    authorDraft,
    applied,
    skill,
    output,
    turns,
    state,
    material,
    toolTrace,
    pendingChanges,
    absentMembers,
    modelCallsUsed,
    compactionCount,
    handoff,
    compactionSummaries,
    immutableConstraints,
    usage,
    runId,
    stepId,
    attemptId,
    persistenceState,
    persistenceNotice,
    unknownWriteChangeIds,
    lateReceiptsBlocked,
  } = job;
  const {
    id,
    workId,
    source,
    path,
    selectionText,
    selectionStartLine,
    selectionEndLine,
    participants,
    materialScope,
    intent,
    collaboration,
    leadId,
    isolation,
    goalId,
    createdAt,
  } = req;
  // 绝不序列化 route（含端点/模型偏好）或未确认的临时内存句柄
  return JSON.stringify({
    metrics: job.metrics,
    teamRunId: job.teamRunId,
    team: job.team,
    teamState: job.teamState,
    lockedRoles: job.lockedRoles,
    selfRoles: job.selfRoles,
    depth: job.depth,
    parentId: job.parentId,
    childArea: job.childArea,
    childLimit: job.childLimit,
    researchOnly: job.researchOnly,
    attempts: job.attempts,
    // 绝不把 route（含端点/模型偏好）持久化进队列包
    queue: job.queue.map(({ route: _r, ...rest }) => {
      void _r;
      return rest;
    }),
    additions: job.additions.map(({ route: _r, ...rest }) => {
      void _r;
      return rest;
    }),
    attachments: job.attachments,
    sentAttachments: job.sentAttachments,
    title: job.title,
    pinned: job.pinned,
    visibility: job.visibility,
    archivedTurns: job.archivedTurns,
    // 非改稿/续写交付物或与当前 material 完全相同的原稿不再重复复制整篇正文，防止突破 4 MiB 上限
    deliveries: job.deliveries.map((d) =>
      (d.kind !== "rewrite" && d.kind !== "continue") ||
      (d.original && d.original === job.material?.text)
        ? { ...d, original: "" }
        : d,
    ),
    onlyPlan: job.onlyPlan,
    partial: job.partial,
    revision,
    goal,
    draft,
    authorDraft,
    applied,
    skill,
    output,
    turns,
    state,
    material,
    toolTrace,
    pendingChanges,
    absentMembers,
    modelCallsUsed,
    compactionCount,
    handoff,
    compactionSummaries,
    immutableConstraints,
    usage,
    persistenceState,
    persistenceNotice,
    unknownWriteChangeIds,
    lateReceiptsBlocked,
    ...(runId ? { runId } : {}),
    ...(stepId ? { stepId } : {}),
    ...(attemptId ? { attemptId } : {}),
    req: {
      id,
      workId,
      source,
      path,
      selectionText: materialScope === "selection" ? selectionText : null,
      selectionStartLine,
      selectionEndLine,
      participants,
      materialScope,
      intent,
      collaboration,
      leadId,
      ...(isolation ? { isolation } : {}),
      ...(goalId ? { goalId } : {}),
      createdAt,
    },
  });
}

export function useDeskHistory(
  work: { id: string; read_only: boolean } | null,
  notice: (message: string) => void,
) {
  useEffect(() => {
    if (!work) return;
    let live = true;
    // 打开作品时先核对上一进程遗留的在途运行、尝试、审批与待对账变更集（R0 恢复）
    const reconcileReady =
      "__TAURI_INTERNALS__" in window
        ? harnessReconcileRuns(work.id)
            .then((summary) => {
              if (
                live &&
                (summary.runs_marked_reconcile > 0 ||
                  summary.attempts_marked_unknown > 0 ||
                  summary.approvals_expired > 0 ||
                  summary.change_sets_applied > 0 ||
                  summary.change_sets_stale > 0 ||
                  summary.change_sets_pending > 0)
              ) {
                void useHarnessStore.getState().loadWork(work.id);
              }
            })
            .catch(() => {
              if (live) notice(zhCN.desk.historyFailed);
            })
        : Promise.resolve();
    const workId = work.id;
    async function pages() {
      const rows: string[] = [];
      while (live) {
        const page = await deskThreads(workId, rows.length);
        if (!page?.length || page[0] === rows.at(-page.length)) break;
        rows.push(...page);
      }
      return rows;
    }
    void Promise.all([reconcileReady, pages()])
      .then(([, rows]) => {
        if (!live) return;
        const restored: Record<string, Ticket> = {};
        const ticketsToReconcile: string[] = [];
        for (const raw of rows.reverse()) {
          try {
            const job = restoreTicket(work.id, raw);
            restored[job.req.id] = job;
            if (
              job.unknownWriteChangeIds.length > 0 ||
              job.pendingChanges.some((c) => c.status === "reconciling")
            ) {
              ticketsToReconcile.push(job.req.id);
            }
          } catch {
            notice(zhCN.desk.historyFailed);
          }
        }
        useDesk.setState((s) => ({ tickets: { ...restored, ...s.tickets } }));
        for (const ticketId of ticketsToReconcile) {
          void reconcileDeskTicketWrites(ticketId);
        }
      })
      .catch(() => {
        if (live && "__TAURI_INTERNALS__" in window) notice(zhCN.desk.historyFailed);
      });
    const off = useDesk.subscribe((s, old) => {
      if (work.read_only || s.tickets === old.tickets) return;
      for (const [key, job] of Object.entries(s.tickets)) {
        const prevJob = old.tickets[key];
        if (
          job.req.workId !== work.id ||
          job.revision === prevJob?.revision ||
          (!prevJob && s.current[work.id] !== key)
        )
          continue;
        // 仅由 saveDeskThread 失败触发的 durable -> degraded 降级不重复触发写盘，避免无限循环
        if (
          prevJob?.persistenceState === "durable" &&
          job.persistenceState === "degraded" &&
          job.persistenceNotice === zhCN.desk.persistFailed &&
          job.revision === prevJob.revision + 1
        )
          continue;
        void saveDeskThread(work.id, serializeTicket(job)).catch(() => {
          if (live) {
            notice(zhCN.desk.persistFailed);
            const cur = useDesk.getState().tickets[key];
            if (cur && cur.persistenceState === "durable") {
              useDesk.getState().patch(key, {
                persistenceState: "degraded",
                persistenceNotice: zhCN.desk.persistFailed,
              });
            }
          }
        });
      }
    });
    return () => {
      live = false;
      suspendBook(work.id);
      off();
      useDesk.setState((s) => ({
        tickets: Object.fromEntries(
          Object.entries(s.tickets).filter(([, j]) => j.req.workId !== work.id),
        ),
        current: { ...s.current, [work.id]: "" },
        drafts: { ...s.drafts, [work.id]: "" },
      }));
      if (useInteractionStore.getState().activeRequest?.workId === work.id)
        useInteractionStore.setState({ activeRequest: null });
    };
  }, [work, notice]);
}
