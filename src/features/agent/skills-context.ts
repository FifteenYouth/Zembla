import type { SkillBranch, SkillNode, SkillTrigger, SkillTree } from "../../ipc/client";
import type { WorkspaceArea } from "../workspace/useWorkspaceFolder";

export const skillsChangedEvent = "zembla-skills-changed";

export interface ScopedSkillItem {
  id: string;
  name: string;
  description: string;
  command: string;
  trigger: SkillTrigger;
  enabled: boolean;
  scope_paths: string[];
  body: string;
  file_path: string;
  dir_path: string;
  depth: number;
  branch: SkillBranch | null;
  breadcrumb: string;
  is_root: boolean;
  is_builtin_branch: boolean;
}

export interface AreaSkillsView {
  root: ScopedSkillItem;
  alwaysSkills: ScopedSkillItem[];
  manualSkills: ScopedSkillItem[];
  slashSkills: ScopedSkillItem[];
}

export type ParsedSlashCommand =
  | { kind: "builtin"; command: "compact" }
  | { kind: "builtin"; command: "organize"; remainder: string }
  | { kind: "skill"; skill: ScopedSkillItem; remainder: string }
  | null;

const AREA_TO_BRANCH: Partial<Record<WorkspaceArea, SkillBranch>> = {
  manuscript: "manuscript",
  outline: "outline",
  entry: "entry",
  material: "entry",
  board: "board",
};

function toScopedItem(node: SkillNode, trail: string[]): ScopedSkillItem {
  return {
    id: node.id,
    name: node.name,
    description: node.description,
    command: node.command,
    trigger: node.trigger,
    enabled: node.enabled,
    scope_paths: node.scope_paths,
    body: node.body,
    file_path: node.file_path,
    dir_path: node.dir_path,
    depth: node.depth,
    branch: node.branch,
    breadcrumb: trail.join(" / "),
    is_root: node.is_root,
    is_builtin_branch: node.is_builtin_branch,
  };
}

function collectSubtree(node: SkillNode, parentTrail: string[], out: ScopedSkillItem[]) {
  const trail = [...parentTrail, node.name];
  out.push(toScopedItem(node, trail));
  for (const child of node.children) {
    collectSubtree(child, trail, out);
  }
}

export function findSkillNodeById(node: SkillNode, id: string): SkillNode | null {
  if (node.id === id || node.dir_path === id || node.file_path === id) {
    return node;
  }
  for (const child of node.children) {
    const matched = findSkillNodeById(child, id);
    if (matched) return matched;
  }
  return null;
}

export function collectAreaSkills(tree: SkillTree, area: WorkspaceArea): AreaSkillsView {
  const rootItem = toScopedItem(tree.root, [tree.root.name]);
  const visibleNodes: ScopedSkillItem[] = [rootItem];

  if (area === "guide") {
    for (const branch of tree.root.children) {
      collectSubtree(branch, [], visibleNodes);
    }
  } else {
    const targetBranch = AREA_TO_BRANCH[area];
    if (targetBranch) {
      const branchNode = tree.root.children.find((node) => node.branch === targetBranch);
      if (branchNode) {
        collectSubtree(branchNode, [], visibleNodes);
      }
    }
  }

  const enabledItems = visibleNodes.filter(
    (item) => item.is_root || item.is_builtin_branch || item.enabled,
  );
  const alwaysSkills = enabledItems.filter(
    (item) => item.is_root || item.is_builtin_branch || item.trigger === "always",
  );
  const manualSkills = enabledItems.filter(
    (item) => !item.is_root && !item.is_builtin_branch && item.trigger === "manual",
  );
  const slashSkills = enabledItems.filter(
    (item) => !item.is_root && !item.is_builtin_branch && item.command.trim().length > 0,
  );

  return {
    root: rootItem,
    alwaysSkills,
    manualSkills,
    slashSkills,
  };
}

