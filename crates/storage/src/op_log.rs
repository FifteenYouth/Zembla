//! 文件操作日志与启动恢复（T2.1a）。
//!
//! 见 `docs/plan/04-存储与快照.md` 第 2.5 节与第 4.3 节：
//! 涉及多步磁盘变更或跨多文件的操作通过操作日志记录每步状态与内容备份，
//! 运行期失败立即逆序回滚；若进程中途崩溃，下次打开作品时在 `scan_work`
//! 之前自动识别未完成操作并回滚到一致状态。

use crate::{Error, Result, db::WorkDb, work_fs::WorkRoot};
use rusqlite::{Connection, OptionalExtension, params};
use std::io;
use zembla_core::{naming::comparison_key, path::WorkPath};

/// 操作主记录的类型。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OpKind {
    Create,
    Rename,
    Move,
    Delete,
    Renumber,
    RewriteLinks,
}

impl OpKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Create => "create",
            Self::Rename => "rename",
            Self::Move => "move",
            Self::Delete => "delete",
            Self::Renumber => "renumber",
            Self::RewriteLinks => "rewrite_links",
        }
    }

    pub fn parse(value: &str) -> Result<Self> {
        match value {
            "create" => Ok(Self::Create),
            "rename" => Ok(Self::Rename),
            "move" => Ok(Self::Move),
            "delete" => Ok(Self::Delete),
            "renumber" => Ok(Self::Renumber),
            "rewrite_links" => Ok(Self::RewriteLinks),
            other => Err(Error::DbState(format!("未知的操作类型：{other}"))),
        }
    }
}

/// 操作主记录的状态。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OpStatus {
    Preparing,
    Executing,
    Completed,
    RollingBack,
    RolledBack,
}

impl OpStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Preparing => "preparing",
            Self::Executing => "executing",
            Self::Completed => "completed",
            Self::RollingBack => "rolling_back",
            Self::RolledBack => "rolled_back",
        }
    }

    pub fn parse(value: &str) -> Result<Self> {
        match value {
            "preparing" => Ok(Self::Preparing),
            "executing" => Ok(Self::Executing),
            "completed" => Ok(Self::Completed),
            "rolling_back" => Ok(Self::RollingBack),
            "rolled_back" => Ok(Self::RolledBack),
            other => Err(Error::DbState(format!("未知的操作状态：{other}"))),
        }
    }
}

/// 单个操作步骤的类型。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StepKind {
    RenamePath,
    WriteFile,
    CreateFile,
    CreateDir,
    DeleteFile,
    DeleteDir,
}

impl StepKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::RenamePath => "rename_path",
            Self::WriteFile => "write_file",
            Self::CreateFile => "create_file",
            Self::CreateDir => "create_dir",
            Self::DeleteFile => "delete_file",
            Self::DeleteDir => "delete_dir",
        }
    }

    pub fn parse(value: &str) -> Result<Self> {
        match value {
            "rename_path" => Ok(Self::RenamePath),
            "write_file" => Ok(Self::WriteFile),
            "create_file" => Ok(Self::CreateFile),
            "create_dir" => Ok(Self::CreateDir),
            "delete_file" => Ok(Self::DeleteFile),
            "delete_dir" => Ok(Self::DeleteDir),
            other => Err(Error::DbState(format!("未知的操作步骤类型：{other}"))),
        }
    }
}

/// 单个操作步骤的状态。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StepStatus {
    Pending,
    Running,
    Done,
    RolledBack,
}

impl StepStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Pending => "pending",
            Self::Running => "running",
            Self::Done => "done",
            Self::RolledBack => "rolled_back",
        }
    }

    pub fn parse(value: &str) -> Result<Self> {
        match value {
            "pending" => Ok(Self::Pending),
            "running" => Ok(Self::Running),
            "done" => Ok(Self::Done),
            "rolled_back" => Ok(Self::RolledBack),
            other => Err(Error::DbState(format!("未知的步骤状态：{other}"))),
        }
    }
}

/// 待执行的操作计划。
#[derive(Debug, Clone)]
pub struct OpPlan {
    pub kind: OpKind,
    pub detail: Option<String>,
    pub steps: Vec<PlannedStep>,
}

/// 计划中的单步磁盘操作。
#[derive(Debug, Clone)]
pub enum PlannedStep {
    RenameFileChecked {
        src_path: WorkPath,
        dst_path: WorkPath,
        base_hash: String,
    },
    RenamePath {
        src_path: WorkPath,
        dst_path: WorkPath,
    },
    WriteFile {
        path: WorkPath,
        prev_bytes: Option<Vec<u8>>,
        next_bytes: Vec<u8>,
    },
    CreateFile {
        path: WorkPath,
        bytes: Vec<u8>,
    },
    CreateDir {
        path: WorkPath,
    },
    DeleteFile {
        path: WorkPath,
    },
    DeleteFileChecked {
        path: WorkPath,
        bytes: Vec<u8>,
    },
    DeleteDir {
        path: WorkPath,
    },
    DeleteEmptyDir {
        path: WorkPath,
    },
}

/// 启动恢复统计信息。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct RecoveryReport {
    pub recovered_ops: usize,
    pub rolled_back_steps: usize,
}

