//! 作品级 Harness 核心对象与双层 Runtime 最小持久化仓储（基于 `WorkDb`）。
//!
//! 严格校验作品边界、岗位树防环、状态机迁移、幂等事件去重与重启后中断运行核对。

use crate::{
    Error, Result,
    db::WorkDb,
    studio_db::{
        EventAppendOutcome, lifecycle_as_str, parse_lifecycle, parse_revision, parse_role_kind,
        role_kind_as_str,
    },
};
use rusqlite::{OptionalExtension, params};
use serde_json::Value;
use zembla_core::harness::{
    capability::ApprovalMode,
    identity::{
        Assignment, WorkRole, normalize_entity_name, validate_assignment_work_boundary,
        validate_role_parent,
    },
    ids::{
        ApprovalDecisionId, ArtifactId, AssignmentId, AssistantId, AttemptId, CapabilityId,
        ChangeSetId, ContextSnapshotId, EventId, EvidenceId, GoalId, IdempotencyKey,
        InstanceGeneration, OperationId, PromptAssemblyId, RoleTemplateId, StepId, ThreadId,
        ToolGrantId, WorkId, WorkInstanceId, WorkRoleId, WorkflowDefinitionId, WorkflowRunId,
    },
    runtime::{
        ApprovalDecision, ApprovalOutcome, Artifact, AttemptStatus, ChangeSet, ChangeSetStatus,
        HarnessEvent, StepStatus, WaitReason, WorkflowAttempt, WorkflowBaseline, WorkflowRun,
        WorkflowRunStatus, WorkflowStep,
    },
};

/// 重启恢复核对汇总。
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct ReconcileSummary {
    pub runs_marked_reconcile: usize,
    pub attempts_marked_unknown: usize,
    pub approvals_expired: usize,
    pub change_sets_marked_reconciling: usize,
}

/// 在作品库中新建本书岗位（自动校验作品边界与岗位树防环）。
pub fn create_work_role(db: &WorkDb, expected_work_id: &WorkId, role: &WorkRole) -> Result<()> {
    if &role.work_id != expected_work_id {
        return Err(Error::InvalidPath("拒绝跨作品创建岗位。".into()));
    }
    let clean_name = normalize_entity_name(&role.name, "本书岗位名称")?;
    let existing = list_work_roles(db, expected_work_id)?;
    validate_role_parent(role, role.parent_work_role_id.as_ref(), &existing)?;

    let template_rev = role
        .template_revision
        .map(|r| i64::try_from(r.value()))
        .transpose()
        .map_err(|_| Error::DbState("模板版本号溢出".into()))?;
    let rev = i64::try_from(role.revision.value())
        .map_err(|_| Error::DbState("岗位版本号溢出".into()))?;

    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO work_roles (
                id, work_id, role_template_id, template_revision, parent_work_role_id,
                name, kind, responsibilities, custom_prompt, deliverable_spec,
                handoff_summary, status, revision, created_at, updated_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)",
            params![
                role.id.as_str(),
                role.work_id.as_str(),
                role.role_template_id.as_ref().map(RoleTemplateId::as_str),
                template_rev,
                role.parent_work_role_id.as_ref().map(WorkRoleId::as_str),
                clean_name,
                role_kind_as_str(role.kind),
                &role.responsibilities,
                &role.custom_prompt,
                &role.deliverable_spec,
                &role.handoff_summary,
                lifecycle_as_str(role.status),
                rev,
                &role.created_at,
                &role.updated_at,
            ],
        )?;
        Ok(())
    })
}

pub fn list_work_roles(db: &WorkDb, work_id: &WorkId) -> Result<Vec<WorkRole>> {
    db.with_conn(|conn| {
        let mut stmt = conn.prepare(
            "SELECT id, work_id, role_template_id, template_revision, parent_work_role_id,
                    name, kind, responsibilities, custom_prompt, deliverable_spec,
                    handoff_summary, status, revision, created_at, updated_at
             FROM work_roles
             WHERE work_id = ?1
             ORDER BY created_at ASC, id ASC",
        )?;
        let rows = stmt.query_map([work_id.as_str()], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, Option<String>>(2)?,
                r.get::<_, Option<i64>>(3)?,
                r.get::<_, Option<String>>(4)?,
                r.get::<_, String>(5)?,
                r.get::<_, String>(6)?,
                r.get::<_, String>(7)?,
                r.get::<_, String>(8)?,
                r.get::<_, String>(9)?,
                r.get::<_, String>(10)?,
                r.get::<_, String>(11)?,
                r.get::<_, i64>(12)?,
                r.get::<_, String>(13)?,
                r.get::<_, String>(14)?,
            ))
        })?;
        let mut out = Vec::new();
        for row in rows {
            let (
                id,
                work_id,
                role_template_id,
                template_rev,
                parent_work_role_id,
                name,
                kind,
                responsibilities,
                custom_prompt,
                deliverable_spec,
                handoff_summary,
                status,
                rev,
                created_at,
                updated_at,
            ) = row?;
            out.push(WorkRole {
                id: WorkRoleId::parse(id)?,
                work_id: WorkId::parse(work_id)?,
                role_template_id: role_template_id.map(RoleTemplateId::parse).transpose()?,
                template_revision: template_rev.map(parse_revision).transpose()?,
                parent_work_role_id: parent_work_role_id.map(WorkRoleId::parse).transpose()?,
                name,
                kind: parse_role_kind(&kind)?,
                responsibilities,
                custom_prompt,
                deliverable_spec,
                handoff_summary,
                status: parse_lifecycle(&status)?,
                revision: parse_revision(rev)?,
                created_at,
                updated_at,
            });
        }
        Ok(out)
    })
}

/// 更新本书岗位时使用的参数包。
pub struct UpdateWorkRoleInput<'a> {
    pub role_id: &'a WorkRoleId,
    pub name: &'a str,
    pub responsibilities: &'a str,
    pub deliverable_spec: &'a str,
    pub custom_prompt: &'a str,
    pub parent_work_role_id: Option<&'a WorkRoleId>,
    pub updated_at: &'a str,
}

/// 更新当前作品的岗位名称、职责、交付要求、系统提示与汇报上级（带防环校验）。
pub fn update_work_role(
    db: &WorkDb,
    expected_work_id: &WorkId,
    input: UpdateWorkRoleInput<'_>,
) -> Result<WorkRole> {
    let clean_name = normalize_entity_name(input.name, "本书岗位名称")?;
    let existing = list_work_roles(db, expected_work_id)?;
    let Some(target) = existing.iter().find(|r| &r.id == input.role_id) else {
        return Err(Error::InvalidPath(
            "目标岗位不存在或不属于当前作品。".into(),
        ));
    };
    validate_role_parent(target, input.parent_work_role_id, &existing)?;

    db.with_conn(|conn| {
        conn.execute(
            "UPDATE work_roles
             SET name = ?1,
                 responsibilities = ?2,
                 deliverable_spec = ?3,
                 custom_prompt = ?4,
                 parent_work_role_id = ?5,
                 revision = revision + 1,
                 updated_at = ?6
             WHERE id = ?7 AND work_id = ?8",
            params![
                clean_name,
                input.responsibilities.trim(),
                input.deliverable_spec.trim(),
                input.custom_prompt.trim(),
                input.parent_work_role_id.map(WorkRoleId::as_str),
                input.updated_at,
                input.role_id.as_str(),
                expected_work_id.as_str(),
            ],
        )?;
        Ok(())
    })?;

    list_work_roles(db, expected_work_id)?
        .into_iter()
        .find(|r| &r.id == input.role_id)
        .ok_or_else(|| Error::InvalidPath("目标岗位不存在。".into()))
}

/// 对话的单调版本号防止晚到的网络回调覆盖后续交付。
pub fn save_desk_thread(db: &WorkDb, work_id: &WorkId, payload: &str) -> Result<()> {
    if payload.len() > 4 * 1024 * 1024 {
        return Err(Error::InvalidPath(
            "协作记录超过 4 MB，请开启新对话。".into(),
        ));
    }
    let item: serde_json::Value = serde_json::from_str(payload)?;
    let id = item["req"]["id"].as_str().unwrap_or_default();
    let revision = item["revision"].as_u64().unwrap_or_default();
    if id.is_empty()
        || id.len() > 128
        || item["req"]["workId"].as_str() != Some(work_id.as_str())
        || !(1..=u32::MAX as u64).contains(&revision)
    {
        return Err(Error::InvalidPath("协作记录与当前作品不匹配。".into()));
    }
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO desk_threads(work_id,thread_id,revision,updated_at,payload)
        VALUES(?1,?2,?3,unixepoch(),?4) ON CONFLICT(work_id,thread_id) DO UPDATE SET
        revision=excluded.revision,updated_at=excluded.updated_at,payload=excluded.payload
        WHERE excluded.revision>desk_threads.revision",
            params![work_id.as_str(), id, revision as i64, payload],
        )?;
        Ok(())
    })
}

pub fn list_desk_threads(db: &WorkDb, work_id: &WorkId) -> Result<Vec<String>> {
    page_desk_threads(db, work_id, 0)
}

pub fn page_desk_threads(db: &WorkDb, work_id: &WorkId, offset: u32) -> Result<Vec<String>> {
    db.with_conn(|conn|{
        let mut stmt=conn.prepare("SELECT payload FROM desk_threads WHERE work_id=?1 ORDER BY updated_at DESC,thread_id DESC LIMIT 100 OFFSET ?2")?;
        let rows=stmt.query_map(params![work_id.as_str(),offset],|row| row.get(0))?;
        let mut result=Vec::new();
        let mut total=0;
        for row in rows {
            let payload:String=row?;
            total+=payload.len();
            if total>16*1024*1024 {break;}
            result.push(payload);
        }
        Ok(result)
    })
}

/// 读取当前作品的单书偏好覆盖 JSON（未配置时返回 `{}`）。
pub fn get_book_preferences(db: &WorkDb, work_id: &WorkId) -> Result<String> {
    db.with_conn(|conn| {
        let found: Option<String> = conn
            .query_row(
                "SELECT prefs_json FROM book_preferences WHERE work_id = ?1",
                [work_id.as_str()],
                |r| r.get(0),
            )
            .optional()?;
        Ok(found.unwrap_or_else(|| "{}".to_owned()))
    })
}

/// 保存当前作品的单书偏好覆盖 JSON（仅影响本作品，不污染编辑室默认）。
pub fn save_book_preferences(
    db: &WorkDb,
    work_id: &WorkId,
    prefs_json: &str,
    updated_at: &str,
) -> Result<()> {
    let parsed: serde_json::Value = serde_json::from_str(prefs_json)?;
    if !parsed.is_object() {
        return Err(Error::InvalidPath("单书偏好必须是 JSON 对象。".into()));
    }
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO book_preferences (work_id, prefs_json, updated_at)
             VALUES (?1, ?2, ?3)
             ON CONFLICT(work_id) DO UPDATE SET
               prefs_json = excluded.prefs_json,
               updated_at = excluded.updated_at",
            params![work_id.as_str(), prefs_json, updated_at],
        )?;
        Ok(())
    })
}

/// 创建本书任职记录（严格拒绝跨作品任职或指向不存在的本书岗位）。
pub fn create_assignment(
    db: &WorkDb,
    expected_work_id: &WorkId,
    assignment: &Assignment,
) -> Result<()> {
    let roles = list_work_roles(db, expected_work_id)?;
    let Some(role) = roles.iter().find(|r| r.id == assignment.work_role_id) else {
        return Err(Error::InvalidPath(
            "目标岗位不存在或不属于当前作品，拒绝创建任职。".into(),
        ));
    };
    validate_assignment_work_boundary(assignment, role, expected_work_id)?;

    let rev = i64::try_from(assignment.revision.value())
        .map_err(|_| Error::DbState("任职版本号溢出".into()))?;
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO assignments (
                id, work_id, work_role_id, assistant_id, slot_key, display_alias,
                custom_instructions, status, revision, started_at, ended_at, updated_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
            params![
                assignment.id.as_str(),
                assignment.work_id.as_str(),
                assignment.work_role_id.as_str(),
                assignment.assistant_id.as_str(),
                &assignment.slot_key,
                &assignment.display_alias,
                &assignment.custom_instructions,
                lifecycle_as_str(assignment.status),
                rev,
                &assignment.started_at,
                &assignment.ended_at,
                &assignment.updated_at,
            ],
        )?;
        Ok(())
    })
}

