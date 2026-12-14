//! Zembla 的快照与 diff 层（T3.2）。
//!
//! 详见 `docs/plan/04-存储与快照.md` 第 5 节：
//! - `auto` 快照与上一个快照间隔至少 5 分钟，且内容不同才创建；
//! - `manual` / `agent` / `restore` / `external` 无时间节流；
//! - 所有快照按 `blake3` 哈希去重，连续两次相同内容不产生新快照也不产生新 `blob`。

pub mod error;

pub use error::{Error, Result};

mod agent_edit;
pub use agent_edit::{apply_agent_edit, apply_agent_trash};

use serde::{Deserialize, Serialize};
use zembla_storage::{
    db::WorkDb,
    snapshots::{
        RawSnapshotRow, count_blobs as storage_count_blobs, get_snapshot_row,
        insert_snapshot_with_blob, latest_snapshot, list_snapshots_for_file, load_blob_bytes,
    },
    work::current_utc,
};

/// 自动快照最小时间间隔（秒）：5 分钟。
pub const AUTO_SNAPSHOT_INTERVAL_SECS: i64 = 300;

/// 快照来源（见 `04-存储与快照.md` 第 4.2 / 5.1 节）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SnapshotSource {
    Auto,
    Manual,
    Agent,
    Restore,
    External,
}

impl SnapshotSource {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Auto => "auto",
            Self::Manual => "manual",
            Self::Agent => "agent",
            Self::Restore => "restore",
            Self::External => "external",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "auto" => Some(Self::Auto),
            "manual" => Some(Self::Manual),
            "agent" => Some(Self::Agent),
            "restore" => Some(Self::Restore),
            "external" => Some(Self::External),
            _ => None,
        }
    }
}

/// 单条文件快照记录。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SnapshotRecord {
    pub id: String,
    pub file_id: String,
    pub blob_hash: String,
    pub created_at: String,
    pub source: SnapshotSource,
    pub label: Option<String>,
    pub base_hash: Option<String>,
}

impl TryFrom<RawSnapshotRow> for SnapshotRecord {
    type Error = Error;

    fn try_from(row: RawSnapshotRow) -> Result<Self> {
        let source = SnapshotSource::parse(&row.source)
            .ok_or_else(|| Error::Corrupt(format!("未知的快照来源：{}", row.source)))?;
        Ok(Self {
            id: row.id,
            file_id: row.file_id,
            blob_hash: row.blob_hash,
            created_at: row.created_at,
            source,
            label: row.label,
            base_hash: row.base_hash,
        })
    }
}

/// 按 `04` 第 5.1 节策略尝试创建快照；若内容未变化或 `auto` 未满 5 分钟则返回 `Ok(None)`。
pub fn create_snapshot(
    db: &WorkDb,
    file_id: &str,
    bytes: &[u8],
    source: SnapshotSource,
    label: Option<&str>,
    base_hash: Option<&str>,
) -> Result<Option<SnapshotRecord>> {
    let now_utc = current_utc()?;
    create_snapshot_at(db, file_id, bytes, source, label, base_hash, &now_utc)
}

/// 带显式 UTC 时间戳（RFC 3339）的快照创建入口，便于测试 5 分钟节流与边界。
pub fn create_snapshot_at(
    db: &WorkDb,
    file_id: &str,
    bytes: &[u8],
    source: SnapshotSource,
    label: Option<&str>,
    base_hash: Option<&str>,
    created_at_utc: &str,
) -> Result<Option<SnapshotRecord>> {
    let content_hash = blake3::hash(bytes).to_hex().to_string();
    if let Some(prev) = latest_snapshot(db, file_id)? {
        // 连续两次保存内容相同：不产生新快照，也不产生新 blob。
        if prev.blob_hash == content_hash {
            return Ok(None);
        }
        if source == SnapshotSource::Auto
            && let (Some(prev_secs), Some(now_secs)) = (
                parse_utc_epoch_secs(&prev.created_at),
                parse_utc_epoch_secs(created_at_utc),
            )
            && now_secs.saturating_sub(prev_secs) < AUTO_SNAPSHOT_INTERVAL_SECS
        {
            return Ok(None);
        }
    }

    let row = insert_snapshot_with_blob(
        db,
        file_id,
        bytes,
        created_at_utc,
        source.as_str(),
        label,
        base_hash,
    )?;
    Ok(Some(SnapshotRecord::try_from(row)?))
}

/// 读取某条快照的原始字节内容（已校验解压长度与 blake3 哈希）。
pub fn load_snapshot_bytes(db: &WorkDb, snapshot_id: &str) -> Result<Vec<u8>> {
    let Some(row) = get_snapshot_row(db, snapshot_id)? else {
        return Err(Error::NotFound(snapshot_id.to_owned()));
    };
    load_blob_bytes(db, &row.blob_hash).map_err(|e| Error::Corrupt(e.to_string()))
}

/// 列出某文件的全部快照（按时间升序）。
pub fn list_snapshots(db: &WorkDb, file_id: &str) -> Result<Vec<SnapshotRecord>> {
    list_snapshots_for_file(db, file_id)?
        .into_iter()
        .map(SnapshotRecord::try_from)
        .collect()
}

/// 统计数据库内 `blobs` 表的去重记录数。
pub fn count_blobs(db: &WorkDb) -> Result<usize> {
    Ok(storage_count_blobs(db)?)
}

/// 生成统一上下文 diff 文本（供 Agent 改稿审阅与预览）。
pub fn unified_diff(path: &str, before: &str, after: &str) -> String {
    similar::TextDiff::from_lines(before, after)
        .unified_diff()
        .context_radius(3)
        .header(path, path)
        .to_string()
}

