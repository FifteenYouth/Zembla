//! 作品文件与链接索引：全量扫描磁盘并同步 `.zembla/project.db` 的 `files` 与 `links` 表（T2.1 / T2.5）。

use crate::{Error, Result, db::WorkDb, work_fs::WorkRoot};
use rusqlite::{OptionalExtension, params};
use std::collections::{HashMap, HashSet};
use zembla_core::{
    links::{LinkSpan, parse as parse_links},
    naming::comparison_key,
    path::WorkPath,
    tree::{FrontmatterSummary, extract_frontmatter_summary, split_stem_number},
    work::{FileKind, Groups, Manifest, classify_file},
};

const FRONTMATTER_HEAD_BYTES: usize = 8192;

/// 数据库 `files` 表中的一条文件记录。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IndexedFile {
    pub id: String,
    pub path: WorkPath,
    pub kind: FileKind,
    pub content_hash: String,
    pub mtime_ns: i64,
    pub deleted_at: Option<String>,
}

/// 数据库 `links` 表中的一条链接记录。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IndexedLink {
    pub source_id: String,
    pub target_text: String,
    pub target_id: Option<String>,
    pub byte_start: usize,
    pub byte_end: usize,
}

/// `[[链接]]` 解析结果（见 `03-作品格式规范.md` 第 8.2 节）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Resolution {
    /// 唯一命中目标文件 ID。
    Resolved(String),
    /// 命中多个候选文件 ID，按 `设定 > 正文 > 大纲 > 资料` 优先级排序（首位为默认跳转目标）。
    Ambiguous(Vec<String>),
    /// 未匹配到任何受管文件。
    Unresolved,
}

/// 链接命中方式，用于在改名时区分显示名/路径匹配与别名匹配。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LinkMatchKind {
    ExactPath,
    DisplayName,
    Alias,
}

/// 带匹配方式详情的解析结果。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ResolvedLinkDetail {
    pub resolution: Resolution,
    pub match_kind: Option<LinkMatchKind>,
}

/// 全量扫描并同步数据库后的统计信息。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct ScanReport {
    pub total_active: usize,
    pub inserted: usize,
    pub updated: usize,
    pub unchanged: usize,
    pub deleted: usize,
    pub skipped_links: usize,
    pub skipped_invalid_paths: usize,
}

/// 单个可被 `[[链接]]` 指向的受管文件元数据。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LinkTargetEntry {
    pub id: String,
    pub path: WorkPath,
    pub kind: FileKind,
    pub display_name: String,
    pub stem: String,
    pub segments_no_group: Vec<String>,
    pub segments_with_group: Vec<String>,
    pub stem_segments_no_group: Vec<String>,
    pub stem_segments_with_group: Vec<String>,
    pub aliases: Vec<String>,
    display_name_key: String,
    stem_key: String,
    segments_no_group_keys: Vec<String>,
    segments_with_group_keys: Vec<String>,
    stem_segments_no_group_keys: Vec<String>,
    stem_segments_with_group_keys: Vec<String>,
    alias_keys: Vec<String>,
}

