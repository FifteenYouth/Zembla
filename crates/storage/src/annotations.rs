//! 审稿批注（`annotations` 表）存储读写。
//!
//! 所有批注仅存于 `.zembla/project.db` 的 `annotations` 表，绝不污染用户的 Markdown 正文。

use crate::{
    Error, Result,
    agent::{document_id, read_markdown_full},
    db::WorkDb,
    file_io::normalize_to_lf,
    work::current_utc,
    work_fs::WorkRoot,
};
use rusqlite::{OptionalExtension, params};
use std::collections::HashMap;
use zembla_core::{path::WorkPath, work::Manifest};

const MAX_QUOTE_CHARS: usize = 500;
const MAX_BODY_CHARS: usize = 4000;

/// 单条审稿批注记录（含动态计算的 1-based 行号与作品路径）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AnnotationRecord {
    pub id: String,
    pub file_id: String,
    pub path: String,
    pub anchor_hash: String,
    pub context: String,
    pub byte_start: u32,
    pub byte_end: u32,
    pub line: u32,
    pub author: String,
    pub body: String,
    pub resolved: bool,
    pub created_at: String,
}

#[derive(Debug, Clone)]
struct RawAnnotationRow {
    id: String,
    file_id: String,
    path: String,
    anchor_hash: String,
    context: String,
    byte_start: i64,
    byte_end: i64,
    author: String,
    body: String,
    resolved: i64,
    created_at: String,
}

fn compute_line_for_offset(text: &str, byte_offset: usize) -> u32 {
    if text.is_empty() {
        return 1;
    }
    let clamped = byte_offset.min(text.len());
    let mut end = clamped;
    while end > 0 && !text.is_char_boundary(end) {
        end -= 1;
    }
    let count = text.as_bytes()[..end]
        .iter()
        .filter(|&&b| b == b'\n')
        .count();
    u32::try_from(count.saturating_add(1)).unwrap_or(u32::MAX)
}

fn find_quote_span(text: &str, quote: &str, line_hint: Option<u32>) -> Result<(usize, usize, u32)> {
    let matches: Vec<usize> = text.match_indices(quote).map(|(idx, _)| idx).collect();
    if matches.is_empty() {
        return Err(Error::InvalidPath(
            "未在文稿中找到批注引用的原文片段，请先读取核对原文。".into(),
        ));
    }
    let start = if matches.len() == 1 || line_hint.is_none() {
        matches[0]
    } else {
        let hint = line_hint.unwrap_or(1);
        *matches
            .iter()
            .min_by_key(|&&offset| {
                let line = compute_line_for_offset(text, offset);
                line.abs_diff(hint)
            })
            .unwrap_or(&matches[0])
    };
    let end = start + quote.len();
    let line = compute_line_for_offset(text, start);
    Ok((start, end, line))
}

fn hydrate_annotation_records(
    root: &WorkRoot,
    manifest: &Manifest,
    rows: Vec<RawAnnotationRow>,
) -> Vec<AnnotationRecord> {
    let mut text_cache: HashMap<String, Option<String>> = HashMap::new();
    let mut out = Vec::with_capacity(rows.len());
    for row in rows {
        let cached = text_cache.entry(row.path.clone()).or_insert_with(|| {
            WorkPath::new(&row.path)
                .ok()
                .and_then(|wp| read_markdown_full(root, manifest, &wp).ok())
                .map(|doc| doc.text)
        });
        let byte_start = u32::try_from(row.byte_start).unwrap_or(0);
        let byte_end = u32::try_from(row.byte_end).unwrap_or(byte_start);
        let line = cached
            .as_deref()
            .map(|text| compute_line_for_offset(text, byte_start as usize))
            .unwrap_or(0);
        out.push(AnnotationRecord {
            id: row.id,
            file_id: row.file_id,
            path: row.path,
            anchor_hash: row.anchor_hash,
            context: row.context,
            byte_start,
            byte_end,
            line,
            author: row.author,
            body: row.body,
            resolved: row.resolved != 0,
            created_at: row.created_at,
        });
    }
    out
}

