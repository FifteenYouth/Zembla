use crate::{Error, Result, agent::slice_text_lines, file_io::normalize_to_lf, work_fs::WorkRoot};
use chardetng::EncodingDetector;
use flate2::read::{DeflateDecoder, ZlibDecoder};
use quick_xml::{
    Reader,
    events::{BytesStart, Event},
};
use std::{
    collections::{HashMap, VecDeque},
    io::{ErrorKind, Read},
    sync::{Arc, Mutex, OnceLock},
};
use zembla_core::{naming::comparison_key, path::WorkPath, work::Manifest};

pub(super) const MAX_MATERIAL_BYTES: usize = 20 * 1024 * 1024;
const MAX_UNCOMPRESSED_BYTES: usize = 16 * 1024 * 1024;
// 仅保存在本进程内，不将资料正文写入缓存文件；容量有界。
const MAX_CACHE_BYTES: usize = 32 * 1024 * 1024;
const MAX_CACHE_ENTRIES: usize = 16;

type CachedMaterial = Arc<(String, Option<String>)>;

#[derive(Default)]
struct MaterialCache {
    values: HashMap<String, CachedMaterial>,
    order: VecDeque<String>,
    bytes: usize,
}

impl MaterialCache {
    fn get(&mut self, key: &str) -> Option<CachedMaterial> {
        let value = self.values.get(key)?.clone();
        self.order.retain(|entry| entry != key);
        self.order.push_back(key.to_owned());
        Some(value)
    }

    fn insert(&mut self, key: String, value: CachedMaterial) {
        let size = value.0.len() + value.1.as_ref().map_or(0, String::len);
        if size > MAX_CACHE_BYTES {
            return;
        }
        if let Some(old) = self.values.remove(&key) {
            self.bytes -= old.0.len() + old.1.as_ref().map_or(0, String::len);
            self.order.retain(|entry| entry != &key);
        }
        while self.bytes + size > MAX_CACHE_BYTES || self.values.len() >= MAX_CACHE_ENTRIES {
            let Some(old_key) = self.order.pop_front() else {
                break;
            };
            if let Some(old) = self.values.remove(&old_key) {
                self.bytes -= old.0.len() + old.1.as_ref().map_or(0, String::len);
            }
        }
        self.bytes += size;
        self.order.push_back(key.clone());
        self.values.insert(key, value);
    }
}

static MATERIAL_CACHE: OnceLock<Mutex<MaterialCache>> = OnceLock::new();

