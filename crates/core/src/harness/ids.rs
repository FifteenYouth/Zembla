//! 核心对象的强类型稳定标识、乐观版本号、作品实例代次与幂等键。

use crate::{Error, Result};
use serde::{Deserialize, Serialize};
use std::fmt;

const MAX_ID_CHARS: usize = 128;
const MAX_IDEMPOTENCY_KEY_CHARS: usize = 256;

fn validate_identifier(raw: &str, label: &str) -> Result<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(Error::Validate(format!("{label} 不能为空")));
    }
    if trimmed.chars().count() > MAX_ID_CHARS {
        return Err(Error::Validate(format!(
            "{label} 长度不能超过 {MAX_ID_CHARS} 个字符"
        )));
    }
    if trimmed
        .chars()
        .any(|c| c.is_control() || c.is_whitespace() || c == '/' || c == '\\')
    {
        return Err(Error::Validate(format!(
            "{label} 不能包含空白、控制字符或路径分隔符"
        )));
    }
    Ok(trimmed.to_owned())
}

macro_rules! define_id {
    ($name:ident, $prefix:literal, $label:literal) => {
        #[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
        #[serde(transparent)]
        pub struct $name(String);

        impl $name {
            /// 生成带稳定前缀的 ULID 标识。
            pub fn generate() -> Self {
                Self(format!("{}_{}", $prefix, ulid::Ulid::generate()))
            }

            /// 校验并构造稳定标识。
            pub fn parse(raw: impl AsRef<str>) -> Result<Self> {
                validate_identifier(raw.as_ref(), $label).map(Self)
            }

            pub fn as_str(&self) -> &str {
                &self.0
            }
        }

        impl AsRef<str> for $name {
            fn as_ref(&self) -> &str {
                self.as_str()
            }
        }

        impl fmt::Display for $name {
            fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                f.write_str(self.as_str())
            }
        }
    };
}

define_id!(StudioId, "std", "编辑室 ID");
define_id!(WorkId, "wrk", "作品 ID");
define_id!(WorkInstanceId, "wki", "作品实例 ID");
define_id!(AssistantId, "ast", "助手 ID");
define_id!(RoleTemplateId, "rtp", "岗位模板 ID");
define_id!(WorkRoleId, "wrl", "本书岗位 ID");
define_id!(AssignmentId, "asg", "任职 ID");
define_id!(WorkflowDefinitionId, "wfd", "协作方案 ID");
define_id!(WorkflowRunId, "run", "工作流运行 ID");
define_id!(StepId, "stp", "步骤 ID");
define_id!(AttemptId, "att", "尝试 ID");
define_id!(GoalId, "gol", "目标 ID");
define_id!(ThreadId, "thr", "话题 ID");
define_id!(ArtifactId, "art", "交付物 ID");
define_id!(ChangeSetId, "chg", "变更集 ID");
define_id!(SkillId, "skl", "技能 ID");
define_id!(SkillBindingId, "skb", "技能绑定 ID");
define_id!(MemoryEntryId, "mem", "记忆条目 ID");
define_id!(MemoryProjectionId, "mpr", "记忆投影 ID");
define_id!(ContextSnapshotId, "ctx", "上下文快照 ID");
define_id!(PromptAssemblyId, "pas", "提示装配 ID");
define_id!(CapabilityId, "cap", "能力 ID");
define_id!(ToolGrantId, "tgr", "工具授权 ID");
define_id!(ApprovalDecisionId, "apr", "审批决策 ID");
define_id!(OperationId, "opr", "操作 ID");
define_id!(EvidenceId, "evd", "证据 ID");
define_id!(IndexRecordId, "idx", "索引记录 ID");
define_id!(EventId, "evt", "事件 ID");

/// 对象的单调递增乐观锁版本号（从 1 开始）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(transparent)]
pub struct Revision(u64);

impl Revision {
    pub const INITIAL: Self = Self(1);

    pub fn new(value: u64) -> Result<Self> {
        if value == 0 {
            return Err(Error::Validate("版本号必须大于 0".into()));
        }
        Ok(Self(value))
    }

    pub const fn value(self) -> u64 {
        self.0
    }

    pub fn next(self) -> Result<Self> {
        self.0
            .checked_add(1)
            .map(Self)
            .ok_or_else(|| Error::Validate("版本号已达上限".into()))
    }
}

impl Default for Revision {
    fn default() -> Self {
        Self::INITIAL
    }
}

impl fmt::Display for Revision {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}", self.0)
    }
}