/// 操作执行摘要。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OpRecord {
    pub id: String,
    pub kind: OpKind,
    pub status: OpStatus,
}

struct PreparedStep {
    id: String,
    seq: i64,
    kind: StepKind,
    file_id: Option<String>,
    src_path: Option<WorkPath>,
    dst_path: WorkPath,
    prev_hash: Option<String>,
    next_hash: Option<String>,
    next_bytes: Option<Vec<u8>>,
}

struct StoredStep {
    id: String,
    kind: StepKind,
    file_id: Option<String>,
    src_path: Option<String>,
    dst_path: String,
    prev_hash: Option<String>,
    status: StepStatus,
}

/// 向步骤列表追加重命名步骤；若在 Windows 下仅大小写变化，自动拆成两步（经临时路径中转）。
pub fn push_rename_steps(
    steps: &mut Vec<PlannedStep>,
    src_path: WorkPath,
    dst_path: WorkPath,
) -> Result<()> {
    if src_path == dst_path {
        return Ok(());
    }
    if is_case_only_rename(&src_path, &dst_path) {
        let temp_path = make_temp_rename_path(&src_path)?;
        steps.push(PlannedStep::RenamePath {
            src_path,
            dst_path: temp_path.clone(),
        });
        steps.push(PlannedStep::RenamePath {
            src_path: temp_path,
            dst_path,
        });
    } else {
        steps.push(PlannedStep::RenamePath { src_path, dst_path });
    }
    Ok(())
}

fn is_case_only_rename(src: &WorkPath, dst: &WorkPath) -> bool {
    src != dst && comparison_key(src.as_str()) == comparison_key(dst.as_str())
}

fn make_temp_rename_path(src: &WorkPath) -> Result<WorkPath> {
    let token = ulid::Ulid::generate().to_string();
    let short = &token[..token.len().min(16)];
    let temp_name = format!(".__ren_{short}.tmp");
    let full = match src.as_str().rsplit_once('/') {
        Some((parent, _)) => format!("{parent}/{temp_name}"),
        None => temp_name,
    };
    Ok(WorkPath::new(full)?)
}

/// 按操作日志执行计划；任一步运行期失败时立即逆序回滚并置为 `rolled_back`。
pub fn execute_op(work_root: &WorkRoot, db: &WorkDb, plan: OpPlan) -> Result<String> {
    execute_op_with_hook(work_root, db, plan, |_| {})
}

/// 与 [`execute_op`] 相同，但在每一步状态落库或执行后触发钩子（供崩溃恢复集成测试使用）。
#[doc(hidden)]
pub fn execute_op_with_hook<F>(
    work_root: &WorkRoot,
    db: &WorkDb,
    plan: OpPlan,
    mut after_step: F,
) -> Result<String>
where
    F: FnMut(usize),
{
    let op_id = ulid::Ulid::generate().to_string();
    let prepared = prepare_op(work_root, db, &op_id, &plan)?;
    update_op_status(db, &op_id, OpStatus::Executing)?;

    for (idx, (step, planned)) in prepared.iter().zip(&plan.steps).enumerate() {
        if let Err(err) = execute_single_step(work_root, db, step, planned) {
            tracing::warn!(op_id = %op_id, seq = step.seq, error = %err, "文件操作步骤失败，开始回滚");
            if let Err(rb_err) = rollback_op(work_root, db, &op_id) {
                tracing::error!(op_id = %op_id, error = %rb_err, "运行期回滚失败，将由下次启动恢复");
            }
            return Err(err);
        }
        after_step(idx);
    }

    update_op_status(db, &op_id, OpStatus::Completed)?;
    Ok(op_id)
}

/// 启动恢复：识别所有未完成的操作日志并逆序回滚到操作前的一致状态。
///
/// 必须在打开作品获得锁之后、执行 [`crate::index::scan_work`] 之前调用。
pub fn recover_pending_ops(work_root: &WorkRoot, db: &WorkDb) -> Result<RecoveryReport> {
    let pending: Vec<(String, OpStatus)> = db.with_conn(|conn| {
        let mut stmt = conn.prepare(
            "SELECT id, status FROM file_ops
             WHERE status IN ('preparing', 'executing', 'rolling_back')
             ORDER BY created_at DESC, id DESC",
        )?;
        let rows = stmt.query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })?;
        let mut out = Vec::new();
        for item in rows {
            let (id, status_str) = item?;
            out.push((id, OpStatus::parse(&status_str)?));
        }
        Ok(out)
    })?;

    let mut report = RecoveryReport::default();
    for (op_id, status) in pending {
        if status == OpStatus::Preparing {
            let has_started_steps: bool = db.with_conn(|conn| {
                let count: i64 = conn.query_row(
                    "SELECT COUNT(*) FROM file_op_steps
                     WHERE op_id = ?1 AND status IN ('running', 'done')",
                    [&op_id],
                    |r| r.get(0),
                )?;
                Ok(count > 0)
            })?;
            if !has_started_steps {
                update_op_status(db, &op_id, OpStatus::RolledBack)?;
                report.recovered_ops += 1;
                continue;
            }
        }
        let rolled = rollback_op(work_root, db, &op_id)?;
        report.recovered_ops += 1;
        report.rolled_back_steps += rolled;
    }

    Ok(report)
}

