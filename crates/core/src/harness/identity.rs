//! 编辑室、作品、作品实例、助手、岗位模板、本书岗位与任职的核心对象与边界校验。

use crate::{
    Error, Result,
    harness::ids::{
        AssignmentId, AssistantId, InstanceGeneration, Revision, RoleTemplateId, StudioId, WorkId,
        WorkInstanceId, WorkRoleId,
    },
};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

const MAX_DISPLAY_NAME_CHARS: usize = 64;

/// 通用实体生命周期状态。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EntityLifecycleStatus {
    #[default]
    Active,
    Paused,
    Ended,
    Archived,
}

/// 岗位协议类别：决定加载主编固定核心还是普通岗位执行通则，绝不靠岗位名称判断。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RoleKind {
    EditorInChief,
    #[default]
    Standard,
}

/// 所有权与作用域分类。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ScopeKind {
    Studio,
    Work,
    WorkInstance,
    Assistant,
    RoleTemplate,
    WorkRole,
    Assignment,
    WorkflowRun,
    Step,
    Thread,
}

/// 指向某一具体作用域对象的稳定引用。
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct ScopeRef {
    pub kind: ScopeKind,
    pub id: String,
}

impl ScopeRef {
    pub fn studio(id: &StudioId) -> Self {
        Self {
            kind: ScopeKind::Studio,
            id: id.as_str().to_owned(),
        }
    }

    pub fn work(id: &WorkId) -> Self {
        Self {
            kind: ScopeKind::Work,
            id: id.as_str().to_owned(),
        }
    }

    pub fn work_instance(id: &WorkInstanceId) -> Self {
        Self {
            kind: ScopeKind::WorkInstance,
            id: id.as_str().to_owned(),
        }
    }

    pub fn assistant(id: &AssistantId) -> Self {
        Self {
            kind: ScopeKind::Assistant,
            id: id.as_str().to_owned(),
        }
    }

    pub fn work_role(id: &WorkRoleId) -> Self {
        Self {
            kind: ScopeKind::WorkRole,
            id: id.as_str().to_owned(),
        }
    }

    pub fn assignment(id: &AssignmentId) -> Self {
        Self {
            kind: ScopeKind::Assignment,
            id: id.as_str().to_owned(),
        }
    }
}

/// 校验对象显示名称（允许重名，但禁止空名、控制字符和过长文本）。
pub fn normalize_entity_name(raw: &str, label: &str) -> Result<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(Error::Validate(format!("{label} 不能为空")));
    }
    if trimmed.chars().count() > MAX_DISPLAY_NAME_CHARS {
        return Err(Error::Validate(format!(
            "{label} 长度不能超过 {MAX_DISPLAY_NAME_CHARS} 个字符"
        )));
    }
    if trimmed.chars().any(char::is_control) {
        return Err(Error::Validate(format!("{label} 不能包含控制字符")));
    }
    Ok(trimmed.to_owned())
}

/// 编辑室（跨作品的长期环境）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Studio {
    pub id: StudioId,
    pub name: String,
    pub revision: Revision,
    pub created_at: String,
    pub updated_at: String,
}

/// 作品库中的稳定作品登记条目（`Work` 身份与本地目录绑定）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WorkRegistration {
    pub work_id: WorkId,
    pub studio_id: StudioId,
    pub title: String,
    pub last_known_path: String,
    pub pinned: bool,
    pub status: EntityLifecycleStatus,
    pub registered_at: String,
    pub last_opened_at: Option<String>,
}

/// 作品的一次打开代次（`WorkInstance`）。
///
/// 每次重新打开、重定位或复制目录都必须生成新的实例 ID 与代次，
/// 禁止复用旧运行、旧审批或旧缓存。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WorkInstance {
    pub instance_id: WorkInstanceId,
    pub work_id: WorkId,
    pub generation: InstanceGeneration,
    pub read_only: bool,
    pub opened_at: String,
}

/// 独立助手身份（属于 `Studio`，支持同名、跨书任职与独立人格文件）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Assistant {
    pub id: AssistantId,
    pub studio_id: StudioId,
    pub display_name: String,
    /// 相对于编辑室受控目录的独立人格逻辑路径（按 `assistant_id` 固定，改名不变）。
    pub persona_doc_path: String,
    pub persona_revision: Revision,
    pub personal_instructions: String,
    pub default_model_ref: Option<String>,
    pub status: EntityLifecycleStatus,
    pub revision: Revision,
    pub created_at: String,
    pub updated_at: String,
}

impl Assistant {
    /// 按稳定助手 ID 构造独立人格文档的相对路径（位于编辑室受控目录下）。
    pub fn default_persona_doc_path(assistant_id: &AssistantId) -> String {
        format!("assistants/{}/PERSONA.md", assistant_id.as_str())
    }
}

/// 编辑室级或官方提供的可复用岗位模板。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RoleTemplate {
    pub id: RoleTemplateId,
    pub studio_id: StudioId,
    pub name: String,
    pub kind: RoleKind,
    pub responsibilities: String,
    pub role_prompt: String,
    pub deliverable_spec: String,
    pub source: String,
    pub upstream_version: Option<String>,
    pub status: EntityLifecycleStatus,
    pub revision: Revision,
    pub created_at: String,
    pub updated_at: String,
}

/// 作品内采用的岗位节点（属于具体 `Work`，保存本书职责与交接）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WorkRole {
    pub id: WorkRoleId,
    pub work_id: WorkId,
    pub role_template_id: Option<RoleTemplateId>,
    pub template_revision: Option<Revision>,
    pub parent_work_role_id: Option<WorkRoleId>,
    pub name: String,
    pub kind: RoleKind,
    pub responsibilities: String,
    pub custom_prompt: String,
    pub deliverable_spec: String,
    pub handoff_summary: String,
    pub status: EntityLifecycleStatus,
    pub revision: Revision,
    pub created_at: String,
    pub updated_at: String,
}

