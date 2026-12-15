//! 快照与内容去重块（`snapshots` / `blobs`）的底层 SQLite 读写。

use crate::{Error, Result, db::WorkDb};
use rusqlite::{OptionalExtension, params};
use std::io;

/// `snapshots` 表的一条原始记录。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RawSnapshotRow {
    pub id: String,
    pub file_id: String,
    pub blob_hash: String,
    pub created_at: String,
    pub source: String,
    pub label: Option<String>,
    pub base_hash: Option<String>,
}

/// 查询某文件最近一条快照记录。
pub fn latest_snapshot(db: &WorkDb, file_id: &str) -> Result<Option<RawSnapshotRow>> {
    db.with_conn(|conn| {
        let row = conn
            .query_row(
                "SELECT id, file_id, blob_hash, created_at, source, label, base_hash
                 FROM snapshots
                 WHERE file_id = ?1
                 ORDER BY created_at DESC, id DESC
                 LIMIT 1",
                [file_id],
                |r| {
                    Ok(RawSnapshotRow {
                        id: r.get(0)?,
                        file_id: r.get(1)?,
                        blob_hash: r.get(2)?,
                        created_at: r.get(3)?,
                        source: r.get(4)?,
                        label: r.get(5)?,
                        base_hash: r.get(6)?,
                    })
                },
            )
            .optional()?;
        Ok(row)
    })
}

/// 按 `snapshot_id` 查询单条快照。
pub fn get_snapshot_row(db: &WorkDb, snapshot_id: &str) -> Result<Option<RawSnapshotRow>> {
    db.with_conn(|conn| {
        let row = conn
            .query_row(
                "SELECT id, file_id, blob_hash, created_at, source, label, base_hash
                 FROM snapshots
                 WHERE id = ?1",
                [snapshot_id],
                |r| {
                    Ok(RawSnapshotRow {
                        id: r.get(0)?,
                        file_id: r.get(1)?,
                        blob_hash: r.get(2)?,
                        created_at: r.get(3)?,
                        source: r.get(4)?,
                        label: r.get(5)?,
                        base_hash: r.get(6)?,
                    })
                },
            )
            .optional()?;
        Ok(row)
    })
}

/// 列出某文件的全部快照（按创建时间升序）。
pub fn list_snapshots_for_file(db: &WorkDb, file_id: &str) -> Result<Vec<RawSnapshotRow>> {
    db.with_conn(|conn| {
        let mut stmt = conn.prepare(
            "SELECT id, file_id, blob_hash, created_at, source, label, base_hash
             FROM snapshots
             WHERE file_id = ?1
             ORDER BY created_at ASC, id ASC",
        )?;
        let rows = stmt.query_map([file_id], |r| {
            Ok(RawSnapshotRow {
                id: r.get(0)?,
                file_id: r.get(1)?,
                blob_hash: r.get(2)?,
                created_at: r.get(3)?,
                source: r.get(4)?,
                label: r.get(5)?,
                base_hash: r.get(6)?,
            })
        })?;
        let mut out = Vec::new();
        for item in rows {
            out.push(item?);
        }
        Ok(out)
    })
}

/// 在单个事务内写入去重 `blobs` 记录与 `snapshots` 行（调用方控制去重与节流策略）。
pub fn insert_snapshot_with_blob(
    db: &WorkDb,
    file_id: &str,
    bytes: &[u8],
    created_at: &str,
    source: &str,
    label: Option<&str>,
    base_hash: Option<&str>,
) -> Result<RawSnapshotRow> {
    let hash = blake3::hash(bytes).to_hex().to_string();
    let compressed = zstd::encode_all(bytes, 3).map_err(|e| Error::Io(io::Error::other(e)))?;
    let size = i64::try_from(bytes.len()).map_err(|_| Error::DbState("文件过大".into()))?;
    let id = ulid::Ulid::generate().to_string();

    db.with_conn(|conn| {
        let tx = conn.transaction()?;
        tx.execute(
            "INSERT OR IGNORE INTO blobs (hash, bytes, size) VALUES (?1, ?2, ?3)",
            params![hash, compressed, size],
        )?;
        tx.execute(
            "INSERT INTO snapshots (id, file_id, blob_hash, created_at, source, label, base_hash)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![id, file_id, hash, created_at, source, label, base_hash],
        )?;
        tx.commit()?;
        Ok(RawSnapshotRow {
            id,
            file_id: file_id.to_owned(),
            blob_hash: hash,
            created_at: created_at.to_owned(),
            source: source.to_owned(),
            label: label.map(ToOwned::to_owned),
            base_hash: base_hash.map(ToOwned::to_owned),
        })
    })
}

