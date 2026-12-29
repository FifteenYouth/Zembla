//! 细粒度能力动作、工具授权与九层有效能力交集计算（纯逻辑）。

use crate::harness::ids::{
    CapabilityId, InstanceGeneration, Revision, ToolGrantId, WorkId, WorkInstanceId,
};
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;

/// 细粒度能力动作分类（与 `architecture-review.md` §6 对齐）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CapabilityAction {
    Read,
    Search,
    Propose,
    Write,
    Submit,
    External,
    Network,
    Shell,
    ForgeMutation,
    Collaborate,
}

impl CapabilityAction {
    pub const ALL: [Self; 10] = [
        Self::Read,
        Self::Search,
        Self::Propose,
        Self::Write,
        Self::Submit,
        Self::External,
        Self::Network,
        Self::Shell,
        Self::ForgeMutation,
        Self::Collaborate,
    ];
}

/// 三档审批模式（与现有系统及 `AGENTS.md` 硬规则保持一致）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ApprovalMode {
    #[default]
    Strict,
    Auto,
    Full,
}

/// 单个可执行能力的静态契约登记。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CapabilitySpec {
    pub id: CapabilityId,
    pub name: String,
    pub revision: Revision,
    pub source: String,
    pub actions: BTreeSet<CapabilityAction>,
    pub side_effecting: bool,
    pub retryable: bool,
}

/// 一层边界允许的能力动作集合。
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct CapabilitySet {
    pub actions: BTreeSet<CapabilityAction>,
}

impl CapabilitySet {
    pub fn empty() -> Self {
        Self::default()
    }

    pub fn from_actions(actions: impl IntoIterator<Item = CapabilityAction>) -> Self {
        Self {
            actions: actions.into_iter().collect(),
        }
    }

    pub fn all() -> Self {
        Self::from_actions(CapabilityAction::ALL)
    }

    pub fn intersect(&self, other: &Self) -> Self {
        Self {
            actions: self.actions.intersection(&other.actions).copied().collect(),
        }
    }

    pub fn contains(&self, action: CapabilityAction) -> bool {
        self.actions.contains(&action)
    }

    pub fn is_empty(&self) -> bool {
        self.actions.is_empty()
    }
}

/// 本次步骤的材料可见范围约束（作品隔离与盲读截止点）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MaterialVisibility {
    pub work_id: WorkId,
    pub work_instance_id: WorkInstanceId,
    pub allowed_prefixes: Vec<String>,
    pub cutoff_chapter: Option<String>,
    pub blind_read: bool,
}

impl MaterialVisibility {
    /// 校验目标作品相对路径是否在允许前缀范围内。
    pub fn allows_path(&self, target_work_id: &WorkId, relative_path: &str) -> bool {
        if target_work_id != &self.work_id {
            return false;
        }
        if self.allowed_prefixes.is_empty() {
            return true;
        }
        let normalized = relative_path.trim_start_matches('/');
        self.allowed_prefixes.iter().any(|prefix| {
            let p = prefix.trim_matches('/');
            p.is_empty()
                || normalized == p
                || normalized
                    .strip_prefix(p)
                    .is_some_and(|rest| rest.starts_with('/'))
        })
    }
}

/// 九层有效能力交集的输入。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CapabilityResolutionInput {
    pub expected_work_id: WorkId,
    pub actual_work_id: WorkId,
    pub expected_instance_id: WorkInstanceId,
    pub actual_instance_id: WorkInstanceId,
    pub expected_generation: InstanceGeneration,
    pub actual_generation: InstanceGeneration,
    pub expected_revision: Revision,
    pub actual_revision: Revision,
    pub host: CapabilitySet,
    pub studio_enabled: CapabilitySet,
    pub work_boundary: CapabilitySet,
    pub work_role_limit: CapabilitySet,
    pub assignment_limit: CapabilitySet,
    pub step_scope: CapabilitySet,
    pub material_visibility: CapabilitySet,
    pub current_approval: CapabilitySet,
    pub current_revision: CapabilitySet,
}

/// 严格按架构基线 §6 计算九层交集。
///
/// 只要出现跨作品、跨作品实例代次或版本过期，结果立即归零，绝不沿用旧授权。
pub fn resolve_effective_capabilities(input: &CapabilityResolutionInput) -> CapabilitySet {
    if input.expected_work_id != input.actual_work_id
        || input.expected_instance_id != input.actual_instance_id
        || input.expected_generation != input.actual_generation
        || input.expected_revision != input.actual_revision
    {
        return CapabilitySet::empty();
    }

    input
        .host
        .intersect(&input.studio_enabled)
        .intersect(&input.work_boundary)
        .intersect(&input.work_role_limit)
        .intersect(&input.assignment_limit)
        .intersect(&input.step_scope)
        .intersect(&input.material_visibility)
        .intersect(&input.current_approval)
        .intersect(&input.current_revision)
}

