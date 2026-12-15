import type { WorkspaceArea } from "../workspace/useWorkspaceFolder";

export type AgentRoleTier = "coordinator" | "domain" | "meta";
export type AgentSkillBranch = "root" | "manuscript" | "outline" | "entry" | "material" | "board" | "all";
export type AgentToolTier = "macro" | "domain" | "skill_editor";

export interface AgentTreeNode {
  area: WorkspaceArea;
  parentArea: WorkspaceArea | null;
  role: AgentRoleTier;
  skillBranch: AgentSkillBranch;
  toolTier: AgentToolTier;
  displayName: string;
  branchName: string;
  summary: string;
  childrenAreas: readonly WorkspaceArea[];
}

export const AGENT_TREE: Record<WorkspaceArea, AgentTreeNode> = {
  preference: {
    area: "preference",
    parentArea: null,
    role: "coordinator",
    skillBranch: "root",
    toolTier: "macro",
    displayName: "总领助手",
    branchName: "本书综述（根节点）",
    summary: "总领全书宏观规划与跨区统筹，可查阅全书概览、字数、双链与检查点，工具保持宏观只读。",
    childrenAreas: ["manuscript", "outline", "entry", "material", "board", "guide"],
  },
  manuscript: {
    area: "manuscript",
    parentArea: "preference",
    role: "domain",
    skillBranch: "manuscript",
    toolTier: "domain",
    displayName: "写作助手",
    branchName: "正文",
    summary: "负责 After 正文创作、续写与润色，仅读取根综述与正文 Skill 子树。",
    childrenAreas: ["guide"],
  },
  outline: {
    area: "outline",
    parentArea: "preference",
    role: "domain",
    skillBranch: "outline",
    toolTier: "domain",
    displayName: "剧情助手",
    branchName: "大纲",
    summary: "负责 Vague 大纲编排与节奏推进，仅读取根综述与大纲 Skill 子树。",
    childrenAreas: ["guide"],
  },
  entry: {
    area: "entry",
    parentArea: "preference",
    role: "domain",
    skillBranch: "entry",
    toolTier: "domain",
    displayName: "创作助手",
    branchName: "设定",
    summary: "负责 Before 设定卡管理与世界观一致性，仅读取根综述与设定 Skill 子树。",
    childrenAreas: ["guide"],
  },
  material: {
    area: "material",
    parentArea: "preference",
    role: "domain",
    skillBranch: "material",
    toolTier: "domain",
    displayName: "资料助手",
    branchName: "资料",
    summary: "负责 Before 参考资料梳理与考据提取，仅读取根综述与资料 Skill 子树。",
    childrenAreas: ["guide"],
  },
  board: {
    area: "board",
    parentArea: "preference",
    role: "domain",
    skillBranch: "board",
    toolTier: "domain",
    displayName: "工作台助手",
    branchName: "工作台",
    summary: "负责 Forge 工作台关系与线索分析，仅读取根综述与工作台 Skill 子树。",
    childrenAreas: ["guide"],
  },
  guide: {
    area: "guide",
    parentArea: "preference",
    role: "meta",
    skillBranch: "all",
    toolTier: "skill_editor",
    displayName: "指南助手",
    branchName: "Tutorial 指南",
    summary:
      "挂载为全区所有 Agent（总领与五大领域助手）的共享子 Agent，在创作任意阶段均可受委派读写与整理 指南/ 下的 Skill 规范，权限严格限于指南目录。",
    childrenAreas: [],
  },
};

export function getAgentNode(area: WorkspaceArea): AgentTreeNode {
  return AGENT_TREE[area];
}

export function formatAgentTreeSummary(): string {
  const root = AGENT_TREE.preference;
  const lines = [
    `Agent 树结构：根节点为「${root.displayName} (preference)」，下辖五个独立领域子 Agent（各区均挂载共享子 Agent「${AGENT_TREE.guide.displayName} (guide)」，可通过 delegate_guide 随时修订指南）：`,
  ];
  for (const childArea of root.childrenAreas) {
    if (childArea === "guide") continue;
    const child = AGENT_TREE[childArea];
    lines.push(
      `- ${child.displayName} (${child.area})：对应「${child.branchName}」分支 Skill 子树——${child.summary}`,
    );
  }
  lines.push(
    `- ${AGENT_TREE.guide.displayName} (guide)：挂载为所有助手的共享子 Agent——${AGENT_TREE.guide.summary}`,
  );
  return lines.join("\n");
}
