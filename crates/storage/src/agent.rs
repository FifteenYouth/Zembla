//! Harness 的有界文件读取。所有路径由作品清单和 WorkRoot 同时约束。
use crate::{
    Error, Result,
    db::WorkDb,
    encoding::detect_text,
    file_io::{ensure_file_indexed, normalize_to_lf},
    fs_ops::{RenamedFileTarget, append_link_rewrite_steps, find_affected_link_files},
    index::{LinkTargetIndex, Resolution, list_active_files, scan_work},
    op_log::{OpKind, OpPlan, PlannedStep, execute_op, push_rename_steps},
    work_folders::{validate_target, writing_directory},
    work_fs::WorkRoot,
};
use std::io::ErrorKind;
use zembla_core::{
    naming::comparison_key,
    path::WorkPath,
    work::{FileKind, Groups, Manifest, classify_file},
};

pub mod conversations;
pub mod materials;
pub mod organize;
pub mod papyrus;
pub mod project_memory;
pub mod search;
pub mod shell;
pub mod writing;

pub const MAX_DOCUMENT: usize = 96 * 1024;
pub const MAX_READ_DOCUMENT: usize = 2 * 1024 * 1024;
const MAX_SLICE_BYTES: usize = 64 * 1024;
const DEFAULT_SLICE_LINES: u32 = 300;

pub struct Document {
    pub text: String,
    pub bytes: Vec<u8>,
    pub hash: String,
    pub read_only: bool,
}

pub struct EntryReference {
    pub field: &'static str,
    pub target: String,
    pub candidates: Vec<WorkPath>,
}

pub fn entry_references(
    root: &WorkRoot,
    db: &WorkDb,
    manifest: &Manifest,
    path: &WorkPath,
    text: &str,
) -> Result<Vec<EntryReference>> {
    if !matches!(
        classify_file(path, &manifest.groups),
        FileKind::Outline | FileKind::Manuscript
    ) {
        return Ok(Vec::new());
    }
    let targets = zembla_core::entry::field_targets(text);
    if targets.is_empty() {
        return Ok(Vec::new());
    }
    let index = LinkTargetIndex::from_work_kind(root, db, manifest, Some(FileKind::Entry))?;
    Ok(targets
        .into_iter()
        .map(|(field, target)| {
            let ids = match index.resolve(&target) {
                Resolution::Resolved(id) => vec![id],
                Resolution::Ambiguous(ids) => ids,
                Resolution::Unresolved => Vec::new(),
            };
            let mut candidates: Vec<_> = ids
                .iter()
                .filter_map(|id| index.get(id))
                .map(|entry| entry.path.clone())
                .collect();
            // 路径引用具有优先权。只有短名或别名有歧义时才按目录类别缩小范围。
            let preferred = match field {
                "pov" | "characters" => "人物",
                "places" => "地点",
                _ => "",
            };
            let matches_category =
                |path: &WorkPath| path.as_str().rsplit('/').nth(1) == Some(preferred);
            if candidates.len() > 1
                && !target.contains(['/', '\\'])
                && candidates.iter().any(matches_category)
            {
                candidates.retain(matches_category);
            }
            EntryReference {
                field,
                target,
                candidates,
            }
        })
        .collect())
}

pub(crate) fn readable(path: &WorkPath, manifest: &Manifest) -> bool {
    match classify_file(path, &manifest.groups) {
        FileKind::Board => path
            .as_str()
            .rsplit('/')
            .next()
            .is_some_and(zembla_core::forge::is_workbench_file_name),
        FileKind::Other => false,
        _ => path
            .to_relative_path_buf()
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("md")),
    }
}

pub fn list_markdown(
    db: &WorkDb,
    manifest: &Manifest,
    prefix: Option<&WorkPath>,
) -> Result<Vec<String>> {
    let prefix =
        prefix.map(|path| format!("{}/", zembla_core::naming::comparison_key(path.as_str())));
    Ok(list_active_files(db)?
        .into_iter()
        .filter(|item| readable(&item.path, manifest))
        .filter(|item| {
            prefix.as_ref().is_none_or(|prefix| {
                zembla_core::naming::comparison_key(item.path.as_str()).starts_with(prefix)
            })
        })
        .take(201)
        .map(|item| item.path.to_string())
        .collect())
}

pub fn require_manuscript(manifest: &Manifest, path: &WorkPath) -> Result<()> {
    if classify_file(path, &manifest.groups) != FileKind::Manuscript {
        return Err(Error::InvalidPath(
            "正文助手只能变更正文 Markdown 文稿。".into(),
        ));
    }
    validate_target(&manifest.groups, FileKind::Manuscript, path)
}

