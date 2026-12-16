//! 写作领域原生只读工具（P1）：作品概览、设定检索、反向链接、双链体检、字数统计与指南读取。

use crate::{
    Error, Result,
    agent::{DocumentSlice, MAX_READ_DOCUMENT, read_markdown_range, readable},
    db::WorkDb,
    encoding::detect_text,
    fs_ops::build_logical_peer_groups,
    index::{IndexedFile, LinkTargetIndex, Resolution, list_active_files},
    work_fs::WorkRoot,
};
use std::collections::{BTreeMap, HashMap};
use zembla_core::{
    links::parse as parse_links,
    naming::comparison_key,
    path::WorkPath,
    tree::{FrontmatterSummary, NodeStatus, extract_frontmatter_summary, guide_metadata},
    wordcount::count as count_markdown_words,
    work::{FileKind, LevelDef, Manifest},
};

const OVERVIEW_ITEM_LIMIT: usize = 120;
const ENTRY_SCAN_BYTES: usize = 64 * 1024;
const SNIPPET_MAX_CHARS: usize = 200;

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct OverviewKindCounts {
    pub outline: u32,
    pub manuscript: u32,
    pub entry: u32,
    pub material: u32,
    pub guide: u32,
    pub board: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OverviewItem {
    pub path: String,
    pub kind: String,
    pub title: Option<String>,
    pub status: Option<String>,
    pub word_count: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OverviewLevel {
    pub key: String,
    pub name: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OverviewGroups {
    pub outline: String,
    pub manuscript: String,
    pub entries: String,
    pub materials: String,
    pub guides: String,
    pub workbench: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WorkOverview {
    pub title: String,
    pub groups: OverviewGroups,
    pub levels: Vec<OverviewLevel>,
    pub kind_counts: OverviewKindCounts,
    pub manuscript_words: u32,
    pub outline_words: u32,
    pub total_words: u32,
    pub items: Vec<OverviewItem>,
    pub items_truncated: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EntrySummary {
    pub path: String,
    pub category: Option<String>,
    pub title: String,
    pub aliases: Vec<String>,
    pub summary: Option<String>,
    pub matched_in: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EntrySearchResult {
    pub entries: Vec<EntrySummary>,
    pub total: u32,
    pub truncated: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BacklinkMatch {
    pub source_path: String,
    pub link_text: String,
    pub line: u32,
    pub snippet: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BacklinkResult {
    pub target_path: Option<String>,
    pub candidates: Vec<String>,
    pub backlinks: Vec<BacklinkMatch>,
    pub total: u32,
    pub truncated: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LinkIssue {
    pub source_path: String,
    pub line: u32,
    pub link_text: String,
    pub target: String,
    pub issue_kind: String,
    pub candidates: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LinkCheckResult {
    pub scanned_files: u32,
    pub total_links: u32,
    pub broken_count: u32,
    pub ambiguous_count: u32,
    pub issues: Vec<LinkIssue>,
    pub truncated: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WordCountFileItem {
    pub path: String,
    pub kind: String,
    pub title: Option<String>,
    pub status: Option<String>,
    pub chars: u32,
    pub chars_with_punct: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WordCountDirectoryItem {
    pub directory: String,
    pub file_count: u32,
    pub chars: u32,
    pub chars_with_punct: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WordCountResult {
    pub total_chars: u32,
    pub total_chars_with_punct: u32,
    pub file_count: u32,
    pub by_directory: Vec<WordCountDirectoryItem>,
    pub files: Vec<WordCountFileItem>,
    pub truncated: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GuideSummary {
    pub path: String,
    pub name: String,
    pub description: Option<String>,
    pub word_count: u32,
}

#[derive(Debug, Clone)]
pub struct GuideDocument {
    pub path: String,
    pub name: String,
    pub slice: DocumentSlice,
}

fn kind_label(kind: FileKind) -> &'static str {
    match kind {
        FileKind::Outline => "outline",
        FileKind::Manuscript => "manuscript",
        FileKind::Entry => "entry",
        FileKind::Material => "material",
        FileKind::Guide => "guide",
        FileKind::Board => "workbench",
        FileKind::Other => "other",
    }
}

fn status_label(status: Option<NodeStatus>) -> Option<String> {
    status.map(|value| match value {
        NodeStatus::Draft => "draft".to_owned(),
        NodeStatus::Revising => "revising".to_owned(),
        NodeStatus::Done => "done".to_owned(),
    })
}

fn read_text_for_stats(root: &WorkRoot, path: &WorkPath) -> Option<String> {
    let bytes = root.read_head(path, MAX_READ_DOCUMENT + 1).ok()?;
    if bytes.len() <= MAX_READ_DOCUMENT {
        return detect_text(&bytes).text;
    }
    let head_len = (64 * 1024).min(bytes.len());
    detect_text(&bytes[..head_len]).text
}

fn file_stem_fallback(path: &WorkPath) -> String {
    let name = path.as_str().rsplit('/').next().unwrap_or(path.as_str());
    name.strip_suffix(".md")
        .or_else(|| name.strip_suffix(".MD"))
        .unwrap_or(name)
        .to_owned()
}

fn overview_sort_rank(kind: FileKind) -> u8 {
    match kind {
        FileKind::Outline => 0,
        FileKind::Manuscript => 1,
        FileKind::Entry => 2,
        FileKind::Guide => 3,
        FileKind::Material => 4,
        FileKind::Board => 5,
        FileKind::Other => 6,
    }
}

/// 获取当前作品的整体结构、字数统计与关键文件概览。
pub fn get_work_overview(
    root: &WorkRoot,
    db: &WorkDb,
    manifest: &Manifest,
) -> Result<WorkOverview> {
    let mut active = list_active_files(db)?;
    active.sort_by(|a, b| {
        overview_sort_rank(a.kind)
            .cmp(&overview_sort_rank(b.kind))
            .then_with(|| a.path.as_str().cmp(b.path.as_str()))
    });

    let mut kind_counts = OverviewKindCounts::default();
    let mut manuscript_words = 0u32;
    let mut outline_words = 0u32;
    let mut total_words = 0u32;
    let mut items = Vec::new();
    let mut items_truncated = false;

    for file in active {
        match file.kind {
            FileKind::Outline => kind_counts.outline += 1,
            FileKind::Manuscript => kind_counts.manuscript += 1,
            FileKind::Entry => kind_counts.entry += 1,
            FileKind::Material => kind_counts.material += 1,
            FileKind::Guide => kind_counts.guide += 1,
            FileKind::Board => kind_counts.board += 1,
            FileKind::Other => continue,
        }

        let mut title = None;
        let mut status = None;
        let mut word_count = None;

        if readable(&file.path, manifest)
            && let Some(text) = read_text_for_stats(root, &file.path)
        {
            let fm: FrontmatterSummary = extract_frontmatter_summary(&text);
            title = fm.title;
            status = status_label(fm.status);
            let chars = u32::try_from(count_markdown_words(&text).chars).unwrap_or(u32::MAX);
            word_count = Some(chars);
            total_words = total_words.saturating_add(chars);
            if file.kind == FileKind::Manuscript {
                manuscript_words = manuscript_words.saturating_add(chars);
            } else if file.kind == FileKind::Outline {
                outline_words = outline_words.saturating_add(chars);
            }
        }

        if items.len() < OVERVIEW_ITEM_LIMIT {
            items.push(OverviewItem {
                path: file.path.to_string(),
                kind: kind_label(file.kind).to_owned(),
                title,
                status,
                word_count,
            });
        } else {
            items_truncated = true;
        }
    }

    Ok(WorkOverview {
        title: manifest.title.clone(),
        groups: OverviewGroups {
            outline: manifest.groups.outline.clone(),
            manuscript: manifest.groups.manuscript.clone(),
            entries: manifest.groups.entries.clone(),
            materials: manifest.groups.materials.clone(),
            guides: manifest.groups.guides.clone(),
            workbench: manifest.groups.workbench.clone(),
        },
        levels: manifest
            .levels
            .iter()
            .map(|LevelDef { key, name, .. }| OverviewLevel {
                key: key.clone(),
                name: name.clone(),
            })
            .collect(),
        kind_counts,
        manuscript_words,
        outline_words,
        total_words,
        items,
        items_truncated,
    })
}

fn entry_category(path: &WorkPath, entries_group: &str) -> Option<String> {
    let group_segs: Vec<String> = entries_group
        .split(['/', '\\'])
        .filter(|s| !s.is_empty())
        .map(comparison_key)
        .collect();
    let path_segs: Vec<&str> = path.as_str().split('/').collect();
    let prefix_len = group_segs.len();
    if path_segs.len() <= prefix_len + 1 {
        return None;
    }
    let prefix_matches = path_segs
        .iter()
        .take(prefix_len)
        .map(|s| comparison_key(s))
        .eq(group_segs);
    if prefix_matches {
        Some(path_segs[prefix_len].to_owned())
    } else {
        None
    }
}

/// 按分类、名称、别名或正文摘要检索设定卡（Before）。
pub fn search_entries(
    root: &WorkRoot,
    db: &WorkDb,
    manifest: &Manifest,
    query: Option<&str>,
    category: Option<&str>,
    limit: Option<u32>,
) -> Result<EntrySearchResult> {
    let limit = limit.unwrap_or(30).clamp(1, 100) as usize;
    let query_lower = query
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_lowercase());
    let category_key = category
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(comparison_key);

    let mut active = list_active_files(db)?;
    active.sort_by(|a, b| a.path.as_str().cmp(b.path.as_str()));

    let mut entries = Vec::new();
    let mut total = 0u32;

    for file in active {
        if file.kind != FileKind::Entry || !readable(&file.path, manifest) {
            continue;
        }
        let cat = entry_category(&file.path, &manifest.groups.entries);
        if let Some(expected_cat) = category_key.as_ref()
            && cat.as_deref().map(comparison_key).as_ref() != Some(expected_cat)
        {
            continue;
        }

        let text = root
            .read_head(&file.path, ENTRY_SCAN_BYTES)
            .ok()
            .and_then(|bytes| detect_text(&bytes).text)
            .unwrap_or_default();
        let fm = extract_frontmatter_summary(&text);
        let card = zembla_core::entry::card_metadata(&text);
        let title = card
            .title
            .or(fm.title)
            .unwrap_or_else(|| file_stem_fallback(&file.path));

        let matched_in = if let Some(q) = query_lower.as_deref() {
            if title.to_lowercase().contains(q) {
                Some("title".to_owned())
            } else if fm.aliases.iter().any(|a| a.to_lowercase().contains(q)) {
                Some("alias".to_owned())
            } else if card
                .summary
                .as_deref()
                .is_some_and(|s| s.to_lowercase().contains(q))
            {
                Some("summary".to_owned())
            } else if file.path.as_str().to_lowercase().contains(q) {
                Some("path".to_owned())
            } else if text.to_lowercase().contains(q) {
                Some("body".to_owned())
            } else {
                continue;
            }
        } else {
            None
        };

        total = total.saturating_add(1);
        if entries.len() < limit {
            entries.push(EntrySummary {
                path: file.path.to_string(),
                category: cat,
                title,
                aliases: fm.aliases,
                summary: card.summary,
                matched_in,
            });
        }
    }

    let truncated = (total as usize) > entries.len();
    Ok(EntrySearchResult {
        entries,
        total,
        truncated,
    })
}

fn line_number_and_snippet(text: &str, byte_offset: usize) -> (u32, String) {
    let clamped = byte_offset.min(text.len());
    let mut line_start = 0usize;
    let mut line_no = 1u32;
    for (idx, b) in text.as_bytes()[..clamped].iter().enumerate() {
        if *b == b'\n' {
            line_no = line_no.saturating_add(1);
            line_start = idx + 1;
        }
    }
    let line_end = text[clamped..]
        .find('\n')
        .map_or(text.len(), |rel| clamped + rel);
    let raw_line = text[line_start..line_end].trim_end_matches('\r').trim();
    let snippet: String = raw_line.chars().take(SNIPPET_MAX_CHARS).collect();
    (line_no, snippet)
}

/// 查找全作品中指向指定文稿或设定词条的所有 `[[双链]]` 反向引用。
pub fn find_backlinks(
    root: &WorkRoot,
    db: &WorkDb,
    manifest: &Manifest,
    target: &str,
    max_results: Option<u32>,
) -> Result<BacklinkResult> {
    let trimmed = target.trim();
    if trimmed.is_empty() {
        return Err(Error::InvalidPath(
            "请提供要查找反向链接的目标名称或路径。".into(),
        ));
    }
    let limit = max_results.unwrap_or(50).clamp(1, 100) as usize;
    let mut active = list_active_files(db)?;
    active.sort_by(|a, b| a.path.as_str().cmp(b.path.as_str()));
    let index = LinkTargetIndex::from_work(root, db, manifest)?;

    let trimmed_norm = trimmed.replace('\\', "/");
    let trimmed_key = comparison_key(&trimmed_norm);
    let exact_file = active
        .iter()
        .find(|file| comparison_key(file.path.as_str()) == trimmed_key);

    let (target_id, target_path, candidates) = if let Some(file) = exact_file {
        let p = file.path.to_string();
        (Some(file.id.clone()), Some(p.clone()), vec![p])
    } else {
        match index.resolve(trimmed) {
            Resolution::Resolved(id) => {
                let p = index.get(&id).map(|entry| entry.path.to_string());
                let candidates = p.clone().into_iter().collect();
                (Some(id), p, candidates)
            }
            Resolution::Ambiguous(ids) => {
                let candidates = ids
                    .iter()
                    .filter_map(|id| index.get(id).map(|entry| entry.path.to_string()))
                    .collect();
                return Ok(BacklinkResult {
                    target_path: None,
                    candidates,
                    backlinks: Vec::new(),
                    total: 0,
                    truncated: false,
                });
            }
            Resolution::Unresolved => {
                return Ok(BacklinkResult {
                    target_path: None,
                    candidates: Vec::new(),
                    backlinks: Vec::new(),
                    total: 0,
                    truncated: false,
                });
            }
        }
    };

    let Some(target_id) = target_id else {
        return Ok(BacklinkResult {
            target_path: None,
            candidates,
            backlinks: Vec::new(),
            total: 0,
            truncated: false,
        });
    };

    let mut backlinks = Vec::new();
    let mut total = 0u32;

    for file in active {
        if !readable(&file.path, manifest) {
            continue;
        }
        let Ok(bytes) = root.read_head(&file.path, MAX_READ_DOCUMENT + 1) else {
            continue;
        };
        if bytes.len() > MAX_READ_DOCUMENT {
            continue;
        }
        let Some(text) = detect_text(&bytes).text else {
            continue;
        };
        for span in parse_links(&text) {
            let matched = match index.resolve(&span.target) {
                Resolution::Resolved(id) => id == target_id,
                Resolution::Ambiguous(ids) => ids.iter().any(|id| id == &target_id),
                Resolution::Unresolved => false,
            };
            if !matched {
                continue;
            }
            total = total.saturating_add(1);
            if backlinks.len() < limit {
                let (line, snippet) = line_number_and_snippet(&text, span.byte_start);
                let link_text = text
                    .get(span.byte_start..span.byte_end)
                    .unwrap_or(&span.target)
                    .to_owned();
                backlinks.push(BacklinkMatch {
                    source_path: file.path.to_string(),
                    link_text,
                    line,
                    snippet,
                });
            }
        }
    }

    let truncated = (total as usize) > backlinks.len();
    Ok(BacklinkResult {
        target_path,
        candidates,
        backlinks,
        total,
        truncated,
    })
}

fn directory_prefix_key(directory: Option<&WorkPath>) -> Option<String> {
    directory.map(|path| format!("{}/", comparison_key(path.as_str())))
}

/// 体检全作品或指定目录下的失效双链（broken）与歧义双链（ambiguous）。
pub fn check_links(
    root: &WorkRoot,
    db: &WorkDb,
    manifest: &Manifest,
    directory: Option<&WorkPath>,
    max_issues: Option<u32>,
) -> Result<LinkCheckResult> {
    let limit = max_issues.unwrap_or(100).clamp(1, 200) as usize;
    let mut active = list_active_files(db)?;
    active.sort_by(|a, b| a.path.as_str().cmp(b.path.as_str()));

    let index = LinkTargetIndex::from_work(root, db, manifest)?;
    let peer_groups = build_logical_peer_groups(manifest, &active);
    let prefix = directory_prefix_key(directory);

    let mut scanned_files = 0u32;
    let mut total_links = 0u32;
    let mut broken_count = 0u32;
    let mut ambiguous_count = 0u32;
    let mut issues = Vec::new();
    let mut truncated = false;

    for file in active {
        if !readable(&file.path, manifest) {
            continue;
        }
        if let Some(prefix_key) = prefix.as_ref()
            && !comparison_key(file.path.as_str()).starts_with(prefix_key)
        {
            continue;
        }
        let Ok(bytes) = root.read_head(&file.path, MAX_READ_DOCUMENT + 1) else {
            continue;
        };
        if bytes.len() > MAX_READ_DOCUMENT {
            continue;
        }
        let Some(text) = detect_text(&bytes).text else {
            continue;
        };
        scanned_files = scanned_files.saturating_add(1);

        for span in parse_links(&text) {
            total_links = total_links.saturating_add(1);
            match index.resolve(&span.target) {
                Resolution::Resolved(_) => {}
                Resolution::Unresolved => {
                    broken_count = broken_count.saturating_add(1);
                    if issues.len() < limit {
                        let (line, _) = line_number_and_snippet(&text, span.byte_start);
                        let link_text = text
                            .get(span.byte_start..span.byte_end)
                            .unwrap_or(&span.target)
                            .to_owned();
                        issues.push(LinkIssue {
                            source_path: file.path.to_string(),
                            line,
                            link_text,
                            target: span.target,
                            issue_kind: "broken".to_owned(),
                            candidates: Vec::new(),
                        });
                    } else {
                        truncated = true;
                    }
                }
                Resolution::Ambiguous(ids) => {
                    let is_logical_peer_only = ids.first().is_some_and(|first| {
                        peer_groups
                            .get(first)
                            .is_some_and(|peers| ids.iter().all(|id| peers.contains(id)))
                    });
                    if is_logical_peer_only {
                        continue;
                    }
                    ambiguous_count = ambiguous_count.saturating_add(1);
                    if issues.len() < limit {
                        let (line, _) = line_number_and_snippet(&text, span.byte_start);
                        let link_text = text
                            .get(span.byte_start..span.byte_end)
                            .unwrap_or(&span.target)
                            .to_owned();
                        let candidates = ids
                            .iter()
                            .filter_map(|id| index.get(id).map(|entry| entry.path.to_string()))
                            .collect();
                        issues.push(LinkIssue {
                            source_path: file.path.to_string(),
                            line,
                            link_text,
                            target: span.target,
                            issue_kind: "ambiguous".to_owned(),
                            candidates,
                        });
                    } else {
                        truncated = true;
                    }
                }
            }
        }
    }

    Ok(LinkCheckResult {
        scanned_files,
        total_links,
        broken_count,
        ambiguous_count,
        issues,
        truncated,
    })
}

/// 按单个文稿、目录前缀或全作品统计中英文正文字数，支持按目录聚合。
pub fn count_words(
    root: &WorkRoot,
    db: &WorkDb,
    manifest: &Manifest,
    path: Option<&WorkPath>,
    group_by_directory: bool,
) -> Result<WordCountResult> {
    let mut active = list_active_files(db)?;
    active.sort_by(|a, b| a.path.as_str().cmp(b.path.as_str()));

    let targets: Vec<IndexedFile> = if let Some(target) = path {
        let target_key = comparison_key(target.as_str());
        if let Some(exact) = active
            .iter()
            .find(|file| comparison_key(file.path.as_str()) == target_key)
        {
            if !readable(&exact.path, manifest) {
                return Err(Error::InvalidPath(
                    "请选择作品内容目录中的 Markdown 文件。".into(),
                ));
            }
            vec![exact.clone()]
        } else {
            let prefix = format!("{target_key}/");
            let matched: Vec<IndexedFile> = active
                .into_iter()
                .filter(|file| {
                    readable(&file.path, manifest)
                        && comparison_key(file.path.as_str()).starts_with(&prefix)
                })
                .collect();
            if matched.is_empty() && !root.inspect_entry(target).is_ok_and(|entry| entry.is_dir) {
                return Err(Error::InvalidPath("未找到指定的文稿或目录。".into()));
            }
            matched
        }
    } else {
        active
            .into_iter()
            .filter(|file| readable(&file.path, manifest))
            .collect()
    };

    const MAX_FILE_ITEMS: usize = 200;
    let mut total_chars = 0u32;
    let mut total_chars_with_punct = 0u32;
    let mut file_count = 0u32;
    let mut dir_totals: BTreeMap<String, (u32, u32, u32)> = BTreeMap::new();
    let mut files = Vec::new();
    let mut truncated = false;

    for file in targets {
        let Some(text) = read_text_for_stats(root, &file.path) else {
            continue;
        };
        let fm = extract_frontmatter_summary(&text);
        let counts = count_markdown_words(&text);
        let chars = u32::try_from(counts.chars).unwrap_or(u32::MAX);
        let chars_with_punct = u32::try_from(counts.chars_with_punct).unwrap_or(u32::MAX);

        file_count = file_count.saturating_add(1);
        total_chars = total_chars.saturating_add(chars);
        total_chars_with_punct = total_chars_with_punct.saturating_add(chars_with_punct);

        if group_by_directory {
            let dir = file
                .path
                .as_str()
                .rsplit_once('/')
                .map_or(".", |(parent, _)| parent)
                .to_owned();
            let entry = dir_totals.entry(dir).or_insert((0, 0, 0));
            entry.0 = entry.0.saturating_add(1);
            entry.1 = entry.1.saturating_add(chars);
            entry.2 = entry.2.saturating_add(chars_with_punct);
        }

        if files.len() < MAX_FILE_ITEMS {
            files.push(WordCountFileItem {
                path: file.path.to_string(),
                kind: kind_label(file.kind).to_owned(),
                title: fm.title,
                status: status_label(fm.status),
                chars,
                chars_with_punct,
            });
        } else {
            truncated = true;
        }
    }

    let by_directory = dir_totals
        .into_iter()
        .map(
            |(directory, (count, chars, chars_with_punct))| WordCountDirectoryItem {
                directory,
                file_count: count,
                chars,
                chars_with_punct,
            },
        )
        .collect();

    Ok(WordCountResult {
        total_chars,
        total_chars_with_punct,
        file_count,
        by_directory,
        files,
        truncated,
    })
}

fn guide_name_and_description(text: &str, path: &WorkPath) -> (String, Option<String>) {
    let meta = guide_metadata(text);
    let default_name = {
        let segs: Vec<&str> = path.as_str().split('/').collect();
        if segs.len() >= 2
            && segs
                .last()
                .is_some_and(|s| s.eq_ignore_ascii_case("SKILL.md"))
        {
            segs[segs.len() - 2].to_owned()
        } else {
            file_stem_fallback(path)
        }
    };
    let name = meta.name.unwrap_or(default_name);
    let description = meta
        .description
        .or_else(|| zembla_core::entry::card_metadata(text).summary);
    (name, description)
}

fn guide_visible_for_area(
    path: &WorkPath,
    manifest: &Manifest,
    area: Option<crate::agent::conversations::Area>,
) -> bool {
    use crate::agent::conversations::Area;
    use zembla_core::skill::SkillBranch;

    let Some(area) = area else {
        return true;
    };
    if area == Area::Guide {
        return true;
    }

    let guides_norm = manifest
        .groups
        .guides
        .split(['/', '\\'])
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join("/");
    let guides_key = comparison_key(if guides_norm.is_empty() {
        "指南"
    } else {
        &guides_norm
    });
    let path_key = comparison_key(path.as_str());
    if path_key == format!("{guides_key}/skill.md") {
        return true;
    }

    let branch = match area {
        Area::Manuscript => SkillBranch::Manuscript,
        Area::Outline => SkillBranch::Outline,
        Area::Entry | Area::Material => SkillBranch::Entry,
        Area::Board => SkillBranch::Board,
        Area::Preference => return false,
        Area::Guide => return true,
    };

    let branch_prefix = format!("{guides_key}/{}/", comparison_key(branch.folder_name()));
    if path_key.starts_with(&branch_prefix) {
        return true;
    }

    // 兼容旧版 `指南/资料/` 子目录归属 Before（设定与资料）助手可见。
    if branch == SkillBranch::Entry
        && path_key.starts_with(&format!("{guides_key}/{}/", comparison_key("资料")))
    {
        return true;
    }

    // 正文分支兼容旧版顶层指南（如 `指南/克制文风/SKILL.md`），但不含其他分支目录及旧 `指南/资料/`。
    if branch == SkillBranch::Manuscript
        && let Some(rest) = path_key.strip_prefix(&format!("{guides_key}/"))
        && let Some((first_seg, _)) = rest.split_once('/')
    {
        return SkillBranch::from_folder_name(first_seg).is_none()
            && comparison_key(first_seg) != comparison_key("资料");
    }

    false
}

/// 列出作品内指定助手可访问的指南文档（根综述与对应分支子树）。
pub fn list_guides(
    root: &WorkRoot,
    db: &WorkDb,
    manifest: &Manifest,
    area: Option<crate::agent::conversations::Area>,
) -> Result<Vec<GuideSummary>> {
    let mut active = list_active_files(db)?;
    active.sort_by(|a, b| a.path.as_str().cmp(b.path.as_str()));

    let mut out = Vec::new();
    for file in active {
        if file.kind != FileKind::Guide
            || !readable(&file.path, manifest)
            || !guide_visible_for_area(&file.path, manifest, area)
        {
            continue;
        }
        let text = read_text_for_stats(root, &file.path).unwrap_or_default();
        let (name, description) = guide_name_and_description(&text, &file.path);
        let word_count = u32::try_from(count_markdown_words(&text).chars).unwrap_or(u32::MAX);
        out.push(GuideSummary {
            path: file.path.to_string(),
            name,
            description,
            word_count,
        });
    }
    Ok(out)
}

/// 按指南名称、目录名或作品相对路径读取单篇指南正文（遵循区域子树权限隔离）。
pub fn read_guide(
    root: &WorkRoot,
    db: &WorkDb,
    manifest: &Manifest,
    name_or_path: &str,
    area: Option<crate::agent::conversations::Area>,
) -> Result<GuideDocument> {
    let trimmed = name_or_path.trim();
    if trimmed.is_empty() {
        return Err(Error::InvalidPath("请提供指南名称或相对路径。".into()));
    }

    let mut active = list_active_files(db)?;
    active.sort_by(|a, b| a.path.as_str().cmp(b.path.as_str()));
    let all_guides: Vec<IndexedFile> = active
        .into_iter()
        .filter(|file| file.kind == FileKind::Guide && readable(&file.path, manifest))
        .collect();
    let visible_guides: Vec<&IndexedFile> = all_guides
        .iter()
        .filter(|file| guide_visible_for_area(&file.path, manifest, area))
        .collect();

    let query_norm = trimmed.replace('\\', "/");
    let query_key = comparison_key(&query_norm);
    let mut by_path = Vec::new();
    let mut by_name = Vec::new();
    let mut names: HashMap<String, String> = HashMap::new();

    for file in &visible_guides {
        let text = read_text_for_stats(root, &file.path).unwrap_or_default();
        let (guide_name, _) = guide_name_and_description(&text, &file.path);
        names.insert(file.path.to_string(), guide_name.clone());

        if comparison_key(file.path.as_str()) == query_key {
            by_path.push(file.path.clone());
            continue;
        }
        let stem = file_stem_fallback(&file.path);
        let parent_dir = file.path.as_str().rsplit('/').nth(1).unwrap_or("");
        if comparison_key(&guide_name) == query_key
            || comparison_key(&stem) == query_key
            || (!parent_dir.is_empty() && comparison_key(parent_dir) == query_key)
        {
            by_name.push(file.path.clone());
        }
    }

    let chosen = if let Some(exact) = by_path.first() {
        exact.clone()
    } else if by_name.len() == 1 {
        by_name[0].clone()
    } else if by_name.len() > 1 {
        let joined = by_name
            .iter()
            .map(WorkPath::as_str)
            .collect::<Vec<_>>()
            .join("、");
        return Err(Error::InvalidPath(format!(
            "找到多篇匹配该名称的指南，请改用完整路径：{joined}"
        )));
    } else {
        let blocked = all_guides.iter().any(|file| {
            if guide_visible_for_area(&file.path, manifest, area) {
                return false;
            }
            let text = read_text_for_stats(root, &file.path).unwrap_or_default();
            let (guide_name, _) = guide_name_and_description(&text, &file.path);
            let stem = file_stem_fallback(&file.path);
            let parent_dir = file.path.as_str().rsplit('/').nth(1).unwrap_or("");
            comparison_key(file.path.as_str()) == query_key
                || comparison_key(&guide_name) == query_key
                || comparison_key(&stem) == query_key
                || (!parent_dir.is_empty() && comparison_key(parent_dir) == query_key)
        });
        if blocked {
            return Err(Error::InvalidPath(
                "当前工作区助手只能读取全书综述或所属分支内的指南，无权跨分支读取。".into(),
            ));
        }
        return Err(Error::InvalidPath("未找到对应的指南文档。".into()));
    };

    let guide_name = names
        .remove(chosen.as_str())
        .unwrap_or_else(|| file_stem_fallback(&chosen));
    let slice = read_markdown_range(root, manifest, &chosen, None, None)?;
    Ok(GuideDocument {
        path: chosen.to_string(),
        name: guide_name,
        slice,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{index::scan_work, work::create_work};
    use zembla_core::work::LevelDef;

    fn setup_writing_work() -> (tempfile::TempDir, WorkRoot, WorkDb, Manifest) {
        let temp = tempfile::tempdir().unwrap();
        let dir = create_work(
            temp.path(),
            "雨城",
            vec![LevelDef {
                key: "chapter".into(),
                name: "章".into(),
                numbering: "global".into(),
                style: "chinese".into(),
                extra: Default::default(),
            }],
        )
        .unwrap();
        let root = WorkRoot::new(&dir).unwrap();
        let manifest = serde_json::from_slice::<Manifest>(
            &root.read(&WorkPath::new("zembla.json").unwrap()).unwrap(),
        )
        .unwrap();
        let db = WorkDb::open_in_memory().unwrap();

        let files = [
            (
                "大纲/01-初入雨城.md",
                "---\ntitle: 初入雨城\nstatus: done\n---\n[[林晚]]在车站遇见[[周伯]]。",
            ),
            (
                "正文/01-初入雨城.md",
                "---\ntitle: 初入雨城\nstatus: revising\n---\n雨夜里，[[林晚]]推开[[旧书店]]的门。",
            ),
            (
                "正文/02-断章.md",
                "---\ntitle: 断章\nstatus: draft\n---\n提到[[缺失设定]]与重名[[雨城]]。",
            ),
            (
                "设定/人物/林晚.md",
                "---\ntitle: 林晚\naliases: [译者]\nsummary: 擅长解读古籍的年轻女子。\n---\n常年随身携带帆布包。",
            ),
            (
                "设定/人物/周伯.md",
                "---\ntitle: 周伯\nsummary: 站台修伞老人。\n---\n对南街十分熟悉。",
            ),
            (
                "设定/地点/雨城.md",
                "---\ntitle: 雨城\nsummary: 多雨的江南小城。\n---\n",
            ),
            ("资料/雨城.md", "---\ntitle: 雨城风物考\n---\n历史参考。"),
            (
                "指南/克制文风/SKILL.md",
                "---\nname: 克制文风\ndescription: 保持白描和感官细节。\n---\n\n多写动作，少写形容词。",
            ),
        ];

        for (rel, body) in files {
            let wp = WorkPath::new(rel).unwrap();
            let (parent, _) = wp.as_str().rsplit_once('/').unwrap();
            root.create_dir_all(&WorkPath::new(parent).unwrap())
                .unwrap();
            root.write(&wp, body.as_bytes()).unwrap();
        }
        scan_work(&root, &db, &manifest).unwrap();
        (temp, root, db, manifest)
    }

    #[test]
    fn collects_overview_entries_backlinks_links_words_and_guides() {
        let (_tmp, root, db, manifest) = setup_writing_work();

        let overview = get_work_overview(&root, &db, &manifest).unwrap();
        assert_eq!(overview.title, "雨城");
        assert_eq!(overview.kind_counts.manuscript, 2);
        assert_eq!(overview.kind_counts.entry, 3);
        assert_eq!(overview.kind_counts.guide, 1);
        assert!(overview.manuscript_words > 0);
        assert!(!overview.items.is_empty());

        let entries = search_entries(&root, &db, &manifest, Some("译者"), None, None).unwrap();
        assert_eq!(entries.total, 1);
        assert_eq!(entries.entries[0].path, "设定/人物/林晚.md");
        assert_eq!(entries.entries[0].category.as_deref(), Some("人物"));
        assert_eq!(entries.entries[0].matched_in.as_deref(), Some("alias"));

        let backlinks = find_backlinks(&root, &db, &manifest, "林晚", None).unwrap();
        assert_eq!(backlinks.target_path.as_deref(), Some("设定/人物/林晚.md"));
        assert_eq!(backlinks.total, 2);

        let check = check_links(&root, &db, &manifest, None, None).unwrap();
        assert_eq!(check.broken_count, 2); // 旧书店、缺失设定
        assert_eq!(check.ambiguous_count, 1); // 设定/地点/雨城.md 与 资料/雨城.md 同名
        assert!(
            check
                .issues
                .iter()
                .any(|issue| issue.issue_kind == "ambiguous"
                    && issue.target == "雨城"
                    && issue.candidates.contains(&"设定/地点/雨城.md".to_owned())
                    && issue.candidates.contains(&"资料/雨城.md".to_owned()))
        );

        let words = count_words(&root, &db, &manifest, None, true).unwrap();
        assert!(words.file_count >= 8);
        assert!(
            words
                .by_directory
                .iter()
                .any(|dir| dir.directory == "正文" && dir.file_count == 2)
        );

        let guides = list_guides(&root, &db, &manifest, None).unwrap();
        assert_eq!(guides.len(), 1);
        assert_eq!(guides[0].name, "克制文风");

        let guide_doc = read_guide(&root, &db, &manifest, "克制文风", None).unwrap();
        assert_eq!(guide_doc.path, "指南/克制文风/SKILL.md");
        assert!(guide_doc.slice.text.contains("多写动作"));
    }

    #[test]
    fn enforces_guide_subtree_isolation_by_area() {
        use crate::agent::conversations::Area;
        let (_tmp, root, db, manifest) = setup_writing_work();

        for (rel, body) in [
            ("指南/SKILL.md", "---\nname: 本书综述\n---\n全书基调"),
            (
                "指南/正文/服装/SKILL.md",
                "---\nname: 服装描写\n---\n服装细节",
            ),
            (
                "指南/大纲/节奏/SKILL.md",
                "---\nname: 大纲节奏\n---\n节奏规范",
            ),
        ] {
            let wp = WorkPath::new(rel).unwrap();
            let (parent, _) = wp.as_str().rsplit_once('/').unwrap();
            root.create_dir_all(&WorkPath::new(parent).unwrap())
                .unwrap();
            root.write(&wp, body.as_bytes()).unwrap();
        }
        scan_work(&root, &db, &manifest).unwrap();

        let pref_guides = list_guides(&root, &db, &manifest, Some(Area::Preference)).unwrap();
        assert_eq!(pref_guides.len(), 1);
        assert_eq!(pref_guides[0].path, "指南/SKILL.md");

        let outline_guides = list_guides(&root, &db, &manifest, Some(Area::Outline)).unwrap();
        assert_eq!(outline_guides.len(), 2);
        assert!(outline_guides.iter().any(|g| g.path == "指南/SKILL.md"));
        assert!(
            outline_guides
                .iter()
                .any(|g| g.path == "指南/大纲/节奏/SKILL.md")
        );
        assert!(!outline_guides.iter().any(|g| g.path.contains("服装")));

        assert!(read_guide(&root, &db, &manifest, "服装描写", Some(Area::Outline)).is_err());
        assert!(read_guide(&root, &db, &manifest, "服装描写", Some(Area::Manuscript)).is_ok());
        assert!(read_guide(&root, &db, &manifest, "本书综述", Some(Area::Outline)).is_ok());
    }
}
