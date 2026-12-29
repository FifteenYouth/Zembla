//! 两层 Runtime（Workflow Runtime / Agent Runtime）状态机、目标、检查点与事件契约。

use crate::{
    Error, Result,
    harness::{
        capability::ApprovalMode,
        identity::ScopeRef,
        ids::{
            ApprovalDecisionId, ArtifactId, AssignmentId, AssistantId, AttemptId, CapabilityId,
            ChangeSetId, ContextSnapshotId, EventId, EvidenceId, GoalId, IdempotencyKey,
            InstanceGeneration, OperationId, PromptAssemblyId, Revision, StepId, ThreadId,
            ToolGrantId, WorkId, WorkInstanceId, WorkRoleId, WorkflowDefinitionId, WorkflowRunId,
        },
    },
};
use serde::{Deserialize, Serialize};
use serde_json::Value;

/// WorkflowRun 生命周期状态（与 `architecture-review.md` §10 对齐）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WorkflowRunStatus {
    Draft,
    Planned,
    Running,
    Waiting,
    Reviewing,
    Completed,
    Paused,
    Cancelled,
    Failed,
    NeedsReconcile,
}

impl WorkflowRunStatus {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Draft => "draft",
            Self::Planned => "planned",
            Self::Running => "running",
            Self::Waiting => "waiting",
            Self::Reviewing => "reviewing",
            Self::Completed => "completed",
            Self::Paused => "paused",
            Self::Cancelled => "cancelled",
            Self::Failed => "failed",
            Self::NeedsReconcile => "needs_reconcile",
        }
    }

    pub fn parse(raw: &str) -> Result<Self> {
        match raw {
            "draft" => Ok(Self::Draft),
            "planned" => Ok(Self::Planned),
            "running" => Ok(Self::Running),
            "waiting" => Ok(Self::Waiting),
            "reviewing" => Ok(Self::Reviewing),
            "completed" => Ok(Self::Completed),
            "paused" => Ok(Self::Paused),
            "cancelled" => Ok(Self::Cancelled),
            "failed" => Ok(Self::Failed),
            "needs_reconcile" => Ok(Self::NeedsReconcile),
            _ => Err(Error::Validate(format!("未知的工作流运行状态：{raw}"))),
        }
    }

    pub const fn is_terminal(self) -> bool {
        matches!(self, Self::Completed | Self::Cancelled | Self::Failed)
    }

    pub const fn can_transition_to(self, next: Self) -> bool {
        if matches!(
            (self, next),
            (Self::Draft, Self::Draft)
                | (Self::Planned, Self::Planned)
                | (Self::Running, Self::Running)
                | (Self::Waiting, Self::Waiting)
                | (Self::Reviewing, Self::Reviewing)
                | (Self::Paused, Self::Paused)
                | (Self::NeedsReconcile, Self::NeedsReconcile)
        ) {
            return true;
        }
        match self {
            Self::Draft => matches!(next, Self::Planned | Self::Cancelled | Self::Failed),
            Self::Planned => matches!(
                next,
                Self::Running | Self::Waiting | Self::Paused | Self::Cancelled | Self::Failed
            ),
            Self::Running => matches!(
                next,
                Self::Waiting
                    | Self::Reviewing
                    | Self::Completed
                    | Self::Paused
                    | Self::Cancelled
                    | Self::Failed
                    | Self::NeedsReconcile
            ),
            Self::Waiting => matches!(
                next,
                Self::Running
                    | Self::Reviewing
                    | Self::Paused
                    | Self::Cancelled
                    | Self::Failed
                    | Self::NeedsReconcile
            ),
            Self::Reviewing => matches!(
                next,
                Self::Running
                    | Self::Waiting
                    | Self::Completed
                    | Self::Paused
                    | Self::Cancelled
                    | Self::Failed
                    | Self::NeedsReconcile
            ),
            Self::Paused => matches!(
                next,
                Self::Planned
                    | Self::Running
                    | Self::Waiting
                    | Self::Cancelled
                    | Self::NeedsReconcile
            ),
            Self::NeedsReconcile => matches!(
                next,
                Self::Paused | Self::Running | Self::Waiting | Self::Cancelled | Self::Failed
            ),
            Self::Completed | Self::Cancelled | Self::Failed => false,
        }
    }

    pub fn transition(self, next: Self) -> Result<Self> {
        if !self.can_transition_to(next) {
            return Err(Error::Validate(format!(
                "不允许将工作流状态从 {} 转为 {}",
                self.as_str(),
                next.as_str()
            )));
        }
        Ok(next)
    }
}

/// Step 生命周期状态（等待状态均须释放模型并发槽）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum StepStatus {
    Pending,
    Ready,
    Running,
    WaitingAuthor,
    WaitingApproval,
    WaitingTool,
    WaitingChild,
    AwaitingReview,
    Completed,
    Superseded,
    Cancelled,
    Failed,
}