fn material_cache_key(ext: &str, bytes: &[u8]) -> String {
    format!("{ext}:{}", blake3::hash(bytes))
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MaterialItem {
    pub path: WorkPath,
    pub shelf: Option<String>,
    pub file_name: String,
    pub extension: String,
    pub is_markdown: bool,
    pub extractable: bool,
    pub size_bytes: u64,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ExtractedMaterial {
    pub path: WorkPath,
    pub format: String,
    pub size_bytes: u64,
    pub total_lines: u32,
    pub start_line: u32,
    pub end_line: u32,
    pub truncated: bool,
    pub text: String,
    pub warning: Option<String>,
}

fn normalize_dir(dir: &str) -> String {
    dir.split(['/', '\\'])
        .filter(|segment| !segment.is_empty())
        .collect::<Vec<_>>()
        .join("/")
}

fn material_roots(manifest: &Manifest) -> Vec<String> {
    let mut roots = Vec::new();
    let mat = normalize_dir(&manifest.groups.materials);
    if !mat.is_empty() {
        roots.push(mat);
    }
    let inbox = normalize_dir(&manifest.groups.inbox);
    if !inbox.is_empty()
        && !roots
            .iter()
            .any(|existing| comparison_key(existing) == comparison_key(&inbox))
    {
        roots.push(inbox);
    }
    roots
}

fn extension_of(path: &str) -> String {
    let file_name = path.rsplit('/').next().unwrap_or(path);
    match file_name.rsplit_once('.') {
        Some((_, ext)) if !ext.is_empty() => ext.to_ascii_lowercase(),
        _ => String::new(),
    }
}

fn is_extractable_ext(ext: &str) -> bool {
    matches!(
        ext,
        "md" | "txt"
            | "csv"
            | "tsv"
            | "json"
            | "log"
            | "html"
            | "htm"
            | "xml"
            | "rtf"
            | "docx"
            | "pdf"
            | "epub"
    )
}

fn shelf_for_path(path: &str, roots: &[String]) -> Option<String> {
    let path_key = comparison_key(path);
    for root in roots {
        let prefix = format!("{}/", comparison_key(root));
        if let Some(rel_key) = path_key.strip_prefix(&prefix)
            && rel_key.contains('/')
        {
            let root_depth = root.split('/').count();
            let relative = path
                .split('/')
                .skip(root_depth)
                .collect::<Vec<_>>()
                .join("/");
            return relative
                .rsplit_once('/')
                .map(|(parent, _)| parent.to_owned());
        }
    }
    None
}

pub(crate) fn validate_material_path(manifest: &Manifest, path: &WorkPath) -> Result<()> {
    let roots = material_roots(manifest);
    let path_key = comparison_key(path.as_str());
    let inside = roots.iter().any(|root| {
        let prefix = format!("{}/", comparison_key(root));
        path_key.starts_with(&prefix)
    });
    if !inside {
        return Err(Error::InvalidPath(
            "该文件不在当前作品的「资料」目录内。".into(),
        ));
    }
    Ok(())
}

pub fn list_materials(
    root: &WorkRoot,
    manifest: &Manifest,
    shelf_filter: Option<&str>,
) -> Result<Vec<MaterialItem>> {
    let roots = material_roots(manifest);
    let shelf_key = shelf_filter
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(comparison_key);

    let mut items = Vec::new();
    for dir in &roots {
        let Ok(dir_path) = WorkPath::new(dir.as_str()) else {
            continue;
        };
        let entries = match root.list_directory_entries(&dir_path, true) {
            Ok(entries) => entries,
            Err(Error::Io(err)) if err.kind() == ErrorKind::NotFound => continue,
            Err(err) => return Err(err),
        };
        for entry in entries {
            if entry.is_dir {
                continue;
            }
            let rel = entry.path.as_str();
            let shelf = shelf_for_path(rel, &roots);
            if let Some(target_shelf) = &shelf_key
                && shelf.as_deref().map(comparison_key).as_ref() != Some(target_shelf)
            {
                continue;
            }
            let file_name = rel.rsplit('/').next().unwrap_or(rel).to_owned();
            let extension = extension_of(rel);
            let is_markdown = extension == "md";
            let extractable = is_extractable_ext(&extension);
            let size_bytes = root.file_size(&entry.path).unwrap_or(0);
            items.push(MaterialItem {
                path: entry.path,
                shelf,
                file_name,
                extension,
                is_markdown,
                extractable,
                size_bytes,
            });
        }
    }

    items.sort_by(|a, b| a.path.as_str().cmp(b.path.as_str()));
    items.dedup_by(|a, b| comparison_key(a.path.as_str()) == comparison_key(b.path.as_str()));
    Ok(items)
}

pub fn extract_material(
    root: &WorkRoot,
    manifest: &Manifest,
    path: &WorkPath,
    start_line: Option<u32>,
    end_line: Option<u32>,
) -> Result<ExtractedMaterial> {
    extract_reference(root, manifest, path.as_str(), start_line, end_line)
}

pub fn extract_reference(
    root: &WorkRoot,
    manifest: &Manifest,
    reference: &str,
    start_line: Option<u32>,
    end_line: Option<u32>,
) -> Result<ExtractedMaterial> {
    let (path, bytes) = crate::attachment::read_reference(root, manifest, reference)?;
    if bytes.len() > MAX_MATERIAL_BYTES {
        return Err(Error::InvalidPath(format!(
            "资料文件「{}」超过 20 MiB 文本提取上限。",
            path.as_str()
        )));
    }
    let size_bytes = u64::try_from(bytes.len()).unwrap_or(u64::MAX);
    let ext = extension_of(path.as_str());

    let key = material_cache_key(&ext, &bytes);
    let cache = MATERIAL_CACHE.get_or_init(|| Mutex::new(MaterialCache::default()));
    let cached = cache.lock().ok().and_then(|mut cache| cache.get(&key));
    let parsed = if let Some(cached) = cached {
        cached
    } else {
        let parsed = Arc::new(parse_document(&ext, &bytes)?);
        if let Ok(mut cache) = cache.lock() {
            cache.insert(key, parsed.clone());
        }
        parsed
    };
    let (sliced, total_lines, start, end, truncated) =
        slice_text_lines(&parsed.0, start_line, end_line);
    let warning = parsed.1.clone();

    Ok(ExtractedMaterial {
        path: path.clone(),
        format: ext,
        size_bytes,
        total_lines,
        start_line: start,
        end_line: end,
        truncated,
        text: sliced,
        warning,
    })
}

/// 调用方分别校验资料区或整理候选范围，只共享内容解析。
pub(super) fn parse_document(ext: &str, bytes: &[u8]) -> Result<(String, Option<String>)> {
    let (text, warning) = match ext {
        "md" | "markdown" | "txt" | "csv" | "tsv" | "json" | "log" => {
            (decode_text_bytes(bytes)?, None)
        }
        "html" | "htm" | "xml" => (extract_markup_text(&decode_text_bytes(bytes)?), None),
        "rtf" => (extract_rtf_text(bytes)?, None),
        "docx" => (extract_docx_text(bytes)?, None),
        "pdf" => extract_pdf_text(bytes)?,
        "epub" => extract_epub_text(bytes)?,
        _ => {
            return Err(Error::InvalidPath(format!(
                "暂不支持提取 .{ext} 格式文件，目前支持 txt / md / csv / json / html / xml / rtf / docx / pdf / epub。"
            )));
        }
    };
    Ok((normalize_to_lf(&text), warning))
}

fn decode_text_bytes(bytes: &[u8]) -> Result<String> {
    if bytes.starts_with(&[0xef, 0xbb, 0xbf]) {
        return Ok(String::from_utf8_lossy(&bytes[3..]).into_owned());
    }
    if bytes.starts_with(&[0xff, 0xfe]) {
        let (cow, _, _) = encoding_rs::UTF_16LE.decode(&bytes[2..]);
        return Ok(cow.into_owned());
    }
    if bytes.starts_with(&[0xfe, 0xff]) {
        let (cow, _, _) = encoding_rs::UTF_16BE.decode(&bytes[2..]);
        return Ok(cow.into_owned());
    }
    if let Ok(utf8) = std::str::from_utf8(bytes) {
        return Ok(utf8.to_owned());
    }
    let mut detector = EncodingDetector::new();
    detector.feed(bytes, true);
    let encoding = detector.guess(None, true);
    let (cow, _, _) = encoding.decode(bytes);
    Ok(cow.into_owned())
}

fn extract_markup_text(raw: &str) -> String {
    let mut out = String::new();
    let mut reader = Reader::from_str(raw);
    reader.config_mut().trim_text(false);
    let mut ignore_depth = 0usize;
    loop {
        match reader.read_event() {
            Ok(Event::Start(tag)) => {
                let name = String::from_utf8_lossy(tag.name().as_ref()).to_ascii_lowercase();
                if matches!(name.as_str(), "script" | "style" | "noscript" | "svg") {
                    ignore_depth += 1;
                }
            }
            Ok(Event::End(tag)) => {
                let name = String::from_utf8_lossy(tag.name().as_ref()).to_ascii_lowercase();
                if matches!(name.as_str(), "script" | "style" | "noscript" | "svg") {
                    ignore_depth = ignore_depth.saturating_sub(1);
                } else if ignore_depth == 0
                    && matches!(
                        name.as_str(),
                        "p" | "div" | "li" | "tr" | "h1" | "h2" | "h3" | "h4" | "h5" | "h6"
                    )
                {
                    out.push('\n');
                }
            }
            Ok(Event::Empty(tag)) => {
                let name = String::from_utf8_lossy(tag.name().as_ref()).to_ascii_lowercase();
                if ignore_depth == 0 && matches!(name.as_str(), "br" | "hr") {
                    out.push('\n');
                }
            }
            Ok(Event::Text(text)) if ignore_depth == 0 => {
                if let Ok(raw) = text.xml_content() {
                    match quick_xml::escape::unescape(raw.as_ref()) {
                        Ok(unescaped) => out.push_str(&unescaped),
                        Err(_) => out.push_str(&raw),
                    }
                }
            }
            Ok(Event::CData(text)) if ignore_depth == 0 => {
                out.push_str(&String::from_utf8_lossy(text.as_ref()));
            }
            Ok(Event::GeneralRef(reference)) if ignore_depth == 0 => {
                if let Ok(Some(ch)) = reference.resolve_char_ref() {
                    out.push(ch);
                } else if let Ok(name) = reference.decode() {
                    match name.as_ref() {
                        "amp" => out.push('&'),
                        "lt" => out.push('<'),
                        "gt" => out.push('>'),
                        "quot" => out.push('"'),
                        "apos" => out.push('\''),
                        "nbsp" => out.push(' '),
                        "mdash" => out.push('—'),
                        "ndash" => out.push('–'),
                        "hellip" => out.push('…'),
                        "ldquo" => out.push('“'),
                        "rdquo" => out.push('”'),
                        "lsquo" => out.push('‘'),
                        "rsquo" => out.push('’'),
                        _ => {
                            out.push('&');
                            out.push_str(&name);
                            out.push(';');
                        }
                    }
                }
            }
            Ok(Event::Eof) => break,
            Err(_) => {
                return strip_tags_fallback(raw);
            }
            _ => {}
        }
    }
    collapse_blank_lines(&out)
}

fn strip_tags_fallback(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut in_tag = false;
    for ch in input.chars() {
        match ch {
            '<' => in_tag = true,
            '>' => {
                in_tag = false;
                out.push(' ');
            }
            _ if !in_tag => out.push(ch),
            _ => {}
        }
    }
    collapse_blank_lines(&out)
}

fn collapse_blank_lines(input: &str) -> String {
    let mut lines = Vec::new();
    let mut prev_blank = false;
    for line in input.lines() {
        let trimmed = line.split_whitespace().collect::<Vec<_>>().join(" ");
        if trimmed.is_empty() {
            if !prev_blank && !lines.is_empty() {
                lines.push(String::new());
                prev_blank = true;
            }
        } else {
            lines.push(trimmed);
            prev_blank = false;
        }
    }
    while lines.last().is_some_and(String::is_empty) {
        lines.pop();
    }
    lines.join("\n")
}

fn extract_rtf_text(bytes: &[u8]) -> Result<String> {
    let mut out = String::new();
    let mut skip_depth: Option<usize> = None;
    let mut depth = 0usize;
    let mut skip_chars = 0usize;
    let mut uc_count = 1usize;
    let mut stack = vec![1usize];
    let mut i = 0usize;

    while i < bytes.len() {
        let b = bytes[i];
        match b {
            b'{' => {
                depth += 1;
                stack.push(uc_count);
                if skip_depth.is_none() && bytes[i + 1..].starts_with(b"\\*") {
                    skip_depth = Some(depth);
                } else if skip_depth.is_none() {
                    let rest = &bytes[i + 1..];
                    if [
                        b"\\fonttbl".as_slice(),
                        b"\\colortbl".as_slice(),
                        b"\\stylesheet".as_slice(),
                        b"\\info".as_slice(),
                        b"\\pict".as_slice(),
                        b"\\object".as_slice(),
                    ]
                    .iter()
                    .any(|kw| rest.starts_with(kw))
                    {
                        skip_depth = Some(depth);
                    }
                }
                i += 1;
            }
            b'}' => {
                if skip_depth == Some(depth) {
                    skip_depth = None;
                }
                depth = depth.saturating_sub(1);
                uc_count = stack.pop().unwrap_or(1);
                i += 1;
            }
            b'\\' => {
                i += 1;
                if i >= bytes.len() {
                    break;
                }
                let next = bytes[i];
                if matches!(next, b'\\' | b'{' | b'}') {
                    if skip_depth.is_none() && skip_chars == 0 {
                        out.push(next as char);
                    } else {
                        skip_chars = skip_chars.saturating_sub(1);
                    }
                    i += 1;
                    continue;
                }
                if next == b'\'' && i + 2 < bytes.len() {
                    let hex_ok = bytes[i + 1..i + 3].iter().all(|c| c.is_ascii_hexdigit());
                    if hex_ok {
                        if skip_depth.is_none()
                            && skip_chars == 0
                            && let Ok(val) = u8::from_str_radix(
                                std::str::from_utf8(&bytes[i + 1..i + 3]).unwrap_or("20"),
                                16,
                            )
                        {
                            out.push(val as char);
                        } else {
                            skip_chars = skip_chars.saturating_sub(1);
                        }
                        i += 3;
                        continue;
                    }
                }
                if next == b'\n' || next == b'\r' {
                    if skip_depth.is_none() {
                        out.push('\n');
                    }
                    i += 1;
                    continue;
                }
                let word_start = i;
                while i < bytes.len() && bytes[i].is_ascii_alphabetic() {
                    i += 1;
                }
                let word = std::str::from_utf8(&bytes[word_start..i]).unwrap_or("");
                let mut param: Option<i32> = None;
                let num_start = i;
                if i < bytes.len() && (bytes[i] == b'-' || bytes[i].is_ascii_digit()) {
                    i += 1;
                    while i < bytes.len() && bytes[i].is_ascii_digit() {
                        i += 1;
                    }
                    param = std::str::from_utf8(&bytes[num_start..i])
                        .ok()
                        .and_then(|s| s.parse::<i32>().ok());
                }
                if i < bytes.len() && bytes[i] == b' ' {
                    i += 1;
                }
                if skip_depth.is_some() {
                    continue;
                }
                match word {
                    "par" | "line" => out.push('\n'),
                    "tab" => out.push('\t'),
                    "uc" => {
                        if let Some(n) = param.filter(|&v| v >= 0) {
                            uc_count = n as usize;
                        }
                    }
                    "u" => {
                        if let Some(code) = param {
                            let u16_val = if code < 0 {
                                (code + 65536) as u32
                            } else {
                                code as u32
                            };
                            if let Some(ch) = char::from_u32(u16_val) {
                                out.push(ch);
                                skip_chars = uc_count;
                            }
                        }
                    }
                    _ => {}
                }
            }
            b'\r' | b'\n' => {
                i += 1;
            }
            other => {
                if skip_depth.is_none() {
                    if skip_chars > 0 {
                        skip_chars -= 1;
                    } else if other < 0x80 {
                        out.push(other as char);
                    }
                }
                i += 1;
            }
        }
    }

    Ok(collapse_blank_lines(&out))
}

fn read_u16_le(slice: &[u8], offset: usize) -> Option<u16> {
    let bytes = slice.get(offset..offset + 2)?;
    Some(u16::from_le_bytes([bytes[0], bytes[1]]))
}

fn read_u32_le(slice: &[u8], offset: usize) -> Option<u32> {
    let bytes = slice.get(offset..offset + 4)?;
    Some(u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]))
}

