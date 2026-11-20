//! Markdown `[[链接]]` 解析与改写（T2.5）。
//!
//! 见 `docs/plan/03-作品格式规范.md` 第 8 节：
//! - 支持 `[[名称]]`、`[[分类/名称]]`、`[[名称|别名]]`、`[[名称#锚点]]` 及组合形式。
//! - 跳过围栏代码块、缩进代码块、行内代码（按 CommonMark 反引号长度匹配）与反斜杠转义 `\[[...]`。
//! - 同时解析有效 YAML frontmatter 标量字符串内的链接（如 `pov`、`characters`、`relations`），跳过 YAML `#` 注释。
//! - 所有 `byte_start..byte_end` 均相对于输入 `text` 的精确字节偏移（含可选 UTF-8 BOM）。

use serde::{Deserialize, Serialize};

/// 文本中识别到的一处 `[[...]]` 链接。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LinkSpan {
    /// 整个 `[[...]]` 在输入 `text` 中的起始字节偏移（含 `[[`）。
    pub byte_start: usize,
    /// 整个 `[[...]]` 在输入 `text` 中的结束字节偏移（含 `]]`）。
    pub byte_end: usize,
    /// 目标文本（去掉 `#锚点` 和 `|别名` 并 trim 之后）。
    pub target: String,
    /// 可选标题锚点（不含 `#`）。
    pub anchor: Option<String>,
    /// 可选显示别名（不含 `|`）。
    pub alias: Option<String>,
    /// 是否位于 YAML frontmatter 内。
    pub in_frontmatter: bool,
}

#[derive(Debug, Clone, Copy)]
struct LineSlice<'a> {
    text: &'a str,
    start: usize,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct FenceState {
    ch: char,
    len: usize,
    blockquote_depth: usize,
}

/// 按 `[[target#anchor|alias]]` 规则组装链接文本。
pub fn format_wikilink(target: &str, anchor: Option<&str>, alias: Option<&str>) -> String {
    let mut out = String::with_capacity(target.len() + 8);
    out.push_str("[[");
    out.push_str(target);
    if let Some(a) = anchor {
        out.push('#');
        out.push_str(a);
    }
    if let Some(al) = alias {
        out.push('|');
        out.push_str(al);
    }
    out.push_str("]]");
    out
}

/// 按给定的非重叠字节区间替换原文中的链接文本，其余字节（含 BOM、换行符、注释、代码块）原样保留。
pub fn apply_rewrites(text: &str, rewrites: &[(usize, usize, String)]) -> String {
    if rewrites.is_empty() {
        return text.to_owned();
    }
    let mut sorted: Vec<&(usize, usize, String)> = rewrites.iter().collect();
    sorted.sort_by_key(|(start, end, _)| (*start, *end));

    let mut out = String::with_capacity(text.len());
    let mut cursor = 0usize;
    for (start, end, replacement) in sorted {
        if *start < cursor || *end < *start || *end > text.len() {
            continue;
        }
        out.push_str(&text[cursor..*start]);
        out.push_str(replacement);
        cursor = *end;
    }
    out.push_str(&text[cursor..]);
    out
}

/// 解析 Markdown 文档（含有效 YAML frontmatter）中的所有 `[[链接]]`。
pub fn parse(text: &str) -> Vec<LinkSpan> {
    if text.is_empty() {
        return Vec::new();
    }

    let bom_len = if text.starts_with('\u{feff}') {
        '\u{feff}'.len_utf8()
    } else {
        0
    };
    let body = &text[bom_len..];
    let lines = split_lines_with_offsets(body, bom_len);
    if lines.is_empty() {
        return Vec::new();
    }

    let mut out = Vec::new();
    let fm_end = valid_frontmatter_end(&lines, text);
    if fm_end > 1 {
        for line in &lines[1..fm_end - 1] {
            parse_yaml_line_links(line.text, line.start, &mut out);
        }
    }

    parse_markdown_body_links(&lines[fm_end..], &mut out);
    out
}

fn split_lines_with_offsets<'a>(text: &'a str, base_offset: usize) -> Vec<LineSlice<'a>> {
    let mut out = Vec::new();
    let bytes = text.as_bytes();
    let mut start = 0usize;
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i] == b'\n' {
            let line_end = if i > start && bytes[i - 1] == b'\r' {
                i - 1
            } else {
                i
            };
            out.push(LineSlice {
                text: &text[start..line_end],
                start: base_offset + start,
            });
            start = i + 1;
        }
        i += 1;
    }
    if start < bytes.len() {
        let line_end = if text[start..].ends_with('\r') {
            bytes.len() - 1
        } else {
            bytes.len()
        };
        out.push(LineSlice {
            text: &text[start..line_end],
            start: base_offset + start,
        });
    }
    out
}

