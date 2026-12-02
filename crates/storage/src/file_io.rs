//! 受管文件读取、保存（含 `baseHash` 校验与换行/BOM 还原）与正文按需创建（T3.1）。

use crate::{
    Error, Result,
    db::WorkDb,
    encoding::{LineEnding, detect_text},
    index::{LinkTargetIndex, Resolution, get_file_by_path, scan_work},
    snapshots::insert_snapshot_with_blob,
    work_fs::WorkRoot,
};
use rusqlite::params;
use zembla_core::{
    links::parse as parse_links,
    naming::comparison_key,
    path::WorkPath,
    tree::{extract_frontmatter_summary, split_stem_number},
    work::Manifest,
};

/// 打开文件返回给编辑器的载荷。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OpenedFile {
    pub file_id: String,
    pub path: WorkPath,
    pub content: Option<String>,
    pub base_hash: String,
    pub encoding: String,
    pub has_bom: bool,
    pub line_ending: LineEnding,
    pub read_only: bool,
}

/// 保存文件的结果（由命令层决定是否进一步触发快照记录）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SaveFileOutcome {
    pub file_id: String,
    pub path: WorkPath,
    pub new_hash: String,
    pub written_bytes: Vec<u8>,
    pub bytes_written: bool,
    pub saved_at: String,
}

/// 将文本中的 `\r\n` 与孤立 `\r` 统一规范化为 `\n` 供编辑器使用。
pub fn normalize_to_lf(text: &str) -> String {
    if !text.contains('\r') {
        return text.to_owned();
    }
    text.replace("\r\n", "\n").replace('\r', "\n")
}

/// 按记录的 BOM 与换行风格还原待写入磁盘的精确字节。
pub fn reconstruct_bytes(lf_text: &str, has_bom: bool, line_ending: LineEnding) -> Vec<u8> {
    let normalized = normalize_to_lf(lf_text);
    let body = match line_ending {
        LineEnding::Crlf => normalized.replace('\n', "\r\n"),
        LineEnding::Lf => normalized,
    };
    let mut out = Vec::with_capacity(body.len() + if has_bom { 3 } else { 0 });
    if has_bom {
        out.extend_from_slice(&[0xEF, 0xBB, 0xBF]);
    }
    out.extend_from_slice(body.as_bytes());
    out
}

/// 打开受管文本文件：只读磁盘，检测编码/BOM/换行风格并返回 `base_hash`。
pub fn open_file(
    work_root: &WorkRoot,
    db: &WorkDb,
    manifest: &Manifest,
    path: &WorkPath,
) -> Result<OpenedFile> {
    let bytes = work_root.read(path)?;
    let base_hash = blake3::hash(&bytes).to_hex().to_string();
    let detected = detect_text(&bytes);
    let file_id = ensure_file_indexed(work_root, db, manifest, path)?;

    Ok(OpenedFile {
        file_id,
        path: path.clone(),
        content: detected.text.map(|t| normalize_to_lf(&t)),
        base_hash,
        encoding: detected.encoding.to_owned(),
        has_bom: detected.has_bom,
        line_ending: detected.line_ending,
        read_only: detected.read_only,
    })
}

/// 校验 `base_hash` 后保存文本文件；未修改内容时不重写磁盘字节，保留原有换行风格与 BOM。
pub fn save_file(
    work_root: &WorkRoot,
    db: &WorkDb,
    manifest: &Manifest,
    path: &WorkPath,
    content: &str,
    expected_base_hash: &str,
) -> Result<SaveFileOutcome> {
    let current_bytes = match work_root.read(path) {
        Ok(bytes) => bytes,
        Err(Error::Io(err)) if err.kind() == std::io::ErrorKind::NotFound => {
            return Err(Error::Conflict(
                "文件在磁盘上已被移动或删除，无法直接保存。".into(),
            ));
        }
        Err(err) => return Err(err),
    };
    let current_hash = blake3::hash(&current_bytes).to_hex().to_string();
    if current_hash != expected_base_hash {
        return Err(Error::Conflict(
            "文件已被外部修改，当前编辑内容与磁盘不一致。".into(),
        ));
    }

    let detected = detect_text(&current_bytes);
    if detected.read_only {
        return Err(Error::InvalidPath(
            "当前文件不是有效的 UTF-8 编码，请先转换为 UTF-8 后再编辑。".into(),
        ));
    }

    let file_id = ensure_file_indexed(work_root, db, manifest, path)?;
    let saved_at = crate::work::current_utc()?;
    let disk_lf = normalize_to_lf(detected.text.as_deref().unwrap_or(""));
    let next_lf = normalize_to_lf(content);

    if disk_lf == next_lf {
        return Ok(SaveFileOutcome {
            file_id,
            path: path.clone(),
            new_hash: current_hash,
            written_bytes: current_bytes,
            bytes_written: false,
            saved_at,
        });
    }

    let final_bytes = reconstruct_bytes(&next_lf, detected.has_bom, detected.line_ending);
    work_root.write(path, &final_bytes)?;
    let new_hash = blake3::hash(&final_bytes).to_hex().to_string();
    let mtime_ns = work_root.modified_ns(path)?;

    update_file_hash_and_links(
        work_root, db, manifest, &file_id, path, &new_hash, mtime_ns, &next_lf,
    )?;

    Ok(SaveFileOutcome {
        file_id,
        path: path.clone(),
        new_hash,
        written_bytes: final_bytes,
        bytes_written: true,
        saved_at,
    })
}

