//! 技能分层路由与分层记忆投影引擎（纯逻辑，零 I/O）。
//!
//! 严格对齐 `docs/redesign/skill-system.md`、`docs/redesign/roles-and-skills.md`
//! 与 `docs/redesign/memory-system.md`：
//! - 先隔离（作品、身份、岗位、任职、盲读截止点、已停用/已遗忘），再检索与投影；
//! - 技能同 `(skill_id, skill_revision)` 去重并保留多绑定来源，版本冲突与必需技能缺失显式报错；
//! - 记忆冲突遵循 `Goal > Assignment > Work > Assistant > Author`，局部例外不污染跨书经验。

use crate::harness::{
    capability::MaterialVisibility,
    context::{
        MemoryEntry, MemoryProjection, MemoryScopeKind, MemoryStatus, SkillBinding,
        SkillDefinition, SkillTriggerMode,
    },
    identity::{ScopeKind, ScopeRef},
    ids::{
        AssignmentId, AssistantId, GoalId, MemoryEntryId, MemoryProjectionId, Revision, SkillId,
        StepId, StudioId, ThreadId, WorkId, WorkRoleId, WorkflowRunId,
    },
};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

/// 某次步骤执行时的可信上下文标识（全部由宿主传入，不信任模型自报）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StepExecutionScope {
    pub studio_id: StudioId,
    pub work_id: Option<WorkId>,
    pub work_role_id: Option<WorkRoleId>,
    pub role_template_id: Option<String>,
    pub assistant_id: Option<AssistantId>,
    pub assignment_id: Option<AssignmentId>,
    pub run_id: Option<WorkflowRunId>,
    pub step_id: Option<StepId>,
    pub goal_id: Option<GoalId>,
    pub thread_id: Option<ThreadId>,
    pub task_type: String,
    pub visibility: Option<MaterialVisibility>,
    /// 作者显式点名或斜杠调用的技能 ID / slug 集合。
    pub explicit_skill_refs: BTreeSet<String>,
    /// 本步骤所属的章节顺序号（用于盲读截止点比较）。
    pub cutoff_chapter_order: Option<u32>,
}

/// 附带可选盲读与任务元数据的技能目录项。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SkillCatalogEntry {
    pub definition: SkillDefinition,
    pub body: String,
    pub applicable_task_types: Vec<String>,
    pub anti_examples: Vec<String>,
    pub required_capabilities: Vec<String>,
    pub source_enabled: bool,
    /// 若该技能引用了某章之后的剧情或谜底，标明披露章节号；盲读超出截止点时不可见。
    pub disclosure_chapter_order: Option<u32>,
    /// 是否包含可能泄题的自由文本/剧透标记。
    pub contains_spoiler_context: bool,
}

/// 已入选本步请求的技能记录（记录来源与入选原因，供上下文圆环审计）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ResolvedSkill {
    pub skill_id: SkillId,
    pub skill_revision: Revision,
    pub name: String,
    pub description: String,
    pub body: String,
    pub trigger_mode: SkillTriggerMode,
    pub required: bool,
    pub explicit: bool,
    pub binding_sources: Vec<ScopeRef>,
    pub selection_reason: String,
}

/// 必需技能不可用或版本冲突告警（绝不静默跳过）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum SkillResolutionIssue {
    RequiredSkillUnavailable {
        skill_id: SkillId,
        reason: String,
    },
    VersionConflict {
        skill_id: SkillId,
        revisions: Vec<Revision>,
    },
}

/// 单次步骤的技能解析结果。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SkillResolutionResult {
    /// 已入选直接进入装配的技能（必需 + 常驻 + 显式）。
    pub selected: Vec<ResolvedSkill>,
    /// 允许按需发现的候选技能摘要（已受 `max_on_demand_candidates` 限额控制）。
    pub on_demand_candidates: Vec<ResolvedSkill>,
    /// 被隔离、停用或过滤掉的技能 ID 与原因（仅宿主审计，不暴露给模型）。
    pub excluded_audit: Vec<(SkillId, String)>,
    /// 必须由作者处理或阻塞本步的冲突/缺失项。
    pub issues: Vec<SkillResolutionIssue>,
}

fn scope_specificity(kind: ScopeKind) -> u8 {
    match kind {
        ScopeKind::Step => 80,
        ScopeKind::WorkflowRun => 75,
        ScopeKind::Assignment => 70,
        ScopeKind::WorkRole => 60,
        ScopeKind::WorkInstance => 55,
        ScopeKind::Work => 50,
        ScopeKind::RoleTemplate => 40,
        ScopeKind::Assistant => 30,
        ScopeKind::Studio => 20,
        ScopeKind::Thread => 10,
    }
}

