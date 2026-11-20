//! 作品树纯逻辑：节点状态、frontmatter 摘要提取、层级序号格式化与自然排序（T2.3）。

use crate::{naming::comparison_key, naming::parse_numbered_stem, work::LevelDef};
use serde::{Deserialize, Serialize};
use std::cmp::Ordering;

/// 大纲与正文节点状态（对应 frontmatter `status`）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum NodeStatus {
    Draft,
    Revising,
    Done,
}

impl NodeStatus {
    pub fn parse(value: &str) -> Option<Self> {
        match value.trim().to_ascii_lowercase().as_str() {
            "draft" => Some(Self::Draft),
            "revising" => Some(Self::Revising),
            "done" => Some(Self::Done),
            _ => None,
        }
    }
}

/// 从文件头部提取的轻量 frontmatter 摘要，用于构建文件树与链接别名索引。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct FrontmatterSummary {
    pub title: Option<String>,
    pub status: Option<NodeStatus>,
    pub aliases: Vec<String>,
}

/// 从 Markdown 文件头部安全提取 `title` 与 `status`。
///
/// 遵循 `03-作品格式规范.md` 第 7 节：
/// - 先剥离 UTF-8 BOM 再检查第一行是否为 `---`；
/// - YAML 解析失败时不报错，静默返回空摘要。
pub fn extract_frontmatter_summary(head: &str) -> FrontmatterSummary {
    let text = head.strip_prefix('\u{feff}').unwrap_or(head);
    let mut lines = text.lines();
    let Some(first) = lines.next() else {
        return FrontmatterSummary::default();
    };
    if first.trim_end_matches([' ', '\t']) != "---" {
        return FrontmatterSummary::default();
    }

    let mut yaml_lines = Vec::new();
    let mut closed = false;
    for line in lines {
        let trimmed = line.trim_end_matches([' ', '\t']);
        if trimmed == "---" || trimmed == "..." {
            closed = true;
            break;
        }
        yaml_lines.push(line);
    }
    if !closed {
        return FrontmatterSummary::default();
    }

    let yaml = yaml_lines.join("\n");
    let Ok(doc) = yaml_serde::from_str::<yaml_serde::Value>(&yaml) else {
        return FrontmatterSummary::default();
    };
    let Some(mapping) = doc.as_mapping() else {
        return FrontmatterSummary::default();
    };

    let title = mapping
        .get(yaml_serde::Value::String("title".into()))
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned);

    let status = mapping
        .get(yaml_serde::Value::String("status".into()))
        .and_then(|v| v.as_str())
        .and_then(NodeStatus::parse);

    let aliases = match mapping.get(yaml_serde::Value::String("aliases".into())) {
        Some(yaml_serde::Value::Sequence(items)) => items
            .iter()
            .filter_map(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToOwned::to_owned)
            .collect(),
        Some(yaml_serde::Value::String(s)) => {
            let trimmed = s.trim();
            if trimmed.is_empty() {
                Vec::new()
            } else {
                vec![trimmed.to_owned()]
            }
        }
        _ => Vec::new(),
    };

    FrontmatterSummary {
        title,
        status,
        aliases,
    }
}