/// 查询所有操作主记录（按时间升序，用于诊断与测试）。
pub fn list_ops(db: &WorkDb) -> Result<Vec<OpRecord>> {
    db.with_conn(|conn| {
        let mut stmt =
            conn.prepare("SELECT id, kind, status FROM file_ops ORDER BY created_at ASC, id ASC")?;
        let rows = stmt.query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
            ))
        })?;
        let mut out = Vec::new();
        for item in rows {
            let (id, kind_str, status_str) = item?;
            out.push(OpRecord {
                id,
                kind: OpKind::parse(&kind_str)?,
                status: OpStatus::parse(&status_str)?,
            });
        }
        Ok(out)
    })
}

fn prepare_op(
    work_root: &WorkRoot,
    db: &WorkDb,
    op_id: &str,
    plan: &OpPlan,
) -> Result<Vec<PreparedStep>> {
    let now_utc = crate::work::current_utc()?;

    // 先在事务外完成只读磁盘检查，避免长时间持有 SQLite 写锁。
    enum StepPayload {
        Rename {
            src_path: WorkPath,
            dst_path: WorkPath,
        },
        Write {
            path: WorkPath,
            prev_bytes: Option<Vec<u8>>,
            next_bytes: Vec<u8>,
        },
        CreateFile {
            path: WorkPath,
            bytes: Vec<u8>,
        },
        CreateDir {
            path: WorkPath,
        },
        DeleteFile {
            path: WorkPath,
            prev_bytes: Vec<u8>,
        },
        DeleteDir {
            path: WorkPath,
        },
    }

    let mut payloads = Vec::with_capacity(plan.steps.len());
    for step in &plan.steps {
        match step {
            PlannedStep::RenamePath { src_path, dst_path }
            | PlannedStep::RenameFileChecked {
                src_path, dst_path, ..
            } => {
                payloads.push(StepPayload::Rename {
                    src_path: src_path.clone(),
                    dst_path: dst_path.clone(),
                });
            }
            PlannedStep::WriteFile {
                path,
                prev_bytes,
                next_bytes,
            } => {
                let resolved_prev = match prev_bytes {
                    Some(bytes) => Some(bytes.clone()),
                    None if work_root.exists_exact_case(path)? => Some(work_root.read(path)?),
                    None => None,
                };
                payloads.push(StepPayload::Write {
                    path: path.clone(),
                    prev_bytes: resolved_prev,
                    next_bytes: next_bytes.clone(),
                });
            }
            PlannedStep::CreateFile { path, bytes } => {
                payloads.push(StepPayload::CreateFile {
                    path: path.clone(),
                    bytes: bytes.clone(),
                });
            }
            PlannedStep::CreateDir { path } => {
                payloads.push(StepPayload::CreateDir { path: path.clone() });
            }
            PlannedStep::DeleteFile { path } => {
                let prev_bytes = work_root.read(path)?;
                payloads.push(StepPayload::DeleteFile {
                    path: path.clone(),
                    prev_bytes,
                });
            }
            PlannedStep::DeleteFileChecked { path, bytes } => {
                payloads.push(StepPayload::DeleteFile {
                    path: path.clone(),
                    prev_bytes: bytes.clone(),
                });
            }
            PlannedStep::DeleteDir { path } | PlannedStep::DeleteEmptyDir { path } => {
                payloads.push(StepPayload::DeleteDir { path: path.clone() });
            }
        }
    }

    db.with_conn(|conn| {
        let tx = conn.transaction()?;
        tx.execute(
            "INSERT INTO file_ops (id, kind, status, detail, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?5)",
            params![
                op_id,
                plan.kind.as_str(),
                OpStatus::Preparing.as_str(),
                plan.detail,
                now_utc
            ],
        )?;

        let mut prepared = Vec::with_capacity(payloads.len());
        let mut insert_step = tx.prepare(
            "INSERT INTO file_op_steps
             (id, op_id, seq, step_kind, file_id, src_path, dst_path, prev_hash, next_hash, status)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
        )?;

        for (idx, payload) in payloads.into_iter().enumerate() {
            let seq = i64::try_from(idx).map_err(|_| Error::DbState("步骤数量溢出".into()))?;
            let step_id = ulid::Ulid::generate().to_string();
            let item = match payload {
                StepPayload::Rename { src_path, dst_path } => {
                    let file_id = lookup_active_file_id(&tx, &src_path)?;
                    PreparedStep {
                        id: step_id,
                        seq,
                        kind: StepKind::RenamePath,
                        file_id,
                        src_path: Some(src_path),
                        dst_path,
                        prev_hash: None,
                        next_hash: None,
                        next_bytes: None,
                    }
                }
                StepPayload::Write {
                    path,
                    prev_bytes,
                    next_bytes,
                } => {
                    let file_id = lookup_active_file_id(&tx, &path)?;
                    let prev_hash = match prev_bytes {
                        Some(ref bytes) => Some(store_blob(&tx, bytes)?),
                        None => None,
                    };
                    let next_hash = store_blob(&tx, &next_bytes)?;
                    PreparedStep {
                        id: step_id,
                        seq,
                        kind: StepKind::WriteFile,
                        file_id,
                        src_path: None,
                        dst_path: path,
                        prev_hash,
                        next_hash: Some(next_hash),
                        next_bytes: Some(next_bytes),
                    }
                }
                StepPayload::CreateFile { path, bytes } => {
                    let file_id = Some(ulid::Ulid::generate().to_string());
                    let next_hash = store_blob(&tx, &bytes)?;
                    PreparedStep {
                        id: step_id,
                        seq,
                        kind: StepKind::CreateFile,
                        file_id,
                        src_path: None,
                        dst_path: path,
                        prev_hash: None,
                        next_hash: Some(next_hash),
                        next_bytes: Some(bytes),
                    }
                }
                StepPayload::CreateDir { path } => PreparedStep {
                    id: step_id,
                    seq,
                    kind: StepKind::CreateDir,
                    file_id: None,
                    src_path: None,
                    dst_path: path,
                    prev_hash: None,
                    next_hash: None,
                    next_bytes: None,
                },
                StepPayload::DeleteFile { path, prev_bytes } => {
                    let file_id = lookup_active_file_id(&tx, &path)?;
                    let prev_hash = store_blob(&tx, &prev_bytes)?;
                    PreparedStep {
                        id: step_id,
                        seq,
                        kind: StepKind::DeleteFile,
                        file_id,
                        src_path: None,
                        dst_path: path,
                        prev_hash: Some(prev_hash),
                        next_hash: None,
                        next_bytes: None,
                    }
                }
                StepPayload::DeleteDir { path } => PreparedStep {
                    id: step_id,
                    seq,
                    kind: StepKind::DeleteDir,
                    file_id: None,
                    src_path: None,
                    dst_path: path,
                    prev_hash: None,
                    next_hash: None,
                    next_bytes: None,
                },
            };

            insert_step.execute(params![
                item.id,
                op_id,
                item.seq,
                item.kind.as_str(),
                item.file_id,
                item.src_path.as_ref().map(WorkPath::as_str),
                item.dst_path.as_str(),
                item.prev_hash,
                item.next_hash,
                StepStatus::Pending.as_str(),
            ])?;
            prepared.push(item);
        }

        drop(insert_step);
        tx.commit()?;
        Ok(prepared)
    })
}

