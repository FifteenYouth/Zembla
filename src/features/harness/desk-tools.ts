import { useAgentProfiles, usePreferences } from "../settings/store";
import { useHarnessStore } from "./store";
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
  agentRunCommand,
  agentCancelCommand,
  agentWebFetch,
  agentWebSearch,
  getWebSearchSettings,
  harnessSaveStudioMemory,
  harnessUpdateMemoryStatus,
  harnessSaveWorkMemory,
  agentProjectMemory,
  agentReadSnapshot,
  agentDiffSnapshots,
  agentCreateWorkCheckpoint,
  agentResolveAnnotation,
  agentListMaterials,
  agentExtractMaterial,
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
import {
  useInteractionStore,
  type InteractionRequest,
  type ParticipantOption,
} from "./interaction-state";
import { inferChapterOrderFromPath } from "./runtime-prompt-adapter";

export const DESK_READ_TOOLS = [
  "ask_user",
  "update_plan",
  "navigate_to",
  "read_snapshot",
  "diff_snapshots",
  "list_materials",
  "extract_material",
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
  "list_files",
  "list_directory",
  "get_editor_context",
  "count_words",
] as const satisfies readonly ToolName[];

const CUTOFF_SPOILER_TOOLS = new Set<DeskToolName>([
  "search_text",
  "get_work_overview",
  "search_entries",
  "find_backlinks",
  "check_links",
]);

export const DESK_REVIEW_TOOLS = [
  ...DESK_READ_TOOLS,
  "add_annotation",
  "resolve_annotation",
  "create_work_checkpoint",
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

export const F2_TOOLS = [
  "web_search",
  "web_fetch",
  "delegate_agents",
  "delegate_research",
  "delegate_guide",
  "run_command",
  "record_project_passage",
  "propose_work_decision",
  "update_agent_memory",
] as const satisfies readonly ToolName[];
export type DelegationTool = "delegate_agents" | "delegate_research" | "delegate_guide";
export type Delegate = (name: DelegationTool, args: unknown) => Promise<unknown>;
export type DeskToolName =
  | (typeof F2_TOOLS)[number]
  | (typeof DESK_READ_TOOLS)[number]
  | (typeof DESK_REVIEW_TOOLS)[number]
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
  baseHash?: string;
  receiptConfirmed?: boolean;
  status: "pending" | "reconciling" | "applied" | "discarded" | "stale";
  error?: string;
}

export function isWriteDeskTool(name: string): name is (typeof DESK_WRITE_TOOLS)[number] {
  return (DESK_WRITE_TOOLS as readonly string[]).includes(name);
}