struct ZipItem {
    name: String,
    method: u16,
    flags: u16,
    compressed_size: usize,
    local_offset: usize,
}

fn read_zip_entry(zip_bytes: &[u8], target_name: &str) -> Result<Option<Vec<u8>>> {
    let items = zip_items(zip_bytes, "DOCX")?;
    let Some(item) = items.iter().find(|item| item.name == target_name) else {
        return Ok(None);
    };
    zip_item_bytes(zip_bytes, item, "DOCX").map(Some)
}

fn zip_items(zip_bytes: &[u8], label: &str) -> Result<Vec<ZipItem>> {
    let start = zip_bytes.len().saturating_sub(65_536 + 22);
    let end = zip_bytes
        .len()
        .checked_sub(22)
        .ok_or_else(|| Error::InvalidPath(format!("{label} 压缩包结构无效。")))?;
    let eocd = (start..=end)
        .rev()
        .find(|&pos| zip_bytes.get(pos..pos + 4) == Some(&[0x50, 0x4b, 0x05, 0x06]))
        .ok_or_else(|| Error::InvalidPath(format!("{label} 压缩包结构无效。")))?;
    let total_entries = read_u16_le(zip_bytes, eocd + 10)
        .ok_or_else(|| Error::InvalidPath(format!("{label} 中央目录计数无效。")))?
        as usize;
    let cd_offset = read_u32_le(zip_bytes, eocd + 16)
        .ok_or_else(|| Error::InvalidPath(format!("{label} 中央目录偏移无效。")))?
        as usize;
    let mut items = Vec::new();
    let mut cursor = cd_offset;
    for _ in 0..total_entries {
        if zip_bytes.get(cursor..cursor + 4) != Some(&[0x50, 0x4b, 0x01, 0x02]) {
            return Err(Error::InvalidPath(format!("{label} 中央目录损坏。")));
        }
        let method = read_u16_le(zip_bytes, cursor + 10)
            .ok_or_else(|| Error::InvalidPath(format!("{label} 中央目录损坏。")))?;
        let flags = read_u16_le(zip_bytes, cursor + 8).unwrap_or(0);
        let compressed_size = read_u32_le(zip_bytes, cursor + 20)
            .ok_or_else(|| Error::InvalidPath(format!("{label} 中央目录损坏。")))?
            as usize;
        let name_len = read_u16_le(zip_bytes, cursor + 28).unwrap_or(0) as usize;
        let extra_len = read_u16_le(zip_bytes, cursor + 30).unwrap_or(0) as usize;
        let comment_len = read_u16_le(zip_bytes, cursor + 32).unwrap_or(0) as usize;
        let local_offset = read_u32_le(zip_bytes, cursor + 42)
            .ok_or_else(|| Error::InvalidPath(format!("{label} 中央目录损坏。")))?
            as usize;
        let name_start = cursor + 46;
        let name_bytes = zip_bytes
            .get(name_start..name_start + name_len)
            .ok_or_else(|| Error::InvalidPath(format!("{label} 文件名读取越界。")))?;
        let name = String::from_utf8_lossy(name_bytes).into_owned();
        cursor = name_start + name_len + extra_len + comment_len;
        items.push(ZipItem {
            name,
            method,
            flags,
            compressed_size,
            local_offset,
        });
    }
    Ok(items)
}

fn zip_item_bytes(zip_bytes: &[u8], item: &ZipItem, label: &str) -> Result<Vec<u8>> {
    if zip_bytes.get(item.local_offset..item.local_offset + 4) != Some(&[0x50, 0x4b, 0x03, 0x04]) {
        return Err(Error::InvalidPath(format!("{label} 本地文件头损坏。")));
    }
    let local_name_len = read_u16_le(zip_bytes, item.local_offset + 26).unwrap_or(0) as usize;
    let local_extra_len = read_u16_le(zip_bytes, item.local_offset + 28).unwrap_or(0) as usize;
    let data_start = item.local_offset + 30 + local_name_len + local_extra_len;
    let compressed = zip_bytes
        .get(data_start..data_start + item.compressed_size)
        .ok_or_else(|| Error::InvalidPath(format!("{label} 压缩数据读取越界。")))?;
    match item.method {
        0 => Ok(compressed[..compressed.len().min(MAX_UNCOMPRESSED_BYTES)].to_vec()),
        8 => {
            let mut decoder =
                DeflateDecoder::new(compressed).take((MAX_UNCOMPRESSED_BYTES + 1) as u64);
            let mut out = Vec::new();
            decoder
                .read_to_end(&mut out)
                .map_err(|_| Error::InvalidPath(format!("无法解压 {label} 文档内容。")))?;
            if out.len() > MAX_UNCOMPRESSED_BYTES {
                out.truncate(MAX_UNCOMPRESSED_BYTES);
            }
            Ok(out)
        }
        method => Err(Error::InvalidPath(format!(
            "{label} 使用了暂不支持的压缩方式（{method}）。"
        ))),
    }
}

