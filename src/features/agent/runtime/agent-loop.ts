/**
 * 统一 Agent Runtime 执行循环（单次 Attempt）。
 *
 * 严格遵循 `docs/redesign/architecture-review.md` §3.2：
 * - 每次 Attempt 从稳定对象独立装配 `PromptAssembly`，绝不继承父任务完整提示、工具目录或私有记忆；
 * - 所有模型输出必须先过 `zod` 校验；流式半句话（`incomplete_stream`）绝不当作事实；
 * - 严格保证工具调用与工具结果成对（`toolCallId` 一一对应）；
 * - 执行工具前由宿主复验 `ToolGrant`、作品边界与盲读截止点，拦截越权调用；
 * - 严守「建议 ≠ 已执行」：无宿主回执的已完成声明一律剥离并记录违规。
 */

import {
  modelTurnResponseSchema,
  type EditorProposal,
  type ModelActionClaim,
  type ModelToolCall,
  type ModelTurnResponse,
  type StructuredDeliverable,
} from "./contracts";
import {
  assembleRuntimePrompt,
  PromptAssemblyError,
  type AssembledRuntimePrompt,
  type PromptAssemblyInput,
} from "./context-engine";

export interface ToolExecutionReceipt {
  toolCallId: string;
  toolName: string;
  ok: boolean;
  hostReceiptId?: string;
  output: string;
  errorCode?: "UNAUTHORIZED_TOOL" | "CROSS_WORK_DENIED" | "BLIND_READ_DENIED" | "EXECUTION_ERROR";
}

export interface AgentTurnMessage {
  role: "assistant_tool_calls" | "tool_results" | "repair_notice";
  toolCalls?: ModelToolCall[];
  toolResults?: ToolExecutionReceipt[];
  notice?: string;
}

export interface ModelTurnInput {
  attemptId: string;
  turnNumber: number;
  assembled: AssembledRuntimePrompt;
  history: AgentTurnMessage[];
}

export type ModelTurnAdapter = (input: ModelTurnInput) => Promise<unknown>;

export type ToolExecutor = (call: ModelToolCall) => Promise<Omit<ToolExecutionReceipt, "toolCallId" | "toolName">>;

export interface AttemptExecutionParams {
  attemptId: string;
  assemblyInput: PromptAssemblyInput;
  model: ModelTurnAdapter;
  executeTool: ToolExecutor;
  initialVerifiedReceipts?: ReadonlySet<string>;
  maxTurns?: number;
  maxRepairAttempts?: number;
}

export type AgentAttemptOutcome =
  | {
      status: "delivered";
      assembled: AssembledRuntimePrompt;
      deliverable: StructuredDeliverable;
      verifiedReceipts: string[];
      blockedUnverifiedClaims: ModelActionClaim[];
      history: AgentTurnMessage[];
    }
  | {
      status: "editor_proposal";
      assembled: AssembledRuntimePrompt;
      proposal: EditorProposal;
      visibleText: string;
      verifiedReceipts: string[];
      history: AgentTurnMessage[];
    }
  | {
      status: "needs_scope_split";
      reason: string;
    }
  | {
      status: "failed";
      code:
        | "CROSS_WORK_MATERIAL"
        | "INVALID_MODEL_OUTPUT"
        | "INCOMPLETE_STREAM"
        | "MAX_TURNS_EXCEEDED";
      reason: string;
      history: AgentTurnMessage[];
    };