fn scope_matches_execution(scope: &ScopeRef, exec: &StepExecutionScope) -> bool {
    match scope.kind {
        ScopeKind::Studio => scope.id == exec.studio_id.as_str(),
        ScopeKind::Work => exec
            .work_id
            .as_ref()
            .is_some_and(|w| w.as_str() == scope.id),
        ScopeKind::WorkInstance => exec
            .visibility
            .as_ref()
            .is_some_and(|v| v.work_instance_id.as_str() == scope.id),
        ScopeKind::WorkRole => exec
            .work_role_id
            .as_ref()
            .is_some_and(|r| r.as_str() == scope.id),
        ScopeKind::RoleTemplate => exec
            .role_template_id
            .as_deref()
            .is_some_and(|t| t == scope.id),
        ScopeKind::Assistant => exec
            .assistant_id
            .as_ref()
            .is_some_and(|a| a.as_str() == scope.id),
        ScopeKind::Assignment => exec
            .assignment_id
            .as_ref()
            .is_some_and(|a| a.as_str() == scope.id),
        ScopeKind::WorkflowRun => exec.run_id.as_ref().is_some_and(|r| r.as_str() == scope.id),
        ScopeKind::Step => exec
            .step_id
            .as_ref()
            .is_some_and(|s| s.as_str() == scope.id),
        ScopeKind::Thread => false,
    }
}

fn blind_read_allows_skill(entry: &SkillCatalogEntry, exec: &StepExecutionScope) -> bool {
    let blind = exec.visibility.as_ref().is_some_and(|v| v.blind_read);
    if let (Some(cutoff), Some(disclosure)) =
        (exec.cutoff_chapter_order, entry.disclosure_chapter_order)
        && disclosure > cutoff
    {
        return false;
    }
    !(blind && entry.contains_spoiler_context)
}