fn extract_epub_text(bytes: &[u8]) -> Result<(String, Option<String>)> {
    let items = zip_items(bytes, "EPUB")?;
    if items.iter().any(|item| item.flags & 0x0001 != 0) {
        return Err(Error::InvalidPath(
            "EPUB 包含加密条目，暂时无法提取文本。".into(),
        ));
    }
    let find_item = |name: &str| {
        items.iter().find(|item| item.name == name).or_else(|| {
            items
                .iter()
                .find(|item| item.name.eq_ignore_ascii_case(name))
        })
    };
    let mut warning: Option<String> = None;
    if let Some(encryption_item) = find_item("META-INF/encryption.xml") {
        let encryption_xml = decode_text_bytes(&zip_item_bytes(bytes, encryption_item, "EPUB")?)?;
        if encryption_xml.to_ascii_lowercase().contains("xhtml")
            || encryption_xml.to_ascii_lowercase().contains("html")
            || encryption_xml.to_ascii_lowercase().contains("aes")
            || encryption_xml.to_ascii_lowercase().contains("cbc")
        {
            return Err(Error::InvalidPath(
                "EPUB 已加密或受 DRM 保护，暂时无法提取文本。".into(),
            ));
        }
        warning = Some("EPUB 的字体受混淆保护，正文仍可提取。".into());
    }
    let container_item = find_item("META-INF/container.xml")
        .ok_or_else(|| Error::InvalidPath("EPUB 中未找到 META-INF/container.xml。".into()))?;
    let container_xml = decode_text_bytes(&zip_item_bytes(bytes, container_item, "EPUB")?)?;
    let opf_path = epub_opf_path(&container_xml)?;
    let opf_item = find_item(&opf_path)
        .ok_or_else(|| Error::InvalidPath(format!("EPUB 中未找到 OPF 清单：{opf_path}。")))?;
    let opf_xml = decode_text_bytes(&zip_item_bytes(bytes, opf_item, "EPUB")?)?;
    let package = parse_epub_package(&opf_xml)?;
    if package.spine.is_empty() {
        return Err(Error::InvalidPath(
            "EPUB 的 OPF 缺少可用的 spine 章节。".into(),
        ));
    }
    let mut out = String::new();
    let mut extracted_any = false;
    for idref in &package.spine {
        let Some(href) = package.manifest.get(idref) else {
            warning = Some(format!("EPUB 清单中缺少章节引用「{idref}」，已跳过。"));
            continue;
        };
        let Some(chapter_path) = resolve_epub_path(&opf_path, href) else {
            warning = Some(format!("EPUB 章节路径无效「{href}」，已跳过。"));
            continue;
        };
        let Some(chapter_item) = find_item(&chapter_path) else {
            warning = Some(format!("EPUB 中缺少章节文件「{chapter_path}」，已跳过。"));
            continue;
        };
        let chapter_xml = decode_text_bytes(&zip_item_bytes(bytes, chapter_item, "EPUB")?)?;
        let text = extract_markup_text(&chapter_xml);
        if text.trim().is_empty() {
            continue;
        }
        extracted_any = true;
        if !out.is_empty() {
            out.push('\n');
            out.push('\n');
        }
        if out.len() + text.len() > MAX_UNCOMPRESSED_BYTES {
            let remaining = MAX_UNCOMPRESSED_BYTES.saturating_sub(out.len());
            let mut cut = remaining.min(text.len());
            while cut > 0 && !text.is_char_boundary(cut) {
                cut -= 1;
            }
            out.push_str(&text[..cut]);
            warning = Some("EPUB 内容较长，已截断；请分章节阅读。".into());
            break;
        }
        out.push_str(&text);
    }
    if !extracted_any {
        return Err(Error::InvalidPath(
            "EPUB 中没有提取到可读的章节文本。".into(),
        ));
    }
    Ok((out, warning))
}

fn local_name_str(raw: &[u8]) -> String {
    let name = String::from_utf8_lossy(raw);
    name.rsplit(':')
        .next()
        .unwrap_or(&name)
        .to_ascii_lowercase()
}

fn epub_opf_path(xml: &str) -> Result<String> {
    let mut reader = Reader::from_str(xml);
    reader.config_mut().trim_text(false);
    loop {
        match reader.read_event() {
            Ok(Event::Start(tag)) => {
                if let Some(path) = rootfile_path(&tag)? {
                    return Ok(path);
                }
            }
            Ok(Event::Empty(tag)) => {
                if let Some(path) = rootfile_path(&tag)? {
                    return Ok(path);
                }
            }
            Ok(Event::Eof) => break,
            Err(_) => {
                return Err(Error::InvalidPath(
                    "EPUB 的 container.xml 解析失败。".into(),
                ));
            }
            _ => {}
        }
    }
    Err(Error::InvalidPath(
        "EPUB 的 container.xml 中缺少 rootfile full-path。".into(),
    ))
}

fn rootfile_path(tag: &BytesStart<'_>) -> Result<Option<String>> {
    if local_name_str(tag.name().as_ref()) != "rootfile" {
        return Ok(None);
    }
    for attr in tag.attributes() {
        let attr =
            attr.map_err(|_| Error::InvalidPath("EPUB 的 container.xml 属性解析失败。".into()))?;
        if local_name_str(attr.key.as_ref()) == "full-path" {
            let value = attr
                .unescape_value()
                .map_err(|_| Error::InvalidPath("EPUB 的 container.xml 属性解析失败。".into()))?;
            let value = value.trim().to_owned();
            if !value.is_empty() {
                let decoded = percent_decode_path(&value).ok_or_else(|| {
                    Error::InvalidPath("EPUB 的 container.xml 路径编码无效。".into())
                })?;
                return Ok(Some(decoded));
            }
        }
    }
    Ok(None)
}

struct EpubPackage {
    manifest: HashMap<String, String>,
    spine: Vec<String>,
}

fn parse_epub_package(xml: &str) -> Result<EpubPackage> {
    let mut reader = Reader::from_str(xml);
    reader.config_mut().trim_text(false);
    let mut package = EpubPackage {
        manifest: HashMap::new(),
        spine: Vec::new(),
    };
    loop {
        match reader.read_event() {
            Ok(Event::Start(tag)) => parse_epub_package_tag(&tag, &mut package)?,
            Ok(Event::Empty(tag)) => parse_epub_package_tag(&tag, &mut package)?,
            Ok(Event::Eof) => break,
            Err(_) => {
                return Err(Error::InvalidPath("EPUB 的 OPF 清单解析失败。".into()));
            }
            _ => {}
        }
    }
    Ok(package)
}

fn parse_epub_package_tag(tag: &BytesStart<'_>, package: &mut EpubPackage) -> Result<()> {
    let name = local_name_str(tag.name().as_ref());
    if name != "item" && name != "itemref" {
        return Ok(());
    }
    let mut id = None;
    let mut href = None;
    let mut idref = None;
    for attr in tag.attributes() {
        let attr = attr.map_err(|_| Error::InvalidPath("EPUB 的 OPF 清单属性解析失败。".into()))?;
        let key = local_name_str(attr.key.as_ref());
        let value = attr
            .unescape_value()
            .map_err(|_| Error::InvalidPath("EPUB 的 OPF 清单属性解析失败。".into()))?
            .into_owned();
        match key.as_str() {
            "id" => id = Some(value),
            "href" => href = Some(value),
            "idref" => idref = Some(value),
            _ => {}
        }
    }
    if name == "item" {
        if let (Some(id), Some(href)) = (id, href) {
            package.manifest.insert(id, href);
        }
    } else if let Some(idref) = idref {
        package.spine.push(idref);
    }
    Ok(())
}

fn resolve_epub_path(opf_path: &str, href: &str) -> Option<String> {
    let href = percent_decode_path(href.split('#').next().unwrap_or(href))?;
    let href = href.split('?').next().unwrap_or(&href).to_owned();
    if href.is_empty() {
        return None;
    }
    let mut parts: Vec<String> = if href.starts_with('/') {
        Vec::new()
    } else {
        let base = opf_path.rsplit_once('/').map(|(dir, _)| dir).unwrap_or("");
        base.split('/')
            .filter(|segment| !segment.is_empty())
            .map(str::to_owned)
            .collect()
    };
    for segment in href.split('/') {
        match segment {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            other => parts.push(other.to_owned()),
        }
    }
    if parts.is_empty() {
        None
    } else {
        Some(parts.join("/"))
    }
}

fn percent_decode_path(input: &str) -> Option<String> {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'%' {
            let hex = bytes.get(index + 1..index + 3)?;
            let value = u8::from_str_radix(std::str::from_utf8(hex).ok()?, 16).ok()?;
            out.push(value);
            index += 3;
        } else {
            out.push(bytes[index]);
            index += 1;
        }
    }
    String::from_utf8(out).ok()
}