/// 绑定到单次步骤/尝试的工具授权结果（用于审计与执行前复验）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ToolGrant {
    pub id: ToolGrantId,
    pub work_id: WorkId,
    pub work_instance_id: WorkInstanceId,
    pub work_instance_generation: InstanceGeneration,
    pub approval_mode: ApprovalMode,
    pub effective: CapabilitySet,
    pub initial_exposed_capabilities: Vec<CapabilityId>,
    pub discoverable_capabilities: Vec<CapabilityId>,
    pub invalidated_by: Vec<String>,
    pub granted_at: String,
}

#[cfg(test)]
mod tests {
    use super::*;

    fn base_input() -> CapabilityResolutionInput {
        let work_id = WorkId::parse("wrk_a").unwrap();
        let inst_id = WorkInstanceId::parse("wki_1").unwrap();
        CapabilityResolutionInput {
            expected_work_id: work_id.clone(),
            actual_work_id: work_id,
            expected_instance_id: inst_id.clone(),
            actual_instance_id: inst_id,
            expected_generation: InstanceGeneration::INITIAL,
            actual_generation: InstanceGeneration::INITIAL,
            expected_revision: Revision::INITIAL,
            actual_revision: Revision::INITIAL,
            host: CapabilitySet::all(),
            studio_enabled: CapabilitySet::all(),
            work_boundary: CapabilitySet::from_actions([
                CapabilityAction::Read,
                CapabilityAction::Search,
                CapabilityAction::Propose,
                CapabilityAction::Write,
            ]),
            work_role_limit: CapabilitySet::from_actions([
                CapabilityAction::Read,
                CapabilityAction::Search,
                CapabilityAction::Propose,
            ]),
            assignment_limit: CapabilitySet::all(),
            step_scope: CapabilitySet::from_actions([
                CapabilityAction::Read,
                CapabilityAction::Propose,
            ]),
            material_visibility: CapabilitySet::all(),
            current_approval: CapabilitySet::from_actions([
                CapabilityAction::Read,
                CapabilityAction::Propose,
            ]),
            current_revision: CapabilitySet::all(),
        }
    }

    #[test]
    fn computes_monotonic_nine_layer_intersection() {
        let input = base_input();
        let effective = resolve_effective_capabilities(&input);
        assert_eq!(
            effective,
            CapabilitySet::from_actions([CapabilityAction::Read, CapabilityAction::Propose])
        );
        assert!(!effective.contains(CapabilityAction::Write));
        assert!(!effective.contains(CapabilityAction::Shell));
    }

    #[test]
    fn zeroes_capabilities_on_cross_work_or_stale_generation_or_revision() {
        let mut cross_work = base_input();
        cross_work.actual_work_id = WorkId::parse("wrk_b").unwrap();
        assert!(resolve_effective_capabilities(&cross_work).is_empty());

        let mut stale_gen = base_input();
        stale_gen.actual_generation = InstanceGeneration::INITIAL.next().unwrap();
        assert!(resolve_effective_capabilities(&stale_gen).is_empty());

        let mut stale_rev = base_input();
        stale_rev.actual_revision = Revision::INITIAL.next().unwrap();
        assert!(resolve_effective_capabilities(&stale_rev).is_empty());
    }

    #[test]
    fn material_visibility_enforces_work_and_prefix_boundaries() {
        let w1 = WorkId::parse("wrk_a").unwrap();
        let w2 = WorkId::parse("wrk_b").unwrap();
        let vis = MaterialVisibility {
            work_id: w1.clone(),
            work_instance_id: WorkInstanceId::parse("wki_1").unwrap(),
            allowed_prefixes: vec!["正文".into(), "设定/人物".into()],
            cutoff_chapter: Some("正文/14-还书.md".into()),
            blind_read: true,
        };

        assert!(vis.allows_path(&w1, "正文/01-开篇.md"));
        assert!(vis.allows_path(&w1, "设定/人物/林晚.md"));
        assert!(!vis.allows_path(&w1, "设定/人物草稿/林晚.md"));
        assert!(!vis.allows_path(&w1, "大纲/终局.md"));
        assert!(!vis.allows_path(&w2, "正文/01-开篇.md"));
    }
}
