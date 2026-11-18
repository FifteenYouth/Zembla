/**
 * 大纲文件解析与目录区块生成（T2.2，与 Rust `core::outline` 保持一致）。
 *
 * 见 docs/plan/03-作品格式规范.md 第 5 节：
 * - 目录区块由独占一行的 `<!-- zembla:toc -->` 与 `<!-- /zembla:toc -->` 界定（前后允许空白）。
 * - 找不到标记时不报错；标记不成对或重复时在诊断中报告。
 * - 仅在区块范围内按 CommonMark 块规则解析三级 ATX 标题（`### `），
 *   代码块（围栏或 4 空格缩进）内的 `###` 绝不误判为目录项。
 */

export const TOC_START_MARKER = "<!-- zembla:toc -->";
export const TOC_END_MARKER = "<!-- /zembla:toc -->";
export const UNMATCHED_SUFFIX = "（未对应）";

export type TocMarkerStatus = "present" | "missing" | "unpaired";

export type OutlineDiagnostic =
  | { kind: "unpaired_open_marker"; line: number }
  | { kind: "unpaired_close_marker"; line: number }
  | { kind: "nested_open_marker"; line: number }
  | { kind: "duplicate_toc_block"; line: number };

export interface TocEntry {
  rawTitle: string;
  title: string;
  unmatched: boolean;
  overview: string;
  headingLine: number;
}

export interface ParsedOutline {
  title: string | null;
  overview: string;
  markerStatus: TocMarkerStatus;
  diagnostics: OutlineDiagnostic[];
  entries: TocEntry[];
  /** 目录区块（含首尾标记行）在原文（不含 BOM）中的字符偏移范围 [start, end) */
  tocRange: [number, number] | null;
}

export interface TocChildInput {
  title: string;
  previousTitle?: string;
}

export interface RegeneratedOutline {
  content: string;
  unmatchedTitles: string[];
}

interface LineSpan {
  lineNo: number;
  text: string;
  start: number;
  endWithEol: number;
}

interface FenceState {
  ch: "`" | "~";
  len: number;
}

export function parseOutline(input: string): ParsedOutline {
  const text = input.startsWith("\uFEFF") ? input.slice(1) : input;
  const lines = splitLinesWithOffsets(text);
  const bodyStartIdx = frontmatterEndLineIndex(lines);

  let fence: FenceState | null = null;
  let openLine: { idx: number; lineNo: number } | null = null;
  const blocks: Array<{ openIdx: number; closeIdx: number }> = [];
  const diagnostics: OutlineDiagnostic[] = [];

  for (let idx = bodyStartIdx; idx < lines.length; idx++) {
    const line = lines[idx];
    if (!line) continue;

    if (fence !== null) {
      if (isClosingFence(line.text, fence)) {
        fence = null;
      }
      continue;
    }

    const trimmed = line.text.trim();
    if (trimmed === TOC_START_MARKER) {
      if (openLine !== null) {
        diagnostics.push({ kind: "nested_open_marker", line: line.lineNo });
      } else {
        openLine = { idx, lineNo: line.lineNo };
      }
      continue;
    }

    if (trimmed === TOC_END_MARKER) {
      if (openLine !== null) {
        if (blocks.length > 0) {
          const startLine = lines[openLine.idx];
          diagnostics.push({
            kind: "duplicate_toc_block",
            line: startLine ? startLine.lineNo : openLine.lineNo,
          });
        }
        blocks.push({ openIdx: openLine.idx, closeIdx: idx });
        openLine = null;
      } else {
        diagnostics.push({ kind: "unpaired_close_marker", line: line.lineNo });
      }
      continue;
    }

    const openedFence = parseOpeningFence(line.text);
    if (openedFence !== null) {
      fence = openedFence;
    }
  }

  if (openLine !== null) {
    diagnostics.push({ kind: "unpaired_open_marker", line: openLine.lineNo });
  }

  const markerStatus: TocMarkerStatus =
    diagnostics.length > 0 ? "unpaired" : blocks.length === 0 ? "missing" : "present";

  let entries: TocEntry[] = [];
  let tocRange: [number, number] | null = null;
  let headerEndIdx = lines.length;

  const firstBlock = blocks[0];
  if (markerStatus === "present" && firstBlock) {
    const openSpan = lines[firstBlock.openIdx];
    const closeSpan = lines[firstBlock.closeIdx];
    if (openSpan && closeSpan) {
      entries = parseTocEntries(lines.slice(firstBlock.openIdx + 1, firstBlock.closeIdx));
      tocRange = [openSpan.start, closeSpan.endWithEol];
      headerEndIdx = firstBlock.openIdx;
    }
  }

  const { title, overview } = extractTitleAndOverview(lines.slice(bodyStartIdx, headerEndIdx));

  return {
    title,
    overview,
    markerStatus,
    diagnostics,
    entries,
    tocRange,
  };
}

