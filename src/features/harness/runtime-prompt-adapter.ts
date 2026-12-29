/**
 * 将前端 `useHarnessStore` 的真实岗位、助手、七层记忆、分层技能、压缩交接与工具列表
 * 装配为阶段二 `assembleRuntimePrompt` 所需输入，供「本书分工工作台实时预览」与
 * 「统一编辑室执行主循环」共用，彻底保证预览与实际执行同源。
 */

import type {
  HarnessAssistant,
  HarnessAssignment,
  HarnessMemoryItem,
  HarnessSkillItem,
  HarnessWorkRole,
} from "../../ipc/client";
import {
  assembleRuntimePrompt,
  type AssembledRuntimePrompt,
  type RuntimeMaterialExcerpt,
  type RuntimeMemoryItem,
  type RuntimeSkillItem,
  type StructuredHandoff,
} from "../agent/runtime/context-engine";
import type { CapabilityAction, ToolSpec } from "../agent/runtime/contracts";

export interface BuildRuntimePromptParams {
  workId: string;
  roleKind: "editor_in_chief" | "standard";
  role: Pick<
    HarnessWorkRole,
    "id" | "name" | "responsibilities" | "custom_prompt" | "deliverable_spec"
  > | null;
  fallbackRoleName: string;
  assistant: Pick<HarnessAssistant, "id" | "display_name" | "personal_instructions"> | null;
  fallbackAssistantName: string;
  assignment: Pick<HarnessAssignment, "id" | "slot_key" | "display_alias"> | null;
  taskType: string;
  goalText: string;
  extraConstraints?: string[];
  blindRead?: boolean;
  blindCutoffChapter?: number | null;
  studioMemories: HarnessMemoryItem[];
  workMemories: HarnessMemoryItem[];
  /** 委托目标层与当前话题草稿层记忆（七层记忆第 6、7 层） */
  ephemeralMemories?: RuntimeMemoryItem[];
  skills: HarnessSkillItem[];
  /** 已按需加载正文的技能体（skillId -> markdown body） */
  loadedSkillBodies?: Record<string, string>;
  toolNames: string[];
  approvalMode?: "strict" | "auto" | "full";
  handoff?: StructuredHandoff | null;
  evidencePath?: string | null;
  evidenceSummary?: string | null;
  evidenceVersion?: string | null;
  windowTokens?: number;
}

function normalizeMemoryScope(
  raw: string,
): RuntimeMemoryItem["scopeKind"] {
  switch (raw) {
    case "author":
    case "assistant":
    case "work":
    case "work_role":
    case "assignment":
    case "goal":
    case "thread":
      return raw;
    default:
      return "work";
  }
}

function normalizeMemoryStatus(
  raw: string,
): RuntimeMemoryItem["status"] {
  switch (raw) {
    case "active":
    case "candidate":
    case "excluded":
    case "needs_review":
    case "superseded":
    case "forgotten":
      return raw;
    default:
      return "candidate";
  }
}