impl LinkTargetEntry {
    /// 基于文件路径、分类、作品分组及 frontmatter 构造链接目标条目。
    pub fn build(
        id: String,
        path: WorkPath,
        kind: FileKind,
        groups: &Groups,
        fm: &FrontmatterSummary,
    ) -> Option<Self> {
        if path.as_str().eq_ignore_ascii_case("zembla.json") {
            return None;
        }
        let path_str = path.as_str();
        let (group_name_opt, rel) = split_group_for_kind(path_str, kind, groups);

        let (folder_stems, raw_stem, allow_fm_title) = match kind {
            FileKind::Guide => {
                let segs: Vec<&str> = rel.split('/').filter(|s| !s.is_empty()).collect();
                if segs.len() == 2 && segs[1].eq_ignore_ascii_case("SKILL.md") {
                    (Vec::new(), segs[0].to_owned(), true)
                } else {
                    let (dirs, leaf_stem) = split_dir_and_leaf_stem(rel);
                    (dirs, leaf_stem, true)
                }
            }
            FileKind::Outline => {
                let segs: Vec<&str> = rel.split('/').filter(|s| !s.is_empty()).collect();
                if segs.len() == 1 && segs[0].eq_ignore_ascii_case("_大纲.md") {
                    (Vec::new(), "_大纲".to_owned(), true)
                } else if segs
                    .last()
                    .is_some_and(|s| s.eq_ignore_ascii_case("_大纲.md"))
                {
                    let dir_segs: Vec<String> = segs[..segs.len() - 1]
                        .iter()
                        .map(|s| split_stem_number(s).1.to_owned())
                        .collect();
                    let leaf = dir_segs
                        .last()
                        .cloned()
                        .unwrap_or_else(|| "_大纲".to_owned());
                    let parent_dirs = dir_segs[..dir_segs.len().saturating_sub(1)].to_vec();
                    (parent_dirs, leaf, true)
                } else {
                    let (dirs, leaf_stem) = split_dir_and_leaf_stem(rel);
                    (dirs, leaf_stem, true)
                }
            }
            _ => {
                let (dirs, leaf_stem) = split_dir_and_leaf_stem(rel);
                (dirs, leaf_stem, true)
            }
        };

        let display_name = if allow_fm_title {
            fm.title
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToOwned::to_owned)
                .unwrap_or_else(|| raw_stem.clone())
        } else {
            raw_stem.clone()
        };

        let mut segments_no_group = folder_stems.clone();
        segments_no_group.push(display_name.clone());

        let mut stem_segments_no_group = folder_stems;
        stem_segments_no_group.push(raw_stem.clone());

        let mut segments_with_group = Vec::with_capacity(segments_no_group.len() + 1);
        let mut stem_segments_with_group = Vec::with_capacity(stem_segments_no_group.len() + 1);
        if let Some(group_name) = group_name_opt {
            segments_with_group.push(group_name.clone());
            stem_segments_with_group.push(group_name);
        }
        segments_with_group.extend(segments_no_group.iter().cloned());
        stem_segments_with_group.extend(stem_segments_no_group.iter().cloned());

        let display_name_key = comparison_key(&display_name);
        let stem_key = comparison_key(&raw_stem);
        let segments_no_group_keys = segments_no_group
            .iter()
            .map(|s| comparison_key(s))
            .collect();
        let segments_with_group_keys = segments_with_group
            .iter()
            .map(|s| comparison_key(s))
            .collect();
        let stem_segments_no_group_keys = stem_segments_no_group
            .iter()
            .map(|s| comparison_key(s))
            .collect();
        let stem_segments_with_group_keys = stem_segments_with_group
            .iter()
            .map(|s| comparison_key(s))
            .collect();
        let alias_keys = fm.aliases.iter().map(|a| comparison_key(a)).collect();

        Some(Self {
            id,
            path,
            kind,
            display_name,
            stem: raw_stem,
            segments_no_group,
            segments_with_group,
            stem_segments_no_group,
            stem_segments_with_group,
            aliases: fm.aliases.clone(),
            display_name_key,
            stem_key,
            segments_no_group_keys,
            segments_with_group_keys,
            stem_segments_no_group_keys,
            stem_segments_with_group_keys,
            alias_keys,
        })
    }

    /// 返回不含分组前缀的路径文本（如 `人物/阿青`）。
    pub fn path_no_group(&self) -> String {
        self.segments_no_group.join("/")
    }

    /// 返回包含分组前缀的路径文本（如 `设定/人物/阿青`）。
    pub fn path_with_group(&self) -> String {
        self.segments_with_group.join("/")
    }

    /// 判断给定的带路径引用是否原本包含分组前缀。
    pub fn target_has_group_prefix(&self, target: &str) -> bool {
        let segs = split_target_segments(target);
        if segs.len() <= 1 || self.segments_with_group_keys == self.segments_no_group_keys {
            return false;
        }
        let keys: Vec<String> = segs.into_iter().map(comparison_key).collect();
        keys == self.segments_with_group_keys || keys == self.stem_segments_with_group_keys
    }
}

