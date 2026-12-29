import { z } from "zod";
/**
 * 阶段 4C：主编 Folio 主动协作规划、内置操作指南目录与 Atlas 无书创造预览。
 *
 * 严格遵循 `docs/redesign/development-plan.md` §4C 与 `docs/redesign/folio-harness.md`：
 * - 区分「构思/讨论」「局部改稿」「作品查证」与「整书正式创作」；
 * - 优先复用本书已有有效岗位与人选，允许作者亲自承担任何岗位（`authorKeeps`）；
 * - 绝不把口头建议标记为已创建/已安排/已执行：一切补位与建单必须拿到 Rust 真实回执；
 * - Atlas 创建助手、岗位模板与 Skill 时，必须先预览「作用范围 / 输入输出 / 权限声明」再落盘；
 *   提炼或新建的 Skill 仅作为指南文本，绝不自动获得工具执行授权。
 */

import type { HarnessStudioOverview, HarnessWorkOverview } from "../../ipc/client";
import type { EditorIntent } from "../agent/runtime/contracts";
import {
  validateEditorProposalAgainstHost,
  type HostEditorEvaluation,
  type RequiredRoleSlotState,
} from "../agent/runtime/editor-runtime";

export interface BuiltinGuideEntry {
  id: string;
  name: string;
  category:
    | "staffing"
    | "role_creation"
    | "assignment"
    | "handoff"
    | "goal_split"
    | "review"
    | "acceptance";
  description: string;
  body: string;
}

/** 4C 内置主编与编辑室核心指南（只读方法指导，不赋予任何隐藏工具权限）。 */
export const BUILTIN_HARNESS_GUIDES: readonly BuiltinGuideEntry[] = [
  {
    id: "builtin:staffing-check",
    name: "缺岗检查与最小分工指南",
    category: "staffing",
    description: "接下整书创作或长程目标时，检查本书基本岗位并仅补真正空缺。",
    body: [
      "1. 先辨别请求是构思讨论、局部改稿还是整书正式交付；仅正式交付才检查基本岗位。",
      "2. 优先复用本书已有有效任职；尊重作者自任（authorKeeps）与作者锁空岗位。",
      "3. 按交付需要仅补缺失的岗位，并通过宿主幂等补位动作落盘，按 workId+needId+slotKey 去重。",
      "4. 任何建议在获得宿主回执前，只能标记为「建议」，不得宣称已创建或已安排。",
    ].join("\n"),
  },
  {
    id: "builtin:role-creation",
    name: "岗位创建与边界定义指南",
    category: "role_creation",
    description: "为作品或编辑室设计新岗位时明确职责、交付标准、汇报上级与可见范围。",
    body: [
      "1. 岗位说明职责、交付标准与工具上限，不直接绑定某个具体助手身份。",
      "2. 设定汇报上级时遵守岗位树无环约束，顶层岗位直接向作者或主编汇报。",
      "3. 标明材料可见范围与盲读要求，防止悬念审读提前看到未披露章节。",
    ].join("\n"),
  },
  {
    id: "builtin:assignment",
    name: "任职安排与同岗多人指南",
    category: "assignment",
    description: "将助手安排到本书具体岗位与分工槽位（如正篇/插叙/分卷）。",
    body: [
      "1. 同一个助手可在不同作品担任不同岗位，但单书记忆与任职约束严格隔离。",
      "2. 同一岗位允许多人通过独立 slot_key 共同负责，互不覆盖分工与个人档案。",
    ].join("\n"),
  },
  {
    id: "builtin:handoff",
    name: "换人交接与上下文清洗指南",
    category: "handoff",
    description: "中途更换岗位人选或暂停恢复时，生成最小结构化交接包。",
    body: [
      "1. 改派时先使旧尝试与旧待审批过期，防止迟到回执推进旧步骤。",
      "2. 交接只传递目标版本、禁改原句、已核实证据、未决问题与下一步，不携带前任私聊或已遗忘记忆。",
    ].join("\n"),
  },
  {
    id: "builtin:goal-split",
    name: "长目标拆分与阶段交付指南",
    category: "goal_split",
    description: "把宏观创作目标拆成可核验、可暂停、可追问的阶段性步骤与首份交付。",
    body: [
      "1. 先给出最小可执行的首份交付（如题材锚点 + 主角弧线 + 第一章开篇骨架）。",
      "2. 遇到会显著改变方向、成本或不可逆写入的歧义才提问，未答绝不当作同意。",
      "3. 长任务支持阶段性交稿、暂停、改派、追问与提前结束。",
    ].join("\n"),
  },
  {
    id: "builtin:review",
    name: "审读与独立盲读指南",
    category: "review",
    description: "按读者截止点开展单人审读或多人隔离盲读，定位矛盾并附出处。",
    body: [
      "1. 盲读分支屏蔽截止点后章节、谜底记忆、自由人格与同伴意见。",
      "2. 审读意见必须附可核对路径与原句依据，缺席或失败成员绝不计入同意。",
    ].join("\n"),
  },
  {
    id: "builtin:acceptance",
    name: "交付验收与回执核对指南",
    category: "acceptance",
    description: "对照原委托逐项检查真实工具回执、快照与未覆盖缺口。",
    body: [
      "1. 核对每一项声称的写入/创建/安排是否具备真实宿主回执。",
      "2. 清晰区分「建议 / 已创建 / 已安排 / 已执行 / 已验收」五态，如实报告缺口。",
    ].join("\n"),
  },
];

