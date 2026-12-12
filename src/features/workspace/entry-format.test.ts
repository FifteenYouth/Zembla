import { describe, expect, it } from "vitest";
import { emptyEntryDraft, readEntryDraft, writeEntryDraft } from "./entry-format";

describe("设定卡的 Markdown", () => {
  it("保存旧设定时补齐属性，保留原有注释、关系和正文", () => {
    const original = '---\n# 保留注释\nrelations: [{ to: "[[陈溯]]", type: 朋友 }]\n---\n\n全文';
    const baseline = readEntryDraft(original, "林晚");
    const draft = { ...baseline, summary: "雨城译者" };
    const saved = writeEntryDraft(original, draft, baseline);
    expect(saved).toContain("# 保留注释");
    expect(saved).toContain('to: "[[陈溯]]"');
    expect(readEntryDraft(saved, "")).toEqual(draft);
  });

  it("只改全文则保留原始属性和分隔符", () => {
    const header = '---\ntitle: 林晚\nsummary: "雨城译者"\nfields: [pov] # 视角\n...\n\n';
    const original = header + "旧稿";
    const baseline = readEntryDraft(original, "");
    expect(writeEntryDraft(original, { ...baseline, body: "新稿" }, baseline)).toBe(header + "新稿");
  });

  it("缺少名称或概述时不生成新条目", () => {
    expect(() => writeEntryDraft("", { ...emptyEntryDraft, title: "林晚" }, emptyEntryDraft)).toThrow();
  });

  it("新建文件只写入名称和概述，分类来自外部目录", () => {
    const content = writeEntryDraft("", { ...emptyEntryDraft, title: "林晚", summary: "雨城译者" }, emptyEntryDraft);
    expect(content).toBe("---\ntitle: 林晚\nsummary: 雨城译者\n---\n\n");
  });
});
