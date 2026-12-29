//! 上下文预算计算（`W - O - M`）与五级可恢复压缩引擎（纯逻辑）。
//!
//! 严格对齐 `docs/redesign/harness-context.md` §4–§5：
//! - 百分比口径：`已装入输入 Token / (W - O - M)`，预留输出不计入可用输入；
//! - 五级压缩绝不篡改固定协议、作者禁改原句、有效决定、待答问题、审批状态或证据版本；
//! - 语义压缩失败、超时或可见范围变化时原子保留旧边界，回退至本地整理与结构化交接。

use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;

/// 模型有效窗口配置。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct ContextWindowSpec {
    /// 模型有效上下文窗口 `W`。
    pub window_tokens: u32,
    /// 预留输出空间 `O`。
    pub reserved_output_tokens: u32,
    /// 协议与估算余量 `M`。
    pub safety_margin_tokens: u32,
    /// 软阈值百分比（默认 82）。
    pub soft_threshold_percent: u8,
}

impl ContextWindowSpec {
    pub fn available_input_tokens(&self) -> u32 {
        self.window_tokens
            .saturating_sub(self.reserved_output_tokens)
            .saturating_sub(self.safety_margin_tokens)
    }

    pub fn soft_limit_tokens(&self) -> u32 {
        let avail = u64::from(self.available_input_tokens());
        let pct = u64::from(self.soft_threshold_percent.clamp(10, 99));
        u32::try_from(avail * pct / 100).unwrap_or(u32::MAX)
    }
}

/// 上下文圆环弹窗的四类占用拆分。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct ContextUsageBreakdown {
    pub system_and_tools_tokens: u32,
    pub shared_pool_tokens: u32,
    pub verified_evidence_tokens: u32,
    pub conversation_history_tokens: u32,
    pub reserved_output_tokens: u32,
    pub available_input_tokens: u32,
    pub usage_percent: u8,
    pub exceeds_soft_threshold: bool,
    pub exceeds_hard_limit: bool,
}

/// 计算上下文预算与圆环百分比口径。
pub fn evaluate_context_budget(
    spec: ContextWindowSpec,
    system_and_tools_tokens: u32,
    shared_pool_tokens: u32,
    verified_evidence_tokens: u32,
    conversation_history_tokens: u32,
    projected_next_peak_tokens: u32,
) -> ContextUsageBreakdown {
    let available = spec.available_input_tokens();
    let total_input = system_and_tools_tokens
        .saturating_add(shared_pool_tokens)
        .saturating_add(verified_evidence_tokens)
        .saturating_add(conversation_history_tokens);
    let peak = total_input.saturating_add(projected_next_peak_tokens);
    let usage_percent = if available == 0 {
        100
    } else {
        let pct = (u64::from(total_input) * 100) / u64::from(available);
        u8::try_from(pct.min(100)).unwrap_or(100)
    };
    ContextUsageBreakdown {
        system_and_tools_tokens,
        shared_pool_tokens,
        verified_evidence_tokens,
        conversation_history_tokens,
        reserved_output_tokens: spec.reserved_output_tokens,
        available_input_tokens: available,
        usage_percent,
        exceeds_soft_threshold: peak > spec.soft_limit_tokens(),
        exceeds_hard_limit: total_input > available,
    }
}

/// 五级压缩阶段（与 `harness-context.md` §5.2 对齐）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CompactionLevel {
    /// 0: 重复读取去重与单结果截断。
    RoutineDedup,
    /// 1: 本地整理（移除过期草稿、进度噪声与被替代输出，大结果转为交付物引用）。
    LocalCleanup,
    /// 2: 从运行记录直接重建结构化交接（不依赖模型猜测状态）。
    StructuredHandoff,
    /// 3: 对早期完整对话段生成带来源区间的语义摘要。
    SemanticSummary,
    /// 4: 用核验后的交接与重筛原文重开执行窗口（不重放副作用）。
    ReopenWindow,
    /// 5: 不可压缩内容仍超限，必须分场/缩范围或切模型。
    RequiresScopeSplit,
}

