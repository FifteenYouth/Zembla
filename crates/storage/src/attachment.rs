//! 作品附件导入与图片读取。
//!
//! 附件统一保存在 `.zembla/attachments/`，导入经 [`WorkRoot`]
//! 校验并由存储层原子创建，不引用作品外的原路径。

use crate::{Error, Result, agent::materials::validate_material_path, work_fs::WorkRoot};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use image::{
    DynamicImage, GenericImageView, ImageFormat, ImageReader, Limits, imageops::FilterType,
};
use std::{
    io::{Cursor, Read},
    path::{Path, PathBuf},
};
use zembla_core::{naming::to_file_stem, path::WorkPath, work::Manifest};

const MAX_ATTACHMENT_BYTES: u64 = 20 * 1024 * 1024;
const MAX_IMAGE_EDGE: u32 = 1600;
// 1.5 MB：为 base64 与 data URL 前缀留出空间，保证单张 data URL 不超过 2 MiB。
const MAX_IMAGE_ENCODED_BYTES: usize = 1_500_000;
const PREFIX: &str = ".zembla/attachments/";
const SUPPORTED_LIST: &str = "md / txt / pdf / epub / docx / html / htm / rtf / csv / json / xml / png / jpg / jpeg / webp / gif";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AttachmentKind {
    Image,
    Document,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AttachmentInfo {
    pub path: String,
    pub name: String,
    pub kind: AttachmentKind,
    pub extension: String,
    pub size_bytes: u64,
    pub hash: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RejectedImport {
    pub name: String,
    pub message: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct ImportOutcome {
    pub imported: Vec<AttachmentInfo>,
    pub rejected: Vec<RejectedImport>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ImageData {
    pub data_url: String,
    pub mime: String,
    pub width: u32,
    pub height: u32,
}

pub fn import_attachments(root: &WorkRoot, sources: &[PathBuf]) -> ImportOutcome {
    let mut outcome = ImportOutcome::default();
    for source in sources {
        match import_one(root, source) {
            Ok(info) => outcome.imported.push(info),
            Err(error) => outcome.rejected.push(RejectedImport {
                name: display_name(source),
                message: error.to_string(),
            }),
        }
    }
    outcome
}

/// An old upload may share its folder with author material. Hide only exact
/// user-message references whose file contents still match the recorded hash.
pub fn legacy_uploads(
    root: &WorkRoot,
    db: &crate::db::WorkDb,
    materials: &str,
) -> Result<std::collections::HashSet<WorkPath>> {
    let mut hidden = std::collections::HashSet::new();
    let dir = format!("{}/附件", materials.replace('\\', "/").trim_matches('/'));
    let Ok(folder) = WorkPath::new(&dir) else {
        return Ok(hidden);
    };
    if !root.inspect_entry(&folder).is_ok_and(|entry| entry.is_dir) {
        return Ok(hidden);
    }
    let candidates = db.with_conn(|conn| {
        let mut stmt = conn.prepare(
            "SELECT DISTINCT json_extract(a.value, '$.path'), json_extract(a.value, '$.hash')
          FROM conversation_messages m, json_each(m.payload, '$.attachments') a
          WHERE m.role = 'user' AND json_extract(a.value, '$.kind') IN ('document','image')",
        )?;
        let rows = stmt.query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    })?;
    for (path, hash) in candidates {
        if path.rsplit_once('/').map(|(parent, _)| parent) != Some(dir.as_str()) {
            continue;
        }
        if let Ok(target) = WorkPath::new(path)
            && let Ok(bytes) = root.read_head(&target, MAX_ATTACHMENT_BYTES as usize + 1)
            && bytes.len() <= MAX_ATTACHMENT_BYTES as usize
            && blake3::hash(&bytes).to_hex().as_str() == hash
        {
            hidden.insert(target);
        }
    }
    Ok(hidden)
}

fn display_name(source: &Path) -> String {
    source
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_else(|| source.to_string_lossy().into_owned())
}

/// Ordinary WorkPath must continue to reject the entire private directory.
/// Only flat, supported attachment names pass this narrower boundary.
pub(crate) fn private_name(path: &str) -> Option<WorkPath> {
    let name = path.strip_prefix(PREFIX)?;
    if name.contains('/') || attachment_type(name).is_err() {
        return None;
    }
    WorkPath::new(name).ok()
}

pub(crate) fn read_reference(
    root: &WorkRoot,
    manifest: &Manifest,
    path: &str,
) -> Result<(WorkPath, Vec<u8>)> {
    if let Some(name) = private_name(path) {
        let bytes = root.with_attachments(false, |dir| {
            dir.read_head(&name, MAX_ATTACHMENT_BYTES as usize + 1)
        })?;
        return Ok((name, bytes));
    }
    let target = WorkPath::new(path)?;
    validate_material_path(manifest, &target)?;
    let bytes = root.read_head(&target, MAX_ATTACHMENT_BYTES as usize + 1)?;
    Ok((target, bytes))
}

pub fn read_image_data(root: &WorkRoot, manifest: &Manifest, path: &str) -> Result<ImageData> {
    let extension = extension_of(path);
    if kind_for_extension(&extension) != Some(AttachmentKind::Image) {
        return Err(Error::Attachment(format!(
            "「{}」不是支持的图片文件。",
            path
        )));
    }
    let (_, bytes) = read_reference(root, manifest, path)?;
    if bytes.is_empty() {
        return Err(Error::Attachment("图片文件内容为空。".into()));
    }
    if bytes.len() as u64 > MAX_ATTACHMENT_BYTES {
        return Err(Error::Attachment("图片文件超过 20 MB 上限。".into()));
    }
    let format = image::guess_format(&bytes)
        .map_err(|_| Error::Attachment(format!("「{}」的内容不是有效图片。", path)))?;
    if !extension_matches_format(&extension, format) {
        return Err(Error::Attachment(format!(
            "「{}」的内容与扩展名不一致。",
            path
        )));
    }
    let decoded = decode_image(&bytes, format)
        .map_err(|_| Error::Attachment(format!("无法解码图片「{}」。", path)))?;
    let (width, height) = decoded.dimensions();
    if matches!(format, ImageFormat::Png | ImageFormat::Jpeg)
        && bytes.len() <= MAX_IMAGE_ENCODED_BYTES
        && width <= MAX_IMAGE_EDGE
        && height <= MAX_IMAGE_EDGE
    {
        let mime = format_mime(format);
        return Ok(ImageData {
            data_url: data_url(mime, &bytes),
            mime: mime.to_owned(),
            width,
            height,
        });
    }
    let (encoded, encoded_mime, out_width, out_height) = encode_within_budget(decoded)?;
    Ok(ImageData {
        data_url: data_url(encoded_mime, &encoded),
        mime: encoded_mime.to_owned(),
        width: out_width,
        height: out_height,
    })
}

fn extension_of(path: &str) -> String {
    let name = path.rsplit('/').next().unwrap_or(path);
    match name.rsplit_once('.') {
        Some((_, ext)) if !ext.is_empty() => ext.to_ascii_lowercase(),
        _ => String::new(),
    }
}

fn kind_for_extension(extension: &str) -> Option<AttachmentKind> {
    match extension {
        "md" | "txt" | "pdf" | "epub" | "docx" | "html" | "htm" | "rtf" | "csv" | "json"
        | "xml" => Some(AttachmentKind::Document),
        "png" | "jpg" | "jpeg" | "webp" | "gif" => Some(AttachmentKind::Image),
        _ => None,
    }
}

fn import_one(root: &WorkRoot, source: &Path) -> Result<AttachmentInfo> {
    let file_name = source
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .ok_or_else(|| Error::Attachment("无法识别源文件名，无法导入。".into()))?;
    attachment_type(&file_name)?;
    let mut file = std::fs::File::open(source)
        .map_err(|error| Error::Attachment(format!("无法读取「{file_name}」：{error}")))?;
    let metadata = file
        .metadata()
        .map_err(|error| Error::Attachment(format!("无法读取「{file_name}」：{error}")))?;
    if !metadata.is_file() {
        return Err(Error::Attachment(format!(
            "「{file_name}」不是普通文件，无法导入。"
        )));
    }
    if metadata.len() > MAX_ATTACHMENT_BYTES {
        return Err(Error::Attachment(format!(
            "「{file_name}」超过 20 MB 上限，无法导入。"
        )));
    }
    let mut bytes = Vec::new();
    file.by_ref()
        .take(MAX_ATTACHMENT_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|error| Error::Attachment(format!("无法读取「{file_name}」：{error}")))?;
    if bytes.len() as u64 > MAX_ATTACHMENT_BYTES {
        return Err(Error::Attachment(format!(
            "「{file_name}」超过 20 MB 上限，无法导入。"
        )));
    }
    save_attachment(root, &file_name, &bytes)
}

pub fn paste_attachment(root: &WorkRoot, name: &str, encoded: &str) -> Result<AttachmentInfo> {
    if name.len() > 1024 || name.contains(['/', '\\', '\0']) {
        return Err(Error::Attachment("剪贴板文件名无效。".into()));
    }
    attachment_type(name)?;
    if encoded.len() > (MAX_ATTACHMENT_BYTES as usize).div_ceil(3) * 4 {
        return Err(Error::Attachment("附件超过 20 MiB 上限。".into()));
    }
    let bytes = STANDARD
        .decode(encoded)
        .map_err(|_| Error::Attachment("剪贴板文件数据无效。".into()))?;
    if bytes.len() as u64 > MAX_ATTACHMENT_BYTES {
        return Err(Error::Attachment("附件超过 20 MiB 上限。".into()));
    }
    save_attachment(root, name, &bytes)
}

fn attachment_type(file_name: &str) -> Result<(&str, String, AttachmentKind)> {
    let (raw_stem, raw_ext) = match file_name.rsplit_once('.') {
        Some((stem, ext)) if !stem.is_empty() && !ext.is_empty() => (stem, ext),
        _ => {
            return Err(Error::Attachment(format!(
                "不支持的文件类型「{file_name}」。支持：{SUPPORTED_LIST}。"
            )));
        }
    };
    let extension = raw_ext.to_ascii_lowercase();
    let kind = kind_for_extension(&extension).ok_or_else(|| {
        Error::Attachment(format!(
            "不支持的文件类型「.{extension}」。支持：{SUPPORTED_LIST}。"
        ))
    })?;
    Ok((raw_stem, extension, kind))
}

fn save_attachment(root: &WorkRoot, file_name: &str, bytes: &[u8]) -> Result<AttachmentInfo> {
    let (raw_stem, extension, kind) = attachment_type(file_name)?;
    validate_content(&extension, bytes, file_name)?;
    let sanitized_raw = to_file_stem(raw_stem);
    let sanitized: String = sanitized_raw.chars().take(80).collect();
    let sanitized = sanitized.trim_end_matches(['.', ' ']).to_owned();
    if sanitized.is_empty() {
        return Err(Error::Attachment(format!(
            "「{file_name}」的文件名无效，无法导入。"
        )));
    }
    for index in 1..=999u32 {
        let name = if index == 1 {
            format!("{sanitized}.{extension}")
        } else {
            format!("{sanitized} ({index}).{extension}")
        };
        let target = WorkPath::new(name.as_str())
            .map_err(|error| Error::Attachment(format!("附件路径无效：{error}")))?;
        match root.with_attachments(true, |dir| dir.create_file(&target, bytes)) {
            Ok(path) => {
                return Ok(AttachmentInfo {
                    path: format!("{PREFIX}{path}"),
                    name,
                    kind,
                    extension,
                    size_bytes: bytes.len() as u64,
                    hash: blake3::hash(bytes).to_hex().to_string(),
                });
            }
            Err(Error::AlreadyExists) => continue,
            Err(error) => return Err(error),
        }
    }
    Err(Error::Attachment(format!(
        "同名附件过多，无法导入「{file_name}」。"
    )))
}

fn validate_content(extension: &str, bytes: &[u8], file_name: &str) -> Result<()> {
    if bytes.is_empty() {
        return Err(Error::Attachment(format!(
            "「{file_name}」内容为空，无法导入。"
        )));
    }
    match extension {
        "pdf" => {
            if !bytes.starts_with(b"%PDF-") {
                return Err(Error::Attachment(format!(
                    "「{file_name}」的内容不是有效的 PDF 文档。"
                )));
            }
        }
        "docx" => {
            if !is_zip(bytes) || !zip_contains_entry(bytes, "word/document.xml") {
                return Err(Error::Attachment(format!(
                    "「{file_name}」的内容不是有效的 DOCX 文档或压缩包结构损坏。"
                )));
            }
        }
        "epub" => {
            if !is_zip(bytes) || !zip_contains_entry(bytes, "META-INF/container.xml") {
                return Err(Error::Attachment(format!(
                    "「{file_name}」的内容不是有效的 EPUB 电子书或压缩包结构损坏。"
                )));
            }
        }
        "png" | "jpg" | "jpeg" | "webp" | "gif" => {
            let format = image::guess_format(bytes)
                .map_err(|_| Error::Attachment(format!("「{file_name}」的内容不是有效图片。")))?;
            if !extension_matches_format(extension, format) {
                return Err(Error::Attachment(format!(
                    "「{file_name}」的内容与扩展名不一致。"
                )));
            }
            decode_image(bytes, format).map_err(|_| {
                Error::Attachment(format!("「{file_name}」的图片内容已损坏，无法导入。"))
            })?;
        }
        "md" | "txt" | "csv" | "json" | "xml" | "html" | "htm" | "rtf" => {
            if crate::encoding::detect_text(bytes).text.is_none() {
                return Err(Error::Attachment(format!(
                    "「{file_name}」的内容不是可识别的文本。"
                )));
            }
        }
        _ => {
            return Err(Error::Attachment(format!(
                "不支持的文件类型「.{extension}」。支持：{SUPPORTED_LIST}。"
            )));
        }
    }
    Ok(())
}

fn is_zip(bytes: &[u8]) -> bool {
    bytes.starts_with(&[0x50, 0x4b, 0x03, 0x04])
}

fn zip_contains_entry(zip_bytes: &[u8], target: &str) -> bool {
    let Some(eocd) = find_eocd(zip_bytes) else {
        return false;
    };
    let Some(total_entries) = read_u16_le(zip_bytes, eocd + 10) else {
        return false;
    };
    let Some(cd_offset) = read_u32_le(zip_bytes, eocd + 16) else {
        return false;
    };
    let mut cursor = cd_offset as usize;
    for _ in 0..total_entries {
        if zip_bytes.get(cursor..cursor + 4) != Some(&[0x50, 0x4b, 0x01, 0x02]) {
            return false;
        }
        let Some(name_len) = read_u16_le(zip_bytes, cursor + 28) else {
            return false;
        };
        let Some(extra_len) = read_u16_le(zip_bytes, cursor + 30) else {
            return false;
        };
        let Some(comment_len) = read_u16_le(zip_bytes, cursor + 32) else {
            return false;
        };
        let name_start = cursor + 46;
        let Some(name_bytes) = zip_bytes.get(name_start..name_start + name_len as usize) else {
            return false;
        };
        if name_bytes == target.as_bytes() {
            return true;
        }
        cursor = name_start + name_len as usize + extra_len as usize + comment_len as usize;
    }
    false
}

fn find_eocd(zip_bytes: &[u8]) -> Option<usize> {
    let start = zip_bytes.len().saturating_sub(65_536 + 22);
    let end = zip_bytes.len().checked_sub(22)?;
    (start..=end)
        .rev()
        .find(|&pos| zip_bytes.get(pos..pos + 4) == Some(&[0x50, 0x4b, 0x05, 0x06]))
}

fn read_u16_le(slice: &[u8], offset: usize) -> Option<u16> {
    let bytes = slice.get(offset..offset + 2)?;
    Some(u16::from_le_bytes([bytes[0], bytes[1]]))
}

fn read_u32_le(slice: &[u8], offset: usize) -> Option<u32> {
    let bytes = slice.get(offset..offset + 4)?;
    Some(u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]))
}

fn decode_image(bytes: &[u8], format: ImageFormat) -> Result<DynamicImage> {
    let mut reader = ImageReader::new(Cursor::new(bytes));
    reader.set_format(format);
    let mut limits = Limits::no_limits();
    limits.max_image_width = Some(8_192);
    limits.max_image_height = Some(8_192);
    limits.max_alloc = Some(256 * 1024 * 1024);
    reader.limits(limits);
    reader
        .decode()
        .map_err(|_| Error::Attachment("图片内容已损坏或尺寸过大，无法读取。".into()))
}

fn extension_matches_format(extension: &str, format: ImageFormat) -> bool {
    match extension {
        "png" => format == ImageFormat::Png,
        "jpg" | "jpeg" => format == ImageFormat::Jpeg,
        "webp" => format == ImageFormat::WebP,
        "gif" => format == ImageFormat::Gif,
        _ => false,
    }
}

fn format_mime(format: ImageFormat) -> &'static str {
    match format {
        ImageFormat::Png => "image/png",
        ImageFormat::Jpeg => "image/jpeg",
        ImageFormat::WebP => "image/webp",
        ImageFormat::Gif => "image/gif",
        _ => "application/octet-stream",
    }
}

fn data_url(mime: &str, bytes: &[u8]) -> String {
    format!("data:{mime};base64,{}", STANDARD.encode(bytes))
}

fn encode_within_budget(decoded: DynamicImage) -> Result<(Vec<u8>, &'static str, u32, u32)> {
    let has_alpha = decoded.color().has_alpha();
    let mut current = if has_alpha {
        DynamicImage::ImageRgba8(decoded.to_rgba8())
    } else {
        DynamicImage::ImageRgb8(decoded.to_rgb8())
    };
    let (width, height) = current.dimensions();
    if width > MAX_IMAGE_EDGE || height > MAX_IMAGE_EDGE {
        current = current.resize(MAX_IMAGE_EDGE, MAX_IMAGE_EDGE, FilterType::Lanczos3);
    }
    loop {
        let (width, height) = current.dimensions();
        let mut cursor = Cursor::new(Vec::new());
        let format = if has_alpha {
            ImageFormat::Png
        } else {
            ImageFormat::Jpeg
        };
        current
            .write_to(&mut cursor, format)
            .map_err(|error| Error::Attachment(format!("无法压缩图片：{error}")))?;
        let bytes = cursor.into_inner();
        if bytes.len() <= MAX_IMAGE_ENCODED_BYTES {
            let mime = if has_alpha { "image/png" } else { "image/jpeg" };
            return Ok((bytes, mime, width, height));
        }
        if width <= 128 && height <= 128 {
            return Err(Error::Attachment(
                "图片压缩后仍超过模型请求上限，请换一张更小的图片。".into(),
            ));
        }
        let next_width = (width * 4 / 5).max(1);
        let next_height = (height * 4 / 5).max(1);
        current = current.resize(next_width, next_height, FilterType::Lanczos3);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::engine::general_purpose::STANDARD;
    use std::fs;
    use zembla_core::work::Manifest;

    fn setup_work() -> (tempfile::TempDir, WorkRoot, Manifest) {
        let tmp = tempfile::tempdir().unwrap();
        let dir = crate::work::create_work(tmp.path(), "附件测试", vec![]).unwrap();
        let root = WorkRoot::new(&dir).unwrap();
        let manifest: Manifest =
            serde_json::from_slice(&root.read(&WorkPath::new("zembla.json").unwrap()).unwrap())
                .unwrap();
        (tmp, root, manifest)
    }

    fn build_zip(entries: &[(&str, &[u8])]) -> Vec<u8> {
        let mut out = Vec::new();
        let mut offsets = Vec::new();
        for (name, payload) in entries {
            offsets.push(out.len() as u32);
            out.extend_from_slice(&[0x50, 0x4b, 0x03, 0x04]);
            out.extend_from_slice(&20u16.to_le_bytes());
            out.extend_from_slice(&0u16.to_le_bytes());
            out.extend_from_slice(&0u16.to_le_bytes());
            out.extend_from_slice(&0u16.to_le_bytes());
            out.extend_from_slice(&0u16.to_le_bytes());
            out.extend_from_slice(&0u32.to_le_bytes());
            out.extend_from_slice(&(payload.len() as u32).to_le_bytes());
            out.extend_from_slice(&(payload.len() as u32).to_le_bytes());
            out.extend_from_slice(&(name.len() as u16).to_le_bytes());
            out.extend_from_slice(&0u16.to_le_bytes());
            out.extend_from_slice(name.as_bytes());
            out.extend_from_slice(payload);
        }
        let cd_offset = out.len() as u32;
        for (index, (name, payload)) in entries.iter().enumerate() {
            out.extend_from_slice(&[0x50, 0x4b, 0x01, 0x02]);
            out.extend_from_slice(&20u16.to_le_bytes());
            out.extend_from_slice(&20u16.to_le_bytes());
            out.extend_from_slice(&0u16.to_le_bytes());
            out.extend_from_slice(&0u16.to_le_bytes());
            out.extend_from_slice(&0u16.to_le_bytes());
            out.extend_from_slice(&0u16.to_le_bytes());
            out.extend_from_slice(&0u32.to_le_bytes());
            out.extend_from_slice(&(payload.len() as u32).to_le_bytes());
            out.extend_from_slice(&(payload.len() as u32).to_le_bytes());
            out.extend_from_slice(&(name.len() as u16).to_le_bytes());
            out.extend_from_slice(&0u16.to_le_bytes());
            out.extend_from_slice(&0u16.to_le_bytes());
            out.extend_from_slice(&0u16.to_le_bytes());
            out.extend_from_slice(&0u16.to_le_bytes());
            out.extend_from_slice(&0u32.to_le_bytes());
            out.extend_from_slice(&offsets[index].to_le_bytes());
            out.extend_from_slice(name.as_bytes());
        }
        let cd_size = (out.len() as u32) - cd_offset;
        out.extend_from_slice(&[0x50, 0x4b, 0x05, 0x06]);
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&(entries.len() as u16).to_le_bytes());
        out.extend_from_slice(&(entries.len() as u16).to_le_bytes());
        out.extend_from_slice(&cd_size.to_le_bytes());
        out.extend_from_slice(&cd_offset.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out
    }

    #[test]
    fn imports_supported_documents_and_images_into_attachment_folder() {
        let (_work_tmp, root, manifest) = setup_work();
        let src = tempfile::tempdir().unwrap();
        let files: Vec<(&str, Vec<u8>)> = vec![
            ("笔记.md", "# 笔记\n正文".as_bytes().to_vec()),
            ("资料.txt", "第一行\n第二行".as_bytes().to_vec()),
            ("文献.pdf", b"%PDF-1.4\n%%EOF\n".to_vec()),
            (
                "书.epub",
                build_zip(&[("META-INF/container.xml", b"<container/>")]),
            ),
            (
                "文档.docx",
                build_zip(&[("word/document.xml", b"<w:document/>")]),
            ),
            ("网页.html", b"<html><body>Arch</body></html>".to_vec()),
            ("网页.htm", b"<html><body>Arch</body></html>".to_vec()),
            ("笔记.rtf", b"{\\rtf1 Hello}".to_vec()),
            ("表格.csv", b"a,b\n1,2\n".to_vec()),
            ("数据.json", b"{\"a\":1}".to_vec()),
            ("结构.xml", b"<root>ok</root>".to_vec()),
        ];
        let mut paths = Vec::new();
        for (name, bytes) in &files {
            let p = src.path().join(name);
            fs::write(&p, bytes).unwrap();
            paths.push(p);
        }
        let png_path = src.path().join("小图.png");
        image::RgbaImage::from_pixel(8, 8, image::Rgba([1, 2, 3, 255]))
            .save(&png_path)
            .unwrap();
        paths.push(png_path);
        let jpg_path = src.path().join("照片.jpg");
        image::RgbImage::from_pixel(16, 16, image::Rgb([10, 20, 30]))
            .save(&jpg_path)
            .unwrap();
        paths.push(jpg_path);
        let jpeg_path = src.path().join("照片.jpeg");
        image::RgbImage::from_pixel(16, 16, image::Rgb([10, 20, 30]))
            .save(&jpeg_path)
            .unwrap();
        paths.push(jpeg_path);
        let gif_path = src.path().join("动图.gif");
        fs::write(
            &gif_path,
            STANDARD
                .decode("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7")
                .unwrap(),
        )
        .unwrap();
        paths.push(gif_path);
        let webp_path = src.path().join("网络图.webp");
        let mut webp_bytes = Vec::new();
        let rgba = image::RgbaImage::from_pixel(8, 8, image::Rgba([20, 40, 60, 255]));
        image::codecs::webp::WebPEncoder::new_lossless(&mut webp_bytes)
            .encode(rgba.as_raw(), 8, 8, image::ExtendedColorType::Rgba8)
            .unwrap();
        fs::write(&webp_path, &webp_bytes).unwrap();
        paths.push(webp_path);

        let outcome = import_attachments(&root, &paths);
        assert!(outcome.rejected.is_empty(), "{:?}", outcome.rejected);
        assert_eq!(outcome.imported.len(), 16);
        for (info, (name, bytes)) in outcome.imported.iter().zip(files.iter()) {
            assert_eq!(info.name, *name);
            assert_eq!(info.kind, AttachmentKind::Document);
            assert_eq!(info.path.as_str(), format!("{PREFIX}{}", info.name));
            assert_eq!(
                read_reference(&root, &manifest, &info.path).unwrap().1,
                *bytes
            );
            assert_eq!(info.size_bytes as usize, bytes.len());
            assert_eq!(info.hash, blake3::hash(bytes).to_hex().to_string());
        }
        let image_names: Vec<_> = outcome
            .imported
            .iter()
            .filter(|item| item.kind == AttachmentKind::Image)
            .map(|item| item.name.as_str())
            .collect();
        assert_eq!(
            image_names,
            vec![
                "小图.png",
                "照片.jpg",
                "照片.jpeg",
                "动图.gif",
                "网络图.webp"
            ]
        );
    }

    #[test]
    fn rejects_unsupported_oversized_and_disguised_files_without_writing() {
        let (_work_tmp, root, _manifest) = setup_work();
        let src = tempfile::tempdir().unwrap();
        let zip = src.path().join("归档.zip");
        fs::write(&zip, b"PK\x03\x04").unwrap();
        let fake_pdf = src.path().join("伪装.pdf");
        fs::write(&fake_pdf, b"not a pdf").unwrap();
        let fake_png = src.path().join("伪装.png");
        fs::write(&fake_png, b"not an image").unwrap();
        let fake_docx = src.path().join("伪装.docx");
        fs::write(&fake_docx, b"PK\x03\x04word/document.xml").unwrap();
        let fake_epub = src.path().join("伪装.epub");
        fs::write(&fake_epub, b"PK\x03\x04META-INF/container.xml").unwrap();
        let broken_png = src.path().join("损坏.png");
        fs::write(&broken_png, b"\x89PNG\r\n\x1a\n\x00\x00\x00\x0dbroken").unwrap();
        let big = src.path().join("超大.txt");
        let big_file = fs::File::create(&big).unwrap();
        big_file.set_len(MAX_ATTACHMENT_BYTES + 1).unwrap();
        drop(big_file);
        let empty = src.path().join("空.md");
        fs::write(&empty, b"").unwrap();
        let good = src.path().join("正常.md");
        fs::write(&good, b"# ok").unwrap();

        let outcome = import_attachments(
            &root,
            &[
                zip, fake_pdf, fake_png, fake_docx, fake_epub, broken_png, big, empty, good,
            ],
        );
        assert_eq!(outcome.imported.len(), 1);
        assert_eq!(outcome.imported[0].name, "正常.md");
        assert_eq!(outcome.rejected.len(), 8);
        let messages: Vec<_> = outcome
            .rejected
            .iter()
            .map(|item| item.name.as_str())
            .collect();
        assert_eq!(
            messages,
            vec![
                "归档.zip",
                "伪装.pdf",
                "伪装.png",
                "伪装.docx",
                "伪装.epub",
                "损坏.png",
                "超大.txt",
                "空.md"
            ]
        );
        assert!(outcome.rejected.iter().all(|item| !item.message.is_empty()));
        assert_eq!(outcome.imported.len(), 1);
        assert_eq!(outcome.imported[0].path, ".zembla/attachments/正常.md");
        assert!(!root.path().join("资料/附件").exists());
    }

    #[test]
    fn renames_conflicts_and_sanitizes_windows_reserved_names() {
        let (_work_tmp, root, manifest) = setup_work();
        let a = tempfile::tempdir().unwrap();
        let b = tempfile::tempdir().unwrap();
        let first = a.path().join("同名.txt");
        let second = b.path().join("同名.txt");
        fs::write(&first, b"first").unwrap();
        fs::write(&second, b"second").unwrap();
        let reserved = a.path().join("CON.txt");
        fs::write(&reserved, b"reserved").unwrap();

        let outcome = import_attachments(&root, &[first, second, reserved]);
        assert!(outcome.rejected.is_empty(), "{:?}", outcome.rejected);
        assert_eq!(outcome.imported[0].name, "同名.txt");
        assert_eq!(outcome.imported[1].name, "同名 (2).txt");
        assert_eq!(outcome.imported[2].name, "CON_.txt");
        assert_eq!(
            read_reference(&root, &manifest, &outcome.imported[0].path)
                .unwrap()
                .1,
            b"first"
        );
        assert_eq!(
            read_reference(&root, &manifest, &outcome.imported[1].path)
                .unwrap()
                .1,
            b"second"
        );
    }

    #[test]
    fn independent_of_custom_materials_group() {
        let (_work_tmp, root, mut manifest) = setup_work();
        manifest.groups.materials = "Refs".into();
        let src = tempfile::tempdir().unwrap();
        let p = src.path().join("草稿.md");
        fs::write(&p, b"# draft").unwrap();
        let outcome = import_attachments(&root, &[p]);
        assert!(outcome.rejected.is_empty(), "{:?}", outcome.rejected);
        assert_eq!(
            outcome.imported[0].path.as_str(),
            ".zembla/attachments/草稿.md"
        );
        assert!(read_reference(&root, &manifest, &outcome.imported[0].path).is_ok());
    }

    #[test]
    fn image_data_url_keeps_small_images_and_scales_large_images() {
        let (_work_tmp, root, manifest) = setup_work();
        let src = tempfile::tempdir().unwrap();
        let small = src.path().join("小图.png");
        image::RgbaImage::from_pixel(8, 8, image::Rgba([1, 2, 3, 255]))
            .save(&small)
            .unwrap();
        let wide = src.path().join("宽图.jpg");
        image::RgbImage::from_pixel(2000, 100, image::Rgb([10, 20, 30]))
            .save(&wide)
            .unwrap();
        let alpha = src.path().join("透明.png");
        image::RgbaImage::from_pixel(1700, 1700, image::Rgba([200, 120, 40, 128]))
            .save(&alpha)
            .unwrap();
        let outcome = import_attachments(&root, &[small, wide, alpha]);
        assert!(outcome.rejected.is_empty(), "{:?}", outcome.rejected);
        let by_name = |name: &str| {
            outcome
                .imported
                .iter()
                .find(|item| item.name == name)
                .unwrap()
                .path
                .clone()
        };

        let small_data = read_image_data(&root, &manifest, &by_name("小图.png")).unwrap();
        assert_eq!(small_data.mime, "image/png");
        assert_eq!((small_data.width, small_data.height), (8, 8));
        assert!(small_data.data_url.starts_with("data:image/png;base64,"));

        let wide_data = read_image_data(&root, &manifest, &by_name("宽图.jpg")).unwrap();
        assert_eq!(wide_data.mime, "image/jpeg");
        assert_eq!(wide_data.width, 1600);
        assert_eq!(wide_data.height, 80);
        let encoded = wide_data.data_url.split_once(',').unwrap().1;
        let decoded = STANDARD.decode(encoded).unwrap();
        assert!(decoded.len() <= MAX_IMAGE_ENCODED_BYTES);
        assert_eq!(decoded[0], 0xff);
        assert_eq!(decoded[1], 0xd8);

        let alpha_data = read_image_data(&root, &manifest, &by_name("透明.png")).unwrap();
        assert_eq!(alpha_data.mime, "image/png");
        assert!(alpha_data.width <= MAX_IMAGE_EDGE && alpha_data.height <= MAX_IMAGE_EDGE);
        let encoded = alpha_data.data_url.split_once(',').unwrap().1;
        let decoded = STANDARD.decode(encoded).unwrap();
        let img = image::load_from_memory(&decoded).unwrap();
        assert!(img.color().has_alpha());
    }

    #[test]
    fn image_data_reencodes_webp_gif_and_large_png_within_budget() {
        let (_work_tmp, root, manifest) = setup_work();
        let src = tempfile::tempdir().unwrap();
        let gif_path = src.path().join("小动图.gif");
        fs::write(
            &gif_path,
            STANDARD
                .decode("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7")
                .unwrap(),
        )
        .unwrap();
        let webp_path = src.path().join("小网络图.webp");
        let rgb = image::RgbImage::from_pixel(8, 8, image::Rgb([20, 40, 60]));
        let mut webp_bytes = Vec::new();
        image::codecs::webp::WebPEncoder::new_lossless(&mut webp_bytes)
            .encode(rgb.as_raw(), 8, 8, image::ExtendedColorType::Rgb8)
            .unwrap();
        fs::write(&webp_path, &webp_bytes).unwrap();
        let big_flat_path = src.path().join("噪点大图.png");
        let mut noise = image::RgbImage::new(1200, 1200);
        let mut seed: u32 = 12345;
        for pixel in noise.pixels_mut() {
            seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            *pixel = image::Rgb([(seed >> 16) as u8, (seed >> 8) as u8, seed as u8]);
        }
        noise.save(&big_flat_path).unwrap();
        assert!(fs::metadata(&big_flat_path).unwrap().len() as usize > MAX_IMAGE_ENCODED_BYTES);

        let outcome = import_attachments(&root, &[gif_path, webp_path, big_flat_path]);
        assert!(outcome.rejected.is_empty(), "{:?}", outcome.rejected);
        let by_name = |name: &str| {
            outcome
                .imported
                .iter()
                .find(|item| item.name == name)
                .unwrap()
                .path
                .clone()
        };
        let gif_data = read_image_data(&root, &manifest, &by_name("小动图.gif")).unwrap();
        assert!(matches!(gif_data.mime.as_str(), "image/png" | "image/jpeg"));
        assert!(gif_data.data_url.starts_with("data:image/"));
        let webp_data = read_image_data(&root, &manifest, &by_name("小网络图.webp")).unwrap();
        assert_eq!(webp_data.mime, "image/jpeg");
        assert!(webp_data.data_url.starts_with("data:image/jpeg;base64,"));
        let noise_data = read_image_data(&root, &manifest, &by_name("噪点大图.png")).unwrap();
        assert_eq!(noise_data.mime, "image/jpeg");
        assert!(noise_data.width <= 1200 && noise_data.height <= 1200);
        let encoded = noise_data.data_url.split_once(',').unwrap().1;
        assert!(STANDARD.decode(encoded).unwrap().len() <= MAX_IMAGE_ENCODED_BYTES);
    }

    #[test]
    fn pasted_files_are_private_validated_and_never_overwrite() {
        let (_tmp, root, manifest) = setup_work();
        let db = crate::db::WorkDb::open_in_memory().unwrap();
        let paste = |name: &str, data: &str| paste_attachment(&root, name, data);
        let original = paste("摘录.md", &STANDARD.encode("原文")).unwrap();
        let next = paste("摘录.md", &STANDARD.encode("第二份")).unwrap();
        assert_eq!(next.path.as_str(), ".zembla/attachments/摘录 (2).md");
        assert_eq!(
            read_reference(&root, &manifest, &original.path).unwrap().1,
            "原文".as_bytes()
        );
        crate::index::scan_work(&root, &db, &manifest).unwrap();
        assert!(
            crate::index::list_active_files(&db)
                .unwrap()
                .iter()
                .all(|file| !file.path.as_str().contains("摘录"))
        );
        let mut image = Cursor::new(Vec::new());
        DynamicImage::new_rgb8(2, 2)
            .write_to(&mut image, ImageFormat::Png)
            .unwrap();
        assert_eq!(
            paste("截图.png", &STANDARD.encode(image.into_inner()))
                .unwrap()
                .kind,
            AttachmentKind::Image
        );
        for (name, data) in [
            ("../坏.md", "YQ=="),
            ("坏.png", "YQ=="),
            ("坏.md", "*"),
            ("坏.exe", "YQ=="),
        ] {
            assert!(paste(name, data).is_err());
        }
    }

    #[test]
    fn legacy_uploads_only_hide_unmodified_recorded_copies() {
        let (_tmp, root, manifest) = setup_work();
        let db = crate::db::WorkDb::open_in_memory().unwrap();
        let target = WorkPath::new("资料/附件/图.txt").unwrap();
        root.create_dir_all(&WorkPath::new("资料/附件").unwrap())
            .unwrap();
        root.write(&target, b"copy").unwrap();
        let payload = serde_json::json!({"attachments":[{"path":target.as_str(), "kind":"document",
            "hash":blake3::hash(b"copy").to_hex().to_string()}]});
        db.with_conn(|conn| {
            conn.execute("INSERT INTO conversations(id, title, mode, messages, created_at, updated_at) VALUES ('one','test','harness_entry','[]','2026','2026')", [])?;
            conn.execute("INSERT INTO conversation_messages(conversation_id,seq,role,has_compaction,payload,created_at) VALUES ('one',0,'user',0,?1,'2026')", [payload.to_string()])?;
            Ok(())
        }).unwrap();
        crate::index::scan_work(&root, &db, &manifest).unwrap();
        let visible = || {
            crate::work_folders::list_folders(&root, &db, &manifest.groups)
                .unwrap()
                .into_iter()
                .find(|f| f.directory == "资料")
                .unwrap()
        };
        assert!(
            visible()
                .directories
                .iter()
                .all(|item| item.as_str() != "资料/附件")
        );
        let own = WorkPath::new("资料/附件/自己的文档.md").unwrap();
        root.write(&own, b"mine").unwrap();
        crate::index::scan_work(&root, &db, &manifest).unwrap();
        let mixed = visible();
        assert!(mixed.files.contains(&own));
        assert!(!mixed.files.contains(&target));
        assert!(
            mixed
                .directories
                .iter()
                .any(|item| item.as_str() == "资料/附件")
        );
        root.write(&target, b"edited").unwrap();
        assert!(visible().files.contains(&target));
    }

    #[test]
    fn imports_are_excluded_from_work_index() {
        let (_work_tmp, root, manifest) = setup_work();
        let src = tempfile::tempdir().unwrap();
        let p = src.path().join("引用.md");
        fs::write(&p, b"# quote").unwrap();
        let db = crate::db::WorkDb::open_in_memory().unwrap();
        let outcome = import_attachments(&root, &[p]);
        assert!(outcome.rejected.is_empty(), "{:?}", outcome.rejected);
        crate::index::scan_work(&root, &db, &manifest).unwrap();
        assert!(
            crate::index::list_active_files(&db)
                .unwrap()
                .iter()
                .all(|file| !file.path.as_str().contains("引用.md"))
        );
        let path = &outcome.imported[0].path;
        assert!(WorkPath::new(path).is_err());
        assert_eq!(
            crate::agent::materials::extract_reference(&root, &manifest, path, None, None)
                .unwrap()
                .text,
            "# quote"
        );
        for invalid in [
            ".zembla/attachments/../project.db",
            ".zembla/project.db",
            ".zembla/attachments/sub/a.txt",
        ] {
            assert!(read_reference(&root, &manifest, invalid).is_err());
        }
    }

    #[test]
    fn image_data_rejects_non_images_and_paths_outside_materials() {
        let (_work_tmp, root, manifest) = setup_work();
        root.create_dir_all(&WorkPath::new("资料/附件").unwrap())
            .unwrap();
        root.write(&WorkPath::new("资料/附件/说明.txt").unwrap(), b"plain text")
            .unwrap();
        let err = read_image_data(&root, &manifest, "资料/附件/说明.txt").unwrap_err();
        assert!(err.to_string().contains("图片"));

        let err = read_image_data(&root, &manifest, "正文/第一章.png").unwrap_err();
        assert!(err.to_string().contains("资料"));
    }
}