/// 读取并解压 `blobs` 原始字节，同时校验字节长度与 `blake3` 哈希。
pub fn load_blob_bytes(db: &WorkDb, hash: &str) -> Result<Vec<u8>> {
    let row: Option<(Vec<u8>, i64)> = db.with_conn(|conn| {
        Ok(conn
            .query_row(
                "SELECT bytes, size FROM blobs WHERE hash = ?1",
                [hash],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?)
    })?;
    let Some((compressed, expected_size)) = row else {
        return Err(Error::DbState(format!("缺少快照内容块：{hash}")));
    };
    let bytes = zstd::decode_all(compressed.as_slice())
        .map_err(|e| Error::DbState(format!("快照内容解压失败：{e}")))?;
    let expected_usize =
        usize::try_from(expected_size).map_err(|_| Error::DbState("快照内容长度无效".into()))?;
    if bytes.len() != expected_usize {
        return Err(Error::DbState(format!("快照内容长度校验失败：{hash}")));
    }
    let actual_hash = blake3::hash(&bytes).to_hex().to_string();
    if actual_hash != hash {
        return Err(Error::DbState(format!("快照内容哈希校验失败：{hash}")));
    }
    Ok(bytes)
}

/// 统计 `blobs` 表中的去重内容块数量。
pub fn count_blobs(db: &WorkDb) -> Result<usize> {
    db.with_conn(|conn| {
        let count: i64 = conn.query_row("SELECT COUNT(*) FROM blobs", [], |r| r.get(0))?;
        Ok(usize::try_from(count).unwrap_or(0))
    })
}

/// 附带原始未压缩字节大小的快照记录（按时间倒序供历史列表使用）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RawSnapshotWithSize {
    pub row: RawSnapshotRow,
    pub size_bytes: u64,
}

/// 倒序查询某文件的全部快照及其未压缩字节长度。
pub fn list_snapshots_with_size(
    db: &WorkDb,
    file_id: &str,
    limit: Option<u32>,
) -> Result<Vec<RawSnapshotWithSize>> {
    let cap = i64::from(limit.unwrap_or(50).clamp(1, 200));
    db.with_conn(|conn| {
        let mut stmt = conn.prepare(
            "SELECT s.id, s.file_id, s.blob_hash, s.created_at, s.source, s.label, s.base_hash, b.size
             FROM snapshots s
             JOIN blobs b ON s.blob_hash = b.hash
             WHERE s.file_id = ?1
             ORDER BY s.created_at DESC, s.id DESC
             LIMIT ?2",
        )?;
        let rows = stmt.query_map(params![file_id, cap], |r| {
            let raw_size: i64 = r.get(7)?;
            Ok(RawSnapshotWithSize {
                row: RawSnapshotRow {
                    id: r.get(0)?,
                    file_id: r.get(1)?,
                    blob_hash: r.get(2)?,
                    created_at: r.get(3)?,
                    source: r.get(4)?,
                    label: r.get(5)?,
                    base_hash: r.get(6)?,
                },
                size_bytes: u64::try_from(raw_size).unwrap_or(0),
            })
        })?;
        let mut out = Vec::new();
        for item in rows {
            out.push(item?);
        }
        Ok(out)
    })
}

/// 根据 `file_id` 查询对应文件在 `files` 表中的相对路径。
pub fn get_file_path_by_id(db: &WorkDb, file_id: &str) -> Result<Option<String>> {
    db.with_conn(|conn| {
        Ok(conn
            .query_row("SELECT path FROM files WHERE id = ?1", [file_id], |r| {
                r.get(0)
            })
            .optional()?)
    })
}

/// `work_snapshots` 表的一条整部作品检查点记录。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RawWorkSnapshotRow {
    pub id: String,
    pub created_at: String,
    pub label: String,
    pub members: String,
}

/// 写入一条整部作品检查点记录到 `work_snapshots` 表。
pub fn insert_work_snapshot(
    db: &WorkDb,
    created_at: &str,
    label: &str,
    members_json: &str,
) -> Result<RawWorkSnapshotRow> {
    let id = ulid::Ulid::generate().to_string();
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO work_snapshots (id, created_at, label, members) VALUES (?1, ?2, ?3, ?4)",
            params![id, created_at, label, members_json],
        )?;
        Ok(())
    })?;
    Ok(RawWorkSnapshotRow {
        id,
        created_at: created_at.to_owned(),
        label: label.to_owned(),
        members: members_json.to_owned(),
    })
}

/// 统计实际去重后的压缩数据，不包含 SQLite 索引和日志。
pub fn usage(db: &WorkDb) -> Result<(u32, String)> {
    db.with_conn(|conn| Ok(conn.query_row(
        "SELECT (SELECT count(*) FROM snapshots), CAST(COALESCE(SUM(length(bytes)),0) AS TEXT) FROM blobs",
        [], |row| Ok((row.get(0)?,row.get(1)?)),
    )?))
}
