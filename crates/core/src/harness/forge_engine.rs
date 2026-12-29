//! 最小 Forge Engine 领域契约、沙箱插件清单与首个官方插件（时间线与物件追踪）。
//!
//! 严格对齐 `docs/redesign/architecture-review.md` §8 与 `docs/redesign/forge-story-engine.md`：
//! - 宿主只提供通用记录、关系、出处、事件、版本迁移与能力沙箱，不针对具体题材或插件硬编码分支；
//! - 插件只能通过 Forge Engine API 读写当前作品的受控数据，严禁申请磁盘原始访问、SQLite 直连、密钥、网络、Shell 或跨作品访问；
//! - 严格区分故事时间（`story_order`）、叙述披露顺序（`narrative_chapter_order`）与确认状态（`Confirmed` / `Candidate` / `Disputed` / `PlannedOnly`）；
//! - 停用插件只停止新写入，历史记录、出处与查询保持只读可读。

use crate::{
    Error, Result,
    harness::ids::{Revision, WorkId, WorkflowRunId},
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeSet;

/// 官方时间线与物件追踪插件 ID（与自建插件走完全相同的宿主注册与校验接口）。
pub const OFFICIAL_TIMELINE_OBJECTS_PLUGIN_ID: &str = "official.timeline_objects";

/// 插件允许或禁止声明的能力集合。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ForgePluginCapability {
    /// 读取本作品 Forge 记录与关系。
    ForgeRead,
    /// 写入本作品 Forge 记录、关系与事件（受插件启用状态与 ToolGrant 约束）。
    ForgeWrite,
    /// 通过宿主读取并锚定正文摘录（只读、经 WorkRoot，绝不写正文私有标记）。
    ExcerptAnchor,
    /// 订阅本作品 Forge 变更事件。
    EventSubscribe,
    /// 受控向模型上下文投影声明式字段（默认 OptInOnly）。
    ModelContextExport,
    // 以下为绝对禁止向插件开放的越界能力（用于显式拦截越权 manifest）
    RawDiskAccess,
    RawSqliteAccess,
    CredentialAccess,
    NetworkAccess,
    ShellAccess,
    CrossWorkAccess,
}

impl ForgePluginCapability {
    pub fn is_forbidden_for_plugin(self) -> bool {
        matches!(
            self,
            Self::RawDiskAccess
                | Self::RawSqliteAccess
                | Self::CredentialAccess
                | Self::NetworkAccess
                | Self::ShellAccess
                | Self::CrossWorkAccess
        )
    }
}

/// 插件数据进入模型上下文的默认策略（架构基线 §8：默认不自动进入模型上下文）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PluginModelContextPolicy {
    #[default]
    OptInOnly,
    ExplicitDeclaredFields,
}

/// 插件版本迁移步骤声明（升级失败时支持原子回滚）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ForgePluginMigration {
    pub from_version: u32,
    pub to_version: u32,
    pub description: String,
    /// 若声明为破坏性或模拟失败标志，可用于测试原子回滚。
    #[serde(default)]
    pub reversible: bool,
}

/// Forge 插件标准清单（官方插件与作者/Atlas 自建插件共用同一契约）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ForgePluginManifest {
    pub plugin_id: String,
    pub name: String,
    pub version: u32,
    pub upstream_version: Option<String>,
    pub host_min_version: String,
    pub description: String,
    pub record_types: Vec<String>,
    pub relation_types: Vec<String>,
    pub event_kinds: Vec<String>,
    pub capabilities: BTreeSet<ForgePluginCapability>,
    pub model_context_policy: PluginModelContextPolicy,
    pub migrations: Vec<ForgePluginMigration>,
    /// 停用后历史记录的只读展示说明。
    pub degraded_read_label: String,
}

impl ForgePluginManifest {
    /// 校验插件清单的合法性与沙箱安全边界（拒绝越权能力、非法 ID 与断层迁移）。
    pub fn validate(&self) -> Result<()> {
        let id = self.plugin_id.trim();
        if id.is_empty()
            || id.len() > 80
            || !id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b'_'))
        {
            return Err(Error::Validate(format!(
                "Forge 插件 ID 不合法：{}",
                self.plugin_id
            )));
        }
        if self.name.trim().is_empty() {
            return Err(Error::Validate("Forge 插件名称不能为空。".into()));
        }
        if self.version == 0 {
            return Err(Error::Validate("Forge 插件版本号必须 >= 1。".into()));
        }
        for cap in &self.capabilities {
            if cap.is_forbidden_for_plugin() {
                return Err(Error::Validate(format!(
                    "插件 {} 申请了禁止开放的越界能力（{cap:?}），插件禁止直接访问磁盘、数据库、密钥、网络、Shell 或其他作品。",
                    self.plugin_id
                )));
            }
        }
        for mig in &self.migrations {
            if mig.to_version <= mig.from_version {
                return Err(Error::Validate(format!(
                    "插件 {} 迁移版本号必须严格递增（{} -> {}）。",
                    self.plugin_id, mig.from_version, mig.to_version
                )));
            }
        }
        Ok(())
    }
}

