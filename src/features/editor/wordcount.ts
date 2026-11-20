import { parseDocument } from "yaml";

export interface WordCount {
  /** 不含空白与标点的字数（主显示数字）。 */
  chars: number;
  /** 不含空白、含标点的字符数。 */
  charsWithPunct: number;
}

const UNICODE_PUNCT_RE = /\p{P}/u;
const UNICODE_SPACE_RE = /\s/u;
const EXTRA_ZH_PUNCT_SET = new Set([
  "，",
  "。",
  "！",
  "？",
  "、",
  "；",
  "：",
  "“",
  "”",
  "‘",
  "’",
  "《",
  "》",
  "（",
  "）",
  "【",
  "】",
  "…",
  "—",
  "·",
  "～",
]);

/** 格式化千分位数字。 */
export function formatCountNumber(n: number): string {
  return n.toLocaleString("en-US");
}

/**
 * 统计 Markdown 文档的正文字数（与 Rust `core::wordcount::count` 算法严格一致）：
 * - 去掉有效 YAML frontmatter、HTML 注释与 Markdown 标记字符；
 * - 按 Unicode 标量值计数（emoji 计 1 标量值而非 UTF-16 长度 2）；
 * - 3 万字章节统计 < 10ms。
 */
export function count(text: string): WordCount {
  if (!text) {
    return { chars: 0, charsWithPunct: 0 };
  }

  const body = stripValidFrontmatter(text);
  const state = { chars: 0, charsWithPunct: 0 };

  let fence: { ch: string; len: number } | null = null;
  let inHtmlComment = false;

  let lineStart = 0;
  const len = body.length;
  while (lineStart <= len) {
    const nl = body.indexOf("\n", lineStart);
    const rawEnd = nl === -1 ? len : nl;
    const lineEnd = rawEnd > lineStart && body.charCodeAt(rawEnd - 1) === 13 ? rawEnd - 1 : rawEnd;
    const line = body.slice(lineStart, lineEnd);

    if (fence !== null) {
      if (isClosingFence(line, fence.ch, fence.len)) {
        fence = null;
      } else {
        countPlainSlice(line, state);
      }
    } else {
      const opened = parseOpeningFence(line);
      if (opened !== null) {
        fence = opened;
      } else {
        const cleaned =
          inHtmlComment || line.includes("<!--")
            ? stripHtmlCommentsLine(line, (next) => {
                inHtmlComment = next;
              }, inHtmlComment)
            : line;

        if (cleaned.trim().length > 0 && !isThematicBreak(cleaned) && !isTableSeparator(cleaned)) {
          const afterBlock = stripBlockPrefixes(cleaned);
          countInlineMarkdown(afterBlock, state);
        }
      }
    }

    if (nl === -1) break;
    lineStart = nl + 1;
  }

  return state;
}

function stripValidFrontmatter(raw: string): string {
  const text = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw;
  const firstNl = text.indexOf("\n");
  if (firstNl === -1) return text;
  const firstLineEnd = firstNl > 0 && text.charCodeAt(firstNl - 1) === 13 ? firstNl - 1 : firstNl;
  if (text.slice(0, firstLineEnd).replace(/[ \t]+$/, "") !== "---") {
    return text;
  }

  let pos = firstNl + 1;
  let closeStart = -1;
  let afterClose = text.length;
  while (pos <= text.length) {
    const nl = text.indexOf("\n", pos);
    const rawEnd = nl === -1 ? text.length : nl;
    const lineEnd = rawEnd > pos && text.charCodeAt(rawEnd - 1) === 13 ? rawEnd - 1 : rawEnd;
    const trimmed = text.slice(pos, lineEnd).replace(/[ \t]+$/, "");
    if (trimmed === "---" || trimmed === "...") {
      closeStart = pos;
      afterClose = nl === -1 ? text.length : nl + 1;
      break;
    }
    if (nl === -1) break;
    pos = nl + 1;
  }

  if (closeStart === -1) return text;
  const yamlSlice = text.slice(firstNl + 1, closeStart);
  const doc = parseDocument(yamlSlice, { prettyErrors: false });
  if (doc.errors.length > 0) return text;
  const js: unknown = doc.toJS();
  if (js === null || (typeof js === "object" && !Array.isArray(js))) {
    return text.slice(afterClose);
  }
  return text;
}

