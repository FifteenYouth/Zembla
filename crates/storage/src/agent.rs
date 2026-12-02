//! Harness 的有界文件读取。所有路径由作品清单和 WorkRoot 同时约束。
use crate::{
    Error, Result,
    db::WorkDb,
    encoding::detect_text,
    file_io::{ensure_file_indexed, normalize_to_lf},
    index::list_active_files,
    work_fs::WorkRoot,
};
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
    if next.len() > MAX_DOCUMENT || next.contains('\0') {
        return Err(Error::InvalidPath("建议正文过长或包含无效字符。".into()));
    }
    let current = read_markdown(root, manifest, path)?;
    if current.hash != hash {
        return Err(Error::Conflict("文件已变化，请重新读取后生成建议。".into()));
    }
    if current.read_only {
        return Err(Error::InvalidPath("当前文稿需要先转换为 UTF-8。".into()));
    }
    if current.text == normalize_to_lf(next) {
        return Err(Error::InvalidPath("建议未改变文稿内容。".into()));
    }
    Ok(current)
}

pub fn document_id(
    root: &WorkRoot,
    db: &WorkDb,
    manifest: &Manifest,
    path: &WorkPath,
) -> Result<String> {
    ensure_file_indexed(root, db, manifest, path)
}