/// 对话历史中的单个消息组（严格保持工具调用与工具结果成组）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct HistoryGroup {
    pub group_id: String,
    pub turn_index: u32,
    pub estimated_tokens: u32,
    /// 若该组对应一次文件读取，记录 `(path, version_hash, range)` 供 0 级去重。
    pub read_dedup_key: Option<String>,
    /// 是否为可移除的进度噪声或已被替代的旧草稿。
    pub superseded_or_noise: bool,
    /// 若包含超大工具输出，可转为交付物引用后的紧凑 Token 数。
    pub offloaded_artifact_ref: Option<String>,
    pub offloaded_tokens: Option<u32>,
    /// 该组关联的权限/记忆/证据失效键；撤权或遗忘后不可继续复用。
    pub dependency_keys: Vec<String>,
    /// 原始文本摘要预览（用于语义摘要输入）。
    pub content_preview: String,
}

/// 宿主直接构建的结构化交接（绝不靠模型总结权限、禁改原句或进度）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct StructuredHandoff {
    pub goal_revision: u64,
    pub immutable_author_quotes: Vec<String>,
    pub scope_summary: String,
    pub decided_and_rejected: Vec<String>,
    pub verified_evidence_refs: Vec<String>,
    pub pending_question_ids: Vec<String>,
    pub pending_approval_ids: Vec<String>,
    pub applied_change_set_ids: Vec<String>,
    pub next_step_and_stop_condition: String,
    pub audience_scope: String,
    pub estimated_tokens: u32,
}

/// 语义摘要分段（只覆盖早期完整组，绑定来源区间与失效键）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SemanticSummarySegment {
    pub segment_id: String,
    pub covered_group_ids: Vec<String>,
    pub summary_text: String,
    pub estimated_tokens: u32,
    pub invalidated_by: Vec<String>,
    pub rules_version: String,
}

/// 压缩执行结果。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CompactionPlan {
    pub level_reached: CompactionLevel,
    pub retained_group_ids: Vec<String>,
    pub deduped_group_ids: Vec<String>,
    pub cleaned_group_ids: Vec<String>,
    pub offloaded_group_ids: Vec<String>,
    pub invalidated_group_ids: Vec<String>,
    pub handoff: StructuredHandoff,
    pub semantic_summaries: Vec<SemanticSummarySegment>,
    pub resulting_history_tokens: u32,
    pub fits_available_budget: bool,
    pub requires_scope_split_reason: Option<String>,
}

/// 语义摘要生成回调的结果（允许模拟失败/取消以验证原子边界保持）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SemanticSummarizerOutcome {
    Ok(SemanticSummarySegment),
    FailedOrCancelled(String),
}

/// 五级压缩规划输入。
#[derive(Debug, Clone)]
pub struct CompactionRequest<'a> {
    pub window: ContextWindowSpec,
    pub immutable_fixed_tokens: u32,
    pub groups: &'a [HistoryGroup],
    pub existing_summaries: &'a [SemanticSummarySegment],
    pub handoff: StructuredHandoff,
    pub revoked_or_forgotten_keys: &'a BTreeSet<String>,
    pub keep_recent_groups: usize,
    pub force_semantic_compaction: bool,
}

