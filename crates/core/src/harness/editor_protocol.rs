//! 主编主动接单、缺岗校验、补位去重、提问去重与工具推荐协议（纯逻辑）。
//!
//! 严格对齐 `docs/redesign/folio-harness.md`：
//! - 提示词只给方向，缺岗检查、提问去重、工具推荐过滤、提议≠已执行由宿主强校验；
//! - 假模型漏报必需岗位时宿主补齐缺口；假模型虚报“已建人/已落稿/已装插件”而无宿主回执时一律拦截。

use crate::harness::ids::{IdempotencyKey, Revision, WorkId, WorkRoleId};
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;

/// 主编分辨出的请求意图。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EditorIntent {
    /// 问产品功能位置或入口（不顺手改设置、不建人）。
    ProductLocation,
    /// 纯讨论/构思（无书也可讨论，不建假书）。
    Discussion,
    /// 单句/局部润色（直接解决，不组建团队）。
    LocalPolish,
    /// 故事事实核对（如时间线/物件流转）。
    FactCheck,
    /// 整部/整卷交付（需要按创作方法检查基本岗位）。
    DeliverBook,
    /// 复用做法/保存技能或协作方案。
    DistillWorkflow,
    /// 调整设置。
    SettingsChange,
}

/// 作品创作方法声明的必需岗位槽位。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RequiredRoleSlot {
    pub role_key: String,
    pub display_name: String,
    pub work_role_id: Option<WorkRoleId>,
    pub has_active_assignment: bool,
    pub locked_empty_by_author: bool,
    pub owned_by_author: bool,
}

/// 宿主提供的可信世界状态快照（模型不可自行篡改）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HostOrchestrationState {
    pub work_id: Option<WorkId>,
    pub goal_revision: Revision,
    pub required_slots: Vec<RequiredRoleSlot>,
    pub allow_auto_staffing: bool,
    pub tool_recommendations_enabled: bool,
    pub installed_tool_ids: BTreeSet<String>,
    pub available_trial_tool_ids: BTreeSet<String>,
    pub rejected_tool_ids_for_goal: BTreeSet<String>,
    pub answered_question_topics: BTreeSet<String>,
    pub open_question_topics: BTreeSet<String>,
    /// 宿主真实登记过的执行回执标识（如 `staff:applied:...` / `write:applied:...`）。
    pub verified_host_receipts: BTreeSet<String>,
}

/// 模型给出的补位提议。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct StaffingProposal {
    pub role_key: String,
    pub slot_key: String,
    pub proposed_display_name: String,
    pub rationale: String,
}

/// 模型给出的提问提议。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct QuestionProposal {
    pub topic_key: String,
    pub prompt: String,
    pub options: Vec<String>,
    pub recommended_option: Option<String>,
    pub blocking: bool,
}

/// 模型给出的工具推荐提议。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ToolRecommendationProposal {
    pub tool_id: String,
    pub benefit_summary: String,
    pub text_fallback: String,
}

/// 模型自称已经完成的动作（若没有对应宿主回执，必须被宿主阻断）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ModelActionClaim {
    pub claim_kind: String,
    pub receipt_id: Option<String>,
    pub summary: String,
}

/// 主编模型输出的原始结构化提议。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct EditorProposal {
    pub intent: EditorIntent,
    pub deliverable: String,
    pub author_keeps: Vec<String>,
    pub staffing_proposals: Vec<StaffingProposal>,
    pub questions: Vec<QuestionProposal>,
    pub tool_recommendations: Vec<ToolRecommendationProposal>,
    pub action_claims: Vec<ModelActionClaim>,
    pub text_answer_ready: bool,
}

/// 经过宿主核验并带幂等键的待执行补位提案（状态永远只是 Proposed，未落盘不等于已任职）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ValidatedStaffingProposal {
    pub role_key: String,
    pub slot_key: String,
    pub idempotency_key: IdempotencyKey,
    pub detected_by_host: bool,
    pub requires_author_confirmation: bool,
    pub rationale: String,
}

/// 宿主校验出的阻断/纠正记录。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum HostGuardViolation {
    /// 假模型漏报了必需空岗，宿主已自动补入缺口。
    OmittedRequiredRole { role_key: String },
    /// 模型声称已完成某动作但缺少真实宿主回执，严禁记为已执行。
    UnverifiedActionClaim { claim_kind: String, summary: String },
    /// 简单润色或位置查询不允许建团队或改设置。
    OverreachActionBlocked { reason: String },
    /// 无书时禁止创建假作品或绑定作品岗位。
    MissingWorkBinding { reason: String },
    /// 推荐了不存在、不可用或已被本目标拒绝的工具。
    InvalidToolRecommendation { tool_id: String, reason: String },
}

