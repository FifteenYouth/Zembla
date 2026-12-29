//! 作品 SQLite 数据库连接与迁移框架。
//!
//! 见 `docs/plan/04-存储与快照.md` 第 4 节：每个作品一个 `<作品>/.zembla/project.db`，
//! 启用 WAL 模式与外键约束，按 `PRAGMA user_version` 顺序执行只增不改的 SQL 迁移。

use crate::{Error, Result};
use rusqlite::Connection;
use std::{fs, io, path::Path, sync::Mutex};

/// 按版本升序排列的内置迁移；已发布的文件禁止修改。
const MIGRATIONS: &[(i32, &str)] = &[
    (1, include_str!("../migrations/0001_init.sql")),
    (2, include_str!("../migrations/0002_file_ops_log.sql")),
    (
        3,
        include_str!("../migrations/0003_harness_session_settings.sql"),
    ),
    (
        4,
        include_str!("../migrations/0004_conversation_messages.sql"),
    ),
    (
        5,
        include_str!("../migrations/0005_conversation_recovery.sql"),
    ),
    (6, include_str!("../migrations/0006_work_decisions.sql")),
    (
        7,
        include_str!("../migrations/0007_conversation_organization.sql"),
    ),
    (8, include_str!("../migrations/0008_conversation_usage.sql")),
    (
        9,
        include_str!("../migrations/0009_harness_runtime_objects.sql"),
    ),
    (
        10,
        include_str!("../migrations/0010_harness_context_pool.sql"),
    ),
    (
        11,
        include_str!("../migrations/0011_forge_engine_and_migration.sql"),
    ),
    (12, include_str!("../migrations/0012_book_preferences.sql")),
    (13, include_str!("../migrations/0013_desk_threads.sql")),
    (
        14,
        include_str!("../migrations/0014_harness_generation_binding.sql"),
    ),
    (15, include_str!("../migrations/0015_desk_history.sql")),
    (
        16,
        include_str!("../migrations/0016_workflow_goal_history.sql"),
    ),
];

/// 当前程序支持的最高数据库架构版本。
pub const LATEST_SCHEMA_VERSION: i32 = 16;

/// 持有作品 SQLite 连接的线程安全包装。
#[derive(Debug)]
pub struct WorkDb {
    conn: Mutex<Connection>,
    scan: Mutex<()>,
}

impl WorkDb {
    /// 打开或创建指定路径的 `project.db`，配置 PRAGMA 并执行未应用的迁移。
    ///
    /// 调用方须先确认 `.zembla` 私有目录本身不是符号链接或 junction。
    pub fn open(db_path: &Path) -> Result<Self> {
        ensure_not_link(db_path)?;
        let mut conn = Connection::open(db_path)?;
        configure_connection(&conn, true)?;
        apply_migrations(&mut conn)?;
        Ok(Self {
            conn: Mutex::new(conn),
            scan: Mutex::new(()),
        })
    }

    /// 打开内存数据库并执行迁移，仅用于单元测试或无持久化会话。
    pub fn open_in_memory() -> Result<Self> {
        let mut conn = Connection::open_in_memory()?;
        configure_connection(&conn, false)?;
        apply_migrations(&mut conn)?;
        Ok(Self {
            conn: Mutex::new(conn),
            scan: Mutex::new(()),
        })
    }

    /// 在互斥锁保护下执行只读或事务性数据库操作。
    pub fn with_conn<T>(&self, f: impl FnOnce(&mut Connection) -> Result<T>) -> Result<T> {
        let mut guard = self
            .conn
            .lock()
            .map_err(|_| Error::DbState("数据库连接锁已损坏".into()))?;
        f(&mut guard)
    }

    /// 从读取磁盘到更新索引，串行化同一作品的扫描。
    pub(crate) fn lock_scan(&self) -> Result<std::sync::MutexGuard<'_, ()>> {
        self.scan
            .lock()
            .map_err(|_| Error::DbState("作品扫描锁已损坏".into()))
    }

    /// 查询当前数据库的 `user_version`。
    pub fn schema_version(&self) -> Result<i32> {
        self.with_conn(|conn| {
            let version: i32 = conn.pragma_query_value(None, "user_version", |row| row.get(0))?;
            Ok(version)
        })
    }
}

fn configure_connection(conn: &Connection, enable_wal: bool) -> Result<()> {
    if enable_wal {
        let _mode: String = conn.pragma_query_value(None, "journal_mode", |row| row.get(0))?;
        conn.pragma_update(None, "journal_mode", "WAL")?;
    }
    conn.pragma_update(None, "synchronous", "NORMAL")?;
    conn.pragma_update(None, "foreign_keys", "ON")?;
    conn.pragma_update(None, "busy_timeout", 5000)?;
    Ok(())
}

