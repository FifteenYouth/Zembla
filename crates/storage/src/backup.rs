//! 独立文件备份。只复制普通文件，清单最后写入，绝不复用或覆盖旧副本。
use crate::{Error, Result, work_fs::WorkRoot};
use std::path::Path;
use zembla_core::path::WorkPath;

pub fn backup_directory(dir: &Path) -> Result<WorkRoot> {
    let parent = WorkRoot::new(dir)?;
    for ancestor in parent.path().ancestors() {
        if ancestor.join("zembla.json").try_exists()? || ancestor.join(".zembla").try_exists()? {
            return Err(Error::InvalidPath(
                "备份目录必须位于所有作品文件夹之外。".into(),
            ));
        }
    }
    Ok(parent)
}

pub fn export_copy(root: &WorkRoot, dir: &Path) -> Result<String> {
    let parent = backup_directory(dir)?;
    if parent.path().starts_with(root.path()) {
        return Err(Error::InvalidPath("不能将作品备份到自身目录。".into()));
    }
    let (mut files, summary) = root.walk_files()?;
    if summary.skipped_invalid_paths != 0 || summary.skipped_links != 0 {
        return Err(Error::InvalidPath(
            "作品中有链接或无法备份的路径，未创建副本。".into(),
        ));
    }
    let index = files
        .iter()
        .position(|f| f.path.as_str() == "zembla.json")
        .ok_or_else(|| Error::InvalidPath("缺少作品清单，未创建副本。".into()))?;
    let manifest = files.swap_remove(index);
    let name = WorkPath::new(format!(
        "Zembla-{}-{}",
        crate::work::current_utc()?.replace(':', "-"),
        ulid::Ulid::generate()
    ))?;
    parent.create_dir(&name)?;
    let dest = WorkRoot::new(&parent.path().join(name.as_str()))?;
    if dest.path().parent() != Some(parent.path()) {
        return Err(Error::InvalidPath("备份目标发生变化。".into()));
    }
    for file in files.into_iter().chain([manifest]) {
        if let Some((folder, _)) = file.path.as_str().rsplit_once('/') {
            dest.create_dir_all(&WorkPath::new(folder)?)?;
        }
        dest.create_file(&file.path, &file.bytes)?;
    }
    Ok(dest.path().to_string_lossy().into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn independent_copies_do_not_overwrite_or_include_private_data() {
        let tmp = tempfile::tempdir().unwrap();
        let out = tempfile::tempdir().unwrap();
        let root = WorkRoot::new(tmp.path()).unwrap();
        root.write(&WorkPath::new("zembla.json").unwrap(), b"{}")
            .unwrap();
        root.create_dir(&WorkPath::new("正文").unwrap()).unwrap();
        let file = WorkPath::new("正文/章.md").unwrap();
        root.write(&file, b"chapter").unwrap();
        std::fs::create_dir(tmp.path().join(".zembla")).unwrap();
        assert!(export_copy(&root, &tmp.path().join("正文")).is_err());
        let first = export_copy(&root, out.path()).unwrap();
        root.write(&file, b"new").unwrap();
        let second = export_copy(&root, out.path()).unwrap();
        assert_ne!(first, second);
        assert_eq!(
            WorkRoot::new(Path::new(&first))
                .unwrap()
                .read(&file)
                .unwrap(),
            b"chapter"
        );
        assert!(!Path::new(&first).join(".zembla").exists());
    }
}