/// 构造首个官方插件清单：「时间线与物件追踪」（完全遵循通用 `ForgePluginManifest` 契约）。
pub fn official_timeline_objects_plugin() -> ForgePluginManifest {
    ForgePluginManifest {
        plugin_id: OFFICIAL_TIMELINE_OBJECTS_PLUGIN_ID.into(),
        name: "时间线与物件追踪".into(),
        version: 1,
        upstream_version: Some("1.0.0".into()),
        host_min_version: "1.0.0".into(),
        description: "追踪故事时间顺序、叙述披露顺序以及物件持有人/位置行迹，并支持正文双向定位与改动失效核对。".into(),
        record_types: vec!["object_item".into(), "timeline_anchor".into()],
        relation_types: vec![
            "object_location".into(),
            "object_holder".into(),
            "occurs_before".into(),
            "participates_in".into(),
        ],
        event_kinds: vec![
            "object_transfer".into(),
            "object_state_change".into(),
            "story_milestone".into(),
        ],
        capabilities: BTreeSet::from([
            ForgePluginCapability::ForgeRead,
            ForgePluginCapability::ForgeWrite,
            ForgePluginCapability::ExcerptAnchor,
            ForgePluginCapability::EventSubscribe,
        ]),
        model_context_policy: PluginModelContextPolicy::OptInOnly,
        migrations: vec![],
        degraded_read_label: "历史时间线与物件追踪记录（插件已停用，仅只读）".into(),
    }
}

/// Forge 记录与事件的确认状态（区分已确认、待核对候选、争议与仅为章纲计划）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ConfirmationStatus {
    #[default]
    Confirmed,
    Candidate,
    Disputed,
    PlannedOnly,
}

/// Forge 统一记录对象（作品内稳定 ID，挂靠所属插件与记录类型）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ForgeRecord {
    pub id: String,
    pub work_id: WorkId,
    pub plugin_id: String,
    pub record_type: String,
    pub title: String,
    pub aliases: Vec<String>,
    pub branch: String,
    pub fields: Value,
    pub story_order: Option<i64>,
    pub narrative_chapter_order: Option<u32>,
    pub confirmation_status: ConfirmationStatus,
    pub manual_override: bool,
    pub revision: Revision,
    pub created_at: String,
    pub updated_at: String,
}

/// Forge 有向语义关系（单向维护、支持反向查询）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ForgeRelation {
    pub id: String,
    pub work_id: WorkId,
    pub plugin_id: String,
    pub relation_type: String,
    pub from_record_id: String,
    pub to_record_id: String,
    pub role_label: String,
    pub branch: String,
    pub effective_story_order: Option<i64>,
    pub effective_narrative_order: Option<u32>,
    pub confirmation_status: ConfirmationStatus,
    pub revision: Revision,
    pub created_at: String,
    pub updated_at: String,
}

/// Forge 统一事件（区分故事时间、叙述披露章节与状态变化，并带循环防护来源标识）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ForgeEvent {
    pub id: String,
    pub work_id: WorkId,
    pub plugin_id: String,
    pub event_kind: String,
    pub title: String,
    pub branch: String,
    pub story_order: Option<i64>,
    pub narrative_chapter_order: Option<u32>,
    pub participants: Value,
    pub state_changes: Value,
    pub confirmation_status: ConfirmationStatus,
    pub source_run_id: Option<WorkflowRunId>,
    pub revision: Revision,
    pub created_at: String,
    pub updated_at: String,
}

/// 出处锚定目标类型。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ProvenanceTargetKind {
    Record,
    Relation,
    Event,
}

/// 正文 ↔ Forge 双向可核对出处（绝不在 Markdown 正文中写入任何私有标记）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ForgeProvenance {
    pub id: String,
    pub work_id: WorkId,
    pub plugin_id: String,
    pub target_kind: ProvenanceTargetKind,
    pub target_id: String,
    pub file_id: String,
    pub source_path: String,
    pub source_version_hash: String,
    pub byte_start: u64,
    pub byte_end: u64,
    pub excerpt_text: String,
    pub context_before: String,
    pub context_after: String,
    pub chapter_order: Option<u32>,
    pub stale: bool,
    pub stale_reason: Option<String>,
    pub recorded_at: String,
}

/// 时间线排序视角（故事时间顺序 vs 读者叙述披露顺序）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TimelineSortAxis {
    StoryOrder,
    NarrativeOrder,
}

