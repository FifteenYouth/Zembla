//! Workflow 步骤依赖图防环、并发槽预算、三档审批策略与结果未知核对逻辑（纯逻辑，无 I/O）。

use crate::{
    Error, Result,
    harness::{
        capability::{ApprovalMode, CapabilityAction, CapabilitySet},
        ids::StepId,
        runtime::{StepStatus, WorkflowStep},
    },
};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

/// 自动模式下模型对单次操作的审查结论。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AutoReviewVerdict {
    /// 模型明确检查符合目标且安全。
    Approved,
    /// 模型认为存在风险或超出目标，需要作者单次决定。
    NeedsAuthor,
    /// 模型审批调用失败。
    Failed,
    /// 模型未给出可解析的有效审批结论。
    Invalid,
}

/// 审批判定结果。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ApprovalGateDecision {
    /// 无需再次弹窗，允许进入执行。
    Allow,
    /// 必须等待作者单次明确批准（严格模式，或自动模式未明确通过/失败/无效）。
    RequireAuthorApproval,
    /// 超出有效能力边界，直接拒绝（任何模式下均不可放行）。
    DenyOutOfScope,
}

/// 校验步骤依赖图：禁止引用不存在的步骤，禁止任何直接或间接环。
pub fn validate_step_dependencies(steps: &[WorkflowStep]) -> Result<()> {
    let mut deps_by_id: HashMap<&StepId, &[StepId]> = HashMap::with_capacity(steps.len());
    for step in steps {
        if deps_by_id.insert(&step.id, &step.depends_on).is_some() {
            return Err(Error::Validate(format!(
                "工作流中存在重复的步骤 ID：{}",
                step.id
            )));
        }
    }

    for step in steps {
        for dep in &step.depends_on {
            if !deps_by_id.contains_key(dep) {
                return Err(Error::Validate(format!(
                    "步骤 {} 依赖了不存在的步骤 {}",
                    step.id, dep
                )));
            }
        }
    }

    // 三色深度优先搜索检环：0 = 未访，1 = 访问中，2 = 已完成。
    let mut color: HashMap<&StepId, u8> = HashMap::with_capacity(steps.len());
    for step in steps {
        if color.get(&step.id).copied().unwrap_or(0) == 0 {
            dfs_check_cycle(&step.id, &deps_by_id, &mut color)?;
        }
    }
    Ok(())
}

fn dfs_check_cycle<'a>(
    node: &'a StepId,
    deps_by_id: &HashMap<&'a StepId, &'a [StepId]>,
    color: &mut HashMap<&'a StepId, u8>,
) -> Result<()> {
    color.insert(node, 1);
    if let Some(deps) = deps_by_id.get(node) {
        for dep in *deps {
            match color.get(dep).copied().unwrap_or(0) {
                1 => {
                    return Err(Error::Validate(format!(
                        "工作流步骤依赖存在环：{} -> {}",
                        node, dep
                    )));
                }
                0 => dfs_check_cycle(dep, deps_by_id, color)?,
                _ => {}
            }
        }
    }
    color.insert(node, 2);
    Ok(())
}

/// 统计当前真正占用模型执行槽的步骤数量。
///
/// 处于 `WaitingAuthor / WaitingApproval / WaitingTool / WaitingChild` 的步骤自动释放槽位，
/// 确保多层父任务等待子任务时不会耗尽并发池而死锁。
pub fn active_model_slots_used(steps: &[WorkflowStep]) -> usize {
    steps
        .iter()
        .filter(|step| step.status == StepStatus::Running && !step.status.releases_model_slot())
        .count()
}

/// 在给定并发上限下选出下一批可调度执行的步骤 ID。
///
/// 规则：
/// - `Pending` 步骤在所有依赖都已 `Completed` 时视作就绪；
/// - `Ready` 步骤在所有依赖都已 `Completed` 时直接可调度；
/// - 已占用槽位只计 `Running`（等待态不占槽），按列表顺序填充剩余可用槽位。
pub fn select_dispatchable_steps(
    steps: &[WorkflowStep],
    max_concurrent_slots: usize,
) -> Vec<StepId> {
    let used = active_model_slots_used(steps);
    let available = max_concurrent_slots.saturating_sub(used);
    if available == 0 {
        return Vec::new();
    }

    let completed: HashSet<&StepId> = steps
        .iter()
        .filter(|s| s.status == StepStatus::Completed)
        .map(|s| &s.id)
        .collect();

    let mut out = Vec::new();
    for step in steps {
        if out.len() >= available {
            break;
        }
        if !matches!(step.status, StepStatus::Pending | StepStatus::Ready) {
            continue;
        }
        if step.depends_on.iter().all(|dep| completed.contains(dep)) {
            out.push(step.id.clone());
        }
    }
    out
}