pub fn list_assignments(db: &WorkDb, work_id: &WorkId) -> Result<Vec<Assignment>> {
    db.with_conn(|conn| {
        let mut stmt = conn.prepare(
            "SELECT id, work_id, work_role_id, assistant_id, slot_key, display_alias,
                    custom_instructions, status, revision, started_at, ended_at, updated_at
             FROM assignments
             WHERE work_id = ?1
             ORDER BY started_at ASC, id ASC",
        )?;
        let rows = stmt.query_map([work_id.as_str()], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, String>(4)?,
                r.get::<_, Option<String>>(5)?,
                r.get::<_, String>(6)?,
                r.get::<_, String>(7)?,
                r.get::<_, i64>(8)?,
                r.get::<_, String>(9)?,
                r.get::<_, Option<String>>(10)?,
                r.get::<_, String>(11)?,
            ))
        })?;
        let mut out = Vec::new();
        for row in rows {
            let (
                id,
                work_id,
                work_role_id,
                assistant_id,
                slot_key,
                display_alias,
                custom_instructions,
                status,
                rev,
                started_at,
                ended_at,
                updated_at,
            ) = row?;
            out.push(Assignment {
                id: AssignmentId::parse(id)?,
                work_id: WorkId::parse(work_id)?,
                work_role_id: WorkRoleId::parse(work_role_id)?,
                assistant_id: AssistantId::parse(assistant_id)?,
                slot_key,
                display_alias,
                custom_instructions,
                status: parse_lifecycle(&status)?,
                revision: parse_revision(rev)?,
                started_at,
                ended_at,
                updated_at,
            });
        }
        Ok(out)
    })
}

/// 持久化一条新的 `WorkflowRun`。
pub fn create_workflow_run(
    db: &WorkDb,
    expected_work_id: &WorkId,
    run: &WorkflowRun,
) -> Result<()> {
    if &run.work_id != expected_work_id || &run.baseline.work_id != expected_work_id {
        return Err(Error::InvalidPath("拒绝跨作品创建工作流运行。".into()));
    }
    let generation = i64::try_from(run.work_instance_generation.value())
        .map_err(|_| Error::DbState("作品实例代次溢出".into()))?;
    let def_rev = run
        .definition_revision
        .map(|r| i64::try_from(r.value()))
        .transpose()
        .map_err(|_| Error::DbState("方案版本号溢出".into()))?;
    let goal_rev = i64::try_from(run.goal_revision.value())
        .map_err(|_| Error::DbState("目标版本号溢出".into()))?;
    let checkpoint_seq =
        i64::try_from(run.checkpoint_seq).map_err(|_| Error::DbState("检查点序号溢出".into()))?;
    let baseline_json = serde_json::to_string(&run.baseline)?;

    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO workflow_runs (
                id, work_id, work_instance_id, work_instance_generation,
                workflow_definition_id, definition_revision, thread_id, goal_id,
                goal_revision, goal_text, baseline_json, status, checkpoint_seq,
                created_at, updated_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)",
            params![
                run.id.as_str(),
                run.work_id.as_str(),
                run.work_instance_id.as_str(),
                generation,
                run.workflow_definition_id
                    .as_ref()
                    .map(WorkflowDefinitionId::as_str),
                def_rev,
                run.thread_id.as_ref().map(ThreadId::as_str),
                run.goal_id.as_ref().map(GoalId::as_str),
                goal_rev,
                &run.goal_text,
                baseline_json,
                run.status.as_str(),
                checkpoint_seq,
                &run.created_at,
                &run.updated_at,
            ],
        )?;
        Ok(())
    })
}

pub fn get_workflow_run(
    db: &WorkDb,
    expected_work_id: &WorkId,
    run_id: &WorkflowRunId,
) -> Result<Option<WorkflowRun>> {
    db.with_conn(|conn| {
        let row = conn
            .query_row(
                "SELECT id, work_id, work_instance_id, work_instance_generation,
                        workflow_definition_id, definition_revision, thread_id, goal_id,
                        goal_revision, goal_text, baseline_json, status, checkpoint_seq,
                        created_at, updated_at
                 FROM workflow_runs
                 WHERE id = ?1 AND work_id = ?2",
                params![run_id.as_str(), expected_work_id.as_str()],
                |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, i64>(3)?,
                        r.get::<_, Option<String>>(4)?,
                        r.get::<_, Option<i64>>(5)?,
                        r.get::<_, Option<String>>(6)?,
                        r.get::<_, Option<String>>(7)?,
                        r.get::<_, i64>(8)?,
                        r.get::<_, String>(9)?,
                        r.get::<_, String>(10)?,
                        r.get::<_, String>(11)?,
                        r.get::<_, i64>(12)?,
                        r.get::<_, String>(13)?,
                        r.get::<_, String>(14)?,
                    ))
                },
            )
            .optional()?;
        let Some((
            id,
            work_id,
            work_instance_id,
            generation,
            workflow_definition_id,
            def_rev,
            thread_id,
            goal_id,
            goal_rev,
            goal_text,
            baseline_json,
            status,
            checkpoint_seq,
            created_at,
            updated_at,
        )) = row
        else {
            return Ok(None);
        };
        let gen_val = u64::try_from(generation)
            .map_err(|_| Error::DbState("数据库中的实例代次非法".into()))?;
        let seq_val = u64::try_from(checkpoint_seq)
            .map_err(|_| Error::DbState("数据库中的检查点序号非法".into()))?;
        let baseline: WorkflowBaseline = serde_json::from_str(&baseline_json)?;
        Ok(Some(WorkflowRun {
            id: WorkflowRunId::parse(id)?,
            work_id: WorkId::parse(work_id)?,
            work_instance_id: WorkInstanceId::parse(work_instance_id)?,
            work_instance_generation: InstanceGeneration::new(gen_val)?,
            workflow_definition_id: workflow_definition_id
                .map(WorkflowDefinitionId::parse)
                .transpose()?,
            definition_revision: def_rev.map(parse_revision).transpose()?,
            thread_id: thread_id.map(ThreadId::parse).transpose()?,
            goal_id: goal_id.map(GoalId::parse).transpose()?,
            goal_revision: parse_revision(goal_rev)?,
            goal_text,
            baseline,
            status: WorkflowRunStatus::parse(&status)?,
            checkpoint_seq: seq_val,
            created_at,
            updated_at,
        }))
    })
}

/// 按状态机合法规则更新 `WorkflowRun` 状态并推进检查点序号。
pub fn transition_workflow_run_status(
    db: &WorkDb,
    expected_work_id: &WorkId,
    run_id: &WorkflowRunId,
    next: WorkflowRunStatus,
    updated_at: &str,
) -> Result<WorkflowRunStatus> {
    db.with_conn(|conn| {
        let tx = conn.transaction()?;
        let current_raw: Option<String> = tx
            .query_row(
                "SELECT status FROM workflow_runs WHERE id = ?1 AND work_id = ?2",
                params![run_id.as_str(), expected_work_id.as_str()],
                |r| r.get(0),
            )
            .optional()?;
        let Some(current_raw) = current_raw else {
            return Err(Error::InvalidPath(
                "工作流运行不存在或不属于当前作品。".into(),
            ));
        };
        let current = WorkflowRunStatus::parse(&current_raw)?;
        let validated = current.transition(next)?;
        tx.execute(
            "UPDATE workflow_runs
             SET status = ?1, checkpoint_seq = checkpoint_seq + 1, updated_at = ?2
             WHERE id = ?3 AND work_id = ?4",
            params![
                validated.as_str(),
                updated_at,
                run_id.as_str(),
                expected_work_id.as_str()
            ],
        )?;
        tx.commit()?;
        Ok(validated)
    })
}

/// 持久化一条 `WorkflowStep`。
pub fn create_workflow_step(db: &WorkDb, step: &WorkflowStep) -> Result<()> {
    let depends_on_json = serde_json::to_string(&step.depends_on)?;
    let wait_reason_json = step
        .wait_reason
        .as_ref()
        .map(serde_json::to_string)
        .transpose()?;
    let rev = i64::try_from(step.revision.value())
        .map_err(|_| Error::DbState("步骤版本号溢出".into()))?;
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO workflow_steps (
                id, run_id, step_key, title, work_role_id, assignment_id,
                depends_on_json, status, wait_reason_json, active_attempt_id,
                accepted_artifact_id, revision, created_at, updated_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)",
            params![
                step.id.as_str(),
                step.run_id.as_str(),
                &step.step_key,
                &step.title,
                step.work_role_id.as_ref().map(WorkRoleId::as_str),
                step.assignment_id.as_ref().map(AssignmentId::as_str),
                depends_on_json,
                step.status.as_str(),
                wait_reason_json,
                step.active_attempt_id.as_ref().map(AttemptId::as_str),
                step.accepted_artifact_id.as_ref().map(ArtifactId::as_str),
                rev,
                &step.created_at,
                &step.updated_at,
            ],
        )?;
        Ok(())
    })
}

pub fn list_workflow_steps(db: &WorkDb, run_id: &WorkflowRunId) -> Result<Vec<WorkflowStep>> {
    db.with_conn(|conn| {
        let mut stmt = conn.prepare(
            "SELECT id, run_id, step_key, title, work_role_id, assignment_id,
                    depends_on_json, status, wait_reason_json, active_attempt_id,
                    accepted_artifact_id, revision, created_at, updated_at
             FROM workflow_steps
             WHERE run_id = ?1
             ORDER BY created_at ASC, id ASC",
        )?;
        let rows = stmt.query_map([run_id.as_str()], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, Option<String>>(4)?,
                r.get::<_, Option<String>>(5)?,
                r.get::<_, String>(6)?,
                r.get::<_, String>(7)?,
                r.get::<_, Option<String>>(8)?,
                r.get::<_, Option<String>>(9)?,
                r.get::<_, Option<String>>(10)?,
                r.get::<_, i64>(11)?,
                r.get::<_, String>(12)?,
                r.get::<_, String>(13)?,
            ))
        })?;
        let mut out = Vec::new();
        for row in rows {
            let (
                id,
                run_id,
                step_key,
                title,
                work_role_id,
                assignment_id,
                depends_on_json,
                status,
                wait_reason_json,
                active_attempt_id,
                accepted_artifact_id,
                rev,
                created_at,
                updated_at,
            ) = row?;
            let depends_on: Vec<StepId> = serde_json::from_str(&depends_on_json)?;
            let wait_reason: Option<WaitReason> = wait_reason_json
                .as_deref()
                .map(serde_json::from_str)
                .transpose()?;
            out.push(WorkflowStep {
                id: StepId::parse(id)?,
                run_id: WorkflowRunId::parse(run_id)?,
                step_key,
                title,
                work_role_id: work_role_id.map(WorkRoleId::parse).transpose()?,
                assignment_id: assignment_id.map(AssignmentId::parse).transpose()?,
                depends_on,
                status: StepStatus::parse(&status)?,
                wait_reason,
                active_attempt_id: active_attempt_id.map(AttemptId::parse).transpose()?,
                accepted_artifact_id: accepted_artifact_id.map(ArtifactId::parse).transpose()?,
                revision: parse_revision(rev)?,
                created_at,
                updated_at,
            });
        }
        Ok(out)
    })
}

/// 持久化一条 `WorkflowAttempt`（校验步骤归属、运行未终结与实例代次一致）。
pub fn create_workflow_attempt(db: &WorkDb, attempt: &WorkflowAttempt) -> Result<()> {
    let attempt_no = i64::from(attempt.attempt_number);
    let gen_i64 = i64::try_from(attempt.work_instance_generation.value())
        .map_err(|_| Error::DbState("作品实例代次溢出".into()))?;
    db.with_conn(|conn| {
        let tx = conn.transaction()?;
        let row: Option<(String, i64, String)> = tx
            .query_row(
                "SELECT s.run_id, r.work_instance_generation, r.status
                 FROM workflow_steps s
                 JOIN workflow_runs r ON r.id = s.run_id
                 WHERE s.id = ?1",
                [attempt.step_id.as_str()],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()?;
        let Some((step_run_id, run_gen, run_status_raw)) = row else {
            return Err(Error::InvalidPath("尝试关联的步骤不存在。".into()));
        };
        if step_run_id != attempt.run_id.as_str() {
            return Err(Error::InvalidPath(
                "尝试与步骤所属工作流运行不匹配。".into(),
            ));
        }
        let run_status = WorkflowRunStatus::parse(&run_status_raw)?;
        if run_status.is_terminal() {
            return Err(Error::Conflict("工作流运行已终结，不能创建新尝试。".into()));
        }
        if run_gen != gen_i64 {
            return Err(Error::Conflict(
                "尝试的作品实例代次与当前工作流运行不一致。".into(),
            ));
        }
        tx.execute(
            "INSERT INTO workflow_attempts (
                id, run_id, step_id, work_instance_generation, attempt_number, assistant_id,
                assignment_id, context_snapshot_id, prompt_assembly_id, tool_grant_id, status,
                created_at, updated_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)",
            params![
                attempt.id.as_str(),
                attempt.run_id.as_str(),
                attempt.step_id.as_str(),
                gen_i64,
                attempt_no,
                attempt.assistant_id.as_ref().map(AssistantId::as_str),
                attempt.assignment_id.as_ref().map(AssignmentId::as_str),
                attempt
                    .context_snapshot_id
                    .as_ref()
                    .map(|v| v.as_str().to_owned()),
                attempt
                    .prompt_assembly_id
                    .as_ref()
                    .map(|v| v.as_str().to_owned()),
                attempt
                    .tool_grant_id
                    .as_ref()
                    .map(|v| v.as_str().to_owned()),
                attempt.status.as_str(),
                &attempt.created_at,
                &attempt.updated_at,
            ],
        )?;
        tx.commit()?;
        Ok(())
    })
}