/// 严格按「先隔离、再解析必需与显式、再去重与限额筛选按需候选」求解本步技能集。
pub fn resolve_step_skills(
    exec: &StepExecutionScope,
    catalog: &[SkillCatalogEntry],
    bindings: &[SkillBinding],
    available_capabilities: &BTreeSet<String>,
    max_on_demand_candidates: usize,
) -> SkillResolutionResult {
    let mut catalog_by_id: BTreeMap<&str, &SkillCatalogEntry> = BTreeMap::new();
    for entry in catalog {
        catalog_by_id.insert(entry.definition.id.as_str(), entry);
    }

    let mut excluded_audit: Vec<(SkillId, String)> = Vec::new();
    let mut issues: Vec<SkillResolutionIssue> = Vec::new();

    // 1. 仅保留命中当前执行作用域的绑定，按 skill_id 分组。
    let mut matching_bindings: BTreeMap<String, Vec<&SkillBinding>> = BTreeMap::new();
    for binding in bindings {
        if scope_matches_execution(&binding.target_scope, exec) {
            matching_bindings
                .entry(binding.skill_id.as_str().to_owned())
                .or_default()
                .push(binding);
        }
    }

    let mut selected: Vec<ResolvedSkill> = Vec::new();
    let mut on_demand_candidates: Vec<ResolvedSkill> = Vec::new();
    let mut seen_skill_ids: BTreeSet<String> = BTreeSet::new();

    // 2. 先处理有显式绑定的技能（同 skill_id 合并来源、检验版本冲突与最具体层的开关）。
    for (skill_id_str, group) in matching_bindings {
        let skill_id = match SkillId::parse(skill_id_str.clone()) {
            Ok(id) => id,
            Err(_) => continue,
        };
        seen_skill_ids.insert(skill_id_str.clone());

        let any_required = group.iter().any(|b| b.required);
        let Some(entry) = catalog_by_id.get(skill_id_str.as_str()).copied() else {
            if any_required {
                issues.push(SkillResolutionIssue::RequiredSkillUnavailable {
                    skill_id: skill_id.clone(),
                    reason: "技能定义不存在或已被移除".into(),
                });
            }
            excluded_audit.push((skill_id, "技能定义不存在".into()));
            continue;
        };

        // 归属作用域隔离：技能本身必须是当前执行者可见的所有者（例如私有助手技能/他书技能不可借绑定越权）
        if !scope_matches_execution(&entry.definition.owner_scope, exec) {
            if any_required {
                issues.push(SkillResolutionIssue::RequiredSkillUnavailable {
                    skill_id: skill_id.clone(),
                    reason: "技能归属范围与当前作品或执行身份不匹配".into(),
                });
            }
            excluded_audit.push((skill_id, "归属范围隔离".into()));
            continue;
        }

        // 盲读隔离（编辑室级硬约束，不能被更小范围的绑定绕过）
        if !blind_read_allows_skill(entry, exec) {
            if any_required {
                issues.push(SkillResolutionIssue::RequiredSkillUnavailable {
                    skill_id: skill_id.clone(),
                    reason: "盲读模式禁止加载包含后续剧透或越界信息的技能".into(),
                });
            }
            excluded_audit.push((skill_id, "盲读截止点隔离".into()));
            continue;
        }

        // 来源被停用（不可由更小范围绑定或斜杠重新启用）
        if !entry.source_enabled {
            if any_required {
                issues.push(SkillResolutionIssue::RequiredSkillUnavailable {
                    skill_id: skill_id.clone(),
                    reason: "技能来源已被停用".into(),
                });
            }
            excluded_audit.push((skill_id, "来源已停用".into()));
            continue;
        }

        // 版本冲突检测：同一 skill_id 在有效绑定中指向不同修订号
        let distinct_revs: BTreeSet<Revision> = group
            .iter()
            .filter(|b| b.enabled)
            .map(|b| b.skill_revision)
            .collect();
        if distinct_revs.len() > 1 {
            issues.push(SkillResolutionIssue::VersionConflict {
                skill_id: skill_id.clone(),
                revisions: distinct_revs.into_iter().collect(),
            });
            excluded_audit.push((skill_id, "多条绑定版本冲突".into()));
            continue;
        }

        // 决定最具体作用域的开关（Step > Run > Assignment > WorkRole > Work > RoleTemplate > Assistant > Studio）
        let mut sorted = group.clone();
        sorted.sort_by_key(|b| {
            std::cmp::Reverse((scope_specificity(b.target_scope.kind), b.priority))
        });
        let winning = sorted[0];

        if !winning.enabled {
            if any_required {
                issues.push(SkillResolutionIssue::RequiredSkillUnavailable {
                    skill_id: skill_id.clone(),
                    reason: "必需技能在当前层级已被显式停用".into(),
                });
            }
            excluded_audit.push((skill_id, "在更具体作用域显式停用".into()));
            continue;
        }

        // 依赖能力校验
        let missing_caps: Vec<&String> = entry
            .required_capabilities
            .iter()
            .filter(|c| !available_capabilities.contains(*c))
            .collect();
        if !missing_caps.is_empty() {
            let reason = format!(
                "缺少依赖能力：{}",
                missing_caps
                    .iter()
                    .map(|s| s.as_str())
                    .collect::<Vec<_>>()
                    .join(", ")
            );
            if any_required {
                issues.push(SkillResolutionIssue::RequiredSkillUnavailable {
                    skill_id: skill_id.clone(),
                    reason: reason.clone(),
                });
            }
            excluded_audit.push((skill_id, reason));
            continue;
        }

        let is_explicit = exec.explicit_skill_refs.contains(skill_id.as_str())
            || entry
                .definition
                .command_slug
                .as_deref()
                .is_some_and(|slug| exec.explicit_skill_refs.contains(slug));

        if winning.trigger_mode == SkillTriggerMode::ManualOnly && !is_explicit {
            if any_required {
                issues.push(SkillResolutionIssue::RequiredSkillUnavailable {
                    skill_id: skill_id.clone(),
                    reason: "必需技能被限制为仅手动触发".into(),
                });
            }
            excluded_audit.push((skill_id, "仅手动触发且未被显式调用".into()));
            continue;
        }

        let sources: Vec<ScopeRef> = sorted
            .iter()
            .filter(|b| b.enabled)
            .map(|b| b.target_scope.clone())
            .collect();
        let resolved = ResolvedSkill {
            skill_id: skill_id.clone(),
            skill_revision: winning.skill_revision,
            name: entry.definition.name.clone(),
            description: entry.definition.description.clone(),
            body: entry.body.clone(),
            trigger_mode: winning.trigger_mode,
            required: any_required,
            explicit: is_explicit,
            binding_sources: sources,
            selection_reason: if any_required {
                "步骤必需技能".into()
            } else if is_explicit {
                "作者显式调用".into()
            } else if winning.trigger_mode == SkillTriggerMode::Always {
                "作用域常驻技能".into()
            } else {
                "作用域按需候选".into()
            },
        };

        if any_required || is_explicit || winning.trigger_mode == SkillTriggerMode::Always {
            selected.push(resolved);
        } else if on_demand_candidates.len() < max_on_demand_candidates {
            on_demand_candidates.push(resolved);
        } else {
            excluded_audit.push((skill_id, "超出按需候选上限".into()));
        }
    }

    // 3. 扫描目录中未显式绑定但在当前作用域可见且任务匹配的按需技能（或作者显式调用）。
    for entry in catalog {
        let id_str = entry.definition.id.as_str();
        if seen_skill_ids.contains(id_str) {
            continue;
        }
        if !entry.source_enabled {
            excluded_audit.push((entry.definition.id.clone(), "来源已停用".into()));
            continue;
        }
        if !scope_matches_execution(&entry.definition.owner_scope, exec) {
            excluded_audit.push((entry.definition.id.clone(), "归属范围隔离".into()));
            continue;
        }
        if !blind_read_allows_skill(entry, exec) {
            excluded_audit.push((entry.definition.id.clone(), "盲读截止点隔离".into()));
            continue;
        }
        let missing_caps = entry
            .required_capabilities
            .iter()
            .any(|c| !available_capabilities.contains(c));
        if missing_caps {
            excluded_audit.push((entry.definition.id.clone(), "缺少依赖能力".into()));
            continue;
        }

        let is_explicit = exec.explicit_skill_refs.contains(id_str)
            || entry
                .definition
                .command_slug
                .as_deref()
                .is_some_and(|slug| exec.explicit_skill_refs.contains(slug));

        if is_explicit {
            selected.push(ResolvedSkill {
                skill_id: entry.definition.id.clone(),
                skill_revision: entry.definition.revision,
                name: entry.definition.name.clone(),
                description: entry.definition.description.clone(),
                body: entry.body.clone(),
                trigger_mode: SkillTriggerMode::ManualOnly,
                required: false,
                explicit: true,
                binding_sources: vec![entry.definition.owner_scope.clone()],
                selection_reason: "作者显式调用".into(),
            });
            continue;
        }

        let task_matches = entry.applicable_task_types.is_empty()
            || entry
                .applicable_task_types
                .iter()
                .any(|t| t == &exec.task_type);
        if task_matches && on_demand_candidates.len() < max_on_demand_candidates {
            on_demand_candidates.push(ResolvedSkill {
                skill_id: entry.definition.id.clone(),
                skill_revision: entry.definition.revision,
                name: entry.definition.name.clone(),
                description: entry.definition.description.clone(),
                body: entry.body.clone(),
                trigger_mode: SkillTriggerMode::OnDemand,
                required: false,
                explicit: false,
                binding_sources: vec![entry.definition.owner_scope.clone()],
                selection_reason: "按任务类型匹配的按需候选".into(),
            });
        }
    }

    SkillResolutionResult {
        selected,
        on_demand_candidates,
        excluded_audit,
        issues,
    }
}

