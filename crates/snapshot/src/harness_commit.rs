//! 阶段 1 安全提交闭环：九层能力交集 + 三档审批 + 写前快照 + `base_hash` + `atomic_write` + 崩溃结果核对。

use crate::{Error, Result, SnapshotSource, create_snapshot};
use zembla_core::{
    harness::{
        capability::{
            ApprovalMode, CapabilityAction, CapabilityResolutionInput, MaterialVisibility,
            resolve_effective_capabilities,
        },
        identity::ScopeRef,
        ids::{
            ApprovalDecisionId, ChangeSetId, EventId, IdempotencyKey, InstanceGeneration, Revision,
            WorkId, WorkInstanceId,
        },
        runtime::{
            ApprovalOutcome, AttemptStatus, ChangeSetStatus, HarnessEvent, WorkflowRunStatus,
        },
        scheduler::{
            ApprovalGateDecision, AutoReviewVerdict, ChangeSetReconcileVerdict,
            evaluate_approval_gate, reconcile_change_set_against_disk,
        },
    },
    path::WorkPath,
    work::Manifest,
};
use zembla_storage::{
    agent,
    db::WorkDb,
    encoding::detect_text,
    file_io::{reconstruct_bytes, save_file},
    harness_store::{
        append_harness_event, get_approval, get_attempt, get_change_set_with_payload,
        get_workflow_run, update_change_set_status,
    },
    snapshots::latest_snapshot,
    work_fs::WorkRoot,
};

/// 变更集提交结果。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum HarnessCommitOutcome {
    /// 首次成功落盘（已校验 `base_hash`、已建写前快照并经 `atomic_write` 写入）。
    Applied {
        path: String,
        new_hash: String,
        snapshot_id: Option<String>,
    },
    /// 该 `ChangeSet` 此前已落盘，幂等返回既有回执，绝不重复写入或建快照。
    AlreadyApplied {
        path: String,
        snapshot_id: Option<String>,
    },
}

/// 提交变更集所需的完整上下文（全部由宿主传入，不信任模型自报）。
pub struct HarnessCommitContext<'a> {
    pub root: &'a WorkRoot,
    pub db: &'a WorkDb,
    pub manifest: &'a Manifest,
    pub expected_work_id: &'a WorkId,
    pub expected_instance_id: &'a WorkInstanceId,
    pub expected_generation: InstanceGeneration,
    pub change_set_id: &'a ChangeSetId,
    pub capability_input: &'a CapabilityResolutionInput,
    pub visibility: &'a MaterialVisibility,
    pub approval_mode: ApprovalMode,
    pub approval_decision_id: Option<&'a ApprovalDecisionId>,
    pub auto_verdict: Option<AutoReviewVerdict>,
    pub committed_at: &'a str,
}

