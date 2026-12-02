//! Harness 的有界文件读取。所有路径由作品清单和 WorkRoot 同时约束。
use crate::{
    Error, Result,
    db::WorkDb,
    encoding::detect_text,
    file_io::{ensure_file_indexed, normalize_to_lf},
    index::{list_active_files, scan_work},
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

pub const MAX_DOCUMENT: usize = 96 * 1024;

pub struct Document {
    pub text: String,
    pub bytes: Vec<u8>,
    pub hash: String,
    pub read_only: bool,
}

fn readable(path: &WorkPath, manifest: &Manifest) -> bool {
    path.to_relative_path_buf()
        .extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("md"))
        && classify_file(path, &manifest.groups) != FileKind::Other
}

pub fn list_markdown(
    db: &WorkDb,
    manifest: &Manifest,
    prefix: Option<&WorkPath>,
    manuscript_only: bool,
) -> Result<Vec<String>> {
    let prefix =
        prefix.map(|path| format!("{}/", zembla_core::naming::comparison_key(path.as_str())));
    Ok(list_active_files(db)?
        .into_iter()
        .filter(|item| readable(&item.path, manifest))
        .filter(|item| !manuscript_only || require_manuscript(manifest, &item.path).is_ok())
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
            "正文助手只能操作正文 Markdown 文稿。".into(),
        ));
    }
    validate_target(&manifest.groups, FileKind::Manuscript, path)
}

pub fn read_markdown(root: &WorkRoot, manifest: &Manifest, path: &WorkPath) -> Result<Document> {
    if !readable(path, manifest) {
        return Err(Error::InvalidPath(
            "请选择作品内容目录中的 Markdown 文件。".into(),
        ));
    }
    let bytes = root.read_head(path, MAX_DOCUMENT + 1)?;
    if bytes.len() > MAX_DOCUMENT {
        return Err(Error::InvalidPath(
            "文件超过 Harness 单次读取上限（96 KiB）。".into(),
        ));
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

fn validate_content(content: &str) -> Result<()> {
    if content.len() > MAX_DOCUMENT || content.contains('\0') {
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
    let current = read_markdown(root, manifest, path)?;
    if current.hash != hash {
        return Err(Error::Conflict("文件已变化，请重新读取后生成建议。".into()));
    }
    Ok(current)
}

pub fn verify_edit(
    root: &WorkRoot,
    manifest: &Manifest,
    path: &WorkPath,
    hash: &str,
    next: &str,
) -> Result<Document> {
    if !matches!(
        classify_file(path, &manifest.groups),
        FileKind::Outline | FileKind::Manuscript
    ) {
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
    fn manuscript_scope_and_exclusive_creation_preserve_existing_files() {
        let temp = tempfile::tempdir().unwrap();
        let directory = crate::work::create_work(temp.path(), "正文助手", vec![]).unwrap();
        let root = WorkRoot::new(&directory).unwrap();
        let manifest = serde_json::from_slice::<Manifest>(
            &root.read(&WorkPath::new("zembla.json").unwrap()).unwrap(),
        )
        .unwrap();
        let db = WorkDb::open_in_memory().unwrap();
        let address = manuscript_destination(&manifest, None, "新稿.md").unwrap();
        let out_of_scope = WorkPath::new("大纲/不能访问.md").unwrap();
        root.write(&out_of_scope, b"outline").unwrap();
        assert!(require_manuscript(&manifest, &out_of_scope).is_err());
        assert!(verify_create(&root, &manifest, &out_of_scope, "new").is_err());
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
        let listed = list_markdown(&db, &manifest, None, true).unwrap();
        assert_eq!(listed.len(), 2);
        assert!(!listed.contains(&out_of_scope.to_string()));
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
}