/// 内存中的作品链接解析索引，支持歧义检测与优先级排序。
#[derive(Debug, Clone, Default)]
pub struct LinkTargetIndex {
    entries: Vec<LinkTargetEntry>,
    by_id: HashMap<String, usize>,
}

impl LinkTargetIndex {
    /// 从条目列表构建索引。
    pub fn new(entries: Vec<LinkTargetEntry>) -> Self {
        let mut by_id = HashMap::with_capacity(entries.len());
        for (idx, entry) in entries.iter().enumerate() {
            by_id.insert(entry.id.clone(), idx);
        }
        Self { entries, by_id }
    }

    /// 从当前已打开作品的数据库与磁盘读取头部 frontmatter，构建链接解析索引。
    pub fn from_work(work_root: &WorkRoot, db: &WorkDb, manifest: &Manifest) -> Result<Self> {
        Self::from_work_kind(work_root, db, manifest, None)
    }

    pub(crate) fn from_work_kind(
        work_root: &WorkRoot,
        db: &WorkDb,
        manifest: &Manifest,
        kind: Option<FileKind>,
    ) -> Result<Self> {
        let active = list_active_files(db)?;
        let mut entries = Vec::with_capacity(active.len());
        for file in active
            .into_iter()
            .filter(|file| kind.is_none_or(|kind| file.kind == kind))
        {
            let fm = if ends_with_ascii_ci(file.path.as_str(), ".md") {
                match work_root.read_head(&file.path, FRONTMATTER_HEAD_BYTES) {
                    Ok(bytes) => extract_frontmatter_summary(&String::from_utf8_lossy(&bytes)),
                    Err(_) => FrontmatterSummary::default(),
                }
            } else {
                FrontmatterSummary::default()
            };
            if let Some(entry) =
                LinkTargetEntry::build(file.id, file.path, file.kind, &manifest.groups, &fm)
            {
                entries.push(entry);
            }
        }
        Ok(Self::new(entries))
    }

    pub fn get(&self, id: &str) -> Option<&LinkTargetEntry> {
        self.by_id.get(id).map(|&idx| &self.entries[idx])
    }

    pub fn entries(&self) -> &[LinkTargetEntry] {
        &self.entries
    }

    /// 解析链接目标（`03-作品格式规范.md` 第 8.2 节）。
    pub fn resolve(&self, target: &str) -> Resolution {
        self.resolve_with_detail(target).resolution
    }

    /// 解析链接目标并返回匹配来源类型（精确路径 / 显示名 / 别名）。
    pub fn resolve_with_detail(&self, target: &str) -> ResolvedLinkDetail {
        let segs = split_target_segments(target);
        if segs.is_empty() {
            return ResolvedLinkDetail {
                resolution: Resolution::Unresolved,
                match_kind: None,
            };
        }
        let seg_keys: Vec<String> = segs.into_iter().map(comparison_key).collect();

        // 1. 带路径时仅按路径形式精确匹配（允许省略或保留分组前缀）。
        if seg_keys.len() > 1 {
            let matched: Vec<&LinkTargetEntry> = self
                .entries
                .iter()
                .filter(|e| {
                    e.segments_with_group_keys == seg_keys
                        || e.segments_no_group_keys == seg_keys
                        || e.stem_segments_with_group_keys == seg_keys
                        || e.stem_segments_no_group_keys == seg_keys
                })
                .collect();
            return to_resolution(matched, LinkMatchKind::ExactPath);
        }

        // 2. 在所有受管文件的显示名（及去前缀文件名）中匹配（NFC、不区分大小写）。
        let key = &seg_keys[0];
        let name_matched: Vec<&LinkTargetEntry> = self
            .entries
            .iter()
            .filter(|e| e.display_name_key == *key || e.stem_key == *key)
            .collect();
        if !name_matched.is_empty() {
            return to_resolution(name_matched, LinkMatchKind::DisplayName);
        }

        // 3. 否则在 aliases 中匹配。
        let alias_matched: Vec<&LinkTargetEntry> = self
            .entries
            .iter()
            .filter(|e| e.alias_keys.iter().any(|ak| ak == key))
            .collect();
        if !alias_matched.is_empty() {
            return to_resolution(alias_matched, LinkMatchKind::Alias);
        }

        ResolvedLinkDetail {
            resolution: Resolution::Unresolved,
            match_kind: None,
        }
    }

