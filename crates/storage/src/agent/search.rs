//! 全作品全文与正则检索（供 Harness `search_text` 使用）。

use crate::{
    Error, Result,
    agent::{MAX_READ_DOCUMENT, readable},
    db::WorkDb,
    encoding::detect_text,
    file_io::normalize_to_lf,
    index::list_active_files,
    work_fs::WorkRoot,
};
use regex::RegexBuilder;
use zembla_core::{naming::comparison_key, path::WorkPath, work::Manifest};

const MAX_QUERY_BYTES: usize = 256;
const MAX_SNIPPET_CHARS: usize = 200;
const DEFAULT_MAX_MATCHES: u32 = 50;
const HARD_MAX_MATCHES: u32 = 100;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SearchMatch {
    pub path: String,
    pub line: u32,
    pub column: u32,
    pub snippet: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SearchResult {
    pub matches: Vec<SearchMatch>,
    pub total_matches: u32,
    pub truncated: bool,
}

fn truncate_chars(text: &str, max_chars: usize) -> String {
    let mut chars = text.chars();
    let prefix: String = chars.by_ref().take(max_chars).collect();
    if chars.next().is_some() {
        format!("{prefix}…")
    } else {
        prefix
    }
}

#[derive(Debug, Clone, Copy)]
pub struct SearchOptions<'a> {
    pub query: &'a str,
    pub is_regex: bool,
    pub case_sensitive: bool,
    pub directory: Option<&'a WorkPath>,
    pub max_matches: Option<u32>,
}