fn valid_frontmatter_end(lines: &[LineSlice<'_>], full_text: &str) -> usize {
    let Some(first) = lines.first() else {
        return 0;
    };
    if first.text.trim_end_matches([' ', '\t']) != "---" {
        return 0;
    }
    let mut close_idx = None;
    for (idx, line) in lines.iter().enumerate().skip(1) {
        let trimmed = line.text.trim_end_matches([' ', '\t']);
        if trimmed == "---" || trimmed == "..." {
            close_idx = Some(idx);
            break;
        }
    }
    let Some(close_idx) = close_idx else {
        return 0;
    };
    let yaml_start = lines[1].start;
    let yaml_end = lines[close_idx].start;
    let yaml_slice = if yaml_start <= yaml_end && yaml_end <= full_text.len() {
        &full_text[yaml_start..yaml_end]
    } else {
        return 0;
    };
    if yaml_serde::from_str::<yaml_serde::Value>(yaml_slice).is_ok() {
        close_idx + 1
    } else {
        0
    }
}

/// 提取 YAML frontmatter 行内的 `[[...]]`，跳过 `#` 注释与反斜杠转义。
fn parse_yaml_line_links(line: &str, line_start: usize, out: &mut Vec<LinkSpan>) {
    let bytes = line.as_bytes();
    let mut i = 0usize;
    let mut quote: Option<u8> = None;

    while i < bytes.len() {
        match quote {
            Some(b'\'') => {
                if bytes[i] == b'\'' {
                    if i + 1 < bytes.len() && bytes[i + 1] == b'\'' {
                        i += 2;
                        continue;
                    }
                    quote = None;
                    i += 1;
                    continue;
                }
            }
            Some(b'"') => {
                if bytes[i] == b'\\' && i + 1 < bytes.len() {
                    i += 2;
                    continue;
                }
                if bytes[i] == b'"' {
                    quote = None;
                    i += 1;
                    continue;
                }
            }
            _ => {
                if bytes[i] == b'\'' || bytes[i] == b'"' {
                    quote = Some(bytes[i]);
                    i += 1;
                    continue;
                }
                if bytes[i] == b'#' && (i == 0 || bytes[i - 1] == b' ' || bytes[i - 1] == b'\t') {
                    break;
                }
                if bytes[i] == b'\\' && i + 1 < bytes.len() {
                    i += 2;
                    continue;
                }
            }
        }

        if bytes[i..].starts_with(b"[[") {
            let search_end = match quote {
                Some(q) => find_closing_quote(line, i + 2, q).unwrap_or(bytes.len()),
                None => bytes.len(),
            };
            if let Some(close_rel) = line[i + 2..search_end].find("]]") {
                let inner = &line[i + 2..i + 2 + close_rel];
                if !inner.contains("[[")
                    && let Some((target, anchor, alias)) = parse_wikilink_inner(inner)
                {
                    out.push(LinkSpan {
                        byte_start: line_start + i,
                        byte_end: line_start + i + 2 + close_rel + 2,
                        target,
                        anchor,
                        alias,
                        in_frontmatter: true,
                    });
                    i += 2 + close_rel + 2;
                    continue;
                }
            }
        }
        i += 1;
    }
}

fn find_closing_quote(line: &str, start: usize, quote: u8) -> Option<usize> {
    let bytes = line.as_bytes();
    let mut i = start;
    while i < bytes.len() {
        if quote == b'"' && bytes[i] == b'\\' && i + 1 < bytes.len() {
            i += 2;
            continue;
        }
        if quote == b'\'' && bytes[i] == b'\'' && i + 1 < bytes.len() && bytes[i + 1] == b'\'' {
            i += 2;
            continue;
        }
        if bytes[i] == quote {
            return Some(i);
        }
        i += 1;
    }
    None
}

fn parse_markdown_body_links(lines: &[LineSlice<'_>], out: &mut Vec<LinkSpan>) {
    let mut fence: Option<FenceState> = None;
    let mut in_indented_code = false;
    let mut prev_blank = true;
    let mut paragraph: Vec<(usize, &str)> = Vec::new();

    for line in lines {
        let (bq_depth, inner_offset, inner) = strip_blockquote_prefixes(line.text);
        let inner_abs_start = line.start + inner_offset;

        if let Some(active) = fence {
            if bq_depth < active.blockquote_depth && inner.trim().is_empty() {
                fence = None;
                prev_blank = true;
                continue;
            }
            if bq_depth >= active.blockquote_depth && is_closing_fence(inner, active) {
                fence = None;
                prev_blank = false;
            }
            continue;
        }

        if let Some(new_fence) = parse_opening_fence(inner, bq_depth) {
            flush_paragraph(&mut paragraph, out);
            fence = Some(new_fence);
            in_indented_code = false;
            prev_blank = false;
            continue;
        }

        let is_blank = inner.trim().is_empty();
        if in_indented_code {
            if is_blank || has_four_space_indent(inner) {
                prev_blank = is_blank;
                continue;
            }
            in_indented_code = false;
        }

        if paragraph.is_empty() && prev_blank && !is_blank && has_four_space_indent(inner) {
            in_indented_code = true;
            prev_blank = false;
            continue;
        }

        if is_blank {
            flush_paragraph(&mut paragraph, out);
            prev_blank = true;
            continue;
        }

        if is_non_paragraph_block_start(inner) {
            flush_paragraph(&mut paragraph, out);
            parse_inline_segments(&[(inner_abs_start, inner)], out);
            prev_blank = false;
            continue;
        }

        paragraph.push((inner_abs_start, inner));
        prev_blank = false;
    }

    flush_paragraph(&mut paragraph, out);
}

fn flush_paragraph(paragraph: &mut Vec<(usize, &str)>, out: &mut Vec<LinkSpan>) {
    if !paragraph.is_empty() {
        parse_inline_segments(paragraph, out);
        paragraph.clear();
    }
}

/// 对一段连续段落（或单行块级文本）按 CommonMark 规则扫描行内代码跨度、转义和 `[[...]]`。
fn parse_inline_segments(segments: &[(usize, &str)], out: &mut Vec<LinkSpan>) {
    let mut seg_idx = 0usize;
    let mut pos = 0usize;

    while seg_idx < segments.len() {
        let (seg_start, seg_text) = segments[seg_idx];
        let bytes = seg_text.as_bytes();
        if pos >= bytes.len() {
            seg_idx += 1;
            pos = 0;
            continue;
        }

        if bytes[pos] == b'\\' {
            if pos + 1 < bytes.len() && bytes[pos + 1].is_ascii_punctuation() {
                pos += 2;
            } else {
                pos += 1;
            }
            continue;
        }

        if bytes[pos] == b'`' {
            let run_len = count_run(bytes, pos, b'`');
            if let Some((close_seg, close_after)) =
                find_closing_backtick_run(segments, seg_idx, pos + run_len, run_len)
            {
                seg_idx = close_seg;
                pos = close_after;
            } else {
                pos += run_len;
            }
            continue;
        }

        if bytes[pos..].starts_with(b"[[") {
            if let Some(close_rel) = seg_text[pos + 2..].find("]]") {
                let inner = &seg_text[pos + 2..pos + 2 + close_rel];
                if !inner.contains("[[")
                    && let Some((target, anchor, alias)) = parse_wikilink_inner(inner)
                {
                    out.push(LinkSpan {
                        byte_start: seg_start + pos,
                        byte_end: seg_start + pos + 2 + close_rel + 2,
                        target,
                        anchor,
                        alias,
                        in_frontmatter: false,
                    });
                    pos += 2 + close_rel + 2;
                    continue;
                }
            }
            pos += 2;
            continue;
        }

        pos += 1;
    }
}

fn find_closing_backtick_run(
    segments: &[(usize, &str)],
    start_seg: usize,
    start_pos: usize,
    expected_len: usize,
) -> Option<(usize, usize)> {
    let mut seg_idx = start_seg;
    let mut pos = start_pos;
    while seg_idx < segments.len() {
        let bytes = segments[seg_idx].1.as_bytes();
        while pos < bytes.len() {
            if bytes[pos] == b'`' {
                let run_len = count_run(bytes, pos, b'`');
                if run_len == expected_len {
                    return Some((seg_idx, pos + run_len));
                }
                pos += run_len;
            } else {
                pos += 1;
            }
        }
        seg_idx += 1;
        pos = 0;
    }
    None
}

fn count_run(bytes: &[u8], start: usize, needle: u8) -> usize {
    let mut i = start;
    while i < bytes.len() && bytes[i] == needle {
        i += 1;
    }
    i - start
}

fn parse_wikilink_inner(inner: &str) -> Option<(String, Option<String>, Option<String>)> {
    if inner.contains('\n') || inner.contains('\r') {
        return None;
    }
    let (target_and_anchor, alias) = match inner.split_once('|') {
        Some((left, right)) => (left, Some(right.to_owned())),
        None => (inner, None),
    };
    let (raw_target, anchor) = match target_and_anchor.split_once('#') {
        Some((t, a)) => (t, Some(a.to_owned())),
        None => (target_and_anchor, None),
    };
    let target = raw_target.trim();
    if target.is_empty() {
        return None;
    }
    Some((target.to_owned(), anchor, alias))
}

fn strip_blockquote_prefixes(line: &str) -> (usize, usize, &str) {
    let bytes = line.as_bytes();
    let mut i = 0usize;
    let mut depth = 0usize;
    loop {
        let mut spaces = 0usize;
        let mut j = i;
        while j < bytes.len() && bytes[j] == b' ' && spaces < 3 {
            spaces += 1;
            j += 1;
        }
        if j < bytes.len() && bytes[j] == b'>' {
            j += 1;
            if j < bytes.len() && bytes[j] == b' ' {
                j += 1;
            }
            depth += 1;
            i = j;
        } else {
            break;
        }
    }
    (depth, i, &line[i..])
}

fn strip_up_to_3_spaces(line: &str) -> Option<&str> {
    let bytes = line.as_bytes();
    let mut spaces = 0usize;
    while spaces < bytes.len() && bytes[spaces] == b' ' {
        spaces += 1;
        if spaces > 3 {
            return None;
        }
    }
    Some(&line[spaces..])
}

fn has_four_space_indent(line: &str) -> bool {
    let mut cols = 0usize;
    for ch in line.chars() {
        match ch {
            ' ' => cols += 1,
            '\t' => cols += 4 - (cols % 4),
            _ => break,
        }
        if cols >= 4 {
            return true;
        }
    }
    false
}

fn parse_opening_fence(line: &str, blockquote_depth: usize) -> Option<FenceState> {
    let stripped = strip_up_to_3_spaces(line)?;
    let first = stripped.chars().next()?;
    if first != '`' && first != '~' {
        return None;
    }
    let count = stripped.chars().take_while(|&c| c == first).count();
    if count < 3 {
        return None;
    }
    let info = &stripped[count..];
    if first == '`' && info.contains('`') {
        return None;
    }
    Some(FenceState {
        ch: first,
        len: count,
        blockquote_depth,
    })
}

fn is_closing_fence(line: &str, open: FenceState) -> bool {
    let Some(stripped) = strip_up_to_3_spaces(line) else {
        return false;
    };
    let count = stripped.chars().take_while(|&c| c == open.ch).count();
    if count < open.len {
        return false;
    }
    stripped[count..].trim().is_empty()
}

fn is_non_paragraph_block_start(line: &str) -> bool {
    let Some(stripped) = strip_up_to_3_spaces(line) else {
        return false;
    };
    if stripped.starts_with('#') {
        return true;
    }
    if stripped.starts_with("- ")
        || stripped.starts_with("* ")
        || stripped.starts_with("+ ")
        || stripped.starts_with("-\t")
        || stripped.starts_with("*\t")
        || stripped.starts_with("+\t")
    {
        return true;
    }
    let digits = stripped.bytes().take_while(|b| b.is_ascii_digit()).count();
    if digits > 0 && digits <= 9 {
        let rest = &stripped[digits..];
        if rest.starts_with(". ") || rest.starts_with(") ") {
            return true;
        }
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_basic_path_alias_and_anchor_wikilinks() {
        let text = "见[[林晚]]、[[人物/阿青]]、[[设定/人物/陈溯]]、[[林晚|她]]、[[雨夜#二]]与[[人物/林晚#背景|主角]]。";
        let spans = parse(text);
        assert_eq!(spans.len(), 6);

        assert_eq!(spans[0].target, "林晚");
        assert_eq!(spans[0].anchor, None);
        assert_eq!(spans[0].alias, None);
        assert_eq!(&text[spans[0].byte_start..spans[0].byte_end], "[[林晚]]");

        assert_eq!(spans[1].target, "人物/阿青");
        assert_eq!(spans[2].target, "设定/人物/陈溯");

        assert_eq!(spans[3].target, "林晚");
        assert_eq!(spans[3].alias.as_deref(), Some("她"));

        assert_eq!(spans[4].target, "雨夜");
        assert_eq!(spans[4].anchor.as_deref(), Some("二"));

        assert_eq!(spans[5].target, "人物/林晚");
        assert_eq!(spans[5].anchor.as_deref(), Some("背景"));
        assert_eq!(spans[5].alias.as_deref(), Some("主角"));
    }

    #[test]
    fn ignores_code_blocks_inline_code_and_escapes() {
        let text = concat!(
            "正文[[真实链接]]，\\[[转义假链接]]，\\\\[[双重反斜杠真链接]]。\n",
            "行内 `[[行内代码]]` 与 ``内含 ` [[多反引号代码]]``，以及未闭合`[[未闭合反引号后]]。\n",
            "```markdown\n",
            "[[围栏代码块]]\n",
            "```\n",
            "~~~\n",
            "[[波浪线代码块]]\n",
            "~~~\n\n",
            "    [[缩进代码块第一行]]\n",
            "    [[缩进代码块第二行]]\n\n",
            "> ```\n",
            "> [[引用内代码块]]\n",
            "> ```\n",
            "> [[引用内真链接]]\n",
            "多行`行内代码\n",
            "[[跨行行内代码]]`和[[跨行后真链接]]。\n"
        );
        let spans = parse(text);
        let targets: Vec<&str> = spans.iter().map(|s| s.target.as_str()).collect();
        assert_eq!(
            targets,
            vec![
                "真实链接",
                "双重反斜杠真链接",
                "未闭合反引号后",
                "引用内真链接",
                "跨行后真链接",
            ]
        );
    }

    #[test]
    fn parses_frontmatter_links_and_preserves_bom_crlf_byte_offsets() {
        let text = "\u{feff}---\r\n# 注释里的 [[假链接]]\r\npov: \"[[林晚]]\"\r\ncharacters: [\"[[陈溯]]\", \"[[人物/阿青]]\"] # 尾注 [[假]]\r\n---\r\n\r\n正文 [[旧书店|旧铺子]]。\r\n";
        let spans = parse(text);
        let targets: Vec<(&str, bool)> = spans
            .iter()
            .map(|s| (s.target.as_str(), s.in_frontmatter))
            .collect();
        assert_eq!(
            targets,
            vec![
                ("林晚", true),
                ("陈溯", true),
                ("人物/阿青", true),
                ("旧书店", false),
            ]
        );
        for span in &spans {
            assert!(text[span.byte_start..span.byte_end].starts_with("[["));
            assert!(text[span.byte_start..span.byte_end].ends_with("]]"));
        }

        let rewrites = vec![
            (
                spans[0].byte_start,
                spans[0].byte_end,
                format_wikilink(
                    "林晓",
                    spans[0].anchor.as_deref(),
                    spans[0].alias.as_deref(),
                ),
            ),
            (
                spans[3].byte_start,
                spans[3].byte_end,
                format_wikilink(
                    "老书店",
                    spans[3].anchor.as_deref(),
                    spans[3].alias.as_deref(),
                ),
            ),
        ];
        let rewritten = apply_rewrites(text, &rewrites);
        assert!(
            rewritten.starts_with("\u{feff}---\r\n# 注释里的 [[假链接]]\r\npov: \"[[林晓]]\"\r\n")
        );
        assert!(rewritten.ends_with("正文 [[老书店|旧铺子]]。\r\n"));
    }

    #[test]
    fn handles_invalid_frontmatter_and_malformed_brackets() {
        let invalid_fm = "---\ntitle: [unclosed\n---\n[[正文链接]]\n";
        let spans = parse(invalid_fm);
        assert_eq!(spans.len(), 1);
        assert!(!spans[0].in_frontmatter);
        assert_eq!(spans[0].target, "正文链接");

        let malformed = "[[]] [[   ]] [[外层未闭 [[内层链接]] [[换行\n断开]]";
        let spans2 = parse(malformed);
        assert_eq!(spans2.len(), 1);
        assert_eq!(spans2[0].target, "内层链接");
    }
}