/// 若文档含有效 YAML frontmatter 且已有 `title`，或 `new_title` 经 Windows 文件名安全化后发生变化，
/// 则更新/写入 `title` 字段并保持其余内容、BOM 与换行风格不变。
pub fn update_frontmatter_title(input: &str, new_title: &str) -> Option<String> {
    let needs_title_for_sanitization = crate::naming::to_file_stem(new_title) != new_title;
    let (has_bom, body) = match input.strip_prefix('\u{feff}') {
        Some(rest) => (true, rest),
        None => (false, input),
    };
    let eol = if body.contains("\r\n") { "\r\n" } else { "\n" };
    let lines: Vec<&str> = body
        .split_terminator('\n')
        .map(|l| l.strip_suffix('\r').unwrap_or(l))
        .collect();
    let has_trailing_newline = body.ends_with('\n');

    let has_valid_fm = lines
        .first()
        .is_some_and(|l| l.trim_end_matches([' ', '\t']) == "---");
    let close_idx = if has_valid_fm {
        lines.iter().enumerate().skip(1).find_map(|(i, l)| {
            let t = l.trim_end_matches([' ', '\t']);
            (t == "---" || t == "...").then_some(i)
        })
    } else {
        None
    };

    let escaped = new_title.replace('\\', "\\\\").replace('"', "\\\"");
    let replacement_line = format!("title: \"{escaped}\"");

    if let Some(close_idx) = close_idx {
        let yaml = lines[1..close_idx].join("\n");
        if let Ok(doc) = yaml_serde::from_str::<yaml_serde::Value>(&yaml)
            && let Some(mapping) = doc.as_mapping()
        {
            let title_key = yaml_serde::Value::String("title".into());
            let existing_title = mapping
                .get(&title_key)
                .and_then(|v| v.as_str())
                .map(str::trim);
            let mut new_lines: Vec<String> = lines.iter().map(|s| (*s).to_owned()).collect();

            if let Some(cur) = existing_title {
                if cur == new_title {
                    return None;
                }
                let mut replaced = false;
                for line in new_lines.iter_mut().take(close_idx).skip(1) {
                    if let Some(after) = line.strip_prefix("title:")
                        && (after.is_empty() || after.starts_with(' ') || after.starts_with('\t'))
                    {
                        *line = replacement_line.clone();
                        replaced = true;
                        break;
                    }
                }
                if !replaced {
                    new_lines.insert(close_idx, replacement_line);
                }
            } else if needs_title_for_sanitization {
                new_lines.insert(close_idx, replacement_line);
            } else {
                return None;
            }

            let mut out = String::new();
            if has_bom {
                out.push('\u{feff}');
            }
            out.push_str(&new_lines.join(eol));
            if has_trailing_newline {
                out.push_str(eol);
            }
            return Some(out);
        }
    }

    if !needs_title_for_sanitization {
        return None;
    }
    let mut out = String::new();
    if has_bom {
        out.push('\u{feff}');
    }
    out.push_str(&format!("---{eol}{replacement_line}{eol}---{eol}{eol}"));
    out.push_str(body);
    Some(out)
}

/// 从去掉扩展名的文件名提取基础显示名与可选编号。
pub fn split_stem_number(stem: &str) -> (Option<u16>, &str) {
    match parse_numbered_stem(stem) {
        Some((num, name)) => (Some(num), name),
        None => (None, stem),
    }
}

/// 比较同级节点文件名：有合法编号前缀的排在前面并按数值升序，其余按名称自然排序。
pub fn compare_node_stems(a: &str, b: &str) -> Ordering {
    let (na, name_a) = split_stem_number(a);
    let (nb, name_b) = split_stem_number(b);
    match (na, nb) {
        (Some(va), Some(vb)) => va
            .cmp(&vb)
            .then_with(|| comparison_key(name_a).cmp(&comparison_key(name_b)))
            .then_with(|| a.cmp(b)),
        (Some(_), None) => Ordering::Less,
        (None, Some(_)) => Ordering::Greater,
        (None, None) => comparison_key(a)
            .cmp(&comparison_key(b))
            .then_with(|| a.cmp(b)),
    }
}

/// 按 `levels` 规则生成层级序号前缀（如「第一章」「第 1 章」「III」或空串）。
pub fn format_level_prefix(level: &LevelDef, index_1_based: usize) -> String {
    if index_1_based == 0 || level.numbering == "none" {
        return String::new();
    }
    match level.style.as_str() {
        "chinese" => format!("第{}{}", to_chinese_numeral(index_1_based), level.name),
        "arabic" => format!("第 {index_1_based} {}", level.name),
        "roman" => to_roman_numeral(index_1_based),
        _ => String::new(),
    }
}

/// 组合序号前缀与节点标题，避免标题本身已与前缀完全相同时重复拼接。
pub fn format_node_display_label(level: &LevelDef, index_1_based: usize, title: &str) -> String {
    let prefix = format_level_prefix(level, index_1_based);
    if prefix.is_empty() || title == prefix {
        title.to_owned()
    } else {
        format!("{prefix} {title}")
    }
}