/// 记忆条目的扩展过滤与条件元数据（供投影求解使用）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MemoryRecordInput {
    pub entry: MemoryEntry,
    /// 若条目属于某作品，必须记录 `work_id`；跨书通用条目为 `None`。
    pub work_id: Option<WorkId>,
    /// 若条目限定了适用任务类型（如 `dialogue_draft`），不匹配时在跨书场景下不占上下文。
    pub applicable_task_types: Vec<String>,
    /// 条件标签（用于判断同主题冲突是否重叠；例如 `rin_letter` 为条件例外，不覆盖通用规则）。
    pub condition_key: Option<String>,
    /// 若条目依赖某章披露的内容，记录章节顺序号。
    pub disclosure_chapter_order: Option<u32>,
    /// 是否可能携带未披露剧情或历史结论（盲读时必须过滤）。
    pub spoiler_sensitive: bool,
    /// 是否为作者在当前作品/本轮显式排除的条目。
    pub excluded_in_current_scope: bool,
}

/// 单次投影后的有效记忆条目（附带来源与冲突说明）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProjectedMemoryItem {
    pub id: MemoryEntryId,
    pub revision: Revision,
    pub scope_kind: MemoryScopeKind,
    pub topic: String,
    pub condition_key: Option<String>,
    pub statement: String,
    pub source_kind: String,
    pub advisory_only: bool,
}

/// 分层记忆投影结果（包含冻结的 `MemoryProjection` 与可直接进入装配的条目列表）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MemoryProjectionOutcome {
    pub projection: MemoryProjection,
    pub items: Vec<ProjectedMemoryItem>,
    pub overridden_ids: Vec<MemoryEntryId>,
    pub needs_review_ids: Vec<MemoryEntryId>,
}

fn memory_precedence(kind: MemoryScopeKind) -> u8 {
    match kind {
        MemoryScopeKind::Goal => 70,
        MemoryScopeKind::Assignment => 60,
        MemoryScopeKind::WorkRole => 55,
        MemoryScopeKind::Work => 50,
        MemoryScopeKind::Assistant => 40,
        MemoryScopeKind::Author => 30,
        MemoryScopeKind::Thread => 20,
    }
}

