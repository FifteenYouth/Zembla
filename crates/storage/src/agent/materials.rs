use crate::{Error, Result, agent::slice_text_lines, file_io::normalize_to_lf, work_fs::WorkRoot};
use chardetng::EncodingDetector;
use flate2::read::{DeflateDecoder, ZlibDecoder};
use quick_xml::{Reader, events::Event};
use std::{
    collections::HashMap,
    io::{ErrorKind, Read},
};
use zembla_core::{naming::comparison_key, path::WorkPath, work::Manifest};

const MAX_MATERIAL_BYTES: usize = 20 * 1024 * 1024;
const MAX_UNCOMPRESSED_BYTES: usize = 16 * 1024 * 1024;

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
            return path.split('/').nth(root_depth).map(str::to_owned);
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
    validate_material_path(manifest, path)?;
    let bytes = root.read(path)?;
    if bytes.len() > MAX_MATERIAL_BYTES {
        return Err(Error::InvalidPath(format!(
            "资料文件「{}」超过 20 MiB 文本提取上限。",
            path.as_str()
        )));
    }
    let size_bytes = u64::try_from(bytes.len()).unwrap_or(u64::MAX);
    let ext = extension_of(path.as_str());

    let (raw_text, warning) = match ext.as_str() {
        "md" | "txt" | "csv" | "tsv" | "json" | "log" => (decode_text_bytes(&bytes)?, None),
        "html" | "htm" | "xml" => {
            let decoded = decode_text_bytes(&bytes)?;
            (extract_markup_text(&decoded), None)
        }
        "rtf" => (extract_rtf_text(&bytes)?, None),
        "docx" => (extract_docx_text(&bytes)?, None),
        "pdf" => extract_pdf_text(&bytes)?,
        _ => {
            return Err(Error::InvalidPath(format!(
                "暂不支持提取 .{ext} 格式文件，目前支持 txt / md / csv / json / html / xml / rtf / docx / pdf。"
            )));
        }
    };

    let normalized = normalize_to_lf(&raw_text);
    let (sliced, total_lines, start, end, truncated) =
        slice_text_lines(&normalized, start_line, end_line);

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
                if let Ok(unescaped) = text.xml_content() {
                    out.push_str(&unescaped);
                }
            }
            Ok(Event::CData(text)) if ignore_depth == 0 => {
                out.push_str(&String::from_utf8_lossy(text.as_ref()));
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

fn read_zip_entry(zip_bytes: &[u8], target_name: &str) -> Result<Option<Vec<u8>>> {
    let search_start = zip_bytes.len().saturating_sub(65_536 + 22);
    let mut eocd_pos = None;
    for pos in (search_start..=zip_bytes.len().saturating_sub(22)).rev() {
        if zip_bytes.get(pos..pos + 4) == Some(&[0x50, 0x4b, 0x05, 0x06]) {
            eocd_pos = Some(pos);
            break;
        }
    }
    let eocd = eocd_pos.ok_or_else(|| Error::InvalidPath("DOCX 压缩包结构无效。".into()))?;
    let total_entries = read_u16_le(zip_bytes, eocd + 10)
        .ok_or_else(|| Error::InvalidPath("DOCX 中央目录计数无效。".into()))?
        as usize;
    let cd_offset = read_u32_le(zip_bytes, eocd + 16)
        .ok_or_else(|| Error::InvalidPath("DOCX 中央目录偏移无效。".into()))?
        as usize;

    let mut cursor = cd_offset;
    for _ in 0..total_entries {
        if zip_bytes.get(cursor..cursor + 4) != Some(&[0x50, 0x4b, 0x01, 0x02]) {
            break;
        }
        let method = read_u16_le(zip_bytes, cursor + 10).unwrap_or(u16::MAX);
        let compressed_size = read_u32_le(zip_bytes, cursor + 20).unwrap_or(0) as usize;
        let name_len = read_u16_le(zip_bytes, cursor + 28).unwrap_or(0) as usize;
        let extra_len = read_u16_le(zip_bytes, cursor + 30).unwrap_or(0) as usize;
        let comment_len = read_u16_le(zip_bytes, cursor + 32).unwrap_or(0) as usize;
        let local_offset = read_u32_le(zip_bytes, cursor + 42).unwrap_or(0) as usize;

        let name_start = cursor + 46;
        let name_bytes = zip_bytes
            .get(name_start..name_start + name_len)
            .ok_or_else(|| Error::InvalidPath("DOCX 文件名读取越界。".into()))?;
        let name = std::str::from_utf8(name_bytes).unwrap_or("");
        cursor = name_start + name_len + extra_len + comment_len;

        if name != target_name {
            continue;
        }
        if zip_bytes.get(local_offset..local_offset + 4) != Some(&[0x50, 0x4b, 0x03, 0x04]) {
            return Err(Error::InvalidPath("DOCX 本地文件头损坏。".into()));
        }
        let local_name_len = read_u16_le(zip_bytes, local_offset + 26).unwrap_or(0) as usize;
        let local_extra_len = read_u16_le(zip_bytes, local_offset + 28).unwrap_or(0) as usize;
        let data_start = local_offset + 30 + local_name_len + local_extra_len;
        let compressed = zip_bytes
            .get(data_start..data_start + compressed_size)
            .ok_or_else(|| Error::InvalidPath("DOCX 压缩数据读取越界。".into()))?;

        return match method {
            0 => Ok(Some(
                compressed[..compressed.len().min(MAX_UNCOMPRESSED_BYTES)].to_vec(),
            )),
            8 => {
                let mut decoder =
                    DeflateDecoder::new(compressed).take((MAX_UNCOMPRESSED_BYTES + 1) as u64);
                let mut out = Vec::new();
                decoder
                    .read_to_end(&mut out)
                    .map_err(|_| Error::InvalidPath("无法解压 DOCX 文档内容。".into()))?;
                if out.len() > MAX_UNCOMPRESSED_BYTES {
                    out.truncate(MAX_UNCOMPRESSED_BYTES);
                }
                Ok(Some(out))
            }
            _ => Err(Error::InvalidPath(format!(
                "DOCX 使用了暂不支持的压缩方式（{method}）。"
            ))),
        };
    }

    Ok(None)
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
