//! Zembla 的快照与 diff 层（T3.2）。
//!
//! 详见 `docs/plan/04-存储与快照.md` 第 5 节：
//! - `auto` 快照与上一个快照间隔至少 5 分钟，且内容不同才创建；
//! - `manual` / `agent` / `restore` / `external` 无时间节流；
//! - 所有快照按 `blake3` 哈希去重，连续两次相同内容不产生新快照也不产生新 `blob`。

pub mod error;

pub use error::{Error, Result};

mod agent_edit;
pub use agent_edit::{
    apply_agent_edit, apply_agent_edit_in_area, apply_agent_rename_in_area,
    apply_agent_restore_in_area, apply_agent_trash, apply_organization, verify_restore_in_area,
};

mod harness_commit;
pub use harness_commit::{
    HarnessCommitContext, HarnessCommitOutcome, commit_change_set, reconcile_change_set,
};

use serde::{Deserialize, Serialize};
use zembla_core::work::Manifest;
use zembla_storage::{
    db::WorkDb,
    index::list_active_files,
    snapshots::{
        RawSnapshotRow, count_blobs as storage_count_blobs, get_snapshot_row,
        insert_snapshot_with_blob, insert_work_snapshot, latest_snapshot, list_snapshots_for_file,
        list_snapshots_with_size, load_blob_bytes,
    },
    work::current_utc,
    work_fs::WorkRoot,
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
    create_with_interval(
        db,
        file_id,
        bytes,
        source,
        label,
        base_hash,
        (created_at_utc, AUTO_SNAPSHOT_INTERVAL_SECS),
    )
}

pub fn create_auto_snapshot(
    db: &WorkDb,
    file_id: &str,
    bytes: &[u8],
    base: &str,
    minutes: u32,
) -> Result<Option<SnapshotRecord>> {
    create_with_interval(
        db,
        file_id,
        bytes,
        SnapshotSource::Auto,
        None,
        Some(base),
        (&current_utc()?, i64::from(minutes.clamp(1, 60)) * 60),
    )
}

fn create_with_interval(
    db: &WorkDb,
    file_id: &str,
    bytes: &[u8],
    source: SnapshotSource,
    label: Option<&str>,
    base_hash: Option<&str>,
    (created_at_utc, interval): (&str, i64),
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
            && now_secs.saturating_sub(prev_secs) < interval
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

/// 附带原始未压缩字节大小的快照列表项（按创建时间倒序）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SnapshotListEntry {
    pub record: SnapshotRecord,
    pub size_bytes: u64,
}

/// 倒序列举某文件的快照记录及原始字节大小。
pub fn list_snapshots_newest_first(
    db: &WorkDb,
    file_id: &str,
    limit: Option<u32>,
) -> Result<Vec<SnapshotListEntry>> {
    list_snapshots_with_size(db, file_id, limit)?
        .into_iter()
        .map(|item| {
            Ok(SnapshotListEntry {
                record: SnapshotRecord::try_from(item.row)?,
                size_bytes: item.size_bytes,
            })
        })
        .collect()
}

/// 整部作品检查点创建结果摘要。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WorkCheckpointSummary {
    pub id: String,
    pub label: String,
    pub created_at: String,
    pub file_count: u32,
    pub new_snapshots: u32,
}

#[derive(Serialize)]
struct CheckpointMember {
    file_id: String,
    path: String,
    snapshot_id: String,
    blob_hash: String,
}

/// 为当前作品全部受管活跃文件创建一次整部检查点并写入 `work_snapshots` 表。
pub fn create_work_checkpoint(
    root: &WorkRoot,
    db: &WorkDb,
    _manifest: &Manifest,
    label: &str,
) -> Result<WorkCheckpointSummary> {
    let trimmed = label.trim();
    let label_len = trimmed.chars().count();
    if label_len == 0 || label_len > 120 || trimmed.chars().any(char::is_control) {
        return Err(Error::Corrupt("检查点名称须为 1–120 个可见字符。".into()));
    }

    let now_utc = current_utc()?;
    let active = list_active_files(db)?;
    let mut members = Vec::with_capacity(active.len());
    let mut new_snapshots: u32 = 0;

    for file in active {
        let Ok(bytes) = root.read_head(&file.path, zembla_storage::agent::MAX_READ_DOCUMENT + 1)
        else {
            continue;
        };
        if bytes.len() > zembla_storage::agent::MAX_READ_DOCUMENT {
            continue;
        }
        if let Some(created) = create_snapshot_at(
            db,
            &file.id,
            &bytes,
            SnapshotSource::Manual,
            Some(trimmed),
            None,
            &now_utc,
        )? {
            new_snapshots = new_snapshots.saturating_add(1);
            members.push(CheckpointMember {
                file_id: file.id,
                path: file.path.to_string(),
                snapshot_id: created.id,
                blob_hash: created.blob_hash,
            });
        } else if let Some(prev) = latest_snapshot(db, &file.id)? {
            members.push(CheckpointMember {
                file_id: file.id,
                path: file.path.to_string(),
                snapshot_id: prev.id,
                blob_hash: prev.blob_hash,
            });
        }
    }

    let members_json =
        serde_json::to_string(&members).map_err(|e| Error::Corrupt(e.to_string()))?;
    let row = insert_work_snapshot(db, &now_utc, trimmed, &members_json)?;
    Ok(WorkCheckpointSummary {
        id: row.id,
        label: row.label,
        created_at: row.created_at,
        file_count: u32::try_from(members.len()).unwrap_or(u32::MAX),
        new_snapshots,
    })
}