fn execute_single_step(
    work_root: &WorkRoot,
    db: &WorkDb,
    step: &PreparedStep,
    planned: &PlannedStep,
) -> Result<()> {
    match step.kind {
        StepKind::RenamePath => {
            let src = step
                .src_path
                .as_ref()
                .ok_or_else(|| Error::DbState("改名步骤缺少源路径".into()))?;
            update_step_status(db, &step.id, StepStatus::Running)?;
            if let PlannedStep::RenameFileChecked { base_hash, .. } = planned
                && blake3::hash(&work_root.read(src)?).to_hex().as_str() != base_hash
            {
                return Err(Error::Conflict(src.to_string()));
            }
            work_root.rename_direct(src, &step.dst_path)?;
            db.with_conn(|conn| {
                let tx = conn.transaction()?;
                apply_path_rename_in_db(&tx, src, &step.dst_path)?;
                tx.execute(
                    "UPDATE file_op_steps SET status = ?1 WHERE id = ?2",
                    params![StepStatus::Done.as_str(), step.id],
                )?;
                tx.commit()?;
                Ok(())
            })?;
        }
        StepKind::WriteFile => {
            update_step_status(db, &step.id, StepStatus::Running)?;
            let bytes = step
                .next_bytes
                .as_deref()
                .ok_or_else(|| Error::DbState("写文件步骤缺少新内容".into()))?;
            let next_hash = step
                .next_hash
                .as_deref()
                .ok_or_else(|| Error::DbState("写文件步骤缺少内容哈希".into()))?;
            work_root.write(&step.dst_path, bytes)?;
            let mtime_ns = work_root.modified_ns(&step.dst_path)?;
            db.with_conn(|conn| {
                let tx = conn.transaction()?;
                let updated = tx.execute(
                    "UPDATE files SET content_hash = ?1, mtime_ns = ?2
                     WHERE path = ?3 AND deleted_at IS NULL",
                    params![next_hash, mtime_ns, step.dst_path.as_str()],
                )?;
                if updated == 0 {
                    let id = step
                        .file_id
                        .clone()
                        .unwrap_or_else(|| ulid::Ulid::generate().to_string());
                    tx.execute(
                        "INSERT INTO files (id, path, kind, content_hash, mtime_ns, deleted_at)
                         VALUES (?1, ?2, 'other', ?3, ?4, NULL)",
                        params![id, step.dst_path.as_str(), next_hash, mtime_ns],
                    )?;
                }
                tx.execute(
                    "UPDATE file_op_steps SET status = ?1 WHERE id = ?2",
                    params![StepStatus::Done.as_str(), step.id],
                )?;
                tx.commit()?;
                Ok(())
            })?;
        }
        StepKind::CreateFile => {
            if work_root.exists_exact_case(&step.dst_path)? {
                return Err(Error::AlreadyExists);
            }
            update_step_status(db, &step.id, StepStatus::Running)?;
            let bytes = step
                .next_bytes
                .as_deref()
                .ok_or_else(|| Error::DbState("新建文件步骤缺少内容".into()))?;
            let next_hash = step
                .next_hash
                .as_deref()
                .ok_or_else(|| Error::DbState("新建文件步骤缺少哈希".into()))?;
            work_root.write(&step.dst_path, bytes)?;
            let mtime_ns = work_root.modified_ns(&step.dst_path)?;
            let file_id = step
                .file_id
                .clone()
                .unwrap_or_else(|| ulid::Ulid::generate().to_string());
            db.with_conn(|conn| {
                let tx = conn.transaction()?;
                tx.execute(
                    "INSERT INTO files (id, path, kind, content_hash, mtime_ns, deleted_at)
                     VALUES (?1, ?2, 'other', ?3, ?4, NULL)
                     ON CONFLICT(path) DO UPDATE SET
                       id = excluded.id,
                       content_hash = excluded.content_hash,
                       mtime_ns = excluded.mtime_ns,
                       deleted_at = NULL",
                    params![file_id, step.dst_path.as_str(), next_hash, mtime_ns],
                )?;
                tx.execute(
                    "UPDATE file_op_steps SET status = ?1 WHERE id = ?2",
                    params![StepStatus::Done.as_str(), step.id],
                )?;
                tx.commit()?;
                Ok(())
            })?;
        }
        StepKind::CreateDir => {
            if work_root.exists_exact_case(&step.dst_path)? {
                return Err(Error::AlreadyExists);
            }
            update_step_status(db, &step.id, StepStatus::Running)?;
            work_root.create_dir(&step.dst_path)?;
            update_step_status(db, &step.id, StepStatus::Done)?;
        }
        StepKind::DeleteFile => {
            if let PlannedStep::DeleteFileChecked { bytes, .. } = planned {
                let current = work_root
                    .read_recyclable_file(&step.dst_path, bytes.len().saturating_add(1))?;
                if &current != bytes {
                    return Err(Error::Conflict("文稿已变化，请重新生成删除提议。".into()));
                }
            }
            update_step_status(db, &step.id, StepStatus::Running)?;
            let now_utc = crate::work::current_utc()?;
            work_root.trash_file(&step.dst_path)?;
            db.with_conn(|conn| {
                let tx = conn.transaction()?;
                tx.execute(
                    "UPDATE files SET deleted_at = ?1 WHERE path = ?2 AND deleted_at IS NULL",
                    params![now_utc, step.dst_path.as_str()],
                )?;
                tx.execute(
                    "UPDATE file_op_steps SET status = ?1 WHERE id = ?2",
                    params![StepStatus::Done.as_str(), step.id],
                )?;
                tx.commit()?;
                Ok(())
            })?;
        }
        StepKind::DeleteDir => {
            update_step_status(db, &step.id, StepStatus::Running)?;
            if matches!(planned, PlannedStep::DeleteEmptyDir { .. }) {
                work_root.trash_empty_dir(&step.dst_path)?;
            } else {
                work_root.trash_entry(&step.dst_path)?;
            }
            update_step_status(db, &step.id, StepStatus::Done)?;
        }
    }

    Ok(())
}