    /// 在改名或移动后的索引中，为目标文件选择最合适的引用文本（无歧义优先短名，歧义时自动补路径）。
    pub fn choose_rewritten_target(
        &self,
        file_id: &str,
        prefer_path: bool,
        keep_group_prefix: bool,
        logical_peer_ids: &HashSet<String>,
    ) -> Option<String> {
        let entry = self.get(file_id)?;
        let matches_target = |candidate: &str| -> bool {
            match self.resolve(candidate) {
                Resolution::Resolved(id) => id == file_id,
                Resolution::Ambiguous(ids) => {
                    !ids.is_empty()
                        && logical_peer_ids.contains(file_id)
                        && ids.iter().all(|id| logical_peer_ids.contains(id))
                }
                Resolution::Unresolved => false,
            }
        };

        if !prefer_path && matches_target(&entry.display_name) {
            return Some(entry.display_name.clone());
        }
        let no_group = entry.path_no_group();
        if !keep_group_prefix && !no_group.is_empty() && matches_target(&no_group) {
            return Some(no_group);
        }
        Some(entry.path_with_group())
    }
}

fn to_resolution(mut matched: Vec<&LinkTargetEntry>, kind: LinkMatchKind) -> ResolvedLinkDetail {
    if matched.is_empty() {
        return ResolvedLinkDetail {
            resolution: Resolution::Unresolved,
            match_kind: None,
        };
    }
    matched.sort_by(|a, b| {
        kind_priority(a.kind)
            .cmp(&kind_priority(b.kind))
            .then_with(|| a.path.as_str().cmp(b.path.as_str()))
    });
    let mut ids = Vec::with_capacity(matched.len());
    for entry in matched {
        if !ids.contains(&entry.id) {
            ids.push(entry.id.clone());
        }
    }
    let resolution = if ids.len() == 1 {
        Resolution::Resolved(ids.into_iter().next().unwrap_or_default())
    } else {
        Resolution::Ambiguous(ids)
    };
    ResolvedLinkDetail {
        resolution,
        match_kind: Some(kind),
    }
}

fn kind_priority(kind: FileKind) -> u8 {
    match kind {
        FileKind::Entry => 0,
        FileKind::Manuscript => 1,
        FileKind::Outline => 2,
        FileKind::Material => 3,
        FileKind::Guide => 4,
        FileKind::Board => 5,
        FileKind::Other => 6,
    }
}

fn split_target_segments(target: &str) -> Vec<&str> {
    let trimmed = target.trim();
    if trimmed.is_empty() {
        return Vec::new();
    }
    if trimmed.contains('/') || trimmed.contains('\\') {
        let segs: Vec<&str> = trimmed.split(['/', '\\']).map(str::trim).collect();
        if segs.iter().any(|s| s.is_empty()) {
            return Vec::new();
        }
        segs
    } else {
        vec![trimmed]
    }
}

fn split_group_for_kind<'a>(
    path: &'a str,
    kind: FileKind,
    groups: &Groups,
) -> (Option<String>, &'a str) {
    let candidates: &[&str] = match kind {
        FileKind::Outline => &[&groups.outline],
        FileKind::Manuscript => &[&groups.manuscript],
        FileKind::Entry => &[&groups.entries],
        FileKind::Material => &[&groups.materials, &groups.inbox],
        FileKind::Guide => &[&groups.guides],
        FileKind::Board => &[&groups.workbench],
        FileKind::Other => &[],
    };
    for group in candidates {
        if let Some(rest) = strip_group_prefix(path, group) {
            let top = group
                .split(['/', '\\'])
                .find(|s| !s.is_empty())
                .unwrap_or(group);
            // 对于 `资料/灵感` 这类子分组，保留根分组名 `资料` 之外的 `灵感` 段作为目录段。
            if *group == groups.inbox && group.contains('/') {
                if let Some(mat_rest) = strip_group_prefix(path, &groups.materials) {
                    return (Some(groups.materials.clone()), mat_rest);
                }
            }
            return (Some(top.to_owned()), rest);
        }
    }
    (None, path)
}