/// 按 `(work_id, idempotency_key)` 幂等追加作品级 Harness 事件。
pub fn append_harness_event(
    db: &WorkDb,
    work_id: &WorkId,
    work_instance_id: Option<&WorkInstanceId>,
    run_id: Option<&WorkflowRunId>,
    step_id: Option<&StepId>,
    attempt_id: Option<&AttemptId>,
    event: &HarnessEvent,
) -> Result<EventAppendOutcome> {
    let rev = i64::try_from(event.revision.value())
        .map_err(|_| Error::DbState("事件版本号溢出".into()))?;
    let scope_kind = serde_json::to_value(event.scope.kind)?
        .as_str()
        .unwrap_or("work")
        .to_owned();
    let payload_json = serde_json::to_string(&event.payload)?;

    db.with_conn(|conn| {
        let tx = conn.transaction()?;
        if let Some(existing) = tx
            .query_row(
                "SELECT event_id FROM harness_events WHERE work_id = ?1 AND idempotency_key = ?2",
                params![work_id.as_str(), event.idempotency_key.as_str()],
                |r| r.get::<_, String>(0),
            )
            .optional()?
        {
            return Ok(EventAppendOutcome::Duplicate(EventId::parse(existing)?));
        }
        tx.execute(
            "INSERT INTO harness_events (
                event_id, work_id, work_instance_id, run_id, step_id, attempt_id,
                event_type, causation_id, correlation_id, idempotency_key,
                scope_kind, scope_id, revision, payload_json, created_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)",
            params![
                event.event_id.as_str(),
                work_id.as_str(),
                work_instance_id.map(WorkInstanceId::as_str),
                run_id.map(WorkflowRunId::as_str),
                step_id.map(StepId::as_str),
                attempt_id.map(AttemptId::as_str),
                &event.event_type,
                event.causation_id.as_ref().map(EventId::as_str),
                &event.correlation_id,
                event.idempotency_key.as_str(),
                scope_kind,
                &event.scope.id,
                rev,
                payload_json,
                &event.created_at,
            ],
        )?;
        tx.commit()?;
        Ok(EventAppendOutcome::Inserted(event.event_id.clone()))
    })
}

/// 进程重启后的安全核对：将在途 `running` 运行标记为 `needs_reconcile`，
/// 将结果不明的 `requesting` / `delivering` 尝试标记为 `unknown`，绝不自动重放副作用。
pub fn reconcile_interrupted_runs(
    db: &WorkDb,
    work_id: &WorkId,
    new_instance_id: &WorkInstanceId,
    reconciled_at: &str,
) -> Result<ReconcileSummary> {
    db.with_conn(|conn| {
        let tx = conn.transaction()?;
        let affected_runs: Vec<String> = {
            let mut stmt = tx.prepare(
                "SELECT id FROM workflow_runs
                 WHERE work_id = ?1 AND status = 'running' AND work_instance_id != ?2",
            )?;
            let rows = stmt.query_map(
                params![work_id.as_str(), new_instance_id.as_str()],
                |r| r.get::<_, String>(0),
            )?;
            let mut list = Vec::new();
            for r in rows {
                list.push(r?);
            }
            list
        };

        let mut summary = ReconcileSummary::default();
        for run_id in &affected_runs {
            tx.execute(
                "UPDATE workflow_runs
                 SET status = 'needs_reconcile', checkpoint_seq = checkpoint_seq + 1, updated_at = ?1
                 WHERE id = ?2 AND work_id = ?3",
                params![reconciled_at, run_id, work_id.as_str()],
            )?;
            summary.runs_marked_reconcile += 1;

            let updated_attempts = tx.execute(
                "UPDATE workflow_attempts
                 SET status = ?1, updated_at = ?2
                 WHERE run_id = ?3 AND status IN ('requesting', 'delivering')",
                params![AttemptStatus::Unknown.as_str(), reconciled_at, run_id],
            )?;
            summary.attempts_marked_unknown += updated_attempts;

            let idem = IdempotencyKey::parse(format!(
                "reconcile:{run_id}:{}",
                new_instance_id.as_str()
            ))?;
            tx.execute(
                "INSERT OR IGNORE INTO harness_events (
                    event_id, work_id, work_instance_id, run_id, step_id, attempt_id,
                    event_type, causation_id, correlation_id, idempotency_key,
                    scope_kind, scope_id, revision, payload_json, created_at
                 ) VALUES (?1, ?2, ?3, ?4, NULL, NULL, 'run.reconcile_required', NULL, ?5, ?6,
                           'workflow_run', ?4, 1, '{}', ?7)",
                params![
                    EventId::generate().as_str(),
                    work_id.as_str(),
                    new_instance_id.as_str(),
                    run_id,
                    run_id,
                    idem.as_str(),
                    reconciled_at,
                ],
            )?;
        }

        // 将上一实例遗留的待批审批一律失效，禁止跨打开实例复用旧审批
        summary.approvals_expired = tx.execute(
            "UPDATE harness_approvals
             SET outcome = 'expired', decided_at = COALESCE(decided_at, ?1)
             WHERE work_id = ?2 AND outcome = 'pending' AND work_instance_id != ?3",
            params![reconciled_at, work_id.as_str(), new_instance_id.as_str()],
        )?;

        // 将上一实例遗留的已批准未确认变更集置为 reconciling，须先对账磁盘绝不盲重放
        summary.change_sets_marked_reconciling = tx.execute(
            "UPDATE harness_change_sets
             SET status = 'reconciling', updated_at = ?1
             WHERE work_id = ?2 AND status = 'approved' AND work_instance_id != ?3",
            params![reconciled_at, work_id.as_str(), new_instance_id.as_str()],
        )?;

        tx.commit()?;
        Ok(summary)
    })
}

/// 幂等创建结果（通用：审批或变更集）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum IdempotentCreate<T> {
    Inserted(T),
    Duplicate(T),
}

/// 取消运行的结果汇总（不撤销已提交到磁盘的 `ChangeSet`）。
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct CancelRunSummary {
    pub cancelled_steps: usize,
    pub interrupted_attempts: usize,
}

/// 只有作者在未执行或已暂停时可以修改目标。旧版本留档，已交付步骤不自动验收。
pub fn revise_goal(
    db: &WorkDb,
    work: &WorkId,
    run: &WorkflowRunId,
    expected: &str,
    next: &str,
    now: &str,
) -> Result<()> {
    let next = next.trim();
    if next.is_empty() || next.len() > 64000 || next == expected {
        return Err(Error::InvalidPath("请输入新的有效目标。".into()));
    }
    db.with_conn(|conn| {
        let tx = conn.transaction()?;
        let inserted = tx.execute(
            "INSERT INTO workflow_goal_history(run_id,revision,goal_text,replaced_at)
             SELECT id,goal_revision,goal_text,?4 FROM workflow_runs
             WHERE work_id=?1 AND id=?2 AND goal_text=?3 AND status IN ('planned','paused')
             AND NOT EXISTS (SELECT 1 FROM workflow_steps
                 WHERE run_id=?2 AND status IN ('running','waiting'))",
            params![work.as_str(), run.as_str(), expected, now],
        )?;
        if inserted != 1 {
            return Err(Error::InvalidPath(
                "目标已变化或仍有进行中的步骤，请刷新并暂停后重试。".into(),
            ));
        }
        tx.execute(
            "UPDATE workflow_runs SET goal_text=?1,goal_revision=goal_revision+1,updated_at=?2,
             checkpoint_seq=checkpoint_seq+1 WHERE id=?3 AND work_id=?4",
            params![next, now, run.as_str(), work.as_str()],
        )?;
        tx.commit()?;
        Ok(())
    })
}

/// 暂停工作流运行，推进检查点并记录幂等事件。
pub fn pause_workflow_run(
    db: &WorkDb,
    expected_work_id: &WorkId,
    run_id: &WorkflowRunId,
    paused_at: &str,
) -> Result<WorkflowRunStatus> {
    transition_workflow_run_status(
        db,
        expected_work_id,
        run_id,
        WorkflowRunStatus::Paused,
        paused_at,
    )
}

/// 恢复已暂停或已核对完成的运行，并重新绑定到当前有效作品实例与代次。
pub fn resume_workflow_run(
    db: &WorkDb,
    expected_work_id: &WorkId,
    run_id: &WorkflowRunId,
    next_instance_id: &WorkInstanceId,
    next_generation: InstanceGeneration,
    resumed_at: &str,
) -> Result<WorkflowRun> {
    let gen_i64 = i64::try_from(next_generation.value())
        .map_err(|_| Error::DbState("作品实例代次溢出".into()))?;
    db.with_conn(|conn| {
        let tx = conn.transaction()?;
        let current_raw: Option<String> = tx
            .query_row(
                "SELECT status FROM workflow_runs WHERE id = ?1 AND work_id = ?2",
                params![run_id.as_str(), expected_work_id.as_str()],
                |r| r.get(0),
            )
            .optional()?;
        let Some(current_raw) = current_raw else {
            return Err(Error::InvalidPath(
                "工作流运行不存在或不属于当前作品。".into(),
            ));
        };
        let current = WorkflowRunStatus::parse(&current_raw)?;
        if !matches!(
            current,
            WorkflowRunStatus::Paused | WorkflowRunStatus::NeedsReconcile
        ) {
            return Err(Error::InvalidPath(format!(
                "当前运行状态为 {}，不能直接恢复。",
                current.as_str()
            )));
        }
        let validated = current.transition(WorkflowRunStatus::Running)?;
        tx.execute(
            "UPDATE workflow_runs
             SET status = ?1,
                 work_instance_id = ?2,
                 work_instance_generation = ?3,
                 checkpoint_seq = checkpoint_seq + 1,
                 updated_at = ?4
             WHERE id = ?5 AND work_id = ?6",
            params![
                validated.as_str(),
                next_instance_id.as_str(),
                gen_i64,
                resumed_at,
                run_id.as_str(),
                expected_work_id.as_str(),
            ],
        )?;
        tx.commit()?;
        Ok(())
    })?;
    get_workflow_run(db, expected_work_id, run_id)?
        .ok_or_else(|| Error::DbState("恢复后未找到工作流运行".into()))
}

/// 取消工作流运行，并向所有未终结后代步骤与在途尝试传播取消。
///
/// 已经提交落盘（`applied`）的 `ChangeSet` 保持原样，不自动撤销。
pub fn cancel_workflow_run(
    db: &WorkDb,
    expected_work_id: &WorkId,
    run_id: &WorkflowRunId,
    cancelled_at: &str,
) -> Result<CancelRunSummary> {
    db.with_conn(|conn| {
        let tx = conn.transaction()?;
        let current_raw: Option<String> = tx
            .query_row(
                "SELECT status FROM workflow_runs WHERE id = ?1 AND work_id = ?2",
                params![run_id.as_str(), expected_work_id.as_str()],
                |r| r.get(0),
            )
            .optional()?;
        let Some(current_raw) = current_raw else {
            return Err(Error::InvalidPath(
                "工作流运行不存在或不属于当前作品。".into(),
            ));
        };
        let current = WorkflowRunStatus::parse(&current_raw)?;
        let validated = current.transition(WorkflowRunStatus::Cancelled)?;

        tx.execute(
            "UPDATE workflow_runs
             SET status = ?1, checkpoint_seq = checkpoint_seq + 1, updated_at = ?2
             WHERE id = ?3 AND work_id = ?4",
            params![
                validated.as_str(),
                cancelled_at,
                run_id.as_str(),
                expected_work_id.as_str(),
            ],
        )?;

        let cancelled_steps = tx.execute(
            "UPDATE workflow_steps
             SET status = 'cancelled', wait_reason_json = NULL, revision = revision + 1, updated_at = ?1
             WHERE run_id = ?2 AND status NOT IN ('completed', 'superseded', 'cancelled', 'failed')",
            params![cancelled_at, run_id.as_str()],
        )?;

        let interrupted_attempts = tx.execute(
            "UPDATE workflow_attempts
             SET status = 'interrupted', updated_at = ?1
             WHERE run_id = ?2 AND status NOT IN ('accepted', 'rejected', 'expired', 'interrupted')",
            params![cancelled_at, run_id.as_str()],
        )?;

        tx.execute(
            "UPDATE harness_approvals
             SET outcome = 'expired', decided_at = COALESCE(decided_at, ?1)
             WHERE run_id = ?2 AND work_id = ?3 AND outcome = 'pending'",
            params![cancelled_at, run_id.as_str(), expected_work_id.as_str()],
        )?;

        tx.commit()?;
        Ok(CancelRunSummary {
            cancelled_steps,
            interrupted_attempts,
        })
    })
}

/// 步骤状态流转参数。
#[derive(Debug, Clone, Copy)]
pub struct StepTransition<'a> {
    pub step_id: &'a StepId,
    pub next: StepStatus,
    pub wait_reason: Option<&'a WaitReason>,
    pub active_attempt_id: Option<&'a AttemptId>,
    pub accepted_artifact_id: Option<&'a ArtifactId>,
    pub updated_at: &'a str,
}