export interface FolioProactivePlan {
  intent: EditorIntent;
  intentLabel: string;
  requiresWorkBinding: boolean;
  needsModelNotice: string | null;
  firstDeliverable: string;
  existingStaffSummary: string[];
  missingRoles: {
    needId: string;
    roleKey: string;
    roleName: string;
    responsibilities: string;
    deliverableSpec: string;
    suggestedAssistantName: string;
    suggestedAssistantInstructions: string;
    slotKey: string;
    ownedByAuthor: boolean;
  }[];
  suggestedSteps: {
    stepKey: string;
    title: string;
    roleKey: string;
  }[];
  evaluation: HostEditorEvaluation;
  preservedOnReject: string;
  nextStepHint: string;
}

export const teamProposalSchema = z
  .object({
    intent: z.literal("deliver_book"),
    firstDeliverable: z.string().trim().min(1).max(600),
    roles: z
      .array(
        z.object({
          key: z.string().regex(/^[a-z][a-z0-9_-]{0,39}$/),
          name: z.string().trim().min(1).max(60),
          responsibilities: z.string().trim().min(1).max(500),
          deliverable: z.string().trim().min(1).max(500),
          assistantName: z.string().trim().min(1).max(60),
          existingRoleId: z.string().optional(),
        }),
      )
      .max(8),
    steps: z
      .array(z.object({ title: z.string().trim().min(1).max(160), roleKey: z.string() }))
      .min(1)
      .max(16),
  })
  .refine(
    (p) =>
      new Set(p.roles.map((r) => r.key)).size === p.roles.length &&
      new Set(p.roles.map((r) => r.name)).size === p.roles.length &&
      !p.roles.some((r) => r.key === "chief") &&
      p.steps.every((s) => s.roleKey === "chief" || p.roles.some((r) => r.key === s.roleKey)),
  );
