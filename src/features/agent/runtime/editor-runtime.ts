/**
 * 主编主动编排与宿主校验协调器（TypeScript Runtime 侧）。
 *
 * 严格对齐 `docs/redesign/folio-harness.md` 与 `crates/core/src/harness/editor_protocol.rs`：
 * - 缺岗检查：即使假模型漏报必需岗位，宿主仍独立补入待确认补位提案；
 * - 稳定幂等键：同作品同岗位槽并发/重试只生成一个补位提案；
 * - 提问去重与拒绝不自动同意；
 * - 工具推荐过滤（未安装、已关闭推荐、本目标已拒绝均不推）；
 * - 建议 ≠ 已执行：模型未持有真实宿主回执的任何完成声明一律拦截。
 */

import type {
  EditorIntent,
  EditorProposal,
  ModelActionClaim,
  QuestionProposal,
  ToolRecommendation,
} from "./contracts";
import { runAgentAttempt, type AttemptExecutionParams } from "./agent-loop";

export interface RequiredRoleSlotState {
  roleKey: string;
  displayName: string;
  workRoleId: string | null;
  hasActiveAssignment: boolean;
  lockedEmptyByAuthor: boolean;
  ownedByAuthor: boolean;
}

export interface HostEditorState {
  workId: string | null;
  goalRevision: number;
  requiredSlots: RequiredRoleSlotState[];
  allowAutoStaffing: boolean;
  toolRecommendationsEnabled: boolean;
  installedToolIds: ReadonlySet<string>;
  availableTrialToolIds: ReadonlySet<string>;
  rejectedToolIdsForGoal: ReadonlySet<string>;
  answeredQuestionTopics: ReadonlySet<string>;
  openQuestionTopics: ReadonlySet<string>;
  verifiedHostReceipts: ReadonlySet<string>;
}

export interface ValidatedStaffingProposal {
  status: "proposed";
  roleKey: string;
  slotKey: string;
  idempotencyKey: string;
  detectedByHost: boolean;
  requiresAuthorConfirmation: boolean;
  rationale: string;
}

export interface EditorGuardViolation {
  code:
    | "OMITTED_REQUIRED_ROLE"
    | "UNVERIFIED_ACTION_CLAIM"
    | "OVERREACH_ACTION_BLOCKED"
    | "MISSING_WORK_BINDING"
    | "INVALID_TOOL_RECOMMENDATION";
  detail: string;
}

export interface HostEditorEvaluation {
  intent: EditorIntent;
  staffingProposals: ValidatedStaffingProposal[];
  questions: QuestionProposal[];
  deduplicatedQuestionTopics: string[];
  toolRecommendations: ToolRecommendation[];
  verifiedClaims: ModelActionClaim[];
  violations: EditorGuardViolation[];
  requiresWorkSelectionBeforeExecution: boolean;
}