fn rollback_op(work_root: &WorkRoot, db: &WorkDb, op_id: &str) -> Result<usize> {
    update_op_status(db, op_id, OpStatus::RollingBack)?;

    let steps: Vec<StoredStep> = db.with_conn(|conn| {
        let mut stmt = conn.prepare(
            "SELECT id, step_kind, file_id, src_path, dst_path, prev_hash, status
             FROM file_op_steps
             WHERE op_id = ?1 AND status IN ('running', 'done')
             ORDER BY seq DESC",
        )?;
        let rows = stmt.query_map([op_id], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, Option<String>>(2)?,
                row.get::<_, Option<String>>(3)?,
                row.get::<_, String>(4)?,
                row.get::<_, Option<String>>(5)?,
                row.get::<_, String>(6)?,
            ))
        })?;
        let mut out = Vec::new();
        for item in rows {
            let (id, kind_str, file_id, src_path, dst_path, prev_hash, status_str) = item?;
            out.push(StoredStep {
                id,
                kind: StepKind::parse(&kind_str)?,
                file_id,
                src_path,
                dst_path,
                prev_hash,
                status: StepStatus::parse(&status_str)?,
            });
        }
        Ok(out)
    })?;

    let mut rolled_count = 0usize;
    for step in steps {
        if step.status == StepStatus::RolledBack {
            continue;
        }
        rollback_single_step(work_root, db, &step)?;
        rolled_count += 1;
    }

    update_op_status(db, op_id, OpStatus::RolledBack)?;
    Ok(rolled_count)
}