fn extract_docx_text(bytes: &[u8]) -> Result<String> {
    let xml_bytes = read_zip_entry(bytes, "word/document.xml")?
        .ok_or_else(|| Error::InvalidPath("DOCX 中未找到 word/document.xml。".into()))?;
    let xml = decode_text_bytes(&xml_bytes)?;
    let mut reader = Reader::from_str(&xml);
    reader.config_mut().trim_text(false);
    let mut out = String::new();
    let mut in_text = false;

    loop {
        match reader.read_event() {
            Ok(Event::Start(tag)) => {
                let name = String::from_utf8_lossy(tag.name().as_ref()).into_owned();
                if name == "w:t" || name.ends_with(":t") {
                    in_text = true;
                }
            }
            Ok(Event::End(tag)) => {
                let name = String::from_utf8_lossy(tag.name().as_ref()).into_owned();
                if name == "w:t" || name.ends_with(":t") {
                    in_text = false;
                } else if name == "w:p" || name.ends_with(":p") {
                    out.push('\n');
                }
            }
            Ok(Event::Empty(tag)) => {
                let name = String::from_utf8_lossy(tag.name().as_ref()).into_owned();
                if name == "w:tab" || name.ends_with(":tab") {
                    out.push('\t');
                } else if name == "w:br"
                    || name == "w:cr"
                    || name.ends_with(":br")
                    || name.ends_with(":cr")
                {
                    out.push('\n');
                }
            }
            Ok(Event::Text(text)) if in_text => {
                if let Ok(unescaped) = text.xml_content() {
                    out.push_str(&unescaped);
                }
            }
            Ok(Event::Eof) => break,
            Err(_) => {
                return Err(Error::InvalidPath("DOCX 正文 XML 解析失败。".into()));
            }
            _ => {}
        }
    }

    Ok(collapse_blank_lines(&out))
}

#[derive(Default)]
struct CMap {
    map: HashMap<u32, String>,
}

impl CMap {
    fn parse_into(&mut self, text: &str) {
        let mut lines = text.lines();
        while let Some(line) = lines.next() {
            let trimmed = line.trim();
            if trimmed.ends_with("beginbfchar") {
                for entry in lines.by_ref() {
                    let entry = entry.trim();
                    if entry.ends_with("endbfchar") {
                        break;
                    }
                    let tokens = collect_hex_tokens(entry);
                    if tokens.len() >= 2
                        && let Some(code) = parse_hex_u32(&tokens[0])
                        && let Some(unicode) = decode_utf16be_hex(&tokens[1])
                    {
                        self.map.insert(code, unicode);
                    }
                }
            } else if trimmed.ends_with("beginbfrange") {
                for entry in lines.by_ref() {
                    let entry = entry.trim();
                    if entry.ends_with("endbfrange") {
                        break;
                    }
                    let tokens = collect_hex_tokens(entry);
                    if tokens.len() >= 3
                        && let (Some(start), Some(end), Some(base)) = (
                            parse_hex_u32(&tokens[0]),
                            parse_hex_u32(&tokens[1]),
                            parse_hex_u32(&tokens[2]),
                        )
                    {
                        let span = end.saturating_sub(start).min(4096);
                        for offset in 0..=span {
                            if let Some(ch) = char::from_u32(base + offset) {
                                self.map.insert(start + offset, ch.to_string());
                            }
                        }
                    }
                }
            }
        }
    }

    fn decode_hex_bytes(&self, bytes: &[u8]) -> Option<String> {
        if self.map.is_empty() {
            return None;
        }
        if bytes.len() % 2 == 0 {
            let mut out = String::new();
            let mut matched = 0usize;
            for pair in bytes.chunks_exact(2) {
                let code = u32::from(u16::from_be_bytes([pair[0], pair[1]]));
                if let Some(mapped) = self.map.get(&code) {
                    out.push_str(mapped);
                    matched += 1;
                }
            }
            if matched > 0 {
                return Some(out);
            }
        }
        let mut out = String::new();
        let mut matched = 0usize;
        for &byte in bytes {
            if let Some(mapped) = self.map.get(&u32::from(byte)) {
                out.push_str(mapped);
                matched += 1;
            }
        }
        (matched > 0).then_some(out)
    }
}

fn collect_hex_tokens(line: &str) -> Vec<String> {
    let mut tokens = Vec::new();
    let mut rest = line;
    while let Some(open) = rest.find('<') {
        let after = &rest[open + 1..];
        let Some(close) = after.find('>') else {
            break;
        };
        tokens.push(after[..close].trim().to_owned());
        rest = &after[close + 1..];
    }
    tokens
}

fn parse_hex_u32(hex: &str) -> Option<u32> {
    if hex.is_empty() || hex.len() > 8 {
        return None;
    }
    u32::from_str_radix(hex, 16).ok()
}

fn decode_utf16be_hex(hex: &str) -> Option<String> {
    let bytes = hex_to_bytes(hex)?;
    if bytes.len() % 2 != 0 {
        return None;
    }
    let units: Vec<u16> = bytes
        .chunks_exact(2)
        .map(|chunk| u16::from_be_bytes([chunk[0], chunk[1]]))
        .collect();
    String::from_utf16(&units).ok()
}

fn hex_to_bytes(hex: &str) -> Option<Vec<u8>> {
    let clean: String = hex.chars().filter(|ch| !ch.is_ascii_whitespace()).collect();
    if clean.is_empty() {
        return Some(Vec::new());
    }
    let padded = if clean.len() % 2 == 0 {
        clean
    } else {
        format!("{clean}0")
    };
    let mut out = Vec::with_capacity(padded.len() / 2);
    for pair in padded.as_bytes().chunks_exact(2) {
        let s = std::str::from_utf8(pair).ok()?;
        out.push(u8::from_str_radix(s, 16).ok()?);
    }
    Some(out)
}

fn find_bytes(haystack: &[u8], needle: &[u8], from: usize) -> Option<usize> {
    if needle.is_empty() || from >= haystack.len() {
        return None;
    }
    haystack[from..]
        .windows(needle.len())
        .position(|window| window == needle)
        .map(|pos| from + pos)
}

fn rfind_bytes(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    if needle.is_empty() || haystack.len() < needle.len() {
        return None;
    }
    haystack
        .windows(needle.len())
        .rposition(|window| window == needle)
}

fn extract_pdf_text(bytes: &[u8]) -> Result<(String, Option<String>)> {
    if !bytes.starts_with(b"%PDF-") {
        return Err(Error::InvalidPath("文件头不是有效的 PDF 文档。".into()));
    }

    let mut decompressed_streams = Vec::new();
    let mut cmap = CMap::default();
    let mut pos = 0usize;

    while let Some(stream_idx) = find_bytes(bytes, b"stream", pos) {
        let header_start = stream_idx.saturating_sub(256);
        let dict_slice = &bytes[header_start..stream_idx];
        let dict_text = String::from_utf8_lossy(dict_slice);
        let is_image =
            dict_text.contains("/Subtype/Image") || dict_text.contains("/Subtype /Image");
        let is_flate = dict_text.contains("/FlateDecode");

        let mut data_start = stream_idx + b"stream".len();
        if bytes.get(data_start..data_start + 2) == Some(b"\r\n") {
            data_start += 2;
        } else if bytes.get(data_start) == Some(&b'\n') || bytes.get(data_start) == Some(&b'\r') {
            data_start += 1;
        }
        let Some(end_stream) = find_bytes(bytes, b"endstream", data_start) else {
            break;
        };
        let raw_stream = &bytes[data_start..end_stream];
        pos = end_stream + b"endstream".len();

        if is_image {
            continue;
        }

        let content = if is_flate {
            let trimmed = raw_stream
                .strip_suffix(b"\r\n")
                .or_else(|| raw_stream.strip_suffix(b"\n"))
                .unwrap_or(raw_stream);
            let mut decoder = ZlibDecoder::new(trimmed).take((MAX_UNCOMPRESSED_BYTES + 1) as u64);
            let mut buf = Vec::new();
            if decoder.read_to_end(&mut buf).is_ok() {
                if buf.len() > MAX_UNCOMPRESSED_BYTES {
                    buf.truncate(MAX_UNCOMPRESSED_BYTES);
                }
                buf
            } else {
                continue;
            }
        } else {
            raw_stream.to_vec()
        };

        let text_lossy = String::from_utf8_lossy(&content);
        if text_lossy.contains("beginbfchar") || text_lossy.contains("beginbfrange") {
            cmap.parse_into(&text_lossy);
        }
        if text_lossy.contains("BT") && text_lossy.contains("ET") {
            decompressed_streams.push(content);
        }
    }

    let mut pages_text = String::new();
    for stream in &decompressed_streams {
        let extracted = parse_pdf_content_stream(stream, &cmap);
        if !extracted.trim().is_empty() {
            pages_text.push_str(&extracted);
            pages_text.push('\n');
        }
    }
    let cleaned = collapse_blank_lines(&pages_text);
    if cleaned.is_empty() {
        return Ok((
            String::new(),
            Some("该 PDF 可能为扫描图片版或已加密，未能提取出可检索文本。".into()),
        ));
    }
    Ok((cleaned, None))
}