fn memory_matches_scope(rec: &MemoryRecordInput, exec: &StepExecutionScope) -> bool {
    // 1. 跨作品绝对隔离：任何绑定了 work_id 的记忆只能在同一部作品内可见
    if let Some(mem_work_id) = &rec.work_id
        && exec.work_id.as_ref() != Some(mem_work_id)
    {
        return false;
    }

    // 2. 按归属层级精确校验身份/岗位/任职/目标
    match rec.entry.scope_kind {
        MemoryScopeKind::Author => rec.entry.owner_id == exec.studio_id.as_str(),
        MemoryScopeKind::Assistant => exec
            .assistant_id
            .as_ref()
            .is_some_and(|a| a.as_str() == rec.entry.owner_id),
        MemoryScopeKind::Work => exec
            .work_id
            .as_ref()
            .is_some_and(|w| w.as_str() == rec.entry.owner_id),
        MemoryScopeKind::WorkRole => exec
            .work_role_id
            .as_ref()
            .is_some_and(|r| r.as_str() == rec.entry.owner_id),
        MemoryScopeKind::Assignment => exec
            .assignment_id
            .as_ref()
            .is_some_and(|a| a.as_str() == rec.entry.owner_id),
        MemoryScopeKind::Goal => {
            if let Some(goal_id) = &exec.goal_id {
                goal_id.as_str() == rec.entry.owner_id
            } else {
                exec.run_id
                    .as_ref()
                    .is_some_and(|r| r.as_str() == rec.entry.owner_id)
            }
        }
        MemoryScopeKind::Thread => exec
            .thread_id
            .as_ref()
            .is_some_and(|t| t.as_str() == rec.entry.owner_id),
    }
}