function stripUpTo3Spaces(line: string): string | null {
  let i = 0;
  while (i < line.length && line.charCodeAt(i) === 32) {
    i += 1;
    if (i > 3) return null;
  }
  return line.slice(i);
}

function parseOpeningFence(line: string): { ch: string; len: number } | null {
  const trimmed = stripUpTo3Spaces(line);
  if (!trimmed || trimmed.length < 3) return null;
  const ch = trimmed[0];
  if (ch !== "`" && ch !== "~") return null;
  let countLen = 0;
  while (countLen < trimmed.length && trimmed[countLen] === ch) countLen += 1;
  if (countLen < 3) return null;
  const info = trimmed.slice(countLen);
  if (ch === "`" && info.includes("`")) return null;
  return { ch, len: countLen };
}

function isClosingFence(line: string, ch: string, len: number): boolean {
  const trimmed = stripUpTo3Spaces(line);
  if (!trimmed) return false;
  let countLen = 0;
  while (countLen < trimmed.length && trimmed[countLen] === ch) countLen += 1;
  return countLen >= len && trimmed.slice(countLen).trim().length === 0;
}

function stripHtmlCommentsLine(
  line: string,
  setInComment: (next: boolean) => void,
  initial: boolean,
): string {
  let inComment = initial;
  let out = "";
  let rest = line;
  while (rest.length > 0) {
    if (inComment) {
      const end = rest.indexOf("-->");
      if (end !== -1) {
        inComment = false;
        rest = rest.slice(end + 3);
      } else {
        break;
      }
    } else {
      const start = rest.indexOf("<!--");
      if (start !== -1) {
        out += rest.slice(0, start);
        rest = rest.slice(start + 4);
        inComment = true;
      } else {
        out += rest;
        break;
      }
    }
  }
  setInComment(inComment);
  return out;
}

function isThematicBreak(line: string): boolean {
  const trimmed = stripUpTo3Spaces(line);
  if (!trimmed) return false;
  let marker = "";
  let total = 0;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i] ?? "";
    if (ch === " " || ch === "\t") continue;
    if (ch === "-" || ch === "*" || ch === "_") {
      if (marker === "") {
        marker = ch;
        total = 1;
      } else if (marker === ch) {
        total += 1;
      } else {
        return false;
      }
    } else {
      return false;
    }
  }
  return total >= 3;
}

function isTableSeparator(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes("-") || !trimmed.includes("|")) return false;
  let hasDash = false;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i] ?? "";
    if (ch === "-") {
      hasDash = true;
    } else if (ch !== "|" && ch !== ":" && ch !== " " && ch !== "\t") {
      return false;
    }
  }
  return hasDash;
}

function stripBlockPrefixes(input: string): string {
  let line = input;
  for (;;) {
    const trimmed = line.replace(/^[ \t]+/, "");
    if (trimmed.startsWith(">")) {
      const rest = trimmed.slice(1);
      line = rest.startsWith(" ") ? rest.slice(1) : rest;
      continue;
    }
    let hashes = 0;
    while (hashes < trimmed.length && trimmed.charCodeAt(hashes) === 35) hashes += 1;
    if (hashes >= 1 && hashes <= 6) {
      const after = trimmed.slice(hashes);
      if (after.length === 0 || after[0] === " " || after[0] === "\t") {
        let content = after.replace(/^[ \t]+|[ \t]+$/g, "");
        const strippedClosing = stripClosingHashes(content);
        if (strippedClosing !== null) content = strippedClosing;
        return content;
      }
    }
    if (
      (trimmed.startsWith("- ") ||
        trimmed.startsWith("* ") ||
        trimmed.startsWith("+ ") ||
        trimmed.startsWith("-\t") ||
        trimmed.startsWith("*\t") ||
        trimmed.startsWith("+\t")) &&
      trimmed.length >= 2
    ) {
      line = stripTaskPrefix(trimmed.slice(2).replace(/^[ \t]+/, ""));
      continue;
    }
    let digits = 0;
    while (digits < trimmed.length && isAsciiDigit(trimmed.charCodeAt(digits))) digits += 1;
    if (digits >= 1 && digits <= 9) {
      const after = trimmed.slice(digits);
      if (after.startsWith(". ") || after.startsWith(") ")) {
        line = stripTaskPrefix(after.slice(2).replace(/^[ \t]+/, ""));
        continue;
      }
    }
    return trimmed;
  }
}

