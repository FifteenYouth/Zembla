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

import type {
  HarnessStudioOverview,
  HarnessWorkOverview,
} from "../../ipc/client";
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
      "3. 仅补缺失的核心岗位（架构师、主笔），并通过宿主幂等补位动作落盘，按 workId+needId+slotKey 去重。",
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

export function classifyFolioIntent(input: string): EditorIntent {
  const text = input.trim();
  if (!text) return "discussion";
  if (/(在哪里|怎么打开|设置在哪|快捷键|路径在哪)/.test(text)) {
    return "product_location";
  }
  if (/(只聊聊|先讨论|构思一下|头脑风暴|不想建书|先不建|不急着开写|先不写)/.test(text)) {
    return "discussion";
  }
  if (/(润色|改写这段|修改这句|精修选区|改一下这句话)/.test(text)) {
    return "local_polish";
  }
  if (/(帮我写一本|写一部|创作一本|开一本|连载|长篇|轻小说|整本书|立项|从零开始写)/.test(text)) {
    return "deliver_book";
  }
  return "discussion";
}

/**
 * 结合当前作品、团队现状、作者自任选择与编辑室策略，生成可确认的主编分工与首份交付建议。
 * 该函数纯只读，绝不产生副作用；只有作者确认后才调用幂等补位与建单 IPC。
 */
