import { HighlightStyle } from "@codemirror/language";
import { tags } from "@lezer/highlight";
import type { MarkdownExtension } from "@lezer/markdown";

/**
 * YAML frontmatter 块级解析扩展：
 * 在文件首行识别 `---` 开头、`---` 或 `...` 结尾的 frontmatter，
 * 防止 CommonMark 将其误判为 Setext 二级标题（粗体加下划线）。
 */
export const frontmatterExtension: MarkdownExtension = {
  defineNodes: [
    { name: "Frontmatter", block: true, style: tags.meta },
    { name: "FrontmatterMark", style: tags.processingInstruction },
  ],
  parseBlock: [
    {
      name: "Frontmatter",
      before: "HorizontalRule",
      parse(cx, line) {
        if (cx.lineStart !== 0) return false;
        const firstTrimmed = line.text.trimEnd();
        if (firstTrimmed !== "---") return false;
        // 若紧跟空行，则是普通水平分割线而非 frontmatter。
        if (cx.peekLine().trim() === "") return false;

        const openStart = 0;
        const openEnd = line.text.length;
        let closeStart = -1;
        let closeEnd = -1;

        while (cx.nextLine()) {
          const trimmed = line.text.trimEnd();
          if (trimmed === "---" || trimmed === "...") {
            closeStart = cx.lineStart;
            closeEnd = cx.lineStart + line.text.length;
            cx.nextLine();
            break;
          }
        }

        if (closeStart !== -1) {
          cx.addElement(
            cx.elt("Frontmatter", openStart, closeEnd, [
              cx.elt("FrontmatterMark", openStart, openEnd),
              cx.elt("FrontmatterMark", closeStart, closeEnd),
            ]),
          );
        } else {
          cx.addElement(
            cx.elt("Frontmatter", openStart, cx.prevLineEnd(), [
              cx.elt("FrontmatterMark", openStart, openEnd),
            ]),
          );
        }
        return true;
      },
    },
  ],
};

/**
 * `[[wikilink]]` 行内语法高亮扩展：
 * 由 Lezer Markdown 内联解析调度，自动跳过代码块、行内代码、反斜杠转义与 frontmatter。
 */
export const wikilinkExtension: MarkdownExtension = {
  defineNodes: [
    { name: "Wikilink", style: tags.link },
    { name: "WikilinkMark", style: tags.processingInstruction },
  ],
  parseInline: [
    {
      name: "Wikilink",
      before: "Link",
      parse(cx, next, pos) {
        if (next !== 91 /* [ */ || cx.char(pos + 1) !== 91) {
          return -1;
        }
        let cursor = pos + 2;
        while (cursor < cx.end) {
          const ch = cx.char(cursor);
          if (ch === 10 /* 
 */ || ch === 13 /*  */) {
            return -1;
          }
          if (ch === 91 /* [ */ && cx.char(cursor + 1) === 91) {
            return -1;
          }
          if (ch === 93 /* ] */ && cx.char(cursor + 1) === 93) {
            if (cursor === pos + 2) return -1;
            const end = cursor + 2;
            cx.addElement(
              cx.elt("Wikilink", pos, end, [
                cx.elt("WikilinkMark", pos, pos + 2),
                cx.elt("WikilinkMark", cursor, end),
              ]),
            );
            return end;
          }
          cursor += 1;
        }
        return -1;
      },
    },
  ],
};

/** 源码模式高亮样式：去掉 defaultHighlightStyle 的标题下划线，保持温润纸面质感。 */
export const zemblaSourceHighlight = HighlightStyle.define([
  { tag: tags.heading, fontWeight: "600", color: "var(--color-ink)", textDecoration: "none" },
  {
    tag: tags.heading1,
    fontWeight: "600",
    color: "var(--color-ink)",
    fontSize: "1.22em",
    textDecoration: "none",
  },
  {
    tag: tags.heading2,
    fontWeight: "600",
    color: "var(--color-ink)",
    fontSize: "1.1em",
    textDecoration: "none",
  },
  { tag: tags.heading3, fontWeight: "600", color: "var(--color-ink)", textDecoration: "none" },
  { tag: tags.strong, fontWeight: "600" },
  { tag: tags.emphasis, fontStyle: "italic" },
  { tag: tags.strikethrough, textDecoration: "line-through", color: "var(--color-ink-faint)" },
  { tag: tags.link, color: "var(--color-accent)" },
  { tag: tags.url, color: "var(--color-accent)" },
  { tag: tags.quote, color: "var(--color-ink-soft)" },
  { tag: tags.monospace, color: "var(--color-ink-soft)" },
  {
    tag: [tags.processingInstruction, tags.contentSeparator, tags.meta],
    color: "var(--color-ink-faint)",
  },
]);