fn split_dir_and_leaf_stem(rel: &str) -> (Vec<String>, String) {
    let segs: Vec<&str> = rel.split('/').filter(|s| !s.is_empty()).collect();
    let Some((&last, dirs)) = segs.split_last() else {
        return (Vec::new(), String::new());
    };
    let folder_stems = dirs
        .iter()
        .map(|s| split_stem_number(s).1.to_owned())
        .collect();
    let raw_no_ext = if ends_with_ascii_ci(last, ".board.json") {
        &last[..last.len() - ".board.json".len()]
    } else if ends_with_ascii_ci(last, ".md") {
        &last[..last.len() - 3]
    } else {
        last
    };
    let (_, stem) = split_stem_number(raw_no_ext);
    (folder_stems, stem.to_owned())
}

fn strip_group_prefix<'a>(path: &'a str, group: &str) -> Option<&'a str> {
    let group_segs: Vec<String> = group
        .split(['/', '\\'])
        .filter(|s| !s.is_empty())
        .map(comparison_key)
        .collect();
    if group_segs.is_empty() {
        return None;
    }
    let mut byte_offset = 0usize;
    for (idx, expected) in group_segs.iter().enumerate() {
        let rest = &path[byte_offset..];
        let seg_end = rest.find('/')?;
        let seg = &rest[..seg_end];
        if comparison_key(seg) != *expected {
            return None;
        }
        byte_offset += seg_end + 1;
        if idx + 1 == group_segs.len() {
            return Some(&path[byte_offset..]);
        }
    }
    None
}

fn ends_with_ascii_ci(value: &str, suffix: &str) -> bool {
    let v_len = value.len();
    let s_len = suffix.len();
    v_len > s_len
        && value.is_char_boundary(v_len - s_len)
        && value[v_len - s_len..].eq_ignore_ascii_case(suffix)
}

struct ExistingRow {
    id: String,
    kind: String,
    content_hash: Option<String>,
    mtime_ns: Option<i64>,
    deleted_at: Option<String>,
}

struct PreparedDiskFile {
    path: WorkPath,
    kind: FileKind,
    content_hash: String,
    mtime_ns: i64,
    frontmatter: FrontmatterSummary,
    links: Vec<LinkSpan>,
}

