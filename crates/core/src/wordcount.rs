//! 中英文正文字数统计（T3.4，与前端 `src/features/editor/wordcount.ts` 保持严格一致）。
//!
//! 见 `docs/plan/05-编辑器.md` 第 5 节：
//! - 去掉有效 YAML frontmatter、HTML 注释标记、Markdown 标记字符（`#`、`*`、`_`、`~~`、`[[ ]]`、图片语法、链接 URL）后统计正文；
//! - `chars`：Unicode 标量值个数，排除所有空白与标点（Unicode General Category `P*` + 中文标点）；
//! - `chars_with_punct`：排除空白后的 Unicode 标量值个数。

use serde::{Deserialize, Serialize};
use std::borrow::Cow;
use unicode_general_category::{GeneralCategory, get_general_category};

/// 字数统计结果。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct WordCount {
    /// 不含空白与标点的字数（主显示数字）。
    pub chars: usize,
    /// 不含空白、含标点的字符数。
    pub chars_with_punct: usize,
}

/// 统计 Markdown 文档的正文字数（自动剥离有效 frontmatter 与 Markdown 标记）。
pub fn count(text: &str) -> WordCount {
    if text.is_empty() {
        return WordCount::default();
    }
    let body = strip_valid_frontmatter(text);
    let mut chars = 0usize;
    let mut chars_with_punct = 0usize;

    let mut in_fence: Option<(char, usize)> = None;
    let mut in_html_comment = false;

    for raw_line in body.lines() {
        let line = raw_line.strip_suffix('\r').unwrap_or(raw_line);

        if let Some((fence_ch, fence_len)) = in_fence {
            if is_closing_fence(line, fence_ch, fence_len) {
                in_fence = None;
            } else {
                count_plain_slice(line, &mut chars, &mut chars_with_punct);
            }
            continue;
        }

        if let Some(opened) = parse_opening_fence(line) {
            in_fence = Some(opened);
            continue;
        }

        let clean_comment = strip_html_comments_line(line, &mut in_html_comment);
        let stripped_line = clean_comment.as_ref();
        if stripped_line.trim().is_empty() {
            continue;
        }
        if is_thematic_break(stripped_line) || is_table_separator(stripped_line) {
            continue;
        }

        let after_block = strip_block_prefixes(stripped_line);
        count_inline_markdown(after_block, &mut chars, &mut chars_with_punct);
    }

    WordCount {
        chars,
        chars_with_punct,
    }
}

fn strip_valid_frontmatter(text: &str) -> &str {
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    let Some(first_nl) = text.find('\n') else {
        return text;
    };
    let first_line = text[..first_nl]
        .strip_suffix('\r')
        .unwrap_or(&text[..first_nl]);
    if first_line.trim_end_matches([' ', '\t']) != "---" {
        return text;
    }

    let mut pos = first_nl + 1;
    let mut close_start = None;
    let mut after_close = text.len();
    while pos <= text.len() {
        let next_nl = text[pos..].find('\n').map(|o| pos + o);
        let line_end = next_nl.unwrap_or(text.len());
        let line = text[pos..line_end]
            .strip_suffix('\r')
            .unwrap_or(&text[pos..line_end]);
        let trimmed = line.trim_end_matches([' ', '\t']);
        if trimmed == "---" || trimmed == "..." {
            close_start = Some(pos);
            after_close = match next_nl {
                Some(nl) => nl + 1,
                None => text.len(),
            };
            break;
        }
        let Some(nl) = next_nl else {
            break;
        };
        pos = nl + 1;
    }

    let Some(close_start) = close_start else {
        return text;
    };
    let yaml_slice = &text[first_nl + 1..close_start];
    match yaml_serde::from_str::<yaml_serde::Value>(yaml_slice) {
        Ok(yaml_serde::Value::Mapping(_)) | Ok(yaml_serde::Value::Null) => &text[after_close..],
        _ => text,
    }
}

fn parse_opening_fence(line: &str) -> Option<(char, usize)> {
    let trimmed = strip_up_to_3_spaces(line)?;
    let ch = trimmed.chars().next()?;
    if ch != '`' && ch != '~' {
        return None;
    }
    let count = trimmed.chars().take_while(|&c| c == ch).count();
    if count < 3 {
        return None;
    }
    let info = &trimmed[count..];
    if ch == '`' && info.contains('`') {
        return None;
    }
    Some((ch, count))
}