/// 按状态机合法规则更新步骤状态、等待原因、活跃尝试或已验收交付物。
pub fn transition_step_status(
    db: &WorkDb,
    expected_work_id: &WorkId,
    transition: StepTransition<'_>,
) -> Result<StepStatus> {
    let wait_reason_json = transition
        .wait_reason
        .map(serde_json::to_string)
        .transpose()?;
    db.with_conn(|conn| {
        let tx = conn.transaction()?;
        let row: Option<(String, String)> = tx
            .query_row(
                "SELECT s.status, r.work_id
                 FROM workflow_steps s
                 JOIN workflow_runs r ON r.id = s.run_id
                 WHERE s.id = ?1",
                [transition.step_id.as_str()],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        let Some((current_raw, work_id)) = row else {
            return Err(Error::InvalidPath("步骤不存在。".into()));
        };
        if work_id != expected_work_id.as_str() {
            return Err(Error::InvalidPath("拒绝跨作品更新步骤状态。".into()));
        }
        let current = StepStatus::parse(&current_raw)?;
        let validated = current.transition(transition.next)?;

        tx.execute(
            "UPDATE workflow_steps
             SET status = ?1,
                 wait_reason_json = ?2,
                 active_attempt_id = COALESCE(?3, active_attempt_id),
                 accepted_artifact_id = COALESCE(?4, accepted_artifact_id),
                 revision = revision + 1,
                 updated_at = ?5
             WHERE id = ?6",
            params![
                validated.as_str(),
                wait_reason_json,
                transition.active_attempt_id.map(AttemptId::as_str),
                transition.accepted_artifact_id.map(ArtifactId::as_str),
                transition.updated_at,
                transition.step_id.as_str(),
            ],
        )?;
        tx.commit()?;
        Ok(validated)
    })
}

/// 改派步骤：保留原 `StepId`，将旧活跃尝试标记为 `expired`（阻止旧尝试迟到提交），
/// 绑定新的同作品 `AssignmentId`，并将步骤切回 `ready`。
pub fn reassign_step(
    db: &WorkDb,
    expected_work_id: &WorkId,
    step_id: &StepId,
    new_assignment_id: &AssignmentId,
    reassigned_at: &str,
) -> Result<()> {
    db.with_conn(|conn| {
        let tx = conn.transaction()?;
        let step_row: Option<(String, String, Option<String>)> = tx
            .query_row(
                "SELECT s.status, r.work_id, s.active_attempt_id
                 FROM workflow_steps s
                 JOIN workflow_runs r ON r.id = s.run_id
                 WHERE s.id = ?1",
                [step_id.as_str()],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()?;
        let Some((status_raw, step_work_id, active_attempt)) = step_row else {
            return Err(Error::InvalidPath("待改派的步骤不存在。".into()));
        };
        if step_work_id != expected_work_id.as_str() {
            return Err(Error::InvalidPath("拒绝跨作品改派步骤。".into()));
        }
        let current = StepStatus::parse(&status_raw)?;
        if matches!(
            current,
            StepStatus::Completed
                | StepStatus::Superseded
                | StepStatus::Cancelled
                | StepStatus::Failed
        ) {
            return Err(Error::InvalidPath(format!(
                "已结束的步骤（{}）不能改派。",
                current.as_str()
            )));
        }

        let asg_row: Option<(String, String, String)> = tx
            .query_row(
                "SELECT work_id, work_role_id, status FROM assignments WHERE id = ?1",
                [new_assignment_id.as_str()],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()?;
        let Some((asg_work_id, new_role_id, asg_status)) = asg_row else {
            return Err(Error::InvalidPath("目标任职不存在。".into()));
        };
        if asg_work_id != expected_work_id.as_str() {
            return Err(Error::InvalidPath("拒绝跨作品绑定新任职。".into()));
        }
        if asg_status != "active" {
            return Err(Error::InvalidPath("只能改派给有效（active）任职。".into()));
        }

        if let Some(old_attempt) = active_attempt {
            tx.execute(
                "UPDATE workflow_attempts
                 SET status = 'expired', updated_at = ?1
                 WHERE id = ?2 AND status NOT IN ('accepted', 'rejected', 'expired', 'interrupted')",
                params![reassigned_at, old_attempt],
            )?;
            tx.execute(
                "UPDATE harness_approvals
                 SET outcome = 'expired', decided_at = COALESCE(decided_at, ?1)
                 WHERE attempt_id = ?2 AND outcome = 'pending'",
                params![reassigned_at, old_attempt],
            )?;
        }

        tx.execute(
            "UPDATE workflow_steps
             SET work_role_id = ?1,
                 assignment_id = ?2,
                 status = 'ready',
                 wait_reason_json = NULL,
                 active_attempt_id = NULL,
                 revision = revision + 1,
                 updated_at = ?3
             WHERE id = ?4",
            params![
                new_role_id,
                new_assignment_id.as_str(),
                reassigned_at,
                step_id.as_str(),
            ],
        )?;
        tx.commit()?;
        Ok(())
    })
}

/// 读取单条 `WorkflowAttempt`。
pub fn get_attempt(
    db: &WorkDb,
    expected_work_id: &WorkId,
    attempt_id: &AttemptId,
) -> Result<Option<WorkflowAttempt>> {
    db.with_conn(|conn| {
        let row = conn
            .query_row(
                "SELECT a.id, a.run_id, a.step_id, a.work_instance_generation, a.attempt_number,
                        a.assistant_id, a.assignment_id, a.context_snapshot_id,
                        a.prompt_assembly_id, a.tool_grant_id, a.status, a.created_at, a.updated_at
                 FROM workflow_attempts a
                 JOIN workflow_runs r ON r.id = a.run_id
                 WHERE a.id = ?1 AND r.work_id = ?2",
                params![attempt_id.as_str(), expected_work_id.as_str()],
                |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, i64>(3)?,
                        r.get::<_, i64>(4)?,
                        r.get::<_, Option<String>>(5)?,
                        r.get::<_, Option<String>>(6)?,
                        r.get::<_, Option<String>>(7)?,
                        r.get::<_, Option<String>>(8)?,
                        r.get::<_, Option<String>>(9)?,
                        r.get::<_, String>(10)?,
                        r.get::<_, String>(11)?,
                        r.get::<_, String>(12)?,
                    ))
                },
            )
            .optional()?;
        let Some((
            id,
            run_id,
            step_id,
            generation,
            attempt_number,
            assistant_id,
            assignment_id,
            context_snapshot_id,
            prompt_assembly_id,
            tool_grant_id,
            status,
            created_at,
            updated_at,
        )) = row
        else {
            return Ok(None);
        };
        let gen_val = u64::try_from(generation)
            .map_err(|_| Error::DbState("数据库中的尝试实例代次非法".into()))?;
        let num = u32::try_from(attempt_number)
            .map_err(|_| Error::DbState("数据库中的尝试编号非法".into()))?;
        Ok(Some(WorkflowAttempt {
            id: AttemptId::parse(id)?,
            run_id: WorkflowRunId::parse(run_id)?,
            step_id: StepId::parse(step_id)?,
            work_instance_generation: InstanceGeneration::new(gen_val)?,
            attempt_number: num,
            assistant_id: assistant_id.map(AssistantId::parse).transpose()?,
            assignment_id: assignment_id.map(AssignmentId::parse).transpose()?,
            context_snapshot_id: context_snapshot_id
                .map(ContextSnapshotId::parse)
                .transpose()?,
            prompt_assembly_id: prompt_assembly_id
                .map(PromptAssemblyId::parse)
                .transpose()?,
            tool_grant_id: tool_grant_id.map(ToolGrantId::parse).transpose()?,
            status: AttemptStatus::parse(&status)?,
            created_at,
            updated_at,
        }))
    })
}

/// 按状态机合法规则推进 `WorkflowAttempt` 状态（禁止 `Unknown → Accepted`、`Expired → Accepted`）。
pub fn transition_attempt_status(
    db: &WorkDb,
    expected_work_id: &WorkId,
    attempt_id: &AttemptId,
    next: AttemptStatus,
    updated_at: &str,
) -> Result<AttemptStatus> {
    db.with_conn(|conn| {
        let tx = conn.transaction()?;
        let row: Option<(String, String)> = tx
            .query_row(
                "SELECT a.status, r.work_id
                 FROM workflow_attempts a
                 JOIN workflow_runs r ON r.id = a.run_id
                 WHERE a.id = ?1",
                [attempt_id.as_str()],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        let Some((current_raw, work_id)) = row else {
            return Err(Error::InvalidPath("尝试记录不存在。".into()));
        };
        if work_id != expected_work_id.as_str() {
            return Err(Error::InvalidPath("拒绝跨作品更新尝试状态。".into()));
        }
        let current = AttemptStatus::parse(&current_raw)?;
        let validated = current.transition(next)?;
        tx.execute(
            "UPDATE workflow_attempts SET status = ?1, updated_at = ?2 WHERE id = ?3",
            params![validated.as_str(), updated_at, attempt_id.as_str()],
        )?;
        tx.commit()?;
        Ok(validated)
    })
}

/// 保存带版本与证据引用的结构化交付物（拒绝过期/中断尝试与跨作品提交）。
pub fn save_artifact(db: &WorkDb, expected_work_id: &WorkId, artifact: &Artifact) -> Result<()> {
    if &artifact.work_id != expected_work_id {
        return Err(Error::InvalidPath("拒绝跨作品保存交付物。".into()));
    }
    let Some(attempt) = get_attempt(db, expected_work_id, &artifact.attempt_id)? else {
        return Err(Error::InvalidPath(
            "交付物关联的尝试不存在或不属于当前作品。".into(),
        ));
    };
    if matches!(
        attempt.status,
        AttemptStatus::Expired
            | AttemptStatus::Interrupted
            | AttemptStatus::Rejected
            | AttemptStatus::Unknown
    ) {
        return Err(Error::InvalidPath(format!(
            "尝试已处于 {} 状态，不能提交交付物。",
            attempt.status.as_str()
        )));
    }

    let source_version = i64::try_from(artifact.source_version.value())
        .map_err(|_| Error::DbState("交付物版本号溢出".into()))?;
    let content_json = serde_json::to_string(&artifact.content)?;
    let evidence_ids_json = serde_json::to_string(&artifact.evidence_ids)?;
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO harness_artifacts (
                id, work_id, run_id, step_id, attempt_id, kind, title,
                source_version, content_json, evidence_ids_json, created_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
            params![
                artifact.id.as_str(),
                artifact.work_id.as_str(),
                artifact.run_id.as_str(),
                artifact.step_id.as_str(),
                artifact.attempt_id.as_str(),
                &artifact.kind,
                &artifact.title,
                source_version,
                content_json,
                evidence_ids_json,
                &artifact.created_at,
            ],
        )?;
        Ok(())
    })
}

pub fn list_artifacts(
    db: &WorkDb,
    expected_work_id: &WorkId,
    run_id: &WorkflowRunId,
) -> Result<Vec<Artifact>> {
    db.with_conn(|conn| {
        let mut stmt = conn.prepare(
            "SELECT id, work_id, run_id, step_id, attempt_id, kind, title,
                    source_version, content_json, evidence_ids_json, created_at
             FROM harness_artifacts
             WHERE work_id = ?1 AND run_id = ?2
             ORDER BY created_at ASC, id ASC",
        )?;
        let rows = stmt.query_map(params![expected_work_id.as_str(), run_id.as_str()], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, String>(4)?,
                r.get::<_, String>(5)?,
                r.get::<_, String>(6)?,
                r.get::<_, i64>(7)?,
                r.get::<_, String>(8)?,
                r.get::<_, String>(9)?,
                r.get::<_, String>(10)?,
            ))
        })?;
        let mut out = Vec::new();
        for row in rows {
            let (
                id,
                work_id,
                run_id,
                step_id,
                attempt_id,
                kind,
                title,
                source_version,
                content_json,
                evidence_ids_json,
                created_at,
            ) = row?;
            let content: Value = serde_json::from_str(&content_json)?;
            let evidence_ids: Vec<EvidenceId> = serde_json::from_str(&evidence_ids_json)?;
            out.push(Artifact {
                id: ArtifactId::parse(id)?,
                work_id: WorkId::parse(work_id)?,
                run_id: WorkflowRunId::parse(run_id)?,
                step_id: StepId::parse(step_id)?,
                attempt_id: AttemptId::parse(attempt_id)?,
                kind,
                title,
                source_version: parse_revision(source_version)?,
                content,
                evidence_ids,
                created_at,
            });
        }
        Ok(out)
    })
}