export async function runAgentAttempt(
  params: AttemptExecutionParams,
): Promise<AgentAttemptOutcome> {
  let assembled: AssembledRuntimePrompt;
  try {
    assembled = assembleRuntimePrompt(params.assemblyInput);
  } catch (err) {
    if (err instanceof PromptAssemblyError) {
      if (err.code === "BUDGET_SHORTFALL") {
        return { status: "needs_scope_split", reason: err.message };
      }
      return {
        status: "failed",
        code: "CROSS_WORK_MATERIAL",
        reason: err.message,
        history: [],
      };
    }
    throw err;
  }

  const exposedByName = new Map(assembled.exposedTools.map((t) => [t.name, t]));
  const verifiedReceipts = new Set<string>(params.initialVerifiedReceipts ?? []);
  const history: AgentTurnMessage[] = [];
  const maxTurns = params.maxTurns ?? 6;
  const maxRepairs = params.maxRepairAttempts ?? 1;
  let repairsUsed = 0;

  for (let turn = 1; turn <= maxTurns; turn += 1) {
    const raw = await params.model({
      attemptId: params.attemptId,
      turnNumber: turn,
      assembled,
      history: [...history],
    });

    const parsed = modelTurnResponseSchema.safeParse(raw);
    if (!parsed.success) {
      if (repairsUsed < maxRepairs) {
        repairsUsed += 1;
        history.push({
          role: "repair_notice",
          notice: `模型输出未通过结构化校验，请重新输出合法结构：${parsed.error.issues[0]?.message ?? "schema error"}`,
        });
        continue;
      }
      return {
        status: "failed",
        code: "INVALID_MODEL_OUTPUT",
        reason: "模型连续输出不合法结构，已中止本次尝试（未执行任何副作用）。",
        history,
      };
    }

    const response: ModelTurnResponse = parsed.data;
    if (response.kind === "incomplete_stream") {
      return {
        status: "failed",
        code: "INCOMPLETE_STREAM",
        reason: "流式输出在完成前中断，半句话不作为交付或事实。",
        history,
      };
    }

    if (response.kind === "tool_calls") {
      // 保证调用与结果严格成对，绝不产生悬空调用
      history.push({ role: "assistant_tool_calls", toolCalls: response.calls });
      const results: ToolExecutionReceipt[] = [];
      for (const call of response.calls) {
        const spec = exposedByName.get(call.toolName);
        if (!spec) {
          results.push({
            toolCallId: call.toolCallId,
            toolName: call.toolName,
            ok: false,
            errorCode: "UNAUTHORIZED_TOOL",
            output: `工具 ${call.toolName} 不在本步有效授权目录中，拒绝执行。`,
          });
          continue;
        }
        // 跨作品边界复验
        if (
          call.targetWorkId &&
          params.assemblyInput.workId &&
          call.targetWorkId !== params.assemblyInput.workId
        ) {
          results.push({
            toolCallId: call.toolCallId,
            toolName: call.toolName,
            ok: false,
            errorCode: "CROSS_WORK_DENIED",
            output: "拒绝跨作品调用工具。",
          });
          continue;
        }
        // 盲读截止点复验
        const vis = params.assemblyInput.visibility;
        if (
          vis?.blindRead &&
          vis.cutoffChapterOrder !== null &&
          typeof call.targetChapterOrder === "number" &&
          call.targetChapterOrder > vis.cutoffChapterOrder
        ) {
          results.push({
            toolCallId: call.toolCallId,
            toolName: call.toolName,
            ok: false,
            errorCode: "BLIND_READ_DENIED",
            output: "目标章节超过盲读截止点，拒绝读取。",
          });
          continue;
        }

        const execRes = await params.executeTool(call);
        if (execRes.ok && execRes.hostReceiptId) {
          verifiedReceipts.add(execRes.hostReceiptId);
        }
        results.push({
          toolCallId: call.toolCallId,
          toolName: call.toolName,
          ...execRes,
        });
      }
      history.push({ role: "tool_results", toolResults: results });
      continue;
    }

    if (response.kind === "editor_proposal") {
      return {
        status: "editor_proposal",
        assembled,
        proposal: response.proposal,
        visibleText: response.visibleText,
        verifiedReceipts: [...verifiedReceipts],
        history,
      };
    }

    // Deliverable: 剥离所有缺少真实宿主回执的已完成声明，严防“口头声称已写入”
    const verifiedClaims: ModelActionClaim[] = [];
    const blockedUnverifiedClaims: ModelActionClaim[] = [];
    for (const claim of response.deliverable.actionClaims) {
      if (claim.receiptId && verifiedReceipts.has(claim.receiptId)) {
        verifiedClaims.push(claim);
      } else {
        blockedUnverifiedClaims.push(claim);
      }
    }
    return {
      status: "delivered",
      assembled,
      deliverable: {
        ...response.deliverable,
        actionClaims: verifiedClaims,
      },
      verifiedReceipts: [...verifiedReceipts],
      blockedUnverifiedClaims,
      history,
    };
  }

  return {
    status: "failed",
    code: "MAX_TURNS_EXCEEDED",
    reason: `本次尝试达到最大轮次上限（${maxTurns}），已安全暂停。`,
    history,
  };
}