/// 扫描作品根目录并同步 `files` 与 `links` 表；只读磁盘，不修改任何作品文件。
pub fn scan_work(work_root: &WorkRoot, db: &WorkDb, manifest: &Manifest) -> Result<ScanReport> {
    let _scan = db.lock_scan()?;
    let (disk_files, walk_summary) = work_root.walk_files()?;
    let prepared: Vec<PreparedDiskFile> = disk_files
        .into_iter()
        .map(|file| {
            let kind = classify_file(&file.path, &manifest.groups);
            let content_hash = blake3::hash(&file.bytes).to_hex().to_string();
            let (frontmatter, links) = if ends_with_ascii_ci(file.path.as_str(), ".md") {
                match std::str::from_utf8(&file.bytes) {
                    Ok(text) => (extract_frontmatter_summary(text), parse_links(text)),
                    Err(_) => (FrontmatterSummary::default(), Vec::new()),
                }
            } else {
                (FrontmatterSummary::default(), Vec::new())
            };
            PreparedDiskFile {
                path: file.path,
                kind,
                content_hash,
                mtime_ns: file.mtime_ns,
                frontmatter,
                links,
            }
        })
        .collect();

    let now_utc = crate::work::current_utc()?;

    db.with_conn(|conn| {
        let tx = conn.transaction()?;
        let mut existing: HashMap<String, ExistingRow> = HashMap::new();
        {
            let mut stmt =
                tx.prepare("SELECT id, path, kind, content_hash, mtime_ns, deleted_at FROM files")?;
            let rows = stmt.query_map([], |row| {
                Ok((
                    row.get::<_, String>(1)?,
                    ExistingRow {
                        id: row.get(0)?,
                        kind: row.get(2)?,
                        content_hash: row.get(3)?,
                        mtime_ns: row.get(4)?,
                        deleted_at: row.get(5)?,
                    },
                ))
            })?;
            for item in rows {
                let (path, info) = item?;
                existing.insert(path, info);
            }
        }

        let mut report = ScanReport {
            total_active: prepared.len(),
            skipped_links: walk_summary.skipped_links,
            skipped_invalid_paths: walk_summary.skipped_invalid_paths,
            ..ScanReport::default()
        };

        let mut target_entries = Vec::with_capacity(prepared.len());
        let mut file_links: Vec<(String, Vec<LinkSpan>)> = Vec::new();

        {
            let mut insert_stmt = tx.prepare(
                "INSERT INTO files (id, path, kind, content_hash, mtime_ns, deleted_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, NULL)",
            )?;
            let mut update_stmt = tx.prepare(
                "UPDATE files
                 SET kind = ?1, content_hash = ?2, mtime_ns = ?3, deleted_at = NULL
                 WHERE id = ?4",
            )?;

            for file in prepared {
                let kind_str = file.kind.as_str();
                let file_id = if let Some(prev) = existing.remove(file.path.as_str()) {
                    if prev.deleted_at.is_none()
                        && prev.kind == kind_str
                        && prev.content_hash.as_deref() == Some(file.content_hash.as_str())
                        && prev.mtime_ns == Some(file.mtime_ns)
                    {
                        report.unchanged += 1;
                    } else {
                        update_stmt.execute(params![
                            kind_str,
                            file.content_hash,
                            file.mtime_ns,
                            prev.id
                        ])?;
                        report.updated += 1;
                    }
                    prev.id
                } else {
                    let id = ulid::Ulid::generate().to_string();
                    insert_stmt.execute(params![
                        id,
                        file.path.as_str(),
                        kind_str,
                        file.content_hash,
                        file.mtime_ns
                    ])?;
                    report.inserted += 1;
                    id
                };

                if let Some(entry) = LinkTargetEntry::build(
                    file_id.clone(),
                    file.path,
                    file.kind,
                    &manifest.groups,
                    &file.frontmatter,
                ) {
                    target_entries.push(entry);
                }
                if !file.links.is_empty() {
                    file_links.push((file_id, file.links));
                }
            }
        }

        {
            let mut delete_stmt = tx.prepare("UPDATE files SET deleted_at = ?1 WHERE id = ?2")?;
            for prev in existing.into_values() {
                if prev.deleted_at.is_none() {
                    delete_stmt.execute(params![now_utc, prev.id])?;
                    report.deleted += 1;
                }
            }
        }

        let link_index = LinkTargetIndex::new(target_entries);
        tx.execute("DELETE FROM links", [])?;
        {
            let mut insert_link = tx.prepare(
                "INSERT INTO links (source_id, target_text, target_id, byte_start, byte_end)
                 VALUES (?1, ?2, ?3, ?4, ?5)",
            )?;
            for (source_id, spans) in file_links {
                for span in spans {
                    let target_id = match link_index.resolve(&span.target) {
                        Resolution::Resolved(id) => Some(id),
                        Resolution::Ambiguous(_) | Resolution::Unresolved => None,
                    };
                    let start_i64 = i64::try_from(span.byte_start)
                        .map_err(|_| Error::DbState("链接起始偏移溢出".into()))?;
                    let end_i64 = i64::try_from(span.byte_end)
                        .map_err(|_| Error::DbState("链接结束偏移溢出".into()))?;
                    insert_link.execute(params![
                        source_id,
                        span.target,
                        target_id,
                        start_i64,
                        end_i64
                    ])?;
                }
            }
        }

        tx.commit()?;
        Ok(report)
    })
}

