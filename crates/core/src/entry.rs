use crate::{
    Error, Result, links,
    tree::{frontmatter_mapping, strings},
};

const REFERENCE_KEYS: [&str; 3] = ["characters", "pov", "places"];

#[derive(Default)]
pub struct EntryMetadata {
    pub title: Option<String>,
    pub summary: Option<String>,
}

pub fn metadata(content: &str) -> EntryMetadata {
    let Some(mapping) = frontmatter_mapping(content) else {
        return EntryMetadata::default();
    };
    let text = |key: &str| {
        mapping
            .get(key)
            .and_then(|value| value.as_str())
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(str::to_owned)
    };
    EntryMetadata {
        title: text("title"),
        summary: text("summary"),
    }
}

/// 仅供卡片展示。缺少概述时从已读取的文件头截取正文，不能参与校验或写回。
pub fn card_metadata(content: &str) -> EntryMetadata {
    let mut info = metadata(content);
    if info.summary.is_some() {
        return info;
    }
    let mut lines = content.trim_start_matches('\u{feff}').lines().peekable();
    if lines.peek().is_some_and(|line| line.trim_end() == "---") {
        lines.next();
        if !lines
            .by_ref()
            .any(|line| matches!(line.trim_end(), "---" | "..."))
        {
            return info;
        }
    }
    info.summary = lines
        .map(str::trim)
        .find(|line| {
            !line.is_empty() && !line.starts_with(['#', '<', '!', '|', '`']) && *line != "---"
        })
        .map(|line| {
            line.strip_prefix("- ")
                .or_else(|| line.strip_prefix("> "))
                .unwrap_or(line)
        })
        .map(|line| line.chars().take(120).collect());
    info
}

pub fn field_targets(content: &str) -> Vec<(&'static str, String)> {
    let Some(mapping) = frontmatter_mapping(content) else {
        return Vec::new();
    };
    let mut targets = Vec::new();
    for field in REFERENCE_KEYS {
        for value in strings(mapping.get(field)) {
            for link in links::parse(&value) {
                let target = (field, link.target);
                if !targets.contains(&target) {
                    targets.push(target);
                }
            }
        }
    }
    targets
}

#[cfg(test)]
#[test]
fn card_excerpt_does_not_change_required_metadata() {
    let text = "---\ntitle: 林晚\n---\n# 林晚\n\n## 来历\n\n雨城译者。";
    assert_eq!(card_metadata(text).summary.as_deref(), Some("雨城译者。"));
    assert!(check_card(text).is_err());
    assert!(card_metadata("---\ntitle: 未读完").summary.is_none());
    assert_eq!(
        card_metadata("---\nsummary: 概述\n---\n正文")
            .summary
            .as_deref(),
        Some("概述")
    );
}

pub fn check_card(content: &str) -> Result<String> {
    let info = metadata(content);
    if let Some(title) = info.title
        && info.summary.is_some()
        && !content.contains('\0')
    {
        return Ok(title);
    }
    Err(Error::Validate("请填写设定名称和概述。".into()))
}