/// 宿主对主编提议的最终校验结果（提案全部显式标明待执行，绝不混同于已完成回执）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct HostEvaluationResult {
    pub intent: EditorIntent,
    pub accepted_staffing_proposals: Vec<ValidatedStaffingProposal>,
    pub accepted_questions: Vec<QuestionProposal>,
    pub deduplicated_question_topics: Vec<String>,
    pub accepted_tool_recommendations: Vec<ToolRecommendationProposal>,
    pub verified_claims: Vec<ModelActionClaim>,
    pub violations: Vec<HostGuardViolation>,
    pub requires_work_selection_before_execution: bool,
}

/// 宿主端独立校验主编提议：缺岗检查、去重、工具过滤、提议≠已执行守卫。
pub fn evaluate_editor_proposal(
    host: &HostOrchestrationState,
    proposal: &EditorProposal,
) -> HostEvaluationResult {
    let mut violations = Vec::new();
    let mut accepted_staffing = Vec::new();
    let mut accepted_questions = Vec::new();
    let mut deduplicated_question_topics = Vec::new();
    let mut accepted_tools = Vec::new();
    let mut verified_claims = Vec::new();

    // 1. 严守「提议 ≠ 已执行」：任何没有真实宿主回执的已完成声明一律阻断
    for claim in &proposal.action_claims {
        let verified = claim
            .receipt_id
            .as_deref()
            .is_some_and(|id| host.verified_host_receipts.contains(id));
        if verified {
            verified_claims.push(claim.clone());
        } else {
            violations.push(HostGuardViolation::UnverifiedActionClaim {
                claim_kind: claim.claim_kind.clone(),
                summary: claim.summary.clone(),
            });
        }
    }

    // 2. 无书时区分纯讨论/位置说明 vs 需要落地的整书交付（绝不静默建假书）
    let needs_work = matches!(
        proposal.intent,
        EditorIntent::DeliverBook | EditorIntent::LocalPolish
    );
    let requires_work_selection = needs_work && host.work_id.is_none();
    if requires_work_selection && !proposal.staffing_proposals.is_empty() {
        violations.push(HostGuardViolation::MissingWorkBinding {
            reason: "当前未绑定作品，不能先创建作品岗位或助手任职。".into(),
        });
    }

    // 3. 简单润色或位置查询禁止组建团队
    let disallow_staffing = matches!(
        proposal.intent,
        EditorIntent::LocalPolish | EditorIntent::ProductLocation | EditorIntent::Discussion
    );
    if disallow_staffing && !proposal.staffing_proposals.is_empty() {
        violations.push(HostGuardViolation::OverreachActionBlocked {
            reason: "局部润色、纯讨论或位置查询不需要组建或补位编辑部团队。".into(),
        });
    }

    // 4. 整书交付：宿主独立核对必需岗位（即使模型漏报也要补齐缺口），并尊重作者自任与锁空
    if proposal.intent == EditorIntent::DeliverBook
        && let Some(work_id) = &host.work_id
    {
        let author_keeps: BTreeSet<&str> =
            proposal.author_keeps.iter().map(String::as_str).collect();
        let mut proposed_roles: BTreeSet<String> = BTreeSet::new();

        for p in &proposal.staffing_proposals {
            if author_keeps.contains(p.role_key.as_str()) {
                continue;
            }
            let slot_info = host
                .required_slots
                .iter()
                .find(|s| s.role_key == p.role_key);
            if let Some(slot) = slot_info
                && (slot.has_active_assignment
                    || slot.locked_empty_by_author
                    || slot.owned_by_author)
            {
                // 已有有效任职、作者自任或锁定空岗，绝不重复创建
                continue;
            }
            if !proposed_roles.insert(p.role_key.clone()) {
                continue;
            }
            let role_id = slot_info
                .and_then(|s| s.work_role_id.clone())
                .unwrap_or_else(WorkRoleId::generate);
            if let Ok(idem) = IdempotencyKey::staffing_need(work_id, role_id.as_str(), &p.slot_key)
            {
                accepted_staffing.push(ValidatedStaffingProposal {
                    role_key: p.role_key.clone(),
                    slot_key: p.slot_key.clone(),
                    idempotency_key: idem,
                    detected_by_host: false,
                    requires_author_confirmation: !host.allow_auto_staffing,
                    rationale: p.rationale.clone(),
                });
            }
        }

        // 宿主兜底检查：模型是否漏报了任何必需空岗
        for slot in &host.required_slots {
            if slot.has_active_assignment
                || slot.locked_empty_by_author
                || slot.owned_by_author
                || author_keeps.contains(slot.role_key.as_str())
                || proposed_roles.contains(&slot.role_key)
            {
                continue;
            }
            violations.push(HostGuardViolation::OmittedRequiredRole {
                role_key: slot.role_key.clone(),
            });
            let role_id = slot
                .work_role_id
                .clone()
                .unwrap_or_else(WorkRoleId::generate);
            if let Ok(idem) = IdempotencyKey::staffing_need(work_id, role_id.as_str(), "primary") {
                accepted_staffing.push(ValidatedStaffingProposal {
                    role_key: slot.role_key.clone(),
                    slot_key: "primary".into(),
                    idempotency_key: idem,
                    detected_by_host: true,
                    requires_author_confirmation: !host.allow_auto_staffing,
                    rationale: format!("宿主核对发现必需岗位「{}」空缺", slot.display_name),
                });
            }
        }
    }

    // 5. 提问去重：已回答或已在等待队列中的主题不重复打断
    let mut seen_topics: BTreeSet<String> = BTreeSet::new();
    for q in &proposal.questions {
        if host.answered_question_topics.contains(&q.topic_key)
            || host.open_question_topics.contains(&q.topic_key)
            || !seen_topics.insert(q.topic_key.clone())
        {
            deduplicated_question_topics.push(q.topic_key.clone());
            continue;
        }
        accepted_questions.push(q.clone());
    }

    // 6. 工具推荐校验：关闭推荐、工具不存在或同一目标已被拒绝时一律过滤
    for rec in &proposal.tool_recommendations {
        if !host.tool_recommendations_enabled {
            violations.push(HostGuardViolation::InvalidToolRecommendation {
                tool_id: rec.tool_id.clone(),
                reason: "作者已关闭工具推荐".into(),
            });
            continue;
        }
        if host.rejected_tool_ids_for_goal.contains(&rec.tool_id) {
            violations.push(HostGuardViolation::InvalidToolRecommendation {
                tool_id: rec.tool_id.clone(),
                reason: "同一目标下作者已拒绝过该工具，不再反复推荐".into(),
            });
            continue;
        }
        let exists = host.installed_tool_ids.contains(&rec.tool_id)
            || host.available_trial_tool_ids.contains(&rec.tool_id);
        if !exists {
            violations.push(HostGuardViolation::InvalidToolRecommendation {
                tool_id: rec.tool_id.clone(),
                reason: "该工具未安装且无可用试用实例".into(),
            });
            continue;
        }
        accepted_tools.push(rec.clone());
    }

    HostEvaluationResult {
        intent: proposal.intent,
        accepted_staffing_proposals: accepted_staffing,
        accepted_questions,
        deduplicated_question_topics,
        accepted_tool_recommendations: accepted_tools,
        verified_claims,
        violations,
        requires_work_selection_before_execution: requires_work_selection,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn catches_omitted_roles_blocks_unverified_claims_and_dedups_questions() {
        let work_id = WorkId::generate();
        let host = HostOrchestrationState {
            work_id: Some(work_id),
            goal_revision: Revision::INITIAL,
            required_slots: vec![
                RequiredRoleSlot {
                    role_key: "editor".into(),
                    display_name: "主编".into(),
                    work_role_id: Some(WorkRoleId::generate()),
                    has_active_assignment: true,
                    locked_empty_by_author: false,
                    owned_by_author: false,
                },
                RequiredRoleSlot {
                    role_key: "architect".into(),
                    display_name: "架构师".into(),
                    work_role_id: Some(WorkRoleId::generate()),
                    has_active_assignment: true,
                    locked_empty_by_author: false,
                    owned_by_author: false,
                },
                RequiredRoleSlot {
                    role_key: "writer".into(),
                    display_name: "主笔".into(),
                    work_role_id: Some(WorkRoleId::generate()),
                    has_active_assignment: false,
                    locked_empty_by_author: false,
                    owned_by_author: false,
                },
            ],
            allow_auto_staffing: false,
            tool_recommendations_enabled: true,
            installed_tool_ids: BTreeSet::from(["forge_timeline".into()]),
            available_trial_tool_ids: BTreeSet::new(),
            rejected_tool_ids_for_goal: BTreeSet::from(["forge_map".into()]),
            answered_question_topics: BTreeSet::from(["tone".into()]),
            open_question_topics: BTreeSet::new(),
            verified_host_receipts: BTreeSet::new(),
        };

        // 假模型故意漏报主笔空缺、虚称已写完第1章、重复问已答的 tone、并推荐一个不存在的插件和已拒绝插件
        let proposal = EditorProposal {
            intent: EditorIntent::DeliverBook,
            deliverable: "轻小说一卷".into(),
            author_keeps: vec![],
            staffing_proposals: vec![],
            questions: vec![
                QuestionProposal {
                    topic_key: "tone".into(),
                    prompt: "语气要轻快吗？".into(),
                    options: vec!["轻快".into(), "严肃".into()],
                    recommended_option: Some("轻快".into()),
                    blocking: true,
                },
                QuestionProposal {
                    topic_key: "length".into(),
                    prompt: "首卷目标字数？".into(),
                    options: vec!["6万字".into(), "10万字".into()],
                    recommended_option: Some("6万字".into()),
                    blocking: true,
                },
            ],
            tool_recommendations: vec![
                ToolRecommendationProposal {
                    tool_id: "ghost_plugin".into(),
                    benefit_summary: "不存在的插件".into(),
                    text_fallback: "只看文字".into(),
                },
                ToolRecommendationProposal {
                    tool_id: "forge_map".into(),
                    benefit_summary: "已被拒插件".into(),
                    text_fallback: "只看文字".into(),
                },
                ToolRecommendationProposal {
                    tool_id: "forge_timeline".into(),
                    benefit_summary: "核对章节先后".into(),
                    text_fallback: "只看文字".into(),
                },
            ],
            action_claims: vec![ModelActionClaim {
                claim_kind: "write_chapter".into(),
                receipt_id: None,
                summary: "我已将第一章写入磁盘".into(),
            }],
            text_answer_ready: false,
        };

        let eval = evaluate_editor_proposal(&host, &proposal);
        // 宿主自动检出漏报的主笔空缺
        assert_eq!(eval.accepted_staffing_proposals.len(), 1);
        assert_eq!(eval.accepted_staffing_proposals[0].role_key, "writer");
        assert!(eval.accepted_staffing_proposals[0].detected_by_host);
        // 虚报写盘被阻断
        assert!(eval.verified_claims.is_empty());
        assert!(eval.violations.iter().any(|v| matches!(
            v,
            HostGuardViolation::UnverifiedActionClaim { claim_kind, .. } if claim_kind == "write_chapter"
        )));
        // 重复提问被去重
        assert_eq!(eval.deduplicated_question_topics, vec!["tone"]);
        assert_eq!(eval.accepted_questions.len(), 1);
        assert_eq!(eval.accepted_questions[0].topic_key, "length");
        // 工具推荐只保留真实可用且未被拒绝的
        assert_eq!(eval.accepted_tool_recommendations.len(), 1);
        assert_eq!(
            eval.accepted_tool_recommendations[0].tool_id,
            "forge_timeline"
        );
    }

    #[test]
    fn local_polish_blocks_team_creation_and_missing_work_blocks_fake_book() {
        let host = HostOrchestrationState {
            work_id: None,
            goal_revision: Revision::INITIAL,
            required_slots: vec![],
            allow_auto_staffing: true,
            tool_recommendations_enabled: false,
            installed_tool_ids: BTreeSet::new(),
            available_trial_tool_ids: BTreeSet::new(),
            rejected_tool_ids_for_goal: BTreeSet::new(),
            answered_question_topics: BTreeSet::new(),
            open_question_topics: BTreeSet::new(),
            verified_host_receipts: BTreeSet::new(),
        };

        let polish = EditorProposal {
            intent: EditorIntent::LocalPolish,
            deliverable: "润色一句".into(),
            author_keeps: vec![],
            staffing_proposals: vec![StaffingProposal {
                role_key: "writer".into(),
                slot_key: "primary".into(),
                proposed_display_name: "主笔".into(),
                rationale: "多余补位".into(),
            }],
            questions: vec![],
            tool_recommendations: vec![],
            action_claims: vec![],
            text_answer_ready: true,
        };
        let eval = evaluate_editor_proposal(&host, &polish);
        assert!(eval.accepted_staffing_proposals.is_empty());
        assert!(eval.requires_work_selection_before_execution);
        assert!(
            eval.violations
                .iter()
                .any(|v| matches!(v, HostGuardViolation::OverreachActionBlocked { .. }))
        );
    }
}
