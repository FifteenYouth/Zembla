/**
 * 阶段 4A.2 新编辑室对话的统一工具目录、三档审批与 Rust 受控执行器。
 *
 * 严格遵守 AGENTS.md 红线：
 * - 所有作品写入均经 Rust `agentProposeChange` + `agentApplyChange`（边界复核、写前快照、base_hash 校验、atomic_write）；
 * - 严格模式：工具逐次审批，写入另行预览确认；
 * - 自动模式：调用独立审查员 `reviewOperation` 逐项核验，未明确通过/失败/结果无效均退回作者单次决定；
 * - 完全模式：免审批，仍严格受作品边界、盲读边界与 Rust 校验约束。
 */

import { z } from "zod";
import {
  agentAddAnnotation,
  agentCheckLinks,
  agentCountWords,
  agentFindBacklinks,
  agentGetWorkOverview,
  agentListAnnotations,
  agentListDirectory,
  agentListFiles,
  agentListGuides,
  agentListSnapshots,
  agentProposeChange,
  agentReadFile,
  agentReadGuide,
  agentSearchEntries,
  agentSearchText,
  harnessSearchContextPool,
  type AgentChange,
  type AgentChangeRequest,
  type AgentSession,
} from "../../ipc/client";
import { getEditorContextSnapshot } from "../editor/store";
import type { AgentPermission } from "../agent/harness";
import { reviewOperation } from "../agent/review";
import { toFrontmatterEntries } from "../agent/subagent";
import { toolArgs, toolRegistry, type ToolName } from "../agent/tools/registry";
import { serializeToolResult } from "../agent/tools/truncate";
import type { WorkspaceArea } from "../workspace/useWorkspaceFolder";
import type { InteractionRequest, ParticipantOption } from "./interaction-state";

export const DESK_READ_TOOLS = [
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
] as const satisfies readonly ToolName[];

export const DESK_BLIND_READ_TOOLS = [
  "read_file",
  "get_editor_context",
  "count_words",
] as const satisfies readonly ToolName[];

export const DESK_REVIEW_TOOLS = [
  ...DESK_READ_TOOLS,
  "add_annotation",
] as const satisfies readonly ToolName[];

export const DESK_WRITE_TOOLS = [
  "propose_patch",
  "propose_edit",
  "propose_frontmatter_edit",
  "propose_create_file",
  "propose_rename_or_move",
  "propose_create_directory",
  "propose_restore_snapshot",
  "delete_file",
] as const satisfies readonly ToolName[];

export type DeskToolName =
  | (typeof DESK_READ_TOOLS)[number]
  | "add_annotation"
  | (typeof DESK_WRITE_TOOLS)[number];

export interface DeskToolReceipt {
  toolCallId: string;
  toolName: string;
  argsSummary: string;
  status: "pending" | "approved" | "rejected" | "executed" | "proposed" | "applied" | "failed";
  ok: boolean;
  outputSummary: string;
  hostReceiptId?: string;
  changeId?: string;
  targetPath?: string;
  error?: string;
}

export interface PendingDeskApproval {
  toolCallId: string;
  toolName: DeskToolName;
  rawArgs: string;
  argsSummary: string;
  risk: string;
  reviewReason?: string;
  approvalDecisionId?: string;
}

export interface PendingDeskChange {
  change: AgentChange;
  area: WorkspaceArea;
  toolCallId: string;
  toolName: DeskToolName;
  changeSetId?: string;
  status: "pending" | "applied" | "discarded" | "stale";
  error?: string;
}

export function isWriteDeskTool(name: string): name is (typeof DESK_WRITE_TOOLS)[number] {
  return (DESK_WRITE_TOOLS as readonly string[]).includes(name);
}

/** 按当前委托、参与者身份、盲读隔离与只读状态计算本步允许暴露的工具集合。 */
export function resolveDeskTools(params: {
  workId: string;
  studioId: string;
  req: InteractionRequest;
  person: ParticipantOption;
  blindRead: boolean;
  readOnly: boolean;
}): DeskToolName[] {
  const { workId, studioId, req, person, blindRead, readOnly } = params;
  if (workId === studioId || person.kind === "author") return [];
  if (blindRead) return [...DESK_BLIND_READ_TOOLS];
  const base: DeskToolName[] =
    req.intent === "review" ? [...DESK_REVIEW_TOOLS] : [...DESK_READ_TOOLS];
  if (readOnly) return base;
  if (req.intent === "rewrite" || req.intent === "continue" || req.intent === "forge") {
    return [...base, ...DESK_WRITE_TOOLS];
  }
  return base;
}