impl StepStatus {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Pending => "pending",
            Self::Ready => "ready",
            Self::Running => "running",
            Self::WaitingAuthor => "waiting_author",
            Self::WaitingApproval => "waiting_approval",
            Self::WaitingTool => "waiting_tool",
            Self::WaitingChild => "waiting_child",
            Self::AwaitingReview => "awaiting_review",
            Self::Completed => "completed",
            Self::Superseded => "superseded",
            Self::Cancelled => "cancelled",
            Self::Failed => "failed",
        }
    }

    pub fn parse(raw: &str) -> Result<Self> {
        match raw {
            "pending" => Ok(Self::Pending),
            "ready" => Ok(Self::Ready),
            "running" => Ok(Self::Running),
            "waiting_author" => Ok(Self::WaitingAuthor),
            "waiting_approval" => Ok(Self::WaitingApproval),
            "waiting_tool" => Ok(Self::WaitingTool),
            "waiting_child" => Ok(Self::WaitingChild),
            "awaiting_review" => Ok(Self::AwaitingReview),
            "completed" => Ok(Self::Completed),
            "superseded" => Ok(Self::Superseded),
            "cancelled" => Ok(Self::Cancelled),
            "failed" => Ok(Self::Failed),
            _ => Err(Error::Validate(format!("未知的步骤状态：{raw}"))),
        }
    }

    /// 处于等待态的步骤必须释放模型并发槽，防止多层父等子死锁。
    pub const fn releases_model_slot(self) -> bool {
        matches!(
            self,
            Self::WaitingAuthor | Self::WaitingApproval | Self::WaitingTool | Self::WaitingChild
        )
    }

    pub const fn can_transition_to(self, next: Self) -> bool {
        if matches!(
            (self, next),
            (Self::Pending, Self::Pending)
                | (Self::Ready, Self::Ready)
                | (Self::Running, Self::Running)
                | (Self::WaitingAuthor, Self::WaitingAuthor)
                | (Self::WaitingApproval, Self::WaitingApproval)
                | (Self::WaitingTool, Self::WaitingTool)
                | (Self::WaitingChild, Self::WaitingChild)
                | (Self::AwaitingReview, Self::AwaitingReview)
        ) {
            return true;
        }
        match self {
            Self::Pending => matches!(
                next,
                Self::Ready | Self::Superseded | Self::Cancelled | Self::Failed
            ),
            Self::Ready => matches!(
                next,
                Self::Running | Self::Superseded | Self::Cancelled | Self::Failed
            ),
            Self::Running => matches!(
                next,
                Self::WaitingAuthor
                    | Self::WaitingApproval
                    | Self::WaitingTool
                    | Self::WaitingChild
                    | Self::AwaitingReview
                    | Self::Completed
                    | Self::Superseded
                    | Self::Cancelled
                    | Self::Failed
            ),
            Self::WaitingAuthor
            | Self::WaitingApproval
            | Self::WaitingTool
            | Self::WaitingChild => matches!(
                next,
                Self::Ready
                    | Self::Running
                    | Self::AwaitingReview
                    | Self::Superseded
                    | Self::Cancelled
                    | Self::Failed
            ),
            Self::AwaitingReview => matches!(
                next,
                Self::Ready
                    | Self::Running
                    | Self::Completed
                    | Self::Superseded
                    | Self::Cancelled
                    | Self::Failed
            ),
            Self::Completed | Self::Superseded | Self::Cancelled | Self::Failed => false,
        }
    }

    pub fn transition(self, next: Self) -> Result<Self> {
        if !self.can_transition_to(next) {
            return Err(Error::Validate(format!(
                "不允许将步骤状态从 {} 转为 {}",
                self.as_str(),
                next.as_str()
            )));
        }
        Ok(next)
    }
}

/// Attempt 生命周期状态（单次模型或本地执行窗口）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AttemptStatus {
    Created,
    Requesting,
    ToolWait,
    AuthorWait,
    ChildWait,
    Delivering,
    Accepted,
    Rejected,
    Expired,
    Interrupted,
    Unknown,
}