export function validateEditorProposalAgainstHost(
  host: HostEditorState,
  proposal: EditorProposal,
  extraVerifiedReceipts: ReadonlySet<string> = new Set(),
): HostEditorEvaluation {
  const violations: EditorGuardViolation[] = [];
  const staffingProposals: ValidatedStaffingProposal[] = [];
  const questions: QuestionProposal[] = [];
  const deduplicatedQuestionTopics: string[] = [];
  const toolRecommendations: ToolRecommendation[] = [];
  const verifiedClaims: ModelActionClaim[] = [];

  // 1. 提议 ≠ 已执行：拦截一切缺少真实宿主回执的完成声明
  for (const claim of proposal.actionClaims) {
    const isVerified =
      claim.receiptId !== null &&
      (host.verifiedHostReceipts.has(claim.receiptId) ||
        extraVerifiedReceipts.has(claim.receiptId));
    if (isVerified) {
      verifiedClaims.push(claim);
    } else {
      violations.push({
        code: "UNVERIFIED_ACTION_CLAIM",
        detail: `拦截未经宿主回执证实的完成声明 [${claim.claimKind}]：${claim.summary}`,
      });
    }
  }

  // 2. 无书保护：需要落地的任务在无书时必须先选择或新建作品，严禁静默建假书
  const needsWork = proposal.intent === "deliver_book" || proposal.intent === "local_polish";
  const requiresWorkSelectionBeforeExecution = needsWork && host.workId === null;
  if (requiresWorkSelectionBeforeExecution && proposal.staffingProposals.length > 0) {
    violations.push({
      code: "MISSING_WORK_BINDING",
      detail: "当前未绑定作品，禁止预先创建作品岗位或助手任职。",
    });
  }

  // 3. 局部润色、纯讨论或位置问询禁止组建团队
  const disallowStaffing =
    proposal.intent === "local_polish" ||
    proposal.intent === "product_location" ||
    proposal.intent === "discussion";
  if (disallowStaffing && proposal.staffingProposals.length > 0) {
    violations.push({
      code: "OVERREACH_ACTION_BLOCKED",
      detail: "简单润色、纯讨论或位置问询不应触发团队补位。",
    });
  }

  // 4. 整书交付：宿主独立核对必需岗位（补齐漏报、尊重作者自任与锁空、不重复建人）
  if (proposal.intent === "deliver_book" && host.workId !== null) {
    const authorKeeps = new Set(proposal.authorKeeps);
    const seenRoles = new Set<string>();

    for (const item of proposal.staffingProposals) {
      if (authorKeeps.has(item.roleKey)) continue;
      const slot = host.requiredSlots.find((s) => s.roleKey === item.roleKey);
      if (slot && (slot.hasActiveAssignment || slot.lockedEmptyByAuthor || slot.ownedByAuthor)) {
        continue;
      }
      if (seenRoles.has(item.roleKey)) continue;
      seenRoles.add(item.roleKey);
      staffingProposals.push({
        status: "proposed",
        roleKey: item.roleKey,
        slotKey: item.slotKey,
        idempotencyKey: `staff:${host.workId}:${slot?.workRoleId ?? item.roleKey}:${item.slotKey}`,
        detectedByHost: false,
        requiresAuthorConfirmation: !host.allowAutoStaffing,
        rationale: item.rationale,
      });
    }

    for (const slot of host.requiredSlots) {
      if (
        slot.hasActiveAssignment ||
        slot.lockedEmptyByAuthor ||
        slot.ownedByAuthor ||
        authorKeeps.has(slot.roleKey) ||
        seenRoles.has(slot.roleKey)
      ) {
        continue;
      }
      violations.push({
        code: "OMITTED_REQUIRED_ROLE",
        detail: `模型漏报必需岗位「${slot.displayName}」，宿主已补入待确认补位提案。`,
      });
      staffingProposals.push({
        status: "proposed",
        roleKey: slot.roleKey,
        slotKey: "primary",
        idempotencyKey: `staff:${host.workId}:${slot.workRoleId ?? slot.roleKey}:primary`,
        detectedByHost: true,
        requiresAuthorConfirmation: !host.allowAutoStaffing,
        rationale: `宿主缺岗校验发现必需岗位「${slot.displayName}」空缺`,
      });
    }
  }

  // 5. 提问去重
  const seenTopics = new Set<string>();
  for (const q of proposal.questions) {
    if (
      host.answeredQuestionTopics.has(q.topicKey) ||
      host.openQuestionTopics.has(q.topicKey) ||
      seenTopics.has(q.topicKey)
    ) {
      deduplicatedQuestionTopics.push(q.topicKey);
      continue;
    }
    seenTopics.add(q.topicKey);
    questions.push(q);
  }

  // 6. 工具推荐过滤
  for (const rec of proposal.toolRecommendations) {
    if (!host.toolRecommendationsEnabled) {
      violations.push({
        code: "INVALID_TOOL_RECOMMENDATION",
        detail: `已关闭工具推荐，过滤 ${rec.toolId}`,
      });
      continue;
    }
    if (host.rejectedToolIdsForGoal.has(rec.toolId)) {
      violations.push({
        code: "INVALID_TOOL_RECOMMENDATION",
        detail: `本目标下作者已拒绝 ${rec.toolId}，不再重复推荐`,
      });
      continue;
    }
    if (
      !host.installedToolIds.has(rec.toolId) &&
      !host.availableTrialToolIds.has(rec.toolId)
    ) {
      violations.push({
        code: "INVALID_TOOL_RECOMMENDATION",
        detail: `工具 ${rec.toolId} 未安装且无可用试用实例`,
      });
      continue;
    }
    toolRecommendations.push(rec);
  }

  return {
    intent: proposal.intent,
    staffingProposals,
    questions,
    deduplicatedQuestionTopics,
    toolRecommendations,
    verifiedClaims,
    violations,
    requiresWorkSelectionBeforeExecution,
  };
}

export async function runEditorTurn(
  attemptParams: AttemptExecutionParams,
  hostState: HostEditorState,
): Promise<
  | {
      status: "evaluated";
      visibleText: string;
      evaluation: HostEditorEvaluation;
      assemblyHash: string;
      editorCoreHash: string | null;
    }
  | {
      status: "fallback";
      reason: string;
    }
> {
  const outcome = await runAgentAttempt({
    ...attemptParams,
    initialVerifiedReceipts: hostState.verifiedHostReceipts,
  });
  if (outcome.status !== "editor_proposal") {
    return {
      status: "fallback",
      reason:
        outcome.status === "failed" || outcome.status === "needs_scope_split"
          ? outcome.reason
          : "主编未返回结构化提议。",
    };
  }
  const evaluation = validateEditorProposalAgainstHost(
    hostState,
    outcome.proposal,
    new Set(outcome.verifiedReceipts),
  );
  const editorCoreSeg = outcome.assembled.segments.find(
    (s) => s.meta.kind === "editor_core",
  );
  return {
    status: "evaluated",
    visibleText: outcome.visibleText,
    evaluation,
    assemblyHash: outcome.assembled.manifest.assemblyHash,
    editorCoreHash: editorCoreSeg?.meta.textHash ?? null,
  };
}