fn parse_utc_epoch_secs(ts: &str) -> Option<i64> {
    let ts = ts.strip_suffix('Z')?;
    let (date, time) = ts.split_once('T')?;
    let mut d_parts = date.split('-');
    let year: i64 = d_parts.next()?.parse().ok()?;
    let month: i64 = d_parts.next()?.parse().ok()?;
    let day: i64 = d_parts.next()?.parse().ok()?;
    if d_parts.next().is_some() || !(1..=12).contains(&month) || !(1..=31).contains(&day) {
        return None;
    }
    let mut t_parts = time.split(':');
    let hour: i64 = t_parts.next()?.parse().ok()?;
    let minute: i64 = t_parts.next()?.parse().ok()?;
    let sec_str = t_parts.next()?;
    let second: i64 = sec_str.split('.').next()?.parse().ok()?;
    if t_parts.next().is_some() || hour > 23 || minute > 59 || second > 59 {
        return None;
    }
    let days = days_from_civil(year, month, day);
    Some(days * 86_400 + hour * 3600 + minute * 60 + second)
}

fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = y - i64::from(m <= 2);
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let doy = (153 * (m + if m > 2 { -3 } else { 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

#[cfg(test)]
mod tests {
    use super::*;
    use zembla_storage::db::WorkDb;

    fn setup_db_with_file() -> (WorkDb, String) {
        let db = WorkDb::open_in_memory().unwrap();
        let file_id = "01TESTFILE0000000000000001".to_owned();
        db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO files (id, path, kind) VALUES (?1, ?2, ?3)",
                [&file_id, "正文/01-开篇.md", "manuscript"],
            )?;
            Ok(())
        })
        .unwrap();
        (db, file_id)
    }

    #[test]
    fn deduplicates_identical_consecutive_saves_and_shares_blobs() {
        let (db, file_id) = setup_db_with_file();
        let bytes = "第一章 雨夜\n\n雨点敲在窗棂上。\n".as_bytes();

        let first = create_snapshot_at(
            &db,
            &file_id,
            bytes,
            SnapshotSource::Manual,
            None,
            None,
            "2026-11-18T10:00:00Z",
        )
        .unwrap()
        .unwrap();

        // 连续两次保存完全相同的内容：不产生新快照，也不产生新 blob。
        let duplicate = create_snapshot_at(
            &db,
            &file_id,
            bytes,
            SnapshotSource::Manual,
            None,
            None,
            "2026-11-18T10:00:10Z",
        )
        .unwrap();
        assert!(duplicate.is_none());
        assert_eq!(list_snapshots(&db, &file_id).unwrap().len(), 1);
        assert_eq!(count_blobs(&db).unwrap(), 1);

        // 改动后再改回原内容：新建快照但仍复用同一个 blob。
        let bytes_v2 = "第二版内容".as_bytes();
        create_snapshot_at(
            &db,
            &file_id,
            bytes_v2,
            SnapshotSource::Manual,
            None,
            None,
            "2026-11-18T10:00:20Z",
        )
        .unwrap()
        .unwrap();
        let third = create_snapshot_at(
            &db,
            &file_id,
            bytes,
            SnapshotSource::Manual,
            None,
            None,
            "2026-11-18T10:00:30Z",
        )
        .unwrap()
        .unwrap();
        assert_eq!(third.blob_hash, first.blob_hash);
        assert_eq!(list_snapshots(&db, &file_id).unwrap().len(), 3);
        assert_eq!(count_blobs(&db).unwrap(), 2);
        assert_eq!(load_snapshot_bytes(&db, &third.id).unwrap(), bytes);
    }

    #[test]
    fn auto_snapshot_respects_five_minute_throttle_while_manual_creates_immediately() {
        let (db, file_id) = setup_db_with_file();

        let s1 = create_snapshot_at(
            &db,
            &file_id,
            b"v1",
            SnapshotSource::Auto,
            None,
            None,
            "2026-11-18T10:00:00Z",
        )
        .unwrap();
        assert!(s1.is_some());

        // 4 分 59 秒后的 auto 不创建新快照。
        let skipped = create_snapshot_at(
            &db,
            &file_id,
            b"v2",
            SnapshotSource::Auto,
            None,
            None,
            "2026-11-18T10:04:59Z",
        )
        .unwrap();
        assert!(skipped.is_none());

        // 手动保存立即创建。
        let manual = create_snapshot_at(
            &db,
            &file_id,
            b"v2",
            SnapshotSource::Manual,
            None,
            None,
            "2026-11-18T10:04:59Z",
        )
        .unwrap();
        assert!(manual.is_some());

        // 满 5 分钟后的 auto 创建新快照。
        let s3 = create_snapshot_at(
            &db,
            &file_id,
            b"v3",
            SnapshotSource::Auto,
            None,
            None,
            "2026-11-18T10:09:59Z",
        )
        .unwrap();
        assert!(s3.is_some());
        assert_eq!(list_snapshots(&db, &file_id).unwrap().len(), 3);
    }

    #[test]
    fn builds_unified_diff_with_path_headers() {
        let diff = unified_diff(
            "正文/第一章.md",
            "第一句。\n第二句。\n",
            "第一句。\n改后第二句。\n",
        );
        assert!(diff.contains("--- 正文/第一章.md"));
        assert!(diff.contains("+++ 正文/第一章.md"));
        assert!(diff.contains("-第二句。"));
        assert!(diff.contains("+改后第二句。"));
    }
}