fn rollback_single_step(work_root: &WorkRoot, db: &WorkDb, step: &StoredStep) -> Result<()> {
    match step.kind {
        StepKind::RenamePath => {
            let src_raw = step
                .src_path
                .as_deref()
                .ok_or_else(|| Error::DbState("改名回滚缺少源路径".into()))?;
            let src = WorkPath::new(src_raw)?;
            let dst = WorkPath::new(&step.dst_path)?;
            let dst_on_disk = work_root.exists_exact_case(&dst)?;
            let src_on_disk = work_root.exists_exact_case(&src)?;
            let mut renamed_back = false;
            if dst_on_disk && !src_on_disk {
                work_root.rename_direct(&dst, &src)?;
                renamed_back = true;
            } else if dst_on_disk && src_on_disk && step.status == StepStatus::Done {
                return Err(Error::Conflict(format!(
                    "回滚改名时源路径与目标路径同时存在：{} -> {}",
                    src.as_str(),
                    dst.as_str()
                )));
            }
            db.with_conn(|conn| {
                let tx = conn.transaction()?;
                if renamed_back || !dst_on_disk {
                    apply_path_rename_in_db(&tx, &dst, &src)?;
                }
                tx.execute(
                    "UPDATE file_op_steps SET status = ?1 WHERE id = ?2",
                    params![StepStatus::RolledBack.as_str(), step.id],
                )?;
                tx.commit()?;
                Ok(())
            })?;
        }
        StepKind::WriteFile => {
            let dst = WorkPath::new(&step.dst_path)?;
            if let Some(prev_hash) = step.prev_hash.as_deref() {
                let prev_bytes = db.with_conn(|conn| load_blob(conn, prev_hash))?;
                let already_matches = work_root.exists_exact_case(&dst)?
                    && work_root
                        .read(&dst)
                        .is_ok_and(|cur| blake3::hash(&cur).to_hex().as_str() == prev_hash);
                if !already_matches {
                    work_root.write(&dst, &prev_bytes)?;
                }
                let mtime_ns = work_root.modified_ns(&dst)?;
                db.with_conn(|conn| {
                    let tx = conn.transaction()?;
                    tx.execute(
                        "UPDATE files SET content_hash = ?1, mtime_ns = ?2
                         WHERE path = ?3 AND deleted_at IS NULL",
                        params![prev_hash, mtime_ns, dst.as_str()],
                    )?;
                    tx.execute(
                        "UPDATE file_op_steps SET status = ?1 WHERE id = ?2",
                        params![StepStatus::RolledBack.as_str(), step.id],
                    )?;
                    tx.commit()?;
                    Ok(())
                })?;
            } else {
                work_root.trash_entry(&dst)?;
                db.with_conn(|conn| {
                    let tx = conn.transaction()?;
                    tx.execute(
                        "DELETE FROM files WHERE path = ?1 AND deleted_at IS NULL",
                        [dst.as_str()],
                    )?;
                    tx.execute(
                        "UPDATE file_op_steps SET status = ?1 WHERE id = ?2",
                        params![StepStatus::RolledBack.as_str(), step.id],
                    )?;
                    tx.commit()?;
                    Ok(())
                })?;
            }
        }
        StepKind::CreateFile => {
            let dst = WorkPath::new(&step.dst_path)?;
            work_root.trash_entry(&dst)?;
            db.with_conn(|conn| {
                let tx = conn.transaction()?;
                if let Some(file_id) = step.file_id.as_deref() {
                    tx.execute("DELETE FROM files WHERE id = ?1", [file_id])?;
                } else {
                    tx.execute("DELETE FROM files WHERE path = ?1", [dst.as_str()])?;
                }
                tx.execute(
                    "UPDATE file_op_steps SET status = ?1 WHERE id = ?2",
                    params![StepStatus::RolledBack.as_str(), step.id],
                )?;
                tx.commit()?;
                Ok(())
            })?;
        }
        StepKind::CreateDir => {
            let dst = WorkPath::new(&step.dst_path)?;
            work_root.trash_entry(&dst)?;
            update_step_status(db, &step.id, StepStatus::RolledBack)?;
        }
        StepKind::DeleteFile => {
            if step.status == StepStatus::Pending {
                return update_step_status(db, &step.id, StepStatus::RolledBack);
            }
            let dst = WorkPath::new(&step.dst_path)?;
            let prev_hash = step
                .prev_hash
                .as_deref()
                .ok_or_else(|| Error::DbState("删除回滚缺少原内容哈希".into()))?;
            let prev_bytes = db.with_conn(|conn| load_blob(conn, prev_hash))?;
            if !work_root.exists_exact_case(&dst)? {
                work_root.write(&dst, &prev_bytes)?;
            }
            let mtime_ns = work_root.modified_ns(&dst)?;
            db.with_conn(|conn| {
                let tx = conn.transaction()?;
                tx.execute(
                    "UPDATE files SET deleted_at = NULL, content_hash = ?1, mtime_ns = ?2
                     WHERE path = ?3",
                    params![prev_hash, mtime_ns, dst.as_str()],
                )?;
                tx.execute(
                    "UPDATE file_op_steps SET status = ?1 WHERE id = ?2",
                    params![StepStatus::RolledBack.as_str(), step.id],
                )?;
                tx.commit()?;
                Ok(())
            })?;
        }
        StepKind::DeleteDir => {
            let dst = WorkPath::new(&step.dst_path)?;
            work_root.create_dir_all(&dst)?;
            update_step_status(db, &step.id, StepStatus::RolledBack)?;
        }
    }

    Ok(())
}

fn update_op_status(db: &WorkDb, op_id: &str, status: OpStatus) -> Result<()> {
    let now_utc = crate::work::current_utc()?;
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE file_ops SET status = ?1, updated_at = ?2 WHERE id = ?3",
            params![status.as_str(), now_utc, op_id],
        )?;
        Ok(())
    })
}

fn update_step_status(db: &WorkDb, step_id: &str, status: StepStatus) -> Result<()> {
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE file_op_steps SET status = ?1 WHERE id = ?2",
            params![status.as_str(), step_id],
        )?;
        Ok(())
    })
}