pub fn search_text(
    root: &WorkRoot,
    db: &WorkDb,
    manifest: &Manifest,
    options: SearchOptions<'_>,
) -> Result<SearchResult> {
    let SearchOptions {
        query,
        is_regex,
        case_sensitive,
        directory,
        max_matches,
    } = options;
    if query.is_empty() || query.len() > MAX_QUERY_BYTES {
        return Err(Error::InvalidPath(
            "检索关键词不能为空且不能超过 256 字节。".into(),
        ));
    }

    let limit = max_matches
        .unwrap_or(DEFAULT_MAX_MATCHES)
        .clamp(1, HARD_MAX_MATCHES);
    let pattern = if is_regex {
        query.to_owned()
    } else {
        regex::escape(query)
    };
    let regex = RegexBuilder::new(&pattern)
        .case_insensitive(!case_sensitive)
        .size_limit(2 * 1024 * 1024)
        .dfa_size_limit(2 * 1024 * 1024)
        .build()
        .map_err(|_| Error::InvalidPath("检索表达式无效或过于复杂。".into()))?;

    let prefix = directory.map(|path| format!("{}/", comparison_key(path.as_str())));
    let mut matches = Vec::new();
    let mut total_matches: u32 = 0;
    let mut truncated = false;

    for item in list_active_files(db)? {
        if !readable(&item.path, manifest) {
            continue;
        }
        if let Some(prefix) = prefix.as_ref()
            && !comparison_key(item.path.as_str()).starts_with(prefix)
        {
            continue;
        }

        let Ok(bytes) = root.read_head(&item.path, MAX_READ_DOCUMENT + 1) else {
            continue;
        };
        if bytes.len() > MAX_READ_DOCUMENT {
            continue;
        }
        let detected = detect_text(&bytes);
        let Some(raw_text) = detected.text else {
            continue;
        };
        let text = normalize_to_lf(&raw_text);

        for (idx, line) in text.lines().enumerate() {
            if let Some(found) = regex.find(line) {
                total_matches = total_matches.saturating_add(1);
                if matches.len() < limit as usize {
                    let line_no = u32::try_from(idx + 1).unwrap_or(u32::MAX);
                    let col_no = u32::try_from(line[..found.start()].chars().count() + 1)
                        .unwrap_or(u32::MAX);
                    matches.push(SearchMatch {
                        path: item.path.to_string(),
                        line: line_no,
                        column: col_no,
                        snippet: truncate_chars(line, MAX_SNIPPET_CHARS),
                    });
                } else {
                    truncated = true;
                    return Ok(SearchResult {
                        matches,
                        total_matches,
                        truncated,
                    });
                }
            }
        }
    }

    Ok(SearchResult {
        matches,
        total_matches,
        truncated,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{index::scan_work, work::create_work};

    #[test]
    fn searches_chinese_and_regex_within_managed_work_only() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = create_work(tmp.path(), "检索测试", vec![]).unwrap();
        let root = WorkRoot::new(&dir).unwrap();
        let manifest: Manifest =
            serde_json::from_slice(&root.read(&WorkPath::new("zembla.json").unwrap()).unwrap())
                .unwrap();
        let db = WorkDb::open_in_memory().unwrap();

        root.write(
            &WorkPath::new("正文/01-雨夜.md").unwrap(),
            "第一行没有。\n林晚推开木门，雨水顺着屋檐滴落。\n第三行。\n".as_bytes(),
        )
        .unwrap();
        root.create_dir_all(&WorkPath::new("设定/人物").unwrap())
            .unwrap();
        root.write(
            &WorkPath::new("设定/人物/林晚.md").unwrap(),
            "---\ntitle: 林晚\n---\n雨夜归来的旧人。\n".as_bytes(),
        )
        .unwrap();
        scan_work(&root, &db, &manifest).unwrap();

        let plain = search_text(
            &root,
            &db,
            &manifest,
            SearchOptions {
                query: "林晚",
                is_regex: false,
                case_sensitive: false,
                directory: None,
                max_matches: None,
            },
        )
        .unwrap();
        assert_eq!(plain.matches.len(), 2);
        assert!(!plain.truncated);
        assert_eq!(plain.matches[0].line, 2);
        assert_eq!(plain.matches[0].column, 1);

        let dir_filter = WorkPath::new("正文").unwrap();
        let scoped = search_text(
            &root,
            &db,
            &manifest,
            SearchOptions {
                query: "林晚.*屋檐",
                is_regex: true,
                case_sensitive: false,
                directory: Some(&dir_filter),
                max_matches: None,
            },
        )
        .unwrap();
        assert_eq!(scoped.matches.len(), 1);
        assert_eq!(scoped.matches[0].path, "正文/01-雨夜.md");

        assert!(
            search_text(
                &root,
                &db,
                &manifest,
                SearchOptions {
                    query: "[unclosed",
                    is_regex: true,
                    case_sensitive: false,
                    directory: None,
                    max_matches: None,
                },
            )
            .is_err()
        );
    }

    #[test]
    fn truncates_matches_and_long_snippets() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = create_work(tmp.path(), "截断测试", vec![]).unwrap();
        let root = WorkRoot::new(&dir).unwrap();
        let manifest: Manifest =
            serde_json::from_slice(&root.read(&WorkPath::new("zembla.json").unwrap()).unwrap())
                .unwrap();
        let db = WorkDb::open_in_memory().unwrap();

        let long_line = format!("线索：{}", "雨".repeat(260));
        let content = format!("{long_line}\n线索第二处\n线索第三处\n");
        root.write(
            &WorkPath::new("正文/长段落.md").unwrap(),
            content.as_bytes(),
        )
        .unwrap();
        scan_work(&root, &db, &manifest).unwrap();

        let result = search_text(
            &root,
            &db,
            &manifest,
            SearchOptions {
                query: "线索",
                is_regex: false,
                case_sensitive: false,
                directory: None,
                max_matches: Some(2),
            },
        )
        .unwrap();
        assert!(result.truncated);
        assert_eq!(result.matches.len(), 2);
        assert!(result.matches[0].snippet.ends_with('…'));
        assert!(result.matches[0].snippet.chars().count() <= MAX_SNIPPET_CHARS + 1);
    }
}
