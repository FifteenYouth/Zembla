import { describe, expect, it } from "vitest";
import type { SkillNode, SkillTree } from "../../ipc/client";
import {
  buildSkillPromptBlock,
  collectAreaSkills,
  findSkillNodeById,
  parseSlashCommand,
} from "./skills-context";

function makeNode(partial: Partial<SkillNode> & Pick<SkillNode, "id" | "name" | "command">): SkillNode {
  return {
    parent_id: null,
    dir_path: partial.id,
    file_path: `${partial.id}/SKILL.md`,
    depth: 1,
    branch: null,
    is_root: false,
    is_builtin_branch: false,
    on_disk: true,
    description: "",
    trigger: "always",
    enabled: true,
    scope_paths: [],
    body: "",
    book_meta: null,
    children: [],
    ...partial,
  };
}

function makeSampleTree(): SkillTree {
  return {
    work_id: "w1",
    guides_dir: "指南",
    root: makeNode({
      id: "指南",
      name: "本书综述",
      command: "",
      depth: 0,
      is_root: true,
      body: "全书克制写实。",
      book_meta: {
        title: "雨城",
        genre: "都市悬疑",
        style: "克制",
        length: "long",
        summary: "十年旧案",
        audience: "悬疑读者",
      },
      children: [
        makeNode({
          id: "指南/正文",
          parent_id: "指南",
          name: "After Guidance",
          command: "",
          depth: 1,
          branch: "manuscript",
          is_builtin_branch: true,
          body: "正文基准要求。",
          children: [
            makeNode({
              id: "指南/正文/服装描写",
              parent_id: "指南/正文",
              name: "服装描写",
              command: "服装描写",
              depth: 2,
              branch: "manuscript",
              trigger: "manual",
              description: "注意时代材质",
              body: "优先写出布料磨损与雨湿质感。",
              children: [
                makeNode({
                  id: "指南/正文/服装描写/雨衣",
                  parent_id: "指南/正文/服装描写",
                  name: "雨衣细节",
                  command: "雨衣",
                  depth: 3,
                  branch: "manuscript",
                  trigger: "always",
                  enabled: false,
                  body: "未装配的三层子节点",
                }),
              ],
            }),
          ],
        }),
        makeNode({
          id: "指南/设定",
          parent_id: "指南",
          name: "Before Guidance",
          command: "",
          depth: 1,
          branch: "entry",
          is_builtin_branch: true,
          scope_paths: ["资料/民国建筑"],
          body: "只在指定档案袋查找。",
        }),
      ],
    }),
  };
}

describe("skills-context", () => {
  it("严格按子树与装配开关裁剪不同分区的可见 Skill（根节点与内置一级分支强制常驻且不生成 /指令）", () => {
    const tree = makeSampleTree();

    const pref = collectAreaSkills(tree, "preference");
    expect(pref.alwaysSkills.map((s) => s.name)).toEqual(["本书综述"]);
    expect(pref.slashSkills).toEqual([]);

    const ms = collectAreaSkills(tree, "manuscript");
    expect(ms.alwaysSkills.map((s) => s.name)).toEqual(["本书综述", "After Guidance"]);
    expect(ms.manualSkills.map((s) => s.command)).toEqual(["服装描写"]);
    expect(ms.slashSkills.map((s) => s.command)).toEqual(["服装描写"]);
    expect(ms.slashSkills.some((s) => s.name === "本书综述")).toBe(false);
    expect(ms.slashSkills.some((s) => s.name === "After Guidance")).toBe(false);
    expect(ms.slashSkills.some((s) => s.command === "雨衣")).toBe(false);

    const entry = collectAreaSkills(tree, "entry");
    expect(entry.alwaysSkills.map((s) => s.name)).toEqual(["本书综述", "Before Guidance"]);
    expect(entry.alwaysSkills[1]?.scope_paths).toEqual(["资料/民国建筑"]);

    const mat = collectAreaSkills(tree, "material");
    expect(mat.alwaysSkills.map((s) => s.name)).toEqual(["本书综述", "Before Guidance"]);
    expect(mat.alwaysSkills[1]?.scope_paths).toEqual(["资料/民国建筑"]);

    const guide = collectAreaSkills(tree, "guide");
    expect(guide.slashSkills.map((s) => s.command)).toEqual(["服装描写"]);
  });

  it("解析内置 /compact 与装配后的中文 /指令 并组装执行提示词", () => {
    const tree = makeSampleTree();
    const ms = collectAreaSkills(tree, "manuscript");

    expect(parseSlashCommand("/compact", ms.slashSkills)).toEqual({
      kind: "builtin",
      command: "compact",
    });

    const parsed = parseSlashCommand("/服装描写 把这一段改成雨天风衣", ms.slashSkills);
    expect(parsed?.kind).toBe("skill");
    if (parsed?.kind === "skill") {
      expect(parsed.skill.name).toBe("服装描写");
      expect(parsed.remainder).toBe("把这一段改成雨天风衣");

      const block = buildSkillPromptBlock(tree, "manuscript", parsed.skill, true);
      expect(block).toContain("《雨城》");
      expect(block).toContain("全书总纲 · 强制常驻");
      expect(block).toContain("分卷常驻指南");
      expect(block).toContain("全书克制写实");
      expect(block).toContain("正文基准要求");
      expect(block).toContain("get_editor_context");
      expect(block).toContain("优先写出布料磨损与雨湿质感");
      expect(block).not.toContain("只在指定档案袋查找");
    }

    expect(findSkillNodeById(tree.root, "指南/正文/服装描写/雨衣")?.name).toBe("雨衣细节");
  });
});
