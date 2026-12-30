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
import type {
  CapabilityAction,
  MemoryInheritance,
  PeerVisibility,
  ToolSpec,
} from "../agent/runtime/contracts";

const CHINESE_DIGITS: Record<string, number> = {
  零: 0,
  〇: 0,
  一: 1,
  二: 2,
  两: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
};

function parseChineseInt(raw: string): number | null {
  let total = 0;
  let current = 0;
  for (const ch of raw) {
    if (ch in CHINESE_DIGITS) {
      current = CHINESE_DIGITS[ch]!;
    } else if (ch === "十") {
      total += (current || 1) * 10;
      current = 0;
    } else if (ch === "百") {
      total += (current || 1) * 100;
      current = 0;
    } else if (ch === "千") {
      total += (current || 1) * 1000;
      current = 0;
    } else {
      return null;
    }
  }
  const result = total + current;
  return result > 0 ? result : null;
}

/** 从作品相对路径推断章节顺序号（支持阿拉伯与中文数字章节名）。 */
export function inferChapterOrderFromPath(relPath: string): number | null {
  const fileName = relPath.split(/[\\/]/).at(-1) ?? relPath;
  const arabic = /(?:第\s*(\d+)\s*章|chapter[\s_-]*(\d+)|^(\d{1,4})[._\-\s])/i.exec(fileName);
  const rawArabic = arabic?.[1] ?? arabic?.[2] ?? arabic?.[3];
  if (rawArabic) {
    const n = Number.parseInt(rawArabic, 10);
    return Number.isFinite(n) && n > 0 ? n : null;
  }
  const cn = /第\s*([零〇一二两三四五六七八九十百千]+)\s*章/.exec(fileName);
  if (cn?.[1]) {
    return parseChineseInt(cn[1]);
  }
  return null;
}

export interface BuildRuntimePromptParams {
  workId: string;
  roleKind: "editor_in_chief" | "standard";
  role: Pick<
    HarnessWorkRole,
    "role_template_id" | "id" | "name" | "responsibilities" | "custom_prompt" | "deliverable_spec"
  > | null;
  fallbackRoleName: string;
  assistant: Pick<HarnessAssistant, "id" | "display_name" | "personal_instructions"> | null;
  fallbackAssistantName: string;
  persona?: string;
  stepId?: string | null;
  studioId?: string | null;
  explicitSkillIds?: ReadonlySet<string>;
  assignment: Pick<
    HarnessAssignment,
    "id" | "slot_key" | "display_alias" | "custom_instructions"
  > | null;
  taskType: string;
  goalText: string;
  goalId?: string | null;
  threadId?: string | null;
  extraConstraints?: string[];
  peerVisibility?: PeerVisibility;
  storyCutoffChapter?: number | null;
  storyCutoffAnchor?: string | null;
  memoryInheritance?: MemoryInheritance;
  revokedOrForgottenKeys?: ReadonlySet<string>;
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
  reservedOutputTokens?: number;
  softThresholdPercent?: number;
}

function normalizeMemoryScope(raw: string): RuntimeMemoryItem["scopeKind"] {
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

function normalizeMemoryStatus(raw: string): RuntimeMemoryItem["status"] {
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
  assistantId?: string | null;
  roleTemplateId?: string | null;
  stepId?: string | null;
  threadId?: string | null;
  studioId?: string | null;
  reasons?: string[];
  assignmentId?: string | null;
  explicitSkillIds?: ReadonlySet<string>;
  loadedSkillBodies?: Record<string, string>;
}): RuntimeSkillItem[] {
  const { skills, workId, roleId, assignmentId, explicitSkillIds, loadedSkillBodies } = params;
  const dedup = new Map<string, HarnessSkillItem>();

  const normalizeSkillScope = (raw: string) =>
    raw.replace("workrole", "work_role").replace("roletemplate", "role_template");

  for (const s of skills) {
    const scope = normalizeSkillScope(s.owner_scope_kind);
    const targets: Record<string, string | null | undefined> = {
      studio: params.studioId,
      assistant: params.assistantId,
      work: workId,
      role_template: params.roleTemplateId,
      work_role: roleId,
      assignment: assignmentId,
      step: params.stepId,
      thread: params.threadId,
      task: params.threadId,
    };
    const target = targets[scope];
    const visible =
      (scope === "studio" && !s.owner_scope_id) || (!!target && s.owner_scope_id === target);
    if (!s.enabled || !visible || (s.trigger_mode === "manual" && !explicitSkillIds?.has(s.id))) {
      params.reasons?.push(
        s.id + " · " + (!s.enabled ? "disabled" : !visible ? "scope" : "manual"),
      );
      continue;
    }
    const key = s.id;
    const normalizedItem: HarnessSkillItem = { ...s, owner_scope_kind: scope };
    const existing = dedup.get(key);
    // 同一个稳定 ID 优先更具体的绑定（使用规范化后的作用域），名称不参与去重。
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
      scopeRank(normalizedItem.owner_scope_kind) > scopeRank(existing.owner_scope_kind) ||
      (scopeRank(normalizedItem.owner_scope_kind) === scopeRank(existing.owner_scope_kind) &&
        normalizedItem.revision > existing.revision)
    ) {
      dedup.set(key, normalizedItem);
    }
  }

  const isReq = (s: HarnessSkillItem) => Boolean(s.required || s.trigger_mode === "always");
  const sorted = [...dedup.values()].sort((a, b) => {
    const reqDiff = Number(isReq(b)) - Number(isReq(a));
    if (reqDiff !== 0) return reqDiff;
    const expDiff =
      Number(explicitSkillIds?.has(b.id) ?? false) - Number(explicitSkillIds?.has(a.id) ?? false);
    if (expDiff !== 0) return expDiff;
    return (b.priority ?? 0) - (a.priority ?? 0);
  });
  const requiredItems = sorted.filter(isReq);
  const optionalItems = sorted.filter((s) => !isReq(s));
  const selected = [...requiredItems, ...optionalItems.slice(0, Math.max(0, 12 - requiredItems.length))];

  return selected.map((s) => {
    params.reasons?.push(s.id + " · " + s.owner_scope_kind + " v" + s.revision);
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
      required: isReq(s),
      explicit,
      selectionReason: explicit ? "explicit_selected" : `${s.source_kind}:${s.owner_scope_kind}`,
      ownerWorkId: s.owner_scope_kind === "work" ? workId : null,
      disclosureChapterOrder: null,
      containsSpoilerContext: false,
    };
  });
}