/// 严格按 `AGENTS.md` 规则 3 与架构基线 §6 判定三档审批门槛。
///
/// - 首先检查 `effective` 九层交集是否允许该动作；越界一律 `DenyOutOfScope`。
/// - `Strict`：必须由作者明确批准（`author_approved == true` 才放行）。
/// - `Auto`：仅当作者已单次批准，或 `auto_verdict == Some(AutoReviewVerdict::Approved)` 时放行；
///   未明确通过、失败或无效一律回落为 `RequireAuthorApproval`。
/// - `Full`：授权交集内免审批直接放行。
pub fn evaluate_approval_gate(
    effective: &CapabilitySet,
    required_action: CapabilityAction,
    mode: ApprovalMode,
    author_approved: bool,
    auto_verdict: Option<AutoReviewVerdict>,
) -> ApprovalGateDecision {
    if !effective.contains(required_action) {
        return ApprovalGateDecision::DenyOutOfScope;
    }

    match mode {
        ApprovalMode::Strict => {
            if author_approved {
                ApprovalGateDecision::Allow
            } else {
                ApprovalGateDecision::RequireAuthorApproval
            }
        }
        ApprovalMode::Auto => {
            if author_approved || matches!(auto_verdict, Some(AutoReviewVerdict::Approved)) {
                ApprovalGateDecision::Allow
            } else {
                ApprovalGateDecision::RequireAuthorApproval
            }
        }
        ApprovalMode::Full => ApprovalGateDecision::Allow,
    }
}

/// 崩溃或超时后，对“结果未知”的磁盘变更做确定性核对后的结论。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ChangeSetReconcileVerdict {
    /// 磁盘实际哈希已等于预期写后哈希：写入此前已落盘，直接补记为 `Applied`，绝不重放。
    AlreadyAppliedOnDisk,
    /// 磁盘实际哈希仍等于 `base_hash`：此前未写盘，退回待核对/待确认，不自动重放。
    NotAppliedYet,
    /// 磁盘内容已变成其他第三版本（如作者手写改稿）：标记为 `Stale`，禁止覆盖。
    StaleExternalModification,
}