/// 物件行迹中的单个可证节点。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ObjectTraceStep {
    pub event_id: String,
    pub title: String,
    pub story_order: Option<i64>,
    pub narrative_chapter_order: Option<u32>,
    pub from_location: Option<String>,
    pub to_location: Option<String>,
    pub confirmation_status: ConfirmationStatus,
    pub has_stale_provenance: bool,
}

/// 物件行迹核查结果（包含有序轨迹与自动发现的交接缺口）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ObjectTraceReport {
    pub object_record_id: String,
    pub branch: String,
    pub cutoff_chapter_order: Option<u32>,
    pub steps: Vec<ObjectTraceStep>,
    pub gaps: Vec<String>,
}

/// 按故事顺序或叙述顺序筛选时间线事件（严格遵守盲读截止点与分支隔离）。
pub fn query_timeline_view(
    events: &[ForgeEvent],
    sort_by: TimelineSortAxis,
    branch: &str,
    cutoff_chapter_order: Option<u32>,
) -> Vec<ForgeEvent> {
    let mut visible: Vec<ForgeEvent> = events
        .iter()
        .filter(|e| e.branch == branch)
        .filter(
            |e| match (cutoff_chapter_order, e.narrative_chapter_order) {
                (Some(cutoff), Some(narr)) => narr <= cutoff,
                _ => true,
            },
        )
        .cloned()
        .collect();

    visible.sort_by(|a, b| match sort_by {
        TimelineSortAxis::StoryOrder => a
            .story_order
            .unwrap_or(i64::MAX)
            .cmp(&b.story_order.unwrap_or(i64::MAX))
            .then_with(|| a.id.cmp(&b.id)),
        TimelineSortAxis::NarrativeOrder => a
            .narrative_chapter_order
            .unwrap_or(u32::MAX)
            .cmp(&b.narrative_chapter_order.unwrap_or(u32::MAX))
            .then_with(|| a.id.cmp(&b.id)),
    });
    visible
}