/// 首次打开尚无正文文件的章节时，按大纲叶子路径在 `正文/` 下原子创建初始正文文件并打开。
pub fn create_manuscript_for_outline(
    work_root: &WorkRoot,
    db: &WorkDb,
    manifest: &Manifest,
    outline_path: &WorkPath,
) -> Result<OpenedFile> {
    let rel = strip_group_prefix(outline_path.as_str(), &manifest.groups.outline)
        .ok_or_else(|| Error::InvalidPath("所选文件不属于大纲目录。".into()))?;
    if !ends_with_ascii_ci(rel, ".md")
        || rel.eq_ignore_ascii_case("_大纲.md")
        || ends_with_ascii_ci(rel, "/_大纲.md")
    {
        return Err(Error::InvalidPath(
            "只有章节叶子节点才能创建对应正文文件。".into(),
        ));
    }

    let ms_path = WorkPath::new(format!("{}/{}", manifest.groups.manuscript, rel))?;
    if !work_root.exists_exact_case(&ms_path)? {
        // 确保父级正文文件夹存在。
        if let Some((parent, _)) = ms_path.as_str().rsplit_once('/') {
            let parent_wp = WorkPath::new(parent)?;
            work_root.create_dir_all(&parent_wp)?;
        }
        let title = resolve_chapter_display_title(work_root, outline_path, rel);
        let initial = format!("# {title}\n\n");
        work_root.write(&ms_path, initial.as_bytes())?;
        scan_work(work_root, db, manifest)?;
    }

    open_file(work_root, db, manifest, &ms_path)
}

/// 将非 UTF-8 文本文件转换为 UTF-8（转换前先把原始字节存进 `external` 快照，再原子写入）。
pub fn convert_file_to_utf8(
    work_root: &WorkRoot,
    db: &WorkDb,
    manifest: &Manifest,
    path: &WorkPath,
) -> Result<OpenedFile> {
    let raw_bytes = work_root.read(path)?;
    let detected = detect_text(&raw_bytes);
    if !detected.read_only {
        return open_file(work_root, db, manifest, path);
    }
    let Some(decoded_text) = detected.text else {
        return Err(Error::InvalidPath(
            "无法识别该文件的字符编码，不能自动转换为 UTF-8。".into(),
        ));
    };

    let file_id = ensure_file_indexed(work_root, db, manifest, path)?;
    let orig_hash = blake3::hash(&raw_bytes).to_hex().to_string();
    let now_utc = crate::work::current_utc()?;
    insert_snapshot_with_blob(
        db,
        &file_id,
        &raw_bytes,
        &now_utc,
        "external",
        Some("转换为 UTF-8 前原始编码备份"),
        Some(&orig_hash),
    )?;

    let final_bytes = reconstruct_bytes(&decoded_text, false, detected.line_ending);
    work_root.write(path, &final_bytes)?;
    let new_hash = blake3::hash(&final_bytes).to_hex().to_string();
    let mtime_ns = work_root.modified_ns(path)?;
    let lf_text = normalize_to_lf(&decoded_text);
    update_file_hash_and_links(
        work_root, db, manifest, &file_id, path, &new_hash, mtime_ns, &lf_text,
    )?;

    open_file(work_root, db, manifest, path)
}

pub(crate) fn ensure_file_indexed(
    work_root: &WorkRoot,
    db: &WorkDb,
    manifest: &Manifest,
    path: &WorkPath,
) -> Result<String> {
    if let Some(found) = get_file_by_path(db, path)?
        && found.deleted_at.is_none()
    {
        return Ok(found.id);
    }
    scan_work(work_root, db, manifest)?;
    get_file_by_path(db, path)?
        .filter(|f| f.deleted_at.is_none())
        .map(|f| f.id)
        .ok_or_else(|| Error::DbState(format!("无法在索引中定位文件：{}", path.as_str())))
}