function stripClosingHashes(s: string): string | null {
  let end = s.length;
  while (end > 0 && s.charCodeAt(end - 1) === 35) end -= 1;
  if (end === s.length) return null;
  if (end === 0) return "";
  const prev = s[end - 1];
  if (prev === " " || prev === "\t") {
    return s.slice(0, end).replace(/[ \t]+$/, "");
  }
  return null;
}

function stripTaskPrefix(s: string): string {
  if (s.startsWith("[ ] ") || s.startsWith("[x] ") || s.startsWith("[X] ")) {
    return s.slice(4);
  }
  return s;
}

function countInlineMarkdown(line: string, state: WordCount): void {
  const len = line.length;
  let i = 0;

  while (i < len) {
    const code = line.charCodeAt(i);

    // 快速路径：高频 CJK 汉字区块（均非空白、非标点、非代理对）
    if (code >= 0x4e00 && code <= 0x9fff) {
      state.chars += 1;
      state.charsWithPunct += 1;
      i += 1;
      continue;
    }

    // 快速路径：ASCII 字母/数字
    if (
      (code >= 48 && code <= 57) ||
      (code >= 65 && code <= 90) ||
      (code >= 97 && code <= 122)
    ) {
      state.chars += 1;
      state.charsWithPunct += 1;
      i += 1;
      continue;
    }

    // 快速路径：ASCII 空白
    if (code === 32 || code === 9 || code === 10 || code === 13) {
      i += 1;
      continue;
    }

    // 1. 反斜杠转义
    if (code === 92 && i + 1 < len && isAsciiPunct(line.charCodeAt(i + 1))) {
      countCodePoint(line.charCodeAt(i + 1), line[i + 1] ?? "", state);
      i += 2;
      continue;
    }

    // 2. 行内代码
    if (code === 96) {
      let ticks = 0;
      while (i + ticks < len && line.charCodeAt(i + ticks) === 96) ticks += 1;
      const closePos = findClosingTicks(line, i + ticks, ticks);
      if (closePos !== -1) {
        countPlainSlice(line.slice(i + ticks, closePos), state);
        i = closePos + ticks;
        continue;
      }
      i += ticks;
      continue;
    }

    // 3. 图片语法 ![alt](url)
    if (code === 33 && i + 1 < len && line.charCodeAt(i + 1) === 91) {
      const parts = matchMdLinkParts(line, i + 1);
      if (parts) {
        i = parts[1];
        continue;
      }
    }

    // 4. 双括号链接 [[...]]
    if (code === 91 && i + 1 < len && line.charCodeAt(i + 1) === 91) {
      const closePos = line.indexOf("]]", i + 2);
      if (closePos !== -1) {
        const inner = line.slice(i + 2, closePos);
        if (!inner.includes("[")) {
          countPlainSlice(wikilinkDisplayText(inner), state);
          i = closePos + 2;
          continue;
        }
      }
    }

    // 5. 标准 Markdown 链接 [text](url)
    if (code === 91) {
      const parts = matchMdLinkParts(line, i);
      if (parts) {
        countInlineMarkdown(line.slice(i + 1, parts[0]), state);
        i = parts[1];
        continue;
      }
    }

    // 6. 删除线 ~~
    if (code === 126 && i + 1 < len && line.charCodeAt(i + 1) === 126) {
      i += 2;
      continue;
    }

    // 7. Markdown 强调标记 * / _ 及表格管道 |
    if (code === 42 || code === 95 || code === 124) {
      i += 1;
      continue;
    }

    // 8. 通用 Unicode 标量值（正确合并 UTF-16 代理对，如 emoji）
    const cp = line.codePointAt(i) ?? code;
    const step = cp > 0xffff ? 2 : 1;
    const ch = step === 2 ? line.slice(i, i + 2) : (line[i] ?? "");
    countCodePoint(cp, ch, state);
    i += step;
  }
}