fn is_closing_fence(line: &str, ch: char, len: usize) -> bool {
    let Some(trimmed) = strip_up_to_3_spaces(line) else {
        return false;
    };
    let count = trimmed.chars().take_while(|&c| c == ch).count();
    count >= len && trimmed[count..].trim().is_empty()
}

fn strip_up_to_3_spaces(line: &str) -> Option<&str> {
    let bytes = line.as_bytes();
    let mut i = 0;
    while i < bytes.len() && bytes[i] == b' ' {
        i += 1;
        if i > 3 {
            return None;
        }
    }
    Some(&line[i..])
}

fn strip_html_comments_line<'a>(line: &'a str, in_comment: &mut bool) -> Cow<'a, str> {
    if !*in_comment && !line.contains("<!--") {
        return Cow::Borrowed(line);
    }
    let mut out = String::with_capacity(line.len());
    let mut rest = line;
    while !rest.is_empty() {
        if *in_comment {
            if let Some(end) = rest.find("-->") {
                *in_comment = false;
                rest = &rest[end + 3..];
            } else {
                break;
            }
        } else if let Some(start) = rest.find("<!--") {
            out.push_str(&rest[..start]);
            rest = &rest[start + 4..];
            *in_comment = true;
        } else {
            out.push_str(rest);
            break;
        }
    }
    Cow::Owned(out)
}

fn is_thematic_break(line: &str) -> bool {
    let Some(trimmed) = strip_up_to_3_spaces(line) else {
        return false;
    };
    let mut marker: Option<char> = None;
    let mut count = 0usize;
    for ch in trimmed.chars() {
        if ch == ' ' || ch == '\t' {
            continue;
        }
        if ch == '-' || ch == '*' || ch == '_' {
            match marker {
                None => {
                    marker = Some(ch);
                    count = 1;
                }
                Some(m) if m == ch => count += 1,
                _ => return false,
            }
        } else {
            return false;
        }
    }
    count >= 3
}

fn is_table_separator(line: &str) -> bool {
    let trimmed = line.trim();
    if !trimmed.contains('-') || !trimmed.contains('|') {
        return false;
    }
    let mut has_dash = false;
    for ch in trimmed.chars() {
        match ch {
            '|' | ':' | ' ' | '\t' => {}
            '-' => has_dash = true,
            _ => return false,
        }
    }
    has_dash
}

fn strip_block_prefixes(mut line: &str) -> &str {
    loop {
        let trimmed = line.trim_start_matches([' ', '\t']);
        if let Some(rest) = trimmed.strip_prefix('>') {
            line = rest.strip_prefix(' ').unwrap_or(rest);
            continue;
        }
        // ATX 标题：1~6 个 # 后跟空格或行尾
        let hashes = trimmed.bytes().take_while(|&b| b == b'#').count();
        if (1..=6).contains(&hashes) {
            let after = &trimmed[hashes..];
            if after.is_empty() || after.starts_with([' ', '\t']) {
                let mut content = after.trim_matches([' ', '\t']);
                if let Some(before_closing) = strip_closing_hashes(content) {
                    content = before_closing;
                }
                return content;
            }
        }
        // 无序列表项：- / * / + 后跟空格或制表符（含任务列表 [ ] / [x]）
        if (trimmed.starts_with("- ")
            || trimmed.starts_with("* ")
            || trimmed.starts_with("+ ")
            || trimmed.starts_with("-\t")
            || trimmed.starts_with("*\t")
            || trimmed.starts_with("+\t"))
            && trimmed.len() >= 2
        {
            let rest = trimmed[2..].trim_start_matches([' ', '\t']);
            line = strip_task_prefix(rest);
            continue;
        }
        // 有序列表项：数字 + . 或 ) + 空格
        let digits = trimmed.bytes().take_while(|b| b.is_ascii_digit()).count();
        if (1..=9).contains(&digits) {
            let after = &trimmed[digits..];
            if after.starts_with(". ") || after.starts_with(") ") {
                let rest = after[2..].trim_start_matches([' ', '\t']);
                line = strip_task_prefix(rest);
                continue;
            }
        }
        return trimmed;
    }
}

fn strip_closing_hashes(s: &str) -> Option<&str> {
    let trimmed = s.trim_end_matches('#');
    if trimmed.len() == s.len() {
        return None;
    }
    if trimmed.is_empty() {
        return Some("");
    }
    if trimmed.ends_with([' ', '\t']) {
        Some(trimmed.trim_end_matches([' ', '\t']))
    } else {
        None
    }
}