pub fn run_recoverable_compaction<F>(
    req: CompactionRequest<'_>,
    mut summarizer: F,
) -> CompactionPlan
where
    F: FnMut(&[HistoryGroup]) -> SemanticSummarizerOutcome,
{
    let available_input = req.window.available_input_tokens();
    let handoff_tokens = req.handoff.estimated_tokens;
    let soft_limit = req.window.soft_limit_tokens();

    let mut level_reached = CompactionLevel::RoutineDedup;
    let mut invalidated_group_ids = Vec::new();
    let mut deduped_group_ids = Vec::new();
    let mut cleaned_group_ids = Vec::new();
    let mut offloaded_group_ids = Vec::new();

    // 失效传播：过滤掉引用已遗忘记忆或已撤权资料的既有摘要（绝不能经摘要复活已遗忘内容）
    let mut active_summaries: Vec<SemanticSummarySegment> = req
        .existing_summaries
        .iter()
        .filter(|seg| {
            !seg.invalidated_by
                .iter()
                .any(|k| req.revoked_or_forgotten_keys.contains(k))
        })
        .cloned()
        .collect();

    // 0 级：剔除失效组 + 重复相同版本读取只保留最新一份
    let mut seen_reads: BTreeSet<String> = BTreeSet::new();
    let mut stage0: Vec<HistoryGroup> = Vec::new();
    for group in req.groups.iter().rev() {
        if group
            .dependency_keys
            .iter()
            .any(|k| req.revoked_or_forgotten_keys.contains(k))
        {
            invalidated_group_ids.push(group.group_id.clone());
            continue;
        }
        if let Some(read_key) = &group.read_dedup_key
            && !seen_reads.insert(read_key.clone())
        {
            deduped_group_ids.push(group.group_id.clone());
            continue;
        }
        stage0.push(group.clone());
    }
    stage0.reverse();

    let calc_tokens = |groups: &[HistoryGroup], summaries: &[SemanticSummarySegment]| -> u32 {
        let g_sum: u32 = groups
            .iter()
            .fold(0u32, |acc, g| acc.saturating_add(g.estimated_tokens));
        let s_sum: u32 = summaries
            .iter()
            .fold(0u32, |acc, s| acc.saturating_add(s.estimated_tokens));
        g_sum.saturating_add(s_sum).saturating_add(handoff_tokens)
    };

    let mut current_groups = stage0;
    let mut total = req
        .immutable_fixed_tokens
        .saturating_add(calc_tokens(&current_groups, &active_summaries));

    // 1 级：本地整理（移除噪声与被替代草稿、大输出卸载为交付物引用）
    if total > soft_limit || req.force_semantic_compaction {
        level_reached = CompactionLevel::LocalCleanup;
        let mut stage1 = Vec::with_capacity(current_groups.len());
        for mut g in current_groups {
            if g.superseded_or_noise {
                cleaned_group_ids.push(g.group_id.clone());
                continue;
            }
            if g.offloaded_artifact_ref.is_some()
                && let Some(compact_tokens) = g.offloaded_tokens
                && compact_tokens < g.estimated_tokens
            {
                g.estimated_tokens = compact_tokens;
                offloaded_group_ids.push(g.group_id.clone());
            }
            stage1.push(g);
        }
        current_groups = stage1;
        total = req
            .immutable_fixed_tokens
            .saturating_add(calc_tokens(&current_groups, &active_summaries));
    }

    // 2 级：结构化交接总是绑定在输出中；若仍在软阈值以上或要求手动压缩，进入 3 级语义摘要
    if total > soft_limit || req.force_semantic_compaction {
        level_reached = CompactionLevel::StructuredHandoff;
        if current_groups.len() > req.keep_recent_groups {
            let split_at = current_groups.len().saturating_sub(req.keep_recent_groups);
            let older_slice = &current_groups[..split_at];
            let recent_slice = &current_groups[split_at..];

            // 原子边界切换：仅在摘要器成功且无失效键时才推进边界
            match summarizer(older_slice) {
                SemanticSummarizerOutcome::Ok(seg)
                    if !seg
                        .invalidated_by
                        .iter()
                        .any(|k| req.revoked_or_forgotten_keys.contains(k)) =>
                {
                    level_reached = CompactionLevel::SemanticSummary;
                    active_summaries.push(seg);
                    current_groups = recent_slice.to_vec();
                    total = req
                        .immutable_fixed_tokens
                        .saturating_add(calc_tokens(&current_groups, &active_summaries));
                }
                SemanticSummarizerOutcome::Ok(_)
                | SemanticSummarizerOutcome::FailedOrCancelled(_) => {
                    // 原子保留旧边界，回退到 2 级结构化交接
                }
            }
        }
    }

    // 4 级：重开执行窗口（清空旧摘要与历史，仅凭结构化交接 + 重筛后的原文继续）
    if total > available_input {
        level_reached = CompactionLevel::ReopenWindow;
        active_summaries.clear();
        current_groups.clear();
        total = req.immutable_fixed_tokens.saturating_add(handoff_tokens);
    }

    // 5 级：如果固定协议 + 必需原文 + 交接本身仍超过模型可用输入窗口，绝不截断规则，明确要求缩范围/分场
    let mut requires_scope_split_reason = None;
    if total > available_input {
        level_reached = CompactionLevel::RequiresScopeSplit;
        requires_scope_split_reason = Some(format!(
            "不可压缩固定片段与必需证据需 {total} Token，已超出模型可用输入上限 {available_input} Token；请缩小当前步骤范围或切换更大窗口模型。"
        ));
    }

    let history_tokens = calc_tokens(&current_groups, &active_summaries);
    CompactionPlan {
        level_reached,
        retained_group_ids: current_groups.into_iter().map(|g| g.group_id).collect(),
        deduped_group_ids,
        cleaned_group_ids,
        offloaded_group_ids,
        invalidated_group_ids,
        handoff: req.handoff,
        semantic_summaries: active_summaries,
        resulting_history_tokens: history_tokens,
        fits_available_budget: total <= available_input,
        requires_scope_split_reason,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_handoff() -> StructuredHandoff {
        StructuredHandoff {
            goal_revision: 3,
            immutable_author_quotes: vec!["不要直接说出指印是谁的".into()],
            scope_summary: "当前书主分支第14章柜台场景".into(),
            decided_and_rejected: vec!["采用借书卡方案；否决掌柜主动解释".into()],
            verified_evidence_refs: vec!["ev_ch9_drawer".into()],
            pending_question_ids: vec!["q_1".into()],
            pending_approval_ids: vec![],
            applied_change_set_ids: vec!["cs_applied_1".into()],
            next_step_and_stop_condition: "复核第12章是否已补回放动作".into(),
            audience_scope: "editor_in_chief".into(),
            estimated_tokens: 400,
        }
    }

    #[test]
    fn computes_window_budget_excluding_reserved_output() {
        let spec = ContextWindowSpec {
            window_tokens: 32_768,
            reserved_output_tokens: 6_144,
            safety_margin_tokens: 2_048,
            soft_threshold_percent: 82,
        };
        assert_eq!(spec.available_input_tokens(), 24_576);
        let breakdown = evaluate_context_budget(spec, 3_200, 1_800, 8_000, 4_000, 1_000);
        assert_eq!(breakdown.available_input_tokens, 24_576);
        assert_eq!(breakdown.usage_percent, 69);
        assert!(!breakdown.exceeds_soft_threshold);
        assert!(!breakdown.exceeds_hard_limit);
    }

    #[test]
    fn survives_five_rounds_with_failure_invalidation_and_small_window_scope_split() {
        let spec = ContextWindowSpec {
            window_tokens: 10_000,
            reserved_output_tokens: 2_000,
            safety_margin_tokens: 1_000,
            soft_threshold_percent: 80,
        };
        // available = 7,000; soft = 5,600
        let groups = vec![
            HistoryGroup {
                group_id: "g1".into(),
                turn_index: 1,
                estimated_tokens: 2_000,
                read_dedup_key: Some("ch14:v1:1-50".into()),
                superseded_or_noise: false,
                offloaded_artifact_ref: None,
                offloaded_tokens: None,
                dependency_keys: vec!["mem:forgotten_1".into()],
                content_preview: "旧讨论引用已遗忘记忆".into(),
            },
            HistoryGroup {
                group_id: "g2".into(),
                turn_index: 2,
                estimated_tokens: 2_200,
                read_dedup_key: Some("ch14:v1:1-50".into()),
                superseded_or_noise: false,
                offloaded_artifact_ref: Some("art_big_log".into()),
                offloaded_tokens: Some(300),
                dependency_keys: vec![],
                content_preview: "重复读取同段".into(),
            },
            HistoryGroup {
                group_id: "g3".into(),
                turn_index: 3,
                estimated_tokens: 1_500,
                read_dedup_key: None,
                superseded_or_noise: true,
                offloaded_artifact_ref: None,
                offloaded_tokens: None,
                dependency_keys: vec![],
                content_preview: "过期草稿".into(),
            },
            HistoryGroup {
                group_id: "g4".into(),
                turn_index: 4,
                estimated_tokens: 2_200,
                read_dedup_key: None,
                superseded_or_noise: false,
                offloaded_artifact_ref: None,
                offloaded_tokens: None,
                dependency_keys: vec![],
                content_preview: "关键对话轮次".into(),
            },
            HistoryGroup {
                group_id: "g5".into(),
                turn_index: 5,
                estimated_tokens: 2_200,
                read_dedup_key: None,
                superseded_or_noise: false,
                offloaded_artifact_ref: None,
                offloaded_tokens: None,
                dependency_keys: vec![],
                content_preview: "最新轮次".into(),
            },
        ];

        let mut revoked = BTreeSet::new();
        revoked.insert("mem:forgotten_1".to_owned());

        // 1. 语义摘要器失败时：原子保持边界，不丢消息，且已遗忘组被剔除
        let failed_plan = run_recoverable_compaction(
            CompactionRequest {
                window: spec,
                immutable_fixed_tokens: 1_500,
                groups: &groups,
                existing_summaries: &[],
                handoff: sample_handoff(),
                revoked_or_forgotten_keys: &revoked,
                keep_recent_groups: 1,
                force_semantic_compaction: true,
            },
            |_| SemanticSummarizerOutcome::FailedOrCancelled("timeout".into()),
        );
        assert_eq!(failed_plan.invalidated_group_ids, vec!["g1"]);
        assert_eq!(failed_plan.cleaned_group_ids, vec!["g3"]);
        assert_eq!(failed_plan.offloaded_group_ids, vec!["g2"]);
        assert_eq!(
            failed_plan.level_reached,
            CompactionLevel::StructuredHandoff
        );
        assert_eq!(failed_plan.retained_group_ids, vec!["g2", "g4", "g5"]);
        assert_eq!(
            failed_plan.handoff.immutable_author_quotes,
            vec!["不要直接说出指印是谁的"]
        );

        // 2. 语义摘要成功时：保留最近 1 组并压缩较早组
        let ok_plan = run_recoverable_compaction(
            CompactionRequest {
                window: spec,
                immutable_fixed_tokens: 1_500,
                groups: &groups,
                existing_summaries: &[],
                handoff: sample_handoff(),
                revoked_or_forgotten_keys: &revoked,
                keep_recent_groups: 1,
                force_semantic_compaction: true,
            },
            |older| {
                SemanticSummarizerOutcome::Ok(SemanticSummarySegment {
                    segment_id: "sum-1".into(),
                    covered_group_ids: older.iter().map(|g| g.group_id.clone()).collect(),
                    summary_text: "早期讨论摘要".into(),
                    estimated_tokens: 250,
                    invalidated_by: vec![],
                    rules_version: "v1".into(),
                })
            },
        );
        assert_eq!(ok_plan.level_reached, CompactionLevel::SemanticSummary);
        assert_eq!(ok_plan.retained_group_ids, vec!["g5"]);
        assert_eq!(ok_plan.semantic_summaries.len(), 1);
        assert!(ok_plan.fits_available_budget);

        // 3. 切换为超小窗口模型，固定不可压缩段超出上限时，必须进入第 5 级且绝不静默截断规则
        let tiny_spec = ContextWindowSpec {
            window_tokens: 2_000,
            reserved_output_tokens: 800,
            safety_margin_tokens: 200,
            soft_threshold_percent: 82,
        };
        let split_plan = run_recoverable_compaction(
            CompactionRequest {
                window: tiny_spec,
                immutable_fixed_tokens: 1_200,
                groups: &groups,
                existing_summaries: &[],
                handoff: sample_handoff(),
                revoked_or_forgotten_keys: &revoked,
                keep_recent_groups: 1,
                force_semantic_compaction: false,
            },
            |_| SemanticSummarizerOutcome::FailedOrCancelled("unused".into()),
        );
        assert_eq!(
            split_plan.level_reached,
            CompactionLevel::RequiresScopeSplit
        );
        assert!(!split_plan.fits_available_budget);
        assert!(split_plan.requires_scope_split_reason.is_some());
    }
}