/// 严格按架构基线 §6 & §10 与 `AGENTS.md` 数据安全红线提交一条 `ChangeSet`。
pub fn commit_change_set(ctx: HarnessCommitContext<'_>) -> Result<HarnessCommitOutcome> {
    let Some((cs, payload)) =
        get_change_set_with_payload(ctx.db, ctx.expected_work_id, ctx.change_set_id)?
    else {
        return Err(Error::NotFound("变更集不存在或不属于当前作品。".into()));
    };

    // 1. 幂等短路：已经 Applied 直接返回回执，绝不二次写入或二次建快照。
    if cs.status == ChangeSetStatus::Applied {
        return Ok(HarnessCommitOutcome::AlreadyApplied {
            path: cs.target_path,
            snapshot_id: cs.snapshot_id,
        });
    }
    if cs.status == ChangeSetStatus::Reconciling {
        return Err(Error::Storage(zembla_storage::Error::Conflict(
            "该变更集处于结果未知核对状态，必须先执行核对，禁止盲目重放。".into(),
        )));
    }
    if matches!(
        cs.status,
        ChangeSetStatus::Rejected | ChangeSetStatus::Stale
    ) {
        return Err(Error::Storage(zembla_storage::Error::Conflict(
            "变更集已过期或已被拒绝，不能提交。".into(),
        )));
    }

    // 2. 校验作品实例、代次、运行状态与尝试有效性。
    if &cs.work_instance_id != ctx.expected_instance_id
        || cs.work_instance_generation != ctx.expected_generation
    {
        return Err(Error::Storage(zembla_storage::Error::InvalidPath(
            "变更集属于旧的作品打开实例或代次，请重新核对后再提交。".into(),
        )));
    }
    let Some(run) = get_workflow_run(ctx.db, ctx.expected_work_id, &cs.run_id)? else {
        return Err(Error::NotFound("变更集关联的工作流运行不存在。".into()));
    };
    if &run.work_instance_id != ctx.expected_instance_id
        || run.work_instance_generation != ctx.expected_generation
    {
        return Err(Error::Storage(zembla_storage::Error::InvalidPath(
            "工作流运行实例代次已变化，拒绝提交旧变更集。".into(),
        )));
    }
    if !matches!(
        run.status,
        WorkflowRunStatus::Running | WorkflowRunStatus::Reviewing
    ) {
        return Err(Error::Storage(zembla_storage::Error::Conflict(format!(
            "当前工作流处于 {} 状态，不允许提交变更。",
            run.status.as_str()
        ))));
    }

    let Some(attempt) = get_attempt(ctx.db, ctx.expected_work_id, &cs.attempt_id)? else {
        return Err(Error::NotFound("变更集关联的尝试记录不存在。".into()));
    };
    if attempt.run_id != cs.run_id
        || attempt.step_id != cs.step_id
        || attempt.work_instance_generation != ctx.expected_generation
    {
        return Err(Error::Storage(zembla_storage::Error::Conflict(
            "尝试与变更集所属运行、步骤或实例代次不一致，拒绝提交。".into(),
        )));
    }
    if matches!(
        attempt.status,
        AttemptStatus::Expired
            | AttemptStatus::Interrupted
            | AttemptStatus::Rejected
            | AttemptStatus::Unknown
    ) {
        return Err(Error::Storage(zembla_storage::Error::Conflict(format!(
            "尝试已处于 {} 状态，过期尝试不能提交文稿变更。",
            attempt.status.as_str()
        ))));
    }

    // 3. 校验九层有效能力交集与材料可见范围。
    let effective = resolve_effective_capabilities(ctx.capability_input);
    if !ctx
        .visibility
        .allows_path(ctx.expected_work_id, &cs.target_path)
    {
        return Err(Error::Storage(zembla_storage::Error::InvalidPath(
            "目标文件不在本次允许的材料范围内。".into(),
        )));
    }

    // 4. 校验审批记录是否精确绑定本次作品、实例、步骤、尝试和 base_hash。
    let author_approved = match ctx.approval_decision_id {
        Some(decision_id) => {
            let Some(decision) = get_approval(ctx.db, ctx.expected_work_id, decision_id)? else {
                return Err(Error::NotFound(
                    "指定的审批记录不存在或不属于当前作品。".into(),
                ));
            };
            decision.outcome == ApprovalOutcome::Approved
                && decision.work_id == *ctx.expected_work_id
                && decision.work_instance_id == *ctx.expected_instance_id
                && decision.work_instance_generation == ctx.expected_generation
                && decision.run_id == cs.run_id
                && decision.step_id == cs.step_id
                && decision.attempt_id == cs.attempt_id
                && decision.target_revision == cs.base_hash
        }
        None => false,
    };

    match evaluate_approval_gate(
        &effective,
        CapabilityAction::Write,
        ctx.approval_mode,
        author_approved,
        ctx.auto_verdict,
    ) {
        ApprovalGateDecision::Allow => {}
        ApprovalGateDecision::RequireAuthorApproval => {
            return Err(Error::Storage(zembla_storage::Error::Conflict(
                "当前操作缺少有效的作者单次审批，拒绝写入。".into(),
            )));
        }
        ApprovalGateDecision::DenyOutOfScope => {
            return Err(Error::Storage(zembla_storage::Error::InvalidPath(
                "当前步骤不具备写入能力授权，拒绝提交。".into(),
            )));
        }
    }

    // 5. 提取待写入正文并校验磁盘当前 base_hash；若不一致立即标 Stale 绝不盲目覆盖。
    let next_content = payload
        .get("next_content")
        .and_then(|v| v.as_str())
        .ok_or_else(|| Error::Corrupt("变更集缺少有效的 next_content 正文载荷。".into()))?;

    let target_wp = WorkPath::new(&cs.target_path).map_err(zembla_storage::Error::from)?;
    let disk_bytes = ctx.root.read(&target_wp)?;
    let disk_hash = blake3::hash(&disk_bytes).to_hex().to_string();
    if disk_hash != cs.base_hash {
        update_change_set_status(
            ctx.db,
            ctx.expected_work_id,
            &cs.id,
            ChangeSetStatus::Stale,
            None,
            ctx.committed_at,
        )?;
        return Err(Error::Storage(zembla_storage::Error::Conflict(
            "文件在提交前已被修改，基准哈希不匹配，变更集已标记为过期。".into(),
        )));
    }

    // 6. 写前快照（BLAKE3 + zstd 去重）。
    let file_id = agent::document_id(ctx.root, ctx.db, ctx.manifest, &target_wp)?;
    let label = format!("harness:{}", cs.id.as_str());
    let snap = create_snapshot(
        ctx.db,
        &file_id,
        &disk_bytes,
        SnapshotSource::Agent,
        Some(&label),
        Some(&cs.base_hash),
    )?;
    let snapshot_id = match snap {
        Some(record) => Some(record.id),
        None => latest_snapshot(ctx.db, &file_id)?.map(|r| r.id),
    };

    // 7. 通过受保护的 `save_file`（内部走 WorkRoot::write -> atomic_write）原子落盘。
    let outcome = save_file(
        ctx.root,
        ctx.db,
        ctx.manifest,
        &target_wp,
        next_content,
        &cs.base_hash,
    )?;

    // 8. 标记 ChangeSet 为 Applied 并记录幂等审计事件。
    update_change_set_status(
        ctx.db,
        ctx.expected_work_id,
        &cs.id,
        ChangeSetStatus::Applied,
        snapshot_id.as_deref(),
        ctx.committed_at,
    )?;

    let evt_key = IdempotencyKey::parse(format!("commit:applied:{}", cs.id.as_str()))
        .map_err(zembla_storage::Error::from)?;
    let event = HarnessEvent {
        event_id: EventId::generate(),
        event_type: "change_set.applied".into(),
        causation_id: None,
        correlation_id: cs.run_id.as_str().to_owned(),
        idempotency_key: evt_key,
        scope: ScopeRef::work(ctx.expected_work_id),
        revision: Revision::INITIAL,
        payload: serde_json::json!({
            "changeSetId": cs.id.as_str(),
            "path": cs.target_path,
            "newHash": outcome.new_hash,
            "snapshotId": snapshot_id,
        }),
        created_at: ctx.committed_at.to_owned(),
    };
    append_harness_event(
        ctx.db,
        ctx.expected_work_id,
        Some(ctx.expected_instance_id),
        Some(&cs.run_id),
        Some(&cs.step_id),
        Some(&cs.attempt_id),
        &event,
    )?;

    Ok(HarnessCommitOutcome::Applied {
        path: outcome.path.as_str().to_owned(),
        new_hash: outcome.new_hash,
        snapshot_id,
    })
}