/** 按 4B 规则过滤与去重分层技能：先隔离开关与作用域，再按最高修订版本解析，最后按需注入正文。 */
export function resolveScopedSkills(params: {
  skills: HarnessSkillItem[];
  workId: string;
  roleId?: string | null;
  assignmentId?: string | null;
  explicitSkillIds?: ReadonlySet<string>;
  loadedSkillBodies?: Record<string, string>;
}): RuntimeSkillItem[] {
  const { skills, workId, roleId, assignmentId, explicitSkillIds, loadedSkillBodies } = params;
  const dedup = new Map<string, HarnessSkillItem>();

  for (const s of skills) {
    if (!s.enabled) continue;
    const scope = s.owner_scope_kind;
    const visible =
      scope === "studio" ||
      scope === "assistant" ||
      scope === "work" ||
      (scope === "work_role" && !!roleId) ||
      (scope === "assignment" && !!assignmentId) ||
      scope === "step" ||
      scope === "task";
    if (!visible) continue;

    const key = s.name.trim().toLowerCase() || s.id;
    const existing = dedup.get(key);
    // 同名技能优先更高修订版本，或更具体的作用域（assignment > work_role > work > studio）
    const scopeRank = (k: string) =>
      k === "task" || k === "step"
        ? 5
        : k === "assignment"
          ? 4
          : k === "work_role"
            ? 3
            : k === "work"
              ? 2
              : 1;
    if (
      !existing ||
      scopeRank(s.owner_scope_kind) > scopeRank(existing.owner_scope_kind) ||
      (scopeRank(s.owner_scope_kind) === scopeRank(existing.owner_scope_kind) &&
        s.revision > existing.revision)
    ) {
      dedup.set(key, s);
    }
  }

  return [...dedup.values()].slice(0, 12).map((s) => {
    const explicit = explicitSkillIds?.has(s.id) ?? false;
    const loadedBody = loadedSkillBodies?.[s.id];
    const body = loadedBody
      ? `${s.description ? `${s.description}\n` : ""}${loadedBody}`
      : s.description;
    return {
      skillId: s.id,
      revision: s.revision,
      name: s.name,
      body,
      required: s.trigger_mode === "always",
      explicit,
      selectionReason: explicit ? "explicit_selected" : `${s.source_kind}:${s.owner_scope_kind}`,
      ownerWorkId: s.owner_scope_kind === "work" ? workId : null,
      disclosureChapterOrder: null,
      containsSpoilerContext: false,
    };
  });
}