/// 每次打开作品时分配的实例代次（从 1 开始），用于隔离跨次打开的锁、运行和审批。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(transparent)]
pub struct InstanceGeneration(u64);

impl InstanceGeneration {
    pub const INITIAL: Self = Self(1);

    pub fn new(value: u64) -> Result<Self> {
        if value == 0 {
            return Err(Error::Validate("作品实例代次必须大于 0".into()));
        }
        Ok(Self(value))
    }

    pub const fn value(self) -> u64 {
        self.0
    }

    pub fn next(self) -> Result<Self> {
        self.0
            .checked_add(1)
            .map(Self)
            .ok_or_else(|| Error::Validate("作品实例代次已达上限".into()))
    }
}

impl Default for InstanceGeneration {
    fn default() -> Self {
        Self::INITIAL
    }
}

/// 稳定幂等键：按业务需求而非尝试次数去重，防止重试或并发造成重复创建、审批或写入。
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(transparent)]
pub struct IdempotencyKey(String);

impl IdempotencyKey {
    pub fn parse(raw: impl AsRef<str>) -> Result<Self> {
        let trimmed = raw.as_ref().trim();
        if trimmed.is_empty() {
            return Err(Error::Validate("幂等键不能为空".into()));
        }
        if trimmed.chars().count() > MAX_IDEMPOTENCY_KEY_CHARS {
            return Err(Error::Validate(format!(
                "幂等键长度不能超过 {MAX_IDEMPOTENCY_KEY_CHARS} 个字符"
            )));
        }
        if trimmed.chars().any(char::is_control) {
            return Err(Error::Validate("幂等键不能包含控制字符".into()));
        }
        Ok(Self(trimmed.to_owned()))
    }

    /// 主编缺岗补位幂等键：`staffing:<work_id>:<role_slot>:<need_id>`。
    pub fn staffing_need(work_id: &WorkId, role_slot: &str, need_id: &str) -> Result<Self> {
        let slot = validate_identifier(role_slot, "岗位槽标识")?;
        let need = validate_identifier(need_id, "补位需求标识")?;
        Self::parse(format!("staffing:{}:{slot}:{need}", work_id.as_str()))
    }

    /// 具名动作执行幂等键：`op:<run_id>:<step_id>:<operation_id>`。
    pub fn operation(
        run_id: &WorkflowRunId,
        step_id: &StepId,
        operation_id: &OperationId,
    ) -> Result<Self> {
        Self::parse(format!(
            "op:{}:{}:{}",
            run_id.as_str(),
            step_id.as_str(),
            operation_id.as_str()
        ))
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl fmt::Display for IdempotencyKey {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn generates_prefixed_ids_and_rejects_invalid_values() {
        let studio = StudioId::generate();
        let assistant = AssistantId::generate();
        assert!(studio.as_str().starts_with("std_"));
        assert!(assistant.as_str().starts_with("ast_"));

        assert!(WorkId::parse("").is_err());
        assert!(WorkId::parse("   ").is_err());
        assert!(WorkId::parse("bad/path").is_err());
        assert!(WorkId::parse("bad\nid").is_err());
        assert_eq!(WorkId::parse("  01LEGACY  ").unwrap().as_str(), "01LEGACY");
    }

    #[test]
    fn revision_and_generation_increment_monotonically() {
        assert!(Revision::new(0).is_err());
        let r1 = Revision::INITIAL;
        let r2 = r1.next().unwrap();
        assert_eq!(r1.value(), 1);
        assert_eq!(r2.value(), 2);

        assert!(InstanceGeneration::new(0).is_err());
        assert_eq!(InstanceGeneration::INITIAL.next().unwrap().value(), 2);
    }

    #[test]
    fn builds_stable_staffing_and_operation_idempotency_keys() {
        let work_id = WorkId::parse("wrk_01").unwrap();
        let k1 = IdempotencyKey::staffing_need(&work_id, "chief-writer", "need-1").unwrap();
        let k2 = IdempotencyKey::staffing_need(&work_id, "chief-writer", "need-1").unwrap();
        assert_eq!(k1, k2);
        assert_eq!(k1.as_str(), "staffing:wrk_01:chief-writer:need-1");

        let run_id = WorkflowRunId::parse("run_01").unwrap();
        let step_id = StepId::parse("stp_01").unwrap();
        let op_id = OperationId::parse("opr_01").unwrap();
        assert_eq!(
            IdempotencyKey::operation(&run_id, &step_id, &op_id)
                .unwrap()
                .as_str(),
            "op:run_01:stp_01:opr_01"
        );
    }
}