/// 对崩溃/结果未知的 `ChangeSet` 进行磁盘真实状态核对，绝不自动重放写入。
pub fn reconcile_change_set(
    root: &WorkRoot,
    db: &WorkDb,
    expected_work_id: &WorkId,
    change_set_id: &ChangeSetId,
    reconciled_at: &str,
) -> Result<ChangeSetReconcileVerdict> {
    let Some((cs, payload)) = get_change_set_with_payload(db, expected_work_id, change_set_id)?
    else {
        return Err(Error::NotFound("变更集不存在或不属于当前作品。".into()));
    };
    let target_wp = WorkPath::new(&cs.target_path).map_err(zembla_storage::Error::from)?;
    let disk_bytes = root.read(&target_wp)?;
    let current_disk_hash = blake3::hash(&disk_bytes).to_hex().to_string();

    let verdict = if let Some(next_content) = payload.get("next_content").and_then(|v| v.as_str()) {
        let detected = detect_text(&disk_bytes);
        let expected_bytes =
            reconstruct_bytes(next_content, detected.has_bom, detected.line_ending);
        let expected_after_hash = blake3::hash(&expected_bytes).to_hex().to_string();
        reconcile_change_set_against_disk(&cs.base_hash, &expected_after_hash, &current_disk_hash)
    } else if let Some(expected_after_hash) = payload
        .get("expected_after_hash")
        .and_then(|v| v.as_str())
        .filter(|s| !s.trim().is_empty())
    {
        reconcile_change_set_against_disk(&cs.base_hash, expected_after_hash, &current_disk_hash)
    } else if current_disk_hash != cs.base_hash {
        ChangeSetReconcileVerdict::StaleExternalModification
    } else if payload.get("change_id").and_then(|v| v.as_str()).is_some() {
        ChangeSetReconcileVerdict::NotAppliedYet
    } else {
        return Err(Error::Corrupt(
            "变更集缺少 next_content 或 expected_after_hash 载荷，无法核对。".into(),
        ));
    };

    let next_status = match verdict {
        ChangeSetReconcileVerdict::AlreadyAppliedOnDisk => ChangeSetStatus::Applied,
        ChangeSetReconcileVerdict::NotAppliedYet => ChangeSetStatus::Proposed,
        ChangeSetReconcileVerdict::StaleExternalModification => ChangeSetStatus::Stale,
    };
    update_change_set_status(
        db,
        expected_work_id,
        &cs.id,
        next_status,
        None,
        reconciled_at,
    )?;

    Ok(verdict)
}
