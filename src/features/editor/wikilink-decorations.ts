export interface WikilinkDisplayRange {
  /** 整个 [[...]] 的起止偏移（相对于所在文本节点）。 */
  from: number;
  to: number;
  /** 可见展示文字（如 林晚、阿青、旧铺子）的起止偏移。 */
  labelFrom: number;
  labelTo: number;
  /** 悬停提示用的目标文本（不含 [[ ]]）。 */
  target: string;
}

/**
 * 解析一段文本中的所有 `[[...]]`，拆分出需要隐藏的语法前后缀与实际展示文字区间：
 * - `[[林晚]]` -> 显示 `林晚`
 * - `[[人物/阿青]]` -> 显示 `阿青`（悬停提示 `人物/阿青`）
 * - `[[旧书店|旧铺子]]` -> 显示 `旧铺子`（悬停提示 `旧书店`）
 * - `[[雨夜#二]]` -> 显示 `雨夜`（悬停提示 `雨夜#二`）
 * - 跳过反斜杠转义 `\[[...]]`。
 */
export function computeWikilinkRanges(text: string): WikilinkDisplayRange[] {
  const out: WikilinkDisplayRange[] = [];
  const regex = /\[\[([^[\]\n]+)\]\]/g;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(text)) !== null) {
    const from = match.index;
    if (from > 0 && text[from - 1] === "\\") {
      continue;
    }
    const inner = match[1] ?? "";
    if (inner.trim().length === 0) {
      continue;
    }
    const to = from + match[0].length;
    const innerStart = from + 2;

    const pipeIdx = inner.indexOf("|");
    if (pipeIdx !== -1) {
      const target = inner.slice(0, pipeIdx).trim();
      const aliasRaw = inner.slice(pipeIdx + 1);
      const aliasLeadSpaces = aliasRaw.length - aliasRaw.trimStart().length;
      const aliasTrimmed = aliasRaw.trim();
      if (aliasTrimmed.length > 0) {
        const labelFrom = innerStart + pipeIdx + 1 + aliasLeadSpaces;
        const labelTo = labelFrom + aliasTrimmed.length;
        out.push({ from, to, labelFrom, labelTo, target: target || aliasTrimmed });
        continue;
      }
    }

    const hashIdx = inner.indexOf("#");
    const pathSlice = hashIdx === -1 ? inner : inner.slice(0, hashIdx);
    const slashIdx = pathSlice.lastIndexOf("/");
    const baseRaw = slashIdx === -1 ? pathSlice : pathSlice.slice(slashIdx + 1);
    const leadSpaces = baseRaw.length - baseRaw.trimStart().length;
    const baseTrimmed = baseRaw.trim();
    const baseOffsetInInner = (slashIdx === -1 ? 0 : slashIdx + 1) + leadSpaces;

    if (baseTrimmed.length > 0) {
      const labelFrom = innerStart + baseOffsetInInner;
      const labelTo = labelFrom + baseTrimmed.length;
      out.push({ from, to, labelFrom, labelTo, target: inner.trim() });
    } else {
      const lead = inner.length - inner.trimStart().length;
      const trimmed = inner.trim();
      out.push({
        from,
        to,
        labelFrom: innerStart + lead,
        labelTo: innerStart + lead + trimmed.length,
        target: trimmed,
      });
    }
  }

  return out;
}
