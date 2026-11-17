//! 作品文件索引：全量扫描磁盘并同步 `.zembla/project.db` 的 `files` 表。

use crate::{Error, Result, db::WorkDb, work_fs::WorkRoot};
use rusqlite::{OptionalExtension, params};
use std::collections::HashMap;
use zembla_core::{
    path::WorkPath,
    work::{FileKind, Manifest, classify_file},
};

/// 数据库 `files` 表中的一条文件记录。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IndexedFile {
    pub id: String,
    pub path: WorkPath,
    pub kind: FileKind,
    pub content_hash: String,
    pub mtime_ns: i64,
    pub deleted_at: Option<String>,
}

/// 全量扫描并同步数据库后的统计信息。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct ScanReport {
    pub total_active: usize,
    pub inserted: usize,
    pub updated: usize,
    pub unchanged: usize,
    pub deleted: usize,
    pub skipped_links: usize,
    pub skipped_invalid_paths: usize,
}

struct ExistingRow {
    id: String,
    kind: String,
    content_hash: Option<String>,
    mtime_ns: Option<i64>,
    deleted_at: Option<String>,
}

struct PreparedDiskFile {
    path: WorkPath,
    kind: FileKind,
    content_hash: String,
    mtime_ns: i64,
}

/// 扫描作品根目录并同步 `files` 表；只读磁盘，不修改任何作品文件。
pub fn scan_work(work_root: &WorkRoot, db: &WorkDb, manifest: &Manifest) -> Result<ScanReport> {
    let (disk_files, walk_summary) = work_root.walk_files()?;
    let prepared: Vec<PreparedDiskFile> = disk_files
        .into_iter()
        .map(|file| {
            let kind = classify_file(&file.path, &manifest.groups);
            let content_hash = blake3::hash(&file.bytes).to_hex().to_string();
            PreparedDiskFile {
                path: file.path,
                kind,
                content_hash,
                mtime_ns: file.mtime_ns,
            }
        })
        .collect();

    let now_utc = crate::work::current_utc()?;

    db.with_conn(|conn| {
        let tx = conn.transaction()?;
        let mut existing: HashMap<String, ExistingRow> = HashMap::new();
        {
            let mut stmt =
                tx.prepare("SELECT id, path, kind, content_hash, mtime_ns, deleted_at FROM files")?;
            let rows = stmt.query_map([], |row| {
                Ok((
                    row.get::<_, String>(1)?,
                    ExistingRow {
                        id: row.get(0)?,
                        kind: row.get(2)?,
                        content_hash: row.get(3)?,
                        mtime_ns: row.get(4)?,
                        deleted_at: row.get(5)?,
                    },
                ))
            })?;
            for item in rows {
                let (path, info) = item?;
                existing.insert(path, info);
            }
        }

        let mut report = ScanReport {
            total_active: prepared.len(),
            skipped_links: walk_summary.skipped_links,
            skipped_invalid_paths: walk_summary.skipped_invalid_paths,
            ..ScanReport::default()
        };

        {
            let mut insert_stmt = tx.prepare(
                "INSERT INTO files (id, path, kind, content_hash, mtime_ns, deleted_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, NULL)",
            )?;
            let mut update_stmt = tx.prepare(
                "UPDATE files
                 SET kind = ?1, content_hash = ?2, mtime_ns = ?3, deleted_at = NULL
                 WHERE id = ?4",
            )?;

            for file in &prepared {
                let kind_str = file.kind.as_str();
                if let Some(prev) = existing.remove(file.path.as_str()) {
                    if prev.deleted_at.is_none()
                        && prev.kind == kind_str
                        && prev.content_hash.as_deref() == Some(file.content_hash.as_str())
                        && prev.mtime_ns == Some(file.mtime_ns)
                    {
                        report.unchanged += 1;
                    } else {
                        update_stmt.execute(params![
                            kind_str,
                            file.content_hash,
                            file.mtime_ns,
                            prev.id
                        ])?;
                        report.updated += 1;
                    }
                } else {
                    let id = ulid::Ulid::generate().to_string();
                    insert_stmt.execute(params![
                        id,
                        file.path.as_str(),
                        kind_str,
                        file.content_hash,
                        file.mtime_ns
                    ])?;
                    report.inserted += 1;
                }
            }
        }

        {
            let mut delete_stmt = tx.prepare("UPDATE files SET deleted_at = ?1 WHERE id = ?2")?;
            for prev in existing.into_values() {
                if prev.deleted_at.is_none() {
                    delete_stmt.execute(params![now_utc, prev.id])?;
                    report.deleted += 1;
                }
            }
        }

        tx.commit()?;
        Ok(report)
    })
}