export function buildDeskToolSchemas(names: readonly DeskToolName[]) {
  return names.map((name) => ({
    type: "function" as const,
    function: {
      name,
      description: toolRegistry[name].description,
      parameters: z.toJSONSchema(toolArgs[name]),
    },
  }));
}

export function summarizeToolArgs(name: string, rawArgs: string): string {
  try {
    const parsed: unknown = JSON.parse(rawArgs);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const rec = parsed as Record<string, unknown>;
      const path = typeof rec.path === "string" ? rec.path : typeof rec.directory === "string" ? rec.directory : typeof rec.query === "string" ? rec.query : typeof rec.name === "string" ? rec.name : "";
      if (path) return `${name}(${path})`;
    }
  } catch {
    // 保留截断后的原始参数
  }
  const compact = rawArgs.replace(/\s+/g, " ").trim();
  return compact.length > 80 ? `${name}(${compact.slice(0, 77)}...)` : `${name}(${compact})`;
}

/** 根据三档权限评估某次工具调用是否可直接放行或须交作者决定。 */
export async function evaluateDeskToolPermission(params: {
  permission: AgentPermission;
  toolName: DeskToolName;
  parsedArgs: unknown;
  goal: string;
  area: WorkspaceArea;
  activePath: string | null;
  route?: AgentSession["preferences"];
  signal?: AbortSignal;
}): Promise<{ allowed: boolean; reviewReason?: string }> {
  const { permission, toolName, parsedArgs, goal, area, activePath, route, signal } = params;
  if (permission === "full") {
    return { allowed: true };
  }
  if (permission === "strict") {
    return { allowed: false };
  }
  // auto 模式：交由独立审查模型逐项评估；失败、无效或未通过一律交作者决定
  if (!route) {
    return { allowed: false, reviewReason: "未配置审批模型，转交作者单次决定。" };
  }
  const denial = await reviewOperation(
    route,
    {
      goal,
      area,
      activePath,
      tool: toolName,
      args: parsedArgs,
      before: undefined,
    },
    signal,
  );
  if (denial === null) {
    return { allowed: true };
  }
  return { allowed: false, reviewReason: denial };
}

function inferChapterOrderFromPath(relPath: string): number | null {
  const match = /(?:第\s*(\d+)\s*章|chapter[\s_-]*(\d+)|^(\d{1,4})[._-\s])/i.exec(
    relPath.split("/").at(-1) ?? relPath,
  );
  const raw = match?.[1] ?? match?.[2] ?? match?.[3];
  if (!raw) return null;
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) ? n : null;
}

export interface DeskToolExecutionResult {
  toolMessageContent: string;
  receipt: DeskToolReceipt;
  proposedChange?: PendingDeskChange;
}