/// 按 `(work_id, idempotency_key)` 幂等创建一条待审批记录（绑定作品、实例、代次、步骤与尝试）。
pub fn create_approval_request(
    db: &WorkDb,
    expected_work_id: &WorkId,
    decision: &ApprovalDecision,
) -> Result<IdempotentCreate<ApprovalDecisionId>> {
    if &decision.work_id != expected_work_id {
        return Err(Error::InvalidPath("拒绝跨作品创建审批记录。".into()));
    }
    if decision.target_revision.trim().is_empty() {
        return Err(Error::InvalidPath(
            "审批记录必须绑定明确的 target_revision。".into(),
        ));
    }
    let gen_i64 = i64::try_from(decision.work_instance_generation.value())
        .map_err(|_| Error::DbState("作品实例代次溢出".into()))?;
    db.with_conn(|conn| {
        let tx = conn.transaction()?;
        if let Some(existing) = tx
            .query_row(
                "SELECT id FROM harness_approvals WHERE work_id = ?1 AND idempotency_key = ?2",
                params![expected_work_id.as_str(), decision.idempotency_key.as_str()],
                |r| r.get::<_, String>(0),
            )
            .optional()?
        {
            return Ok(IdempotentCreate::Duplicate(ApprovalDecisionId::parse(
                existing,
            )?));
        }

        let run_row: Option<(String, i64)> = tx
            .query_row(
                "SELECT work_instance_id, work_instance_generation
                 FROM workflow_runs WHERE id = ?1 AND work_id = ?2",
                params![decision.run_id.as_str(), expected_work_id.as_str()],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        let Some((run_inst, run_gen)) = run_row else {
            return Err(Error::InvalidPath("审批关联的工作流运行不存在或不属于当前作品。".into()));
        };
        if run_inst != decision.work_instance_id.as_str() || run_gen != gen_i64 {
            return Err(Error::Conflict("审批与工作流运行的实例或代次不一致。".into()));
        }

        let att_row: Option<(String, String, i64, String)> = tx
            .query_row(
                "SELECT run_id, step_id, work_instance_generation, status
                 FROM workflow_attempts WHERE id = ?1",
                [decision.attempt_id.as_str()],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .optional()?;
        let Some((att_run, att_step, att_gen, att_status_raw)) = att_row else {
            return Err(Error::InvalidPath("审批关联的尝试记录不存在。".into()));
        };
        if att_run != decision.run_id.as_str()
            || att_step != decision.step_id.as_str()
            || att_gen != gen_i64
        {
            return Err(Error::Conflict("审批与尝试所属运行、步骤或代次不一致。".into()));
        }
        let att_status = AttemptStatus::parse(&att_status_raw)?;
        if matches!(
            att_status,
            AttemptStatus::Expired
                | AttemptStatus::Interrupted
                | AttemptStatus::Rejected
                | AttemptStatus::Unknown
        ) {
            return Err(Error::Conflict(format!(
                "尝试已处于 {} 状态，拒绝登记新审批。",
                att_status.as_str()
            )));
        }

        tx.execute(
            "INSERT INTO harness_approvals (
                id, work_id, work_instance_id, work_instance_generation, run_id, step_id, attempt_id,
                operation_id, capability_id, target_summary, target_revision,
                approval_mode, outcome, decided_by, reason, idempotency_key,
                created_at, decided_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18)",
            params![
                decision.id.as_str(),
                decision.work_id.as_str(),
                decision.work_instance_id.as_str(),
                gen_i64,
                decision.run_id.as_str(),
                decision.step_id.as_str(),
                decision.attempt_id.as_str(),
                decision.operation_id.as_str(),
                decision.capability_id.as_str(),
                &decision.target_summary,
                &decision.target_revision,
                approval_mode_as_str(decision.mode),
                approval_outcome_as_str(decision.outcome),
                &decision.decided_by,
                &decision.reason,
                decision.idempotency_key.as_str(),
                &decision.created_at,
                &decision.decided_at,
            ],
        )?;
        tx.commit()?;
        Ok(IdempotentCreate::Inserted(decision.id.clone()))
    })
}

/// 裁决审批记录：同一待批只接受一次裁决（允许将 `Approved` 显式撤销为 `Revoked`）。
pub fn decide_approval(
    db: &WorkDb,
    expected_work_id: &WorkId,
    decision_id: &ApprovalDecisionId,
    next_outcome: ApprovalOutcome,
    decided_by: &str,
    reason: Option<&str>,
    decided_at: &str,
) -> Result<ApprovalOutcome> {
    if next_outcome == ApprovalOutcome::Pending {
        return Err(Error::InvalidPath("不能将审批裁决回退为 pending。".into()));
    }
    db.with_conn(|conn| {
        let tx = conn.transaction()?;
        let current_raw: Option<String> = tx
            .query_row(
                "SELECT outcome FROM harness_approvals WHERE id = ?1 AND work_id = ?2",
                params![decision_id.as_str(), expected_work_id.as_str()],
                |r| r.get(0),
            )
            .optional()?;
        let Some(current_raw) = current_raw else {
            return Err(Error::InvalidPath(
                "审批记录不存在或不属于当前作品。".into(),
            ));
        };
        let current = parse_approval_outcome(&current_raw)?;
        let allowed = matches!(
            (current, next_outcome),
            (ApprovalOutcome::Pending, _) | (ApprovalOutcome::Approved, ApprovalOutcome::Revoked)
        );
        if !allowed {
            return Err(Error::Conflict(format!(
                "该审批已处理为 {}，不能重复改为 {}。",
                approval_outcome_as_str(current),
                approval_outcome_as_str(next_outcome)
            )));
        }
        tx.execute(
            "UPDATE harness_approvals
             SET outcome = ?1, decided_by = ?2, reason = ?3, decided_at = ?4
             WHERE id = ?5 AND work_id = ?6",
            params![
                approval_outcome_as_str(next_outcome),
                decided_by,
                reason,
                decided_at,
                decision_id.as_str(),
                expected_work_id.as_str(),
            ],
        )?;
        tx.commit()?;
        Ok(next_outcome)
    })
}

pub fn get_approval(
    db: &WorkDb,
    expected_work_id: &WorkId,
    decision_id: &ApprovalDecisionId,
) -> Result<Option<ApprovalDecision>> {
    db.with_conn(|conn| {
        let row = conn
            .query_row(
                "SELECT id, work_id, work_instance_id, work_instance_generation, run_id, step_id,
                        attempt_id, operation_id, capability_id, target_summary, target_revision,
                        approval_mode, outcome, decided_by, reason, idempotency_key,
                        created_at, decided_at
                 FROM harness_approvals
                 WHERE id = ?1 AND work_id = ?2",
                params![decision_id.as_str(), expected_work_id.as_str()],
                |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, i64>(3)?,
                        r.get::<_, String>(4)?,
                        r.get::<_, String>(5)?,
                        r.get::<_, String>(6)?,
                        r.get::<_, String>(7)?,
                        r.get::<_, String>(8)?,
                        r.get::<_, String>(9)?,
                        r.get::<_, String>(10)?,
                        r.get::<_, String>(11)?,
                        r.get::<_, String>(12)?,
                        r.get::<_, Option<String>>(13)?,
                        r.get::<_, Option<String>>(14)?,
                        r.get::<_, String>(15)?,
                        r.get::<_, String>(16)?,
                        r.get::<_, Option<String>>(17)?,
                    ))
                },
            )
            .optional()?;
        let Some((
            id,
            work_id,
            work_instance_id,
            generation,
            run_id,
            step_id,
            attempt_id,
            operation_id,
            capability_id,
            target_summary,
            target_revision,
            mode,
            outcome,
            decided_by,
            reason,
            idempotency_key,
            created_at,
            decided_at,
        )) = row
        else {
            return Ok(None);
        };
        let gen_val = u64::try_from(generation)
            .map_err(|_| Error::DbState("数据库中的审批实例代次非法".into()))?;
        Ok(Some(ApprovalDecision {
            id: ApprovalDecisionId::parse(id)?,
            work_id: WorkId::parse(work_id)?,
            work_instance_id: WorkInstanceId::parse(work_instance_id)?,
            work_instance_generation: InstanceGeneration::new(gen_val)?,
            run_id: WorkflowRunId::parse(run_id)?,
            step_id: StepId::parse(step_id)?,
            attempt_id: AttemptId::parse(attempt_id)?,
            operation_id: OperationId::parse(operation_id)?,
            capability_id: CapabilityId::parse(capability_id)?,
            target_summary,
            target_revision,
            mode: parse_approval_mode(&mode)?,
            outcome: parse_approval_outcome(&outcome)?,
            decided_by,
            reason,
            idempotency_key: IdempotencyKey::parse(idempotency_key)?,
            created_at,
            decided_at,
        }))
    })
}

/// 按 `(work_id, idempotency_key)` 幂等创建一条 `ChangeSet`（绑定作品、实例、代次、步骤、尝试与 `base_hash`）。
pub fn create_change_set(
    db: &WorkDb,
    expected_work_id: &WorkId,
    change_set: &ChangeSet,
    patch_payload: &Value,
) -> Result<IdempotentCreate<ChangeSetId>> {
    if &change_set.work_id != expected_work_id {
        return Err(Error::InvalidPath("拒绝跨作品创建变更集。".into()));
    }
    if change_set.base_hash.trim().is_empty() {
        return Err(Error::InvalidPath(
            "变更集必须记录明确的 base_hash。".into(),
        ));
    }
    let gen_i64 = i64::try_from(change_set.work_instance_generation.value())
        .map_err(|_| Error::DbState("作品实例代次溢出".into()))?;
    let patch_json = serde_json::to_string(patch_payload)?;
    db.with_conn(|conn| {
        let tx = conn.transaction()?;
        if let Some(existing) = tx
            .query_row(
                "SELECT id FROM harness_change_sets WHERE work_id = ?1 AND idempotency_key = ?2",
                params![
                    expected_work_id.as_str(),
                    change_set.idempotency_key.as_str()
                ],
                |r| r.get::<_, String>(0),
            )
            .optional()?
        {
            return Ok(IdempotentCreate::Duplicate(ChangeSetId::parse(existing)?));
        }

        let run_row: Option<(String, i64)> = tx
            .query_row(
                "SELECT work_instance_id, work_instance_generation
                 FROM workflow_runs WHERE id = ?1 AND work_id = ?2",
                params![change_set.run_id.as_str(), expected_work_id.as_str()],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        let Some((run_inst, run_gen)) = run_row else {
            return Err(Error::InvalidPath("变更集关联的工作流运行不存在或不属于当前作品。".into()));
        };
        if run_inst != change_set.work_instance_id.as_str() || run_gen != gen_i64 {
            return Err(Error::Conflict("变更集与工作流运行的实例或代次不一致。".into()));
        }

        let att_row: Option<(String, String, i64, String)> = tx
            .query_row(
                "SELECT run_id, step_id, work_instance_generation, status
                 FROM workflow_attempts WHERE id = ?1",
                [change_set.attempt_id.as_str()],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .optional()?;
        let Some((att_run, att_step, att_gen, att_status_raw)) = att_row else {
            return Err(Error::InvalidPath("变更集关联的尝试记录不存在。".into()));
        };
        if att_run != change_set.run_id.as_str()
            || att_step != change_set.step_id.as_str()
            || att_gen != gen_i64
        {
            return Err(Error::Conflict("变更集与尝试所属运行、步骤或代次不一致。".into()));
        }
        let att_status = AttemptStatus::parse(&att_status_raw)?;
        if matches!(
            att_status,
            AttemptStatus::Expired
                | AttemptStatus::Interrupted
                | AttemptStatus::Rejected
                | AttemptStatus::Unknown
        ) {
            return Err(Error::Conflict(format!(
                "尝试已处于 {} 状态，拒绝登记新变更集。",
                att_status.as_str()
            )));
        }

        tx.execute(
            "INSERT INTO harness_change_sets (
                id, work_id, work_instance_id, work_instance_generation, run_id, step_id, attempt_id,
                target_path, operation_kind, base_hash, snapshot_id, patch_json,
                idempotency_key, status, created_at, updated_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16)",
            params![
                change_set.id.as_str(),
                change_set.work_id.as_str(),
                change_set.work_instance_id.as_str(),
                gen_i64,
                change_set.run_id.as_str(),
                change_set.step_id.as_str(),
                change_set.attempt_id.as_str(),
                &change_set.target_path,
                &change_set.operation_kind,
                &change_set.base_hash,
                &change_set.snapshot_id,
                patch_json,
                change_set.idempotency_key.as_str(),
                change_set_status_as_str(change_set.status),
                &change_set.created_at,
                &change_set.updated_at,
            ],
        )?;
        tx.commit()?;
        Ok(IdempotentCreate::Inserted(change_set.id.clone()))
    })
}

/// 读取 `ChangeSet` 及其 `patch_json` 载荷。
pub fn get_change_set_with_payload(
    db: &WorkDb,
    expected_work_id: &WorkId,
    change_set_id: &ChangeSetId,
) -> Result<Option<(ChangeSet, Value)>> {
    db.with_conn(|conn| {
        let row = conn
            .query_row(
                "SELECT id, work_id, work_instance_id, work_instance_generation, run_id, step_id,
                        attempt_id, target_path, operation_kind, base_hash, snapshot_id, patch_json,
                        idempotency_key, status, created_at, updated_at
                 FROM harness_change_sets
                 WHERE id = ?1 AND work_id = ?2",
                params![change_set_id.as_str(), expected_work_id.as_str()],
                |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, i64>(3)?,
                        r.get::<_, String>(4)?,
                        r.get::<_, String>(5)?,
                        r.get::<_, String>(6)?,
                        r.get::<_, String>(7)?,
                        r.get::<_, String>(8)?,
                        r.get::<_, String>(9)?,
                        r.get::<_, Option<String>>(10)?,
                        r.get::<_, String>(11)?,
                        r.get::<_, String>(12)?,
                        r.get::<_, String>(13)?,
                        r.get::<_, String>(14)?,
                        r.get::<_, String>(15)?,
                    ))
                },
            )
            .optional()?;
        let Some((
            id,
            work_id,
            work_instance_id,
            generation,
            run_id,
            step_id,
            attempt_id,
            target_path,
            operation_kind,
            base_hash,
            snapshot_id,
            patch_json,
            idempotency_key,
            status,
            created_at,
            updated_at,
        )) = row
        else {
            return Ok(None);
        };
        let gen_val = u64::try_from(generation)
            .map_err(|_| Error::DbState("数据库中的变更集实例代次非法".into()))?;
        let payload: Value = serde_json::from_str(&patch_json)?;
        Ok(Some((
            ChangeSet {
                id: ChangeSetId::parse(id)?,
                work_id: WorkId::parse(work_id)?,
                work_instance_id: WorkInstanceId::parse(work_instance_id)?,
                work_instance_generation: InstanceGeneration::new(gen_val)?,
                run_id: WorkflowRunId::parse(run_id)?,
                step_id: StepId::parse(step_id)?,
                attempt_id: AttemptId::parse(attempt_id)?,
                target_path,
                operation_kind,
                base_hash,
                snapshot_id,
                idempotency_key: IdempotencyKey::parse(idempotency_key)?,
                status: parse_change_set_status(&status)?,
                created_at,
                updated_at,
            },
            payload,
        )))
    })
}