export type TeamProposal = z.infer<typeof teamProposalSchema>;
export function parseTeamProposal(text: string) {
  try {
    const parsed = teamProposalSchema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
export function chiefContext(
  book: HarnessWorkOverview | undefined,
  locked: string[],
  declined: boolean,
) {
  return [
    "根据本轮原话独立判断。普通问答、讨论和局部改稿直接回答，不招人。只有作者明确委托整书交付，且未拒绝分工，才可单独返回以下 JSON 提议，不得自称已执行。",
    '{"intent":"deliver_book","firstDeliverable":"首份交付说明","roles":[{"key":"英文岗位键","name":"岗位","responsibilities":"职责","deliverable":"标准","assistantName":"建议称呼","existingRoleId":"已有岗位才填"}],"steps":[{"title":"交付步骤","roleKey":"岗位键或 chief"}]}',
    "必须复用已任职的岗位。尊重作者锁空和自任。团队快照：" +
      JSON.stringify({
        declined,
        locked,
        roles:
          book?.roles
            .filter((r) => r.status === "active")
            .map((r) => ({
              id: r.id,
              name: r.name,
              kind: r.kind,
              filled: book.assignments.some(
                (a) => a.work_role_id === r.id && a.status === "active",
              ),
            })) ?? [],
      }),
  ].join("\n");
}
export function buildFolioProactivePlan(params: {
  prompt: string;
  workId: string | null;
  studio: HarnessStudioOverview | null;
  overview: HarnessWorkOverview | undefined;
  allowAutoStaffing: boolean;
  authorKeepsRoles?: readonly string[];
  lockedRoles?: readonly string[];
  hasConfiguredModel: boolean;
  proposal?: TeamProposal | null;
}): FolioProactivePlan {
  const { workId, overview, proposal, authorKeepsRoles = [], lockedRoles = [] } = params;
  const intent = proposal?.intent ?? "discussion";
  const existingStaffSummary: string[] = [];
  const requiredSlots: RequiredRoleSlotState[] = (proposal?.roles ?? []).map((r) => {
    const role = overview?.roles.find(
      (v) =>
        v.status === "active" && (r.existingRoleId ? v.id === r.existingRoleId : v.name === r.name),
    );
    const filled =
      !!role &&
      !!overview?.assignments.some(
        (a) =>
          a.status === "active" &&
          a.work_role_id === role.id &&
          params.studio?.assistants.some((p) => p.id === a.assistant_id && p.status === "active"),
      );
    const ownedByAuthor = authorKeepsRoles.includes(r.key);
    const lockedEmptyByAuthor =
      lockedRoles.includes(r.key) ||
      lockedRoles.includes(r.name) ||
      (!!role && lockedRoles.includes(role.id));
    if (filled || ownedByAuthor || lockedEmptyByAuthor)
      existingStaffSummary.push(
        r.name + "：" + (filled ? "直接复用" : ownedByAuthor ? "作者自任" : "保持空缺"),
      );
    return {
      roleKey: r.key,
      displayName: r.name,
      workRoleId: role?.id ?? null,
      hasActiveAssignment: filled,
      lockedEmptyByAuthor,
      ownedByAuthor,
    };
  });
  const evaluation = validateEditorProposalAgainstHost(
    {
      workId,
      goalRevision: 1,
      requiredSlots,
      allowAutoStaffing: params.allowAutoStaffing,
      toolRecommendationsEnabled: false,
      installedToolIds: new Set(),
      availableTrialToolIds: new Set(),
      rejectedToolIdsForGoal: new Set(),
      answeredQuestionTopics: new Set(),
      openQuestionTopics: new Set(),
      verifiedHostReceipts: new Set(),
    },
    {
      intent,
      deliverable: proposal?.firstDeliverable ?? params.prompt,
      staffingProposals: (proposal?.roles ?? []).map((r) => ({
        roleKey: r.key,
        slotKey: "primary",
        proposedDisplayName: r.assistantName,
        rationale: r.responsibilities,
      })),
      authorKeeps: [...authorKeepsRoles],
      questions: [],
      toolRecommendations: [],
      actionClaims: [],
      textAnswerReady: !proposal,
    },
  );
  const missingRoles = evaluation.staffingProposals.map((prop) => {
    const r = proposal!.roles.find((v) => v.key === prop.roleKey)!;
    return {
      needId: "role-" + r.name.normalize("NFC"),
      roleKey: r.key,
      roleName: r.name,
      responsibilities: r.responsibilities,
      deliverableSpec: r.deliverable,
      suggestedAssistantName: r.assistantName,
      suggestedAssistantInstructions: r.responsibilities,
      slotKey: prop.slotKey,
      ownedByAuthor: false,
    };
  });
  return {
    intent,
    intentLabel: proposal ? "整书正式创作" : "讨论",
    requiresWorkBinding: evaluation.requiresWorkSelectionBeforeExecution,
    needsModelNotice: params.hasConfiguredModel ? null : "未配置模型，已保留草稿。",
    firstDeliverable: proposal?.firstDeliverable ?? "",
    existingStaffSummary,
    missingRoles,
    suggestedSteps: (proposal?.steps ?? []).map((s, i) => ({ ...s, stepKey: "step-" + (i + 1) })),
    evaluation,
    preservedOnReject: "已保留原话题，不再为这个目标推荐补位。",
    nextStepHint: "确认后按本书实际分工安排步骤。",
  };
}

export interface AtlasAssetPreview {
  kind: "assistant" | "role_template" | "skill";
  title: string;
  scopeLabel: string;
  inputsOutputs: string;
  permissionDeclaration: string;
}

/** 4C：Atlas 无书创造助手、岗位模板或技能前的强制预览声明（提炼技能不自动授予工具权限）。 */
export function buildAtlasAssetPreview(
  kind: "assistant" | "role_template" | "skill",
  name: string,
): AtlasAssetPreview {
  const cleanName = name.trim() || "未命名";
  if (kind === "assistant") {
    return {
      kind,
      title: `编辑室助手 · ${cleanName}`,
      scopeLabel: "作用范围：编辑室全局可用（可跨书任职，不携带任何单书事实或私密剧情）",
      inputsOutputs: "输入：作者要求 + 当前任职材料；输出：符合人格与指令的协作回复",
      permissionDeclaration:
        "权限声明：仅注册独立身份档案，不自动获得任何作品文件写入或命令执行授权。",
    };
  }
  if (kind === "role_template") {
    return {
      kind,
      title: `可复用岗位模板 · ${cleanName}`,
      scopeLabel: "作用范围：编辑室模板库（可供任意作品选用并定制本书要求）",
      inputsOutputs: "输入：本岗职责与授权材料；输出：按交付标准产出的阶段成果",
      permissionDeclaration:
        "权限声明：模板只声明职责与交付规范，实际工具上限仍受作品边界与本轮审批模式约束。",
    };
  }
  return {
    kind,
    title: `技能指南 · ${cleanName}`,
    scopeLabel: "作用范围：编辑室技能库（按需发现并按可见范围加载正文）",
    inputsOutputs: "输入：当前任务与已授权材料；输出：遵循本指南步骤与验收要点的回答或草案",
    permissionDeclaration:
      "权限声明：技能只是方法指南，保存或提炼后绝不自动获得文件写入、联网或命令执行权限。",
  };
}