/// 助手在某部作品某个岗位上的具体任职（支持同岗多人、一人多书、一人多岗）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Assignment {
    pub id: AssignmentId,
    pub work_id: WorkId,
    pub work_role_id: WorkRoleId,
    pub assistant_id: AssistantId,
    /// 同岗多席的稳定槽标识（例如 `primary`、`flashback`），用于幂等补位去重。
    pub slot_key: String,
    pub display_alias: Option<String>,
    pub custom_instructions: String,
    pub status: EntityLifecycleStatus,
    pub revision: Revision,
    pub started_at: String,
    pub ended_at: Option<String>,
    pub updated_at: String,
}

/// 校验岗位树设置上级时是否存在自环、间接环或跨作品引用。
pub fn validate_role_parent(
    target_role: &WorkRole,
    proposed_parent: Option<&WorkRoleId>,
    work_roles: &[WorkRole],
) -> Result<()> {
    let Some(parent_id) = proposed_parent else {
        return Ok(());
    };
    if parent_id == &target_role.id {
        return Err(Error::Validate("岗位不能将自己设为直属上级".into()));
    }

    let mut by_id: HashMap<&WorkRoleId, &WorkRole> = HashMap::with_capacity(work_roles.len());
    for role in work_roles {
        by_id.insert(&role.id, role);
    }

    let Some(parent) = by_id.get(parent_id) else {
        return Err(Error::Validate("指定的上级岗位不存在".into()));
    };
    if parent.work_id != target_role.work_id {
        return Err(Error::Validate("岗位不能跨作品挂载直属上级".into()));
    }

    let mut cursor = Some(parent_id);
    let mut visited = HashSet::new();
    while let Some(current_id) = cursor {
        if current_id == &target_role.id {
            return Err(Error::Validate("岗位层级存在循环汇报关系".into()));
        }
        if !visited.insert(current_id) {
            return Err(Error::Validate("现有岗位树中检测到循环依赖".into()));
        }
        cursor = by_id
            .get(current_id)
            .and_then(|role| role.parent_work_role_id.as_ref());
    }
    Ok(())
}

/// 校验任职与所属作品、所属本书岗位是否在同一个作品边界内。
pub fn validate_assignment_work_boundary(
    assignment: &Assignment,
    role: &WorkRole,
    expected_work_id: &WorkId,
) -> Result<()> {
    if &assignment.work_id != expected_work_id || &role.work_id != expected_work_id {
        return Err(Error::Validate("任职与岗位必须归属于同一部作品".into()));
    }
    if assignment.work_role_id != role.id {
        return Err(Error::Validate("任职指向的本书岗位不匹配".into()));
    }
    if assignment.slot_key.trim().is_empty() {
        return Err(Error::Validate("任职槽标识不能为空".into()));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_role(work_id: &WorkId, id: &str, parent: Option<&str>) -> WorkRole {
        WorkRole {
            id: WorkRoleId::parse(id).unwrap(),
            work_id: work_id.clone(),
            role_template_id: None,
            template_revision: None,
            parent_work_role_id: parent.map(|p| WorkRoleId::parse(p).unwrap()),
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
        }
    }

    #[test]
    fn detects_self_loop_indirect_cycle_and_cross_work_parent() {
        let w1 = WorkId::parse("wrk_1").unwrap();
        let w2 = WorkId::parse("wrk_2").unwrap();

        let chief = sample_role(&w1, "wrl_chief", None);
        let arc = sample_role(&w1, "wrl_arc", Some("wrl_chief"));
        let leaf = sample_role(&w1, "wrl_leaf", Some("wrl_arc"));
        let other = sample_role(&w2, "wrl_other", None);
        let all = vec![chief.clone(), arc.clone(), leaf.clone(), other.clone()];

        assert!(validate_role_parent(&arc, Some(&chief.id), &all).is_ok());
        assert!(validate_role_parent(&chief, Some(&chief.id), &all).is_err());
        assert!(validate_role_parent(&chief, Some(&leaf.id), &all).is_err());
        assert!(validate_role_parent(&arc, Some(&other.id), &all).is_err());
    }

    #[test]
    fn enforces_assignment_work_boundary_and_stable_persona_path() {
        let w1 = WorkId::parse("wrk_1").unwrap();
        let w2 = WorkId::parse("wrk_2").unwrap();
        let role = sample_role(&w1, "wrl_writer", None);
        let assistant_id = AssistantId::parse("ast_qing").unwrap();

        assert_eq!(
            Assistant::default_persona_doc_path(&assistant_id),
            "assistants/ast_qing/PERSONA.md"
        );

        let assignment = Assignment {
            id: AssignmentId::parse("asg_1").unwrap(),
            work_id: w1.clone(),
            work_role_id: role.id.clone(),
            assistant_id,
            slot_key: "primary".into(),
            display_alias: None,
            custom_instructions: String::new(),
            status: EntityLifecycleStatus::Active,
            revision: Revision::INITIAL,
            started_at: "2026-12-29T00:00:00Z".into(),
            ended_at: None,
            updated_at: "2026-12-29T00:00:00Z".into(),
        };

        assert!(validate_assignment_work_boundary(&assignment, &role, &w1).is_ok());
        assert!(validate_assignment_work_boundary(&assignment, &role, &w2).is_err());
    }
}
