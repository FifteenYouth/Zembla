//! 作品内容目录与大纲、正文的普通文件管理。

use crate::{
    Error, Result,
    db::WorkDb,
    file_io::{OpenedFile, open_file},
    index::{list_active_files, scan_work},
    op_log::{OpKind, OpPlan, PlannedStep, execute_op},
    work_fs::{WorkEntry, WorkRoot},
};
use zembla_core::{
    naming::{comparison_key, to_file_stem, validate_display_name},
    path::WorkPath,
    work::{FileKind, Groups, Manifest},
};

pub struct FolderFiles {
    pub kind: FileKind,
    pub directory: String,
    pub files: Vec<WorkPath>,
    pub directories: Vec<WorkPath>,
}

fn content_folders(groups: &Groups) -> [(FileKind, &str); 6] {
    [
        (FileKind::Outline, &groups.outline),
        (FileKind::Manuscript, &groups.manuscript),
        (FileKind::Entry, &groups.entries),
        (FileKind::Material, &groups.materials),
        (FileKind::Guide, &groups.guides),
        (FileKind::Board, &groups.workbench),
    ]
}

fn normalize_directory(directory: &str) -> String {
    directory
        .split(['/', '\\'])
        .filter(|segment| !segment.is_empty())
        .collect::<Vec<_>>()
        .join("/")
}

/// 只供人工浏览分区外文本，不把它们加入任何助手的可写目录。
pub fn list_loose_texts(db: &WorkDb, groups: &Groups) -> Result<Vec<WorkPath>> {
    let roots = content_folders(groups).map(|(_, dir)| comparison_key(&normalize_directory(dir)));
    Ok(list_active_files(db)?
        .into_iter()
        .map(|file| file.path)
        .filter(|path| {
            let key = comparison_key(path.as_str());
            (key.ends_with(".md") || key.ends_with(".txt") || key.ends_with(".markdown"))
                && !key.split('/').any(|part| part.starts_with('.'))
                && !roots.iter().any(|root| is_inside(&key, root))
        })
        .collect())
}

/// 返回作品原路径，包括旧作品子目录中的文件。
pub fn list_folders(root: &WorkRoot, db: &WorkDb, groups: &Groups) -> Result<Vec<FolderFiles>> {
    let hidden = crate::attachment::legacy_uploads(root, db, &groups.materials)?;
    let files = list_active_files(db)?;
    let files: Vec<_> = files
        .into_iter()
        .filter(|file| !hidden.contains(&file.path))
        .map(|file| (comparison_key(file.path.as_str()), file.path))
        .collect();

    content_folders(groups)
        .into_iter()
        .map(|(kind, directory)| {
            let directory = normalize_directory(directory);
            let prefix = format!("{}/", comparison_key(&directory));
            let paths = files
                .iter()
                .filter(|(key, _)| key.starts_with(&prefix))
                .map(|(_, path)| path.clone())
                .collect();
            let directories = if let Ok(path) = WorkPath::new(directory.as_str()) {
                match root.list_directory_entries(&path, false) {
                    Ok(entries) => {
                        let legacy_dir = format!("{directory}/附件");
                        let only_uploads = !hidden.is_empty()
                            && !entries.iter().any(|item| {
                                item.path
                                    .as_str()
                                    .rsplit_once('/')
                                    .is_some_and(|(parent, _)| parent == legacy_dir)
                                    && !hidden.contains(&item.path)
                            });
                        entries
                            .into_iter()
                            .filter(|entry| {
                                entry.is_dir && !(only_uploads && entry.path.as_str() == legacy_dir)
                            })
                            .map(|entry| entry.path)
                            .collect()
                    }
                    Err(Error::Io(error)) if error.kind() == std::io::ErrorKind::NotFound => {
                        Vec::new()
                    }
                    Err(Error::InvalidPath(_)) => Vec::new(),
                    Err(error) => return Err(error),
                }
            } else {
                Vec::new()
            };
            Ok(FolderFiles {
                kind,
                directory,
                files: paths,
                directories,
            })
        })
        .collect()
}

pub(crate) fn writing_directory(groups: &Groups, kind: FileKind) -> Result<WorkPath> {
    let directory = match kind {
        FileKind::Outline => &groups.outline,
        FileKind::Manuscript => &groups.manuscript,
        FileKind::Entry => &groups.entries,
        _ => return Err(Error::InvalidPath("请选择大纲、正文或设定目录。".into())),
    };
    Ok(WorkPath::new(normalize_directory(directory))?)
}

fn is_inside(path: &str, directory: &str) -> bool {
    path.strip_prefix(directory)
        .is_some_and(|suffix| suffix.starts_with('/'))
}

pub(crate) fn validate_target(groups: &Groups, kind: FileKind, target: &WorkPath) -> Result<()> {
    let directory = writing_directory(groups, kind)?;
    let path = comparison_key(target.as_str());
    if !is_inside(&path, &comparison_key(directory.as_str())) {
        return Err(Error::InvalidPath("目标必须在所选的作品分区内。".into()));
    }
    for (other, directory) in content_folders(groups) {
        if other == kind {
            continue;
        }
        let other = comparison_key(&normalize_directory(directory));
        if !other.is_empty()
            && (path == other || is_inside(&path, &other) || is_inside(&other, &path))
        {
            return Err(Error::InvalidPath("目标与其他作品分区重叠。".into()));
        }
    }
    Ok(())
}