fn lookup_active_file_id(conn: &Connection, path: &WorkPath) -> Result<Option<String>> {
    Ok(conn
        .query_row(
            "SELECT id FROM files WHERE path = ?1 AND deleted_at IS NULL",
            [path.as_str()],
            |r| r.get(0),
        )
        .optional()?)
}

fn apply_path_rename_in_db(conn: &Connection, from: &WorkPath, to: &WorkPath) -> Result<()> {
    conn.execute(
        "UPDATE files SET path = ?1 WHERE path = ?2 AND deleted_at IS NULL",
        params![to.as_str(), from.as_str()],
    )?;
    let from_prefix = format!("{}/", from.as_str());
    let to_prefix = format!("{}/", to.as_str());
    let prefix_chars = from_prefix.chars().count();
    let mut stmt = conn.prepare(
        "SELECT id, path FROM files
         WHERE deleted_at IS NULL
           AND length(path) > ?1
           AND substr(path, 1, ?1) = ?2",
    )?;
    let prefix_len_i64 =
        i64::try_from(prefix_chars).map_err(|_| Error::DbState("路径长度超出范围".into()))?;
    let rows = stmt.query_map(params![prefix_len_i64, from_prefix], |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
    })?;
    let mut updates = Vec::new();
    for item in rows {
        let (id, old_path) = item?;
        if let Some(rest) = old_path.strip_prefix(&from_prefix) {
            updates.push((id, format!("{to_prefix}{rest}")));
        }
    }
    drop(stmt);
    let mut update_stmt = conn.prepare("UPDATE files SET path = ?1 WHERE id = ?2")?;
    for (id, new_path) in updates {
        update_stmt.execute(params![new_path, id])?;
    }
    Ok(())
}

fn store_blob(conn: &Connection, bytes: &[u8]) -> Result<String> {
    let hash = blake3::hash(bytes).to_hex().to_string();
    let compressed = zstd::encode_all(bytes, 3).map_err(|e| Error::Io(io::Error::other(e)))?;
    let size = i64::try_from(bytes.len()).map_err(|_| Error::DbState("文件过大".into()))?;
    conn.execute(
        "INSERT OR IGNORE INTO blobs (hash, bytes, size) VALUES (?1, ?2, ?3)",
        params![hash, compressed, size],
    )?;
    Ok(hash)
}