/// 文本差异统计与截断输出。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DiffSummary {
    pub diff: String,
    pub added_lines: u32,
    pub removed_lines: u32,
    pub identical: bool,
    pub truncated: bool,
}

/// 生成统一 diff 并统计增删行数，超出 `max_bytes` 时按 UTF-8 字符边界安全截断。
pub fn diff_texts(path: &str, before: &str, after: &str, max_bytes: usize) -> DiffSummary {
    if before == after {
        return DiffSummary {
            diff: String::new(),
            added_lines: 0,
            removed_lines: 0,
            identical: true,
            truncated: false,
        };
    }
    let full = unified_diff(path, before, after);
    let mut added_lines: u32 = 0;
    let mut removed_lines: u32 = 0;
    for line in full.lines() {
        if line.starts_with('+') && !line.starts_with("+++") {
            added_lines = added_lines.saturating_add(1);
        } else if line.starts_with('-') && !line.starts_with("---") {
            removed_lines = removed_lines.saturating_add(1);
        }
    }
    if full.len() <= max_bytes {
        return DiffSummary {
            diff: full,
            added_lines,
            removed_lines,
            identical: false,
            truncated: false,
        };
    }
    let mut end = max_bytes;
    while end > 0 && !full.is_char_boundary(end) {
        end -= 1;
    }
    DiffSummary {
        diff: format!("{}\n…（差异输出已按上限截断）", &full[..end]),
        added_lines,
        removed_lines,
        identical: false,
        truncated: true,
    }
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
    fn shorter_interval_only_affects_automatic_snapshots() {
        let (db, id) = setup_db_with_file();
        let save = |bytes: &[u8], time: &str| {
            create_with_interval(
                &db,
                &id,
                bytes,
                SnapshotSource::Auto,
                None,
                None,
                (time, 60),
            )
            .unwrap()
        };
        assert!(save(b"1", "2026-11-18T10:00:00Z").is_some());
        assert!(save(b"2", "2026-11-18T10:00:59Z").is_none());
        assert!(save(b"2", "2026-11-18T10:01:00Z").is_some());
        assert!(save(b"2", "2026-11-18T10:02:00Z").is_none());
        assert_eq!(zembla_storage::snapshots::usage(&db).unwrap().0, 2);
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

    #[test]
    fn creates_work_checkpoint_and_computes_diff_summary() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = zembla_storage::work::create_work(tmp.path(), "检查点测试", vec![]).unwrap();
        let root = WorkRoot::new(&dir).unwrap();
        let manifest: Manifest = serde_json::from_slice(
            &root
                .read(&zembla_core::path::WorkPath::new("zembla.json").unwrap())
                .unwrap(),
        )
        .unwrap();
        let db = WorkDb::open_in_memory().unwrap();
        let p1 = zembla_core::path::WorkPath::new("正文/第一章.md").unwrap();
        let p2 = zembla_core::path::WorkPath::new("大纲/全书.md").unwrap();
        root.write(&p1, "第一版正文。\n".as_bytes()).unwrap();
        root.write(&p2, "全书大纲。\n".as_bytes()).unwrap();
        zembla_storage::index::scan_work(&root, &db, &manifest).unwrap();

        let cp1 = create_work_checkpoint(&root, &db, &manifest, "大修前备份").unwrap();
        // create_work 自带初始大纲模板文件，加上本测试写入的两篇正文/大纲共 3 个活跃文件。
        assert_eq!(cp1.file_count, 3);
        assert_eq!(cp1.new_snapshots, 3);

        // 内容未变再次创建检查点应复用原有快照而不产生新 snapshot / blob。
        let cp2 = create_work_checkpoint(&root, &db, &manifest, "二次确认").unwrap();
        assert_eq!(cp2.file_count, 3);
        assert_eq!(cp2.new_snapshots, 0);

        let same = diff_texts("正文/第一章.md", "相同\n", "相同\n", 1024);
        assert!(same.identical);
        assert_eq!(same.added_lines, 0);

        let changed = diff_texts(
            "正文/第一章.md",
            "旧行1\n旧行2\n",
            "旧行1\n新行2\n新增3\n",
            32,
        );
        assert!(!changed.identical);
        assert_eq!(changed.removed_lines, 1);
        assert_eq!(changed.added_lines, 2);
        assert!(changed.truncated);
    }
}