/// 追踪指定物件的地点/持有人行迹，并自动检测“上一站去向 ≠ 下一站起点”的交接缺口。
///
/// 示范用例（`forge-story-engine.md` §3）：
/// - 第 9 章：掌柜将借书卡从「柜台」锁进「抽屉」；
/// - 第 14 章：林晚从「书里」抽出借书卡；
/// - 截至第 14 章查询时自动报告缺口：「从「抽屉」到「书里」之间尚未找到交接依据」；
/// - 若第 18 章插叙补写了第 12 章「从抽屉夹回书里」，全书视角下缺口消失，但截至第 14 章盲读视角仍保留该悬念缺口！
pub fn query_object_trace(
    object_record_id: &str,
    events: &[ForgeEvent],
    provenance: &[ForgeProvenance],
    branch: &str,
    cutoff_chapter_order: Option<u32>,
) -> ObjectTraceReport {
    let visible = query_timeline_view(
        events,
        TimelineSortAxis::StoryOrder,
        branch,
        cutoff_chapter_order,
    );

    let mut steps = Vec::new();
    for evt in visible {
        let target_obj = evt
            .state_changes
            .get("objectRecordId")
            .and_then(|v| v.as_str());
        if target_obj != Some(object_record_id) {
            continue;
        }
        // 仅已确认或争议中的实际发生事件计入行迹；仅为章纲计划或候选不伪造已发生流转
        if matches!(
            evt.confirmation_status,
            ConfirmationStatus::Candidate | ConfirmationStatus::PlannedOnly
        ) {
            continue;
        }
        let from_location = evt
            .state_changes
            .get("fromLocation")
            .and_then(|v| v.as_str())
            .map(ToOwned::to_owned);
        let to_location = evt
            .state_changes
            .get("toLocation")
            .and_then(|v| v.as_str())
            .map(ToOwned::to_owned);
        let has_stale_provenance = provenance.iter().any(|p| {
            p.target_kind == ProvenanceTargetKind::Event && p.target_id == evt.id && p.stale
        });
        steps.push(ObjectTraceStep {
            event_id: evt.id,
            title: evt.title,
            story_order: evt.story_order,
            narrative_chapter_order: evt.narrative_chapter_order,
            from_location,
            to_location,
            confirmation_status: evt.confirmation_status,
            has_stale_provenance,
        });
    }

    let mut gaps = Vec::new();
    let mut last_known_loc: Option<String> = None;
    for step in &steps {
        if let (Some(prev), Some(curr_from)) = (&last_known_loc, &step.from_location)
            && prev != curr_from
        {
            gaps.push(format!(
                "事件「{}」前存在交接缺口：上次可证位置为「{prev}」，此处却从「{curr_from}」出现。",
                step.title
            ));
        }
        if let Some(next_loc) = &step.to_location {
            last_known_loc = Some(next_loc.clone());
        }
    }

    ObjectTraceReport {
        object_record_id: object_record_id.to_owned(),
        branch: branch.to_owned(),
        cutoff_chapter_order,
        steps,
        gaps,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn validates_official_plugin_and_rejects_sandbox_escape_capabilities() {
        let official = official_timeline_objects_plugin();
        official.validate().unwrap();

        for forbidden in [
            ForgePluginCapability::RawDiskAccess,
            ForgePluginCapability::RawSqliteAccess,
            ForgePluginCapability::CredentialAccess,
            ForgePluginCapability::NetworkAccess,
            ForgePluginCapability::ShellAccess,
            ForgePluginCapability::CrossWorkAccess,
        ] {
            let mut bad = official.clone();
            bad.plugin_id = "untrusted.plugin".into();
            bad.capabilities.insert(forbidden);
            assert!(bad.validate().is_err(), "must reject {forbidden:?}");
        }
    }

    #[test]
    fn distinguishes_story_order_from_narrative_disclosure_for_library_card_flashback() {
        let work = WorkId::generate();
        let events = vec![
            ForgeEvent {
                id: "evt_ch9".into(),
                work_id: work.clone(),
                plugin_id: OFFICIAL_TIMELINE_OBJECTS_PLUGIN_ID.into(),
                event_kind: "object_transfer".into(),
                title: "掌柜把借书卡锁进抽屉".into(),
                branch: "main".into(),
                story_order: Some(90),
                narrative_chapter_order: Some(9),
                participants: json!(["掌柜"]),
                state_changes: json!({
                    "objectRecordId": "rec_card",
                    "fromLocation": "柜台",
                    "toLocation": "抽屉"
                }),
                confirmation_status: ConfirmationStatus::Confirmed,
                source_run_id: None,
                revision: Revision::INITIAL,
                created_at: "2026-12-29T00:00:00Z".into(),
                updated_at: "2026-12-29T00:00:00Z".into(),
            },
            ForgeEvent {
                id: "evt_ch14".into(),
                work_id: work.clone(),
                plugin_id: OFFICIAL_TIMELINE_OBJECTS_PLUGIN_ID.into(),
                event_kind: "object_transfer".into(),
                title: "林晚从书里抽出借书卡".into(),
                branch: "main".into(),
                story_order: Some(140),
                narrative_chapter_order: Some(14),
                participants: json!(["林晚"]),
                state_changes: json!({
                    "objectRecordId": "rec_card",
                    "fromLocation": "书里",
                    "toLocation": "林晚手中"
                }),
                confirmation_status: ConfirmationStatus::Confirmed,
                source_run_id: None,
                revision: Revision::INITIAL,
                created_at: "2026-12-29T00:00:00Z".into(),
                updated_at: "2026-12-29T00:00:00Z".into(),
            },
            // 第 18 章插叙揭示第 12 章掌柜曾把卡夹回书里
            ForgeEvent {
                id: "evt_ch18_flashback".into(),
                work_id: work,
                plugin_id: OFFICIAL_TIMELINE_OBJECTS_PLUGIN_ID.into(),
                event_kind: "object_transfer".into(),
                title: "插叙：掌柜把借书卡夹回书里".into(),
                branch: "main".into(),
                story_order: Some(120),
                narrative_chapter_order: Some(18),
                participants: json!(["掌柜"]),
                state_changes: json!({
                    "objectRecordId": "rec_card",
                    "fromLocation": "抽屉",
                    "toLocation": "书里"
                }),
                confirmation_status: ConfirmationStatus::Confirmed,
                source_run_id: None,
                revision: Revision::INITIAL,
                created_at: "2026-12-29T00:00:00Z".into(),
                updated_at: "2026-12-29T00:00:00Z".into(),
            },
        ];

        // 截止第 14 章（盲读/读者视角）：不见第 18 章插叙，自动报告「抽屉 → 书里」缺口
        let blind_trace = query_object_trace("rec_card", &events, &[], "main", Some(14));
        assert_eq!(blind_trace.steps.len(), 2);
        assert_eq!(blind_trace.gaps.len(), 1);
        assert!(blind_trace.gaps[0].contains("抽屉"));
        assert!(blind_trace.gaps[0].contains("书里"));

        // 全书视角（无截止点）：按故事时间排为 90 -> 120 -> 140，交接缺口自动闭合！
        let full_trace = query_object_trace("rec_card", &events, &[], "main", None);
        assert_eq!(full_trace.steps.len(), 3);
        assert_eq!(full_trace.steps[1].event_id, "evt_ch18_flashback");
        assert!(full_trace.gaps.is_empty());
    }
}