#[derive(Debug, Clone)]
pub struct DocumentSlice {
    pub text: String,
    pub frontmatter_head: String,
    pub bytes: Vec<u8>,
    pub hash: String,
    pub read_only: bool,
    pub total_lines: u32,
    pub start_line: u32,
    pub end_line: u32,
    pub truncated: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DirectoryEntry {
    pub path: String,
    pub is_dir: bool,
    pub kind: String,
    pub size_bytes: Option<u32>,
    pub title: Option<String>,
    pub status: Option<String>,
    pub word_count: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PatchEdit {
    pub old_text: String,
    pub new_text: String,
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

fn read_markdown_with_limit(
    root: &WorkRoot,
    manifest: &Manifest,
    path: &WorkPath,
    max_bytes: usize,
    limit_message: &str,
) -> Result<Document> {
    if !readable(path, manifest) {
        return Err(Error::InvalidPath(
            "请选择作品内容目录中的 Markdown 文件。".into(),
        ));
    }
    let bytes = root.read_head(path, max_bytes + 1)?;
    if bytes.len() > max_bytes {
        return Err(Error::InvalidPath(limit_message.into()));
    }
    document_from_bytes(bytes)
}

fn document_from_bytes(bytes: Vec<u8>) -> Result<Document> {
    let detected = detect_text(&bytes);
    let text = detected
        .text
        .ok_or_else(|| Error::InvalidPath("无法识别该文件编码。".into()))?;
    Ok(Document {
        text: normalize_to_lf(&text),
        hash: blake3::hash(&bytes).to_hex().to_string(),
        bytes,
        read_only: detected.read_only,
    })
}

pub fn read_markdown(root: &WorkRoot, manifest: &Manifest, path: &WorkPath) -> Result<Document> {
    read_markdown_with_limit(
        root,
        manifest,
        path,
        MAX_DOCUMENT,
        "文件超过 Harness 单次读取上限（96 KiB）。",
    )
}

pub fn read_markdown_full(
    root: &WorkRoot,
    manifest: &Manifest,
    path: &WorkPath,
) -> Result<Document> {
    read_markdown_with_limit(
        root,
        manifest,
        path,
        MAX_READ_DOCUMENT,
        "文件超过 Harness 单次读取上限（2 MiB）。",
    )
}

/// 对纯文本执行 1-based 行分页切片（供 Markdown 与快照分片复用，不触盘）。
pub fn slice_text_lines(
    text: &str,
    start_line: Option<u32>,
    end_line: Option<u32>,
) -> (String, u32, u32, u32, bool) {
    let lines: Vec<&str> = text.split('\n').collect();
    let total_lines = if text.is_empty() {
        0
    } else {
        u32::try_from(lines.len()).unwrap_or(u32::MAX)
    };

    if start_line.is_none() && end_line.is_none() && text.len() <= MAX_DOCUMENT {
        let start = if total_lines == 0 { 0 } else { 1 };
        return (text.to_owned(), total_lines, start, total_lines, false);
    }

    if total_lines == 0 {
        return (String::new(), 0, 0, 0, false);
    }

    let start = start_line.unwrap_or(1).max(1);
    if start > total_lines {
        return (
            String::new(),
            total_lines,
            start,
            start.saturating_sub(1),
            false,
        );
    }

    let requested_end = end_line
        .unwrap_or_else(|| start.saturating_add(DEFAULT_SLICE_LINES - 1))
        .max(start)
        .min(total_lines);

    let mut out = String::new();
    let mut actual_end = start.saturating_sub(1);
    let mut byte_capped = false;
    for line_no in start..=requested_end {
        let line = lines[(line_no - 1) as usize];
        let addition = if out.is_empty() {
            line.len()
        } else {
            line.len() + 1
        };
        if !out.is_empty() && out.len() + addition > MAX_SLICE_BYTES {
            byte_capped = true;
            break;
        }
        if !out.is_empty() {
            out.push('\n');
        }
        out.push_str(line);
        actual_end = line_no;
    }

    let truncated = byte_capped || actual_end < total_lines;
    (out, total_lines, start, actual_end, truncated)
}

pub fn read_markdown_range(
    root: &WorkRoot,
    manifest: &Manifest,
    path: &WorkPath,
    start_line: Option<u32>,
    end_line: Option<u32>,
) -> Result<DocumentSlice> {
    let doc = read_markdown_full(root, manifest, path)?;
    let mut head_end = (16 * 1024).min(doc.text.len());
    while !doc.text.is_char_boundary(head_end) {
        head_end -= 1;
    }
    let frontmatter_head = doc.text[..head_end].to_owned();
    let (sliced, total_lines, start, actual_end, truncated) =
        slice_text_lines(&doc.text, start_line, end_line);
    Ok(DocumentSlice {
        text: sliced,
        frontmatter_head,
        bytes: doc.bytes,
        hash: doc.hash,
        read_only: doc.read_only,
        total_lines,
        start_line: start,
        end_line: actual_end,
        truncated,
    })
}

pub fn list_directory(
    root: &WorkRoot,
    db: &WorkDb,
    manifest: &Manifest,
    directory: Option<&WorkPath>,
    pattern: Option<&str>,
    recursive: bool,
    limit: Option<u32>,
) -> Result<(Vec<DirectoryEntry>, bool)> {
    let limit = limit.unwrap_or(100).clamp(1, 200) as usize;
    let matcher = match pattern.map(str::trim).filter(|s| !s.is_empty()) {
        Some(raw) if raw.len() <= 128 => Some(
            glob::Pattern::new(&raw.to_ascii_lowercase())
                .map_err(|_| Error::InvalidPath("目录匹配通配符无效。".into()))?,
        ),
        Some(_) => return Err(Error::InvalidPath("目录匹配通配符过长。".into())),
        None => None,
    };

    let prefix_key =
        directory.map(|path| format!("{}/", zembla_core::naming::comparison_key(path.as_str())));

    let mut entries = Vec::new();
    let mut seen_dirs = std::collections::BTreeSet::new();

    if !recursive {
        let top_groups = [
            manifest.groups.outline.as_str(),
            manifest.groups.manuscript.as_str(),
            manifest.groups.entries.as_str(),
            manifest.groups.materials.as_str(),
            manifest.groups.guides.as_str(),
            manifest.groups.workbench.as_str(),
        ];
        if let Some(dir) = directory {
            match root.list_directory_entries(dir, false) {
                Ok(disk_entries) => {
                    for entry in disk_entries {
                        if !entry.is_dir {
                            continue;
                        }
                        if let Some(rel) = entry
                            .path
                            .as_str()
                            .strip_prefix(&format!("{}/", dir.as_str()))
                            && !rel.contains('/')
                        {
                            seen_dirs.insert(entry.path.to_string());
                        }
                    }
                }
                Err(Error::Io(err)) if err.kind() == ErrorKind::NotFound => {}
                Err(err) => return Err(err),
            }
        } else {
            for group in top_groups {
                let normalized = group.trim_matches(['/', '\\']);
                if let Ok(path) = WorkPath::new(normalized)
                    && root.inspect_entry(&path).is_ok_and(|entry| entry.is_dir)
                {
                    seen_dirs.insert(path.to_string());
                }
            }
        }
    }

    for dir_path in seen_dirs {
        let wp = WorkPath::new(&dir_path)?;
        let kind = classify_file(&wp, &manifest.groups);
        if kind == FileKind::Other {
            continue;
        }
        let name = dir_path.rsplit('/').next().unwrap_or(&dir_path);
        if let Some(pat) = matcher.as_ref()
            && !pat.matches(&dir_path.to_ascii_lowercase())
            && !pat.matches(&name.to_ascii_lowercase())
        {
            continue;
        }
        entries.push(DirectoryEntry {
            path: dir_path,
            is_dir: true,
            kind: kind_label(kind).to_owned(),
            size_bytes: None,
            title: None,
            status: None,
            word_count: None,
        });
    }

    for item in list_active_files(db)? {
        if !readable(&item.path, manifest) {
            continue;
        }
        let path_str = item.path.as_str();
        if let Some(prefix) = prefix_key.as_ref() {
            let path_key = zembla_core::naming::comparison_key(path_str);
            let Some(rest) = path_key.strip_prefix(prefix) else {
                continue;
            };
            if !recursive && rest.contains('/') {
                continue;
            }
        } else if !recursive && path_str.contains('/') {
            continue;
        }

        let file_name = path_str.rsplit('/').next().unwrap_or(path_str);
        if let Some(pat) = matcher.as_ref()
            && !pat.matches(&path_str.to_ascii_lowercase())
            && !pat.matches(&file_name.to_ascii_lowercase())
        {
            continue;
        }

        let mut size_bytes = None;
        let mut title = None;
        let mut status = None;
        let mut word_count = None;
        if let Ok(bytes) = root.read_head(&item.path, 256 * 1024 + 1) {
            if bytes.len() <= 256 * 1024 {
                size_bytes = Some(u32::try_from(bytes.len()).unwrap_or(u32::MAX));
                if let Some(text) = detect_text(&bytes).text {
                    let fm = zembla_core::tree::extract_frontmatter_summary(&text);
                    title = fm.title;
                    status = fm.status.map(|s| match s {
                        zembla_core::tree::NodeStatus::Draft => "draft".to_owned(),
                        zembla_core::tree::NodeStatus::Revising => "revising".to_owned(),
                        zembla_core::tree::NodeStatus::Done => "done".to_owned(),
                    });
                    word_count = Some(
                        u32::try_from(zembla_core::wordcount::count(&text).chars)
                            .unwrap_or(u32::MAX),
                    );
                }
            } else {
                let head = &bytes[..8192.min(bytes.len())];
                let text = String::from_utf8_lossy(head);
                let fm = zembla_core::tree::extract_frontmatter_summary(&text);
                title = fm.title;
                status = fm.status.map(|s| match s {
                    zembla_core::tree::NodeStatus::Draft => "draft".to_owned(),
                    zembla_core::tree::NodeStatus::Revising => "revising".to_owned(),
                    zembla_core::tree::NodeStatus::Done => "done".to_owned(),
                });
            }
        }

        entries.push(DirectoryEntry {
            path: item.path.to_string(),
            is_dir: false,
            kind: kind_label(item.kind).to_owned(),
            size_bytes,
            title,
            status,
            word_count,
        });
    }

    let truncated = entries.len() > limit;
    entries.truncate(limit);
    Ok((entries, truncated))
}

fn validate_content(content: &str) -> Result<()> {
    if content.len() > MAX_READ_DOCUMENT || content.contains('\0') {
        return Err(Error::InvalidPath("建议正文过长或包含无效字符。".into()));
    }
    Ok(())
}

fn verify_base(
    root: &WorkRoot,
    manifest: &Manifest,
    path: &WorkPath,
    hash: &str,
) -> Result<Document> {
    let current = read_markdown_full(root, manifest, path)?;
    if current.hash != hash {
        return Err(Error::Conflict("文件已变化，请重新读取后生成建议。".into()));
    }
    Ok(current)
}

pub fn apply_patch_edits(original_lf: &str, edits: &[PatchEdit]) -> Result<String> {
    if edits.is_empty() || edits.len() > 20 {
        return Err(Error::InvalidPath(
            "局部修改每次需要提供 1 至 20 条替换片段。".into(),
        ));
    }

    let mut spans: Vec<(usize, usize, String)> = Vec::with_capacity(edits.len());
    for edit in edits {
        let old_lf = normalize_to_lf(&edit.old_text);
        if old_lf.is_empty() {
            return Err(Error::InvalidPath("局部修改的原文锚点不能为空。".into()));
        }
        let mut matches = original_lf.match_indices(&old_lf);
        let Some((start, _)) = matches.next() else {
            return Err(Error::InvalidPath(
                "未在文稿中找到匹配的原文片段，请重新读取核对原文。".into(),
            ));
        };
        if matches.next().is_some() {
            return Err(Error::InvalidPath(
                "匹配的原文片段在文中出现多次，请补充前后文使其唯一。".into(),
            ));
        }
        let end = start + old_lf.len();
        spans.push((start, end, normalize_to_lf(&edit.new_text)));
    }

    spans.sort_by_key(|(start, _, _)| *start);
    for pair in spans.windows(2) {
        if pair[0].1 > pair[1].0 {
            return Err(Error::InvalidPath(
                "多处局部修改的范围存在重叠，请合并后重试。".into(),
            ));
        }
    }

    let mut result = String::with_capacity(original_lf.len());
    let mut cursor = 0;
    for (start, end, replacement) in spans {
        result.push_str(&original_lf[cursor..start]);
        result.push_str(&replacement);
        cursor = end;
    }
    result.push_str(&original_lf[cursor..]);
    if result == original_lf {
        return Err(Error::InvalidPath("建议未改变文稿内容。".into()));
    }
    Ok(result)
}

pub fn verify_patch(
    root: &WorkRoot,
    manifest: &Manifest,
    path: &WorkPath,
    hash: &str,
    edits: &[PatchEdit],
) -> Result<(Document, String)> {
    if !editable_document(manifest, path) {
        return Err(Error::InvalidPath("当前只支持修改大纲和正文文稿。".into()));
    }
    let current = verify_base(root, manifest, path, hash)?;
    if current.read_only {
        return Err(Error::InvalidPath("当前文稿需要先转换为 UTF-8。".into()));
    }
    let next = apply_patch_edits(&current.text, edits)?;
    validate_content(&next)?;
    Ok((current, next))
}

pub fn verify_edit(
    root: &WorkRoot,
    manifest: &Manifest,
    path: &WorkPath,
    hash: &str,
    next: &str,
) -> Result<Document> {
    if !editable_document(manifest, path) {
        return Err(Error::InvalidPath("当前只支持修改大纲和正文文稿。".into()));
    }
    validate_content(next)?;
    let current = verify_base(root, manifest, path, hash)?;
    if current.read_only {
        return Err(Error::InvalidPath("当前文稿需要先转换为 UTF-8。".into()));
    }
    if current.text == normalize_to_lf(next) {
        return Err(Error::InvalidPath("建议未改变文稿内容。".into()));
    }
    Ok(current)
}

pub fn editable_document(manifest: &Manifest, path: &WorkPath) -> bool {
    matches!(
        classify_file(path, &manifest.groups),
        FileKind::Outline | FileKind::Manuscript
    )
}

fn normalize_dir(dir: &str) -> String {
    dir.split(['/', '\\'])
        .filter(|segment| !segment.is_empty())
        .collect::<Vec<_>>()
        .join("/")
}

fn is_inside_dir(path_key: &str, dir_key: &str) -> bool {
    path_key
        .strip_prefix(dir_key)
        .is_some_and(|suffix| suffix.starts_with('/'))
}

pub fn writable_kinds_for_area(area: conversations::Area) -> &'static [FileKind] {
    match area {
        conversations::Area::Manuscript => &[FileKind::Manuscript],
        conversations::Area::Outline => &[FileKind::Outline],
        conversations::Area::Entry => &[FileKind::Entry, FileKind::Material],
        conversations::Area::Material => &[FileKind::Material, FileKind::Entry],
        conversations::Area::Guide => &[FileKind::Guide],
        conversations::Area::Board => &[FileKind::Board],
        conversations::Area::Preference => &[],
    }
}

pub fn area_directory(groups: &Groups, kind: FileKind) -> Result<WorkPath> {
    let raw = match kind {
        FileKind::Outline => &groups.outline,
        FileKind::Manuscript => &groups.manuscript,
        FileKind::Entry => &groups.entries,
        FileKind::Material => &groups.materials,
        FileKind::Guide => &groups.guides,
        FileKind::Board => &groups.workbench,
        _ => return Err(Error::InvalidPath("当前区域不支持写入内容文件。".into())),
    };
    Ok(WorkPath::new(normalize_dir(raw))?)
}

pub fn validate_area_target(groups: &Groups, kind: FileKind, target: &WorkPath) -> Result<()> {
    let home = area_directory(groups, kind)?;
    let target_key = comparison_key(target.as_str());
    let home_key = comparison_key(home.as_str());
    let in_home = is_inside_dir(&target_key, &home_key);
    let in_inbox = kind == FileKind::Material && {
        let inbox = normalize_dir(&groups.inbox);
        !inbox.is_empty() && is_inside_dir(&target_key, &comparison_key(&inbox))
    };
    if !in_home && !in_inbox {
        return Err(Error::InvalidPath(
            "目标必须在当前工作区对应目录内。".into(),
        ));
    }
    let all_folders = [
        (FileKind::Outline, &groups.outline),
        (FileKind::Manuscript, &groups.manuscript),
        (FileKind::Entry, &groups.entries),
        (FileKind::Material, &groups.materials),
        (FileKind::Material, &groups.inbox),
        (FileKind::Guide, &groups.guides),
        (FileKind::Board, &groups.workbench),
    ];
    for (other_kind, dir) in all_folders {
        if other_kind == kind {
            continue;
        }
        let other_norm = normalize_dir(dir);
        if other_norm.is_empty() {
            continue;
        }
        let other_key = comparison_key(&other_norm);
        if target_key == other_key
            || is_inside_dir(&target_key, &other_key)
            || is_inside_dir(&other_key, &target_key)
        {
            return Err(Error::InvalidPath("目标与其他作品分区重叠。".into()));
        }
    }
    Ok(())
}

pub fn require_area_document(
    manifest: &Manifest,
    area: conversations::Area,
    path: &WorkPath,
) -> Result<FileKind> {
    let allowed = writable_kinds_for_area(area);
    if allowed.is_empty() {
        return Err(Error::InvalidPath(
            "当前设置区为只读上下文，不能修改或新建文件。".into(),
        ));
    }
    let actual = classify_file(path, &manifest.groups);
    if !allowed.contains(&actual) {
        let message = if area == conversations::Area::Board {
            "工作台区域只能创建或修改 .forge.json、forge.json、data.json、view.html 或 .board.json 文件。"
        } else {
            "当前区域只能变更所属分区内的 Markdown 文件。"
        };
        return Err(Error::InvalidPath(message.into()));
    }
    validate_area_target(&manifest.groups, actual, path)?;
    if actual == FileKind::Board
        && !path
            .as_str()
            .rsplit('/')
            .next()
            .is_some_and(zembla_core::forge::is_workbench_file_name)
    {
        return Err(Error::InvalidPath(
            "工作台只允许 .forge.json、forge.json、data.json、view.html 或 .board.json 文件。"
                .into(),
        ));
    }
    Ok(actual)
}

pub fn area_destination(
    manifest: &Manifest,
    area: conversations::Area,
    directory: Option<&WorkPath>,
    name: &str,
) -> Result<WorkPath> {
    if name.contains('/') || name.contains('\\') {
        return Err(Error::InvalidPath("请输入独立的文件名。".into()));
    }
    let trimmed = name.trim();
    if area == conversations::Area::Board {
        zembla_core::forge::validate_workbench_file_name(trimmed)?;
    } else {
        if trimmed.len() <= 3
            || !trimmed.is_char_boundary(trimmed.len() - 3)
            || !trimmed[trimmed.len() - 3..].eq_ignore_ascii_case(".md")
        {
            return Err(Error::InvalidPath("新文件必须以 .md 结尾。".into()));
        }
        let stem = &trimmed[..trimmed.len() - 3];
        zembla_core::naming::validate_display_name(stem)?;
    }
    let default_kind = writable_kinds_for_area(area)
        .first()
        .copied()
        .ok_or_else(|| Error::InvalidPath("当前设置区不能新建文件。".into()))?;
    let home = area_directory(&manifest.groups, default_kind)?;
    let destination = WorkPath::new(format!("{}/{trimmed}", directory.unwrap_or(&home)))?;
    require_area_document(manifest, area, &destination)?;
    Ok(destination)
}

pub fn verify_edit_in_area(
    root: &WorkRoot,
    manifest: &Manifest,
    area: conversations::Area,
    path: &WorkPath,
    hash: &str,
    next: &str,
) -> Result<Document> {
    require_area_document(manifest, area, path)?;
    validate_content(next)?;
    let current = verify_base(root, manifest, path, hash)?;
    if current.read_only {
        return Err(Error::InvalidPath("当前文稿需要先转换为 UTF-8。".into()));
    }
    if current.text == normalize_to_lf(next) {
        return Err(Error::InvalidPath("建议未改变文稿内容。".into()));
    }
    Ok(current)
}

pub fn verify_patch_in_area(
    root: &WorkRoot,
    manifest: &Manifest,
    area: conversations::Area,
    path: &WorkPath,
    hash: &str,
    edits: &[PatchEdit],
) -> Result<(Document, String)> {
    require_area_document(manifest, area, path)?;
    let current = verify_base(root, manifest, path, hash)?;
    if current.read_only {
        return Err(Error::InvalidPath("当前文稿需要先转换为 UTF-8。".into()));
    }
    let next = apply_patch_edits(&current.text, edits)?;
    validate_content(&next)?;
    Ok((current, next))
}

pub fn verify_frontmatter_edit(
    root: &WorkRoot,
    manifest: &Manifest,
    area: conversations::Area,
    path: &WorkPath,
    hash: &str,
    set: &[(String, zembla_core::tree::FrontmatterValue)],
    remove: &[String],
) -> Result<(Document, String)> {
    let kind = require_area_document(manifest, area, path)?;
    if kind == FileKind::Board {
        return Err(Error::InvalidPath(
            "工作台视图文件不支持修改 frontmatter。".into(),
        ));
    }
    let current = verify_base(root, manifest, path, hash)?;
    if current.read_only {
        return Err(Error::InvalidPath("当前文稿需要先转换为 UTF-8。".into()));
    }
    let next = zembla_core::tree::apply_frontmatter_edits(&current.text, set, remove)?;
    validate_content(&next)?;
    Ok((current, next))
}

fn ensure_parent_ready(root: &WorkRoot, home: &WorkPath, parent: &WorkPath) -> Result<()> {
    match root.inspect_entry(parent) {
        Ok(entry) if entry.is_dir => Ok(()),
        Ok(_) => Err(Error::InvalidPath("目标上级路径不是目录。".into())),
        Err(Error::Io(err))
            if err.kind() == ErrorKind::NotFound
                && comparison_key(parent.as_str()) == comparison_key(home.as_str()) =>
        {
            Ok(())
        }
        Err(Error::Io(err)) if err.kind() == ErrorKind::NotFound => Err(Error::InvalidPath(
            "目标必须位于当前分区已有目录中。".into(),
        )),
        Err(err) => Err(err),
    }
}

fn ensure_guide_parent_ready(root: &WorkRoot, parent: &WorkPath) -> Result<()> {
    let mut prefix = String::new();
    for segment in parent.as_str().split('/').filter(|s| !s.is_empty()) {
        if !prefix.is_empty() {
            prefix.push('/');
        }
        prefix.push_str(segment);
        let wp = WorkPath::new(&prefix)?;
        match root.inspect_entry(&wp) {
            Ok(entry) if entry.is_dir => continue,
            Ok(_) => return Err(Error::InvalidPath("目标上级路径不是目录。".into())),
            Err(Error::Io(err)) if err.kind() == ErrorKind::NotFound => break,
            Err(err) => return Err(err),
        }
    }
    Ok(())
}

pub fn verify_create_in_area(
    root: &WorkRoot,
    manifest: &Manifest,
    area: conversations::Area,
    path: &WorkPath,
    content: &str,
) -> Result<()> {
    let kind = require_area_document(manifest, area, path)?;
    validate_content(content)?;
    let (parent, _) = path
        .as_str()
        .rsplit_once('/')
        .ok_or_else(|| Error::InvalidPath("新文件必须位于当前分区目录中。".into()))?;
    let parent_wp = WorkPath::new(parent)?;
    let home = area_directory(&manifest.groups, kind)?;
    if matches!(kind, FileKind::Guide | FileKind::Board) {
        ensure_guide_parent_ready(root, &parent_wp)?;
    } else {
        ensure_parent_ready(root, &home, &parent_wp)?;
    }
    match root.inspect_entry(path) {
        Ok(_) => Err(Error::AlreadyExists),
        Err(Error::Io(err)) if err.kind() == ErrorKind::NotFound => Ok(()),
        Err(err) => Err(err),
    }
}

pub fn create_document_in_area(
    root: &WorkRoot,
    db: &WorkDb,
    manifest: &Manifest,
    area: conversations::Area,
    path: &WorkPath,
    content: &str,
) -> Result<WorkPath> {
    verify_create_in_area(root, manifest, area, path, content)?;
    let kind = require_area_document(manifest, area, path)?;
    let home = area_directory(&manifest.groups, kind)?;
    if matches!(
        root.inspect_entry(&home),
        Err(Error::Io(ref err)) if err.kind() == ErrorKind::NotFound
    ) {
        root.create_dir_all(&home)?;
    }
    if matches!(kind, FileKind::Guide | FileKind::Board)
        && let Some((parent, _)) = path.as_str().rsplit_once('/')
    {
        let parent_wp = WorkPath::new(parent)?;
        if matches!(
            root.inspect_entry(&parent_wp),
            Err(Error::Io(ref err)) if err.kind() == ErrorKind::NotFound
        ) {
            root.create_dir_all(&parent_wp)?;
        }
    }
    let created = root.create_file(path, content.as_bytes())?;
    ensure_file_indexed(root, db, manifest, &created).map_err(|source| Error::DraftCreated {
        path: created.clone(),
        source: Box::new(source),
    })?;
    Ok(created)
}

fn resolve_writable_directory_kind(
    manifest: &Manifest,
    area: conversations::Area,
    path: &WorkPath,
) -> Result<FileKind> {
    let allowed = writable_kinds_for_area(area);
    if allowed.is_empty() {
        return Err(Error::InvalidPath(
            "当前设置区为只读上下文，不能新建目录。".into(),
        ));
    }
    for &kind in allowed {
        if validate_area_target(&manifest.groups, kind, path).is_ok() {
            return Ok(kind);
        }
    }
    Err(Error::InvalidPath(
        "目标必须在当前工作区对应目录内。".into(),
    ))
}

pub fn verify_create_directory(
    root: &WorkRoot,
    manifest: &Manifest,
    area: conversations::Area,
    path: &WorkPath,
) -> Result<()> {
    let kind = resolve_writable_directory_kind(manifest, area, path)?;
    let (parent, dir_name) = path
        .as_str()
        .rsplit_once('/')
        .ok_or_else(|| Error::InvalidPath("新目录必须位于当前工作区分区内。".into()))?;
    if dir_name.len() > 3
        && dir_name.is_char_boundary(dir_name.len() - 3)
        && dir_name[dir_name.len() - 3..].eq_ignore_ascii_case(".md")
    {
        return Err(Error::InvalidPath("目录名称不能以 .md 结尾。".into()));
    }
    zembla_core::naming::validate_display_name(dir_name)?;
    let parent_wp = WorkPath::new(parent)?;
    let home = area_directory(&manifest.groups, kind)?;
    ensure_parent_ready(root, &home, &parent_wp)?;
    match root.inspect_entry(path) {
        Ok(_) => Err(Error::AlreadyExists),
        Err(Error::Io(err)) if err.kind() == ErrorKind::NotFound => Ok(()),
        Err(err) => Err(err),
    }
}

pub fn create_directory_in_area(
    root: &WorkRoot,
    db: &WorkDb,
    manifest: &Manifest,
    area: conversations::Area,
    path: &WorkPath,
) -> Result<WorkPath> {
    verify_create_directory(root, manifest, area, path)?;
    let kind = resolve_writable_directory_kind(manifest, area, path)?;
    let home = area_directory(&manifest.groups, kind)?;
    if matches!(
        root.inspect_entry(&home),
        Err(Error::Io(ref err)) if err.kind() == ErrorKind::NotFound
    ) {
        root.create_dir_all(&home)?;
    }
    root.create_dir(path)?;
    scan_work(root, db, manifest)?;
    Ok(path.clone())
}

pub struct RenamePreview {
    pub doc: Document,
    pub destination: WorkPath,
    pub affected_links: Vec<crate::fs_ops::AffectedLinkFile>,
}

pub fn verify_rename_or_move(
    root: &WorkRoot,
    db: &WorkDb,
    manifest: &Manifest,
    area: conversations::Area,
    path: &WorkPath,
    destination: &WorkPath,
    hash: &str,
) -> Result<RenamePreview> {
    require_area_document(manifest, area, path)?;
    require_area_document(manifest, area, destination)?;
    if path == destination {
        return Err(Error::InvalidPath("目标路径与原路径相同。".into()));
    }
    let doc = verify_base(root, manifest, path, hash)?;
    if doc.read_only {
        return Err(Error::InvalidPath("当前文稿需要先转换为 UTF-8。".into()));
    }
    let (dest_parent, _) = destination
        .as_str()
        .rsplit_once('/')
        .ok_or_else(|| Error::InvalidPath("目标文件必须位于当前分区目录中。".into()))?;
    let dest_parent_wp = WorkPath::new(dest_parent)?;
    if !root.inspect_entry(&dest_parent_wp)?.is_dir {
        return Err(Error::InvalidPath("目标所在目录不存在。".into()));
    }
    if comparison_key(path.as_str()) != comparison_key(destination.as_str()) {
        match root.inspect_entry(destination) {
            Ok(_) => return Err(Error::AlreadyExists),
            Err(Error::Io(err)) if err.kind() == ErrorKind::NotFound => {}
            Err(err) => return Err(err),
        }
    }
    let active_files = list_active_files(db)?;
    let affected_links = find_affected_link_files(root, &active_files, manifest, path);
    Ok(RenamePreview {
        doc,
        destination: destination.clone(),
        affected_links,
    })
}

pub fn rename_or_move_in_area(
    root: &WorkRoot,
    db: &WorkDb,
    manifest: &Manifest,
    area: conversations::Area,
    path: &WorkPath,
    destination: &WorkPath,
    hash: &str,
) -> Result<WorkPath> {
    verify_rename_or_move(root, db, manifest, area, path, destination, hash)?;
    let file_id = ensure_file_indexed(root, db, manifest, path)?;
    let active_files = list_active_files(db)?;
    let mut steps = Vec::new();
    push_rename_steps(&mut steps, path.clone(), destination.clone())?;
    let target = RenamedFileTarget {
        file_id,
        old_path: path.clone(),
        new_path: destination.clone(),
        new_kind: classify_file(destination, &manifest.groups),
        title_override: None,
    };
    append_link_rewrite_steps(&mut steps, root, db, manifest, &active_files, &[target])?;
    execute_op(
        root,
        db,
        OpPlan {
            kind: OpKind::Rename,
            detail: Some(format!("助手重命名/移动：{path} -> {destination}")),
            steps,
        },
    )?;
    scan_work(root, db, manifest)?;
    Ok(destination.clone())
}

pub fn manuscript_destination(
    manifest: &Manifest,
    directory: Option<&WorkPath>,
    name: &str,
) -> Result<WorkPath> {
    if name.contains('/') {
        return Err(Error::InvalidPath("请输入独立的 Markdown 文件名。".into()));
    }
    let home = writing_directory(&manifest.groups, FileKind::Manuscript)?;
    Ok(WorkPath::new(format!(
        "{}/{name}",
        directory.unwrap_or(&home)
    ))?)
}

pub fn verify_create(
    root: &WorkRoot,
    manifest: &Manifest,
    path: &WorkPath,
    content: &str,
) -> Result<()> {
    require_manuscript(manifest, path)?;
    validate_content(content)?;
    let (parent, _) = path
        .as_str()
        .rsplit_once('/')
        .ok_or_else(|| Error::InvalidPath("新文稿必须位于已有的正文目录中。".into()))?;
    if !root.inspect_entry(&WorkPath::new(parent)?)?.is_dir {
        return Err(Error::InvalidPath(
            "新文稿必须位于已有的正文目录中。".into(),
        ));
    }
    match root.inspect_entry(path) {
        Ok(_) => Err(Error::AlreadyExists),
        Err(Error::Io(err)) if err.kind() == ErrorKind::NotFound => Ok(()),
        Err(err) => Err(err),
    }
}

pub fn create_manuscript(
    root: &WorkRoot,
    db: &WorkDb,
    manifest: &Manifest,
    path: &WorkPath,
    content: &str,
) -> Result<WorkPath> {
    verify_create(root, manifest, path, content)?;
    let path = root.create_file(path, content.as_bytes())?;
    ensure_file_indexed(root, db, manifest, &path).map_err(|source| Error::DraftCreated {
        path: path.clone(),
        source: Box::new(source),
    })?;
    Ok(path)
}

pub fn verify_trash(
    root: &WorkRoot,
    manifest: &Manifest,
    area: conversations::Area,
    path: &WorkPath,
    hash: &str,
) -> Result<Document> {
    require_trash_target(manifest, area, path)?;
    let bytes = root.read_recyclable_file(path, MAX_READ_DOCUMENT + 1)?;
    if bytes.len() > MAX_READ_DOCUMENT {
        return Err(Error::InvalidPath("文件过大，请在应用内手动处理。".into()));
    }
    let doc = document_from_bytes(bytes)?;
    if doc.hash != hash {
        return Err(Error::Conflict(
            "文件已变化，请重新读取后生成删除提议。".into(),
        ));
    }
    Ok(doc)
}

fn require_trash_target(
    manifest: &Manifest,
    area: conversations::Area,
    path: &WorkPath,
) -> Result<()> {
    let kind = require_area_document(manifest, area, path)?;
    if kind == FileKind::Guide {
        let home = area_directory(&manifest.groups, kind)?;
        let key = comparison_key(path.as_str());
        let root_guide = comparison_key(&format!("{}/SKILL.md", home.as_str()));
        if key == root_guide
            || zembla_core::skill::SkillBranch::ALL.iter().any(|branch| {
                key == comparison_key(&format!(
                    "{}/{}/SKILL.md",
                    home.as_str(),
                    branch.folder_name()
                ))
            })
        {
            return Err(Error::InvalidPath(
                "不能删除作品总纲或固定分区指南。".into(),
            ));
        }
    }
    Ok(())
}

pub fn trash_document_in_area(
    root: &WorkRoot,
    db: &WorkDb,
    manifest: &Manifest,
    area: conversations::Area,
    path: &WorkPath,
    bytes: Vec<u8>,
) -> Result<()> {
    require_trash_target(manifest, area, path)?;
    execute_op(
        root,
        db,
        OpPlan {
            kind: OpKind::Delete,
            detail: Some(format!("助手移入回收站：{path}")),
            steps: vec![PlannedStep::DeleteFileChecked {
                path: path.clone(),
                bytes,
            }],
        },
    )?;
    scan_work(root, db, manifest)?;
    Ok(())
}

pub fn document_id(
    root: &WorkRoot,
    db: &WorkDb,
    manifest: &Manifest,
    path: &WorkPath,
) -> Result<String> {
    ensure_file_indexed(root, db, manifest, path)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_across_work_but_keeps_manuscript_mutations_scoped() {
        let temp = tempfile::tempdir().unwrap();
        let directory = crate::work::create_work(temp.path(), "正文助手", vec![]).unwrap();
        let root = WorkRoot::new(&directory).unwrap();
        let manifest = serde_json::from_slice::<Manifest>(
            &root.read(&WorkPath::new("zembla.json").unwrap()).unwrap(),
        )
        .unwrap();
        let db = WorkDb::open_in_memory().unwrap();
        let address = manuscript_destination(&manifest, None, "新稿.md").unwrap();
        let out_of_scope = WorkPath::new("大纲/剧情.md").unwrap();
        root.write(&out_of_scope, b"outline").unwrap();
        let outline = read_markdown(&root, &manifest, &out_of_scope).unwrap();
        assert_eq!(outline.text, "outline");
        assert!(require_manuscript(&manifest, &out_of_scope).is_err());
        assert!(verify_create(&root, &manifest, &out_of_scope, "new").is_err());
        assert!(
            verify_trash(
                &root,
                &manifest,
                conversations::Area::Manuscript,
                &out_of_scope,
                &outline.hash
            )
            .is_err()
        );
        assert!(manuscript_destination(&manifest, None, "子文件夹/文稿.md").is_err());

        verify_create(&root, &manifest, &address, "新稿正文").unwrap();
        assert!(root.read(&address).is_err());
        root.write(&address, "用户先创建".as_bytes()).unwrap();
        assert!(matches!(
            create_manuscript(&root, &db, &manifest, &address, "新稿正文"),
            Err(Error::AlreadyExists)
        ));
        assert_eq!(root.read(&address).unwrap(), "用户先创建".as_bytes());

        let second = manuscript_destination(&manifest, None, "新稿二.md").unwrap();
        assert_eq!(
            create_manuscript(&root, &db, &manifest, &second, "新稿正文").unwrap(),
            second
        );
        assert_eq!(root.read(&second).unwrap(), "新稿正文".as_bytes());
        let listed = list_markdown(&db, &manifest, None).unwrap();
        assert_eq!(listed.len(), 3);
        assert!(listed.contains(&out_of_scope.to_string()));
    }

    #[test]
    fn setting_references_prefer_the_category_for_ambiguous_names() {
        let temp = tempfile::tempdir().unwrap();
        let directory = crate::work::create_work(temp.path(), "设定引用", vec![]).unwrap();
        let root = WorkRoot::new(&directory).unwrap();
        let manifest = serde_json::from_slice::<Manifest>(
            &root.read(&WorkPath::new("zembla.json").unwrap()).unwrap(),
        )
        .unwrap();
        let db = WorkDb::open_in_memory().unwrap();
        for (path, text) in [
            (
                "设定/人物/林晚.md",
                "---\ntitle: 林晚\naliases: [译者]\nfields: [places]\n---\n",
            ),
            ("设定/地点/林晚.md", "---\ntitle: 林晚\n---\n"),
            ("设定/旧/林晚.md", "旧设定"),
            ("正文/译者.md", "# 同名正文"),
        ] {
            let path = WorkPath::new(path).unwrap();
            let (parent, _) = path.as_str().rsplit_once('/').unwrap();
            root.create_dir_all(&WorkPath::new(parent).unwrap())
                .unwrap();
            root.write(&path, text.as_bytes()).unwrap();
        }
        scan_work(&root, &db, &manifest).unwrap();
        let path = WorkPath::new("大纲/章节.md").unwrap();
        let text = "---\npov: '[[译者]]'\ncharacters: ['[[林晚]]', '[[人物/林晚|译者]]']\nplaces: ['[[林晚]]', '[[地点/林晚]]', '[[人物/林晚]]', '[[未知]]']\n---\n";
        let refs = entry_references(&root, &db, &manifest, &path, text).unwrap();
        let candidates = |field: &str, target: &str| {
            &refs
                .iter()
                .find(|reference| reference.field == field && reference.target == target)
                .unwrap()
                .candidates
        };
        assert_eq!(
            candidates("pov", "译者"),
            &[WorkPath::new("设定/人物/林晚.md").unwrap()]
        );
        assert_eq!(
            candidates("characters", "林晚"),
            &[WorkPath::new("设定/人物/林晚.md").unwrap()]
        );
        assert_eq!(
            candidates("characters", "人物/林晚"),
            &[WorkPath::new("设定/人物/林晚.md").unwrap()]
        );
        assert_eq!(
            candidates("places", "地点/林晚"),
            &[WorkPath::new("设定/地点/林晚.md").unwrap()]
        );
        assert_eq!(
            candidates("places", "林晚"),
            &[WorkPath::new("设定/地点/林晚.md").unwrap()]
        );
        assert_eq!(
            candidates("places", "人物/林晚"),
            &[WorkPath::new("设定/人物/林晚.md").unwrap()]
        );
        assert!(candidates("places", "未知").is_empty());
    }

    #[test]
    fn rejected_checked_trash_does_not_touch_an_external_replace_or_removal() {
        let temp = tempfile::tempdir().unwrap();
        let directory = crate::work::create_work(temp.path(), "回收", vec![]).unwrap();
        let root = WorkRoot::new(&directory).unwrap();
        let manifest = serde_json::from_slice::<Manifest>(
            &root.read(&WorkPath::new("zembla.json").unwrap()).unwrap(),
        )
        .unwrap();
        let db = WorkDb::open_in_memory().unwrap();
        let source = WorkPath::new("正文/原稿.md").unwrap();
        let renamed = WorkPath::new("正文/外部改名.md").unwrap();
        root.write(&source, b"current").unwrap();
        assert!(
            trash_document_in_area(
                &root,
                &db,
                &manifest,
                conversations::Area::Manuscript,
                &source,
                b"old".to_vec()
            )
            .is_err()
        );
        assert_eq!(root.read(&source).unwrap(), b"current");
        root.rename_direct(&source, &renamed).unwrap();
        assert!(
            trash_document_in_area(
                &root,
                &db,
                &manifest,
                conversations::Area::Manuscript,
                &source,
                b"current".to_vec()
            )
            .is_err()
        );
        assert!(!root.exists_exact_case(&source).unwrap());
        assert_eq!(root.read(&renamed).unwrap(), b"current");
    }

    #[test]
    fn delete_file_rejects_cross_area_fixed_guides_aliases_and_hard_links() {
        use conversations::Area;
        let temp = tempfile::tempdir().unwrap();
        let directory = crate::work::create_work(temp.path(), "删除范围", vec![]).unwrap();
        let root = WorkRoot::new(&directory).unwrap();
        let manifest: Manifest =
            serde_json::from_slice(&root.read(&WorkPath::new("zembla.json").unwrap()).unwrap())
                .unwrap();
        let db = WorkDb::open_in_memory().unwrap();
        let outline = WorkPath::new("大纲/Plan.md").unwrap();
        let bytes = b"discard me";
        root.write(&outline, bytes).unwrap();
        let hash = read_markdown(&root, &manifest, &outline).unwrap().hash;
        assert!(verify_trash(&root, &manifest, Area::Outline, &outline, &hash).is_ok());
        for area in [
            Area::Manuscript,
            Area::Preference,
            Area::Guide,
            Area::Board,
            Area::Entry,
            Area::Material,
        ] {
            assert!(verify_trash(&root, &manifest, area, &outline, &hash).is_err());
        }
        let alias = WorkPath::new("大纲/plan.md").unwrap();
        assert!(verify_trash(&root, &manifest, Area::Outline, &alias, &hash).is_err());
        let fixed = WorkPath::new("指南/大纲/SKILL.md").unwrap();
        root.create_dir_all(&WorkPath::new("指南/大纲").unwrap())
            .unwrap();
        root.write(&fixed, bytes).unwrap();
        assert!(verify_trash(&root, &manifest, Area::Guide, &fixed, &hash).is_err());
        let root_guide = WorkPath::new("指南/SKILL.md").unwrap();
        root.write(&root_guide, bytes).unwrap();
        assert!(verify_trash(&root, &manifest, Area::Guide, &root_guide, &hash).is_err());
        let outside = temp.path().join("outside.txt");
        std::fs::hard_link(directory.join(outline.to_relative_path_buf()), &outside).unwrap();
        // The same revision hash is no longer sufficient: a second hard
        // link appeared after preview and before author confirmation.
        assert!(verify_trash(&root, &manifest, Area::Outline, &outline, &hash).is_err());
        assert!(
            trash_document_in_area(
                &root,
                &db,
                &manifest,
                Area::Outline,
                &outline,
                bytes.to_vec()
            )
            .is_err()
        );
        assert_eq!(root.read(&outline).unwrap(), bytes);
        assert_eq!(std::fs::read(&outside).unwrap(), bytes);
        #[cfg(unix)]
        {
            let link = WorkPath::new("大纲/link.md").unwrap();
            std::os::unix::fs::symlink(&outside, directory.join(link.to_relative_path_buf()))
                .unwrap();
            assert!(verify_trash(&root, &manifest, Area::Outline, &link, &hash).is_err());
        }
        let dir = WorkPath::new("大纲/目录.md").unwrap();
        root.create_dir_all(&dir).unwrap();
        assert!(verify_trash(&root, &manifest, Area::Outline, &dir, &hash).is_err());
        assert!(WorkPath::new("大纲/../外部.md").is_err());
        assert!(WorkPath::new("大纲/.zembla/project.db").is_err());
    }

    #[test]
    fn reads_large_markdown_in_line_ranges_with_full_hash_and_lists_metadata() {
        let temp = tempfile::tempdir().unwrap();
        let directory = crate::work::create_work(temp.path(), "分页测试", vec![]).unwrap();
        let root = WorkRoot::new(&directory).unwrap();
        let manifest = serde_json::from_slice::<Manifest>(
            &root.read(&WorkPath::new("zembla.json").unwrap()).unwrap(),
        )
        .unwrap();
        let db = WorkDb::open_in_memory().unwrap();

        let mut lines = vec![
            "---".to_owned(),
            "title: 长章".to_owned(),
            "status: revising".to_owned(),
            "---".to_owned(),
        ];
        for i in 1..=350 {
            lines.push(format!(
                "第 {i} 行：雨夜钟声回荡在旧巷之间。{}",
                "雨".repeat(80)
            ));
        }
        let body = lines.join("\n");
        let path = WorkPath::new("正文/长章.md").unwrap();
        root.write(&path, body.as_bytes()).unwrap();
        scan_work(&root, &db, &manifest).unwrap();

        let expected_hash = blake3::hash(body.as_bytes()).to_hex().to_string();
        let slice = read_markdown_range(&root, &manifest, &path, Some(340), Some(354)).unwrap();
        assert_eq!(slice.hash, expected_hash);
        assert_eq!(slice.total_lines, 354);
        assert_eq!(slice.start_line, 340);
        assert_eq!(slice.end_line, 354);
        assert!(!slice.truncated);
        assert!(slice.text.contains("第 350 行"));

        let default_slice = read_markdown_range(&root, &manifest, &path, None, None).unwrap();
        assert!(default_slice.truncated);
        assert_eq!(default_slice.start_line, 1);
        assert_eq!(default_slice.hash, expected_hash);

        let (entries, list_trunc) = list_directory(
            &root,
            &db,
            &manifest,
            Some(&WorkPath::new("正文").unwrap()),
            Some("*.md"),
            false,
            None,
        )
        .unwrap();
        assert!(!list_trunc);
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].title.as_deref(), Some("长章"));
        assert_eq!(entries[0].status.as_deref(), Some("revising"));
        assert!(entries[0].word_count.unwrap_or(0) > 1000);
    }