export function regenerateToc(
  input: string,
  children: readonly TocChildInput[],
): RegeneratedOutline {
  const parsed = parseOutline(input);
  if (parsed.markerStatus === "unpaired") {
    throw new Error("大纲目录区块的 <!-- zembla:toc --> 标记不成对，请先修复后再更新目录。");
  }

  const hasBom = input.startsWith("\uFEFF");
  const body = hasBom ? input.slice(1) : input;
  const eol = detectLineEnding(body);

  const used = new Array<boolean>(parsed.entries.length).fill(false);
  const exactIndex = new Map<string, number[]>();
  const foldedIndex = new Map<string, number[]>();

  parsed.entries.forEach((entry, idx) => {
    const nfcTitle = entry.title.normalize("NFC");
    const exactList = exactIndex.get(nfcTitle) ?? [];
    exactList.push(idx);
    exactIndex.set(nfcTitle, exactList);

    const folded = comparisonKey(entry.title);
    const foldedList = foldedIndex.get(folded) ?? [];
    foldedList.push(idx);
    foldedIndex.set(folded, foldedList);
  });

  const takeMatch = (keyTitle: string): number | null => {
    const trimmed = keyTitle.trim();
    const nfc = trimmed.normalize("NFC");
    for (const idx of exactIndex.get(nfc) ?? []) {
      if (!used[idx]) {
        used[idx] = true;
        return idx;
      }
    }
    const folded = comparisonKey(trimmed);
    for (const idx of foldedIndex.get(folded) ?? []) {
      if (!used[idx]) {
        used[idx] = true;
        return idx;
      }
    }
    return null;
  };

  const rendered: Array<{ heading: string; overview: string }> = [];
  for (const child of children) {
    let matched = takeMatch(child.title);
    if (matched === null && child.previousTitle !== undefined) {
      matched = takeMatch(child.previousTitle);
    }
    const overview = matched !== null ? (parsed.entries[matched]?.overview ?? "") : "";
    rendered.push({ heading: child.title.trim(), overview });
  }

  const unmatchedTitles: string[] = [];
  parsed.entries.forEach((entry, idx) => {
    if (!used[idx]) {
      const base = entry.title.trim();
      unmatchedTitles.push(base);
      rendered.push({
        heading: `${base}${UNMATCHED_SUFFIX}`,
        overview: entry.overview,
      });
    }
  });

  const tocLines: string[] = [TOC_START_MARKER];
  rendered.forEach((item, i) => {
    if (i > 0) {
      tocLines.push("");
    }
    tocLines.push(`### ${item.heading}`);
    if (item.overview.length > 0) {
      tocLines.push("");
      for (const overviewLine of item.overview.split("\n")) {
        tocLines.push(overviewLine);
      }
    }
  });
  tocLines.push(TOC_END_MARKER);
  const tocBlock = tocLines.join(eol);

  let outBody: string;
  if (parsed.tocRange !== null) {
    const [start, end] = parsed.tocRange;
    const slice = body.slice(0, end);
    const trailingEol = slice.endsWith("\n");
    outBody = body.slice(0, start) + tocBlock + (trailingEol ? eol : "") + body.slice(end);
  } else {
    outBody = body;
    if (body.length > 0) {
      if (!body.endsWith("\n")) {
        outBody += eol;
      }
      if (body.replace(/[\r\n]+$/, "").length > 0) {
        outBody += eol;
      }
    }
    outBody += tocBlock;
    if (body.endsWith("\n")) {
      outBody += eol;
    }
  }

  return {
    content: hasBom ? `\uFEFF${outBody}` : outBody,
    unmatchedTitles,
  };
}