/// 更新 `ChangeSet` 状态与写前快照 ID（已 `applied` 的变更集禁止被改回未应用状态）。
pub fn update_change_set_status(
    db: &WorkDb,
    expected_work_id: &WorkId,
    change_set_id: &ChangeSetId,
    next_status: ChangeSetStatus,
    snapshot_id: Option<&str>,
    updated_at: &str,
) -> Result<()> {
    db.with_conn(|conn| {
        let tx = conn.transaction()?;
        let current_raw: Option<String> = tx
            .query_row(
                "SELECT status FROM harness_change_sets WHERE id = ?1 AND work_id = ?2",
                params![change_set_id.as_str(), expected_work_id.as_str()],
                |r| r.get(0),
            )
            .optional()?;
        let Some(current_raw) = current_raw else {
            return Err(Error::InvalidPath("变更集不存在或不属于当前作品。".into()));
        };
        let current = parse_change_set_status(&current_raw)?;
        if current == ChangeSetStatus::Applied && next_status != ChangeSetStatus::Applied {
            return Err(Error::Conflict(
                "已应用的变更集不能回退为未应用状态。".into(),
            ));
        }
        tx.execute(
            "UPDATE harness_change_sets
             SET status = ?1,
                 snapshot_id = COALESCE(?2, snapshot_id),
                 updated_at = ?3
             WHERE id = ?4 AND work_id = ?5",
            params![
                change_set_status_as_str(next_status),
                snapshot_id,
                updated_at,
                change_set_id.as_str(),
                expected_work_id.as_str(),
            ],
        )?;
        tx.commit()?;
        Ok(())
    })
}

fn approval_mode_as_str(mode: ApprovalMode) -> &'static str {
    match mode {
        ApprovalMode::Strict => "strict",
        ApprovalMode::Auto => "auto",
        ApprovalMode::Full => "full",
    }
}

fn parse_approval_mode(raw: &str) -> Result<ApprovalMode> {
    match raw {
        "strict" => Ok(ApprovalMode::Strict),
        "auto" => Ok(ApprovalMode::Auto),
        "full" => Ok(ApprovalMode::Full),
        _ => Err(Error::DbState(format!("未知的审批模式：{raw}"))),
    }
}

fn approval_outcome_as_str(outcome: ApprovalOutcome) -> &'static str {
    match outcome {
        ApprovalOutcome::Pending => "pending",
        ApprovalOutcome::Approved => "approved",
        ApprovalOutcome::Denied => "denied",
        ApprovalOutcome::Revoked => "revoked",
        ApprovalOutcome::Expired => "expired",
    }
}

fn parse_approval_outcome(raw: &str) -> Result<ApprovalOutcome> {
    match raw {
        "pending" => Ok(ApprovalOutcome::Pending),
        "approved" => Ok(ApprovalOutcome::Approved),
        "denied" => Ok(ApprovalOutcome::Denied),
        "revoked" => Ok(ApprovalOutcome::Revoked),
        "expired" => Ok(ApprovalOutcome::Expired),
        _ => Err(Error::DbState(format!("未知的审批结果：{raw}"))),
    }
}

fn change_set_status_as_str(status: ChangeSetStatus) -> &'static str {
    match status {
        ChangeSetStatus::Proposed => "proposed",
        ChangeSetStatus::Approved => "approved",
        ChangeSetStatus::Applied => "applied",
        ChangeSetStatus::Rejected => "rejected",
        ChangeSetStatus::Stale => "stale",
        ChangeSetStatus::Reconciling => "reconciling",
    }
}

fn parse_change_set_status(raw: &str) -> Result<ChangeSetStatus> {
    match raw {
        "proposed" => Ok(ChangeSetStatus::Proposed),
        "approved" => Ok(ChangeSetStatus::Approved),
        "applied" => Ok(ChangeSetStatus::Applied),
        "rejected" => Ok(ChangeSetStatus::Rejected),
        "stale" => Ok(ChangeSetStatus::Stale),
        "reconciling" => Ok(ChangeSetStatus::Reconciling),
        _ => Err(Error::DbState(format!("未知的变更集状态：{raw}"))),
    }
}

/// 列出指定运行的全部尝试记录。
pub fn list_attempts(
    db: &WorkDb,
    expected_work_id: &WorkId,
    run_id: &WorkflowRunId,
) -> Result<Vec<WorkflowAttempt>> {
    db.with_conn(|conn| {
        let mut stmt = conn.prepare(
            "SELECT a.id, a.run_id, a.step_id, a.work_instance_generation, a.attempt_number,
                    a.assistant_id, a.assignment_id, a.context_snapshot_id,
                    a.prompt_assembly_id, a.tool_grant_id, a.status, a.created_at, a.updated_at
             FROM workflow_attempts a
             JOIN workflow_runs r ON r.id = a.run_id
             WHERE a.run_id = ?1 AND r.work_id = ?2
             ORDER BY a.created_at ASC, a.id ASC",
        )?;
        let rows = stmt.query_map(params![run_id.as_str(), expected_work_id.as_str()], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, i64>(3)?,
                r.get::<_, i64>(4)?,
                r.get::<_, Option<String>>(5)?,
                r.get::<_, Option<String>>(6)?,
                r.get::<_, Option<String>>(7)?,
                r.get::<_, Option<String>>(8)?,
                r.get::<_, Option<String>>(9)?,
                r.get::<_, String>(10)?,
                r.get::<_, String>(11)?,
                r.get::<_, String>(12)?,
            ))
        })?;
        let mut out = Vec::new();
        for row in rows {
            let (
                id,
                run_id,
                step_id,
                generation,
                attempt_number,
                assistant_id,
                assignment_id,
                context_snapshot_id,
                prompt_assembly_id,
                tool_grant_id,
                status,
                created_at,
                updated_at,
            ) = row?;
            let gen_val = u64::try_from(generation)
                .map_err(|_| Error::DbState("数据库中的尝试实例代次非法".into()))?;
            let num = u32::try_from(attempt_number)
                .map_err(|_| Error::DbState("数据库中的尝试编号非法".into()))?;
            out.push(WorkflowAttempt {
                id: AttemptId::parse(id)?,
                run_id: WorkflowRunId::parse(run_id)?,
                step_id: StepId::parse(step_id)?,
                work_instance_generation: InstanceGeneration::new(gen_val)?,
                attempt_number: num,
                assistant_id: assistant_id.map(AssistantId::parse).transpose()?,
                assignment_id: assignment_id.map(AssignmentId::parse).transpose()?,
                context_snapshot_id: context_snapshot_id
                    .map(ContextSnapshotId::parse)
                    .transpose()?,
                prompt_assembly_id: prompt_assembly_id
                    .map(PromptAssemblyId::parse)
                    .transpose()?,
                tool_grant_id: tool_grant_id.map(ToolGrantId::parse).transpose()?,
                status: AttemptStatus::parse(&status)?,
                created_at,
                updated_at,
            });
        }
        Ok(out)
    })
}

/// 列出指定运行的全部审批记录。
pub fn list_approvals(
    db: &WorkDb,
    expected_work_id: &WorkId,
    run_id: &WorkflowRunId,
) -> Result<Vec<ApprovalDecision>> {
    db.with_conn(|conn| {
        let mut stmt = conn.prepare(
            "SELECT id, work_id, work_instance_id, work_instance_generation, run_id, step_id,
                    attempt_id, operation_id, capability_id, target_summary, target_revision,
                    approval_mode, outcome, decided_by, reason, idempotency_key,
                    created_at, decided_at
             FROM harness_approvals
             WHERE work_id = ?1 AND run_id = ?2
             ORDER BY created_at ASC, id ASC",
        )?;
        let rows = stmt.query_map(params![expected_work_id.as_str(), run_id.as_str()], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, i64>(3)?,
                r.get::<_, String>(4)?,
                r.get::<_, String>(5)?,
                r.get::<_, String>(6)?,
                r.get::<_, String>(7)?,
                r.get::<_, String>(8)?,
                r.get::<_, String>(9)?,
                r.get::<_, String>(10)?,
                r.get::<_, String>(11)?,
                r.get::<_, String>(12)?,
                r.get::<_, Option<String>>(13)?,
                r.get::<_, Option<String>>(14)?,
                r.get::<_, String>(15)?,
                r.get::<_, String>(16)?,
                r.get::<_, Option<String>>(17)?,
            ))
        })?;
        let mut out = Vec::new();
        for row in rows {
            let (
                id,
                work_id,
                work_instance_id,
                generation,
                run_id,
                step_id,
                attempt_id,
                operation_id,
                capability_id,
                target_summary,
                target_revision,
                mode,
                outcome,
                decided_by,
                reason,
                idempotency_key,
                created_at,
                decided_at,
            ) = row?;
            let gen_val = u64::try_from(generation)
                .map_err(|_| Error::DbState("数据库中的审批实例代次非法".into()))?;
            out.push(ApprovalDecision {
                id: ApprovalDecisionId::parse(id)?,
                work_id: WorkId::parse(work_id)?,
                work_instance_id: WorkInstanceId::parse(work_instance_id)?,
                work_instance_generation: InstanceGeneration::new(gen_val)?,
                run_id: WorkflowRunId::parse(run_id)?,
                step_id: StepId::parse(step_id)?,
                attempt_id: AttemptId::parse(attempt_id)?,
                operation_id: OperationId::parse(operation_id)?,
                capability_id: CapabilityId::parse(capability_id)?,
                target_summary,
                target_revision,
                mode: parse_approval_mode(&mode)?,
                outcome: parse_approval_outcome(&outcome)?,
                decided_by,
                reason,
                idempotency_key: IdempotencyKey::parse(idempotency_key)?,
                created_at,
                decided_at,
            });
        }
        Ok(out)
    })
}

/// 列出指定运行的全部变更集记录。
pub fn list_change_sets(
    db: &WorkDb,
    expected_work_id: &WorkId,
    run_id: &WorkflowRunId,
) -> Result<Vec<ChangeSet>> {
    db.with_conn(|conn| {
        let mut stmt = conn.prepare(
            "SELECT id, work_id, work_instance_id, work_instance_generation, run_id, step_id,
                    attempt_id, target_path, operation_kind, base_hash, snapshot_id,
                    idempotency_key, status, created_at, updated_at
             FROM harness_change_sets
             WHERE work_id = ?1 AND run_id = ?2
             ORDER BY created_at ASC, id ASC",
        )?;
        let rows = stmt.query_map(params![expected_work_id.as_str(), run_id.as_str()], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, i64>(3)?,
                r.get::<_, String>(4)?,
                r.get::<_, String>(5)?,
                r.get::<_, String>(6)?,
                r.get::<_, String>(7)?,
                r.get::<_, String>(8)?,
                r.get::<_, String>(9)?,
                r.get::<_, Option<String>>(10)?,
                r.get::<_, String>(11)?,
                r.get::<_, String>(12)?,
                r.get::<_, String>(13)?,
                r.get::<_, String>(14)?,
            ))
        })?;
        let mut out = Vec::new();
        for row in rows {
            let (
                id,
                work_id,
                work_instance_id,
                generation,
                run_id,
                step_id,
                attempt_id,
                target_path,
                operation_kind,
                base_hash,
                snapshot_id,
                idempotency_key,
                status,
                created_at,
                updated_at,
            ) = row?;
            let gen_val = u64::try_from(generation)
                .map_err(|_| Error::DbState("数据库中的变更集实例代次非法".into()))?;
            out.push(ChangeSet {
                id: ChangeSetId::parse(id)?,
                work_id: WorkId::parse(work_id)?,
                work_instance_id: WorkInstanceId::parse(work_instance_id)?,
                work_instance_generation: InstanceGeneration::new(gen_val)?,
                run_id: WorkflowRunId::parse(run_id)?,
                step_id: StepId::parse(step_id)?,
                attempt_id: AttemptId::parse(attempt_id)?,
                target_path,
                operation_kind,
                base_hash,
                snapshot_id,
                idempotency_key: IdempotencyKey::parse(idempotency_key)?,
                status: parse_change_set_status(&status)?,
                created_at,
                updated_at,
            });
        }
        Ok(out)
    })
}