/// 解析单条链接目标文本（对外入口，对应 `03-作品格式规范.md` 第 8.2 节 `storage::index::resolve`）。
pub fn resolve(
    work_root: &WorkRoot,
    db: &WorkDb,
    manifest: &Manifest,
    target: &str,
) -> Result<Resolution> {
    let index = LinkTargetIndex::from_work(work_root, db, manifest)?;
    Ok(index.resolve(target))
}

/// 查询指向特定文件 ID 的所有已解析入站链接。
pub fn list_links_to(db: &WorkDb, target_id: &str) -> Result<Vec<IndexedLink>> {
    db.with_conn(|conn| {
        let mut stmt = conn.prepare(
            "SELECT source_id, target_text, target_id, byte_start, byte_end
             FROM links
             WHERE target_id = ?1
             ORDER BY source_id ASC, byte_start ASC",
        )?;
        collect_indexed_links(&mut stmt, [target_id])
    })
}

/// 查询从特定源文件发出的所有链接。
pub fn list_links_from(db: &WorkDb, source_id: &str) -> Result<Vec<IndexedLink>> {
    db.with_conn(|conn| {
        let mut stmt = conn.prepare(
            "SELECT source_id, target_text, target_id, byte_start, byte_end
             FROM links
             WHERE source_id = ?1
             ORDER BY byte_start ASC",
        )?;
        collect_indexed_links(&mut stmt, [source_id])
    })
}

/// 查询数据库中的全部链接记录。
pub fn list_all_links(db: &WorkDb) -> Result<Vec<IndexedLink>> {
    db.with_conn(|conn| {
        let mut stmt = conn.prepare(
            "SELECT source_id, target_text, target_id, byte_start, byte_end
             FROM links
             ORDER BY source_id ASC, byte_start ASC",
        )?;
        collect_indexed_links(&mut stmt, [])
    })
}

/// 快照摘要记录（用于校验写入前建快照等场景）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SnapshotSummary {
    pub id: String,
    pub file_id: String,
    pub blob_hash: String,
    pub created_at: String,
    pub source: String,
    pub label: Option<String>,
}

/// 为指定文件记录内容快照（按 blake3 去重：与该文件最新快照内容相同时不重复生成）。
pub fn record_snapshot(
    db: &WorkDb,
    file_id: &str,
    bytes: &[u8],
    source: &str,
    label: Option<&str>,
) -> Result<()> {
    let now_utc = crate::work::current_utc()?;
    let hash = blake3::hash(bytes).to_hex().to_string();
    if let Some(latest) = crate::snapshots::latest_snapshot(db, file_id)?
        && latest.blob_hash == hash
    {
        return Ok(());
    }
    crate::snapshots::insert_snapshot_with_blob(
        db,
        file_id,
        bytes,
        &now_utc,
        source,
        label,
        Some(&hash),
    )?;
    Ok(())
}

/// 列出指定文件已记录的快照（按创建时间升序）。
pub fn list_file_snapshots(db: &WorkDb, file_id: &str) -> Result<Vec<SnapshotSummary>> {
    Ok(crate::snapshots::list_snapshots_for_file(db, file_id)?
        .into_iter()
        .map(|row| SnapshotSummary {
            id: row.id,
            file_id: row.file_id,
            blob_hash: row.blob_hash,
            created_at: row.created_at,
            source: row.source,
            label: row.label,
        })
        .collect())
}

fn collect_indexed_links<P: rusqlite::Params>(
    stmt: &mut rusqlite::Statement<'_>,
    params: P,
) -> Result<Vec<IndexedLink>> {
    let rows = stmt.query_map(params, |row| {
        Ok((
            row.get::<_, String>(0)?,
            row.get::<_, String>(1)?,
            row.get::<_, Option<String>>(2)?,
            row.get::<_, i64>(3)?,
            row.get::<_, i64>(4)?,
        ))
    })?;
    let mut out = Vec::new();
    for item in rows {
        let (source_id, target_text, target_id, byte_start, byte_end) = item?;
        out.push(IndexedLink {
            source_id,
            target_text,
            target_id,
            byte_start: usize::try_from(byte_start).unwrap_or(0),
            byte_end: usize::try_from(byte_end).unwrap_or(0),
        });
    }
    Ok(out)
}

