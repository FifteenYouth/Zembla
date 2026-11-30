//! 作品一级内容目录与其中的平铺文件列表。

use crate::{Result, db::WorkDb, index::list_active_files};
use zembla_core::{
    naming::comparison_key,
    path::WorkPath,
    work::{FileKind, Groups},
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