fn create_destination(
    root: &WorkRoot,
    groups: &Groups,
    kind: FileKind,
    parent: Option<&WorkPath>,
    name: &str,
) -> Result<WorkPath> {
    let directory = writing_directory(groups, kind)?;
    let destination = WorkPath::new(format!("{}/{name}", parent.unwrap_or(&directory)))?;
    validate_target(groups, kind, &destination)?;
    // 旧导入作品可以缺少一级目录。已有子目录失效时，拒绝悄悄把它重建。
    if parent.is_none() {
        root.create_dir_all(&directory)?;
    }
    Ok(destination)
}

/// 在大纲或正文中创建独立 Markdown 文稿。
pub fn create_draft(
    root: &WorkRoot,
    db: &WorkDb,
    manifest: &Manifest,
    kind: FileKind,
    title: &str,
    parent: Option<&WorkPath>,
) -> Result<OpenedFile> {
    if !matches!(kind, FileKind::Outline | FileKind::Manuscript) {
        return Err(Error::InvalidPath("请选择大纲或正文目录。".into()));
    }
    let title = title.trim();
    let stem = match title
        .len()
        .checked_sub(3)
        .and_then(|idx| title.split_at_checked(idx))
    {
        Some((stem, ext)) if ext.eq_ignore_ascii_case(".md") => stem,
        _ => title,
    };
    validate_display_name(stem)?;
    let name = format!("{}.md", to_file_stem(stem));
    let destination = create_destination(root, &manifest.groups, kind, parent, &name)?;
    let path = root.create_empty_file(&destination)?;
    open_file(root, db, manifest, &path).map_err(|source| Error::DraftCreated {
        path,
        source: Box::new(source),
    })
}

pub fn create_entry(
    root: &WorkRoot,
    db: &WorkDb,
    manifest: &Manifest,
    parent: Option<&WorkPath>,
    content: &str,
) -> Result<OpenedFile> {
    let title = zembla_core::entry::check_card(content)?;
    validate_display_name(&title)?;
    let name = format!("{}.md", to_file_stem(&title));
    let destination = create_destination(root, &manifest.groups, FileKind::Entry, parent, &name)?;
    let path = root.create_file(&destination, content.as_bytes())?;
    open_file(root, db, manifest, &path).map_err(|source| Error::DraftCreated {
        path,
        source: Box::new(source),
    })
}

pub fn list_entry_cards(
    root: &WorkRoot,
    db: &WorkDb,
    groups: &Groups,
    directory: Option<&WorkPath>,
) -> Result<Vec<(WorkPath, zembla_core::entry::EntryMetadata)>> {
    let entry_root = writing_directory(groups, FileKind::Entry)?;
    let directory = directory.unwrap_or(&entry_root);
    if directory != &entry_root {
        validate_target(groups, FileKind::Entry, directory)?;
    }
    let directory_key = comparison_key(directory.as_str());
    Ok(list_active_files(db)?
        .into_iter()
        .filter(|file| {
            file.kind == FileKind::Entry
                && file
                    .path
                    .as_str()
                    .rsplit_once('/')
                    .is_some_and(|(parent, _)| comparison_key(parent) == directory_key)
        })
        .map(|file| {
            let metadata = root
                .read_head(&file.path, 8192)
                .ok()
                .map(|bytes| zembla_core::entry::card_metadata(&String::from_utf8_lossy(&bytes)))
                .unwrap_or_default();
            (file.path, metadata)
        })
        .collect())
}

pub fn create_folder(
    root: &WorkRoot,
    groups: &Groups,
    kind: FileKind,
    title: &str,
    parent: Option<&WorkPath>,
) -> Result<()> {
    validate_display_name(title)?;
    let path = create_destination(root, groups, kind, parent, &to_file_stem(title))?;
    root.create_dir(&path)
}

/// 从磁盘收集删除范围，包含未纳入索引的文件和空文件夹。
pub fn preview_trash(
    root: &WorkRoot,
    groups: &Groups,
    kind: FileKind,
    target: &WorkPath,
) -> Result<Vec<WorkEntry>> {
    validate_target(groups, kind, target)?;
    let entry = root.inspect_entry(target)?;
    let children = if entry.is_dir {
        root.list_directory_entries(target, true)?
    } else {
        Vec::new()
    };
    Ok(std::iter::once(entry).chain(children).collect())
}

pub fn trash_confirmed(
    root: &WorkRoot,
    db: &WorkDb,
    manifest: &Manifest,
    kind: FileKind,
    target: &WorkPath,
    confirmed: &[WorkEntry],
) -> Result<()> {
    let entries = preview_trash(root, &manifest.groups, kind, target)?;
    if entries != confirmed {
        return Err(Error::InvalidPath(
            "文件夹内容已变化，请重新确认删除。".into(),
        ));
    }
    let mut steps = Vec::with_capacity(entries.len());
    // 文件先备份并回收，文件夹按子目录在前的顺序回收。遇到新出现的子项会回滚。
    for entry in entries.iter().filter(|entry| !entry.is_dir) {
        steps.push(PlannedStep::DeleteFile {
            path: entry.path.clone(),
        });
    }
    for entry in entries.into_iter().rev().filter(|entry| entry.is_dir) {
        steps.push(PlannedStep::DeleteEmptyDir { path: entry.path });
    }
    execute_op(
        root,
        db,
        OpPlan {
            kind: OpKind::Delete,
            detail: Some(format!("回收文件区条目：{target}")),
            steps,
        },
    )?;
    scan_work(root, db, manifest)?;
    Ok(())
}
