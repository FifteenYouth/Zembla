import { useEffect } from "react";
import { z } from "zod";
import { deskThreads, harnessReconcileRuns, saveDeskThread } from "../../ipc/client";
import { newTicket, suspendBook, useDesk, type Ticket } from "./desk-run";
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
  }),
  material: z.object({ text: z.string(), hash: z.string().nullable() }).optional(),
  output: z.array(reply),
  turns: z.array(z.object({ goal: z.string(), replies: z.array(reply) })),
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
});

export function restoreTicket(work: string, raw: string): Ticket {
  const v = snapshot.parse(JSON.parse(raw));
  if (work !== v.req.workId) throw Error(zhCN.desk.stale);
  const { leadId, ...request } = v.req;
  const {
    material,
    toolTrace,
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
    ...saved
  } = v;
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
  };
  const base = newTicket(req);
  if (
    v.output.length > base.steps.length ||
    (v.state === "waiting" && base.steps[v.output.length]?.person.kind !== "author") ||
    (v.req.leadId && !req.participantIds.includes(v.req.leadId)) ||
    (v.req.materialScope === "none" && material?.text)
  )
    throw Error(zhCN.desk.missing);
  // 进程重启恢复：任何在途 busy / approval 一律落为 paused，绝不自动重发请求或重复写盘
  const restoredState = v.state === "busy" || v.state === "approval" ? "paused" : v.state;
  return {
    ...base,
    ...saved,
    req,
    state: restoredState,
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
    absentMembers: absentMembers ?? [],
    modelCallsUsed: modelCallsUsed ?? 0,
    compactionCount: compactionCount ?? 0,
    handoff: handoff ?? null,
    compactionSummaries: compactionSummaries ?? [],
    immutableConstraints: immutableConstraints ?? [],
    usage: usage ?? null,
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
    createdAt,
  } = req;
  // 绝不序列化 route（含端点/模型偏好）或未确认的临时内存句柄
  return JSON.stringify({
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
    absentMembers,
    modelCallsUsed,
    compactionCount,
    handoff,
    compactionSummaries,
    immutableConstraints,
    usage,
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
    // 打开作品时先核对上一进程遗留的在途运行与尝试（4A.4 恢复）
    if ("__TAURI_INTERNALS__" in window) {
      void harnessReconcileRuns(work.id)
        .then((summary) => {
          if (live && (summary.runs_marked_reconcile > 0 || summary.attempts_marked_unknown > 0)) {
            void useHarnessStore.getState().loadWork(work.id);
          }
        })
        .catch(() => {});
    }
    void deskThreads(work.id)
      .then((rows) => {
        if (!live) return;
        const restored: Record<string, Ticket> = {};
        for (const raw of rows.reverse()) {
          try {
            const job = restoreTicket(work.id, raw);
            restored[job.req.id] = job;
          } catch {
            notice(zhCN.desk.historyFailed);
          }
        }
        useDesk.setState((s) => ({ tickets: { ...restored, ...s.tickets } }));
      })
      .catch(() => {
        if (live && "__TAURI_INTERNALS__" in window) notice(zhCN.desk.historyFailed);
      });
    const off = useDesk.subscribe((s, old) => {
      if (work.read_only || s.tickets === old.tickets) return;
      for (const [key, job] of Object.entries(s.tickets)) {
        if (
          job.req.workId !== work.id ||
          job.revision === old.tickets[key]?.revision ||
          (!old.tickets[key] && s.current[work.id] !== key)
        )
          continue;
        void saveDeskThread(work.id, serializeTicket(job)).catch(() => {
          if (live) notice(zhCN.desk.persistFailed);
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
