export interface FixedRemarkStringifyOptions {
  bullet: "-" | "*" | "+";
  emphasis: "*" | "_";
  strong: "*" | "_";
  fence: "`" | "~";
  rule: "-" | "*" | "_";
  ruleRepetition: number;
  listItemIndent: "one" | "tab" | "mixed";
  incrementListMarker: boolean;
}
import { parseOutline, TOC_END_MARKER, TOC_START_MARKER } from "../outline/outline";

/**
 * Milkdown / remark-stringify 固定序列化选项（见 docs/plan/05-编辑器.md 第 2 节）。
 * 所有选项在此集中冻结，保证同一 AST 多次序列化输出完全一致。
 */
export const REMARK_STRINGIFY_OPTIONS: FixedRemarkStringifyOptions = {
  bullet: "-",
  emphasis: "*",
  strong: "*",
  fence: "`",
  rule: "-",
  ruleRepetition: 3,
  listItemIndent: "one",
  incrementListMarker: true,
};

/**
 * 还原 remark-stringify 对正文内 `[[wikilink]]` 所加的反斜杠转义（`\[\[...]]` -> `[[...]]`）。
 * 严格跳过围栏代码块、缩进代码块与行内代码跨度，不破坏代码内的原始字符。
 */
export function unescapeWikilinksInMarkdown(md: string): string {
  if (!md.includes("\\[\\[")) {
    return md;
  }

  const lines = md.split("\n");
  let fence: { ch: "`" | "~"; len: number } | null = null;
  let inIndentedCode = false;
  let prevBlank = true;
  const out: string[] = [];

  for (const line of lines) {
    if (fence !== null) {
      const trimmed = line.replace(/^ {0,3}/, "");
      let count = 0;
      while (count < trimmed.length && trimmed[count] === fence.ch) count += 1;
      if (count >= fence.len && trimmed.slice(count).trim().length === 0) {
        fence = null;
        prevBlank = false;
      }
      out.push(line);
      continue;
    }

    const openedFence = matchOpeningFence(line);
    if (openedFence) {
      fence = openedFence;
      inIndentedCode = false;
      prevBlank = false;
      out.push(line);
      continue;
    }

    const blank = line.trim().length === 0;
    const indented = /^ {4}|^\t/.test(line);
    if (inIndentedCode) {
      if (blank || indented) {
        prevBlank = blank;
        out.push(line);
        continue;
      }
      inIndentedCode = false;
    }
    if (prevBlank && !blank && indented) {
      inIndentedCode = true;
      prevBlank = false;
      out.push(line);
      continue;
    }

    out.push(unescapeWikilinksInLine(line));
    prevBlank = blank;
  }

  return out.join("\n");
}

function matchOpeningFence(line: string): { ch: "`" | "~"; len: number } | null {
  const m = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
  if (!m) return null;
  const marker = m[1] ?? "";
  const info = m[2] ?? "";
  const ch = marker[0] as "`" | "~";
  if (ch === "`" && info.includes("`")) return null;
  return { ch, len: marker.length };
}

function unescapeWikilinksInLine(line: string): string {
  if (!line.includes("\\[\\[")) return line;

  let out = "";
  let i = 0;
  while (i < line.length) {
    if (line[i] === "`") {
      let ticks = 0;
      while (i + ticks < line.length && line[i + ticks] === "`") ticks += 1;
      const closeIdx = findClosingTicks(line, i + ticks, ticks);
      if (closeIdx !== -1) {
        out += line.slice(i, closeIdx + ticks);
        i = closeIdx + ticks;
        continue;
      }
      out += line.slice(i, i + ticks);
      i += ticks;
      continue;
    }

    // 避免把原本显式转义的 `\\\[\[...]]` 错误解开；只解开 remark 生成的 `\[\[...]]`。
    if (line.startsWith("\\\\\\[\\[", i)) {
      out += line.slice(i, i + 4);
      i += 4;
      continue;
    }

    if (line.startsWith("\\[\\[", i)) {
      const closeIdx = line.indexOf("]]", i + 4);
      if (closeIdx !== -1) {
        const inner = line.slice(i + 4, closeIdx);
        if (inner.length > 0 && !inner.includes("[") && !inner.includes("\n")) {
          // remark 在某些上下文里也可能转义 `|` 为 `\|`，一并还原。
          const cleanInner = inner.replace(/\\\|/g, "|");
          out += `[[${cleanInner}]]`;
          i = closeIdx + 2;
          continue;
        }
      }
    }

    out += line[i];
    i += 1;
  }
  return out;
}