    #[test]
    fn verifies_unique_non_overlapping_patch_edits_and_rejects_ambiguous_ones() {
        let temp = tempfile::tempdir().unwrap();
        let directory = crate::work::create_work(temp.path(), "补丁测试", vec![]).unwrap();
        let root = WorkRoot::new(&directory).unwrap();
        let manifest = serde_json::from_slice::<Manifest>(
            &root.read(&WorkPath::new("zembla.json").unwrap()).unwrap(),
        )
        .unwrap();
        let path = WorkPath::new("正文/第一章.md").unwrap();
        let original = "第一段：雨落下来。\n重复句。\n第二段：灯亮起来。\n重复句。\n";
        root.write(&path, original.as_bytes()).unwrap();
        let doc = read_markdown_full(&root, &manifest, &path).unwrap();

        assert!(
            verify_patch(
                &root,
                &manifest,
                &path,
                &doc.hash,
                &[PatchEdit {
                    old_text: "不存在".into(),
                    new_text: "替换".into(),
                }],
            )
            .is_err()
        );
        assert!(
            verify_patch(
                &root,
                &manifest,
                &path,
                &doc.hash,
                &[PatchEdit {
                    old_text: "重复句。".into(),
                    new_text: "唯一句。".into(),
                }],
            )
            .is_err()
        );
        assert!(
            verify_patch(
                &root,
                &manifest,
                &path,
                &doc.hash,
                &[
                    PatchEdit {
                        old_text: "第一段：雨落下来。".into(),
                        new_text: "第一段：雨停了。".into(),
                    },
                    PatchEdit {
                        old_text: "雨落下来。".into(),
                        new_text: "雨大了。".into(),
                    },
                ],
            )
            .is_err()
        );

        let (_doc, patched) = verify_patch(
            &root,
            &manifest,
            &path,
            &doc.hash,
            &[
                PatchEdit {
                    old_text: "第一段：雨落下来。".into(),
                    new_text: "第一段：暴雨如注。".into(),
                },
                PatchEdit {
                    old_text: "第二段：灯亮起来。".into(),
                    new_text: "第二段：街灯熄灭。".into(),
                },
            ],
        )
        .unwrap();
        assert_eq!(
            patched,
            "第一段：暴雨如注。\n重复句。\n第二段：街灯熄灭。\n重复句。\n"
        );
    }

