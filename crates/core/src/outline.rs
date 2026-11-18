//! 大纲文件解析、目录区块生成与概述保留（T2.2）。
//!
//! 见 `docs/plan/03-作品格式规范.md` 第 5 节：
//! - 目录区块由独占一行的 `<!-- zembla:toc -->` 与 `<!-- /zembla:toc -->` 界定（前后允许空白）。
//! - 找不到标记时不报错；标记不成对或重复时在诊断中报告。
//! - 仅在区块范围内按 CommonMark 块规则解析三级 ATX 标题（`### `），
//!   代码块（围栏或 4 空格缩进）内的 `###` 绝不误判为目录项。

use crate::{Error, Result, naming::comparison_key};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use unicode_normalization::UnicodeNormalization;

/// 目录区块开始标记。
pub const TOC_START_MARKER: &str = "<!-- zembla:toc -->";
/// 目录区块结束标记。
pub const TOC_END_MARKER: &str = "<!-- /zembla:toc -->";
/// 未对应旧条目的后缀。
pub const UNMATCHED_SUFFIX: &str = "（未对应）";

/// 目录区块标记的状态。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TocMarkerStatus {
    /// 成对出现，目录区块有效。
    Present,
    /// 文件中没有目录标记（合法状态，不报错）。
    Missing,
    /// 标记不成对、顺序错误或重复。
    Unpaired,
}

/// 大纲解析诊断类型。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum OutlineDiagnostic {
    /// 只有开始标记，缺少结束标记。
    UnpairedOpenMarker { line: usize },
    /// 只有结束标记，缺少开始标记。
    UnpairedCloseMarker { line: usize },
    /// 出现嵌套的开始标记。
    NestedOpenMarker { line: usize },
    /// 出现多个目录区块。
    DuplicateTocBlock { line: usize },
}

/// 目录区块中的单个下级条目。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TocEntry {
    /// 标题原文本（不含 `### `，若原本带 `（未对应）` 则包含该后缀）。
    pub raw_title: String,
    /// 去掉尾部 `（未对应）` 后的基础显示名。
    pub title: String,
    /// 是否带有 `（未对应）` 标记。
    pub unmatched: bool,
    /// 该条目在父大纲目录区块中的概述文本。
    pub overview: String,
    /// 该 `###` 标题在原文中的 1-based 行号。
    pub heading_line: usize,
}

/// 解析后的大纲文件结构。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ParsedOutline {
    /// 文件中的第一个一级标题（位于目录区块之前），若有。
    pub title: Option<String>,
    /// 一级标题之后、目录区块（或末尾）之前的本节点概述。
    pub overview: String,
    /// 目录区块标记状态。
    pub marker_status: TocMarkerStatus,
    /// 标记不成对等诊断信息（标记缺失时为空）。
    pub diagnostics: Vec<OutlineDiagnostic>,
    /// 目录区块内的下级条目列表。
    pub entries: Vec<TocEntry>,
    /// 目录区块（含首尾标记行）在原文（不含 BOM）中的字节范围 `[start, end)`。
    pub toc_byte_range: Option<(usize, usize)>,
}

/// 重新生成目录区块时传入的目标下级节点描述。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TocChildInput<'a> {
    /// 当前节点显示名。
    pub title: &'a str,
    /// 改名前的旧显示名（若为改名操作可保留原概述）。
    pub previous_title: Option<&'a str>,
}

impl<'a> TocChildInput<'a> {
    pub fn new(title: &'a str) -> Self {
        Self {
            title,
            previous_title: None,
        }
    }

    pub fn renamed(title: &'a str, previous_title: &'a str) -> Self {
        Self {
            title,
            previous_title: Some(previous_title),
        }
    }
}

/// 重新生成目录区块的结果。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RegeneratedOutline {
    /// 重新生成后的完整文件文本（保留原 BOM 与换行风格）。
    pub content: String,
    /// 未匹配到现有子节点、被移至末尾并标为 `（未对应）` 的旧条目标题列表。
    pub unmatched_titles: Vec<String>,
}

#[derive(Debug, Clone, Copy)]
struct LineSpan<'a> {
    /// 1-based 行号。
    line_no: usize,
    /// 不含行尾换行符的行内容。
    text: &'a str,
    /// 本行起始字节偏移（相对于传入文本）。
    start: usize,
    /// 含行尾换行符在内的结束字节偏移。
    end_with_eol: usize,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct FenceState {
    ch: char,
    len: usize,
}