fn parse_pdf_content_stream(bytes: &[u8], cmap: &CMap) -> String {
    let mut out = String::new();
    let mut cursor = 0usize;
    let mut pending: Vec<Vec<u8>> = Vec::new();
    let mut in_text_object = false;

    while cursor < bytes.len() {
        let b = bytes[cursor];
        if b.is_ascii_whitespace() {
            cursor += 1;
            continue;
        }
        match b {
            b'(' => {
                let (lit, next) = read_pdf_literal(bytes, cursor + 1);
                pending.push(lit);
                cursor = next;
            }
            b'<' if bytes.get(cursor + 1) != Some(&b'<') => {
                if let Some(close) = find_bytes(bytes, b">", cursor + 1) {
                    if let Ok(hex) = std::str::from_utf8(&bytes[cursor + 1..close])
                        && let Some(decoded) = hex_to_bytes(hex)
                    {
                        pending.push(decoded);
                    }
                    cursor = close + 1;
                } else {
                    break;
                }
            }
            b'[' => {
                let (arr_items, next) = read_pdf_array(bytes, cursor + 1);
                pending.extend(arr_items);
                cursor = next;
            }
            b'%' => {
                while cursor < bytes.len() && bytes[cursor] != b'\n' && bytes[cursor] != b'\r' {
                    cursor += 1;
                }
            }
            _ => {
                let start = cursor;
                while cursor < bytes.len()
                    && !bytes[cursor].is_ascii_whitespace()
                    && !matches!(bytes[cursor], b'(' | b'<' | b'[' | b']' | b')' | b'%')
                {
                    cursor += 1;
                }
                let token = std::str::from_utf8(&bytes[start..cursor]).unwrap_or("");
                match token {
                    "BT" => {
                        in_text_object = true;
                        pending.clear();
                    }
                    "ET" => {
                        in_text_object = false;
                        out.push('\n');
                        pending.clear();
                    }
                    "Tj" | "TJ" if in_text_object => {
                        for chunk in pending.drain(..) {
                            out.push_str(&decode_pdf_bytes(&chunk, cmap));
                        }
                    }
                    "'" | "\"" if in_text_object => {
                        out.push('\n');
                        for chunk in pending.drain(..) {
                            out.push_str(&decode_pdf_bytes(&chunk, cmap));
                        }
                    }
                    "Td" | "TD" | "T*" | "Tm" if in_text_object => {
                        if !out.ends_with('\n') && !out.ends_with(' ') && !out.is_empty() {
                            out.push(' ');
                        }
                        pending.clear();
                    }
                    _ => {
                        if token
                            .chars()
                            .all(|c| !c.is_ascii_digit() && c != '-' && c != '.')
                        {
                            pending.clear();
                        }
                    }
                }
            }
        }
    }

    let _ = rfind_bytes(bytes, b"ET");
    out
}

fn read_pdf_literal(bytes: &[u8], mut i: usize) -> (Vec<u8>, usize) {
    let mut out = Vec::new();
    let mut depth = 1usize;
    while i < bytes.len() {
        let b = bytes[i];
        match b {
            b'\\' => {
                i += 1;
                if i >= bytes.len() {
                    break;
                }
                match bytes[i] {
                    b'n' => out.push(b'\n'),
                    b'r' => out.push(b'\r'),
                    b't' => out.push(b'\t'),
                    b'b' => out.push(0x08),
                    b'f' => out.push(0x0c),
                    b'(' | b')' | b'\\' => out.push(bytes[i]),
                    b'0'..=b'7' => {
                        let end = (i + 3).min(bytes.len());
                        let mut oct_end = i + 1;
                        while oct_end < end && matches!(bytes[oct_end], b'0'..=b'7') {
                            oct_end += 1;
                        }
                        if let Ok(val) = u8::from_str_radix(
                            std::str::from_utf8(&bytes[i..oct_end]).unwrap_or("40"),
                            8,
                        ) {
                            out.push(val);
                        }
                        i = oct_end;
                        continue;
                    }
                    other => out.push(other),
                }
                i += 1;
            }
            b'(' => {
                depth += 1;
                out.push(b'(');
                i += 1;
            }
            b')' => {
                depth -= 1;
                if depth == 0 {
                    return (out, i + 1);
                }
                out.push(b')');
                i += 1;
            }
            other => {
                out.push(other);
                i += 1;
            }
        }
    }
    (out, i)
}

fn read_pdf_array(bytes: &[u8], mut i: usize) -> (Vec<Vec<u8>>, usize) {
    let mut items = Vec::new();
    while i < bytes.len() {
        match bytes[i] {
            b']' => return (items, i + 1),
            b'(' => {
                let (lit, next) = read_pdf_literal(bytes, i + 1);
                items.push(lit);
                i = next;
            }
            b'<' if bytes.get(i + 1) != Some(&b'<') => {
                if let Some(close) = find_bytes(bytes, b">", i + 1) {
                    if let Ok(hex) = std::str::from_utf8(&bytes[i + 1..close])
                        && let Some(decoded) = hex_to_bytes(hex)
                    {
                        items.push(decoded);
                    }
                    i = close + 1;
                } else {
                    break;
                }
            }
            _ => i += 1,
        }
    }
    (items, i)
}