fn load_blob(conn: &Connection, hash: &str) -> Result<Vec<u8>> {
    let row: Option<(Vec<u8>, i64)> = conn
        .query_row(
            "SELECT bytes, size FROM blobs WHERE hash = ?1",
            [hash],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    let Some((compressed, expected_size)) = row else {
        return Err(Error::DbState(format!("缺少操作回滚备份内容：{hash}")));
    };
    let bytes =
        zstd::decode_all(compressed.as_slice()).map_err(|e| Error::Io(io::Error::other(e)))?;
    if i64::try_from(bytes.len()).ok() != Some(expected_size)
        || blake3::hash(&bytes).to_hex().as_str() != hash
    {
        return Err(Error::DbState(format!("操作回滚备份校验失败：{hash}")));
    }
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        index::{get_file_by_path, list_active_files, scan_work},
        recent::SettingsStore,
        work::create_work,
        work_access::open_work,
        work_manager::WorkManager,
    };
    use std::fs;
    use tempfile::tempdir;
    use zembla_core::work::LevelDef;

    fn levels() -> Vec<LevelDef> {
        vec![LevelDef {
            key: "chapter".into(),
            name: "章".into(),
            numbering: "global".into(),
            style: "chinese".into(),
            extra: Default::default(),
        }]
    }

    #[test]
    fn runtime_failure_mid_op_rolls_back_disk_and_db() {
        let tmp = tempdir().unwrap();
        let book = create_work(tmp.path(), "测试作品", levels()).unwrap();
        let p1 = WorkPath::new("正文/01-甲.md").unwrap();
        let p2 = WorkPath::new("正文/02-乙.md").unwrap();
        let existing_conflict = WorkPath::new("正文/03-冲突.md").unwrap();

        let root = WorkRoot::new(&book).unwrap();
        root.write(&p1, b"alpha").unwrap();
        root.write(&p2, b"beta").unwrap();
        root.write(&existing_conflict, b"occupied").unwrap();

        let settings = SettingsStore::new(tmp.path().join("settings.json"));
        let mut manager = WorkManager::new();
        open_work(&mut manager, &book, &settings).unwrap();
        let db = manager.active().unwrap().db().clone();
        let id_p1 = get_file_by_path(&db, &p1).unwrap().unwrap().id;

        // 第一步改写 p1，第二步重命名 p2 到已存在的冲突路径触发失败。
        let plan = OpPlan {
            kind: OpKind::Rename,
            detail: None,
            steps: vec![
                PlannedStep::WriteFile {
                    path: p1.clone(),
                    prev_bytes: None,
                    next_bytes: b"alpha updated".to_vec(),
                },
                PlannedStep::RenamePath {
                    src_path: p2.clone(),
                    dst_path: existing_conflict.clone(),
                },
            ],
        };

        let err = execute_op(&root, &db, plan).unwrap_err();
        assert!(matches!(err, Error::AlreadyExists));

        // 磁盘与数据库均应回到操作前。
        assert_eq!(root.read(&p1).unwrap(), b"alpha");
        assert_eq!(root.read(&p2).unwrap(), b"beta");
        assert_eq!(root.read(&existing_conflict).unwrap(), b"occupied");

        let ops = list_ops(&db).unwrap();
        assert_eq!(ops.len(), 1);
        assert_eq!(ops[0].status, OpStatus::RolledBack);

        let p1_row = get_file_by_path(&db, &p1).unwrap().unwrap();
        assert_eq!(p1_row.id, id_p1);
        assert_eq!(
            p1_row.content_hash,
            blake3::hash(b"alpha").to_hex().to_string()
        );
    }

    #[test]
    fn recovery_resumes_interrupted_rolling_back_state_idempotently() {
        let tmp = tempdir().unwrap();
        let book = create_work(tmp.path(), "恢复测试", levels()).unwrap();
        let p1 = WorkPath::new("设定/人物.md").unwrap();
        let p2 = WorkPath::new("设定/地点.md").unwrap();
        let root = WorkRoot::new(&book).unwrap();
        root.create_dir(&WorkPath::new("设定").unwrap())
            .unwrap_or(());
        root.write(&p1, b"old 1").unwrap();
        root.write(&p2, b"old 2").unwrap();

        let settings = SettingsStore::new(tmp.path().join("settings.json"));
        let mut manager = WorkManager::new();
        open_work(&mut manager, &book, &settings).unwrap();
        let db = manager.active().unwrap().db().clone();
        let manifest = manager.active().unwrap().manifest().clone();

        // 模拟：两步都写到磁盘，操作处于 rolling_back，其中 step 1 已回滚而 step 0 尚未回滚。
        let plan = OpPlan {
            kind: OpKind::RewriteLinks,
            detail: None,
            steps: vec![
                PlannedStep::WriteFile {
                    path: p1.clone(),
                    prev_bytes: Some(b"old 1".to_vec()),
                    next_bytes: b"new 1".to_vec(),
                },
                PlannedStep::WriteFile {
                    path: p2.clone(),
                    prev_bytes: Some(b"old 2".to_vec()),
                    next_bytes: b"new 2".to_vec(),
                },
            ],
        };
        let op_id = ulid::Ulid::generate().to_string();
        let prepared = prepare_op(&root, &db, &op_id, &plan).unwrap();
        root.write(&p1, b"new 1").unwrap();
        db.with_conn(|conn| {
            conn.execute(
                "UPDATE file_ops SET status = 'rolling_back' WHERE id = ?1",
                [&op_id],
            )?;
            conn.execute(
                "UPDATE file_op_steps SET status = 'done' WHERE id = ?1",
                [&prepared[0].id],
            )?;
            conn.execute(
                "UPDATE file_op_steps SET status = 'rolled_back' WHERE id = ?1",
                [&prepared[1].id],
            )?;
            Ok(())
        })
        .unwrap();

        let report = recover_pending_ops(&root, &db).unwrap();
        assert_eq!(report.recovered_ops, 1);
        assert_eq!(report.rolled_back_steps, 1);
        assert_eq!(root.read(&p1).unwrap(), b"old 1");
        assert_eq!(root.read(&p2).unwrap(), b"old 2");

        scan_work(&root, &db, &manifest).unwrap();
        let active = list_active_files(&db).unwrap();
        assert!(active.iter().any(|f| f.path == p1));
        assert!(active.iter().any(|f| f.path == p2));

        // 再次调用恢复应是空操作。
        let second = recover_pending_ops(&root, &db).unwrap();
        assert_eq!(second, RecoveryReport::default());
        assert!(fs::metadata(&book).is_ok());
    }

    #[test]
    fn case_only_rename_succeeds_and_updates_db() {
        let tmp = tempdir().unwrap();
        let book = create_work(tmp.path(), "大小写作品", levels()).unwrap();
        let src = WorkPath::new("正文/01-draft.md").unwrap();
        let dst = WorkPath::new("正文/01-Draft.md").unwrap();
        let root = WorkRoot::new(&book).unwrap();
        root.write(&src, b"hello").unwrap();

        let settings = SettingsStore::new(tmp.path().join("settings.json"));
        let mut manager = WorkManager::new();
        open_work(&mut manager, &book, &settings).unwrap();
        let db = manager.active().unwrap().db().clone();
        let old_id = get_file_by_path(&db, &src).unwrap().unwrap().id;

        let mut steps = Vec::new();
        push_rename_steps(&mut steps, src.clone(), dst.clone()).unwrap();
        assert_eq!(steps.len(), 2);

        execute_op(
            &root,
            &db,
            OpPlan {
                kind: OpKind::Rename,
                detail: None,
                steps,
            },
        )
        .unwrap();

        assert!(!root.exists_exact_case(&src).unwrap());
        assert!(root.exists_exact_case(&dst).unwrap());
        assert_eq!(root.read(&dst).unwrap(), b"hello");
        assert!(get_file_by_path(&db, &src).unwrap().is_none());
        let row = get_file_by_path(&db, &dst).unwrap().unwrap();
        assert_eq!(row.id, old_id);
    }
}