/// 根据 `base_hash`、预期写入后的内容哈希与磁盘当前真实哈希，判断结果未知变更的真实状态。
pub fn reconcile_change_set_against_disk(
    base_hash: &str,
    expected_after_hash: &str,
    current_disk_hash: &str,
) -> ChangeSetReconcileVerdict {
    if current_disk_hash == expected_after_hash {
        ChangeSetReconcileVerdict::AlreadyAppliedOnDisk
    } else if current_disk_hash == base_hash {
        ChangeSetReconcileVerdict::NotAppliedYet
    } else {
        ChangeSetReconcileVerdict::StaleExternalModification
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::harness::ids::{Revision, WorkflowRunId};

    fn make_step(id: &str, status: StepStatus, deps: &[&str]) -> WorkflowStep {
        WorkflowStep {
            id: StepId::parse(id).unwrap(),
            run_id: WorkflowRunId::parse("run_1").unwrap(),
            step_key: id.into(),
            title: id.into(),
            work_role_id: None,
            assignment_id: None,
            depends_on: deps.iter().map(|d| StepId::parse(*d).unwrap()).collect(),
            status,
            wait_reason: None,
            active_attempt_id: None,
            accepted_artifact_id: None,
            revision: Revision::INITIAL,
            created_at: "2026-12-29T00:00:00Z".into(),
            updated_at: "2026-12-29T00:00:00Z".into(),
        }
    }

    #[test]
    fn rejects_cyclic_and_missing_step_dependencies() {
        let a = make_step("stp_a", StepStatus::Pending, &["stp_b"]);
        let b = make_step("stp_b", StepStatus::Pending, &["stp_a"]);
        assert!(validate_step_dependencies(&[a, b]).is_err());

        let dangling = make_step("stp_c", StepStatus::Pending, &["stp_missing"]);
        assert!(validate_step_dependencies(&[dangling]).is_err());

        let root = make_step("stp_root", StepStatus::Completed, &[]);
        let child = make_step("stp_child", StepStatus::Pending, &["stp_root"]);
        assert!(validate_step_dependencies(&[root, child]).is_ok());
    }

    #[test]
    fn waiting_parent_steps_release_model_slots_to_prevent_deadlock() {
        // 3 个父步骤都在等待子步骤，并发池上限为 3；子步骤必须仍能拿到全部 3 个槽位。
        let steps = vec![
            make_step("stp_p1", StepStatus::WaitingChild, &[]),
            make_step("stp_p2", StepStatus::WaitingChild, &[]),
            make_step("stp_p3", StepStatus::WaitingAuthor, &[]),
            make_step("stp_c1", StepStatus::Ready, &[]),
            make_step("stp_c2", StepStatus::Pending, &[]),
            make_step("stp_c3", StepStatus::Ready, &[]),
        ];
        assert_eq!(active_model_slots_used(&steps), 0);
        let ready = select_dispatchable_steps(&steps, 3);
        assert_eq!(ready.len(), 3);
        assert_eq!(ready[0].as_str(), "stp_c1");
        assert_eq!(ready[1].as_str(), "stp_c2");
        assert_eq!(ready[2].as_str(), "stp_c3");
    }

    #[test]
    fn enforces_strict_auto_and_full_approval_gates_within_capability_bounds() {
        let can_write =
            CapabilitySet::from_actions([CapabilityAction::Read, CapabilityAction::Write]);
        let read_only = CapabilitySet::from_actions([CapabilityAction::Read]);

        // 任何模式越界都必须拒绝
        assert_eq!(
            evaluate_approval_gate(
                &read_only,
                CapabilityAction::Write,
                ApprovalMode::Full,
                true,
                Some(AutoReviewVerdict::Approved)
            ),
            ApprovalGateDecision::DenyOutOfScope
        );

        // 严格模式必须由作者批准
        assert_eq!(
            evaluate_approval_gate(
                &can_write,
                CapabilityAction::Write,
                ApprovalMode::Strict,
                false,
                Some(AutoReviewVerdict::Approved)
            ),
            ApprovalGateDecision::RequireAuthorApproval
        );
        assert_eq!(
            evaluate_approval_gate(
                &can_write,
                CapabilityAction::Write,
                ApprovalMode::Strict,
                true,
                None
            ),
            ApprovalGateDecision::Allow
        );

        // 自动模式：仅明确通过才放行，失败/无效/未通过均回落给作者
        assert_eq!(
            evaluate_approval_gate(
                &can_write,
                CapabilityAction::Write,
                ApprovalMode::Auto,
                false,
                Some(AutoReviewVerdict::Approved)
            ),
            ApprovalGateDecision::Allow
        );
        for fallback in [
            None,
            Some(AutoReviewVerdict::NeedsAuthor),
            Some(AutoReviewVerdict::Failed),
            Some(AutoReviewVerdict::Invalid),
        ] {
            assert_eq!(
                evaluate_approval_gate(
                    &can_write,
                    CapabilityAction::Write,
                    ApprovalMode::Auto,
                    false,
                    fallback
                ),
                ApprovalGateDecision::RequireAuthorApproval
            );
        }

        // 完全模式在授权交集内免审批
        assert_eq!(
            evaluate_approval_gate(
                &can_write,
                CapabilityAction::Write,
                ApprovalMode::Full,
                false,
                None
            ),
            ApprovalGateDecision::Allow
        );
    }

    #[test]
    fn reconciles_unknown_disk_writes_without_replaying_or_overwriting() {
        assert_eq!(
            reconcile_change_set_against_disk("h_before", "h_after", "h_after"),
            ChangeSetReconcileVerdict::AlreadyAppliedOnDisk
        );
        assert_eq!(
            reconcile_change_set_against_disk("h_before", "h_after", "h_before"),
            ChangeSetReconcileVerdict::NotAppliedYet
        );
        assert_eq!(
            reconcile_change_set_against_disk("h_before", "h_after", "h_author_edited"),
            ChangeSetReconcileVerdict::StaleExternalModification
        );
    }
}