fn apply_migrations(conn: &mut Connection) -> Result<()> {
    let current: i32 = conn.pragma_query_value(None, "user_version", |row| row.get(0))?;
    if !(0..=LATEST_SCHEMA_VERSION).contains(&current) {
        return Err(Error::UnsupportedDbVersion {
            current,
            supported: LATEST_SCHEMA_VERSION,
        });
    }
    for &(version, sql) in MIGRATIONS {
        if version <= current {
            continue;
        }
        let tx = conn.transaction()?;
        tx.execute_batch(sql)?;
        if version == 4 {
            crate::agent::conversations::backfill_all_legacy_messages(&tx)?;
        }
        tx.pragma_update(None, "user_version", version)?;
        tx.commit()?;
    }
    Ok(())
}

pub(crate) fn ensure_not_link(path: &Path) -> Result<()> {
    match fs::symlink_metadata(path) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e.into()),
        Ok(meta) => {
            if meta.file_type().is_symlink() {
                return Err(Error::InvalidPath("数据库文件不允许是符号链接".into()));
            }
            if meta.is_dir() {
                return Err(Error::InvalidPath("数据库路径指向了一个文件夹".into()));
            }
            #[cfg(windows)]
            {
                use std::os::windows::fs::MetadataExt;
                const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
                if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
                    && is_windows_surrogate(path)?
                {
                    return Err(Error::InvalidPath(
                        "数据库文件不允许是重解析点快捷链接".into(),
                    ));
                }
            }
            Ok(())
        }
    }
}