function comparisonKey(value: string): string {
  return value.normalize("NFC").toLowerCase();
}

function splitLinesWithOffsets(text: string): LineSpan[] {
  if (text.length === 0) return [];
  const out: LineSpan[] = [];
  let start = 0;
  let lineNo = 1;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "\n") {
      const lineEnd = i > start && text[i - 1] === "\r" ? i - 1 : i;
      out.push({
        lineNo,
        text: text.slice(start, lineEnd),
        start,
        endWithEol: i + 1,
      });
      lineNo += 1;
      start = i + 1;
    }
  }
  if (start < text.length) {
    const lineEnd = text.endsWith("\r") ? text.length - 1 : text.length;
    out.push({
      lineNo,
      text: text.slice(start, lineEnd),
      start,
      endWithEol: text.length,
    });
  }
  return out;
}

function frontmatterEndLineIndex(lines: readonly LineSpan[]): number {
  const first = lines[0];
  if (!first || first.text.replace(/[ \t]+$/, "") !== "---") {
    return 0;
  }
  for (let idx = 1; idx < lines.length; idx++) {
    const trimmed = lines[idx]?.text.replace(/[ \t]+$/, "");
    if (trimmed === "---" || trimmed === "...") {
      return idx + 1;
    }
  }
  return 0;
}

function parseTocEntries(lines: readonly LineSpan[]): TocEntry[] {
  const entries: TocEntry[] = [];
  let currentTitle: { raw: string; line: number } | null = null;
  let currentBody: string[] = [];
  let fence: FenceState | null = null;
  let prevBlank = true;
  let inParagraph = false;

  for (const line of lines) {
    if (fence !== null) {
      if (isClosingFence(line.text, fence)) {
        fence = null;
        prevBlank = false;
        inParagraph = false;
      }
      if (currentTitle !== null) {
        currentBody.push(line.text);
      }
      continue;
    }

    const openedFence = parseOpeningFence(line.text);
    if (openedFence !== null) {
      fence = openedFence;
      prevBlank = false;
      inParagraph = false;
      if (currentTitle !== null) {
        currentBody.push(line.text);
      }
      continue;
    }

    const isIndentedCode = !inParagraph && prevBlank && hasFourSpaceIndent(line.text);
    if (isIndentedCode) {
      prevBlank = false;
      if (currentTitle !== null) {
        currentBody.push(line.text);
      }
      continue;
    }

    const heading = parseAtxHeading(line.text, 3);
    if (heading !== null) {
      if (currentTitle !== null) {
        entries.push(buildEntry(currentTitle.raw, currentTitle.line, currentBody));
        currentBody = [];
      }
      currentTitle = { raw: heading, line: line.lineNo };
      prevBlank = false;
      inParagraph = false;
      continue;
    }

    const blank = line.text.trim().length === 0;
    prevBlank = blank;
    inParagraph = !blank && !isBlockPrefix(line.text);
    if (currentTitle !== null) {
      currentBody.push(line.text);
    }
  }

  if (currentTitle !== null) {
    entries.push(buildEntry(currentTitle.raw, currentTitle.line, currentBody));
  }

  return entries;
}

function buildEntry(rawTitle: string, headingLine: number, bodyLines: readonly string[]): TocEntry {
  const unmatched = rawTitle.endsWith(UNMATCHED_SUFFIX);
  const title = unmatched
    ? rawTitle.slice(0, rawTitle.length - UNMATCHED_SUFFIX.length).trimEnd()
    : rawTitle;
  return {
    rawTitle,
    title,
    unmatched,
    overview: trimBlankLines(bodyLines),
    headingLine,
  };
}