export function parseSlashCommand(
  input: string,
  slashSkills: readonly ScopedSkillItem[],
  area?: WorkspaceArea,
): ParsedSlashCommand {
  const trimmed = input.trim();
  if (!trimmed.startsWith("/")) return null;
  const withoutSlash = trimmed.slice(1);
  const splitMatch = /^([^\s]+)(?:\s+([\s\S]*))?$/.exec(withoutSlash);
  if (!splitMatch) return null;

  const rawCmd = (splitMatch[1] ?? "").trim().toLowerCase();
  const remainder = (splitMatch[2] ?? "").trim();
  if (!rawCmd) return null;

  if (rawCmd === "organize" && area === "preference") {
    return { kind: "builtin", command: "organize", remainder };
  }
  if (rawCmd === "compact" && !remainder) {
    return { kind: "builtin", command: "compact" };
  }

  const matched = slashSkills.find((skill) => skill.command.toLowerCase() === rawCmd);
  if (!matched) return null;
  return { kind: "skill", skill: matched, remainder };
}

const BOOK_LENGTH_LABELS = {
  short: "短篇",
  novella: "中篇",
  long: "长篇",
} as const;

export function buildSkillPromptBlock(
  tree: SkillTree,
  area: WorkspaceArea,
  invokedSkill: ScopedSkillItem | null,
  hasEditorArea: boolean,
): string {
  const sections: string[] = [];
  const meta = tree.root.book_meta;

  if (meta) {
    const metaLines = [
      `书名：《${meta.title}》`,
      `篇幅：${BOOK_LENGTH_LABELS[meta.length]}`,
      meta.genre ? `题材：${meta.genre}` : "",
      meta.style ? `文风：${meta.style}` : "",
      meta.audience ? `目标读者：${meta.audience}` : "",
      meta.summary ? `简介：${meta.summary}` : "",
    ].filter(Boolean);
    if (metaLines.length > 0) {
      sections.push(`## 本书元数据（全书总纲）\n${metaLines.join("\n")}`);
    }
  }

  const scoped = collectAreaSkills(tree, area);
  if (scoped.alwaysSkills.length > 0) {
    const formattedAlways = scoped.alwaysSkills.map((skill) => {
      const scopeHint =
        skill.scope_paths.length > 0
          ? `\n限定作用路径：${skill.scope_paths.join("、")}（检索或处理相关任务时必须优先并限定在这些路径内）`
          : "";
      const desc = skill.description ? `\n摘要：${skill.description}` : "";
      const body = skill.body.trim() ? `\n${skill.body.trim()}` : "";
      const heading = skill.is_root
        ? `### [${skill.breadcrumb}]（全书总纲 · 强制常驻）`
        : skill.is_builtin_branch || !skill.command.trim()
          ? `### [${skill.breadcrumb}]（分卷常驻指南）`
          : `### [${skill.breadcrumb}] (/${skill.command})`;
      return `${heading}${desc}${scopeHint}${body}`;
    });
    sections.push(`## 本书总纲与本区常驻指南（仅可读取全书总纲与本领域分卷）\n${formattedAlways.join("\n\n")}`);
  }

  if (scoped.manualSkills.length > 0) {
    const manualList = scoped.manualSkills
      .map(
        (skill) =>
          `- /${skill.command}（${skill.breadcrumb}）：${skill.description || "无简述"}`,
      )
      .join("\n");
    sections.push(
      `## 本区可用 /指令 专项技能（仅在作者显式调用或任务直接相关时使用 read_guide 读取全文）\n${manualList}`,
    );
  }

  if (invokedSkill) {
    const scopeHint =
      invokedSkill.scope_paths.length > 0
        ? `\n限定作用路径：${invokedSkill.scope_paths.join("、")}`
        : "";
    const editorHint = hasEditorArea
      ? "\n若作者要求针对当前正文或选区执行此规范，请先调用 `get_editor_context` 检查当前选区与未保存状态，再严格依照下方专项技能要求修改或作答。"
      : "";
    sections.push(
      `## 本轮作者通过 /${invokedSkill.command} 显式调用的专项技能（高优先级执行）\n名称：${invokedSkill.name}（${invokedSkill.breadcrumb}）${
        invokedSkill.description ? `\n摘要：${invokedSkill.description}` : ""
      }${scopeHint}${editorHint}\n\n${invokedSkill.body.trim() || "（该技能暂无额外内容）"}`,
    );
  }

  return sections.join("\n\n");
}