export function buildLiveRuntimePrompt(
  params: BuildRuntimePromptParams,
): AssembledRuntimePrompt {
  const blindRead = params.blindRead === true;
  const roleName = params.role?.name ?? params.fallbackRoleName;
  const assistantName =
    params.assignment?.display_alias ??
    params.assistant?.display_name ??
    params.fallbackAssistantName;

  const registeredTools: ToolSpec[] = params.toolNames.map((name) => {
    const isWrite = name.startsWith("propose_") || name.startsWith("delete_");
    return {
      capabilityId: name,
      name,
      description: name,
      requiredActions: [isWrite ? "write" : "read"],
      sideEffecting: isWrite,
      spoilerSensitive: name === "search_text" || name === "get_work_overview" || name === "search_entries",
    };
  });

  const runtimeSkills = resolveScopedSkills({
    skills: params.skills,
    workId: params.workId,
    roleId: params.role?.id ?? null,
    assignmentId: params.assignment?.id ?? null,
    ...(params.loadedSkillBodies ? { loadedSkillBodies: params.loadedSkillBodies } : {}),
  });

  // 严格过滤七层记忆：仅注入 active 且属于当前作品/角色/任职/助手作用域的条目，严禁复活 forgotten/excluded
  const runtimeMemories: RuntimeMemoryItem[] = [
    ...params.studioMemories
      .filter((m) => {
        if (m.status !== "active") return false;
        if (m.scope_kind === "author") return true;
        if (m.scope_kind === "assistant") return m.owner_id === params.assistant?.id;
        return false;
      })
      .map(
        (m): RuntimeMemoryItem => ({
          id: m.id,
          revision: m.revision,
          scopeKind: m.scope_kind === "assistant" ? "assistant" : "author",
          ownerId: m.owner_id,
          workId: null,
          topic: m.topic,
          statement: m.statement,
          status: normalizeMemoryStatus(m.status),
          applicableTaskTypes: [],
          disclosureChapterOrder: null,
          spoilerSensitive: false,
        }),
      ),
    ...params.workMemories
      .filter((m) => {
        if (m.status !== "active") return false;
        const scope = normalizeMemoryScope(m.scope_kind);
        if (scope === "work") return true;
        if (scope === "work_role") return !!params.role && m.owner_id === params.role.id;
        if (scope === "assignment") return !!params.assignment && m.owner_id === params.assignment.id;
        if (scope === "goal" || scope === "thread") return true;
        return false;
      })
      .map(
        (m): RuntimeMemoryItem => ({
          id: m.id,
          revision: m.revision,
          scopeKind: normalizeMemoryScope(m.scope_kind),
          ownerId: m.owner_id,
          workId: params.workId,
          topic: m.topic,
          statement: m.statement,
          status: normalizeMemoryStatus(m.status),
          applicableTaskTypes: [],
          disclosureChapterOrder: null,
          spoilerSensitive: false,
        }),
      ),
    ...(params.ephemeralMemories ?? []).filter((m) => m.status === "active"),
  ];

  const materials: RuntimeMaterialExcerpt[] = params.evidenceSummary
    ? [
        {
          evidenceId: "evd_live_active",
          workId: params.workId,
          sourcePath: params.evidencePath ?? "正文/当前文稿.md",
          sourceVersion: params.evidenceVersion ?? "live",
          chapterOrder: blindRead ? 1 : null,
          spoilerTagged: false,
          required: false,
          content: params.evidenceSummary,
        },
      ]
    : [];

  const effectiveActions: CapabilityAction[] = params.toolNames.length
    ? params.toolNames.some((n) => n.startsWith("propose_") || n.startsWith("delete_"))
      ? ["read", "search", "propose", "write"]
      : ["read", "search"]
    : [];

  return assembleRuntimePrompt({
    assemblyId: `pas_${Date.now()}`,
    contextSnapshotId: `ctx_${Date.now()}`,
    workId: params.workId,
    workRevision: 1,
    taskType: params.taskType,
    role: {
      workRoleId: params.role?.id ?? `wrl_${params.roleKind}`,
      kind: params.roleKind,
      name: roleName,
      templateRevision: 1,
      professionalPrompt: params.role?.responsibilities ?? "",
      customPrompt: params.role?.custom_prompt ?? "",
      responsibilities: params.role?.responsibilities ?? "",
      deliverableSpec: params.role?.deliverable_spec ?? "",
      handoffSummary: "",
      revision: 1,
    },
    assistant: {
      assistantId: params.assistant?.id ?? "ast_default",
      displayName: assistantName,
      personaRevision: 1,
      personaMarkdown: params.assistant?.personal_instructions ?? "",
      personalInstructions: params.assistant?.personal_instructions ?? "",
      blindReadClean: blindRead,
    },
    assignment: params.assignment
      ? {
          assignmentId: params.assignment.id,
          slotKey: params.assignment.slot_key,
          customInstructions: "",
          revision: 1,
        }
      : null,
    goalText: params.goalText,
    goalRevision: 1,
    immutableAuthorConstraints: params.extraConstraints ?? [],
    visibility: {
      workId: params.workId,
      workInstanceId: `wki_${params.workId}`,
      allowedPrefixes: [],
      cutoffChapter: blindRead ? `第 ${params.blindCutoffChapter ?? 1} 章` : null,
      cutoffChapterOrder: blindRead ? (params.blindCutoffChapter ?? 1) : null,
      blindRead,
    },
    toolGrant: {
      toolGrantId: "tgr_live",
      workId: params.workId,
      workInstanceId: `wki_${params.workId}`,
      workInstanceGeneration: 1,
      approvalMode: params.approvalMode ?? "strict",
      effectiveActions,
      invalidatedBy: [],
    },
    registeredTools,
    skills: runtimeSkills,
    memories: runtimeMemories,
    materials,
    handoff: params.handoff ?? null,
    window: {
      windowTokens: params.windowTokens ?? 64_000,
      reservedOutputTokens: 4_096,
      safetyMarginTokens: 1_024,
      softThresholdPercent: 80,
    },
  });
}

export function renderAssembledSystemText(assembled: AssembledRuntimePrompt): string {
  return assembled.segments
    .map((seg) => seg.text.trim())
    .filter(Boolean)
    .join("\n\n");
}