/// 列出当前作品或指定文稿的审稿批注（默认优先返回未解决条目）。
pub fn list_annotations(
    root: &WorkRoot,
    db: &WorkDb,
    manifest: &Manifest,
    path_filter: Option<&WorkPath>,
    include_resolved: bool,
    limit: Option<u32>,
) -> Result<Vec<AnnotationRecord>> {
    let cap = i64::from(limit.unwrap_or(50).clamp(1, 200));
    let rows = db.with_conn(|conn| {
        let mut collected = Vec::new();
        let sql = match (path_filter, include_resolved) {
            (Some(_), true) => {
                "SELECT a.id, a.file_id, f.path, a.anchor_hash, a.context, a.byte_start, a.byte_end, a.author, a.body, a.resolved, a.created_at
                 FROM annotations a
                 JOIN files f ON a.file_id = f.id
                 WHERE f.deleted_at IS NULL AND f.path = ?1
                 ORDER BY a.resolved ASC, a.created_at DESC, a.id DESC
                 LIMIT ?2"
            }
            (Some(_), false) => {
                "SELECT a.id, a.file_id, f.path, a.anchor_hash, a.context, a.byte_start, a.byte_end, a.author, a.body, a.resolved, a.created_at
                 FROM annotations a
                 JOIN files f ON a.file_id = f.id
                 WHERE f.deleted_at IS NULL AND f.path = ?1 AND a.resolved = 0
                 ORDER BY a.created_at DESC, a.id DESC
                 LIMIT ?2"
            }
            (None, true) => {
                "SELECT a.id, a.file_id, f.path, a.anchor_hash, a.context, a.byte_start, a.byte_end, a.author, a.body, a.resolved, a.created_at
                 FROM annotations a
                 JOIN files f ON a.file_id = f.id
                 WHERE f.deleted_at IS NULL
                 ORDER BY a.resolved ASC, a.created_at DESC, a.id DESC
                 LIMIT ?1"
            }
            (None, false) => {
                "SELECT a.id, a.file_id, f.path, a.anchor_hash, a.context, a.byte_start, a.byte_end, a.author, a.body, a.resolved, a.created_at
                 FROM annotations a
                 JOIN files f ON a.file_id = f.id
                 WHERE f.deleted_at IS NULL AND a.resolved = 0
                 ORDER BY a.created_at DESC, a.id DESC
                 LIMIT ?1"
            }
        };

        let mut stmt = conn.prepare(sql)?;
        let map_row = |r: &rusqlite::Row<'_>| -> rusqlite::Result<RawAnnotationRow> {
            Ok(RawAnnotationRow {
                id: r.get(0)?,
                file_id: r.get(1)?,
                path: r.get(2)?,
                anchor_hash: r.get(3)?,
                context: r.get(4)?,
                byte_start: r.get(5)?,
                byte_end: r.get(6)?,
                author: r.get(7)?,
                body: r.get(8)?,
                resolved: r.get(9)?,
                created_at: r.get(10)?,
            })
        };

        if let Some(wp) = path_filter {
            let iter = stmt.query_map(params![wp.as_str(), cap], map_row)?;
            for item in iter {
                collected.push(item?);
            }
        } else {
            let iter = stmt.query_map(params![cap], map_row)?;
            for item in iter {
                collected.push(item?);
            }
        }
        Ok(collected)
    })?;
    Ok(hydrate_annotation_records(root, manifest, rows))
}

/// 添加批注的输入参数。
#[derive(Debug, Clone, Copy)]
pub struct AddAnnotationInput<'a> {
    pub path: &'a WorkPath,
    pub quote: &'a str,
    pub body: &'a str,
    pub author: &'a str,
    pub line_hint: Option<u32>,
}

/// 在指定文稿中引用片段上添加审稿批注并写入 `annotations` 表。
pub fn add_annotation(
    root: &WorkRoot,
    db: &WorkDb,
    manifest: &Manifest,
    input: AddAnnotationInput<'_>,
) -> Result<AnnotationRecord> {
    let quote_norm = normalize_to_lf(input.quote).trim().to_owned();
    if quote_norm.is_empty() || quote_norm.chars().count() > MAX_QUOTE_CHARS {
        return Err(Error::InvalidPath(
            "批注引用的原文片段须为 1–500 个字符。".into(),
        ));
    }
    let body_trimmed = input.body.trim();
    if body_trimmed.is_empty() || body_trimmed.chars().count() > MAX_BODY_CHARS {
        return Err(Error::InvalidPath("批注内容须为 1–4000 个字符。".into()));
    }
    let normalized_author = match input.author.trim() {
        "user" | "author" => "user",
        "agent" | "assistant" | "" => "agent",
        _ => {
            return Err(Error::InvalidPath(
                "批注作者标识仅支持 agent 或 user。".into(),
            ));
        }
    };

    let doc = read_markdown_full(root, manifest, input.path)?;
    let (start, end, line) = find_quote_span(&doc.text, &quote_norm, input.line_hint)?;
    let file_id = document_id(root, db, manifest, input.path)?;
    let anchor_hash = blake3::hash(quote_norm.as_bytes()).to_hex().to_string();
    let created_at = current_utc()?;
    let id = ulid::Ulid::generate().to_string();
    let byte_start = u32::try_from(start).unwrap_or(u32::MAX);
    let byte_end = u32::try_from(end).unwrap_or(u32::MAX);

    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO annotations (id, file_id, anchor_hash, context, byte_start, byte_end, author, body, resolved, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 0, ?9)",
            params![
                id,
                file_id,
                anchor_hash,
                quote_norm,
                i64::from(byte_start),
                i64::from(byte_end),
                normalized_author,
                body_trimmed,
                created_at,
            ],
        )?;
        Ok(())
    })?;

    Ok(AnnotationRecord {
        id,
        file_id,
        path: input.path.to_string(),
        anchor_hash,
        context: quote_norm,
        byte_start,
        byte_end,
        line,
        author: normalized_author.to_owned(),
        body: body_trimmed.to_owned(),
        resolved: false,
        created_at,
    })
}