/** 执行一次已获授权的受控工具调用，所有写入仅通过 Rust 变更提议接口生成候选。 */
export async function executeDeskToolCall(params: {
  workId: string;
  area: WorkspaceArea;
  toolCallId: string;
  toolName: DeskToolName;
  rawArgs: string;
  allowedTools: readonly DeskToolName[];
  blindRead: boolean;
  blindCutoffChapter: number | null;
  readOnly: boolean;
}): Promise<DeskToolExecutionResult> {
  const {
    workId,
    area,
    toolCallId,
    toolName,
    rawArgs,
    allowedTools,
    blindRead,
    blindCutoffChapter,
    readOnly,
  } = params;
  const argsSummary = summarizeToolArgs(toolName, rawArgs);

  if (!allowedTools.includes(toolName)) {
    const msg = `工具 ${toolName} 不在本步有效授权目录中，已拒绝。`;
    return {
      toolMessageContent: JSON.stringify({ ok: false, error: msg }),
      receipt: {
        toolCallId,
        toolName,
        argsSummary,
        status: "rejected",
        ok: false,
        outputSummary: msg,
        error: msg,
      },
    };
  }

  let parsedRaw: unknown;
  try {
    parsedRaw = rawArgs.trim() ? JSON.parse(rawArgs) : {};
  } catch {
    const msg = "工具参数不是合法 JSON。";
    return {
      toolMessageContent: JSON.stringify({ ok: false, error: msg }),
      receipt: {
        toolCallId,
        toolName,
        argsSummary,
        status: "failed",
        ok: false,
        outputSummary: msg,
        error: msg,
      },
    };
  }

  const schema = toolArgs[toolName];
  const validated = schema.safeParse(parsedRaw);
  if (!validated.success) {
    const msg = `参数校验失败：${validated.error.issues[0]?.message ?? "invalid args"}`;
    return {
      toolMessageContent: JSON.stringify({ ok: false, error: msg }),
      receipt: {
        toolCallId,
        toolName,
        argsSummary,
        status: "failed",
        ok: false,
        outputSummary: msg,
        error: msg,
      },
    };
  }

  const args = validated.data as Record<string, unknown>;

  if (isWriteDeskTool(toolName) && (readOnly || blindRead)) {
    const msg = "当前作品只读或处于盲读隔离模式，禁止提议写入操作。";
    return {
      toolMessageContent: JSON.stringify({ ok: false, error: msg }),
      receipt: {
        toolCallId,
        toolName,
        argsSummary,
        status: "rejected",
        ok: false,
        outputSummary: msg,
        error: msg,
      },
    };
  }

  // 盲读截止点复验
  if (blindRead && blindCutoffChapter !== null && typeof args.path === "string") {
    const ch = inferChapterOrderFromPath(args.path);
    if (ch !== null && ch > blindCutoffChapter) {
      const msg = `目标路径 ${args.path} 超过盲读截止点（第 ${blindCutoffChapter} 章），已拦截。`;
      return {
        toolMessageContent: JSON.stringify({ ok: false, error: msg }),
        receipt: {
          toolCallId,
          toolName,
          argsSummary,
          status: "rejected",
          ok: false,
          outputSummary: msg,
          error: msg,
        },
      };
    }
  }

  try {
    let payload: unknown;
    let proposedChange: PendingDeskChange | undefined;
    const hostReceiptId = `rcp_${crypto.randomUUID().slice(0, 12)}`;

    switch (toolName) {
      case "read_file": {
        const doc = await agentReadFile(
          workId,
          area,
          String(args.path),
          typeof args.start_line === "number" ? args.start_line : undefined,
          typeof args.end_line === "number" ? args.end_line : undefined,
        );
        payload = {
          path: String(args.path),
          base_hash: doc.hash,
          total_lines: doc.total_lines,
          start_line: doc.start_line,
          end_line: doc.end_line,
          truncated: doc.truncated,
          text: doc.text,
          host_receipt_id: hostReceiptId,
        };
        break;
      }
      case "list_files":
        payload = await agentListFiles(
          workId,
          area,
          typeof args.directory === "string" ? args.directory : null,
        );
        break;
      case "list_directory":
        payload = await agentListDirectory(
          workId,
          area,
          typeof args.directory === "string" ? args.directory : null,
          typeof args.pattern === "string" ? args.pattern : null,
          Boolean(args.recursive),
          typeof args.limit === "number" ? args.limit : null,
        );
        break;
      case "search_text": {
        const [matches, poolHits] = await Promise.all([
          agentSearchText(
            workId,
            area,
            String(args.query),
            Boolean(args.regex),
            Boolean(args.case_sensitive),
            typeof args.directory === "string" ? args.directory : null,
            typeof args.max_matches === "number" ? args.max_matches : null,
          ),
          harnessSearchContextPool(workId, String(args.query), [], blindRead, blindCutoffChapter).catch(
            () => [],
          ),
        ]);
        const staleCount = poolHits.filter((h) => h.stale).length;
        payload = {
          matches,
          index_hits: poolHits.slice(0, 12),
          coverage_warning:
            staleCount > 0 ? `共有 ${staleCount} 条索引记录已过期，请以原文核读为准。` : null,
          host_receipt_id: hostReceiptId,
        };
        break;
      }
      case "get_editor_context":
        payload = getEditorContextSnapshot();
        break;
      case "get_work_overview":
        payload = await agentGetWorkOverview(workId, area);
        break;
      case "search_entries":
        payload = await agentSearchEntries(
          workId,
          area,
          typeof args.query === "string" ? args.query : null,
          typeof args.category === "string" ? args.category : null,
          typeof args.limit === "number" ? args.limit : null,
        );
        break;
      case "find_backlinks":
        payload = await agentFindBacklinks(
          workId,
          area,
          String(args.target),
          typeof args.max_results === "number" ? args.max_results : null,
        );
        break;
      case "check_links":
        payload = await agentCheckLinks(
          workId,
          area,
          typeof args.directory === "string" ? args.directory : null,
          typeof args.max_issues === "number" ? args.max_issues : null,
        );
        break;
      case "count_words":
        payload = await agentCountWords(
          workId,
          area,
          typeof args.path === "string" ? args.path : null,
          Boolean(args.group_by_directory),
        );
        break;
      case "list_snapshots":
        payload = await agentListSnapshots(
          workId,
          area,
          String(args.path),
          typeof args.limit === "number" ? args.limit : null,
        );
        break;
      case "list_annotations":
        payload = await agentListAnnotations(
          workId,
          area,
          typeof args.path === "string" ? args.path : null,
          Boolean(args.include_resolved),
          typeof args.limit === "number" ? args.limit : null,
        );
        break;
      case "add_annotation":
        payload = await agentAddAnnotation(workId, area, {
          file: String(args.path),
          quote: String(args.quote),
          body: String(args.body),
          line_hint: typeof args.line_hint === "number" ? args.line_hint : null,
        });
        break;
      case "list_guides":
        payload = await agentListGuides(workId, area);
        break;
      case "read_guide":
        payload = await agentReadGuide(workId, area, String(args.name_or_path));
        break;
      default: {
        // 所有写入类工具统一生成 Rust 受控变更提议（写入前仍须确认 + 校验 base_hash + 创建快照）
        const changeReq = buildChangeRequest(toolName, args);
        const change = await agentProposeChange(workId, area, changeReq);
        proposedChange = {
          change,
          area,
          toolCallId,
          toolName,
          status: "pending",
        };
        payload = {
          status: "pending_user_approval",
          change_id: change.id,
          kind: change.kind,
          path: change.path,
          diff_preview: (change.diff ?? "").slice(0, 1200),
          host_receipt_id: hostReceiptId,
        };
        break;
      }
    }

    const serialized = serializeToolResult(payload);
    return {
      toolMessageContent: serialized,
      receipt: {
        toolCallId,
        toolName,
        argsSummary,
        status: proposedChange ? "proposed" : "executed",
        ok: true,
        outputSummary: proposedChange
          ? `已生成待确认变更：${proposedChange.change.path}`
          : serialized.slice(0, 180),
        hostReceiptId,
        ...(proposedChange
          ? { changeId: proposedChange.change.id, targetPath: proposedChange.change.path }
          : {}),
      },
      ...(proposedChange ? { proposedChange } : {}),
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      toolMessageContent: JSON.stringify({ ok: false, error: msg }),
      receipt: {
        toolCallId,
        toolName,
        argsSummary,
        status: "failed",
        ok: false,
        outputSummary: msg,
        error: msg,
      },
    };
  }
}