fn strip_task_prefix(s: &str) -> &str {
    if let Some(rest) = s
        .strip_prefix("[ ] ")
        .or_else(|| s.strip_prefix("[x] "))
        .or_else(|| s.strip_prefix("[X] "))
    {
        rest
    } else {
        s
    }
}

fn count_inline_markdown(line: &str, chars: &mut usize, chars_with_punct: &mut usize) {
    let bytes = line.as_bytes();
    let mut i = 0usize;

    while i < bytes.len() {
        let b = bytes[i];
        // 快速路径：常见非 ASCII 字符（如中文正文）直接解码 UTF-8 标量值，避免多余分支。
        if b >= 0x80 {
            let Some(ch) = line[i..].chars().next() else {
                break;
            };
            count_scalar(ch, chars, chars_with_punct);
            i += ch.len_utf8();
            continue;
        }
        // 快速路径：普通 ASCII 字母与数字
        if b.is_ascii_alphanumeric() {
            *chars += 1;
            *chars_with_punct += 1;
            i += 1;
            continue;
        }
        if b.is_ascii_whitespace() {
            i += 1;
            continue;
        }

        // 1. 反斜杠转义：跳过反斜杠，计入后续标点或字符
        if bytes[i] == b'\\' && i + 1 < bytes.len() && bytes[i + 1].is_ascii_punctuation() {
            let ch = bytes[i + 1] as char;
            count_scalar(ch, chars, chars_with_punct);
            i += 2;
            continue;
        }

        // 2. 行内代码：去掉反引号，统计内部文本
        if bytes[i] == b'`' {
            let mut ticks = 0;
            while i + ticks < bytes.len() && bytes[i + ticks] == b'`' {
                ticks += 1;
            }
            if let Some(close_pos) = find_closing_ticks(bytes, i + ticks, ticks) {
                count_plain_slice(&line[i + ticks..close_pos], chars, chars_with_punct);
                i = close_pos + ticks;
                continue;
            }
            i += ticks;
            continue;
        }

        // 3. 图片语法 ![alt](url)：整段略过
        if bytes[i] == b'!' && i + 1 < bytes.len() && bytes[i + 1] == b'[' {
            if let Some(end_pos) = match_md_link_end(line, i + 1) {
                i = end_pos;
                continue;
            }
        }

        // 4. 双括号链接 [[target|alias]] / [[cat/name#anchor]]：仅统计展示文字
        if bytes[i..].starts_with(b"[[") {
            if let Some(close_rel) = line[i + 2..].find("]]") {
                let inner = &line[i + 2..i + 2 + close_rel];
                if !inner.contains('[') {
                    let display = wikilink_display_text(inner);
                    count_plain_slice(display, chars, chars_with_punct);
                    i += 2 + close_rel + 2;
                    continue;
                }
            }
        }

        // 5. 标准 Markdown 链接 [text](url)：仅统计 text
        if bytes[i] == b'[' {
            if let Some((text_end, full_end)) = match_md_link_parts(line, i) {
                count_inline_markdown(&line[i + 1..text_end], chars, chars_with_punct);
                i = full_end;
                continue;
            }
        }

        // 6. 删除线标记 ~~
        if bytes[i..].starts_with(b"~~") {
            i += 2;
            continue;
        }

        // 7. Markdown 强调标记 * / _ 以及表格分隔符 |
        if matches!(bytes[i], b'*' | b'_' | b'|') {
            i += 1;
            continue;
        }

        // 8. 普通 Unicode 标量值
        let ch = line[i..].chars().next().unwrap_or(' ');
        count_scalar(ch, chars, chars_with_punct);
        i += ch.len_utf8();
    }
}

fn find_closing_ticks(bytes: &[u8], start: usize, expected: usize) -> Option<usize> {
    let mut i = start;
    while i < bytes.len() {
        if bytes[i] == b'`' {
            let mut len = 0;
            while i + len < bytes.len() && bytes[i + len] == b'`' {
                len += 1;
            }
            if len == expected {
                return Some(i);
            }
            i += len;
        } else {
            i += 1;
        }
    }
    None
}

fn match_md_link_end(line: &str, open_bracket: usize) -> Option<usize> {
    match_md_link_parts(line, open_bracket).map(|(_, end)| end)
}