impl AttemptStatus {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Created => "created",
            Self::Requesting => "requesting",
            Self::ToolWait => "tool_wait",
            Self::AuthorWait => "author_wait",
            Self::ChildWait => "child_wait",
            Self::Delivering => "delivering",
            Self::Accepted => "accepted",
            Self::Rejected => "rejected",
            Self::Expired => "expired",
            Self::Interrupted => "interrupted",
            Self::Unknown => "unknown",
        }
    }

    pub fn parse(raw: &str) -> Result<Self> {
        match raw {
            "created" => Ok(Self::Created),
            "requesting" => Ok(Self::Requesting),
            "tool_wait" => Ok(Self::ToolWait),
            "author_wait" => Ok(Self::AuthorWait),
            "child_wait" => Ok(Self::ChildWait),
            "delivering" => Ok(Self::Delivering),
            "accepted" => Ok(Self::Accepted),
            "rejected" => Ok(Self::Rejected),
            "expired" => Ok(Self::Expired),
            "interrupted" => Ok(Self::Interrupted),
            "unknown" => Ok(Self::Unknown),
            _ => Err(Error::Validate(format!("未知的尝试状态：{raw}"))),
        }
    }

    pub const fn can_transition_to(self, next: Self) -> bool {
        match self {
            Self::Created => matches!(
                next,
                Self::Requesting | Self::Delivering | Self::Expired | Self::Interrupted
            ),
            Self::Requesting => matches!(
                next,
                Self::ToolWait
                    | Self::AuthorWait
                    | Self::ChildWait
                    | Self::Delivering
                    | Self::Rejected
                    | Self::Expired
                    | Self::Interrupted
                    | Self::Unknown
            ),
            Self::ToolWait | Self::AuthorWait | Self::ChildWait => matches!(
                next,
                Self::Requesting
                    | Self::Delivering
                    | Self::Rejected
                    | Self::Expired
                    | Self::Interrupted
                    | Self::Unknown
            ),
            Self::Delivering => matches!(
                next,
                Self::Accepted | Self::Rejected | Self::Expired | Self::Interrupted | Self::Unknown
            ),
            // Unknown 不可直接跳到 Accepted；须先经宿主核对再落为 Rejected/Expired/Interrupted，或由新尝试接续。
            Self::Unknown => matches!(next, Self::Rejected | Self::Expired | Self::Interrupted),
            Self::Accepted | Self::Rejected | Self::Expired | Self::Interrupted => false,
        }
    }

    pub fn transition(self, next: Self) -> Result<Self> {
        if !self.can_transition_to(next) {
            return Err(Error::Validate(format!(
                "不允许将尝试状态从 {} 转为 {}",
                self.as_str(),
                next.as_str()
            )));
        }
        Ok(next)
    }
}

/// 不可被执行者自行降低门槛的目标版本。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct GoalRevision {
    pub goal_id: GoalId,
    pub revision: Revision,
    pub original_prompt: String,
    pub acceptance_criteria: Vec<String>,
    pub constraints: Vec<String>,
    pub created_at: String,
}

/// 同一组步骤共享的作品基线与披露边界（仅存版本与范围，不复制整书正文）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WorkflowBaseline {
    pub work_id: WorkId,
    pub work_revision: Revision,
    pub branch: String,
    pub cutoff_chapter: Option<String>,
    pub captured_at: String,
}

/// 等待状态的显式原因与恢复所需标识。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum WaitReason {
    AuthorDecision {
        question_id: String,
        summary: String,
    },
    Approval {
        decision_id: ApprovalDecisionId,
        operation_id: OperationId,
    },
    ToolExecution {
        operation_id: OperationId,
        capability_id: CapabilityId,
    },
    ChildSteps {
        step_ids: Vec<StepId>,
    },
    ReconcileRequired {
        reason: String,
    },
}

/// 工作流运行实例。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WorkflowRun {
    pub id: WorkflowRunId,
    pub work_id: WorkId,
    pub work_instance_id: WorkInstanceId,
    pub work_instance_generation: InstanceGeneration,
    pub workflow_definition_id: Option<WorkflowDefinitionId>,
    pub definition_revision: Option<Revision>,
    pub thread_id: Option<ThreadId>,
    pub goal_id: Option<GoalId>,
    pub goal_revision: Revision,
    pub goal_text: String,
    pub baseline: WorkflowBaseline,
    pub status: WorkflowRunStatus,
    pub checkpoint_seq: u64,
    pub created_at: String,
    pub updated_at: String,
}

/// 工作流中的单个可等待、可验收步骤。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WorkflowStep {
    pub id: StepId,
    pub run_id: WorkflowRunId,
    pub step_key: String,
    pub title: String,
    pub work_role_id: Option<WorkRoleId>,
    pub assignment_id: Option<AssignmentId>,
    pub depends_on: Vec<StepId>,
    pub status: StepStatus,
    pub wait_reason: Option<WaitReason>,
    pub active_attempt_id: Option<AttemptId>,
    pub accepted_artifact_id: Option<ArtifactId>,
    pub revision: Revision,
    pub created_at: String,
    pub updated_at: String,
}