/** 按当前委托、参与者身份、剧透截止点与只读状态计算本步允许暴露的工具集合。 */
export function resolveDeskTools(params: {
  workId: string;
  studioId: string;
  req: InteractionRequest;
  person: ParticipantOption;
  blindRead: boolean;
  storyCutoffChapter?: number | null;
  readOnly: boolean;
}): DeskToolName[] {
  const { workId, studioId, person, blindRead, storyCutoffChapter, readOnly } = params;
  if (workId === studioId || person.kind === "author") return [];
  if (storyCutoffChapter != null || blindRead) return [...DESK_BLIND_READ_TOOLS];
  if (readOnly) return [...DESK_READ_TOOLS];
  return [
    ...DESK_REVIEW_TOOLS,
    ...DESK_WRITE_TOOLS,
    ...F2_TOOLS.filter((n) => n !== "run_command" || usePreferences.getState().prefs.shell),
  ];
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
      const path =
        typeof rec.path === "string"
          ? rec.path
          : typeof rec.directory === "string"
            ? rec.directory
            : typeof rec.query === "string"
              ? rec.query
              : typeof rec.name === "string"
                ? rec.name
                : "";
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

export interface DeskToolExecutionResult {
  toolMessageContent: string;
  receipt: DeskToolReceipt;
  proposedChange?: PendingDeskChange;
}

/** 执行一次已获授权的受控工具调用，所有写入仅通过 Rust 变更提议接口生成候选。 */
export async function executeDeskToolCall(params: {
  researchOnly?: boolean;
  workId: string;
  area: WorkspaceArea;
  toolCallId: string;
  toolName: DeskToolName;
  rawArgs: string;
  allowedTools: readonly DeskToolName[];
  blindRead: boolean;
  blindCutoffChapter: number | null;
  readOnly: boolean;
  navigate?: (
    path: string,
    line?: number,
  ) => Promise<{ opened: boolean; error?: string | undefined }>;
  answer?: string;
  signal?: AbortSignal;
  delegate?: Delegate;
  assistantId?: string | undefined;
  authorConfirmed?: boolean;
  observed?: readonly { path: string; hash: string; first: number; last: number }[];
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
  const cutoff = blindCutoffChapter;

  if (
    (readOnly &&
      !(params.researchOnly && (toolName === "web_search" || toolName === "web_fetch")) &&
      !(DESK_READ_TOOLS as readonly string[]).includes(toolName)) ||
    ((blindRead || cutoff !== null) &&
      !(DESK_BLIND_READ_TOOLS as readonly string[]).includes(toolName))
  ) {
    const msg = "当前作品只读或存在剧透截止点隔离，禁止提议写入操作。";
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

  // 剧情截止点复验（与同行可见性正交，独立生效）
  if (cutoff !== null) {
    if (CUTOFF_SPOILER_TOOLS.has(toolName)) {
      const msg = `工具 ${toolName} 可能暴露第 ${cutoff} 章之后的剧透信息，已按截止点拦截。`;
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
    if (typeof args.path === "string") {
      const ch = inferChapterOrderFromPath(args.path);
      if (ch !== null && ch > cutoff) {
        const msg = `目标路径 ${args.path} 超过剧透截止点（第 ${cutoff} 章），已拦截。`;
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
    if (typeof args.directory === "string") {
      const ch = inferChapterOrderFromPath(args.directory);
      if (ch !== null && ch > cutoff) {
        const msg = `目标目录 ${args.directory} 超过剧透截止点（第 ${cutoff} 章），已拦截。`;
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
  }

  try {
    let payload: unknown;
    let proposedChange: PendingDeskChange | undefined;
    const hostReceiptId = `rcp_${crypto.randomUUID().slice(0, 12)}`;

    switch (toolName) {
      case "web_search":
      case "web_fetch": {
        if (!(await getWebSearchSettings()).settings.enabled) throw Error("联网考据已停用。");
        params.signal?.throwIfAborted();
        if (toolName === "web_search") {
          const a = toolArgs.web_search.parse(args);
          payload = await agentWebSearch(workId, a.query, a.max_results);
        } else {
          const a = toolArgs.web_fetch.parse(args);
          payload = await agentWebFetch(workId, a.url, a.max_chars);
        }
        break;
      }
      case "run_command": {
        if (!usePreferences.getState().prefs.shell || !params.signal)
          throw Error("本机命令未启用或缺少取消句柄。");
        const a = toolArgs.run_command.parse(args);
        const runId = crypto.randomUUID();
        const cancel = () => void agentCancelCommand(runId).catch(() => {});
        params.signal.throwIfAborted();
        params.signal.addEventListener("abort", cancel, { once: true });
        try {
          const result = await agentRunCommand(
            workId,
            area,
            a.command,
            a.cwd ?? null,
            a.timeout_seconds ?? null,
            runId,
          );
          if (result.cancelled || result.timed_out || result.exit_code !== 0)
            throw Error(serializeToolResult(result));
          payload = result;
        } finally {
          params.signal.removeEventListener("abort", cancel);
        }
        break;
      }
      case "delegate_agents":
      case "delegate_research":
      case "delegate_guide":
        if (!params.delegate) throw Error("本次委托不能再分派。");
        payload = await params.delegate(toolName, args);
        break;
      case "record_project_passage": {
        const a = toolArgs.record_project_passage.parse(args);
        if (
          a.start_line > a.end_line ||
          !params.observed?.some(
            (r) =>
              r.path === a.path &&
              r.hash === a.base_hash &&
              r.first <= a.start_line &&
              r.last >= a.end_line,
          )
        )
          throw Error("先核读同一版本的原文行。");
        await agentProjectMemory(workId, 4000, a, false);
        payload = { recorded: true, path: a.path, base_hash: a.base_hash };
        break;
      }
      case "propose_work_decision": {
        if (!params.authorConfirmed) throw Error("作品决定须由作者确认。");
        const a = toolArgs.propose_work_decision.parse(args);
        const existing = useHarnessStore
          .getState()
          .workOverviews[workId]?.memories.find(
            (m) =>
              m.scope_kind === "work" &&
              m.topic === "作品决定" &&
              m.statement === a.content &&
              m.status === "active",
          );
        const saved =
          existing ??
          (await harnessSaveWorkMemory({
            expected_work_id: workId,
            scope_kind: "work",
            owner_id: workId,
            topic: "作品决定",
            statement: a.content,
            status: "active",
          }));
        await useHarnessStore.getState().loadWork(workId);
        payload = { id: saved.id, status: saved.status };
        break;
      }
      case "update_agent_memory": {
        const a = toolArgs.update_agent_memory.parse(args);
        const mode = useAgentProfiles.getState().memoryMode;
        if (!params.authorConfirmed && (mode !== "free" || a.operation === "replace"))
          throw Error("个人记忆需要作者另行确认。");
        const studio = useHarnessStore.getState().studio;
        const owner = a.target === "user" ? studio?.studio_id : params.assistantId;
        if (!owner || !studio) throw Error("缺少记忆归属。");
        const scope = a.target === "user" ? "author" : "assistant";
        const prior = studio.memories.filter(
          (m) =>
            m.scope_kind === scope &&
            m.owner_id === owner &&
            m.topic === a.reason &&
            m.status === "active",
        );
        if (a.operation === "replace" && prior.length !== 1)
          throw Error("无法唯一定位待替代的记忆主题。");
        const saved = await harnessSaveStudioMemory(scope, owner, a.reason, a.content);
        if (a.operation === "replace" && prior[0])
          await harnessUpdateMemoryStatus("studio", null, prior[0].id, "superseded");
        await useHarnessStore.getState().loadStudio();
        payload = { id: saved.id, status: saved.status };
        break;
      }
      case "ask_user":
        if (params.answer === undefined) throw Error("尚未获得作者答复");
        payload = { question: args.question, answer: params.answer, skipped: !params.answer };
        break;
      case "update_plan":
        payload = validated.data;
        break;
      case "navigate_to": {
        if (!params.navigate) throw Error("稿纸不可用");
        const result = await params.navigate(
          String(args.path),
          typeof args.line === "number" ? args.line : undefined,
        );
        if (!result.opened) throw Error(result.error ?? "无法定位");
        payload = result;
        break;
      }
      case "read_snapshot": {
        const a = toolArgs.read_snapshot.parse(args);
        payload = await agentReadSnapshot(workId, area, a.snapshot_id, a.start_line, a.end_line);
        break;
      }
      case "diff_snapshots": {
        const a = toolArgs.diff_snapshots.parse(args);
        payload = await agentDiffSnapshots(
          workId,
          area,
          a.path,
          a.from_snapshot_id,
          a.to_snapshot_id,
        );
        break;
      }
      case "create_work_checkpoint":
        payload = await agentCreateWorkCheckpoint(workId, area, String(args.label));
        break;
      case "resolve_annotation": {
        const a = toolArgs.resolve_annotation.parse(args);
        payload = await agentResolveAnnotation(workId, area, a.annotation_id, a.resolved);
        break;
      }
      case "list_materials":
        payload = await agentListMaterials(workId, toolArgs.list_materials.parse(args).shelf);
        break;
      case "extract_material": {
        const a = toolArgs.extract_material.parse(args);
        payload = await agentExtractMaterial(workId, a.path, a.start_line, a.end_line);
        break;
      }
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
      case "list_files": {
        const files = await agentListFiles(
          workId,
          area,
          typeof args.directory === "string" ? args.directory : null,
        );
        payload =
          cutoff !== null
            ? files.filter((p) => {
                const ch = inferChapterOrderFromPath(p);
                return ch === null || ch <= cutoff;
              })
            : files;
        break;
      }
      case "list_directory": {
        const listing = await agentListDirectory(
          workId,
          area,
          typeof args.directory === "string" ? args.directory : null,
          typeof args.pattern === "string" ? args.pattern : null,
          Boolean(args.recursive),
          typeof args.limit === "number" ? args.limit : null,
        );
        payload =
          cutoff !== null
            ? {
                ...listing,
                entries: listing.entries.filter((entry) => {
                  const pathOrder = inferChapterOrderFromPath(entry.path);
                  const titleOrder = entry.title ? inferChapterOrderFromPath(entry.title) : null;
                  return (
                    (pathOrder === null || pathOrder <= cutoff) &&
                    (titleOrder === null || titleOrder <= cutoff)
                  );
                }),
              }
            : listing;
        break;
      }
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
          harnessSearchContextPool(
            workId,
            String(args.query),
            [],
            blindRead,
            blindCutoffChapter,
          ).catch(() => []),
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
      case "get_editor_context": {
        const focusWorkId = useInteractionStore.getState().editorFocus?.workId ?? null;
        if (focusWorkId !== workId) {
          payload = {
            active_path: null,
            mode: "edit",
            dirty: false,
            read_only: readOnly,
            selection_text: null,
            selection_start_line: null,
            selection_end_line: null,
            surrounding_context: null,
            cross_work_isolated: true,
            host_receipt_id: hostReceiptId,
          };
          break;
        }
        const snap = getEditorContextSnapshot();
        const activeOrder = snap.active_path ? inferChapterOrderFromPath(snap.active_path) : null;
        if (cutoff !== null && activeOrder !== null && activeOrder > cutoff) {
          payload = {
            active_path: null,
            mode: snap.mode,
            dirty: false,
            read_only: snap.read_only,
            selection_text: null,
            selection_start_line: null,
            selection_end_line: null,
            surrounding_context: null,
            story_cutoff_isolated: true,
            host_receipt_id: hostReceiptId,
          };
          break;
        }
        payload = { ...snap, host_receipt_id: hostReceiptId };
        break;
      }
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
          ...(typeof args.base_hash === "string" ? { baseHash: args.base_hash } : {}),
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
          : ["update_plan", "run_command", "web_search", "web_fetch"].includes(toolName)
            ? serialized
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
