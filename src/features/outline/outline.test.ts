import { describe, expect, it } from "vitest";
import { parseOutline, regenerateToc } from "./outline";

describe("outline parser and generator (T2.2)", () => {
  it("ignores ### inside fenced and indented code blocks", () => {
    const md = `---
status: draft
---

# 雨季

本部概述。

<!-- zembla:toc -->
### 抵达之前

正文前先放一段示例：

\`\`\`markdown
### 这是代码块里的假标题
不是下级节点
\`\`\`

~~~text
### 波浪线围栏里的假标题
~~~

    ### 四空格缩进代码块里的假标题

以上都属于抵达之前。

### 信 ###

信的来源揭晓。
<!-- /zembla:toc -->
`;
    const parsed = parseOutline(md);
    expect(parsed.markerStatus).toBe("present");
    expect(parsed.diagnostics).toEqual([]);
    expect(parsed.title).toBe("雨季");
    expect(parsed.overview).toBe("本部概述。");
    expect(parsed.entries).toHaveLength(2);
    expect(parsed.entries[0]?.title).toBe("抵达之前");
    expect(parsed.entries[0]?.overview).toContain("### 这是代码块里的假标题");
    expect(parsed.entries[0]?.overview).toContain("### 波浪线围栏里的假标题");
    expect(parsed.entries[0]?.overview).toContain("### 四空格缩进代码块里的假标题");
    expect(parsed.entries[1]?.title).toBe("信");
    expect(parsed.entries[1]?.overview).toBe("信的来源揭晓。");
  });

  it("ignores h4 and unspaced hashes inside toc", () => {
    const md = `<!-- zembla:toc -->
### 第一幕

#### 内部小节

###没有空格不算标题
<!-- /zembla:toc -->
`;
    const parsed = parseOutline(md);
    expect(parsed.markerStatus).toBe("present");
    expect(parsed.entries).toHaveLength(1);
    expect(parsed.entries[0]?.title).toBe("第一幕");
    expect(parsed.entries[0]?.overview).toContain("#### 内部小节");
    expect(parsed.entries[0]?.overview).toContain("###没有空格不算标题");
  });

  it("preserves overviews across reorder/rename and avoids duplicate unmatched suffix", () => {
    const md = `---
status: draft
---

# 雨季

本部概述。

<!-- zembla:toc -->
### 抵达之前

林晚收到匿名信。

### 已删章节

旧的概述，不应丢失。

### 信

信的来源揭晓。
<!-- /zembla:toc -->

## 备忘

保留尾部备忘。
`;
    const children = [
      { title: "信" },
      { title: "抵达之时", previousTitle: "抵达之前" },
      { title: "尾声" },
    ];
    const regen = regenerateToc(md, children);
    expect(regen.unmatchedTitles).toEqual(["已删章节"]);
    expect(regen.content).toBe(`---
status: draft
---

# 雨季

本部概述。

<!-- zembla:toc -->
### 信

信的来源揭晓。

### 抵达之时

林晚收到匿名信。

### 尾声

### 已删章节（未对应）

旧的概述，不应丢失。
<!-- /zembla:toc -->

## 备忘

保留尾部备忘。
`);

    const regen2 = regenerateToc(regen.content, children);
    expect(regen2.content).toBe(regen.content);
  });

  it("does not report error when markers are missing and appends toc on regenerate", () => {
    const md = "# 单章或未建区块\n\n只有正文概述。\n";
    const parsed = parseOutline(md);
    expect(parsed.markerStatus).toBe("missing");
    expect(parsed.diagnostics).toEqual([]);
    expect(parsed.entries).toEqual([]);

    const codeExample = "# 指南\n\n```html\n<!-- zembla:toc -->\n```\n";
    const parsedCode = parseOutline(codeExample);
    expect(parsedCode.markerStatus).toBe("missing");
    expect(parsedCode.diagnostics).toEqual([]);

    const regen = regenerateToc(md, [{ title: "第一章" }]);
    expect(regen.content).toBe(
      "# 单章或未建区块\n\n只有正文概述。\n\n<!-- zembla:toc -->\n### 第一章\n<!-- /zembla:toc -->\n",
    );
  });

  it("reports unpaired markers and refuses to overwrite", () => {
    const onlyOpen = "# 标题\n\n<!-- zembla:toc -->\n### 第一幕\n";
    const p1 = parseOutline(onlyOpen);
    expect(p1.markerStatus).toBe("unpaired");
    expect(p1.diagnostics).toEqual([{ kind: "unpaired_open_marker", line: 3 }]);
    expect(() => regenerateToc(onlyOpen, [{ title: "第一幕" }])).toThrow();

    const onlyClose = "# 标题\n\n<!-- /zembla:toc -->\n";
    const p2 = parseOutline(onlyClose);
    expect(p2.markerStatus).toBe("unpaired");
    expect(p2.diagnostics).toEqual([{ kind: "unpaired_close_marker", line: 3 }]);

    const nested = "<!-- zembla:toc -->\n<!-- zembla:toc -->\n<!-- /zembla:toc -->\n";
    const p3 = parseOutline(nested);
    expect(p3.markerStatus).toBe("unpaired");
    expect(p3.diagnostics).toEqual([{ kind: "nested_open_marker", line: 2 }]);
  });

  it("preserves BOM and CRLF line endings", () => {
    const md =
      "\uFEFF---\r\nstatus: draft\r\n---\r\n\r\n# 雨城\r\n\r\n<!-- zembla:toc -->\r\n### 甲\r\n\r\n概述甲\r\n<!-- /zembla:toc -->\r\n";
    const regen = regenerateToc(md, [{ title: "甲" }, { title: "乙" }]);
    expect(regen.content.startsWith("\uFEFF---\r\n")).toBe(true);
    expect(regen.content).toContain(
      "<!-- zembla:toc -->\r\n### 甲\r\n\r\n概述甲\r\n\r\n### 乙\r\n<!-- /zembla:toc -->\r\n",
    );
  });
});