#[allow(clippy::too_many_arguments)]
fn update_file_hash_and_links(
    work_root: &WorkRoot,
    db: &WorkDb,
    manifest: &Manifest,
    file_id: &str,
    path: &WorkPath,
    new_hash: &str,
    mtime_ns: i64,
    text: &str,
) -> Result<()> {
    let is_md = ends_with_ascii_ci(path.as_str(), ".md");
    let parsed_links = if is_md {
        let index = LinkTargetIndex::from_work(work_root, db, manifest)?;
        let spans = parse_links(text);
        let mut resolved = Vec::with_capacity(spans.len());
        for span in spans {
            let target_id = match index.resolve(&span.target) {
                Resolution::Resolved(id) => Some(id),
                Resolution::Ambiguous(_) | Resolution::Unresolved => None,
            };
            resolved.push((span.target, target_id, span.byte_start, span.byte_end));
        }
        Some(resolved)
    } else {
        None
    };

    db.with_conn(|conn| {
        let tx = conn.transaction()?;
        tx.execute(
            "UPDATE files SET content_hash = ?1, mtime_ns = ?2, deleted_at = NULL WHERE id = ?3",
            params![new_hash, mtime_ns, file_id],
        )?;
        if let Some(links) = parsed_links {
            tx.execute("DELETE FROM links WHERE source_id = ?1", [file_id])?;
            let mut insert_stmt = tx.prepare(
                "INSERT INTO links (source_id, target_text, target_id, byte_start, byte_end)
                 VALUES (?1, ?2, ?3, ?4, ?5)",
            )?;
            for (target_text, target_id, start, end) in links {
                let s_i64 = i64::try_from(start).unwrap_or(0);
                let e_i64 = i64::try_from(end).unwrap_or(0);
                insert_stmt.execute(params![file_id, target_text, target_id, s_i64, e_i64])?;
            }
        }
        tx.commit()?;
        Ok(())
    })
}

fn resolve_chapter_display_title(
    work_root: &WorkRoot,
    outline_path: &WorkPath,
    rel: &str,
) -> String {
    if let Ok(bytes) = work_root.read_head(outline_path, 4096)
        && let Some(title) = extract_frontmatter_summary(&String::from_utf8_lossy(&bytes)).title
    {
        return title;
    }
    let file_name = rel.rsplit('/').next().unwrap_or(rel);
    let no_ext = file_name.strip_suffix(".md").unwrap_or(file_name);
    let (_, display) = split_stem_number(no_ext);
    display.to_owned()
}

fn strip_group_prefix<'a>(path: &'a str, group: &str) -> Option<&'a str> {
    let group_segs: Vec<String> = group
        .split(['/', '\\'])
        .filter(|s| !s.is_empty())
        .map(comparison_key)
        .collect();
    if group_segs.is_empty() {
        return None;
    }
    let mut byte_offset = 0usize;
    for (idx, expected) in group_segs.iter().enumerate() {
        let rest = &path[byte_offset..];
        let seg_end = rest.find('/')?;
        let seg = &rest[..seg_end];
        if comparison_key(seg) != *expected {
            return None;
        }
        byte_offset += seg_end + 1;
        if idx + 1 == group_segs.len() {
            return Some(&path[byte_offset..]);
        }
    }
    None
}

fn ends_with_ascii_ci(value: &str, suffix: &str) -> bool {
    let v_len = value.len();
    let s_len = suffix.len();
    v_len > s_len
        && value.is_char_boundary(v_len - s_len)
        && value[v_len - s_len..].eq_ignore_ascii_case(suffix)
}

/// 外部修改冲突的三种解决方式（见 `docs/plan/04-存储与快照.md` 第 2.4 节）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ConflictResolution {
    /// 保留编辑器内容覆盖磁盘（覆盖前把磁盘外部版本存入 `external` 快照）。
    KeepEditor,
    /// 采用磁盘内容放弃未保存修改（重载前把编辑器内容存入 `external` 快照）。
    UseDisk,
    /// 两边都保留：磁盘外部版本另存为 `文件名.外部修改.md`，编辑器内容写入原文件。
    KeepBoth,
}

/// 解决外部修改冲突后的返回载荷。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ConflictResolveOutcome {
    pub opened: OpenedFile,
    /// 仅 `KeepBoth` 时返回另存出来的外部修改副本路径。
    pub saved_copy_path: Option<WorkPath>,
    pub saved_at: String,
}