    #[test]
    fn enforces_area_write_boundaries_and_cascades_wikilinks_on_rename() {
        let temp = tempfile::tempdir().unwrap();
        let directory = crate::work::create_work(temp.path(), "跨区测试", vec![]).unwrap();
        let root = WorkRoot::new(&directory).unwrap();
        let manifest = serde_json::from_slice::<Manifest>(
            &root.read(&WorkPath::new("zembla.json").unwrap()).unwrap(),
        )
        .unwrap();
        let db = WorkDb::open_in_memory().unwrap();

        // 1. Entry 区可创建分类子目录并新建设定卡
        let chars_dir = WorkPath::new("设定/人物").unwrap();
        create_directory_in_area(
            &root,
            &db,
            &manifest,
            conversations::Area::Entry,
            &chars_dir,
        )
        .unwrap();
        let lin = area_destination(
            &manifest,
            conversations::Area::Entry,
            Some(&chars_dir),
            "林晚.md",
        )
        .unwrap();
        create_document_in_area(
            &root,
            &db,
            &manifest,
            conversations::Area::Entry,
            &lin,
            "# 林晚\n旧设定正文\n",
        )
        .unwrap();

        // 2. Entry 区不可新建大纲/正文文件；Preference 区不可新建任何文件
        let bad_ms = WorkPath::new("正文/越权.md").unwrap();
        assert!(
            verify_create_in_area(
                &root,
                &manifest,
                conversations::Area::Entry,
                &bad_ms,
                "越权",
            )
            .is_err()
        );
        assert!(
            area_destination(&manifest, conversations::Area::Preference, None, "设置.md",).is_err()
        );

        // 3. 指南（Guide）只能在指南分区写，Board（工作台）不可修改指南文件
        let guide_dir = WorkPath::new("指南/文风").unwrap();
        assert!(
            create_directory_in_area(
                &root,
                &db,
                &manifest,
                conversations::Area::Board,
                &guide_dir,
            )
            .is_err()
        );
        create_directory_in_area(
            &root,
            &db,
            &manifest,
            conversations::Area::Guide,
            &guide_dir,
        )
        .unwrap();
        let guide_file = area_destination(
            &manifest,
            conversations::Area::Guide,
            Some(&guide_dir),
            "SKILL.md",
        )
        .unwrap();
        create_document_in_area(
            &root,
            &db,
            &manifest,
            conversations::Area::Guide,
            &guide_file,
            "# 文风",
        )
        .unwrap();

        // 4. 在正文引用 [[林晚]] 后重命名设定卡为 设定/人物/林晓.md，验证双链自动级联更新
        let ch1 = WorkPath::new("正文/第1章.md").unwrap();
        create_document_in_area(
            &root,
            &db,
            &manifest,
            conversations::Area::Manuscript,
            &ch1,
            "雨停后，[[林晚]]推开门。\n",
        )
        .unwrap();
        scan_work(&root, &db, &manifest).unwrap();

        let lin_doc = read_markdown_full(&root, &manifest, &lin).unwrap();
        let lin_xiao = WorkPath::new("设定/人物/林晓.md").unwrap();
        let preview = verify_rename_or_move(
            &root,
            &db,
            &manifest,
            conversations::Area::Entry,
            &lin,
            &lin_xiao,
            &lin_doc.hash,
        )
        .unwrap();
        assert_eq!(preview.affected_links.len(), 1);
        assert_eq!(preview.affected_links[0].path, "正文/第1章.md");

        rename_or_move_in_area(
            &root,
            &db,
            &manifest,
            conversations::Area::Entry,
            &lin,
            &lin_xiao,
            &lin_doc.hash,
        )
        .unwrap();
        assert!(!root.exists_exact_case(&lin).unwrap());
        assert!(root.exists_exact_case(&lin_xiao).unwrap());
        let ch1_after = String::from_utf8(root.read(&ch1).unwrap()).unwrap();
        assert_eq!(ch1_after, "雨停后，[[林晓]]推开门。\n");
    }