function buildChangeRequest(
  toolName: (typeof DESK_WRITE_TOOLS)[number],
  args: Record<string, unknown>,
): AgentChangeRequest {
  switch (toolName) {
    case "propose_patch":
      return {
        kind: "patch",
        path: String(args.path),
        base_hash: String(args.base_hash),
        edits: args.edits as { old_text: string; new_text: string }[],
      };
    case "propose_edit":
      return {
        kind: "edit",
        path: String(args.path),
        base_hash: String(args.base_hash),
        content: String(args.content),
      };
    case "propose_frontmatter_edit":
      return {
        kind: "frontmatter_edit",
        path: String(args.path),
        base_hash: String(args.base_hash),
        set: toFrontmatterEntries(
          args.set as Record<string, string | number | boolean | string[]> | undefined,
        ),
        remove: (args.remove as string[] | undefined) ?? [],
      };
    case "propose_create_file":
      return {
        kind: "create",
        name: String(args.name),
        directory: typeof args.directory === "string" ? args.directory : null,
        content: String(args.content),
      };
    case "propose_rename_or_move":
      return {
        kind: "rename_or_move",
        path: String(args.path),
        destination: String(args.destination),
        base_hash: String(args.base_hash),
      };
    case "propose_create_directory":
      return {
        kind: "create_directory",
        path: String(args.path),
      };
    case "propose_restore_snapshot":
      return {
        kind: "restore_snapshot",
        path: String(args.path),
        snapshot_id: String(args.snapshot_id),
        base_hash: String(args.base_hash),
      };
    case "delete_file":
      return {
        kind: "trash",
        path: String(args.path),
        base_hash: String(args.base_hash),
      };
  }
}