function extractTitleAndOverview(lines: readonly LineSpan[]): {
  title: string | null;
  overview: string;
} {
  let title: string | null = null;
  const overviewLines: string[] = [];
  let fence: FenceState | null = null;
  let prevBlank = true;
  let inParagraph = false;

  for (const line of lines) {
    if (fence !== null) {
      if (isClosingFence(line.text, fence)) {
        fence = null;
        prevBlank = false;
        inParagraph = false;
      }
      overviewLines.push(line.text);
      continue;
    }

    const openedFence = parseOpeningFence(line.text);
    if (openedFence !== null) {
      fence = openedFence;
      prevBlank = false;
      inParagraph = false;
      overviewLines.push(line.text);
      continue;
    }

    const isIndentedCode = !inParagraph && prevBlank && hasFourSpaceIndent(line.text);
    if (isIndentedCode) {
      prevBlank = false;
      overviewLines.push(line.text);
      continue;
    }

    if (title === null) {
      const h1 = parseAtxHeading(line.text, 1);
      if (h1 !== null) {
        title = h1;
        prevBlank = false;
        inParagraph = false;
        continue;
      }
    }

    const blank = line.text.trim().length === 0;
    prevBlank = blank;
    inParagraph = !blank && !isBlockPrefix(line.text);
    overviewLines.push(line.text);
  }

  return {
    title,
    overview: trimBlankLines(overviewLines),
  };
}

function trimBlankLines(lines: readonly string[]): string {
  let start = 0;
  while (start < lines.length && (lines[start]?.trim().length ?? 0) === 0) {
    start++;
  }
  let end = lines.length;
  while (end > start && (lines[end - 1]?.trim().length ?? 0) === 0) {
    end--;
  }
  return lines.slice(start, end).join("\n");
}

function parseOpeningFence(line: string): FenceState | null {
  const stripped = stripUpTo3Spaces(line);
  if (stripped === null || stripped.length === 0) return null;
  const ch = stripped[0];
  if (ch !== "`" && ch !== "~") return null;
  let count = 0;
  while (count < stripped.length && stripped[count] === ch) {
    count++;
  }
  if (count < 3) return null;
  const info = stripped.slice(count);
  if (ch === "`" && info.includes("`")) return null;
  return { ch, len: count };
}

function isClosingFence(line: string, open: FenceState): boolean {
  const stripped = stripUpTo3Spaces(line);
  if (stripped === null) return false;
  let count = 0;
  while (count < stripped.length && stripped[count] === open.ch) {
    count++;
  }
  if (count < open.len) return false;
  return stripped.slice(count).trim().length === 0;
}

function parseAtxHeading(line: string, level: number): string | null {
  const stripped = stripUpTo3Spaces(line);
  if (stripped === null) return null;
  let hashes = 0;
  while (hashes < stripped.length && stripped[hashes] === "#") {
    hashes++;
  }
  if (hashes !== level) return null;
  const after = stripped.slice(hashes);
  if (after.length > 0 && after[0] !== " " && after[0] !== "\t") {
    return null;
  }
  const trimmed = after.replace(/^[ \t]+|[ \t]+$/g, "");
  if (trimmed.endsWith("#")) {
    const noHashes = trimmed.replace(/#+$/, "");
    if (noHashes.length === 0 || noHashes.endsWith(" ") || noHashes.endsWith("\t")) {
      return noHashes.replace(/[ \t]+$/g, "");
    }
  }
  return trimmed;
}

function stripUpTo3Spaces(line: string): string | null {
  let spaces = 0;
  while (spaces < line.length && line[spaces] === " ") {
    spaces++;
  }
  if (spaces > 3 || line[spaces] === "\t") {
    return null;
  }
  return line.slice(spaces);
}

function hasFourSpaceIndent(line: string): boolean {
  let width = 0;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === " ") {
      width += 1;
    } else if (ch === "\t") {
      width += 4;
    } else {
      break;
    }
    if (width >= 4) return true;
  }
  return false;
}

function isBlockPrefix(line: string): boolean {
  const stripped = stripUpTo3Spaces(line);
  if (stripped === null) return false;
  return stripped.startsWith(">") || stripped.startsWith("#") || stripped.startsWith("<!--");
}

function detectLineEnding(text: string): "\r\n" | "\n" {
  const crlf = text.split("\r\n").length - 1;
  const totalLf = text.split("\n").length - 1;
  return crlf > 0 && crlf * 2 >= totalLf ? "\r\n" : "\n";
}