    #[test]
    fn allows_nested_skill_creation_in_guide_area_and_blocks_file_ancestors() {
        let temp = tempfile::tempdir().unwrap();
        let dir = crate::work::create_work(temp.path(), "指南嵌套", vec![]).unwrap();
        let root = WorkRoot::new(&dir).unwrap();
        let db = WorkDb::open_in_memory().unwrap();
        let manifest = crate::work::read_manifest(&dir).unwrap();

        let nested_skill = WorkPath::new("指南/正文/服装描写/SKILL.md").unwrap();
        verify_create_in_area(
            &root,
            &manifest,
            conversations::Area::Guide,
            &nested_skill,
            "---\nname: 服装描写\n---\n\n注意面料质感。\n",
        )
        .unwrap();
        create_document_in_area(
            &root,
            &db,
            &manifest,
            conversations::Area::Guide,
            &nested_skill,
            "---\nname: 服装描写\n---\n\n注意面料质感。\n",
        )
        .unwrap();
        assert!(root.exists_exact_case(&nested_skill).unwrap());

        let file_blocking = WorkPath::new("指南/占位.md").unwrap();
        create_document_in_area(
            &root,
            &db,
            &manifest,
            conversations::Area::Guide,
            &file_blocking,
            "占位文件",
        )
        .unwrap();
        let blocked_child = WorkPath::new("指南/占位.md/SKILL.md").unwrap();
        assert!(
            verify_create_in_area(
                &root,
                &manifest,
                conversations::Area::Guide,
                &blocked_child,
                "非法子项",
            )
            .is_err()
        );

        let outside = WorkPath::new("正文/越权/SKILL.md").unwrap();
        assert!(
            verify_create_in_area(
                &root,
                &manifest,
                conversations::Area::Guide,
                &outside,
                "越权",
            )
            .is_err()
        );
    }