/// 列出所有未删除的受管文件（按 `path` 升序）。
pub fn list_active_files(db: &WorkDb) -> Result<Vec<IndexedFile>> {
    db.with_conn(|conn| {
        let mut stmt = conn.prepare(
            "SELECT id, path, kind, content_hash, mtime_ns, deleted_at
             FROM files
             WHERE deleted_at IS NULL
             ORDER BY path ASC",
        )?;
        let rows = stmt.query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, Option<String>>(3)?,
                row.get::<_, Option<i64>>(4)?,
                row.get::<_, Option<String>>(5)?,
            ))
        })?;
        let mut out = Vec::new();
        for item in rows {
            let (id, path, kind, content_hash, mtime_ns, deleted_at) = item?;
            out.push(to_indexed_file(
                id,
                path,
                kind,
                content_hash,
                mtime_ns,
                deleted_at,
            )?);
        }
        Ok(out)
    })
}

/// 统计当前存在的受管文件总数（`deleted_at IS NULL`）。
pub fn count_active_files(db: &WorkDb) -> Result<usize> {
    db.with_conn(|conn| {
        let count: i64 = conn.query_row(
            "SELECT COUNT(*) FROM files WHERE deleted_at IS NULL",
            [],
            |row| row.get(0),
        )?;
        Ok(usize::try_from(count).unwrap_or(0))
    })
}

/// 按作品内路径查询记录（含已软删除记录时可按需判断 `deleted_at`）。
pub fn get_file_by_path(db: &WorkDb, path: &WorkPath) -> Result<Option<IndexedFile>> {
    db.with_conn(|conn| {
        let row = conn
            .query_row(
                "SELECT id, path, kind, content_hash, mtime_ns, deleted_at
                 FROM files
                 WHERE path = ?1",
                [path.as_str()],
                |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, String>(2)?,
                        row.get::<_, Option<String>>(3)?,
                        row.get::<_, Option<i64>>(4)?,
                        row.get::<_, Option<String>>(5)?,
                    ))
                },
            )
            .optional()?;
        match row {
            Some((id, path, kind, content_hash, mtime_ns, deleted_at)) => Ok(Some(
                to_indexed_file(id, path, kind, content_hash, mtime_ns, deleted_at)?,
            )),
            None => Ok(None),
        }
    })
}

/// 按文件 ID 查询记录。
pub fn get_file_by_id(db: &WorkDb, id: &str) -> Result<Option<IndexedFile>> {
    db.with_conn(|conn| {
        let row = conn
            .query_row(
                "SELECT id, path, kind, content_hash, mtime_ns, deleted_at
                 FROM files
                 WHERE id = ?1",
                [id],
                |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, String>(2)?,
                        row.get::<_, Option<String>>(3)?,
                        row.get::<_, Option<i64>>(4)?,
                        row.get::<_, Option<String>>(5)?,
                    ))
                },
            )
            .optional()?;
        match row {
            Some((id, path, kind, content_hash, mtime_ns, deleted_at)) => Ok(Some(
                to_indexed_file(id, path, kind, content_hash, mtime_ns, deleted_at)?,
            )),
            None => Ok(None),
        }
    })
}

fn to_indexed_file(
    id: String,
    path: String,
    kind: String,
    content_hash: Option<String>,
    mtime_ns: Option<i64>,
    deleted_at: Option<String>,
) -> Result<IndexedFile> {
    let parsed_kind =
        FileKind::parse(&kind).ok_or_else(|| Error::DbState(format!("未知的文件类型：{kind}")))?;
    Ok(IndexedFile {
        id,
        path: WorkPath::new(path)?,
        kind: parsed_kind,
        content_hash: content_hash.unwrap_or_default(),
        mtime_ns: mtime_ns.unwrap_or(0),
        deleted_at,
    })
}