/// 严格按 `memory-system.md` §4–§5 投影本步可见、有效且已消解冲突的记忆集合。
pub fn project_memories(
    exec: &StepExecutionScope,
    target_scope: ScopeRef,
    records: &[MemoryRecordInput],
    include_needs_review_hints: bool,
    generated_at: impl Into<String>,
) -> MemoryProjectionOutcome {
    let blind = exec.visibility.as_ref().is_some_and(|v| v.blind_read);
    let mut excluded_entries: Vec<MemoryEntryId> = Vec::new();
    let mut needs_review_ids: Vec<MemoryEntryId> = Vec::new();
    let mut candidates: Vec<&MemoryRecordInput> = Vec::new();

    for rec in records {
        // 遗忘、被替代、候选、已排除一律不进入有效投影
        if matches!(
            rec.entry.status,
            MemoryStatus::Forgotten
                | MemoryStatus::Superseded
                | MemoryStatus::Excluded
                | MemoryStatus::Candidate
        ) || rec.excluded_in_current_scope
        {
            excluded_entries.push(rec.entry.id.clone());
            continue;
        }

        if !memory_matches_scope(rec, exec) {
            excluded_entries.push(rec.entry.id.clone());
            continue;
        }

        // 剧情截止点隔离独立于 blind_read 生效；剧透标记在盲读模式下拦截
        let past_cutoff = match (exec.cutoff_chapter_order, rec.disclosure_chapter_order) {
            (Some(cutoff), Some(disclosure)) => disclosure > cutoff,
            _ => false,
        };
        if past_cutoff || (blind && rec.spoiler_sensitive) {
            excluded_entries.push(rec.entry.id.clone());
            continue;
        }

        // 任务类型匹配（例如「晴写对白少解释」在晴查时间线时不占上下文）
        if !rec.applicable_task_types.is_empty()
            && !rec
                .applicable_task_types
                .iter()
                .any(|t| t == &exec.task_type)
        {
            excluded_entries.push(rec.entry.id.clone());
            continue;
        }

        if rec.entry.status == MemoryStatus::NeedsReview {
            needs_review_ids.push(rec.entry.id.clone());
            if include_needs_review_hints {
                candidates.push(rec);
            } else {
                excluded_entries.push(rec.entry.id.clone());
            }
            continue;
        }

        candidates.push(rec);
    }

    // 冲突消解：同 `(topic, condition_key)` 上，高优先级覆盖低优先级；
    // 不同 `condition_key`（如通用对白习惯 vs 凛的信例外）并行保留！
    let mut best_by_key: BTreeMap<(String, Option<String>), &MemoryRecordInput> = BTreeMap::new();
    let mut overridden_ids: Vec<MemoryEntryId> = Vec::new();

    for rec in candidates {
        let key = (rec.entry.topic.clone(), rec.condition_key.clone());
        match best_by_key.get(&key) {
            None => {
                best_by_key.insert(key, rec);
            }
            Some(existing) => {
                let new_rank = (
                    memory_precedence(rec.entry.scope_kind),
                    rec.entry.revision.value(),
                );
                let old_rank = (
                    memory_precedence(existing.entry.scope_kind),
                    existing.entry.revision.value(),
                );
                if new_rank > old_rank {
                    overridden_ids.push(existing.entry.id.clone());
                    best_by_key.insert(key, rec);
                } else {
                    overridden_ids.push(rec.entry.id.clone());
                }
            }
        }
    }

    let mut items: Vec<ProjectedMemoryItem> = best_by_key
        .into_values()
        .map(|rec| ProjectedMemoryItem {
            id: rec.entry.id.clone(),
            revision: rec.entry.revision,
            scope_kind: rec.entry.scope_kind,
            topic: rec.entry.topic.clone(),
            condition_key: rec.condition_key.clone(),
            statement: rec.entry.statement.clone(),
            source_kind: rec.entry.source_kind.clone(),
            advisory_only: rec.entry.status == MemoryStatus::NeedsReview,
        })
        .collect();

    // 按作用域优先级从高到低稳定排序（Goal > Assignment > WorkRole > Work > Assistant > Author）
    items.sort_by(|a, b| {
        memory_precedence(b.scope_kind)
            .cmp(&memory_precedence(a.scope_kind))
            .then_with(|| a.topic.cmp(&b.topic))
            .then_with(|| a.condition_key.cmp(&b.condition_key))
    });

    let included_entries: Vec<(MemoryEntryId, Revision)> =
        items.iter().map(|i| (i.id.clone(), i.revision)).collect();

    MemoryProjectionOutcome {
        projection: MemoryProjection {
            id: MemoryProjectionId::generate(),
            target_scope,
            included_entries,
            excluded_entries,
            generated_at: generated_at.into(),
        },
        items,
        overridden_ids,
        needs_review_ids,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::harness::ids::WorkInstanceId;

    #[test]
    fn resolves_qing_dialogue_memory_across_book_swap_assistant_swap_and_role_swap() {
        let studio = StudioId::generate();
        let book_a = WorkId::generate();
        let book_b = WorkId::generate();
        let role_writer_a = WorkRoleId::generate();
        let role_arch_b = WorkRoleId::generate();
        let qing = AssistantId::generate();
        let mio = AssistantId::generate();
        let asg_qing_a = AssignmentId::generate();
        let run_a = WorkflowRunId::generate();

        let records = vec![
            // 晴的通用对白习惯（跨书有效，仅限 dialogue_draft 任务）
            MemoryRecordInput {
                entry: MemoryEntry {
                    id: MemoryEntryId::generate(),
                    scope_kind: MemoryScopeKind::Assistant,
                    owner_id: qing.as_str().into(),
                    topic: "dialogue.explanation".into(),
                    statement: "写对白时少在后面解释人物感受".into(),
                    source_kind: "author_explicit".into(),
                    source_version: None,
                    evidence_ids: vec![],
                    status: MemoryStatus::Active,
                    revision: Revision::INITIAL,
                    superseded_by: None,
                    created_at: "2026-12-29T00:00:00Z".into(),
                    updated_at: "2026-12-29T00:00:00Z".into(),
                },
                work_id: None,
                applicable_task_types: vec!["dialogue_draft".into()],
                condition_key: None,
                disclosure_chapter_order: None,
                spoiler_sensitive: false,
                excluded_in_current_scope: false,
            },
            // 甲书写作约定：凛的信例外（仅甲书可见）
            MemoryRecordInput {
                entry: MemoryEntry {
                    id: MemoryEntryId::generate(),
                    scope_kind: MemoryScopeKind::Work,
                    owner_id: book_a.as_str().into(),
                    topic: "dialogue.explanation".into(),
                    statement: "《夏日末班车》里凛的信允许解释".into(),
                    source_kind: "author_explicit".into(),
                    source_version: None,
                    evidence_ids: vec![],
                    status: MemoryStatus::Active,
                    revision: Revision::INITIAL,
                    superseded_by: None,
                    created_at: "2026-12-29T00:00:00Z".into(),
                    updated_at: "2026-12-29T00:00:00Z".into(),
                },
                work_id: Some(book_a.clone()),
                applicable_task_types: vec!["dialogue_draft".into()],
                condition_key: Some("rin_letter".into()),
                disclosure_chapter_order: None,
                spoiler_sensitive: false,
                excluded_in_current_scope: false,
            },
            // 本次委托禁改范围
            MemoryRecordInput {
                entry: MemoryEntry {
                    id: MemoryEntryId::generate(),
                    scope_kind: MemoryScopeKind::Goal,
                    owner_id: run_a.as_str().into(),
                    topic: "edit.no_touch".into(),
                    statement: "这次先别动第二封信".into(),
                    source_kind: "author_explicit".into(),
                    source_version: None,
                    evidence_ids: vec![],
                    status: MemoryStatus::Active,
                    revision: Revision::INITIAL,
                    superseded_by: None,
                    created_at: "2026-12-29T00:00:00Z".into(),
                    updated_at: "2026-12-29T00:00:00Z".into(),
                },
                work_id: Some(book_a.clone()),
                applicable_task_types: vec![],
                condition_key: None,
                disclosure_chapter_order: None,
                spoiler_sensitive: false,
                excluded_in_current_scope: false,
            },
            // 已遗忘条目：绝不可再出现
            MemoryRecordInput {
                entry: MemoryEntry {
                    id: MemoryEntryId::generate(),
                    scope_kind: MemoryScopeKind::Author,
                    owner_id: studio.as_str().into(),
                    topic: "style.old".into(),
                    statement: "旧偏好已遗忘".into(),
                    source_kind: "author_explicit".into(),
                    source_version: None,
                    evidence_ids: vec![],
                    status: MemoryStatus::Forgotten,
                    revision: Revision::INITIAL,
                    superseded_by: None,
                    created_at: "2026-12-29T00:00:00Z".into(),
                    updated_at: "2026-12-29T00:00:00Z".into(),
                },
                work_id: None,
                applicable_task_types: vec![],
                condition_key: None,
                disclosure_chapter_order: None,
                spoiler_sensitive: false,
                excluded_in_current_scope: false,
            },
        ];

        // 1. 晴在甲书写对白：同时看到通用习惯 + 凛的信例外 + 本次禁改，不见已遗忘条目
        let exec_qing_a = StepExecutionScope {
            studio_id: studio.clone(),
            work_id: Some(book_a.clone()),
            work_role_id: Some(role_writer_a.clone()),
            role_template_id: None,
            assistant_id: Some(qing.clone()),
            assignment_id: Some(asg_qing_a),
            run_id: Some(run_a.clone()),
            step_id: None,
            goal_id: None,
            thread_id: None,
            task_type: "dialogue_draft".into(),
            visibility: None,
            explicit_skill_refs: BTreeSet::new(),
            cutoff_chapter_order: None,
        };
        let out_qing_a = project_memories(
            &exec_qing_a,
            ScopeRef::work(&book_a),
            &records,
            false,
            "2026-12-29T00:01:00Z",
        );
        assert_eq!(out_qing_a.items.len(), 3);
        assert!(out_qing_a.items.iter().all(|i| i.topic != "style.old"));

        // 2. 换成澪接手甲书：保留凛的信例外和本次禁改，不带走晴的对白习惯
        let exec_mio_a = StepExecutionScope {
            assistant_id: Some(mio),
            assignment_id: None,
            ..exec_qing_a.clone()
        };
        let out_mio_a = project_memories(
            &exec_mio_a,
            ScopeRef::work(&book_a),
            &records,
            false,
            "2026-12-29T00:01:00Z",
        );
        assert_eq!(out_mio_a.items.len(), 2);
        assert!(
            out_mio_a
                .items
                .iter()
                .all(|i| i.scope_kind != MemoryScopeKind::Assistant)
        );

        // 3. 晴换到乙书写对白：只带通用对白习惯，不带走甲书“凛的信”与甲书禁改
        let exec_qing_b_dialogue = StepExecutionScope {
            studio_id: studio.clone(),
            work_id: Some(book_b.clone()),
            work_role_id: Some(role_arch_b.clone()),
            role_template_id: None,
            assistant_id: Some(qing.clone()),
            assignment_id: None,
            run_id: None,
            step_id: None,
            goal_id: None,
            thread_id: None,
            task_type: "dialogue_draft".into(),
            visibility: None,
            explicit_skill_refs: BTreeSet::new(),
            cutoff_chapter_order: None,
        };
        let out_qing_b = project_memories(
            &exec_qing_b_dialogue,
            ScopeRef::work(&book_b),
            &records,
            false,
            "2026-12-29T00:01:00Z",
        );
        assert_eq!(out_qing_b.items.len(), 1);
        assert_eq!(
            out_qing_b.items[0].statement,
            "写对白时少在后面解释人物感受"
        );

        // 4. 晴在乙书做时间线核对：对白习惯不适用、不占上下文
        let exec_qing_b_timeline = StepExecutionScope {
            task_type: "timeline_check".into(),
            ..exec_qing_b_dialogue
        };
        let out_qing_timeline = project_memories(
            &exec_qing_b_timeline,
            ScopeRef::work(&book_b),
            &records,
            false,
            "2026-12-29T00:01:00Z",
        );
        assert!(out_qing_timeline.items.is_empty());
    }

    #[test]
    fn enforces_skill_dedup_disabled_source_and_blind_read_cutoff() {
        let studio = StudioId::generate();
        let book = WorkId::generate();
        let inst = WorkInstanceId::generate();
        let role = WorkRoleId::generate();

        let skill_safe = SkillId::generate();
        let skill_spoiler = SkillId::generate();
        let skill_disabled = SkillId::generate();

        let catalog = vec![
            SkillCatalogEntry {
                definition: SkillDefinition {
                    id: skill_safe.clone(),
                    owner_scope: ScopeRef::studio(&studio),
                    source_kind: "builtin".into(),
                    name: "场景承接".into(),
                    description: "衔接上文动作".into(),
                    command_slug: Some("bridge".into()),
                    revision: Revision::INITIAL,
                    content_hash: "h1".into(),
                },
                body: "保持动作连贯".into(),
                applicable_task_types: vec!["draft".into()],
                anti_examples: vec![],
                required_capabilities: vec!["read".into()],
                source_enabled: true,
                disclosure_chapter_order: Some(2),
                contains_spoiler_context: false,
            },
            SkillCatalogEntry {
                definition: SkillDefinition {
                    id: skill_spoiler.clone(),
                    owner_scope: ScopeRef::work(&book),
                    source_kind: "work".into(),
                    name: "结局谜底反查".into(),
                    description: "第18章揭示凶手是林先生".into(),
                    command_slug: None,
                    revision: Revision::INITIAL,
                    content_hash: "h2".into(),
                },
                body: "按第18章谜底反查".into(),
                applicable_task_types: vec!["draft".into()],
                anti_examples: vec![],
                required_capabilities: vec![],
                source_enabled: true,
                disclosure_chapter_order: Some(18),
                contains_spoiler_context: true,
            },
            SkillCatalogEntry {
                definition: SkillDefinition {
                    id: skill_disabled.clone(),
                    owner_scope: ScopeRef::studio(&studio),
                    source_kind: "external".into(),
                    name: "已关来源技能".into(),
                    description: "不应被斜杠唤醒".into(),
                    command_slug: Some("dead".into()),
                    revision: Revision::INITIAL,
                    content_hash: "h3".into(),
                },
                body: "x".into(),
                applicable_task_types: vec![],
                anti_examples: vec![],
                required_capabilities: vec![],
                source_enabled: false,
                disclosure_chapter_order: None,
                contains_spoiler_context: false,
            },
        ];

        // 同一安全技能绑定两次（Studio + WorkRole），只装一次并保留两个来源
        let bindings = vec![
            SkillBinding {
                id: crate::harness::ids::SkillBindingId::generate(),
                skill_id: skill_safe.clone(),
                skill_revision: Revision::INITIAL,
                target_scope: ScopeRef::studio(&studio),
                trigger_mode: SkillTriggerMode::Always,
                enabled: true,
                required: false,
                priority: 1,
                revision: Revision::INITIAL,
            },
            SkillBinding {
                id: crate::harness::ids::SkillBindingId::generate(),
                skill_id: skill_safe.clone(),
                skill_revision: Revision::INITIAL,
                target_scope: ScopeRef::work_role(&role),
                trigger_mode: SkillTriggerMode::Always,
                enabled: true,
                required: true,
                priority: 5,
                revision: Revision::INITIAL,
            },
        ];

        let mut explicit = BTreeSet::new();
        explicit.insert("dead".to_owned());
        let exec = StepExecutionScope {
            studio_id: studio,
            work_id: Some(book.clone()),
            work_role_id: Some(role),
            role_template_id: None,
            assistant_id: None,
            assignment_id: None,
            run_id: None,
            step_id: None,
            goal_id: None,
            thread_id: None,
            task_type: "draft".into(),
            visibility: Some(MaterialVisibility {
                work_id: book,
                work_instance_id: inst,
                allowed_prefixes: vec!["正文".into()],
                cutoff_chapter: Some("第14章".into()),
                blind_read: true,
            }),
            explicit_skill_refs: explicit,
            cutoff_chapter_order: Some(14),
        };
        let mut caps = BTreeSet::new();
        caps.insert("read".to_owned());

        let result = resolve_step_skills(&exec, &catalog, &bindings, &caps, 5);
        assert!(result.issues.is_empty());
        assert_eq!(result.selected.len(), 1);
        assert_eq!(result.selected[0].skill_id, skill_safe);
        assert_eq!(result.selected[0].binding_sources.len(), 2);
        assert!(result.on_demand_candidates.is_empty());
    }
}