fn match_md_link_parts(line: &str, open_bracket: usize) -> Option<(usize, usize)> {
    let bytes = line.as_bytes();
    let mut i = open_bracket + 1;
    let mut depth = 1usize;
    let mut close_bracket = None;
    while i < bytes.len() {
        if bytes[i] == b'\\' && i + 1 < bytes.len() {
            i += 2;
            continue;
        }
        if bytes[i] == b'[' {
            depth += 1;
        } else if bytes[i] == b']' {
            depth -= 1;
            if depth == 0 {
                close_bracket = Some(i);
                break;
            }
        }
        i += 1;
    }
    let close_bracket = close_bracket?;
    if close_bracket + 1 >= bytes.len() || bytes[close_bracket + 1] != b'(' {
        return None;
    }
    let mut j = close_bracket + 2;
    let mut paren_depth = 1usize;
    while j < bytes.len() {
        if bytes[j] == b'\\' && j + 1 < bytes.len() {
            j += 2;
            continue;
        }
        if bytes[j] == b'(' {
            paren_depth += 1;
        } else if bytes[j] == b')' {
            paren_depth -= 1;
            if paren_depth == 0 {
                return Some((close_bracket, j + 1));
            }
        }
        j += 1;
    }
    None
}

fn wikilink_display_text(inner: &str) -> &str {
    if let Some((_, alias)) = inner.split_once('|') {
        let alias = alias.trim();
        if !alias.is_empty() {
            return alias;
        }
    }
    let before_hash = inner.split_once('#').map_or(inner, |(left, _)| left);
    let after_slash = before_hash
        .rsplit_once('/')
        .map_or(before_hash, |(_, right)| right);
    after_slash.trim()
}

fn count_plain_slice(s: &str, chars: &mut usize, chars_with_punct: &mut usize) {
    for ch in s.chars() {
        count_scalar(ch, chars, chars_with_punct);
    }
}

#[inline]
fn count_scalar(ch: char, chars: &mut usize, chars_with_punct: &mut usize) {
    if ch.is_whitespace() {
        return;
    }
    *chars_with_punct += 1;
    if !is_punctuation(ch) {
        *chars += 1;
    }
}

#[inline]
fn is_punctuation(ch: char) -> bool {
    // 快速路径：高频汉字区块（CJK Unified Ideographs）均非标点，免查表
    if ('\u{4E00}'..='\u{9FFF}').contains(&ch) {
        return false;
    }
    matches!(
        ch,
        '，' | '。'
            | '！'
            | '？'
            | '、'
            | '；'
            | '：'
            | '“'
            | '”'
            | '‘'
            | '’'
            | '《'
            | '》'
            | '（'
            | '）'
            | '【'
            | '】'
            | '…'
            | '—'
            | '·'
            | '～'
    ) || matches!(
        get_general_category(ch),
        GeneralCategory::ConnectorPunctuation
            | GeneralCategory::DashPunctuation
            | GeneralCategory::OpenPunctuation
            | GeneralCategory::ClosePunctuation
            | GeneralCategory::InitialPunctuation
            | GeneralCategory::FinalPunctuation
            | GeneralCategory::OtherPunctuation
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Instant;

    #[derive(Deserialize)]
    struct FixtureCase {
        name: String,
        input: String,
        chars: usize,
        chars_with_punct: usize,
    }

    #[test]
    fn shared_wordcount_fixtures_match_exactly() {
        let raw = include_str!("../../../fixtures/wordcount/cases.json");
        let cases: Vec<FixtureCase> = serde_json::from_str(raw).unwrap();
        assert!(!cases.is_empty());
        for case in cases {
            let actual = count(&case.input);
            assert_eq!(
                actual,
                WordCount {
                    chars: case.chars,
                    chars_with_punct: case.chars_with_punct,
                },
                "fixture '{}' failed",
                case.name
            );
        }
    }

    #[test]
    fn thirty_thousand_chinese_chars_counts_under_10ms() {
        let paragraph = "雨是从星期二开始下的，到现在没有停过。屋檐上的铁皮槽接不住这么急的水，顺着墙根溅起一层细密的水雾。[[林晚]]推开旧书店的木门，铜铃发出一声闷响。\n\n";
        let repeat_count = 30_000 / 62 + 1;
        let mut big_doc = String::from("---\nstatus: revising\n---\n\n# 长章\n\n");
        for _ in 0..repeat_count {
            big_doc.push_str(paragraph);
        }
        // 预热一次消除首次分配抖动后测量
        let warm = count(&big_doc);
        assert!(warm.chars >= 30_000);

        let start = Instant::now();
        let res = count(&big_doc);
        let elapsed = start.elapsed();
        assert_eq!(res, warm);
        assert!(
            elapsed.as_millis() < 10,
            "3 万字统计耗时过长：{}ms（要求 < 10ms）",
            elapsed.as_millis()
        );
    }
}