export function buildLiveRuntimePrompt(params: BuildRuntimePromptParams): AssembledRuntimePrompt {
  const resolvedCutoff =
    params.storyCutoffChapter !== undefined
      ? params.storyCutoffChapter
      : (params.blindCutoffChapter ?? null);
  const resolvedBlind = params.blindRead === true || resolvedCutoff !== null;
  const resolvedMemoryInheritance: MemoryInheritance =
    params.memoryInheritance ?? (resolvedBlind ? "isolated" : "inherit");
  const resolvedPeerVisibility: PeerVisibility = params.peerVisibility ?? "shared";
  const revokedKeys = params.revokedOrForgottenKeys;
  const roleName = params.role?.name ?? params.fallbackRoleName;
  const assistantName =
    params.assignment?.display_alias ??
    params.assistant?.display_name ??
    params.fallbackAssistantName;

  const registeredTools: ToolSpec[] = params.toolNames.map((name) => {
    const action: CapabilityAction = name.startsWith("web_")
      ? "network"
      : name === "run_command"
        ? "shell"
        : name.startsWith("delegate_")
          ? "collaborate"
          : name.startsWith("propose_") ||
              [
                "delete_file",
                "resolve_annotation",
                "add_annotation",
                "create_work_checkpoint",
                "record_project_passage",
                "update_agent_memory",
              ].includes(name)
            ? "write"
            : "read";
    const isWrite = action !== "read";
    return {
      capabilityId: name,
      name,
      description: name,
      requiredActions: [action],
      sideEffecting: isWrite,
      spoilerSensitive:
        name === "search_text" || name === "get_work_overview" || name === "search_entries",
    };
  });

  const runtimeSkills = resolveScopedSkills({
    skills: params.skills,
    studioId: params.studioId ?? null,
    assistantId: params.assistant?.id ?? null,
    roleTemplateId: params.role?.role_template_id ?? null,
    stepId: params.stepId ?? null,
    threadId: params.threadId ?? null,
    ...(params.explicitSkillIds ? { explicitSkillIds: params.explicitSkillIds } : {}),
    workId: params.workId,
    roleId: params.role?.id ?? null,
    assignmentId: params.assignment?.id ?? null,
    ...(params.loadedSkillBodies ? { loadedSkillBodies: params.loadedSkillBodies } : {}),
  });

  // 严格过滤七层记忆：按记忆继承开关、归属作用域与目标/话题 ID 精确匹配，严禁复活 forgotten/excluded
  const isRevoked = (id: string) => revokedKeys?.has(`memory:${id}`) ?? false;
  const isolateMemory = resolvedMemoryInheritance === "isolated";
  const allowedWorkMemory = (m: {
    status: string;
    id: string;
    scope_kind: string;
    owner_id: string;
  }): boolean => {
    if (m.status !== "active" || isRevoked(m.id)) return false;
    const scope = normalizeMemoryScope(m.scope_kind);
    if (scope === "work") return m.owner_id === "" || m.owner_id === params.workId;
    if (scope === "work_role") return !!params.role && m.owner_id === params.role.id;
    if (scope === "assignment") return !!params.assignment && m.owner_id === params.assignment.id;
    if (scope === "goal") return !!params.goalId && m.owner_id === params.goalId;
    if (scope === "thread") return !!params.threadId && m.owner_id === params.threadId;
    return false;
  };
  const runtimeMemories: RuntimeMemoryItem[] = [
    ...(isolateMemory
      ? []
      : params.studioMemories
          .filter((m) => {
            if (m.status !== "active" || isRevoked(m.id)) return false;
            if (m.scope_kind === "author") return true;
            if (m.scope_kind === "assistant") return m.owner_id === params.assistant?.id;
            return false;
          })
          .map((m): RuntimeMemoryItem => ({
            id: m.id,
            revision: m.revision,
            scopeKind: m.scope_kind === "assistant" ? "assistant" : "author",
            ownerId: m.owner_id,
            workId: null,
            topic: m.topic,
            statement: m.statement,
            status: normalizeMemoryStatus(m.status),
            applicableTaskTypes: [],
            disclosureChapterOrder: m.disclosure_chapter_order ?? null,
            spoilerSensitive: m.spoiler_sensitive ?? false,
          }))),
    ...params.workMemories
      .filter((m) => allowedWorkMemory(m))
      .map((m): RuntimeMemoryItem => ({
        id: m.id,
        revision: m.revision,
        scopeKind: normalizeMemoryScope(m.scope_kind),
        ownerId: m.owner_id,
        workId: params.workId,
        topic: m.topic,
        statement: m.statement,
        status: normalizeMemoryStatus(m.status),
        applicableTaskTypes: [],
        disclosureChapterOrder: m.disclosure_chapter_order ?? null,
        spoilerSensitive: m.spoiler_sensitive ?? false,
      })),
    ...(params.ephemeralMemories ?? []).filter((m) => {
      if (m.status !== "active" || isRevoked(m.id)) return false;
      if (m.workId !== null && m.workId !== params.workId) return false;
      if (m.scopeKind === "goal") return !!params.goalId && m.ownerId === params.goalId;
      if (m.scopeKind === "thread") return !!params.threadId && m.ownerId === params.threadId;
      if (m.scopeKind === "work_role") return !!params.role && m.ownerId === params.role.id;
      if (m.scopeKind === "assignment")
        return !!params.assignment && m.ownerId === params.assignment.id;
      if (m.scopeKind === "assistant")
        return !isolateMemory && !!params.assistant && m.ownerId === params.assistant.id;
      if (m.scopeKind === "author") return !isolateMemory;
      return m.scopeKind === "work" && (m.ownerId === "" || m.ownerId === params.workId);
    }),
  ];

  const evidenceChapterOrder = params.evidencePath
    ? inferChapterOrderFromPath(params.evidencePath)
    : null;
  const materials: RuntimeMaterialExcerpt[] = params.evidenceSummary
    ? [
        {
          evidenceId: "evd_live_active",
          workId: params.workId,
          sourcePath: params.evidencePath ?? "正文/当前文稿.md",
          sourceVersion: params.evidenceVersion ?? "live",
          chapterOrder: evidenceChapterOrder,
          spoilerTagged: false,
          required: false,
          content: params.evidenceSummary,
        },
      ]
    : [];

  const effectiveActions = [...new Set(registeredTools.flatMap((v) => v.requiredActions))];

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
      personaMarkdown: params.persona ?? "",
      personalInstructions: params.assistant?.personal_instructions ?? "",
      blindReadClean: !(resolvedBlind || isolateMemory),
    },
    assignment: params.assignment
      ? {
          assignmentId: params.assignment.id,
          slotKey: params.assignment.slot_key,
          customInstructions: params.assignment.custom_instructions ?? "",
          revision: 1,
        }
      : null,
    goalText: params.goalText,
    goalRevision: 1,
    goalId: params.goalId ?? null,
    threadId: params.threadId ?? null,
    ...(revokedKeys ? { revokedOrForgottenKeys: revokedKeys } : {}),
    immutableAuthorConstraints: params.extraConstraints ?? [],
    visibility: {
      workId: params.workId,
      workInstanceId: `wki_${params.workId}`,
      allowedPrefixes: [],
      cutoffChapter:
        resolvedCutoff !== null
          ? params.storyCutoffAnchor
            ? `第 ${resolvedCutoff} 章 · ${params.storyCutoffAnchor}`
            : `第 ${resolvedCutoff} 章`
          : null,
      cutoffChapterOrder: resolvedCutoff,
      blindRead: resolvedBlind,
      peerVisibility: resolvedPeerVisibility,
      memoryInheritance: resolvedMemoryInheritance,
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
      reservedOutputTokens: params.reservedOutputTokens ?? 4_096,
      safetyMarginTokens: 1_024,
      softThresholdPercent: params.softThresholdPercent ?? 80,
    },
  });
}

export function renderAssembledSystemText(assembled: AssembledRuntimePrompt): string {
  return assembled.segments
    .map((seg) => seg.text.trim())
    .filter(Boolean)
    .join("\n\n");
}