/// 解析大纲 Markdown 文本。
pub fn parse_outline(input: &str) -> ParsedOutline {
    let text = input.strip_prefix('\u{feff}').unwrap_or(input);
    let lines = split_lines_with_offsets(text);
    let body_start_idx = frontmatter_end_line_index(&lines);

    let mut fence: Option<FenceState> = None;
    let mut open_line: Option<(usize, usize)> = None; // (line_idx, line_no)
    let mut blocks: Vec<(usize, usize)> = Vec::new(); // (open_idx, close_idx)
    let mut diagnostics = Vec::new();

    for (idx, line) in lines.iter().enumerate().skip(body_start_idx) {
        if let Some(active) = fence {
            if is_closing_fence(line.text, active) {
                fence = None;
            }
            continue;
        }

        let trimmed = line.text.trim();
        if trimmed == TOC_START_MARKER {
            if open_line.is_some() {
                diagnostics.push(OutlineDiagnostic::NestedOpenMarker { line: line.line_no });
            } else {
                open_line = Some((idx, line.line_no));
            }
            continue;
        }
        if trimmed == TOC_END_MARKER {
            if let Some((start_idx, _)) = open_line.take() {
                if !blocks.is_empty() {
                    diagnostics.push(OutlineDiagnostic::DuplicateTocBlock {
                        line: lines[start_idx].line_no,
                    });
                }
                blocks.push((start_idx, idx));
            } else {
                diagnostics.push(OutlineDiagnostic::UnpairedCloseMarker { line: line.line_no });
            }
            continue;
        }

        if let Some(new_fence) = parse_opening_fence(line.text) {
            fence = Some(new_fence);
        }
    }

    if let Some((_, line_no)) = open_line {
        diagnostics.push(OutlineDiagnostic::UnpairedOpenMarker { line: line_no });
    }

    let marker_status = if !diagnostics.is_empty() {
        TocMarkerStatus::Unpaired
    } else if blocks.is_empty() {
        TocMarkerStatus::Missing
    } else {
        TocMarkerStatus::Present
    };

    let (entries, toc_byte_range, header_end_idx) = if marker_status == TocMarkerStatus::Present {
        let (open_idx, close_idx) = blocks[0];
        let toc_entries = parse_toc_entries(&lines[open_idx + 1..close_idx]);
        let byte_start = lines[open_idx].start;
        let byte_end = lines[close_idx].end_with_eol;
        (toc_entries, Some((byte_start, byte_end)), open_idx)
    } else {
        (Vec::new(), None, lines.len())
    };

    let (title, overview) = extract_title_and_overview(&lines[body_start_idx..header_end_idx]);

    ParsedOutline {
        title,
        overview,
        marker_status,
        diagnostics,
        entries,
        toc_byte_range,
    }
}