function findClosingTicks(line: string, start: number, expected: number): number {
  let i = start;
  while (i < line.length) {
    if (line.charCodeAt(i) === 96) {
      let ticks = 0;
      while (i + ticks < line.length && line.charCodeAt(i + ticks) === 96) ticks += 1;
      if (ticks === expected) return i;
      i += ticks;
    } else {
      i += 1;
    }
  }
  return -1;
}

function matchMdLinkParts(line: string, openBracket: number): [number, number] | null {
  let i = openBracket + 1;
  let depth = 1;
  let closeBracket = -1;
  while (i < line.length) {
    const c = line.charCodeAt(i);
    if (c === 92 && i + 1 < line.length) {
      i += 2;
      continue;
    }
    if (c === 91) {
      depth += 1;
    } else if (c === 93) {
      depth -= 1;
      if (depth === 0) {
        closeBracket = i;
        break;
      }
    }
    i += 1;
  }
  if (closeBracket === -1 || closeBracket + 1 >= line.length || line.charCodeAt(closeBracket + 1) !== 40) {
    return null;
  }
  let j = closeBracket + 2;
  let parenDepth = 1;
  while (j < line.length) {
    const c = line.charCodeAt(j);
    if (c === 92 && j + 1 < line.length) {
      j += 2;
      continue;
    }
    if (c === 40) {
      parenDepth += 1;
    } else if (c === 41) {
      parenDepth -= 1;
      if (parenDepth === 0) {
        return [closeBracket, j + 1];
      }
    }
    j += 1;
  }
  return null;
}

function wikilinkDisplayText(inner: string): string {
  const pipe = inner.indexOf("|");
  if (pipe !== -1) {
    const alias = inner.slice(pipe + 1).trim();
    if (alias.length > 0) return alias;
  }
  const hash = inner.indexOf("#");
  const beforeHash = hash === -1 ? inner : inner.slice(0, hash);
  const slash = beforeHash.lastIndexOf("/");
  const afterSlash = slash === -1 ? beforeHash : beforeHash.slice(slash + 1);
  return afterSlash.trim();
}

function countPlainSlice(s: string, state: WordCount): void {
  const len = s.length;
  let i = 0;
  while (i < len) {
    const code = s.charCodeAt(i);
    if (code >= 0x4e00 && code <= 0x9fff) {
      state.chars += 1;
      state.charsWithPunct += 1;
      i += 1;
      continue;
    }
    const cp = s.codePointAt(i) ?? code;
    const step = cp > 0xffff ? 2 : 1;
    const ch = step === 2 ? s.slice(i, i + 2) : (s[i] ?? "");
    countCodePoint(cp, ch, state);
    i += step;
  }
}

function countCodePoint(cp: number, ch: string, state: WordCount): void {
  if (cp === 32 || cp === 9 || cp === 10 || cp === 13 || cp === 0x3000 || UNICODE_SPACE_RE.test(ch)) {
    return;
  }
  state.charsWithPunct += 1;
  if (!isPunctuation(cp, ch)) {
    state.chars += 1;
  }
}

function isPunctuation(cp: number, ch: string): boolean {
  if (cp >= 0x4e00 && cp <= 0x9fff) return false;
  if (EXTRA_ZH_PUNCT_SET.has(ch)) return true;
  return UNICODE_PUNCT_RE.test(ch);
}

function isAsciiDigit(code: number): boolean {
  return code >= 48 && code <= 57;
}

function isAsciiPunct(code: number): boolean {
  return (
    (code >= 33 && code <= 47) ||
    (code >= 58 && code <= 64) ||
    (code >= 91 && code <= 96) ||
    (code >= 123 && code <= 126)
  );
}