fn decode_pdf_bytes(bytes: &[u8], cmap: &CMap) -> String {
    if bytes.starts_with(&[0xfe, 0xff]) {
        let (cow, _, _) = encoding_rs::UTF_16BE.decode(&bytes[2..]);
        return cow.into_owned();
    }
    if let Some(mapped) = cmap.decode_hex_bytes(bytes) {
        return mapped;
    }
    bytes
        .iter()
        .map(|&b| match b {
            b'\r' | b'\n' | b'\t' | 0x20..=0x7e => b as char,
            0xa0..=0xff => char::from_u32(u32::from(b)).unwrap_or(' '),
            _ => ' ',
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use flate2::{Compression, write::ZlibEncoder};
    use std::io::Write;
    use zembla_core::work::Manifest;

    #[test]
    fn material_cache_is_bounded_and_keyed_by_content_and_format() {
        let mut cache = MaterialCache::default();
        let first = material_cache_key("pdf", b"first");
        let changed = material_cache_key("pdf", b"changed");
        let other_format = material_cache_key("txt", b"first");
        cache.insert(
            first.clone(),
            Arc::new(("正文".into(), Some("提示".into()))),
        );
        assert_eq!(cache.get(&first).unwrap().0, "正文");
        assert!(cache.get(&changed).is_none());
        assert!(cache.get(&other_format).is_none());
        for index in 0..MAX_CACHE_ENTRIES {
            cache.insert(index.to_string(), Arc::new(("文".into(), None)));
        }
        assert!(cache.get(&first).is_none());
        assert_eq!(cache.values.len(), MAX_CACHE_ENTRIES);
        cache.insert(
            "large".into(),
            Arc::new(("a".repeat(MAX_CACHE_BYTES + 1), None)),
        );
        assert!(cache.get("large").is_none());
    }

    #[test]
    fn material_pagination_reflects_updated_file_contents() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = crate::work::create_work(tmp.path(), "缓存测试", vec![]).unwrap();
        let root = WorkRoot::new(&dir).unwrap();
        let manifest: Manifest =
            serde_json::from_slice(&root.read(&WorkPath::new("zembla.json").unwrap()).unwrap())
                .unwrap();
        let path = WorkPath::new("资料/缓存测试.txt").unwrap();
        root.write(&path, "旧第一行\n旧第二行".as_bytes()).unwrap();
        let first = extract_material(&root, &manifest, &path, Some(1), Some(1)).unwrap();
        let second = extract_material(&root, &manifest, &path, Some(2), Some(2)).unwrap();
        assert_eq!(first.text.trim(), "旧第一行");
        assert_eq!(second.text.trim(), "旧第二行");
        root.write(&path, "新第一行\n新第二行".as_bytes()).unwrap();
        let updated = extract_material(&root, &manifest, &path, Some(2), Some(2)).unwrap();
        assert_eq!(updated.text.trim(), "新第二行");
    }

    fn build_minimal_docx(document_xml: &str) -> Vec<u8> {
        let name = b"word/document.xml";
        let payload = document_xml.as_bytes();
        let mut out = Vec::new();

        // Local file header (Stored method 0)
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
        out.extend_from_slice(name);
        out.extend_from_slice(payload);

        let cd_offset = out.len() as u32;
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
        out.extend_from_slice(&0u32.to_le_bytes());
        out.extend_from_slice(name);
        let cd_size = (out.len() as u32) - cd_offset;

        out.extend_from_slice(&[0x50, 0x4b, 0x05, 0x06]);
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&1u16.to_le_bytes());
        out.extend_from_slice(&1u16.to_le_bytes());
        out.extend_from_slice(&cd_size.to_le_bytes());
        out.extend_from_slice(&cd_offset.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out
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

    fn build_epub(
        opf_path: &str,
        manifest_items: &[(&str, &str)],
        spine: &[&str],
        chapters: &[(&str, &[u8])],
    ) -> Vec<u8> {
        let container = format!(
            r#"<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="{opf_path}" media-type="application/oebps-package+xml"/></rootfiles></container>"#
        );
        let mut opf = String::from(r#"<package xmlns="http://www.idpf.org/2007/opf"><manifest>"#);
        for (id, href) in manifest_items {
            opf.push_str(&format!(
                r#"<item id="{id}" href="{href}" media-type="application/xhtml+xml"/>"#
            ));
        }
        opf.push_str("</manifest><spine>");
        for idref in spine {
            opf.push_str(&format!(r#"<itemref idref="{idref}"/>"#));
        }
        opf.push_str("</spine></package>");
        let mut entries: Vec<(&str, &[u8])> = vec![
            ("META-INF/container.xml", container.as_bytes()),
            (opf_path, opf.as_bytes()),
        ];
        entries.extend_from_slice(chapters);
        build_zip(&entries)
    }

    #[test]
    fn extracts_epub_chapters_in_spine_order() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = crate::work::create_work(tmp.path(), "电子书", vec![]).unwrap();
        let root = WorkRoot::new(&dir).unwrap();
        let manifest: Manifest =
            serde_json::from_slice(&root.read(&WorkPath::new("zembla.json").unwrap()).unwrap())
                .unwrap();
        let epub = build_epub(
            "OEBPS/content.opf",
            &[
                ("chap1", "text/ch1.xhtml"),
                ("chap2", "text/ch%202.xhtml"),
                ("extra", "text/extra.xhtml"),
            ],
            &["chap2", "chap1"],
            &[
                (
                    "OEBPS/text/ch1.xhtml",
                    b"<html xmlns=\"http://www.w3.org/1999/xhtml\"><body><h1>\xe7\xac\xac\xe4\xb8\x80\xe7\xab\xa0</h1><p>\xe9\x9b\xa8\xe5\x9f\x8e&amp;\xe6\x97\xa7\xe4\xba\x8b</p></body></html>",
                ),
                (
                    "OEBPS/text/ch 2.xhtml",
                    b"<html xmlns=\"http://www.w3.org/1999/xhtml\"><body><h1>\xe7\xac\xac\xe4\xba\x8c\xe7\xab\xa0</h1><p>\xe7\xac\xac\xe4\xba\x8c\xe6\xae\xb5</p></body></html>",
                ),
                (
                    "OEBPS/text/extra.xhtml",
                    b"<html><body><p>\xe4\xb8\x8d\xe5\xba\x94\xe5\x87\xba\xe7\x8e\xb0</p></body></html>",
                ),
            ],
        );
        root.write(&WorkPath::new("资料/参考书.epub").unwrap(), &epub)
            .unwrap();
        let listed = list_materials(&root, &manifest, None).unwrap();
        assert_eq!(listed.len(), 1);
        assert!(listed[0].extractable);
        assert_eq!(listed[0].extension, "epub");
        let out = extract_material(
            &root,
            &manifest,
            &WorkPath::new("资料/参考书.epub").unwrap(),
            None,
            None,
        )
        .unwrap();
        let second = out.text.find("第二章").expect("第二章");
        let first = out.text.find("第一章").expect("第一章");
        assert!(second < first, "spine order not preserved: {}", out.text);
        assert!(out.text.contains("雨城&旧事"), "{}", out.text);
        assert!(!out.text.contains("不应出现"));
    }

    #[test]
    fn extracts_epub_with_relative_opf_paths_and_reports_pagination() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = crate::work::create_work(tmp.path(), "相对路径", vec![]).unwrap();
        let root = WorkRoot::new(&dir).unwrap();
        let manifest: Manifest =
            serde_json::from_slice(&root.read(&WorkPath::new("zembla.json").unwrap()).unwrap())
                .unwrap();
        let epub = build_epub(
            "OEBPS/content.opf",
            &[("c1", "../Text/ch1.xhtml")],
            &["c1"],
            &[(
                "Text/ch1.xhtml",
                b"<html><body><p>\xe7\xac\xac\xe4\xb8\x80\xe8\xa1\x8c</p><p>\xe7\xac\xac\xe4\xba\x8c\xe8\xa1\x8c</p></body></html>",
            )],
        );
        root.write(&WorkPath::new("资料/路径.epub").unwrap(), &epub)
            .unwrap();
        let all = extract_material(
            &root,
            &manifest,
            &WorkPath::new("资料/路径.epub").unwrap(),
            None,
            None,
        )
        .unwrap();
        assert!(all.text.contains("第一行"));
        let second_only = extract_material(
            &root,
            &manifest,
            &WorkPath::new("资料/路径.epub").unwrap(),
            Some(2),
            Some(2),
        )
        .unwrap();
        assert_eq!(second_only.text.trim(), "第二行");
    }

    #[test]
    fn rejects_broken_or_encrypted_epub_with_readable_messages() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = crate::work::create_work(tmp.path(), "损坏电子书", vec![]).unwrap();
        let root = WorkRoot::new(&dir).unwrap();
        let manifest: Manifest =
            serde_json::from_slice(&root.read(&WorkPath::new("zembla.json").unwrap()).unwrap())
                .unwrap();
        root.create_dir_all(&WorkPath::new("资料").unwrap())
            .unwrap();

        let no_container = build_zip(&[("mimetype", b"application/epub+zip")]);
        root.write(&WorkPath::new("资料/缺容器.epub").unwrap(), &no_container)
            .unwrap();
        let err = extract_material(
            &root,
            &manifest,
            &WorkPath::new("资料/缺容器.epub").unwrap(),
            None,
            None,
        )
        .unwrap_err();
        assert!(err.to_string().contains("EPUB") || err.to_string().contains("container.xml"));

        let missing_opf = build_zip(&[(
            "META-INF/container.xml",
            br#"<container><rootfiles><rootfile full-path="OEBPS/missing.opf"/></rootfiles></container>"#,
        )]);
        root.write(&WorkPath::new("资料/缺清单.epub").unwrap(), &missing_opf)
            .unwrap();
        let err = extract_material(
            &root,
            &manifest,
            &WorkPath::new("资料/缺清单.epub").unwrap(),
            None,
            None,
        )
        .unwrap_err();
        assert!(err.to_string().contains("EPUB"));

        let encrypted = build_zip(&[
            (
                "META-INF/container.xml",
                br#"<container><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>"#,
            ),
            (
                "META-INF/encryption.xml",
                br#"<encryption><EncryptedData><EncryptionMethod Algorithm="http://www.w3.org/2001/04/xmlenc#aes128-cbc"/><CipherData><CipherReference URI="OEBPS/text/ch1.xhtml"/></CipherData></EncryptedData></encryption>"#,
            ),
        ]);
        root.write(&WorkPath::new("资料/加密.epub").unwrap(), &encrypted)
            .unwrap();
        let err = extract_material(
            &root,
            &manifest,
            &WorkPath::new("资料/加密.epub").unwrap(),
            None,
            None,
        )
        .unwrap_err();
        assert!(err.to_string().contains("加密") || err.to_string().contains("DRM"));

        let missing_spine = build_zip(&[
            (
                "META-INF/container.xml",
                br#"<container><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>"#,
            ),
            (
                "OEBPS/content.opf",
                br#"<package><manifest><item id="a" href="a.xhtml"/></manifest><spine></spine></package>"#,
            ),
        ]);
        root.write(&WorkPath::new("资料/缺章节.epub").unwrap(), &missing_spine)
            .unwrap();
        let err = extract_material(
            &root,
            &manifest,
            &WorkPath::new("资料/缺章节.epub").unwrap(),
            None,
            None,
        )
        .unwrap_err();
        assert!(err.to_string().contains("spine") || err.to_string().contains("EPUB"));
    }

    #[test]
    fn extracts_epub_with_font_obfuscation_warning() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = crate::work::create_work(tmp.path(), "字体混淆", vec![]).unwrap();
        let root = WorkRoot::new(&dir).unwrap();
        let manifest: Manifest =
            serde_json::from_slice(&root.read(&WorkPath::new("zembla.json").unwrap()).unwrap())
                .unwrap();
        let mut entries: Vec<(&str, &[u8])> = vec![
            (
                "META-INF/encryption.xml",
                br#"<encryption><EncryptedData><EncryptionMethod Algorithm="http://www.idpf.org/2008/embedding"/><CipherReference URI="OEBPS/fonts/a.ttf"/></EncryptedData></encryption>"#,
            ),
        ];
        entries.push((
            "META-INF/container.xml",
            br#"<container><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>"#,
        ));
        entries.push((
            "OEBPS/content.opf",
            br#"<package><manifest><item id="c1" href="text/ch1.xhtml"/></manifest><spine><itemref idref="c1"/></spine></package>"#,
        ));
        entries.push((
            "OEBPS/text/ch1.xhtml",
            b"<html><body><p>\xe6\xad\xa3\xe6\x96\x87\xe5\x8f\xaf\xe8\xaf\xbb</p></body></html>",
        ));
        let combined = build_zip(&entries);
        root.write(&WorkPath::new("资料/字体混淆.epub").unwrap(), &combined)
            .unwrap();
        let out = extract_material(
            &root,
            &manifest,
            &WorkPath::new("资料/字体混淆.epub").unwrap(),
            None,
            None,
        )
        .unwrap();
        assert!(out.text.contains("正文可读"), "{}", out.text);
        assert!(out.warning.is_some());
    }

    #[test]
    fn lists_epub_and_images_with_extractable_flags() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = crate::work::create_work(tmp.path(), "格式列表", vec![]).unwrap();
        let root = WorkRoot::new(&dir).unwrap();
        let manifest: Manifest =
            serde_json::from_slice(&root.read(&WorkPath::new("zembla.json").unwrap()).unwrap())
                .unwrap();
        root.create_dir_all(&WorkPath::new("资料/附件").unwrap())
            .unwrap();
        root.write(&WorkPath::new("资料/附件/图.png").unwrap(), b"png")
            .unwrap();
        let epub = build_epub(
            "OEBPS/content.opf",
            &[("c1", "ch1.xhtml")],
            &["c1"],
            &[(
                "OEBPS/ch1.xhtml",
                b"<html><body><p>\xe9\x99\x84\xe4\xbb\xb6\xe7\x94\xb5\xe5\xad\x90\xe4\xb9\xa6</p></body></html>",
            )],
        );
        root.write(&WorkPath::new("资料/附件/书.epub").unwrap(), &epub)
            .unwrap();
        let items = list_materials(&root, &manifest, None).unwrap();
        let epub = items.iter().find(|i| i.extension == "epub").unwrap();
        assert!(epub.extractable);
        let extracted = extract_material(
            &root,
            &manifest,
            &WorkPath::new("资料/附件/书.epub").unwrap(),
            None,
            None,
        )
        .unwrap();
        assert!(extracted.text.contains("附件电子书"));
        let image = items.iter().find(|i| i.extension == "png").unwrap();
        assert!(!image.extractable);
    }

    fn build_minimal_pdf(stream_content: &str) -> Vec<u8> {
        let mut encoder = ZlibEncoder::new(Vec::new(), Compression::default());
        encoder.write_all(stream_content.as_bytes()).unwrap();
        let compressed = encoder.finish().unwrap();

        let mut pdf = Vec::new();
        pdf.extend_from_slice(b"%PDF-1.4\n1 0 obj\n<< /Length ");
        pdf.extend_from_slice(compressed.len().to_string().as_bytes());
        pdf.extend_from_slice(b" /Filter /FlateDecode >>\nstream\n");
        pdf.extend_from_slice(&compressed);
        pdf.extend_from_slice(b"\nendstream\nendobj\n%%EOF\n");
        pdf
    }

    #[test]
    fn lists_and_extracts_txt_html_rtf_docx_and_pdf_materials() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = crate::work::create_work(tmp.path(), "多格式资料", vec![]).unwrap();
        let root = WorkRoot::new(&dir).unwrap();
        let manifest: Manifest =
            serde_json::from_slice(&root.read(&WorkPath::new("zembla.json").unwrap()).unwrap())
                .unwrap();

        root.create_dir_all(&WorkPath::new("资料/剪报").unwrap())
            .unwrap();
        root.create_dir_all(&WorkPath::new("资料/历史").unwrap())
            .unwrap();

        let gbk_txt = encoding_rs::GB18030
            .encode("第一行：雨城旧报\r\n第二行：南门茶馆\r\n")
            .0;
        root.write(&WorkPath::new("资料/剪报/旧报.txt").unwrap(), &gbk_txt)
            .unwrap();
        root.write(
            &WorkPath::new("资料/网页.html").unwrap(),
            b"<html><body><script>bad()</script><h1>Arch</h1><p>Note one.</p></body></html>",
        )
        .unwrap();
        root.write(
            &WorkPath::new("资料/笔记.rtf").unwrap(),
            br"{\rtf1\ansi{\fonttbl{\f0 SimSun;}}\u38632?\u22478?\par Hello RTF}",
        )
        .unwrap();
        let docx = build_minimal_docx(
            r#"<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>档案第一段</w:t></w:r></w:p><w:p><w:r><w:t>第二段</w:t></w:r></w:p></w:body></w:document>"#,
        );
        root.write(&WorkPath::new("资料/设定备份.docx").unwrap(), &docx)
            .unwrap();

        let pdf = build_minimal_pdf(
            "BT /F1 12 Tf 72 720 Td (Rainy City Archive) Tj T* [(Chapter ) 10 (One)] TJ ET",
        );
        root.write(&WorkPath::new("资料/历史/文献.pdf").unwrap(), &pdf)
            .unwrap();
        let empty_pdf = build_minimal_pdf("q 100 0 0 100 0 0 cm /Im0 Do Q");
        root.write(&WorkPath::new("资料/扫描件.pdf").unwrap(), &empty_pdf)
            .unwrap();

        let all = list_materials(&root, &manifest, None).unwrap();
        assert_eq!(all.len(), 6);
        let filtered = list_materials(&root, &manifest, Some("剪报")).unwrap();
        assert_eq!(filtered.len(), 1);
        assert_eq!(filtered[0].extension, "txt");

        let txt_out = extract_material(
            &root,
            &manifest,
            &WorkPath::new("资料/剪报/旧报.txt").unwrap(),
            Some(2),
            Some(2),
        )
        .unwrap();
        assert!(txt_out.text.contains("第二行：南门茶馆"));
        assert_eq!(txt_out.start_line, 2);

        let html_out = extract_material(
            &root,
            &manifest,
            &WorkPath::new("资料/网页.html").unwrap(),
            None,
            None,
        )
        .unwrap();
        assert!(html_out.text.contains("Arch"));
        assert!(!html_out.text.contains("bad()"));

        let rtf_out = extract_material(
            &root,
            &manifest,
            &WorkPath::new("资料/笔记.rtf").unwrap(),
            None,
            None,
        )
        .unwrap();
        assert!(rtf_out.text.contains("雨城"));
        assert!(rtf_out.text.contains("Hello RTF"));

        let docx_out = extract_material(
            &root,
            &manifest,
            &WorkPath::new("资料/设定备份.docx").unwrap(),
            None,
            None,
        )
        .unwrap();
        assert!(docx_out.text.contains("档案第一段"));
        assert!(docx_out.text.contains("第二段"));

        let pdf_out = extract_material(
            &root,
            &manifest,
            &WorkPath::new("资料/历史/文献.pdf").unwrap(),
            None,
            None,
        )
        .unwrap();
        assert!(pdf_out.text.contains("Rainy City Archive"));
        assert!(pdf_out.text.contains("Chapter One"));
        assert!(pdf_out.warning.is_none());

        let scan_out = extract_material(
            &root,
            &manifest,
            &WorkPath::new("资料/扫描件.pdf").unwrap(),
            None,
            None,
        )
        .unwrap();
        assert!(scan_out.text.is_empty());
        assert!(scan_out.warning.is_some());

        // 禁止用 extract_material 读取资料区以外的文件
        assert!(
            extract_material(
                &root,
                &manifest,
                &WorkPath::new("zembla.json").unwrap(),
                None,
                None
            )
            .is_err()
        );
    }
}