/// 按用户选择的三种方式之一安全解决外部修改冲突（每条路径均先留存快照，绝不静默丢稿）。
pub fn resolve_file_conflict(
    work_root: &WorkRoot,
    db: &WorkDb,
    manifest: &Manifest,
    path: &WorkPath,
    editor_content: &str,
    resolution: ConflictResolution,
) -> Result<ConflictResolveOutcome> {
    let saved_at = crate::work::current_utc()?;
    let disk_bytes_opt = match work_root.read(path) {
        Ok(b) => Some(b),
        Err(Error::Io(e)) if e.kind() == std::io::ErrorKind::NotFound => None,
        Err(e) => return Err(e),
    };

    match resolution {
        ConflictResolution::UseDisk => {
            if let Some(ref disk_bytes) = disk_bytes_opt {
                let detected = detect_text(disk_bytes);
                let file_id = ensure_file_indexed(work_root, db, manifest, path)?;
                let editor_bytes =
                    reconstruct_bytes(editor_content, detected.has_bom, detected.line_ending);
                let editor_hash = blake3::hash(&editor_bytes).to_hex().to_string();
                insert_snapshot_with_blob(
                    db,
                    &file_id,
                    &editor_bytes,
                    &saved_at,
                    "external",
                    Some("采用磁盘版本前的编辑器内容"),
                    Some(&editor_hash),
                )?;
            }
            let opened = open_file(work_root, db, manifest, path)?;
            Ok(ConflictResolveOutcome {
                opened,
                saved_copy_path: None,
                saved_at,
            })
        }
        ConflictResolution::KeepEditor => {
            let (has_bom, line_ending) = match disk_bytes_opt.as_deref() {
                Some(bytes) => {
                    let detected = detect_text(bytes);
                    let file_id = ensure_file_indexed(work_root, db, manifest, path)?;
                    let disk_hash = blake3::hash(bytes).to_hex().to_string();
                    insert_snapshot_with_blob(
                        db,
                        &file_id,
                        bytes,
                        &saved_at,
                        "external",
                        Some("保留编辑器内容前的磁盘外部版本"),
                        Some(&disk_hash),
                    )?;
                    (detected.has_bom, detected.line_ending)
                }
                None => (false, LineEnding::Lf),
            };

            let next_lf = normalize_to_lf(editor_content);
            let final_bytes = reconstruct_bytes(&next_lf, has_bom, line_ending);
            work_root.write(path, &final_bytes)?;
            let file_id = ensure_file_indexed(work_root, db, manifest, path)?;
            let new_hash = blake3::hash(&final_bytes).to_hex().to_string();
            let mtime_ns = work_root.modified_ns(path)?;
            update_file_hash_and_links(
                work_root, db, manifest, &file_id, path, &new_hash, mtime_ns, &next_lf,
            )?;
            let opened = open_file(work_root, db, manifest, path)?;
            Ok(ConflictResolveOutcome {
                opened,
                saved_copy_path: None,
                saved_at,
            })
        }
        ConflictResolution::KeepBoth => {
            let mut saved_copy_path = None;
            let (has_bom, line_ending) = match disk_bytes_opt.as_deref() {
                Some(bytes) => {
                    let detected = detect_text(bytes);
                    let file_id = ensure_file_indexed(work_root, db, manifest, path)?;
                    let disk_hash = blake3::hash(bytes).to_hex().to_string();
                    insert_snapshot_with_blob(
                        db,
                        &file_id,
                        bytes,
                        &saved_at,
                        "external",
                        Some("两边都保留时的磁盘外部版本"),
                        Some(&disk_hash),
                    )?;
                    let copy_path = allocate_external_copy_path(work_root, path)?;
                    work_root.write(&copy_path, bytes)?;
                    saved_copy_path = Some(copy_path);
                    (detected.has_bom, detected.line_ending)
                }
                None => (false, LineEnding::Lf),
            };

            let next_lf = normalize_to_lf(editor_content);
            let final_bytes = reconstruct_bytes(&next_lf, has_bom, line_ending);
            work_root.write(path, &final_bytes)?;
            scan_work(work_root, db, manifest)?;
            let opened = open_file(work_root, db, manifest, path)?;
            Ok(ConflictResolveOutcome {
                opened,
                saved_copy_path,
                saved_at,
            })
        }
    }
}

fn allocate_external_copy_path(work_root: &WorkRoot, original: &WorkPath) -> Result<WorkPath> {
    let raw = original.as_str();
    let (dir, file_name) = match raw.rsplit_once('/') {
        Some((d, f)) => (Some(d), f),
        None => (None, raw),
    };
    let (stem, ext) = if ends_with_ascii_ci(file_name, ".board.json") {
        (
            &file_name[..file_name.len() - ".board.json".len()],
            ".board.json",
        )
    } else if let Some((s, _)) = file_name.rsplit_once('.') {
        (s, &file_name[s.len()..])
    } else {
        (file_name, "")
    };

    for idx in 1..=999usize {
        let candidate_name = if idx == 1 {
            format!("{stem}.外部修改{ext}")
        } else {
            format!("{stem}.外部修改-{idx}{ext}")
        };
        let candidate_raw = match dir {
            Some(d) => format!("{d}/{candidate_name}"),
            None => candidate_name,
        };
        let candidate = WorkPath::new(candidate_raw)?;
        if !work_root.exists_exact_case(&candidate)? {
            return Ok(candidate);
        }
    }
    Err(Error::Conflict("无法为外部修改副本分配可用文件名。".into()))
}
