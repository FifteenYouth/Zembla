//! 上下文快照、PromptAssembly 冻结清单、Skill / Memory / Evidence / Index 契约。

use crate::harness::{
    capability::MaterialVisibility,
    identity::ScopeRef,
    ids::{
        ContextSnapshotId, EvidenceId, IndexRecordId, MemoryEntryId, MemoryProjectionId,
        PromptAssemblyId, Revision, SkillBindingId, SkillId, ToolGrantId, WorkId,
    },
};
use serde::{Deserialize, Serialize};

/// 作品某一时刻的修订标识。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WorkRevision {
    pub work_id: WorkId,
    pub revision: Revision,
    pub recorded_at: String,
}

/// 某次材料选择的版本、可见范围与来源清单（不授予权限）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ContextSnapshot {
    pub id: ContextSnapshotId,
    pub work_id: WorkId,
    pub work_revision: Revision,
    pub visibility: MaterialVisibility,
    pub evidence_ids: Vec<EvidenceId>,
    pub selected_paths: Vec<String>,
    pub created_at: String,
}

/// PromptAssembly 片段种类（与 `architecture-review.md` §5 对齐）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PromptSegmentKind {
    Protocol,
    EditorCore,
    Role,
    Assistant,
    Assignment,
    Memory,
    Skill,
    Goal,
    Material,
    Handoff,
    ToolCatalog,
}

/// 片段可见性。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum PromptVisibility {
    HostOnly,
    ModelVisible,
}

/// 片段缓存策略。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CachePolicy {
    Stable,
    Scoped,
    None,
}

/// 单个结构化提示词片段元数据。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PromptSegment {
    pub segment_id: String,
    pub kind: PromptSegmentKind,
    pub source_id: String,
    pub source_revision: Revision,
    pub priority: i32,
    pub visibility: PromptVisibility,
    pub cache_policy: CachePolicy,
    pub compressible: bool,
    pub text_hash: String,
    pub invalidated_by: Vec<String>,
}

/// 模型输入/输出预算记录。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct PromptBudget {
    pub input_limit: u32,
    pub reserved_output: u32,
    pub estimated_input: u32,
}

/// 实际发送给模型前的结构化装配清单（不含密钥与整份书稿拷贝）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PromptAssemblyManifest {
    pub prompt_assembly_id: PromptAssemblyId,
    pub protocol_revision: String,
    pub segments: Vec<PromptSegment>,
    pub context_snapshot_id: ContextSnapshotId,
    pub tool_grant_id: ToolGrantId,
    pub budget: PromptBudget,
    pub assembly_hash: String,
}

/// 技能触发方式。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SkillTriggerMode {
    Always,
    OnDemand,
    ManualOnly,
    StepRequired,
}

/// 技能定义（来源、归属与触发分离）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SkillDefinition {
    pub id: SkillId,
    pub owner_scope: ScopeRef,
    pub source_kind: String,
    pub name: String,
    pub description: String,
    pub command_slug: Option<String>,
    pub revision: Revision,
    pub content_hash: String,
}

/// 技能绑定（指定作用对象、版本、启停与优先级）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SkillBinding {
    pub id: SkillBindingId,
    pub skill_id: SkillId,
    pub skill_revision: Revision,
    pub target_scope: ScopeRef,
    pub trigger_mode: SkillTriggerMode,
    pub enabled: bool,
    pub required: bool,
    pub priority: i32,
    pub revision: Revision,
}

/// 分层记忆作用域（与 `memory-system.md` §2 对齐）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MemoryScopeKind {
    Author,
    Assistant,
    Work,
    WorkRole,
    Assignment,
    Goal,
    Thread,
}

/// 记忆条目状态（区分候选、有效、临时排除、待复核、替代与遗忘）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MemoryStatus {
    Candidate,
    Active,
    Excluded,
    NeedsReview,
    Superseded,
    Forgotten,
}

/// 持久化记忆条目。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MemoryEntry {
    pub id: MemoryEntryId,
    pub scope_kind: MemoryScopeKind,
    pub owner_id: String,
    pub topic: String,
    pub statement: String,
    pub source_kind: String,
    pub source_version: Option<String>,
    pub evidence_ids: Vec<EvidenceId>,
    pub status: MemoryStatus,
    pub revision: Revision,
    pub superseded_by: Option<MemoryEntryId>,
    pub created_at: String,
    pub updated_at: String,
}

/// 单次请求生成的只读记忆投影（不反向写回记忆库）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MemoryProjection {
    pub id: MemoryProjectionId,
    pub target_scope: ScopeRef,
    pub included_entries: Vec<(MemoryEntryId, Revision)>,
    pub excluded_entries: Vec<MemoryEntryId>,
    pub generated_at: String,
}

/// 可核对出处的证据引用。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Evidence {
    pub id: EvidenceId,
    pub work_id: WorkId,
    pub source_path: Option<String>,
    pub source_version: String,
    pub excerpt_hash: String,
    pub byte_range: Option<(u64, u64)>,
    pub recorded_at: String,
}

/// 作品目录与对象索引记录（仅引路，不直接替代正文核实）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct IndexRecord {
    pub id: IndexRecordId,
    pub work_id: WorkId,
    pub record_kind: String,
    pub canonical_name: String,
    pub aliases: Vec<String>,
    pub source_version: Revision,
    pub stale: bool,
    pub updated_at: String,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn prompt_assembly_manifest_roundtrips_cleanly() {
        let manifest = PromptAssemblyManifest {
            prompt_assembly_id: PromptAssemblyId::generate(),
            protocol_revision: "v1".into(),
            segments: vec![
                PromptSegment {
                    segment_id: "seg-protocol".into(),
                    kind: PromptSegmentKind::Protocol,
                    source_id: "host:protocol".into(),
                    source_revision: Revision::INITIAL,
                    priority: 100,
                    visibility: PromptVisibility::ModelVisible,
                    cache_policy: CachePolicy::Stable,
                    compressible: false,
                    text_hash: "abc123".into(),
                    invalidated_by: vec!["protocol:v1".into()],
                },
                PromptSegment {
                    segment_id: "seg-editor-core".into(),
                    kind: PromptSegmentKind::EditorCore,
                    source_id: "host:editor-core".into(),
                    source_revision: Revision::INITIAL,
                    priority: 95,
                    visibility: PromptVisibility::ModelVisible,
                    cache_policy: CachePolicy::Stable,
                    compressible: false,
                    text_hash: "def456".into(),
                    invalidated_by: vec!["editor-core:v1".into()],
                },
            ],
            context_snapshot_id: ContextSnapshotId::generate(),
            tool_grant_id: ToolGrantId::generate(),
            budget: PromptBudget {
                input_limit: 24576,
                reserved_output: 6144,
                estimated_input: 3200,
            },
            assembly_hash: "hash-001".into(),
        };

        let json = serde_json::to_string(&manifest).unwrap();
        let decoded: PromptAssemblyManifest = serde_json::from_str(&json).unwrap();
        assert_eq!(decoded, manifest);
        assert!(json.contains("model-visible"));
        assert!(json.contains("editor_core"));
    }
}