/// 列出作品下所有处于 `reconciling`（结果未知待对账）状态的变更集。
pub fn list_reconciling_change_sets(
    db: &WorkDb,
    expected_work_id: &WorkId,
) -> Result<Vec<ChangeSet>> {
    db.with_conn(|conn| {
        let mut stmt = conn.prepare(
            "SELECT id, work_id, work_instance_id, work_instance_generation, run_id, step_id,
                    attempt_id, target_path, operation_kind, base_hash, snapshot_id,
                    idempotency_key, status, created_at, updated_at
             FROM harness_change_sets
             WHERE work_id = ?1 AND status = 'reconciling'
             ORDER BY created_at ASC, id ASC",
        )?;
        let rows = stmt.query_map([expected_work_id.as_str()], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, i64>(3)?,
                r.get::<_, String>(4)?,
                r.get::<_, String>(5)?,
                r.get::<_, String>(6)?,
                r.get::<_, String>(7)?,
                r.get::<_, String>(8)?,
                r.get::<_, String>(9)?,
                r.get::<_, Option<String>>(10)?,
                r.get::<_, String>(11)?,
                r.get::<_, String>(12)?,
                r.get::<_, String>(13)?,
                r.get::<_, String>(14)?,
            ))
        })?;
        let mut out = Vec::new();
        for row in rows {
            let (
                id,
                work_id,
                work_instance_id,
                generation,
                run_id,
                step_id,
                attempt_id,
                target_path,
                operation_kind,
                base_hash,
                snapshot_id,
                idempotency_key,
                status,
                created_at,
                updated_at,
            ) = row?;
            let gen_val = u64::try_from(generation)
                .map_err(|_| Error::DbState("数据库中的变更集实例代次非法".into()))?;
            out.push(ChangeSet {
                id: ChangeSetId::parse(id)?,
                work_id: WorkId::parse(work_id)?,
                work_instance_id: WorkInstanceId::parse(work_instance_id)?,
                work_instance_generation: InstanceGeneration::new(gen_val)?,
                run_id: WorkflowRunId::parse(run_id)?,
                step_id: StepId::parse(step_id)?,
                attempt_id: AttemptId::parse(attempt_id)?,
                target_path,
                operation_kind,
                base_hash,
                snapshot_id,
                idempotency_key: IdempotencyKey::parse(idempotency_key)?,
                status: parse_change_set_status(&status)?,
                created_at,
                updated_at,
            });
        }
        Ok(out)
    })
}

/// 列出指定运行（或当前作品）的最近 Harness 审计事件。
pub fn list_harness_events(
    db: &WorkDb,
    expected_work_id: &WorkId,
    run_id: Option<&WorkflowRunId>,
    limit: usize,
) -> Result<Vec<Value>> {
    let lim = i64::try_from(limit.min(500)).unwrap_or(100);
    db.with_conn(|conn| {
        let mut out = Vec::new();
        if let Some(rid) = run_id {
            let mut stmt = conn.prepare(
                "SELECT event_id, run_id, step_id, attempt_id, event_type,
                        idempotency_key, scope_kind, scope_id, payload_json, created_at
                 FROM harness_events
                 WHERE work_id = ?1 AND run_id = ?2
                 ORDER BY created_at DESC, rowid DESC
                 LIMIT ?3",
            )?;
            let rows =
                stmt.query_map(params![expected_work_id.as_str(), rid.as_str(), lim], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, Option<String>>(1)?,
                        r.get::<_, Option<String>>(2)?,
                        r.get::<_, Option<String>>(3)?,
                        r.get::<_, String>(4)?,
                        r.get::<_, String>(5)?,
                        r.get::<_, String>(6)?,
                        r.get::<_, String>(7)?,
                        r.get::<_, String>(8)?,
                        r.get::<_, String>(9)?,
                    ))
                })?;
            for row in rows {
                let (eid, r_id, s_id, a_id, etype, idem, skind, sid, payload_raw, created_at) =
                    row?;
                let payload: Value = serde_json::from_str(&payload_raw).unwrap_or(Value::Null);
                out.push(serde_json::json!({
                    "event_id": eid,
                    "run_id": r_id,
                    "step_id": s_id,
                    "attempt_id": a_id,
                    "event_type": etype,
                    "idempotency_key": idem,
                    "scope_kind": skind,
                    "scope_id": sid,
                    "payload": payload,
                    "created_at": created_at,
                }));
            }
        } else {
            let mut stmt = conn.prepare(
                "SELECT event_id, run_id, step_id, attempt_id, event_type,
                        idempotency_key, scope_kind, scope_id, payload_json, created_at
                 FROM harness_events
                 WHERE work_id = ?1
                 ORDER BY created_at DESC, rowid DESC
                 LIMIT ?2",
            )?;
            let rows = stmt.query_map(params![expected_work_id.as_str(), lim], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, Option<String>>(1)?,
                    r.get::<_, Option<String>>(2)?,
                    r.get::<_, Option<String>>(3)?,
                    r.get::<_, String>(4)?,
                    r.get::<_, String>(5)?,
                    r.get::<_, String>(6)?,
                    r.get::<_, String>(7)?,
                    r.get::<_, String>(8)?,
                    r.get::<_, String>(9)?,
                ))
            })?;
            for row in rows {
                let (eid, r_id, s_id, a_id, etype, idem, skind, sid, payload_raw, created_at) =
                    row?;
                let payload: Value = serde_json::from_str(&payload_raw).unwrap_or(Value::Null);
                out.push(serde_json::json!({
                    "event_id": eid,
                    "run_id": r_id,
                    "step_id": s_id,
                    "attempt_id": a_id,
                    "event_type": etype,
                    "idempotency_key": idem,
                    "scope_kind": skind,
                    "scope_id": sid,
                    "payload": payload,
                    "created_at": created_at,
                }));
            }
        }
        Ok(out)
    })
}

/// 幂等补位结果（同一 `work_id + need_id + slot_key` 并发、重复点击或重启仅产生一份有效任职）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IdempotentStaffResult {
    pub role: WorkRole,
    pub assignment: Assignment,
    pub deduplicated: bool,
}

/// 幂等补位参数。
pub struct IdempotentStaffInput<'a> {
    pub need_id: &'a str,
    pub role_name: &'a str,
    pub role_kind: zembla_core::harness::identity::RoleKind,
    pub responsibilities: &'a str,
    pub deliverable_spec: &'a str,
    pub parent_work_role_id: Option<&'a WorkRoleId>,
    pub assistant_id: &'a AssistantId,
    pub slot_key: &'a str,
    pub display_alias: Option<&'a str>,
    pub now: &'a str,
}

/// 按 `(work_id, staff:{work_id}:{need_id}:{slot_key})` 幂等补齐岗位与任职。
pub fn staff_role_idempotent(
    db: &WorkDb,
    expected_work_id: &WorkId,
    input: IdempotentStaffInput<'_>,
) -> Result<IdempotentStaffResult> {
    let clean_need = input.need_id.trim();
    let clean_slot = input.slot_key.trim();
    if clean_need.is_empty() || clean_slot.is_empty() {
        return Err(Error::InvalidPath("补位需求标识与槽位不能为空。".into()));
    }
    let clean_role_name = normalize_entity_name(input.role_name, "本书岗位名称")?;
    let idem_key = format!(
        "staff:{}:{}:{}",
        expected_work_id.as_str(),
        clean_need,
        clean_slot
    );

    // 1. 先检查幂等事件表：若已完成同一补位，直接返回既有岗位与任职
    let existing_payload: Option<String> = db.with_conn(|conn| {
        conn.query_row(
            "SELECT payload_json FROM harness_events WHERE work_id = ?1 AND idempotency_key = ?2",
            params![expected_work_id.as_str(), &idem_key],
            |r| r.get(0),
        )
        .optional()
        .map_err(Into::into)
    })?;
    if let Some(raw) = existing_payload
        && let Ok(val) = serde_json::from_str::<Value>(&raw)
        && let (Some(rid), Some(aid)) = (
            val.get("role_id").and_then(Value::as_str),
            val.get("assignment_id").and_then(Value::as_str),
        )
    {
        let roles = list_work_roles(db, expected_work_id)?;
        let asgs = list_assignments(db, expected_work_id)?;
        if let (Some(role), Some(assignment)) = (
            roles.into_iter().find(|r| r.id.as_str() == rid),
            asgs.into_iter().find(|a| a.id.as_str() == aid),
        ) {
            return Ok(IdempotentStaffResult {
                role,
                assignment,
                deduplicated: true,
            });
        }
    }

    // 2. 优先复用本书同名有效岗位与既有有效槽位任职
    let existing_roles = list_work_roles(db, expected_work_id)?;
    let role = if let Some(found) = existing_roles.iter().find(|r| {
        r.status == zembla_core::harness::identity::EntityLifecycleStatus::Active
            && (r.name == clean_role_name
                || (input.role_kind == zembla_core::harness::identity::RoleKind::EditorInChief
                    && r.kind == zembla_core::harness::identity::RoleKind::EditorInChief))
    }) {
        found.clone()
    } else {
        let new_role = WorkRole {
            id: WorkRoleId::generate(),
            work_id: expected_work_id.clone(),
            role_template_id: None,
            template_revision: None,
            parent_work_role_id: input.parent_work_role_id.cloned(),
            name: clean_role_name,
            kind: input.role_kind,
            responsibilities: input.responsibilities.trim().to_owned(),
            custom_prompt: String::new(),
            deliverable_spec: input.deliverable_spec.trim().to_owned(),
            handoff_summary: String::new(),
            status: zembla_core::harness::identity::EntityLifecycleStatus::Active,
            revision: zembla_core::harness::ids::Revision::INITIAL,
            created_at: input.now.to_owned(),
            updated_at: input.now.to_owned(),
        };
        create_work_role(db, expected_work_id, &new_role)?;
        new_role
    };

    let existing_asgs = list_assignments(db, expected_work_id)?;
    let (assignment, reused) = if let Some(found) = existing_asgs.iter().find(|a| {
        a.work_role_id == role.id
            && a.slot_key == clean_slot
            && a.status == zembla_core::harness::identity::EntityLifecycleStatus::Active
    }) {
        (found.clone(), true)
    } else {
        let new_asg = Assignment {
            id: AssignmentId::generate(),
            work_id: expected_work_id.clone(),
            work_role_id: role.id.clone(),
            assistant_id: input.assistant_id.clone(),
            slot_key: clean_slot.to_owned(),
            display_alias: input
                .display_alias
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToOwned::to_owned),
            custom_instructions: String::new(),
            status: zembla_core::harness::identity::EntityLifecycleStatus::Active,
            revision: zembla_core::harness::ids::Revision::INITIAL,
            started_at: input.now.to_owned(),
            ended_at: None,
            updated_at: input.now.to_owned(),
        };
        create_assignment(db, expected_work_id, &new_asg)?;
        (new_asg, false)
    };

    // 3. 记录幂等事件，确保后续重复调用/并发/重启直接去重返回
    let event = HarnessEvent {
        event_id: EventId::generate(),
        event_type: "staffing.completed".into(),
        causation_id: None,
        correlation_id: clean_need.to_owned(),
        idempotency_key: IdempotencyKey::parse(idem_key)?,
        scope: zembla_core::harness::identity::ScopeRef::work(expected_work_id),
        revision: zembla_core::harness::ids::Revision::INITIAL,
        payload: serde_json::json!({
            "need_id": clean_need,
            "role_id": role.id.as_str(),
            "assignment_id": assignment.id.as_str(),
            "slot_key": clean_slot,
        }),
        created_at: input.now.to_owned(),
    };
    let _ = append_harness_event(db, expected_work_id, None, None, None, None, &event)?;

    Ok(IdempotentStaffResult {
        role,
        assignment,
        deduplicated: reused,
    })
}