export function buildFolioProactivePlan(params: {
  prompt: string;
  workId: string | null;
  studio: HarnessStudioOverview | null;
  overview: HarnessWorkOverview | undefined;
  allowAutoStaffing: boolean;
  authorKeepsRoles?: readonly string[];
  hasConfiguredModel: boolean;
}): FolioProactivePlan {
  const {
    prompt,
    workId,
    studio,
    overview,
    allowAutoStaffing,
    authorKeepsRoles = [],
    hasConfiguredModel,
  } = params;

  const intent = classifyFolioIntent(prompt);
  const roles = overview?.roles.filter((r) => r.status === "active") ?? [];
  const assignments = overview?.assignments.filter((a) => a.status === "active") ?? [];
  const assistants = studio?.assistants.filter((a) => a.status === "active") ?? [];

  const findActiveHolder = (match: (name: string, kind: string) => boolean) => {
    const role = roles.find((r) => match(r.name, r.kind));
    if (!role) return null;
    const asg = assignments.find((a) => a.work_role_id === role.id);
    if (!asg) return { role, holder: null };
    const ast = assistants.find((a) => a.id === asg.assistant_id);
    return { role, holder: asg.display_alias || ast?.display_name || asg.slot_key };
  };

  const architect = findActiveHolder((n) => n.includes("架构"));
  const writer = findActiveHolder((n) => n.includes("主笔"));
  const chief = findActiveHolder((_, k) => k === "editor_in_chief");

  const authorKeepsSet = new Set(authorKeepsRoles);
  const requiredSlots: RequiredRoleSlotState[] = [
    {
      roleKey: "architect",
      displayName: "架构师",
      workRoleId: architect?.role.id ?? null,
      hasActiveAssignment: Boolean(architect?.holder),
      lockedEmptyByAuthor: false,
      ownedByAuthor: authorKeepsSet.has("architect"),
    },
    {
      roleKey: "writer",
      displayName: "主笔",
      workRoleId: writer?.role.id ?? null,
      hasActiveAssignment: Boolean(writer?.holder),
      lockedEmptyByAuthor: false,
      ownedByAuthor: authorKeepsSet.has("writer"),
    },
  ];

  const evaluation = validateEditorProposalAgainstHost(
    {
      workId,
      goalRevision: 1,
      requiredSlots,
      allowAutoStaffing,
      toolRecommendationsEnabled: true,
      installedToolIds: new Set(["official.timeline_objects"]),
      availableTrialToolIds: new Set(["official.timeline_objects"]),
      rejectedToolIdsForGoal: new Set(),
      answeredQuestionTopics: new Set(),
      openQuestionTopics: new Set(),
      verifiedHostReceipts: new Set(),
    },
    {
      intent,
      deliverable: prompt.trim(),
      staffingProposals:
        intent === "deliver_book" && workId
          ? requiredSlots
              .filter((s) => !s.hasActiveAssignment && !s.ownedByAuthor)
              .map((s) => ({
                roleKey: s.roleKey,
                slotKey: s.roleKey === "architect" ? "main-arc" : "main-draft",
                proposedDisplayName: s.roleKey === "architect" ? "澪" : "晴",
                rationale: `正式创作需要${s.displayName}承担对应环节`,
              }))
          : [],
      authorKeeps: [...authorKeepsSet],
      questions: [],
      toolRecommendations: [],
      actionClaims: [],
      textAnswerReady: intent !== "deliver_book",
    },
  );

  const existingStaffSummary: string[] = [];
  if (chief?.holder) existingStaffSummary.push(`主编：${chief.holder}`);
  if (architect?.holder) existingStaffSummary.push(`架构师：${architect.holder}（直接复用）`);
  else if (authorKeepsSet.has("architect")) existingStaffSummary.push("架构师：作者自任");
  if (writer?.holder) existingStaffSummary.push(`主笔：${writer.holder}（直接复用）`);
  else if (authorKeepsSet.has("writer")) existingStaffSummary.push("主笔：作者自任");

  const missingRoles = evaluation.staffingProposals.map((prop) => {
    const isArch = prop.roleKey === "architect";
    return {
      needId: `${prop.roleKey}-core`,
      roleKey: prop.roleKey,
      roleName: isArch ? "架构师" : "主笔",
      responsibilities: isArch
        ? "梳理世界观、人物弧线、分卷大纲与连续性核对。"
        : "承接已确认的场景意图起草正文，保持人物声音与叙述节奏。",
      deliverableSpec: isArch
        ? "可审阅的题材定位、核心人物卡与首卷三幕骨架。"
        : "可直接阅读与逐段修订的候选正文。",
      suggestedAssistantName: isArch ? "澪" : "晴",
      suggestedAssistantInstructions: isArch
        ? "先看整体结构再落局部细节，区分已写事实与推测，给出影响最小的替代方案。"
        : "承接上文声线与人物视角，善用具体动作和克制对白推进情绪，不擅自改动既定设定。",
      slotKey: prop.slotKey,
      ownedByAuthor: false,
    };
  });

  const intentLabel =
    intent === "deliver_book"
      ? "整书正式创作"
      : intent === "local_polish"
        ? "局部改稿润色"
        : intent === "product_location"
          ? "界面与功能引导"
          : "构思与方向讨论";

  const firstDeliverable =
    intent === "deliver_book"
      ? "首份交付：题材风味锚点 + 2 位核心角色小传 + 第一卷三章大纲与开篇场景建议（均先作为草案交你拍板）"
      : intent === "local_polish"
        ? "首份交付：直接针对当前选区给出带对照的候选改写，不组建团队"
        : "首份交付：梳理核心创意方向、冲突钩子与可选路线，不创建空作品或多余岗位";

  const suggestedSteps =
    intent === "deliver_book"
      ? [
          { stepKey: "anchor-outline", title: "拟定题材锚点与首卷骨架", roleKey: "architect" },
          { stepKey: "opening-draft", title: "起草第一章开篇候选稿", roleKey: "writer" },
          { stepKey: "chief-check", title: "主编对照原委托核验并交稿", roleKey: "chief" },
        ]
      : [];

  return {
    intent,
    intentLabel,
    requiresWorkBinding: evaluation.requiresWorkSelectionBeforeExecution,
    needsModelNotice: hasConfiguredModel
      ? null
      : "当前尚未配置可用模型：你的构思草稿、团队分工与本地手写均已保留，随时可在「设置 → 服务商与模型」配置后继续执行。",
    firstDeliverable,
    existingStaffSummary,
    missingRoles,
    suggestedSteps,
    evaluation,
    preservedOnReject: "若暂不采用此方案：你的原始构思草稿、现有作品文件与既有岗位均保持不变，不会写入任何文件。",
    nextStepHint: evaluation.requiresWorkSelectionBeforeExecution
      ? "下一步：你可以先继续在编辑室讨论构思；准备落盘开写时，点击「新建作品」或打开已有作品文件夹即可。"
      : intent === "deliver_book"
        ? "下一步：你可以切换某岗位由「我亲自担任」，确认目标后主编将按当前审批策略幂等补位并建立可恢复计划。"
        : "下一步：直接发送继续讨论，或随时在需要时用 /goal 将想法升级为长期创作目标。",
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
      permissionDeclaration: "权限声明：仅注册独立身份档案，不自动获得任何作品文件写入或命令执行授权。",
    };
  }
  if (kind === "role_template") {
    return {
      kind,
      title: `可复用岗位模板 · ${cleanName}`,
      scopeLabel: "作用范围：编辑室模板库（可供任意作品选用并定制本书要求）",
      inputsOutputs: "输入：本岗职责与授权材料；输出：按交付标准产出的阶段成果",
      permissionDeclaration: "权限声明：模板只声明职责与交付规范，实际工具上限仍受作品边界与本轮审批模式约束。",
    };
  }
  return {
    kind,
    title: `技能指南 · ${cleanName}`,
    scopeLabel: "作用范围：编辑室技能库（按需发现并按可见范围加载正文）",
    inputsOutputs: "输入：当前任务与已授权材料；输出：遵循本指南步骤与验收要点的回答或草案",
    permissionDeclaration: "权限声明：技能只是方法指南，保存或提炼后绝不自动获得文件写入、联网或命令执行权限。",
  };
}