    #[test]
    fn unified_before_area_manages_both_entries_and_materials() {
        let temp = tempfile::tempdir().unwrap();
        let dir = crate::work::create_work(temp.path(), "Before合并", vec![]).unwrap();
        let root = WorkRoot::new(&dir).unwrap();
        let db = WorkDb::open_in_memory().unwrap();
        let manifest = crate::work::read_manifest(&dir).unwrap();

        let mat_dir = WorkPath::new("资料/历史档案").unwrap();
        create_directory_in_area(&root, &db, &manifest, conversations::Area::Entry, &mat_dir)
            .unwrap();
        let note_wp = area_destination(
            &manifest,
            conversations::Area::Entry,
            Some(&mat_dir),
            "民国街道.md",
        )
        .unwrap();
        create_document_in_area(
            &root,
            &db,
            &manifest,
            conversations::Area::Entry,
            &note_wp,
            "# 民国街道\n资料内容\n",
        )
        .unwrap();
        assert!(root.exists_exact_case(&note_wp).unwrap());
    }

    #[test]
    fn board_area_allows_workbench_files_and_bundles_but_blocks_other_areas() {
        let temp = tempfile::tempdir().unwrap();
        let dir = crate::work::create_work(temp.path(), "工作台测试", vec![]).unwrap();
        let root = WorkRoot::new(&dir).unwrap();
        let db = WorkDb::open_in_memory().unwrap();
        let manifest = crate::work::read_manifest(&dir).unwrap();

        let view_path = area_destination(
            &manifest,
            conversations::Area::Board,
            None,
            "物品流转.forge.json",
        )
        .unwrap();
        let json_body = serde_json::json!({
            "schema": "zembla.forge/v1",
            "title": "物品流转",
            "renderer": "builtin:graph",
            "data": { "nodes": [], "edges": [] }
        })
        .to_string();
        create_document_in_area(
            &root,
            &db,
            &manifest,
            conversations::Area::Board,
            &view_path,
            &json_body,
        )
        .unwrap();
        assert!(readable(&view_path, &manifest));

        let bundle_dir = WorkPath::new("工作台/自定义视图").unwrap();
        create_directory_in_area(
            &root,
            &db,
            &manifest,
            conversations::Area::Board,
            &bundle_dir,
        )
        .unwrap();
        let html_path = area_destination(
            &manifest,
            conversations::Area::Board,
            Some(&bundle_dir),
            "view.html",
        )
        .unwrap();
        create_document_in_area(
            &root,
            &db,
            &manifest,
            conversations::Area::Board,
            &html_path,
            "<!doctype html><html><body>Forge</body></html>",
        )
        .unwrap();
        assert!(readable(&html_path, &manifest));

        let invalid_md = WorkPath::new("工作台/笔记.md").unwrap();
        assert!(require_area_document(&manifest, conversations::Area::Board, &invalid_md).is_err());
        assert!(area_destination(&manifest, conversations::Area::Board, None, "笔记.md").is_err());
        let manuscript_path = WorkPath::new("正文/第01章.md").unwrap();
        assert!(
            require_area_document(&manifest, conversations::Area::Board, &manuscript_path).is_err()
        );
    }
}