/// 列出作品已记录的旧数据迁移运行（含回滚账本，用于幂等检测与手动回滚）。
pub fn list_migration_runs(db: &WorkDb, expected_work_id: &WorkId) -> Result<Vec<Value>> {
    db.with_conn(|conn| {
        let mut stmt = conn.prepare(
            "SELECT id, studio_id, status, markdown_hashes_json, review_queue_json,
                    rollback_ledger_json, created_at, updated_at
             FROM legacy_migration_runs
             WHERE work_id = ?1
             ORDER BY created_at DESC, id DESC",
        )?;
        let rows = stmt.query_map([expected_work_id.as_str()], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, String>(4)?,
                r.get::<_, String>(5)?,
                r.get::<_, String>(6)?,
                r.get::<_, String>(7)?,
            ))
        })?;
        let mut out = Vec::new();
        for row in rows {
            let (id, studio_id, status, hashes, review, ledger, created_at, updated_at) = row?;
            out.push(serde_json::json!({
                "id": id,
                "studio_id": studio_id,
                "status": status,
                "markdown_hashes": serde_json::from_str::<Value>(&hashes).unwrap_or(Value::Null),
                "review_queue": serde_json::from_str::<Value>(&review).unwrap_or(Value::Null),
                "rollback_ledger": serde_json::from_str::<Value>(&ledger).unwrap_or(Value::Null),
                "created_at": created_at,
                "updated_at": updated_at,
            }));
        }
        Ok(out)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use zembla_core::harness::{
        identity::{EntityLifecycleStatus, RoleKind, ScopeRef},
        ids::Revision,
    };

    #[test]
    fn desk_threads_reject_cross_work_and_out_of_order_updates() {
        let db = WorkDb::open_in_memory().unwrap();
        let id = WorkId::parse("wrk_book").unwrap();
        let other = WorkId::parse("wrk_other").unwrap();
        let new = r#"{"req":{"id":"desk","workId":"wrk_book"},"revision":2}"#;
        save_desk_thread(&db, &id, new).unwrap();
        save_desk_thread(&db, &id, &new.replace(":2", ":1")).unwrap();
        assert!(save_desk_thread(&db, &other, new).is_err());
        assert_eq!(list_desk_threads(&db, &id).unwrap(), vec![new]);
        assert!(list_desk_threads(&db, &other).unwrap().is_empty());
    }

    #[test]
    fn paged_threads_and_goal_revisions_are_scoped() {
        let db = WorkDb::open_in_memory().unwrap();
        let work_a = WorkId::parse("wrk_alpha").unwrap();
        let other = WorkId::parse("wrk_beta").unwrap();
        for i in 0..105 {
            let raw = serde_json::json!({"req":{"id":format!("thread_{i:03}"),"workId":work_a.as_str()},"revision":1});
            save_desk_thread(&db, &work_a, &raw.to_string()).unwrap();
        }
        let page = page_desk_threads(&db, &work_a, 0).unwrap();
        let rest = page_desk_threads(&db, &work_a, 100).unwrap();
        assert_eq!((page.len(), rest.len()), (100, 5));
        assert!(rest.iter().all(|r| !page.contains(r)));
        let run_id = WorkflowRunId::generate();
        let inst_1 = WorkInstanceId::parse("wki_test").unwrap();
        let run = WorkflowRun {
            id: run_id.clone(),
            work_id: work_a.clone(),
            work_instance_id: inst_1.clone(),
            work_instance_generation: InstanceGeneration::INITIAL,
            workflow_definition_id: None,
            definition_revision: None,
            thread_id: None,
            goal_id: None,
            goal_revision: Revision::INITIAL,
            goal_text: "核对第十四章借书卡去向".into(),
            baseline: WorkflowBaseline {
                work_id: work_a.clone(),
                work_revision: Revision::INITIAL,
                branch: "main".into(),
                cutoff_chapter: Some("正文/14-还书.md".into()),
                captured_at: "2026-12-29T00:00:00Z".into(),
            },
            status: WorkflowRunStatus::Planned,
            checkpoint_seq: 0,
            created_at: "2026-12-29T00:00:00Z".into(),
            updated_at: "2026-12-29T00:00:00Z".into(),
        };
        create_workflow_run(&db, &work_a, &run).unwrap();

        let before = &run.goal_text;
        let now = &run.updated_at;
        assert!(revise_goal(&db, &other, &run_id, before, "新目标", now).is_err());
        revise_goal(&db, &work_a, &run_id, before, "新目标", now).unwrap();
        assert!(revise_goal(&db, &work_a, &run_id, before, "旧视图提交", now).is_err());
        let saved = get_workflow_run(&db, &work_a, &run_id).unwrap().unwrap();
        assert_eq!(saved.goal_revision.value(), 2);
        assert_eq!(saved.goal_text, "新目标");
        let prior: String = db
            .with_conn(|c| {
                Ok(c.query_row(
                    "SELECT goal_text FROM workflow_goal_history WHERE run_id=?1",
                    [run_id.as_str()],
                    |r| r.get(0),
                )?)
            })
            .unwrap();
        assert_eq!(&prior, before);
    }

    #[test]
    fn recovers_run_after_reopen_marks_unknown_attempts_and_deduplicates_events() {
        let tmp = tempfile::tempdir().unwrap();
        let db_path = tmp.path().join("project.db");
        let work_a = WorkId::parse("wrk_alpha").unwrap();
        let work_b = WorkId::parse("wrk_beta").unwrap();
        let inst_1 = WorkInstanceId::parse("wki_gen1").unwrap();
        let inst_2 = WorkInstanceId::parse("wki_gen2").unwrap();
        let run_id = WorkflowRunId::generate();
        let step_id = StepId::generate();
        let attempt_id = AttemptId::generate();

        {
            let db = WorkDb::open(&db_path).unwrap();

            let role = WorkRole {
                id: WorkRoleId::generate(),
                work_id: work_a.clone(),
                role_template_id: None,
                template_revision: None,
                parent_work_role_id: None,
                name: "主笔".into(),
                kind: RoleKind::Standard,
                responsibilities: "起草正文".into(),
                custom_prompt: String::new(),
                deliverable_spec: "候选正文".into(),
                handoff_summary: String::new(),
                status: EntityLifecycleStatus::Active,
                revision: Revision::INITIAL,
                created_at: "2026-12-29T00:00:00Z".into(),
                updated_at: "2026-12-29T00:00:00Z".into(),
            };
            // 跨作品创建岗位必须拒绝
            assert!(create_work_role(&db, &work_b, &role).is_err());
            create_work_role(&db, &work_a, &role).unwrap();

            let asg = Assignment {
                id: AssignmentId::generate(),
                work_id: work_a.clone(),
                work_role_id: role.id.clone(),
                assistant_id: AssistantId::parse("ast_qing").unwrap(),
                slot_key: "primary".into(),
                display_alias: None,
                custom_instructions: String::new(),
                status: EntityLifecycleStatus::Active,
                revision: Revision::INITIAL,
                started_at: "2026-12-29T00:00:00Z".into(),
                ended_at: None,
                updated_at: "2026-12-29T00:00:00Z".into(),
            };
            // 跨作品创建任职必须拒绝
            assert!(create_assignment(&db, &work_b, &asg).is_err());
            create_assignment(&db, &work_a, &asg).unwrap();

            let run = WorkflowRun {
                id: run_id.clone(),
                work_id: work_a.clone(),
                work_instance_id: inst_1.clone(),
                work_instance_generation: InstanceGeneration::INITIAL,
                workflow_definition_id: None,
                definition_revision: None,
                thread_id: None,
                goal_id: None,
                goal_revision: Revision::INITIAL,
                goal_text: "核对第十四章借书卡去向".into(),
                baseline: WorkflowBaseline {
                    work_id: work_a.clone(),
                    work_revision: Revision::INITIAL,
                    branch: "main".into(),
                    cutoff_chapter: Some("正文/14-还书.md".into()),
                    captured_at: "2026-12-29T00:00:00Z".into(),
                },
                status: WorkflowRunStatus::Draft,
                checkpoint_seq: 0,
                created_at: "2026-12-29T00:00:00Z".into(),
                updated_at: "2026-12-29T00:00:00Z".into(),
            };
            create_workflow_run(&db, &work_a, &run).unwrap();
            transition_workflow_run_status(
                &db,
                &work_a,
                &run_id,
                WorkflowRunStatus::Planned,
                "2026-12-29T00:00:01Z",
            )
            .unwrap();
            transition_workflow_run_status(
                &db,
                &work_a,
                &run_id,
                WorkflowRunStatus::Running,
                "2026-12-29T00:00:02Z",
            )
            .unwrap();

            let step = WorkflowStep {
                id: step_id.clone(),
                run_id: run_id.clone(),
                step_key: "check-card".into(),
                title: "核查借书卡".into(),
                work_role_id: Some(role.id.clone()),
                assignment_id: Some(asg.id.clone()),
                depends_on: vec![],
                status: StepStatus::Running,
                wait_reason: None,
                active_attempt_id: Some(attempt_id.clone()),
                accepted_artifact_id: None,
                revision: Revision::INITIAL,
                created_at: "2026-12-29T00:00:02Z".into(),
                updated_at: "2026-12-29T00:00:02Z".into(),
            };
            create_workflow_step(&db, &step).unwrap();

            let attempt = WorkflowAttempt {
                id: attempt_id.clone(),
                run_id: run_id.clone(),
                step_id: step_id.clone(),
                work_instance_generation: InstanceGeneration::INITIAL,
                attempt_number: 1,
                assistant_id: Some(asg.assistant_id.clone()),
                assignment_id: Some(asg.id.clone()),
                context_snapshot_id: None,
                prompt_assembly_id: None,
                tool_grant_id: None,
                status: AttemptStatus::Requesting,
                created_at: "2026-12-29T00:00:02Z".into(),
                updated_at: "2026-12-29T00:00:02Z".into(),
            };
            create_workflow_attempt(&db, &attempt).unwrap();

            // 相同幂等键重试不重复写入
            let idem = IdempotencyKey::staffing_need(&work_a, "primary", "need-1").unwrap();
            let event = HarnessEvent {
                event_id: EventId::generate(),
                event_type: "assignment.created".into(),
                causation_id: None,
                correlation_id: run_id.as_str().to_owned(),
                idempotency_key: idem,
                scope: ScopeRef::work(&work_a),
                revision: Revision::INITIAL,
                payload: serde_json::json!({"assignmentId": asg.id.as_str()}),
                created_at: "2026-12-29T00:00:01Z".into(),
            };
            let first = append_harness_event(
                &db,
                &work_a,
                Some(&inst_1),
                Some(&run_id),
                None,
                None,
                &event,
            )
            .unwrap();
            assert_eq!(first, EventAppendOutcome::Inserted(event.event_id.clone()));

            let retry = HarnessEvent {
                event_id: EventId::generate(),
                ..event.clone()
            };
            let second = append_harness_event(
                &db,
                &work_a,
                Some(&inst_1),
                Some(&run_id),
                None,
                None,
                &retry,
            )
            .unwrap();
            assert_eq!(second, EventAppendOutcome::Duplicate(event.event_id));
        }

        // 模拟关闭窗口后重新打开作品（新实例代次 inst_2）
        let reopened = WorkDb::open(&db_path).unwrap();
        let summary =
            reconcile_interrupted_runs(&reopened, &work_a, &inst_2, "2026-12-29T01:00:00Z")
                .unwrap();
        assert_eq!(summary.runs_marked_reconcile, 1);
        assert_eq!(summary.attempts_marked_unknown, 1);

        let recovered = get_workflow_run(&reopened, &work_a, &run_id)
            .unwrap()
            .unwrap();
        assert_eq!(recovered.status, WorkflowRunStatus::NeedsReconcile);
        assert!(
            get_workflow_run(&reopened, &work_b, &run_id)
                .unwrap()
                .is_none()
        );

        let steps = list_workflow_steps(&reopened, &run_id).unwrap();
        assert_eq!(steps.len(), 1);
        assert_eq!(steps[0].step_key, "check-card");

        // 确认尝试已进入 Unknown，而不是静默完成或重放
        let attempt_status: String = reopened
            .with_conn(|conn| {
                Ok(conn.query_row(
                    "SELECT status FROM workflow_attempts WHERE id = ?1",
                    [attempt_id.as_str()],
                    |r| r.get(0),
                )?)
            })
            .unwrap();
        assert_eq!(attempt_status, "unknown");
    }

    #[test]
    fn staff_role_idempotent_deduplicates_repeated_requests() {
        let db = WorkDb::open_in_memory().unwrap();
        let work = WorkId::parse("wrk_staff").unwrap();
        let ast = AssistantId::parse("ast_qing").unwrap();

        let first = staff_role_idempotent(
            &db,
            &work,
            IdempotentStaffInput {
                need_id: "writer-core",
                role_name: "主笔",
                role_kind: RoleKind::Standard,
                responsibilities: "起草正文",
                deliverable_spec: "候选正文",
                parent_work_role_id: None,
                assistant_id: &ast,
                slot_key: "main-draft",
                display_alias: None,
                now: "2026-12-29T00:00:00Z",
            },
        )
        .unwrap();
        assert!(!first.deduplicated);

        // 模拟重复点击/重试/重启后再次请求相同补位：必须去重，仅产生一份有效岗位与任职
        let second = staff_role_idempotent(
            &db,
            &work,
            IdempotentStaffInput {
                need_id: "writer-core",
                role_name: "主笔",
                role_kind: RoleKind::Standard,
                responsibilities: "起草正文",
                deliverable_spec: "候选正文",
                parent_work_role_id: None,
                assistant_id: &ast,
                slot_key: "main-draft",
                display_alias: None,
                now: "2026-12-29T00:00:05Z",
            },
        )
        .unwrap();
        assert!(second.deduplicated);
        assert_eq!(first.role.id, second.role.id);
        assert_eq!(first.assignment.id, second.assignment.id);
        assert_eq!(list_work_roles(&db, &work).unwrap().len(), 1);
        assert_eq!(list_assignments(&db, &work).unwrap().len(), 1);
        assert_eq!(list_harness_events(&db, &work, None, 20).unwrap().len(), 1);
    }
}