/// 更新一条审稿批注的解决状态，并返回最新批注记录。
pub fn resolve_annotation(
    root: &WorkRoot,
    db: &WorkDb,
    manifest: &Manifest,
    annotation_id: &str,
    resolved: bool,
) -> Result<AnnotationRecord> {
    let trimmed = annotation_id.trim();
    if trimmed.is_empty() {
        return Err(Error::InvalidPath("批注标识不能为空。".into()));
    }
    let resolved_int = i64::from(resolved);
    let row = db.with_conn(|conn| {
        let updated = conn.execute(
            "UPDATE annotations SET resolved = ?1 WHERE id = ?2",
            params![resolved_int, trimmed],
        )?;
        if updated == 0 {
            return Ok(None);
        }
        Ok(conn
            .query_row(
                "SELECT a.id, a.file_id, f.path, a.anchor_hash, a.context, a.byte_start, a.byte_end, a.author, a.body, a.resolved, a.created_at
                 FROM annotations a
                 JOIN files f ON a.file_id = f.id
                 WHERE a.id = ?1",
                [trimmed],
                |r| {
                    Ok(RawAnnotationRow {
                        id: r.get(0)?,
                        file_id: r.get(1)?,
                        path: r.get(2)?,
                        anchor_hash: r.get(3)?,
                        context: r.get(4)?,
                        byte_start: r.get(5)?,
                        byte_end: r.get(6)?,
                        author: r.get(7)?,
                        body: r.get(8)?,
                        resolved: r.get(9)?,
                        created_at: r.get(10)?,
                    })
                },
            )
            .optional()?)
    })?;

    let Some(raw) = row else {
        return Err(Error::InvalidPath("未找到对应的批注记录。".into()));
    };
    hydrate_annotation_records(root, manifest, vec![raw])
        .into_iter()
        .next()
        .ok_or_else(|| Error::DbState("读取已更新的批注记录失败。".into()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        recent::SettingsStore, work::create_work, work_access::open_work, work_manager::WorkManager,
    };
    use tempfile::tempdir;

    #[test]
    fn adds_lists_disambiguates_by_line_hint_and_resolves_annotations() {
        let tmp = tempdir().unwrap();
        let work_dir = create_work(tmp.path(), "批注测试", vec![]).unwrap();
        let root = WorkRoot::new(&work_dir).unwrap();
        let chapter = WorkPath::new("正文/01-雨夜.md").unwrap();
        root.write(
            &chapter,
            "第一段：雨声敲打窗棂。\n第二段：林晚回头。\n第三段：雨声敲打窗棂。\n".as_bytes(),
        )
        .unwrap();

        let settings = SettingsStore::new(tmp.path().join("settings.json"));
        let mut manager = WorkManager::new();
        open_work(&mut manager, &work_dir, &settings).unwrap();
        let session = manager.active().unwrap();
        let db = session.db();
        let manifest = session.manifest();

        // 不存在的引文应直接报错。
        let missing = add_annotation(
            &root,
            db,
            manifest,
            AddAnnotationInput {
                path: &chapter,
                quote: "不存在的句子",
                body: "无法定位",
                author: "agent",
                line_hint: None,
            },
        );
        assert!(missing.is_err());

        // 同一句出现两次时，可通过 line_hint 锚定第 3 行。
        let first = add_annotation(
            &root,
            db,
            manifest,
            AddAnnotationInput {
                path: &chapter,
                quote: "雨声敲打窗棂",
                body: "建议替换更具体的意象",
                author: "agent",
                line_hint: Some(3),
            },
        )
        .unwrap();
        assert_eq!(first.line, 3);
        assert_eq!(first.author, "agent");
        assert!(!first.resolved);

        let second = add_annotation(
            &root,
            db,
            manifest,
            AddAnnotationInput {
                path: &chapter,
                quote: "林晚回头",
                body: "此处情绪转折很稳",
                author: "user",
                line_hint: None,
            },
        )
        .unwrap();
        assert_eq!(second.line, 2);
        assert_eq!(second.author, "user");

        let unresolved =
            list_annotations(&root, db, manifest, Some(&chapter), false, None).unwrap();
        assert_eq!(unresolved.len(), 2);

        let resolved = resolve_annotation(&root, db, manifest, &first.id, true).unwrap();
        assert!(resolved.resolved);

        let open_only = list_annotations(&root, db, manifest, Some(&chapter), false, None).unwrap();
        assert_eq!(open_only.len(), 1);
        assert_eq!(open_only[0].id, second.id);

        let all = list_annotations(&root, db, manifest, None, true, None).unwrap();
        assert_eq!(all.len(), 2);

        let reopened = resolve_annotation(&root, db, manifest, &first.id, false).unwrap();
        assert!(!reopened.resolved);

        let bad_id = resolve_annotation(&root, db, manifest, "NON_EXISTENT", true);
        assert!(bad_id.is_err());
    }
}
