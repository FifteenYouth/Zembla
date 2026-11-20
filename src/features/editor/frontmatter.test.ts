import { describe, expect, it } from "vitest";
import {
  parseWikilinkDisplay,
  reassembleDocument,
  splitFrontmatter,
  updateFrontmatterStatus,
} from "./frontmatter";

describe("frontmatter split & roundtrip (03 §7 / 05 §2.5)", () => {
  it("splits valid YAML frontmatter and preserves comments/quotes byte-for-byte on reassembly", () => {
    const original = [
      "---",
      "# 此处保留 frontmatter YAML 注释以供解析测试",
      "status: revising",
      'pov: "[[林晚]]"',
      'characters: ["[[林晚]]", "[[陈溯]]", "[[人物/阿青]]"]',
      'places: ["[[旧书店]]", "[[地点/阿青]]"]',
      "---",
      "",
      "# 雨夜",
      "",
      "- 外面雨势骤急。",
    ].join("\n");

    const parsed = splitFrontmatter(original);
    expect(parsed.status).toBe("valid");
    expect(parsed.body).toBe("# 雨夜\n\n- 外面雨势骤急。");
    expect(parsed.fields.status).toBe("revising");
    expect(parsed.fields.pov).toBe("[[林晚]]");
    expect(parsed.fields.characters).toEqual(["[[林晚]]", "[[陈溯]]", "[[人物/阿青]]"]);
    expect(parsed.fields.places).toEqual(["[[旧书店]]", "[[地点/阿青]]"]);

    // 正文未改时逐字节还原
    expect(reassembleDocument(parsed, parsed.body)).toBe(original);

    // 只改正文时 frontmatter（含注释和引号风格）逐字节不变
    const updatedBody = "# 雨夜\n\n- 雨停了。";
    const reassembled = reassembleDocument(parsed, updatedBody);
    expect(reassembled).toContain("# 此处保留 frontmatter YAML 注释以供解析测试");
    expect(reassembled).toContain('pov: "[[林晚]]"');
    expect(reassembled.endsWith(updatedBody)).toBe(true);
  });

  it("updates status while keeping YAML comments, key order, and quoted wikilinks", () => {
    const original = [
      "---",
      "# 章节元数据",
      "status: draft",
      'pov: "[[林晚]]"',
      'characters: ["[[林晚]]", "[[陈溯]]"]',
      "---",
      "",
      "# 旧书店",
    ].join("\n");

    const parsed = splitFrontmatter(original);
    const updated = updateFrontmatterStatus(parsed, "done");
    expect(updated.modified).toBe(true);
    expect(updated.fields.status).toBe("done");

    const output = reassembleDocument(updated, updated.body);
    expect(output).toContain("# 章节元数据");
    expect(output).toContain("status: done");
    expect(output).toContain('pov: "[[林晚]]"');
    expect(output).toContain('["[[林晚]]", "[[陈溯]]"]');
    expect(output.endsWith("\n\n# 旧书店")).toBe(true);
  });

  it("parses entry relations and custom extra fields", () => {
    const entry = [
      "---",
      "title: 林晚",
      'aliases: ["晚晚"]',
      'tags: ["主角", "记者"]',
      "relations:",
      '  - to: "[[陈溯]]"',
      '    type: "旧识"',
      '    note: "十年前在旧书店相识"',
      "custom_era: 2016",
      "---",
      "",
      "# 林晚",
    ].join("\n");

    const parsed = splitFrontmatter(entry);
    expect(parsed.status).toBe("valid");
    expect(parsed.fields.title).toBe("林晚");
    expect(parsed.fields.aliases).toEqual(["晚晚"]);
    expect(parsed.fields.tags).toEqual(["主角", "记者"]);
    expect(parsed.fields.relations).toEqual([
      { to: "[[陈溯]]", type: "旧识", note: "十年前在旧书店相识" },
    ]);
    expect(parsed.fields.extras).toEqual([{ key: "custom_era", value: "2016" }]);
  });

  it("keeps full raw text in body when YAML frontmatter is invalid", () => {
    const broken = "---\ntitle: [unclosed\n---\n\n# 正文";
    const parsed = splitFrontmatter(broken);
    expect(parsed.status).toBe("invalid");
    expect(parsed.body).toBe(broken);
    expect(reassembleDocument(parsed, parsed.body)).toBe(broken);
  });

  it("treats files without frontmatter as status none", () => {
    const plain = "# 序章\n\n雨一直下。";
    const parsed = splitFrontmatter(plain);
    expect(parsed.status).toBe("none");
    expect(parsed.body).toBe(plain);
    expect(reassembleDocument(parsed, parsed.body)).toBe(plain);
  });

  it("formats wikilink labels cleanly for UI display", () => {
    expect(parseWikilinkDisplay("[[林晚]]")).toEqual({
      label: "林晚",
      target: "林晚",
      category: undefined,
      isLink: true,
    });
    expect(parseWikilinkDisplay("[[人物/阿青]]")).toEqual({
      label: "阿青",
      target: "人物/阿青",
      category: "人物",
      isLink: true,
    });
    expect(parseWikilinkDisplay("[[林晚|她]]")).toEqual({
      label: "她",
      target: "林晚",
      category: undefined,
      isLink: true,
    });
  });
});