/// 列出所有未删除的受管文件（按 `path` 升序）。
pub fn list_active_files(db: &WorkDb) -> Result<Vec<IndexedFile>> {
    db.with_conn(|conn| {
        let mut stmt = conn.prepare(
            "SELECT id, path, kind, content_hash, mtime_ns, deleted_at
             FROM files
             WHERE deleted_at IS NULL
             ORDER BY path ASC",
        )?;
        let rows = stmt.query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, Option<String>>(3)?,
                row.get::<_, Option<i64>>(4)?,
                row.get::<_, Option<String>>(5)?,
            ))
        })?;
        let mut out = Vec::new();
        for item in rows {
            let (id, path, kind, content_hash, mtime_ns, deleted_at) = item?;
            out.push(to_indexed_file(
                id,
                path,
                kind,
                content_hash,
                mtime_ns,
                deleted_at,
            )?);
        }
        Ok(out)
    })
}

/// 统计当前存在的受管文件总数（`deleted_at IS NULL`）。
pub fn count_active_files(db: &WorkDb) -> Result<usize> {
    db.with_conn(|conn| {
        let count: i64 = conn.query_row(
            "SELECT COUNT(*) FROM files WHERE deleted_at IS NULL",
            [],
            |row| row.get(0),
        )?;
        Ok(usize::try_from(count).unwrap_or(0))
    })
}

/// 按作品内路径查询记录（含已软删除记录时可按需判断 `deleted_at`）。
pub fn get_file_by_path(db: &WorkDb, path: &WorkPath) -> Result<Option<IndexedFile>> {
    db.with_conn(|conn| {
        let row = conn
            .query_row(
                "SELECT id, path, kind, content_hash, mtime_ns, deleted_at
                 FROM files
                 WHERE path = ?1",
                [path.as_str()],
                |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, String>(2)?,
                        row.get::<_, Option<String>>(3)?,
                        row.get::<_, Option<i64>>(4)?,
                        row.get::<_, Option<String>>(5)?,
                    ))
                },
            )
            .optional()?;
        match row {
            Some((id, path, kind, content_hash, mtime_ns, deleted_at)) => Ok(Some(
                to_indexed_file(id, path, kind, content_hash, mtime_ns, deleted_at)?,
            )),
            None => Ok(None),
        }
    })
}

/// 按文件 ID 查询记录。
pub fn get_file_by_id(db: &WorkDb, id: &str) -> Result<Option<IndexedFile>> {
    db.with_conn(|conn| {
        let row = conn
            .query_row(
                "SELECT id, path, kind, content_hash, mtime_ns, deleted_at
                 FROM files
                 WHERE id = ?1",
                [id],
                |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, String>(2)?,
                        row.get::<_, Option<String>>(3)?,
                        row.get::<_, Option<i64>>(4)?,
                        row.get::<_, Option<String>>(5)?,
                    ))
                },
            )
            .optional()?;
        match row {
            Some((id, path, kind, content_hash, mtime_ns, deleted_at)) => Ok(Some(
                to_indexed_file(id, path, kind, content_hash, mtime_ns, deleted_at)?,
            )),
            None => Ok(None),
        }
    })
}

fn to_indexed_file(
    id: String,
    path: String,
    kind: String,
    content_hash: Option<String>,
    mtime_ns: Option<i64>,
    deleted_at: Option<String>,
) -> Result<IndexedFile> {
    let parsed_kind =
        FileKind::parse(&kind).ok_or_else(|| Error::DbState(format!("未知的文件类型：{kind}")))?;
    Ok(IndexedFile {
        id,
        path: WorkPath::new(path)?,
        kind: parsed_kind,
        content_hash: content_hash.unwrap_or_default(),
        mtime_ns: mtime_ns.unwrap_or(0),
        deleted_at,
    })
}