/// 将正整数转换为中文数字（支持 1..=9999，超出回退阿拉伯数字）。
pub fn to_chinese_numeral(n: usize) -> String {
    const DIGITS: [&str; 10] = ["零", "一", "二", "三", "四", "五", "六", "七", "八", "九"];
    if n == 0 {
        return "零".to_owned();
    }
    if n >= 10_000 {
        return n.to_string();
    }
    let units = [(1000, "千"), (100, "百"), (10, "十"), (1, "")];
    let mut rem = n;
    let mut out = String::new();
    let mut need_zero = false;
    for (unit_val, unit_str) in units {
        let digit = rem / unit_val;
        rem %= unit_val;
        if digit == 0 {
            if !out.is_empty() && rem > 0 {
                need_zero = true;
            }
            continue;
        }
        if need_zero {
            out.push('零');
            need_zero = false;
        }
        // 10..=19 读作「十」「十一」而非「一十」「一十一」。
        if !(unit_val == 10 && digit == 1 && out.is_empty()) {
            out.push_str(DIGITS[digit]);
        }
        out.push_str(unit_str);
    }
    out
}

/// 将正整数转换为罗马数字（支持 1..=3999，超出回退阿拉伯数字）。
pub fn to_roman_numeral(n: usize) -> String {
    if n == 0 || n >= 4000 {
        return n.to_string();
    }
    const TABLE: [(usize, &str); 13] = [
        (1000, "M"),
        (900, "CM"),
        (500, "D"),
        (400, "CD"),
        (100, "C"),
        (90, "XC"),
        (50, "L"),
        (40, "XL"),
        (10, "X"),
        (9, "IX"),
        (5, "V"),
        (4, "IV"),
        (1, "I"),
    ];
    let mut rem = n;
    let mut out = String::new();
    for (val, sym) in TABLE {
        while rem >= val {
            out.push_str(sym);
            rem -= val;
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn level(style: &str, numbering: &str, name: &str) -> LevelDef {
        LevelDef {
            key: "chapter".into(),
            name: name.into(),
            numbering: numbering.into(),
            style: style.into(),
            extra: Default::default(),
        }
    }

    #[test]
    fn extracts_frontmatter_title_and_status_with_bom_and_resilience() {
        let md = "\u{feff}---\r\ntitle: '信从何来？'\r\nstatus: revising\r\npov: '[[林晚]]'\r\n---\r\n# 标题";
        let summary = extract_frontmatter_summary(md);
        assert_eq!(summary.title.as_deref(), Some("信从何来？"));
        assert_eq!(summary.status, Some(NodeStatus::Revising));

        let broken = "---
title: [unclosed
---
";
        assert_eq!(
            extract_frontmatter_summary(broken),
            FrontmatterSummary::default()
        );

        let unclosed = "---
title: 测试
status: done
";
        assert_eq!(
            extract_frontmatter_summary(unclosed),
            FrontmatterSummary::default()
        );
    }

    #[test]
    fn formats_chinese_arabic_roman_and_none_prefixes() {
        assert_eq!(to_chinese_numeral(1), "一");
        assert_eq!(to_chinese_numeral(10), "十");
        assert_eq!(to_chinese_numeral(14), "十四");
        assert_eq!(to_chinese_numeral(20), "二十");
        assert_eq!(to_chinese_numeral(60), "六十");
        assert_eq!(to_chinese_numeral(105), "一百零五");
        assert_eq!(to_chinese_numeral(112), "一百一十二");

        assert_eq!(to_roman_numeral(4), "IV");
        assert_eq!(to_roman_numeral(9), "IX");
        assert_eq!(to_roman_numeral(42), "XLII");

        let ch_zh = level("chinese", "global", "章");
        assert_eq!(format_node_display_label(&ch_zh, 3, "雨夜"), "第三章 雨夜");

        let ch_ar = level("arabic", "local", "章");
        assert_eq!(format_node_display_label(&ch_ar, 3, "雨夜"), "第 3 章 雨夜");

        let ch_ro = level("roman", "global", "幕");
        assert_eq!(format_node_display_label(&ch_ro, 3, "雨夜"), "III 雨夜");

        let ch_none = level("chinese", "none", "章");
        assert_eq!(format_node_display_label(&ch_none, 3, "雨夜"), "雨夜");
    }
}