/// 按磁盘下级节点列表重新生成目录区块，按标题匹配保留原概述。
///
/// - 找不到目录标记时，将新目录区块追加到文件末尾。
/// - 标记成对时，仅替换标记之间的内容，标记前后文本逐字节保持不变。
/// - 标记不成对时返回错误，绝不破坏原文件。
pub fn regenerate_toc(input: &str, children: &[TocChildInput<'_>]) -> Result<RegeneratedOutline> {
    let parsed = parse_outline(input);
    if parsed.marker_status == TocMarkerStatus::Unpaired {
        return Err(Error::InvalidPath(
            "大纲目录区块的 <!-- zembla:toc --> 标记不成对，请先修复后再更新目录。".into(),
        ));
    }

    let (has_bom, body) = match input.strip_prefix('\u{feff}') {
        Some(rest) => (true, rest),
        None => (false, input),
    };
    let eol = detect_line_ending(body);

    // 准备已有条目供按标题匹配，保留未匹配到的旧条目。
    let mut used = vec![false; parsed.entries.len()];
    let mut exact_index: HashMap<String, Vec<usize>> = HashMap::new();
    let mut folded_index: HashMap<String, Vec<usize>> = HashMap::new();
    for (idx, entry) in parsed.entries.iter().enumerate() {
        let nfc_title: String = entry.title.nfc().collect();
        exact_index.entry(nfc_title).or_default().push(idx);
        folded_index
            .entry(comparison_key(&entry.title))
            .or_default()
            .push(idx);
    }

    let take_match = |key_title: &str, used: &mut [bool]| -> Option<usize> {
        let nfc_key: String = key_title.trim().nfc().collect();
        if let Some(candidates) = exact_index.get(&nfc_key) {
            for &idx in candidates {
                if !used[idx] {
                    used[idx] = true;
                    return Some(idx);
                }
            }
        }
        let folded = comparison_key(key_title.trim());
        if let Some(candidates) = folded_index.get(&folded) {
            for &idx in candidates {
                if !used[idx] {
                    used[idx] = true;
                    return Some(idx);
                }
            }
        }
        None
    };

    struct RenderedItem {
        heading: String,
        overview: String,
    }

    let mut rendered: Vec<RenderedItem> = Vec::with_capacity(children.len());
    for child in children {
        let matched = take_match(child.title, &mut used).or_else(|| {
            child
                .previous_title
                .and_then(|prev| take_match(prev, &mut used))
        });
        let overview = matched
            .map(|idx| parsed.entries[idx].overview.clone())
            .unwrap_or_default();
        rendered.push(RenderedItem {
            heading: child.title.trim().to_owned(),
            overview,
        });
    }

    let mut unmatched_titles = Vec::new();
    for (idx, entry) in parsed.entries.iter().enumerate() {
        if !used[idx] {
            let base = entry.title.trim();
            unmatched_titles.push(base.to_owned());
            rendered.push(RenderedItem {
                heading: format!("{base}{UNMATCHED_SUFFIX}"),
                overview: entry.overview.clone(),
            });
        }
    }

    let mut toc_lines: Vec<String> = Vec::new();
    toc_lines.push(TOC_START_MARKER.to_owned());
    for (i, item) in rendered.iter().enumerate() {
        if i > 0 {
            toc_lines.push(String::new());
        }
        toc_lines.push(format!("### {}", item.heading));
        if !item.overview.is_empty() {
            toc_lines.push(String::new());
            for overview_line in item.overview.lines() {
                toc_lines.push(overview_line.to_owned());
            }
        }
    }
    toc_lines.push(TOC_END_MARKER.to_owned());
    let toc_block = toc_lines.join(eol);

    let mut out_body = String::with_capacity(body.len() + toc_block.len() + 8);
    if let Some((start, end)) = parsed.toc_byte_range {
        let trailing_eol = body[..end].ends_with("\r\n") || body[..end].ends_with('\n');
        out_body.push_str(&body[..start]);
        out_body.push_str(&toc_block);
        if trailing_eol {
            out_body.push_str(eol);
        }
        out_body.push_str(&body[end..]);
    } else {
        out_body.push_str(body);
        if !body.is_empty() {
            if !body.ends_with('\n') {
                out_body.push_str(eol);
            }
            if !body.trim_end_matches(['\r', '\n']).is_empty() {
                out_body.push_str(eol);
            }
        }
        out_body.push_str(&toc_block);
        if body.ends_with('\n') {
            out_body.push_str(eol);
        }
    }

    let content = if has_bom {
        format!("\u{feff}{out_body}")
    } else {
        out_body
    };

    Ok(RegeneratedOutline {
        content,
        unmatched_titles,
    })
}

fn split_lines_with_offsets(text: &str) -> Vec<LineSpan<'_>> {
    if text.is_empty() {
        return Vec::new();
    }
    let mut out = Vec::new();
    let bytes = text.as_bytes();
    let mut start = 0usize;
    let mut line_no = 1usize;
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i] == b'\n' {
            let line_end = if i > start && bytes[i - 1] == b'\r' {
                i - 1
            } else {
                i
            };
            out.push(LineSpan {
                line_no,
                text: &text[start..line_end],
                start,
                end_with_eol: i + 1,
            });
            line_no += 1;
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
        out.push(LineSpan {
            line_no,
            text: &text[start..line_end],
            start,
            end_with_eol: bytes.len(),
        });
    }
    out
}

