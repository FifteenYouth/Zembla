//! 作品一级内容目录与其中的平铺文件列表。

use crate::{
    Error, Result,
    db::WorkDb,
    file_io::{OpenedFile, open_file},
    index::list_active_files,
    work_fs::WorkRoot,
};
use zembla_core::{
    naming::{comparison_key, to_file_stem, validate_display_name},
    path::WorkPath,
    work::{FileKind, Groups, Manifest},
};

pub struct FolderFiles {
    pub kind: FileKind,
    pub files: Vec<WorkPath>,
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

/// 返回作品原路径，包括旧作品子目录中的文件。
pub fn list_folders(db: &WorkDb, groups: &Groups) -> Result<Vec<FolderFiles>> {
    let files = list_active_files(db)?;
    let files: Vec<_> = files
        .into_iter()
        .map(|file| (comparison_key(file.path.as_str()), file.path))
        .collect();

    Ok(content_folders(groups)
        .into_iter()
        .map(|(kind, directory)| {
            let prefix = format!("{}/", comparison_key(&normalize_directory(directory)));
            let paths = files
                .iter()
                .filter(|(key, _)| key.starts_with(&prefix))
                .map(|(_, path)| path.clone())
                .collect();
            FolderFiles { kind, files: paths }
        })
        .collect())
}

/// 在选中的内容目录内创建独立 Markdown 文稿。
pub fn create_draft(
    root: &WorkRoot,
    db: &WorkDb,
    manifest: &Manifest,
    kind: FileKind,
    title: &str,
) -> Result<OpenedFile> {
    let directory = content_folders(&manifest.groups)
        .into_iter()
        .find(|(folder_kind, _)| *folder_kind == kind)
        .map(|(_, directory)| directory)
        .ok_or_else(|| Error::InvalidPath("请选择作品内容目录。".into()))?;
    let directory = WorkPath::new(normalize_directory(directory))?;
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
    let destination = WorkPath::new(format!("{directory}/{}.md", to_file_stem(stem)))?;
    root.create_dir_all(&directory)?;
    let path = root.create_empty_file(&destination)?;
    open_file(root, db, manifest, &path).map_err(|source| Error::DraftCreated {
        path,
        source: Box::new(source),
    })
}
