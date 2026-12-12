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