function findClosingTicks(line: string, start: number, count: number): number {
  let i = start;
  while (i < line.length) {
    if (line[i] === "`") {
      let len = 0;
      while (i + len < line.length && line[i + len] === "`") len += 1;
      if (len === count) return i;
      i += len;
    } else {
      i += 1;
    }
  }
  return -1;
}

/**
 * 规范化 Milkdown 序列化后的 Markdown 输出：
 * 1. 统一换行符为 LF；
 * 2. 还原 `[[wikilink]]`；
 * 3. 与原文的末尾换行习惯保持一致（若原文无末尾空行则去掉多余末尾 \n）。
 */
export function finalizeSerializedMarkdown(rawMd: string, referenceBody?: string): string {
  const lf = rawMd.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  let normalized = unescapeWikilinksInMarkdown(lf);

  if (referenceBody !== undefined) {
    const refEndsWithNl = referenceBody.endsWith("\n");
    if (!refEndsWithNl && normalized.endsWith("\n")) {
      normalized = normalized.slice(0, -1);
    } else if (refEndsWithNl && normalized.length > 0 && !normalized.endsWith("\n")) {
      normalized += "\n";
    }
  }

  return normalized;
}

export interface EditableTocEntry {
  rawTitle: string;
  title: string;
  unmatched: boolean;
  overview: string;
}

export interface SplitTocBody {
  hasToc: boolean;
  beforeToc: string;
  /** 原始目录区块文本（含首尾标记行及末尾换行），未修改时原样拼回。 */
  rawTocBlock: string;
  entries: EditableTocEntry[];
  afterToc: string;
  /** 目录区块前与 beforeToc 之间的原始换行分隔。 */
  leadingSep: string;
  /** 目录区块内部是否原本以换行结束。 */
  tocEndedWithNewline: boolean;
}

/**
 * 供编辑模式拆分大纲目录区块（见 05-编辑器.md 第 2.6 节）：
 * 若正文存在成对 `<!-- zembla:toc --> ... <!-- /zembla:toc -->`，将其拆出供受保护的结构化卡片展示，
 * 防止用户在所见即所得编辑中误删注释标记。
 */
export function splitTocForEditMode(body: string): SplitTocBody {
  const parsed = parseOutline(body);
  if (parsed.markerStatus !== "present" || !parsed.tocRange) {
    return {
      hasToc: false,
      beforeToc: body,
      rawTocBlock: "",
      entries: [],
      afterToc: "",
      leadingSep: "",
      tocEndedWithNewline: false,
    };
  }

  const [tocStart, tocEnd] = parsed.tocRange;
  const rawBefore = body.slice(0, tocStart);
  const beforeToc = rawBefore.replace(/\n+$/, "");
  const leadingSep = rawBefore.slice(beforeToc.length);
  const rawTocBlock = body.slice(tocStart, tocEnd);
  const afterToc = body.slice(tocEnd);

  return {
    hasToc: true,
    beforeToc,
    rawTocBlock,
    entries: parsed.entries.map((entry) => ({
      rawTitle: entry.rawTitle,
      title: entry.title,
      unmatched: entry.unmatched,
      overview: entry.overview,
    })),
    afterToc,
    leadingSep,
    tocEndedWithNewline: rawTocBlock.endsWith("\n"),
  };
}

/** 按受保护的标题列表与编辑后的概述重新渲染目录区块。 */
export function renderTocBlock(
  entries: readonly EditableTocEntry[],
  trailingNewline: boolean,
): string {
  const lines: string[] = [TOC_START_MARKER];
  for (let i = 0; i < entries.length; i++) {
    const item = entries[i];
    if (!item) continue;
    if (i > 0) lines.push("");
    lines.push(`### ${item.rawTitle}`);
    const cleanOverview = item.overview.replace(/\r\n/g, "\n").trim();
    if (cleanOverview.length > 0) {
      lines.push("");
      lines.push(cleanOverview);
    }
  }
  lines.push(TOC_END_MARKER);
  return lines.join("\n") + (trailingNewline ? "\n" : "");
}

/** 将编辑模式拆分后的前置正文、目录区块与后置自由内容拼回完整正文。 */
export function reassembleTocBody(
  split: SplitTocBody,
  nextBeforeToc: string,
  nextEntries: readonly EditableTocEntry[],
  tocModified: boolean,
): string {
  if (!split.hasToc) {
    return nextBeforeToc;
  }
  const tocText = tocModified
    ? renderTocBlock(nextEntries, split.tocEndedWithNewline)
    : split.rawTocBlock;

  const cleanBefore = nextBeforeToc.replace(/\n+$/, "");
  const sep =
    cleanBefore.length === 0 ? "" : split.leadingSep.length > 0 ? split.leadingSep : "\n\n";

  return `${cleanBefore}${sep}${tocText}${split.afterToc}`;
}