fn frontmatter_end_line_index(lines: &[LineSpan<'_>]) -> usize {
    let Some(first) = lines.first() else {
        return 0;
    };
    if first.text.trim_end_matches([' ', '\t']) != "---" {
        return 0;
    }
    for (idx, line) in lines.iter().enumerate().skip(1) {
        let trimmed = line.text.trim_end_matches([' ', '\t']);
        if trimmed == "---" || trimmed == "..." {
            return idx + 1;
        }
    }
    0
}

fn parse_toc_entries(lines: &[LineSpan<'_>]) -> Vec<TocEntry> {
    let mut entries: Vec<TocEntry> = Vec::new();
    let mut current_title: Option<(String, usize)> = None;
    let mut current_body: Vec<&str> = Vec::new();
    let mut fence: Option<FenceState> = None;
    let mut prev_blank = true;
    let mut in_paragraph = false;

    for line in lines {
        if let Some(active) = fence {
            if is_closing_fence(line.text, active) {
                fence = None;
                prev_blank = false;
                in_paragraph = false;
            }
            if current_title.is_some() {
                current_body.push(line.text);
            }
            continue;
        }

        if let Some(new_fence) = parse_opening_fence(line.text) {
            fence = Some(new_fence);
            prev_blank = false;
            in_paragraph = false;
            if current_title.is_some() {
                current_body.push(line.text);
            }
            continue;
        }

        let is_indented_code = !in_paragraph && prev_blank && has_four_space_indent(line.text);
        if is_indented_code {
            prev_blank = false;
            if current_title.is_some() {
                current_body.push(line.text);
            }
            continue;
        }

        if let Some(heading) = parse_atx_heading(line.text, 3) {
            if let Some((raw, heading_line)) = current_title.take() {
                entries.push(build_entry(raw, heading_line, &current_body));
                current_body.clear();
            }
            current_title = Some((heading, line.line_no));
            prev_blank = false;
            in_paragraph = false;
            continue;
        }

        let blank = line.text.trim().is_empty();
        prev_blank = blank;
        in_paragraph = !blank && !is_block_prefix(line.text);
        if current_title.is_some() {
            current_body.push(line.text);
        }
    }

    if let Some((raw, heading_line)) = current_title {
        entries.push(build_entry(raw, heading_line, &current_body));
    }

    entries
}

fn build_entry(raw_title: String, heading_line: usize, body_lines: &[&str]) -> TocEntry {
    let (title, unmatched) = match raw_title.strip_suffix(UNMATCHED_SUFFIX) {
        Some(base) => (base.trim_end().to_owned(), true),
        None => (raw_title.clone(), false),
    };
    TocEntry {
        raw_title,
        title,
        unmatched,
        overview: trim_blank_lines(body_lines),
        heading_line,
    }
}

fn extract_title_and_overview(lines: &[LineSpan<'_>]) -> (Option<String>, String) {
    let mut title: Option<String> = None;
    let mut overview_lines: Vec<&str> = Vec::new();
    let mut fence: Option<FenceState> = None;
    let mut prev_blank = true;
    let mut in_paragraph = false;

    for line in lines {
        if let Some(active) = fence {
            if is_closing_fence(line.text, active) {
                fence = None;
                prev_blank = false;
                in_paragraph = false;
            }
            overview_lines.push(line.text);
            continue;
        }

        if let Some(new_fence) = parse_opening_fence(line.text) {
            fence = Some(new_fence);
            prev_blank = false;
            in_paragraph = false;
            overview_lines.push(line.text);
            continue;
        }

        let is_indented_code = !in_paragraph && prev_blank && has_four_space_indent(line.text);
        if is_indented_code {
            prev_blank = false;
            overview_lines.push(line.text);
            continue;
        }

        if title.is_none()
            && let Some(h1) = parse_atx_heading(line.text, 1)
        {
            title = Some(h1);
            prev_blank = false;
            in_paragraph = false;
            continue;
        }

        let blank = line.text.trim().is_empty();
        prev_blank = blank;
        in_paragraph = !blank && !is_block_prefix(line.text);
        overview_lines.push(line.text);
    }

    (title, trim_blank_lines(&overview_lines))
}

fn trim_blank_lines(lines: &[&str]) -> String {
    let start = lines
        .iter()
        .position(|l| !l.trim().is_empty())
        .unwrap_or(lines.len());
    let end = lines
        .iter()
        .rposition(|l| !l.trim().is_empty())
        .map_or(start, |i| i + 1);
    lines[start..end].join("\n")
}

fn parse_opening_fence(line: &str) -> Option<FenceState> {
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

fn parse_atx_heading(line: &str, level: usize) -> Option<String> {
    let stripped = strip_up_to_3_spaces(line)?;
    let hashes = stripped.bytes().take_while(|&b| b == b'#').count();
    if hashes != level {
        return None;
    }
    let after = &stripped[hashes..];
    if !after.is_empty() && !after.starts_with([' ', '\t']) {
        return None;
    }
    let trimmed = after.trim_matches([' ', '\t']);
    // 剥离 CommonMark 可选闭合 # 序列（前面须有空白，或整行只剩 #）。
    let without_closing = if let Some(no_hashes) = trimmed
        .strip_suffix(|c| c == '#')
        .map(|s| s.trim_end_matches('#'))
    {
        if no_hashes.is_empty() || no_hashes.ends_with([' ', '\t']) {
            no_hashes.trim_end_matches([' ', '\t'])
        } else {
            trimmed
        }
    } else {
        trimmed
    };
    Some(without_closing.to_owned())
}

fn strip_up_to_3_spaces(line: &str) -> Option<&str> {
    let spaces = line.bytes().take_while(|&b| b == b' ').count();
    if spaces > 3 || line[spaces..].starts_with('\t') {
        return None;
    }
    Some(&line[spaces..])
}

fn has_four_space_indent(line: &str) -> bool {
    let mut width = 0usize;
    for b in line.bytes() {
        match b {
            b' ' => width += 1,
            b'\t' => width += 4,
            _ => break,
        }
        if width >= 4 {
            return true;
        }
    }
    false
}

fn is_block_prefix(line: &str) -> bool {
    let Some(s) = strip_up_to_3_spaces(line) else {
        return false;
    };
    s.starts_with('>') || s.starts_with('#') || s.starts_with("<!--")
}

fn detect_line_ending(text: &str) -> &'static str {
    let crlf = text.matches("\r\n").count();
    let total_lf = text.matches('\n').count();
    if crlf > 0 && crlf * 2 >= total_lf {
        "\r\n"
    } else {
        "\n"
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;

    #[test]
    fn ignores_hashes_inside_fenced_and_indented_code_blocks() {
        let md = "---
status: draft
---

# 雨季

本部概述。

<!-- zembla:toc -->
### 抵达之前

正文前先放一段示例：

```markdown
### 这是代码块里的假标题
不是下级节点
```

~~~text
### 波浪线围栏里的假标题
~~~

    ### 四空格缩进代码块里的假标题

以上都属于抵达之前。

### 信 ###

信的来源揭晓。
<!-- /zembla:toc -->

## 备忘

这里有 ### 也不该算在目录里。
";

        let parsed = parse_outline(md);
        assert_eq!(parsed.marker_status, TocMarkerStatus::Present);
        assert!(parsed.diagnostics.is_empty());
        assert_eq!(parsed.title.as_deref(), Some("雨季"));
        assert_eq!(parsed.overview, "本部概述。");
        assert_eq!(parsed.entries.len(), 2);
        assert_eq!(parsed.entries[0].title, "抵达之前");
        assert!(
            parsed.entries[0]
                .overview
                .contains("### 这是代码块里的假标题")
        );
        assert!(
            parsed.entries[0]
                .overview
                .contains("### 波浪线围栏里的假标题")
        );
        assert!(
            parsed.entries[0]
                .overview
                .contains("### 四空格缩进代码块里的假标题")
        );
        assert_eq!(parsed.entries[1].title, "信");
        assert_eq!(parsed.entries[1].overview, "信的来源揭晓。");
    }

    #[test]
    fn ignores_h4_and_unspaced_hashes_inside_toc() {
        let md = "<!-- zembla:toc -->
### 第一幕

#### 内部小节

###没有空格不算标题
<!-- /zembla:toc -->
";
        let parsed = parse_outline(md);
        assert_eq!(parsed.marker_status, TocMarkerStatus::Present);
        assert_eq!(parsed.entries.len(), 1);
        assert_eq!(parsed.entries[0].title, "第一幕");
        assert!(parsed.entries[0].overview.contains("#### 内部小节"));
        assert!(parsed.entries[0].overview.contains("###没有空格不算标题"));
    }

    #[test]
    fn preserves_overviews_marks_unmatched_and_avoids_duplicate_suffix() {
        let md = "---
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
";
        let children = vec![
            TocChildInput::new("信"),
            TocChildInput::renamed("抵达之时", "抵达之前"),
            TocChildInput::new("尾声"),
        ];
        let regen = regenerate_toc(md, &children).unwrap();
        assert_eq!(regen.unmatched_titles, vec!["已删章节"]);

        let expected = "---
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
";
        assert_eq!(regen.content, expected);

        // 再次重新生成，不应出现重复的“（未对应）（未对应）”。
        let regen2 = regenerate_toc(&regen.content, &children).unwrap();
        assert_eq!(regen2.content, expected);
        assert_eq!(regen2.unmatched_titles, vec!["已删章节"]);

        // 如果后来把“已删章节”重新建回磁盘，应自动恢复对应并保留原概述。
        let restored = regenerate_toc(
            &regen2.content,
            &[
                TocChildInput::new("信"),
                TocChildInput::new("抵达之时"),
                TocChildInput::new("已删章节"),
                TocChildInput::new("尾声"),
            ],
        )
        .unwrap();
        assert!(restored.unmatched_titles.is_empty());
        let parsed_restored = parse_outline(&restored.content);
        assert!(!parsed_restored.entries[2].unmatched);
        assert_eq!(parsed_restored.entries[2].title, "已删章节");
        assert_eq!(parsed_restored.entries[2].overview, "旧的概述，不应丢失。");
    }

    #[test]
    fn missing_markers_do_not_error_and_regenerate_appends_at_end() {
        let md = "# 单章或未建区块

只有正文概述。
";
        let parsed = parse_outline(md);
        assert_eq!(parsed.marker_status, TocMarkerStatus::Missing);
        assert!(parsed.diagnostics.is_empty());
        assert!(parsed.entries.is_empty());
        assert_eq!(parsed.title.as_deref(), Some("单章或未建区块"));
        assert_eq!(parsed.overview, "只有正文概述。");

        // 围栏代码块里的示例标记也不算缺失错误或不成对错误。
        let with_code_example = "# 指南

```html
<!-- zembla:toc -->
```
";
        let parsed_example = parse_outline(with_code_example);
        assert_eq!(parsed_example.marker_status, TocMarkerStatus::Missing);
        assert!(parsed_example.diagnostics.is_empty());

        let regen = regenerate_toc(md, &[TocChildInput::new("第一章")]).unwrap();
        assert_eq!(
            regen.content,
            "# 单章或未建区块

只有正文概述。

<!-- zembla:toc -->
### 第一章
<!-- /zembla:toc -->
"
        );
    }

    #[test]
    fn unpaired_markers_are_reported_and_refuse_overwrite() {
        let only_open = "# 标题

<!-- zembla:toc -->
### 第一幕
";
        let p1 = parse_outline(only_open);
        assert_eq!(p1.marker_status, TocMarkerStatus::Unpaired);
        assert_eq!(
            p1.diagnostics,
            vec![OutlineDiagnostic::UnpairedOpenMarker { line: 3 }]
        );
        assert!(regenerate_toc(only_open, &[TocChildInput::new("第一幕")]).is_err());

        let only_close = "# 标题

<!-- /zembla:toc -->
";
        let p2 = parse_outline(only_close);
        assert_eq!(p2.marker_status, TocMarkerStatus::Unpaired);
        assert_eq!(
            p2.diagnostics,
            vec![OutlineDiagnostic::UnpairedCloseMarker { line: 3 }]
        );
        assert!(regenerate_toc(only_close, &[TocChildInput::new("第一幕")]).is_err());

        let nested = "<!-- zembla:toc -->
<!-- zembla:toc -->
<!-- /zembla:toc -->
";
        let p3 = parse_outline(nested);
        assert_eq!(p3.marker_status, TocMarkerStatus::Unpaired);
        assert_eq!(
            p3.diagnostics,
            vec![OutlineDiagnostic::NestedOpenMarker { line: 2 }]
        );
    }

    #[test]
    fn preserves_bom_and_crlf_line_endings() {
        let md = "\u{feff}---
status: draft
---

# 雨城

<!-- zembla:toc -->
### 甲

概述甲
<!-- /zembla:toc -->
";
        let regen =
            regenerate_toc(md, &[TocChildInput::new("甲"), TocChildInput::new("乙")]).unwrap();
        assert!(regen.content.starts_with(
            "\u{feff}---
"
        ));
        assert!(regen.content.contains(
            "<!-- zembla:toc -->
### 甲

概述甲

### 乙
<!-- /zembla:toc -->
"
        ));
    }

    #[test]
    fn parses_and_roundtrips_sample_work_outlines() {
        let root_path =
            Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/示例作品/大纲/_大纲.md");
        let root_raw = std::fs::read_to_string(root_path).unwrap();
        let parsed = parse_outline(&root_raw);
        assert_eq!(parsed.marker_status, TocMarkerStatus::Present);
        assert!(parsed.diagnostics.is_empty());
        assert_eq!(parsed.title.as_deref(), Some("雨城"));
        assert_eq!(parsed.entries.len(), 2);
        assert_eq!(parsed.entries[0].title, "初入雨城");
        assert_eq!(parsed.entries[1].title, "潮声渐起");

        let regen = regenerate_toc(
            &root_raw,
            &[
                TocChildInput::new("初入雨城"),
                TocChildInput::new("潮声渐起"),
            ],
        )
        .unwrap();
        assert_eq!(regen.content, root_raw);
    }
}
