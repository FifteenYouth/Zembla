import {
  DEFAULT_AGENT_NAMES,
  getEffectiveAgentName,
  getEffectiveAgentNames,
  normalizeAgentId,
  type AgentId,
} from "../settings/store";
import type { WorkspaceArea } from "../workspace/useWorkspaceFolder";

export type AgentRoleTier = "coordinator" | "domain" | "meta";
export type AgentSkillBranch = "root" | "manuscript" | "outline" | "entry" | "board" | "all";
export type AgentToolTier = "macro" | "domain" | "skill_editor";

export interface AgentTreeNode {
  area: AgentId;
  parentArea: AgentId | null;
  role: AgentRoleTier;
  skillBranch: AgentSkillBranch;
  toolTier: AgentToolTier;
  displayName: string;
  branchName: string;
  summary: string;
  childrenAreas: readonly AgentId[];
}

export const AGENT_TREE: Record<AgentId, AgentTreeNode> = {
  preference: {
    area: "preference",
    parentArea: null,
    role: "coordinator",
    skillBranch: "root",
    toolTier: "macro",
    displayName: DEFAULT_AGENT_NAMES.preference,
    branchName: "全书总纲",
    summary: "总领全书宏观规划与跨区统筹，可查阅全书概览、字数、双链与检查点，工具保持宏观只读。",
    childrenAreas: ["manuscript", "outline", "entry", "board", "guide"],
  },
  manuscript: {
    area: "manuscript",
    parentArea: "preference",
    role: "domain",
    skillBranch: "manuscript",
    toolTier: "domain",
    displayName: DEFAULT_AGENT_NAMES.manuscript,
    branchName: "正文",
    summary: "负责 After 正文创作、续写与润色，遵守全书总纲、正文指南及卷下专项技能。",
    childrenAreas: ["guide"],
  },
  outline: {
    area: "outline",
    parentArea: "preference",
    role: "domain",
    skillBranch: "outline",
    toolTier: "domain",
    displayName: DEFAULT_AGENT_NAMES.outline,
    branchName: "大纲",
    summary: "负责 Vague 大纲编排与节奏推进，遵守全书总纲、大纲指南及卷下专项技能。",
    childrenAreas: ["guide"],
  },
  entry: {
    area: "entry",
    parentArea: "preference",
    role: "domain",
    skillBranch: "entry",
    toolTier: "domain",
    displayName: DEFAULT_AGENT_NAMES.entry,
    branchName: "设定与资料",
    summary:
      "负责 Before 设定卡管理、世界观一致性与参考资料考据提炼，遵守全书总纲、Before 指南及卷下专项技能。",
    childrenAreas: ["guide"],
  },
  board: {
    area: "board",
    parentArea: "preference",
    role: "domain",
    skillBranch: "board",
    toolTier: "domain",
    displayName: DEFAULT_AGENT_NAMES.board,
    branchName: "工作台",
    summary:
      "负责 Forge 工作台视图构建与线索分析，可跨区读取并仅在 工作台/ 维护 zembla.forge/v1 结构或沙箱 HTML 视图，遵守全书总纲、工作台指南及卷下专项技能。",
    childrenAreas: ["guide"],
  },
  guide: {
    area: "guide",
    parentArea: "preference",
    role: "meta",
    skillBranch: "all",
    toolTier: "skill_editor",
    displayName: DEFAULT_AGENT_NAMES.guide,
    branchName: "Tutorial 指南合集",
    summary:
      "挂载为全区所有 Agent（总领与四大领域助手）的共享子 Agent，在创作任意阶段均可受委派读写与整理 指南/ 下的总纲、分卷指南与专项技能，权限严格限于指南目录。",
    childrenAreas: [],
  },
};

export function getAgentNode(area: WorkspaceArea): AgentTreeNode {
  const id = normalizeAgentId(area);
  return {
    ...AGENT_TREE[id],
    displayName: getEffectiveAgentName(id),
  };
}

export function formatAgentTreeSummary(names: Record<AgentId, string> = getEffectiveAgentNames()): string {
  const root = AGENT_TREE.preference;
  const lines = [
    `Agent 树结构：根节点为「${names.preference} (preference)」，下辖四个独立领域子 Agent（各区均挂载共享子 Agent「${names.guide} (guide)」，可通过 delegate_guide 随时修订写作指南或专项技能）：`,
  ];
  for (const childArea of root.childrenAreas) {
    if (childArea === "guide") continue;
    const child = AGENT_TREE[childArea];
    lines.push(
      `- ${names[childArea]} (${child.area})：对应「${child.branchName}」分卷指南与专项技能——${child.summary}`,
    );
  }
  lines.push(
    `- ${names.guide} (guide)：挂载为所有助手的共享子 Agent——${AGENT_TREE.guide.summary}`,
  );
  lines.push("除固定角色外，各区与已委派 Agent 均可用 delegate_agents 拆分并行任务；Papyrus / Preference 展示实际委派树，子角色不得扩大父级权限。");
  return lines.join("\n");
}