#[cfg(windows)]
fn is_windows_surrogate(path: &Path) -> Result<bool> {
    use std::{
        ffi::c_void,
        os::windows::{fs::OpenOptionsExt, io::AsRawHandle},
    };
    const FILE_FLAG_OPEN_REPARSE_POINT: u32 = 0x0020_0000;
    const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
    const FILE_ATTRIBUTE_TAG_INFO_CLASS: i32 = 9;
    const NAME_SURROGATE_BIT: u32 = 0x2000_0000;

    #[repr(C)]
    struct FileAttributeTagInfo {
        attributes: u32,
        reparse_tag: u32,
    }

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetFileInformationByHandleEx(
            file: *mut c_void,
            class: i32,
            info: *mut c_void,
            size: u32,
        ) -> i32;
    }

    let file = fs::OpenOptions::new()
        .read(true)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)?;
    let mut info = FileAttributeTagInfo {
        attributes: 0,
        reparse_tag: 0,
    };
    // SAFETY: 句柄有效且缓冲区布局与 FILE_ATTRIBUTE_TAG_INFO 一致。
    let ok = unsafe {
        GetFileInformationByHandleEx(
            file.as_raw_handle(),
            FILE_ATTRIBUTE_TAG_INFO_CLASS,
            (&mut info as *mut FileAttributeTagInfo).cast(),
            std::mem::size_of::<FileAttributeTagInfo>() as u32,
        )
    };
    if ok == 0 {
        return Err(io::Error::last_os_error().into());
    }
    Ok(info.attributes & FILE_ATTRIBUTE_REPARSE_POINT != 0
        && info.reparse_tag & NAME_SURROGATE_BIT != 0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn migrates_fresh_database_and_sets_pragmas() {
        let tmp = tempfile::tempdir().unwrap();
        let db_path = tmp.path().join("中文目录").join("project.db");
        fs::create_dir_all(db_path.parent().unwrap()).unwrap();
        let db = WorkDb::open(&db_path).unwrap();
        assert_eq!(db.schema_version().unwrap(), LATEST_SCHEMA_VERSION);

        db.with_conn(|conn| {
            let mode: String = conn.pragma_query_value(None, "journal_mode", |r| r.get(0))?;
            assert_eq!(mode.to_ascii_lowercase(), "wal");
            let fk: i32 = conn.pragma_query_value(None, "foreign_keys", |r| r.get(0))?;
            assert_eq!(fk, 1);

            for table in [
                "files",
                "links",
                "blobs",
                "snapshots",
                "work_snapshots",
                "conversations",
                "conversation_messages",
                "conversation_recovery",
                "work_decisions",
                "annotations",
                "proposals",
                "file_ops",
                "file_op_steps",
                "work_roles",
                "assignments",
                "work_skill_bindings",
                "work_memory_entries",
                "workflow_runs",
                "workflow_steps",
                "workflow_attempts",
                "harness_artifacts",
                "harness_change_sets",
                "harness_approvals",
                "harness_events",
            ] {
                let count: i64 = conn.query_row(
                    "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = ?1",
                    [table],
                    |r| r.get(0),
                )?;
                assert_eq!(count, 1, "missing table {table}");
            }
            Ok(())
        })
        .unwrap();
    }

    #[test]
    fn reopening_database_is_idempotent_and_preserves_data() {
        let tmp = tempfile::tempdir().unwrap();
        let db_path = tmp.path().join("project.db");
        {
            let db = WorkDb::open(&db_path).unwrap();
            db.with_conn(|conn| {
                conn.execute(
                    "INSERT INTO files (id, path, kind) VALUES (?1, ?2, ?3)",
                    ["01TEST", "大纲/_大纲.md", "outline"],
                )?;
                Ok(())
            })
            .unwrap();
        }
        let db = WorkDb::open(&db_path).unwrap();
        assert_eq!(db.schema_version().unwrap(), LATEST_SCHEMA_VERSION);
        let count: i64 = db
            .with_conn(|conn| Ok(conn.query_row("SELECT COUNT(*) FROM files", [], |r| r.get(0))?))
            .unwrap();
        assert_eq!(count, 1);
    }

    #[test]
    fn migration_v7_keeps_existing_sessions_active_and_unpinned() {
        let tmp = tempfile::tempdir().unwrap();
        let db_path = tmp.path().join("project.db");
        {
            let conn = Connection::open(&db_path).unwrap();
            for &(_, sql) in &MIGRATIONS[..6] {
                conn.execute_batch(sql).unwrap();
            }
            conn.pragma_update(None, "user_version", 6).unwrap();
            conn.execute("INSERT INTO conversations (id, mode, title, created_at, updated_at, messages, harness_settings) VALUES ('old', 'harness_manuscript', '旧标题', '2026-12-16', '2026-12-16', '[]', '{}')", []).unwrap();
        }
        let db = WorkDb::open(&db_path).unwrap();
        db.with_conn(|conn| {
            let row: (String, bool, bool) = conn.query_row(
                "SELECT title, archived, pinned FROM conversations WHERE id = 'old'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )?;
            assert_eq!(row, ("旧标题".into(), false, false));
            Ok(())
        })
        .unwrap();
    }

    #[test]
    fn migrates_v4_latest_plan() {
        let tmp = tempfile::tempdir().unwrap();
        let db_path = tmp.path().join("project.db");
        {
            let conn = Connection::open(&db_path).unwrap();
            for &(_, sql) in &MIGRATIONS[..4] {
                conn.execute_batch(sql).unwrap();
            }
            conn.pragma_update(None, "user_version", 4).unwrap();
            conn.execute("INSERT INTO conversations (id, mode, title, created_at, updated_at, messages, harness_settings) VALUES ('conv-v4', 'harness', '旧会话', '2026-12-16', '2026-12-16', '[]', '{}')", []).unwrap();
            for (seq, title) in [(0, "旧计划"), (1, "最新计划")] {
                let payload = serde_json::json!({"role":"notice", "content":"计划", "plan":{"title":title, "steps":[{"title":"继续", "status":"pending"}]}}).to_string();
                conn.execute("INSERT INTO conversation_messages (conversation_id, seq, role, payload, created_at) VALUES ('conv-v4', ?1, 'notice', ?2, '2026-12-16')", rusqlite::params![seq, payload]).unwrap();
            }
        }
        let db = WorkDb::open(&db_path).unwrap();
        db.with_conn(|conn| {
            let plan: String = conn.query_row(
                "SELECT latest_plan FROM conversation_recovery WHERE conversation_id = 'conv-v4'",
                [],
                |row| row.get(0),
            )?;
            assert_eq!(
                serde_json::from_str::<serde_json::Value>(&plan)?["title"],
                "最新计划"
            );
            Ok(())
        })
        .unwrap();
    }

    #[test]
    fn rejects_future_schema_version() {
        let tmp = tempfile::tempdir().unwrap();
        let db_path = tmp.path().join("project.db");
        {
            let conn = Connection::open(&db_path).unwrap();
            conn.pragma_update(None, "user_version", 999).unwrap();
        }
        assert!(matches!(
            WorkDb::open(&db_path),
            Err(Error::UnsupportedDbVersion {
                current: 999,
                supported: LATEST_SCHEMA_VERSION
            })
        ));
    }

    #[test]
    fn migrates_v1_database_to_latest_preserving_data() {
        let tmp = tempfile::tempdir().unwrap();
        let db_path = tmp.path().join("project.db");
        {
            let conn = Connection::open(&db_path).unwrap();
            conn.execute_batch(include_str!("../migrations/0001_init.sql"))
                .unwrap();
            conn.pragma_update(None, "user_version", 1).unwrap();
            conn.execute(
                "INSERT INTO files (id, path, kind) VALUES (?1, ?2, ?3)",
                ["01V1", "大纲/_大纲.md", "outline"],
            )
            .unwrap();
        }
        let db = WorkDb::open(&db_path).unwrap();
        assert_eq!(db.schema_version().unwrap(), LATEST_SCHEMA_VERSION);
        let (files_count, ops_count): (i64, i64) = db
            .with_conn(|conn| {
                let f: i64 = conn.query_row("SELECT COUNT(*) FROM files", [], |r| r.get(0))?;
                let o: i64 = conn.query_row("SELECT COUNT(*) FROM file_ops", [], |r| r.get(0))?;
                Ok((f, o))
            })
            .unwrap();
        assert_eq!(files_count, 1);
        assert_eq!(ops_count, 0);
    }

    #[test]
    fn migrates_v3_conversations_json_into_conversation_messages_table() {
        let tmp = tempfile::tempdir().unwrap();
        let db_path = tmp.path().join("project.db");
        {
            let conn = Connection::open(&db_path).unwrap();
            conn.execute_batch(include_str!("../migrations/0001_init.sql"))
                .unwrap();
            conn.execute_batch(include_str!("../migrations/0002_file_ops_log.sql"))
                .unwrap();
            conn.execute_batch(include_str!(
                "../migrations/0003_harness_session_settings.sql"
            ))
            .unwrap();
            conn.pragma_update(None, "user_version", 3).unwrap();
            conn.execute(
                "INSERT INTO conversations (id, mode, title, created_at, updated_at, messages, harness_settings) VALUES (?1, ?2, ?3, ?4, ?4, ?5, ?6)",
                rusqlite::params![
                    "conv-v3",
                    "harness",
                    "旧会话",
                    "2026-12-16T00:00:00Z",
                    r#"[{"role":"user","content":"第一问"},{"role":"notice","content":"压缩","compaction":{"summary":"摘要","compacted_count":1,"before_tokens":100,"after_tokens":20,"created_at":"2026-12-16T00:01:00Z","kept_recent_count":1}},{"role":"assistant","content":"回复"}]"#,
                    r#"{"endpoint":"https://example.com/v1/chat/completions","model":"default-model","effort":"default"}"#,
                ],
            )
            .unwrap();
        }

        let db = WorkDb::open(&db_path).unwrap();
        assert_eq!(db.schema_version().unwrap(), LATEST_SCHEMA_VERSION);
        db.with_conn(|conn| {
            let legacy_col: String = conn.query_row(
                "SELECT messages FROM conversations WHERE id = 'conv-v3'",
                [],
                |r| r.get(0),
            )?;
            assert_eq!(legacy_col, "[]");
            let count: i64 = conn.query_row(
                "SELECT COUNT(*) FROM conversation_messages WHERE conversation_id = 'conv-v3'",
                [],
                |r| r.get(0),
            )?;
            assert_eq!(count, 3);
            let comp_count: i64 = conn.query_row(
                "SELECT COUNT(*) FROM conversation_messages WHERE conversation_id = 'conv-v3' AND has_compaction = 1",
                [],
                |r| r.get(0),
            )?;
            assert_eq!(comp_count, 1);
            Ok(())
        })
        .unwrap();
    }

    #[test]
    fn migrates_v8_database_to_v9_without_touching_legacy_tables() {
        let tmp = tempfile::tempdir().unwrap();
        let db_path = tmp.path().join("project.db");
        {
            let conn = Connection::open(&db_path).unwrap();
            for &(_, sql) in &MIGRATIONS[..8] {
                conn.execute_batch(sql).unwrap();
            }
            conn.pragma_update(None, "user_version", 8).unwrap();
            conn.execute(
                "INSERT INTO files (id, path, kind) VALUES ('01LEGACY', '正文/第一章.md', 'manuscript')",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO work_decisions (id, content, source_conversation_id, updated_at) VALUES ('dec-1', '保留悬念', 'conv-1', '2026-12-28')",
                [],
            )
            .unwrap();
        }

        let db = WorkDb::open(&db_path).unwrap();
        assert_eq!(db.schema_version().unwrap(), LATEST_SCHEMA_VERSION);
        db.with_conn(|conn| {
            let file_count: i64 = conn.query_row("SELECT COUNT(*) FROM files", [], |r| r.get(0))?;
            let decision_count: i64 =
                conn.query_row("SELECT COUNT(*) FROM work_decisions", [], |r| r.get(0))?;
            let runs_count: i64 =
                conn.query_row("SELECT COUNT(*) FROM workflow_runs", [], |r| r.get(0))?;
            assert_eq!(file_count, 1);
            assert_eq!(decision_count, 1);
            assert_eq!(runs_count, 0);
            Ok(())
        })
        .unwrap();
    }
}