/// 步骤的单次执行尝试。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WorkflowAttempt {
    pub id: AttemptId,
    pub run_id: WorkflowRunId,
    pub step_id: StepId,
    pub work_instance_generation: InstanceGeneration,
    pub attempt_number: u32,
    pub assistant_id: Option<AssistantId>,
    pub assignment_id: Option<AssignmentId>,
    pub context_snapshot_id: Option<ContextSnapshotId>,
    pub prompt_assembly_id: Option<PromptAssemblyId>,
    pub tool_grant_id: Option<ToolGrantId>,
    pub status: AttemptStatus,
    pub created_at: String,
    pub updated_at: String,
}

/// 带版本与出处的结构化交付物。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Artifact {
    pub id: ArtifactId,
    pub work_id: WorkId,
    pub run_id: WorkflowRunId,
    pub step_id: StepId,
    pub attempt_id: AttemptId,
    pub kind: String,
    pub title: String,
    pub source_version: Revision,
    pub content: Value,
    pub evidence_ids: Vec<EvidenceId>,
    pub created_at: String,
}

/// ChangeSet 状态。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ChangeSetStatus {
    Proposed,
    Approved,
    Applied,
    Rejected,
    Stale,
    Reconciling,
}

/// 指向具体文件与 `base_hash` 的候选或待提交变更集。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ChangeSet {
    pub id: ChangeSetId,
    pub work_id: WorkId,
    pub work_instance_id: WorkInstanceId,
    pub work_instance_generation: InstanceGeneration,
    pub run_id: WorkflowRunId,
    pub step_id: StepId,
    pub attempt_id: AttemptId,
    pub target_path: String,
    pub operation_kind: String,
    pub base_hash: String,
    pub snapshot_id: Option<String>,
    pub idempotency_key: IdempotencyKey,
    pub status: ChangeSetStatus,
    pub created_at: String,
    pub updated_at: String,
}

/// 审批决策结果。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ApprovalOutcome {
    Pending,
    Approved,
    Denied,
    Revoked,
    Expired,
}

/// 绑定具体操作、目标版本与审批模式的独立审批记录（绝不可跨尝试/跨作品复用）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ApprovalDecision {
    pub id: ApprovalDecisionId,
    pub work_id: WorkId,
    pub work_instance_id: WorkInstanceId,
    pub work_instance_generation: InstanceGeneration,
    pub run_id: WorkflowRunId,
    pub step_id: StepId,
    pub attempt_id: AttemptId,
    pub operation_id: OperationId,
    pub capability_id: CapabilityId,
    pub target_summary: String,
    pub target_revision: String,
    pub mode: ApprovalMode,
    pub outcome: ApprovalOutcome,
    pub decided_by: Option<String>,
    pub reason: Option<String>,
    pub idempotency_key: IdempotencyKey,
    pub created_at: String,
    pub decided_at: Option<String>,
}

/// 运行检查点游标（重启后据此核对并续跑）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Checkpoint {
    pub run_id: WorkflowRunId,
    pub seq: u64,
    pub last_event_id: EventId,
    pub status: WorkflowRunStatus,
    pub recorded_at: String,
}

/// 持久化状态变更事件（统一带因果链与幂等键）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct HarnessEvent {
    pub event_id: EventId,
    pub event_type: String,
    pub causation_id: Option<EventId>,
    pub correlation_id: String,
    pub idempotency_key: IdempotencyKey,
    pub scope: ScopeRef,
    pub revision: Revision,
    pub payload: Value,
    pub created_at: String,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn enforces_workflow_run_step_and_attempt_transitions() {
        assert_eq!(
            WorkflowRunStatus::Draft
                .transition(WorkflowRunStatus::Planned)
                .unwrap()
                .transition(WorkflowRunStatus::Running)
                .unwrap()
                .transition(WorkflowRunStatus::NeedsReconcile)
                .unwrap()
                .transition(WorkflowRunStatus::Paused)
                .unwrap(),
            WorkflowRunStatus::Paused
        );
        assert!(
            WorkflowRunStatus::Completed
                .transition(WorkflowRunStatus::Running)
                .is_err()
        );
        assert!(
            WorkflowRunStatus::Draft
                .transition(WorkflowRunStatus::Completed)
                .is_err()
        );

        assert!(StepStatus::WaitingAuthor.releases_model_slot());
        assert!(StepStatus::WaitingChild.releases_model_slot());
        assert!(!StepStatus::Running.releases_model_slot());
        assert!(
            StepStatus::Pending
                .transition(StepStatus::Completed)
                .is_err()
        );

        // Unknown 尝试不得直接转成 Accepted
        assert!(
            AttemptStatus::Unknown
                .transition(AttemptStatus::Accepted)
                .is_err()
        );
        assert_eq!(
            AttemptStatus::Requesting
                .transition(AttemptStatus::Unknown)
                .unwrap()
                .transition(AttemptStatus::Interrupted)
                .unwrap(),
            AttemptStatus::Interrupted
        );
    }
}
