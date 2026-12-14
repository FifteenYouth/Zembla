//! Harness 的有界文件读取。所有路径由作品清单和 WorkRoot 同时约束。
use crate::{
    Error, Result,
    db::WorkDb,
    encoding::detect_text,
    file_io::{ensure_file_indexed, normalize_to_lf},
    index::{LinkTargetIndex, Resolution, list_active_files, scan_work},
    op_log::{OpKind, OpPlan, PlannedStep, execute_op},
    work_folders::{validate_target, writing_directory},
    work_fs::WorkRoot,
};
use std::io::ErrorKind;
use zembla_core::{
    path::WorkPath,
    work::{FileKind, Manifest, classify_file},
};

pub mod conversations;
pub mod search;
pub mod shell;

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
    path.to_relative_path_buf()
        .extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("md"))
        && classify_file(path, &manifest.groups) != FileKind::Other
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
    let lines: Vec<&str> = doc.text.split('\n').collect();
    let total_lines = if doc.text.is_empty() {
        0
    } else {
        u32::try_from(lines.len()).unwrap_or(u32::MAX)
    };

    if start_line.is_none() && end_line.is_none() && doc.text.len() <= MAX_DOCUMENT {
        return Ok(DocumentSlice {
            text: doc.text,
            frontmatter_head,
            bytes: doc.bytes,
            hash: doc.hash,
            read_only: doc.read_only,
            total_lines,
            start_line: if total_lines == 0 { 0 } else { 1 },
            end_line: total_lines,
            truncated: false,
        });
    }

    if total_lines == 0 {
        return Ok(DocumentSlice {
            text: String::new(),
            frontmatter_head,
            bytes: doc.bytes,
            hash: doc.hash,
            read_only: doc.read_only,
            total_lines: 0,
            start_line: 0,
            end_line: 0,
            truncated: false,
        });
    }

    let start = start_line.unwrap_or(1).max(1);
    if start > total_lines {
        return Ok(DocumentSlice {
            text: String::new(),
            frontmatter_head,
            bytes: doc.bytes,
            hash: doc.hash,
            read_only: doc.read_only,
            total_lines,
            start_line: start,
            end_line: start.saturating_sub(1),
            truncated: false,
        });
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
    Ok(DocumentSlice {
        text: out,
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
    path: &WorkPath,
    hash: &str,
) -> Result<Document> {
    require_manuscript(manifest, path)?;
    verify_base(root, manifest, path, hash)
}

pub fn trash_manuscript(
    root: &WorkRoot,
    db: &WorkDb,
    manifest: &Manifest,
    path: &WorkPath,
    bytes: Vec<u8>,
) -> Result<()> {
    require_manuscript(manifest, path)?;
    execute_op(
        root,
        db,
        OpPlan {
            kind: OpKind::Delete,
            detail: Some(format!("正文助手移入回收站：{path}")),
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
        assert!(verify_trash(&root, &manifest, &out_of_scope, &outline.hash).is_err());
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
        assert!(trash_manuscript(&root, &db, &manifest, &source, b"old".to_vec()).is_err());
        assert_eq!(root.read(&source).unwrap(), b"current");
        root.rename_direct(&source, &renamed).unwrap();
        assert!(trash_manuscript(&root, &db, &manifest, &source, b"current".to_vec()).is_err());
        assert!(!root.exists_exact_case(&source).unwrap());
        assert_eq!(root.read(&renamed).unwrap(), b"current");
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
}
