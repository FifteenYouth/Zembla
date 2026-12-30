//! 新一代编辑室 Harness、上下文池、偏好覆盖、迁移与最小 Forge 的 Tauri 命令薄层。
//!
//! 仅做参数校验与 DTO 转换，全部业务逻辑与持久化均在 `zembla-core` / `zembla-storage` 中完成。
//! 所有涉及当前作品的命令都会在进入 `spawn_blocking` 前先克隆 `Arc<WorkDb>` 与 `Manifest` 并立即释放
//! `services.manager` 互斥锁，杜绝与 `file_open` / `file_save` / `work_open` 发生锁竞争。

use crate::{
    error::{AppError, ErrorCode},
    state::WorkServices,
};
use serde::{Deserialize, Serialize};
use specta::Type;
use std::{
    path::PathBuf,
    sync::Arc,
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, Manager, State};
use zembla_core::{
    harness::{
        capability::{ApprovalMode, MaterialVisibility},
        context::{
            MemoryEntry, MemoryScopeKind, MemoryStatus, SkillBinding, SkillDefinition,
            SkillTriggerMode,
        },
        forge_engine::{
            ConfirmationStatus, ForgeEvent, OFFICIAL_TIMELINE_OBJECTS_PLUGIN_ID,
            ProvenanceTargetKind,
        },
        identity::{
            Assistant, EntityLifecycleStatus, RoleKind, RoleTemplate, ScopeKind, ScopeRef, Studio,
            WorkRole,
        },
        ids::{
            ApprovalDecisionId, ArtifactId, AssignmentId, AssistantId, AttemptId, CapabilityId,
            ChangeSetId, ContextSnapshotId, EventId, EvidenceId, IdempotencyKey,
            InstanceGeneration, MemoryEntryId, OperationId, PromptAssemblyId, Revision,
            RoleTemplateId, SkillBindingId, SkillId, StepId, StudioId, ToolGrantId, WorkId,
            WorkInstanceId, WorkRoleId, WorkflowRunId,
        },
        prompt_assembly::blake3_hex,
        runtime::{
            ApprovalDecision, ApprovalOutcome, Artifact, AttemptStatus, ChangeSet, ChangeSetStatus,
            HarnessEvent, StepStatus, WorkflowAttempt, WorkflowBaseline, WorkflowRun,
            WorkflowRunStatus, WorkflowStep,
        },
        skills_memory::{MemoryRecordInput, SkillCatalogEntry},
    },
    work::Manifest,
};
use zembla_storage::{
    context_pool::{
        OpenQuestionRecord, answer_open_question, create_open_question, list_open_questions,
        list_work_memories, list_work_skill_bindings, query_scoped_index,
        update_work_memory_status, upsert_work_memory, upsert_work_skill_binding,
    },
    db::WorkDb,
    forge_engine::{AttachProvenanceRequest, ForgePluginHost},
    harness_store::{
        IdempotentCreate, IdempotentStaffInput, StepTransition, UpdateWorkRoleInput,
        append_harness_event, cancel_workflow_run, create_approval_request, create_assignment,
        create_change_set, create_work_role, create_workflow_attempt, create_workflow_run,
        create_workflow_step, decide_approval, get_attempt, get_book_preferences, get_workflow_run,
        list_approvals, list_artifacts, list_assignments, list_attempts, list_change_sets,
        list_harness_events, list_migration_runs, list_reconciling_change_sets, list_work_roles,
        list_workflow_steps, pause_workflow_run, reassign_step, reconcile_interrupted_runs,
        resume_workflow_run, save_artifact, save_book_preferences, staff_role_idempotent,
        transition_attempt_status, transition_step_status, transition_workflow_run_status,
        update_change_set_status, update_work_role,
    },
    migration::{
        ExecuteMigrationParams, MigrationRollbackLedger, execute_legacy_migration,
        preview_legacy_migration, rollback_legacy_migration,
    },
    studio_db::StudioDb,
    work_fs::WorkRoot,
};

const DEFAULT_STUDIO_ID: &str = "stu_01ZEMBLADEFAULTSTUDIO00000";

fn now_iso_stamp() -> String {
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    format!("ts-{secs}")
}

type ActiveWorkSessionTuple = (
    PathBuf,
    Arc<WorkDb>,
    Manifest,
    WorkId,
    WorkInstanceId,
    InstanceGeneration,
);

fn active_work_session(services: &WorkServices) -> Result<ActiveWorkSessionTuple, AppError> {
    let mgr = services
        .manager
        .lock()
        .map_err(|_| AppError::new(ErrorCode::Internal, "作品状态暂时不可用。"))?;
    let active = mgr
        .active()
        .ok_or_else(|| AppError::new(ErrorCode::NotFound, "当前没有打开的作品。"))?;
    let root_path = mgr
        .active_path()
        .ok_or_else(|| AppError::new(ErrorCode::NotFound, "无法获取当前作品目录。"))?
        .clone();
    let db = Arc::clone(active.db());
    let manifest = active.manifest().clone();
    let work_id = WorkId::parse(&manifest.id)
        .map_err(|err| AppError::new(ErrorCode::Internal, err.to_string()))?;
    let inst_id = active.instance_id().clone();
    let inst_gen = active.instance_generation();
    Ok((root_path, db, manifest, work_id, inst_id, inst_gen))
}

fn active_work_handle(
    services: &WorkServices,
) -> Result<(PathBuf, Arc<WorkDb>, Manifest, WorkId), AppError> {
    let (root_path, db, manifest, work_id, _, _) = active_work_session(services)?;
    Ok((root_path, db, manifest, work_id))
}

fn desk_session(
    services: &WorkServices,
    expected_work_id: &str,
    write: bool,
) -> Result<
    (
        PathBuf,
        Arc<WorkDb>,
        WorkId,
        WorkInstanceId,
        InstanceGeneration,
    ),
    AppError,
> {
    let mgr = services
        .manager
        .lock()
        .map_err(|_| AppError::new(ErrorCode::Internal, "作品状态暂时不可用。"))?;
    let work = mgr
        .active()
        .filter(|w| w.manifest().id == expected_work_id && !(write && w.read_only()))
        .ok_or_else(|| AppError::new(ErrorCode::Conflict, "作品已切换或不可写。"))?;
    let root_path = mgr
        .active_path()
        .ok_or_else(|| AppError::new(ErrorCode::NotFound, "无法获取当前作品目录。"))?
        .clone();
    Ok((
        root_path,
        Arc::clone(work.db()),
        WorkId::parse(expected_work_id)
            .map_err(|e| AppError::new(ErrorCode::Parse, e.to_string()))?,
        work.instance_id().clone(),
        work.instance_generation(),
    ))
}

fn open_studio_db(app: &AppHandle, services: &WorkServices) -> Result<Arc<StudioDb>, AppError> {
    if let Some(existing) = services.studio_db.get() {
        return Ok(Arc::clone(existing));
    }
    let dir = app.path().app_config_dir().map_err(|err| {
        AppError::new(ErrorCode::Internal, "无法定位编辑室配置目录。").with_detail(err.to_string())
    })?;
    std::fs::create_dir_all(&dir).map_err(|err| {
        AppError::new(ErrorCode::Io, "无法创建编辑室配置目录。").with_detail(err.to_string())
    })?;
    let db_path = dir.join("studio.db");
    let db = Arc::new(StudioDb::open(&db_path)?);
    let _ = services.studio_db.set(Arc::clone(&db));
    Ok(Arc::clone(services.studio_db.get().unwrap_or(&db)))
}

fn ensure_default_studio(studio_db: &StudioDb) -> Result<Studio, AppError> {
    let studio_id = StudioId::parse(DEFAULT_STUDIO_ID)
        .map_err(|err| AppError::new(ErrorCode::Internal, err.to_string()))?;
    if let Some(existing) = studio_db.get_studio(&studio_id)? {
        return Ok(existing);
    }
    let now = now_iso_stamp();
    let studio = Studio {
        id: studio_id.clone(),
        name: "我的编辑室".into(),
        revision: Revision::INITIAL,
        created_at: now.clone(),
        updated_at: now.clone(),
    };
    studio_db.upsert_studio(&studio)?;

    // 首次启动按 studio-library.md §3 仅初始化两位默认成员：主编 Folio 与创造助手 Atlas
    if studio_db.list_assistants(&studio_id)?.is_empty() {
        for (name, inst) in [
            (
                "Folio",
                "主编：统筹创作目标、检查基本岗位空缺、按需追问与整体验收。",
            ),
            (
                "Atlas",
                "创造助手：协助定制岗位、协作方式、Skill 指南与 Forge 工具卡片。",
            ),
        ] {
            let aid = AssistantId::generate();
            studio_db.create_assistant(&Assistant {
                persona_doc_path: Assistant::default_persona_doc_path(&aid),
                id: aid,
                studio_id: studio_id.clone(),
                display_name: name.into(),
                persona_revision: Revision::INITIAL,
                personal_instructions: inst.into(),
                default_model_ref: None,
                status: EntityLifecycleStatus::Active,
                revision: Revision::INITIAL,
                created_at: now.clone(),
                updated_at: now.clone(),
            })?;
        }
    }
    Ok(studio)
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct AssistantDto {
    pub personal_persona: String,
    pub id: String,
    pub display_name: String,
    pub persona_doc_path: String,
    pub personal_instructions: String,
    pub status: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct StudioWorkItemDto {
    pub work_id: String,
    pub title: String,
    pub path: String,
    pub pinned: bool,
}

fn scope_kind_snake(kind: ScopeKind) -> &'static str {
    match kind {
        ScopeKind::Studio => "studio",
        ScopeKind::Work => "work",
        ScopeKind::WorkInstance => "work_instance",
        ScopeKind::Assistant => "assistant",
        ScopeKind::RoleTemplate => "role_template",
        ScopeKind::WorkRole => "work_role",
        ScopeKind::Assignment => "assignment",
        ScopeKind::WorkflowRun => "workflow_run",
        ScopeKind::Step => "step",
        ScopeKind::Thread => "thread",
    }
}

fn memory_scope_kind_snake(kind: MemoryScopeKind) -> &'static str {
    match kind {
        MemoryScopeKind::Author => "author",
        MemoryScopeKind::Assistant => "assistant",
        MemoryScopeKind::Work => "work",
        MemoryScopeKind::WorkRole => "work_role",
        MemoryScopeKind::Assignment => "assignment",
        MemoryScopeKind::Goal => "goal",
        MemoryScopeKind::Thread => "thread",
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct SkillItemDto {
    pub owner_scope_id: String,
    pub id: String,
    pub name: String,
    pub description: String,
    pub source_kind: String,
    pub owner_scope_kind: String,
    pub command_slug: Option<String>,
    pub trigger_mode: String,
    pub enabled: bool,
    pub required: bool,
    pub priority: i32,
    pub revision: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct MemoryItemDto {
    pub id: String,
    pub scope_kind: String,
    pub owner_id: String,
    pub topic: String,
    pub statement: String,
    pub status: String,
    pub revision: u32,
    pub disclosure_chapter_order: Option<u32>,
    pub spoiler_sensitive: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct StudioOverviewDto {
    pub default_assistant_id: Option<String>,
    pub studio_id: String,
    pub studio_name: String,
    pub assistants: Vec<AssistantDto>,
    pub works: Vec<StudioWorkItemDto>,
    pub skills: Vec<SkillItemDto>,
    pub memories: Vec<MemoryItemDto>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct WorkRoleDto {
    pub role_template_id: Option<String>,
    pub id: String,
    pub parent_work_role_id: Option<String>,
    pub name: String,
    pub kind: String,
    pub responsibilities: String,
    pub custom_prompt: String,
    pub deliverable_spec: String,
    pub status: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct AssignmentDto {
    pub custom_instructions: String,
    pub id: String,
    pub work_role_id: String,
    pub assistant_id: String,
    pub slot_key: String,
    pub display_alias: Option<String>,
    pub status: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct WorkflowStepDto {
    pub id: String,
    pub step_key: String,
    pub title: String,
    pub work_role_id: Option<String>,
    pub assignment_id: Option<String>,
    pub status: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct OpenQuestionDto {
    pub id: String,
    pub run_id: String,
    pub topic_key: String,
    pub prompt: String,
    pub options: Vec<String>,
    pub recommended_option: Option<String>,
    pub status: String,
    pub answer_text: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct WorkflowRunDto {
    pub id: String,
    pub work_id: String,
    pub goal_text: String,
    pub status: String,
    pub checkpoint_seq: u32,
    pub steps: Vec<WorkflowStepDto>,
    pub open_questions: Vec<OpenQuestionDto>,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct ForgePluginDto {
    pub plugin_id: String,
    pub name: String,
    pub version: u32,
    pub status: String,
    pub description: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct ForgeProvenanceDto {
    pub id: String,
    pub plugin_id: String,
    pub target_kind: String,
    pub target_id: String,
    pub source_path: String,
    pub excerpt_text: String,
    pub stale: bool,
    pub stale_reason: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct ForgeEventItemDto {
    pub id: String,
    pub plugin_id: String,
    pub event_kind: String,
    pub title: String,
    pub story_order: Option<i32>,
    pub narrative_chapter_order: Option<u32>,
    pub confirmation_status: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct ForgeRecordItemDto {
    pub id: String,
    pub plugin_id: String,
    pub record_type: String,
    pub title: String,
    pub story_order: Option<i32>,
    pub narrative_chapter_order: Option<u32>,
    pub confirmation_status: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct ForgeItemsDto {
    pub work_id: String,
    pub installed: bool,
    pub events: Vec<ForgeEventItemDto>,
    pub records: Vec<ForgeRecordItemDto>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct HarnessPreferencesDto {
    pub studio_prefs_json: String,
    pub book_prefs_json: Option<String>,
    pub active_work_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct WorkHarnessOverviewDto {
    pub work_id: String,
    pub roles: Vec<WorkRoleDto>,
    pub assignments: Vec<AssignmentDto>,
    pub runs: Vec<WorkflowRunDto>,
    pub skill_bindings: Vec<SkillItemDto>,
    pub memories: Vec<MemoryItemDto>,
    pub forge_plugins: Vec<ForgePluginDto>,
    pub forge_record_count: u32,
    pub forge_event_count: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct MigrationPreviewDto {
    pub work_id: String,
    pub markdown_file_count: u32,
    pub legacy_profile_count: u32,
    pub legacy_skill_count: u32,
    pub legacy_conversation_count: u32,
    pub legacy_papyrus_count: u32,
    pub legacy_decision_count: u32,
    pub review_item_count: u32,
}

#[derive(Debug, Clone, Deserialize, Type)]
pub struct CreateWorkflowStepInput {
    pub step_key: String,
    pub title: String,
    pub work_role_id: Option<String>,
    pub assignment_id: Option<String>,
    #[serde(default)]
    pub depends_on: Vec<String>,
}

fn role_to_dto(r: WorkRole) -> WorkRoleDto {
    WorkRoleDto {
        role_template_id: r.role_template_id.map(|id| id.as_str().to_owned()),
        id: r.id.as_str().to_owned(),
        parent_work_role_id: r.parent_work_role_id.map(|id| id.as_str().to_owned()),
        name: r.name,
        kind: if r.kind == RoleKind::EditorInChief {
            "editor_in_chief".into()
        } else {
            "standard".into()
        },
        responsibilities: r.responsibilities,
        custom_prompt: r.custom_prompt,
        deliverable_spec: r.deliverable_spec,
        status: format!("{:?}", r.status).to_lowercase(),
    }
}

/// 读取编辑室全局概览（无作品时也可正常读取，自动初始化 Folio 与 Atlas）。
#[tauri::command]
#[specta::specta]
pub async fn harness_studio_overview(
    app: AppHandle,
    services: State<'_, WorkServices>,
) -> Result<StudioOverviewDto, AppError> {
    let studio_db = open_studio_db(&app, &services)?;
    let settings = super::work::settings(&app, &services)?;
    super::agent::blocking(move || {
        let studio = ensure_default_studio(&studio_db)?;
        let assistants = studio_db
            .list_assistants(&studio.id)?
            .into_iter()
            .map(|a| {
                Ok(AssistantDto {
                    personal_persona: studio_db.assistant_persona(&studio.id, &a.id)?,
                    id: a.id.as_str().to_owned(),
                    display_name: a.display_name,
                    persona_doc_path: a.persona_doc_path,
                    personal_instructions: a.personal_instructions,
                    status: format!("{:?}", a.status).to_lowercase(),
                })
            })
            .collect::<Result<Vec<_>, AppError>>()?;
        let skills = studio_db
            .list_skill_definitions(&studio.id)?
            .into_iter()
            .map(|s| SkillItemDto {
                id: s.definition.id.as_str().to_owned(),
                name: s.definition.name,
                description: s.definition.description,
                source_kind: s.definition.source_kind,
                owner_scope_id: s.definition.owner_scope.id,
                owner_scope_kind: scope_kind_snake(s.definition.owner_scope.kind).to_owned(),
                command_slug: s.definition.command_slug,
                trigger_mode: "on_demand".into(),
                enabled: s.source_enabled,
                required: false,
                priority: 0,
                revision: u32::try_from(s.definition.revision.value()).unwrap_or(1),
            })
            .collect();
        let memories = studio_db
            .list_studio_memories(&studio.id)?
            .into_iter()
            .map(|m| MemoryItemDto {
                id: m.entry.id.as_str().to_owned(),
                scope_kind: memory_scope_kind_snake(m.entry.scope_kind).to_owned(),
                owner_id: m.entry.owner_id,
                topic: m.entry.topic,
                statement: m.entry.statement,
                status: format!("{:?}", m.entry.status).to_lowercase(),
                revision: u32::try_from(m.entry.revision.value()).unwrap_or(1),
                disclosure_chapter_order: m.disclosure_chapter_order,
                spoiler_sensitive: m.spoiler_sensitive,
            })
            .collect();
        let works = settings
            .recent_works()
            .unwrap_or_default()
            .into_iter()
            .map(|w| StudioWorkItemDto {
                work_id: w.id,
                title: w.title,
                path: w.path,
                pinned: false,
            })
            .collect();
        Ok(StudioOverviewDto {
            default_assistant_id: studio_db.default_assistant_id(&studio.id)?,
            studio_id: studio.id.as_str().to_owned(),
            studio_name: studio.name,
            assistants,
            works,
            skills,
            memories,
        })
    })
    .await
}

/// 在编辑室中创建一位新的独立助手（允许重名，独立 `PERSONA.md` 路径）。
#[tauri::command]
#[specta::specta]
pub async fn harness_create_assistant(
    app: AppHandle,
    services: State<'_, WorkServices>,
    display_name: String,
    personal_instructions: String,
) -> Result<AssistantDto, AppError> {
    if display_name.trim().is_empty() {
        return Err(AppError::new(ErrorCode::Parse, "助手名称不能为空。"));
    }
    let studio_db = open_studio_db(&app, &services)?;
    super::agent::blocking(move || {
        let studio = ensure_default_studio(&studio_db)?;
        let now = now_iso_stamp();
        let aid = AssistantId::generate();
        let assistant = Assistant {
            persona_doc_path: Assistant::default_persona_doc_path(&aid),
            id: aid,
            studio_id: studio.id,
            display_name: display_name.trim().to_owned(),
            persona_revision: Revision::INITIAL,
            personal_instructions: personal_instructions.trim().to_owned(),
            default_model_ref: None,
            status: EntityLifecycleStatus::Active,
            revision: Revision::INITIAL,
            created_at: now.clone(),
            updated_at: now,
        };
        studio_db.create_assistant(&assistant)?;
        Ok(AssistantDto {
            personal_persona: String::new(),
            id: assistant.id.as_str().to_owned(),
            display_name: assistant.display_name,
            persona_doc_path: assistant.persona_doc_path,
            personal_instructions: assistant.personal_instructions,
            status: "active".into(),
        })
    })
    .await
}

/// 更新编辑室中已有助手的名称与个人工作指令。
#[tauri::command]
#[specta::specta]
pub async fn harness_update_assistant(
    app: AppHandle,
    services: State<'_, WorkServices>,
    assistant_id: String,
    display_name: String,
    personal_instructions: String,
    personal_persona: Option<String>,
) -> Result<AssistantDto, AppError> {
    let parsed_id = AssistantId::parse(assistant_id)
        .map_err(|err| AppError::new(ErrorCode::Parse, err.to_string()))?;
    let studio_db = open_studio_db(&app, &services)?;
    super::agent::blocking(move || {
        let studio = ensure_default_studio(&studio_db)?;
        let updated = studio_db.update_assistant(
            &studio.id,
            &parsed_id,
            &display_name,
            &personal_instructions,
            personal_persona.as_deref(),
            &now_iso_stamp(),
        )?;
        Ok(AssistantDto {
            personal_persona: studio_db.assistant_persona(&studio.id, &parsed_id)?,
            id: updated.id.as_str().to_owned(),
            display_name: updated.display_name,
            persona_doc_path: updated.persona_doc_path,
            personal_instructions: updated.personal_instructions,
            status: format!("{:?}", updated.status).to_lowercase(),
        })
    })
    .await
}

/// 在编辑室技能库中保存一条跨书可复用技能。
#[tauri::command]
#[specta::specta]
pub async fn harness_save_studio_skill(
    app: AppHandle,
    services: State<'_, WorkServices>,
    name: String,
    description: String,
    body: String,
    command_slug: Option<String>,
) -> Result<SkillItemDto, AppError> {
    if name.trim().is_empty() {
        return Err(AppError::new(ErrorCode::Parse, "技能名称不能为空。"));
    }
    let studio_db = open_studio_db(&app, &services)?;
    super::agent::blocking(move || {
        let studio = ensure_default_studio(&studio_db)?;
        let now = now_iso_stamp();
        let skill_id = SkillId::generate();
        let hash = blake3_hex(&body);
        let entry = SkillCatalogEntry {
            definition: SkillDefinition {
                id: skill_id.clone(),
                owner_scope: ScopeRef::studio(&studio.id),
                source_kind: "studio".into(),
                name: name.trim().to_owned(),
                description: description.trim().to_owned(),
                command_slug: command_slug
                    .map(|s| s.trim().to_owned())
                    .filter(|s| !s.is_empty()),
                revision: Revision::INITIAL,
                content_hash: hash,
            },
            body,
            applicable_task_types: vec![],
            anti_examples: vec![],
            required_capabilities: vec![],
            source_enabled: true,
            disclosure_chapter_order: None,
            contains_spoiler_context: false,
        };
        studio_db.upsert_skill_definition(&studio.id, &entry, &now, &now)?;
        Ok(SkillItemDto {
            id: skill_id.as_str().to_owned(),
            name: entry.definition.name,
            description: entry.definition.description,
            source_kind: entry.definition.source_kind,
            owner_scope_kind: "studio".into(),
            owner_scope_id: studio.id.as_str().to_owned(),
            command_slug: entry.definition.command_slug,
            trigger_mode: "on_demand".into(),
            enabled: true,
            required: false,
            priority: 0,
            revision: 1,
        })
    })
    .await
}

/// 在编辑室记忆库中保存一条作者或助手级跨书偏好。
#[tauri::command]
#[specta::specta]
pub async fn harness_save_studio_memory(
    app: AppHandle,
    services: State<'_, WorkServices>,
    scope_kind: String,
    owner_id: String,
    topic: String,
    statement: String,
) -> Result<MemoryItemDto, AppError> {
    if topic.trim().is_empty() || statement.trim().is_empty() {
        return Err(AppError::new(ErrorCode::Parse, "记忆主题与内容不能为空。"));
    }
    let parsed_scope = match scope_kind.as_str() {
        "author" => MemoryScopeKind::Author,
        "assistant" => MemoryScopeKind::Assistant,
        _ => {
            return Err(AppError::new(
                ErrorCode::Parse,
                "编辑室记忆仅支持 author 或 assistant 作用域。",
            ));
        }
    };
    let studio_db = open_studio_db(&app, &services)?;
    super::agent::blocking(move || {
        let studio = ensure_default_studio(&studio_db)?;
        let now = now_iso_stamp();
        let mem_id = MemoryEntryId::generate();
        let resolved_owner =
            if parsed_scope == MemoryScopeKind::Author && owner_id.trim().is_empty() {
                studio.id.as_str().to_owned()
            } else {
                owner_id.trim().to_owned()
            };
        let record = MemoryRecordInput {
            entry: MemoryEntry {
                id: mem_id.clone(),
                scope_kind: parsed_scope,
                owner_id: resolved_owner.clone(),
                topic: topic.trim().to_owned(),
                statement: statement.trim().to_owned(),
                source_kind: "author_explicit".into(),
                source_version: None,
                evidence_ids: vec![],
                status: MemoryStatus::Active,
                revision: Revision::INITIAL,
                superseded_by: None,
                created_at: now.clone(),
                updated_at: now,
            },
            work_id: None,
            applicable_task_types: vec![],
            condition_key: None,
            disclosure_chapter_order: None,
            spoiler_sensitive: false,
            excluded_in_current_scope: false,
        };
        studio_db.upsert_studio_memory(&studio.id, &record)?;
        Ok(MemoryItemDto {
            id: mem_id.as_str().to_owned(),
            scope_kind,
            owner_id: resolved_owner,
            topic: record.entry.topic,
            statement: record.entry.statement,
            status: "active".into(),
            revision: 1,
            disclosure_chapter_order: None,
            spoiler_sensitive: false,
        })
    })
    .await
}

/// 遗忘一条编辑室记忆（清空正文并保留去重墓碑）。
#[tauri::command]
#[specta::specta]
pub async fn harness_forget_studio_memory(
    app: AppHandle,
    services: State<'_, WorkServices>,
    memory_id: String,
) -> Result<(), AppError> {
    let mem_id = MemoryEntryId::parse(memory_id)
        .map_err(|err| AppError::new(ErrorCode::Parse, err.to_string()))?;
    let studio_db = open_studio_db(&app, &services)?;
    super::agent::blocking(move || {
        let studio = ensure_default_studio(&studio_db)?;
        studio_db.forget_studio_memory(&studio.id, &mem_id, &now_iso_stamp())?;
        Ok(())
    })
    .await
}

/// 读取编辑室级默认偏好与（若有活动作品）当前作品的本书偏好覆盖。
#[tauri::command]
#[specta::specta]
pub async fn harness_get_preferences(
    app: AppHandle,
    services: State<'_, WorkServices>,
) -> Result<HarnessPreferencesDto, AppError> {
    let studio_db = open_studio_db(&app, &services)?;
    let active_work = active_work_handle(&services).ok();
    super::agent::blocking(move || {
        let studio = ensure_default_studio(&studio_db)?;
        let studio_prefs_json = studio_db.get_studio_preferences(&studio.id)?;
        let (book_prefs_json, active_work_id) = match active_work {
            Some((_, db, _, work_id)) => (
                Some(get_book_preferences(&db, &work_id)?),
                Some(work_id.as_str().to_owned()),
            ),
            None => (None, None),
        };
        Ok(HarnessPreferencesDto {
            studio_prefs_json,
            book_prefs_json,
            active_work_id,
        })
    })
    .await
}

/// 保存编辑室级默认偏好（不改写各本书的独立覆盖）。
#[tauri::command]
#[specta::specta]
pub async fn harness_save_studio_preferences(
    app: AppHandle,
    services: State<'_, WorkServices>,
    prefs_json: String,
) -> Result<(), AppError> {
    let studio_db = open_studio_db(&app, &services)?;
    super::agent::blocking(move || {
        let studio = ensure_default_studio(&studio_db)?;
        studio_db.save_studio_preferences(&studio.id, &prefs_json, &now_iso_stamp())?;
        Ok(())
    })
    .await
}

/// 保存指定作品的单书偏好覆盖（严格校验 `expected_work_id`，目标失联或已切换时拒绝保存）。
#[tauri::command]
#[specta::specta]
pub async fn harness_save_book_preferences(
    services: State<'_, WorkServices>,
    expected_work_id: String,
    prefs_json: String,
) -> Result<(), AppError> {
    let (_, db, _, work_id) = active_work_handle(&services)?;
    if work_id.as_str() != expected_work_id {
        return Err(AppError::new(
            ErrorCode::Conflict,
            "目标作品已关闭或已切换，已停止保存本书偏好，未改写其他作品。",
        ));
    }
    super::agent::blocking(move || {
        save_book_preferences(&db, &work_id, &prefs_json, &now_iso_stamp())?;
        Ok(())
    })
    .await
}

/// 读取当前活动作品的 Harness 岗位、任职、工作流运行、技能绑定、记忆与 Forge 概览。
#[tauri::command]
#[specta::specta]
pub async fn harness_work_overview(
    services: State<'_, WorkServices>,
) -> Result<WorkHarnessOverviewDto, AppError> {
    let (_, db, _, work_id) = active_work_handle(&services)?;
    super::agent::blocking(move || {
        let roles = list_work_roles(&db, &work_id)?
            .into_iter()
            .map(role_to_dto)
            .collect();

        let assignments = list_assignments(&db, &work_id)?
            .into_iter()
            .map(|a| AssignmentDto {
                id: a.id.as_str().to_owned(),
                work_role_id: a.work_role_id.as_str().to_owned(),
                assistant_id: a.assistant_id.as_str().to_owned(),
                slot_key: a.slot_key,
                display_alias: a.display_alias,
                custom_instructions: a.custom_instructions,
                status: format!("{:?}", a.status).to_lowercase(),
            })
            .collect();

        let run_rows: Vec<(String, String, String, i64, String)> = db.with_conn(|conn| {
            let mut stmt = conn.prepare(
                "SELECT id, goal_text, status, checkpoint_seq, updated_at
                 FROM workflow_runs
                 WHERE work_id = ?1
                 ORDER BY updated_at DESC, id DESC
                 LIMIT 20",
            )?;
            let rows = stmt.query_map([work_id.as_str()], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, i64>(3)?,
                    r.get::<_, String>(4)?,
                ))
            })?;
            let mut out = Vec::new();
            for row in rows {
                out.push(row?);
            }
            Ok(out)
        })?;

        let mut runs = Vec::with_capacity(run_rows.len());
        for (run_id_str, goal_text, status, cp, updated_at) in run_rows {
            let run_id = WorkflowRunId::parse(&run_id_str)
                .map_err(|err| AppError::new(ErrorCode::Internal, err.to_string()))?;
            let steps = list_workflow_steps(&db, &run_id)?
                .into_iter()
                .map(|s| WorkflowStepDto {
                    id: s.id.as_str().to_owned(),
                    step_key: s.step_key,
                    title: s.title,
                    work_role_id: s.work_role_id.map(|id| id.as_str().to_owned()),
                    assignment_id: s.assignment_id.map(|id| id.as_str().to_owned()),
                    status: s.status.as_str().to_owned(),
                })
                .collect();
            let open_questions = list_open_questions(&db, &work_id, &run_id)?
                .into_iter()
                .map(|q| OpenQuestionDto {
                    id: q.id,
                    run_id: q.run_id.as_str().to_owned(),
                    topic_key: q.topic_key,
                    prompt: q.prompt,
                    options: q.options,
                    recommended_option: q.recommended_option,
                    status: q.status,
                    answer_text: q.answer_text,
                })
                .collect();
            runs.push(WorkflowRunDto {
                id: run_id_str,
                work_id: work_id.as_str().to_owned(),
                goal_text,
                status,
                checkpoint_seq: u32::try_from(cp).unwrap_or(0),
                steps,
                open_questions,
                updated_at,
            });
        }

        let skill_bindings = list_work_skill_bindings(&db, &work_id)?
            .into_iter()
            .map(|b| SkillItemDto {
                id: b.skill_id.as_str().to_owned(),
                name: b.skill_id.as_str().to_owned(),
                description: format!("绑定目标：{:?}", b.target_scope.kind),
                source_kind: "work_binding".into(),
                owner_scope_id: b.target_scope.id,
                owner_scope_kind: scope_kind_snake(b.target_scope.kind).to_owned(),
                command_slug: None,
                trigger_mode: format!("{:?}", b.trigger_mode).to_lowercase(),
                enabled: b.enabled,
                required: b.required,
                priority: b.priority,
                revision: u32::try_from(b.skill_revision.value()).unwrap_or(1),
            })
            .collect();

        let memories = list_work_memories(&db, &work_id)?
            .into_iter()
            .map(|m| MemoryItemDto {
                id: m.entry.id.as_str().to_owned(),
                scope_kind: memory_scope_kind_snake(m.entry.scope_kind).to_owned(),
                owner_id: m.entry.owner_id,
                topic: m.entry.topic,
                statement: m.entry.statement,
                status: format!("{:?}", m.entry.status).to_lowercase(),
                revision: u32::try_from(m.entry.revision.value()).unwrap_or(1),
                disclosure_chapter_order: m.disclosure_chapter_order,
                spoiler_sensitive: m.spoiler_sensitive,
            })
            .collect();

        let forge_host = ForgePluginHost::new(&db, &work_id);
        let mut forge_plugins = Vec::new();
        if let Some(p) = forge_host.get_plugin(OFFICIAL_TIMELINE_OBJECTS_PLUGIN_ID)? {
            forge_plugins.push(ForgePluginDto {
                plugin_id: p.plugin_id,
                name: p.manifest.name,
                version: p.manifest.version,
                status: p.status,
                description: p.manifest.description,
            });
        }
        let forge_record_count = u32::try_from(forge_host.list_records(None)?.len()).unwrap_or(0);
        let forge_event_count = u32::try_from(forge_host.list_events(None)?.len()).unwrap_or(0);

        Ok(WorkHarnessOverviewDto {
            work_id: work_id.as_str().to_owned(),
            roles,
            assignments,
            runs,
            skill_bindings,
            memories,
            forge_plugins,
            forge_record_count,
            forge_event_count,
        })
    })
    .await
}

/// 在指定可写作品创建一条新的自定义岗位（严格校验目标作品 ID 与可写性）。
#[tauri::command]
#[specta::specta]
pub async fn harness_create_work_role(
    services: State<'_, WorkServices>,
    expected_work_id: String,
    name: String,
    kind: String,
    responsibilities: String,
    deliverable_spec: String,
    parent_work_role_id: Option<String>,
) -> Result<WorkRoleDto, AppError> {
    if name.trim().is_empty() {
        return Err(AppError::new(ErrorCode::Parse, "岗位名称不能为空。"));
    }
    let role_kind = match kind.as_str() {
        "editor_in_chief" => RoleKind::EditorInChief,
        "standard" => RoleKind::Standard,
        _ => return Err(AppError::new(ErrorCode::Parse, "未知的岗位类型。")),
    };
    let parsed_parent = parent_work_role_id
        .filter(|s| !s.trim().is_empty())
        .map(WorkRoleId::parse)
        .transpose()
        .map_err(|err| AppError::new(ErrorCode::Parse, err.to_string()))?;
    let (_, db, work_id, _, _) = desk_session(&services, &expected_work_id, true)?;
    super::agent::blocking(move || {
        let now = now_iso_stamp();
        let role = WorkRole {
            id: WorkRoleId::generate(),
            work_id: work_id.clone(),
            role_template_id: None,
            template_revision: None,
            parent_work_role_id: parsed_parent,
            name: name.trim().to_owned(),
            kind: role_kind,
            responsibilities: responsibilities.trim().to_owned(),
            custom_prompt: String::new(),
            deliverable_spec: deliverable_spec.trim().to_owned(),
            handoff_summary: String::new(),
            status: EntityLifecycleStatus::Active,
            revision: Revision::INITIAL,
            created_at: now.clone(),
            updated_at: now,
        };
        create_work_role(&db, &work_id, &role)?;
        Ok(role_to_dto(role))
    })
    .await
}

#[derive(Debug, Clone, Deserialize, Type)]
pub struct UpdateWorkRoleCommandInput {
    pub expected_work_id: String,
    pub role_id: String,
    pub name: String,
    pub responsibilities: String,
    pub deliverable_spec: String,
    pub custom_prompt: String,
    pub parent_work_role_id: Option<String>,
}

/// 更新指定可写作品的岗位名称、职责、交付要求、系统提示与汇报上级。
#[tauri::command]
#[specta::specta]
pub async fn harness_update_work_role(
    services: State<'_, WorkServices>,
    input: UpdateWorkRoleCommandInput,
) -> Result<WorkRoleDto, AppError> {
    let UpdateWorkRoleCommandInput {
        expected_work_id,
        role_id,
        name,
        responsibilities,
        deliverable_spec,
        custom_prompt,
        parent_work_role_id,
    } = input;
    let parsed_role = WorkRoleId::parse(role_id)
        .map_err(|err| AppError::new(ErrorCode::Parse, err.to_string()))?;
    let parsed_parent = parent_work_role_id
        .filter(|s| !s.trim().is_empty())
        .map(WorkRoleId::parse)
        .transpose()
        .map_err(|err| AppError::new(ErrorCode::Parse, err.to_string()))?;
    let (_, db, work_id, _, _) = desk_session(&services, &expected_work_id, true)?;
    super::agent::blocking(move || {
        let now = now_iso_stamp();
        let updated = update_work_role(
            &db,
            &work_id,
            UpdateWorkRoleInput {
                role_id: &parsed_role,
                name: &name,
                responsibilities: &responsibilities,
                deliverable_spec: &deliverable_spec,
                custom_prompt: &custom_prompt,
                parent_work_role_id: parsed_parent.as_ref(),
                updated_at: &now,
            },
        )?;
        Ok(role_to_dto(updated))
    })
    .await
}

/// 为指定可写作品的指定岗位创建一份助手任职（支持同岗多人独立槽位）。
#[tauri::command]
#[specta::specta]
pub async fn harness_create_assignment(
    services: State<'_, WorkServices>,
    expected_work_id: String,
    work_role_id: String,
    assistant_id: String,
    slot_key: String,
    display_alias: Option<String>,
) -> Result<AssignmentDto, AppError> {
    if slot_key.trim().is_empty() {
        return Err(AppError::new(ErrorCode::Parse, "任职分工槽位不能为空。"));
    }
    let parsed_role = WorkRoleId::parse(work_role_id)
        .map_err(|err| AppError::new(ErrorCode::Parse, err.to_string()))?;
    let parsed_assistant = AssistantId::parse(assistant_id)
        .map_err(|err| AppError::new(ErrorCode::Parse, err.to_string()))?;
    let (_, db, work_id, _, _) = desk_session(&services, &expected_work_id, true)?;
    super::agent::blocking(move || {
        let now = now_iso_stamp();
        let asg = zembla_core::harness::identity::Assignment {
            id: AssignmentId::generate(),
            work_id: work_id.clone(),
            work_role_id: parsed_role,
            assistant_id: parsed_assistant,
            slot_key: slot_key.trim().to_owned(),
            display_alias: display_alias
                .map(|s| s.trim().to_owned())
                .filter(|s| !s.is_empty()),
            custom_instructions: String::new(),
            status: EntityLifecycleStatus::Active,
            revision: Revision::INITIAL,
            started_at: now.clone(),
            ended_at: None,
            updated_at: now,
        };
        create_assignment(&db, &work_id, &asg)?;
        Ok(AssignmentDto {
            id: asg.id.as_str().to_owned(),
            work_role_id: asg.work_role_id.as_str().to_owned(),
            assistant_id: asg.assistant_id.as_str().to_owned(),
            slot_key: asg.slot_key,
            display_alias: asg.display_alias,
            custom_instructions: asg.custom_instructions,
            status: "active".into(),
        })
    })
    .await
}

/// 创建一条可持久恢复的 `WorkflowRun` 及步骤列表（校验目标作品与可写性，并保留话题/目标/依赖关联）。
#[tauri::command]
#[specta::specta]
pub async fn harness_create_workflow_run(
    services: State<'_, WorkServices>,
    expected_work_id: String,
    goal_text: String,
    steps: Vec<CreateWorkflowStepInput>,
    thread_id: Option<String>,
    goal_id: Option<String>,
) -> Result<WorkflowRunDto, AppError> {
    if goal_text.trim().is_empty() {
        return Err(AppError::new(ErrorCode::Parse, "任务目标不能为空。"));
    }
    let (_, db, work_id, inst_id, inst_gen) = desk_session(&services, &expected_work_id, true)?;
    let parsed_thread_id = thread_id
        .filter(|s| !s.trim().is_empty())
        .map(zembla_core::harness::ids::ThreadId::parse)
        .transpose()
        .map_err(|err| AppError::new(ErrorCode::Parse, err.to_string()))?;
    let parsed_goal_id = goal_id
        .filter(|s| !s.trim().is_empty())
        .map(zembla_core::harness::ids::GoalId::parse)
        .transpose()
        .map_err(|err| AppError::new(ErrorCode::Parse, err.to_string()))?;
    super::agent::blocking(move || {
        let now = now_iso_stamp();
        let run_id = WorkflowRunId::generate();
        let run = WorkflowRun {
            id: run_id.clone(),
            work_id: work_id.clone(),
            work_instance_id: inst_id,
            work_instance_generation: inst_gen,
            workflow_definition_id: None,
            definition_revision: None,
            thread_id: parsed_thread_id,
            goal_id: parsed_goal_id,
            goal_revision: Revision::INITIAL,
            goal_text: goal_text.trim().to_owned(),
            baseline: WorkflowBaseline {
                work_id: work_id.clone(),
                work_revision: Revision::INITIAL,
                branch: "main".into(),
                cutoff_chapter: None,
                captured_at: now.clone(),
            },
            status: WorkflowRunStatus::Planned,
            checkpoint_seq: 1,
            created_at: now.clone(),
            updated_at: now.clone(),
        };
        create_workflow_run(&db, &work_id, &run)?;
        let mut step_dtos = Vec::with_capacity(steps.len());
        for item in steps {
            let role_id = item
                .work_role_id
                .map(WorkRoleId::parse)
                .transpose()
                .map_err(|err| AppError::new(ErrorCode::Parse, err.to_string()))?;
            let asg_id = item
                .assignment_id
                .map(AssignmentId::parse)
                .transpose()
                .map_err(|err| AppError::new(ErrorCode::Parse, err.to_string()))?;
            let depends_on = item
                .depends_on
                .into_iter()
                .map(StepId::parse)
                .collect::<Result<Vec<_>, _>>()
                .map_err(|err| AppError::new(ErrorCode::Parse, err.to_string()))?;
            let step = WorkflowStep {
                id: StepId::generate(),
                run_id: run_id.clone(),
                step_key: item.step_key,
                title: item.title,
                work_role_id: role_id,
                assignment_id: asg_id,
                depends_on,
                status: StepStatus::Pending,
                wait_reason: None,
                active_attempt_id: None,
                accepted_artifact_id: None,
                revision: Revision::INITIAL,
                created_at: now.clone(),
                updated_at: now.clone(),
            };
            create_workflow_step(&db, &step)?;
            step_dtos.push(WorkflowStepDto {
                id: step.id.as_str().to_owned(),
                step_key: step.step_key,
                title: step.title,
                work_role_id: step.work_role_id.map(|v| v.as_str().to_owned()),
                assignment_id: step.assignment_id.map(|v| v.as_str().to_owned()),
                status: step.status.as_str().to_owned(),
            });
        }
        Ok(WorkflowRunDto {
            id: run.id.as_str().to_owned(),
            work_id: work_id.as_str().to_owned(),
            goal_text: run.goal_text,
            status: run.status.as_str().to_owned(),
            checkpoint_seq: 1,
            steps: step_dtos,
            open_questions: vec![],
            updated_at: now,
        })
    })
    .await
}

/// 控制工作流运行状态（`pause` / `resume` / `cancel`，校验目标作品与可写性）。
#[tauri::command]
#[specta::specta]
pub async fn harness_control_run(
    services: State<'_, WorkServices>,
    expected_work_id: String,
    run_id: String,
    action: String,
) -> Result<String, AppError> {
    let parsed_run = WorkflowRunId::parse(run_id)
        .map_err(|err| AppError::new(ErrorCode::Parse, err.to_string()))?;
    let (_, db, work_id, inst_id, inst_gen) = desk_session(&services, &expected_work_id, true)?;
    super::agent::blocking(move || {
        let now = now_iso_stamp();
        match action.as_str() {
            "pause" => {
                let s = pause_workflow_run(&db, &work_id, &parsed_run, &now)?;
                Ok(s.as_str().to_owned())
            }
            "resume" => {
                let r = resume_workflow_run(&db, &work_id, &parsed_run, &inst_id, inst_gen, &now)?;
                Ok(r.status.as_str().to_owned())
            }
            "cancel" => {
                let _ = cancel_workflow_run(&db, &work_id, &parsed_run, &now)?;
                Ok("cancelled".into())
            }
            _ => Err(AppError::new(
                ErrorCode::Parse,
                "支持的操作为 pause / resume / cancel。",
            )),
        }
    })
    .await
}

/// 回答一条可恢复的作者待答问题（校验目标作品与可写性）。
#[tauri::command]
#[specta::specta]
pub async fn harness_answer_question(
    services: State<'_, WorkServices>,
    expected_work_id: String,
    question_id: String,
    answer_text: String,
) -> Result<(), AppError> {
    let (_, db, work_id, _, _) = desk_session(&services, &expected_work_id, true)?;
    super::agent::blocking(move || {
        answer_open_question(&db, &work_id, &question_id, &answer_text, &now_iso_stamp())?;
        Ok(())
    })
    .await
}

/// 预览旧数据向新 Harness 迁移（只读，不改动磁盘与数据库）。
#[tauri::command]
#[specta::specta]
pub async fn harness_preview_migration(
    app: AppHandle,
    services: State<'_, WorkServices>,
) -> Result<MigrationPreviewDto, AppError> {
    let settings = super::work::settings(&app, &services)?;
    let (root_path, db, manifest, _) = active_work_handle(&services)?;
    super::agent::blocking(move || {
        let root = WorkRoot::new(&root_path)?;
        let profiles = settings.agent_profiles()?;
        let preview = preview_legacy_migration(&root, &db, &manifest, &profiles)?;
        Ok(MigrationPreviewDto {
            work_id: preview.work_id.as_str().to_owned(),
            markdown_file_count: u32::try_from(preview.markdown_file_hashes.len()).unwrap_or(0),
            legacy_profile_count: u32::try_from(preview.parsed_profiles.len()).unwrap_or(0),
            legacy_skill_count: u32::try_from(preview.legacy_skill_count).unwrap_or(0),
            legacy_conversation_count: u32::try_from(preview.legacy_conversation_count)
                .unwrap_or(0),
            legacy_papyrus_count: u32::try_from(preview.legacy_papyrus_roster_count).unwrap_or(0),
            legacy_decision_count: u32::try_from(preview.legacy_decision_count).unwrap_or(0),
            review_item_count: u32::try_from(preview.review_queue.len()).unwrap_or(0),
        })
    })
    .await
}

/// 在当前作品安装官方「时间线与物件追踪」Forge 插件。
#[tauri::command]
#[specta::specta]
pub async fn harness_install_official_forge(
    services: State<'_, WorkServices>,
) -> Result<ForgePluginDto, AppError> {
    let (_, db, _, work_id) = active_work_handle(&services)?;
    super::agent::blocking(move || {
        let host = ForgePluginHost::new(&db, &work_id);
        let now = now_iso_stamp();
        if host
            .get_plugin(OFFICIAL_TIMELINE_OBJECTS_PLUGIN_ID)?
            .is_none()
        {
            host.install_official_timeline_objects(&now)?;
        }
        let installed = host
            .get_plugin(OFFICIAL_TIMELINE_OBJECTS_PLUGIN_ID)?
            .ok_or_else(|| AppError::new(ErrorCode::Internal, "插件安装状态读取失败。"))?;
        Ok(ForgePluginDto {
            plugin_id: installed.plugin_id,
            name: installed.manifest.name,
            version: installed.manifest.version,
            status: installed.status,
            description: installed.manifest.description,
        })
    })
    .await
}

/// 列出当前作品的官方 Forge 时间线事件与实体记录。
#[tauri::command]
#[specta::specta]
pub async fn harness_list_forge_items(
    services: State<'_, WorkServices>,
) -> Result<ForgeItemsDto, AppError> {
    let (_, db, _, work_id) = active_work_handle(&services)?;
    super::agent::blocking(move || {
        let host = ForgePluginHost::new(&db, &work_id);
        let installed = host
            .get_plugin(OFFICIAL_TIMELINE_OBJECTS_PLUGIN_ID)?
            .is_some();
        let events = host
            .list_events(None)?
            .into_iter()
            .map(|e| ForgeEventItemDto {
                id: e.id,
                plugin_id: e.plugin_id,
                event_kind: e.event_kind,
                title: e.title,
                story_order: e.story_order.and_then(|v| i32::try_from(v).ok()),
                narrative_chapter_order: e.narrative_chapter_order,
                confirmation_status: format!("{:?}", e.confirmation_status).to_lowercase(),
                updated_at: e.updated_at,
            })
            .collect();
        let records = host
            .list_records(None)?
            .into_iter()
            .map(|r| ForgeRecordItemDto {
                id: r.id,
                plugin_id: r.plugin_id,
                record_type: r.record_type,
                title: r.title,
                story_order: r.story_order.and_then(|v| i32::try_from(v).ok()),
                narrative_chapter_order: r.narrative_chapter_order,
                confirmation_status: format!("{:?}", r.confirmation_status).to_lowercase(),
                updated_at: r.updated_at,
            })
            .collect();
        Ok(ForgeItemsDto {
            work_id: work_id.as_str().to_owned(),
            installed,
            events,
            records,
        })
    })
    .await
}

/// 在当前作品的官方「时间线与物件追踪」插件中记录一条事件，并可选锚定到当前正文摘录。
#[tauri::command]
#[specta::specta]
pub async fn harness_save_forge_event(
    services: State<'_, WorkServices>,
    work_id: String,
    title: String,
    story_order: Option<i32>,
    narrative_chapter_order: Option<u32>,
    source_path: Option<String>,
    excerpt_text: Option<String>,
) -> Result<ForgeEventItemDto, AppError> {
    if title.trim().is_empty() {
        return Err(AppError::new(ErrorCode::Parse, "事件标题不能为空。"));
    }
    let (expected_db, _) = desk_db(&services, &work_id, true)?;
    let (root_path, db, _, active_id) = active_work_handle(&services)?;
    if !Arc::ptr_eq(&expected_db, &db) {
        return Err(AppError::new(ErrorCode::Conflict, "作品已切换或不可写。"));
    }
    let work_id = active_id;
    super::agent::blocking(move || {
        let host = ForgePluginHost::new(&db, &work_id);
        let now = now_iso_stamp();
        if host
            .get_plugin(OFFICIAL_TIMELINE_OBJECTS_PLUGIN_ID)?
            .is_none()
        {
            host.install_official_timeline_objects(&now)?;
        }
        let event_id = format!(
            "fev_{}",
            blake3_hex(&format!("{title}-{now}"))[..16].to_owned()
        );
        let event = ForgeEvent {
            id: event_id.clone(),
            work_id: work_id.clone(),
            plugin_id: OFFICIAL_TIMELINE_OBJECTS_PLUGIN_ID.to_owned(),
            event_kind: "story_event".to_owned(),
            title: title.trim().to_owned(),
            branch: "main".to_owned(),
            story_order: story_order.map(i64::from),
            narrative_chapter_order,
            participants: serde_json::json!([]),
            state_changes: serde_json::json!({}),
            confirmation_status: ConfirmationStatus::Confirmed,
            source_run_id: None,
            revision: Revision::INITIAL,
            created_at: now.clone(),
            updated_at: now.clone(),
        };
        host.upsert_event(&event)?;

        if let (Some(path), Some(excerpt)) = (
            source_path.filter(|s| !s.trim().is_empty()),
            excerpt_text.filter(|s| !s.trim().is_empty()),
        ) {
            let root = WorkRoot::new(&root_path)?;
            let prov_id = format!(
                "fpr_{}",
                blake3_hex(&format!("{event_id}-{path}"))[..16].to_owned()
            );
            host.attach_provenance(
                &root,
                AttachProvenanceRequest {
                    provenance_id: &prov_id,
                    plugin_id: OFFICIAL_TIMELINE_OBJECTS_PLUGIN_ID,
                    target_kind: ProvenanceTargetKind::Event,
                    target_id: &event_id,
                    file_id: &path,
                    source_path: &path,
                    excerpt_text: excerpt.trim(),
                    chapter_order: narrative_chapter_order,
                    recorded_at: &now,
                },
            )
            .map_err(|_| {
                AppError::new(
                    ErrorCode::Conflict,
                    "事件已记录，但摘录未能绑定。请核对已保存的原文，无需重复提交事件。",
                )
            })?;
        }

        Ok(ForgeEventItemDto {
            id: event.id,
            plugin_id: event.plugin_id,
            event_kind: event.event_kind,
            title: event.title,
            story_order,
            narrative_chapter_order: event.narrative_chapter_order,
            confirmation_status: "confirmed".into(),
            updated_at: event.updated_at,
        })
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn harness_forge_sources(
    services: State<'_, WorkServices>,
    work_id: String,
    target_id: String,
) -> Result<Vec<ForgeProvenanceDto>, AppError> {
    let (db, work_id) = desk_db(&services, &work_id, false)?;
    super::agent::blocking(move || {
        let host = ForgePluginHost::new(&db, &work_id);
        let rows = host.sources_for_target(&target_id, None)?;
        Ok(rows
            .into_iter()
            .map(|p| ForgeProvenanceDto {
                id: p.id,
                plugin_id: p.plugin_id,
                target_kind: format!("{:?}", p.target_kind).to_lowercase(),
                target_id: p.target_id,
                source_path: p.source_path,
                excerpt_text: p.excerpt_text,
                stale: p.stale,
                stale_reason: p.stale_reason,
            })
            .collect())
    })
    .await
}

/// 从当前正文路径反向查询关联的 Forge 出处记录。
#[tauri::command]
#[specta::specta]
pub async fn harness_forge_reverse_lookup(
    services: State<'_, WorkServices>,
    source_path: String,
    cutoff_chapter_order: Option<u32>,
) -> Result<Vec<ForgeProvenanceDto>, AppError> {
    let (_, db, _, work_id) = active_work_handle(&services)?;
    super::agent::blocking(move || {
        let host = ForgePluginHost::new(&db, &work_id);
        let rows = host.reverse_lookup_by_path(&source_path, cutoff_chapter_order)?;
        Ok(rows
            .into_iter()
            .map(|p| ForgeProvenanceDto {
                id: p.id,
                plugin_id: p.plugin_id,
                target_kind: format!("{:?}", p.target_kind).to_lowercase(),
                target_id: p.target_id,
                source_path: p.source_path,
                excerpt_text: p.excerpt_text,
                stale: p.stale,
                stale_reason: p.stale_reason,
            })
            .collect())
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn harness_studio_skill_body(
    app: AppHandle,
    services: State<'_, WorkServices>,
    skill_id: String,
) -> Result<String, AppError> {
    let db = open_studio_db(&app, &services)?;
    super::agent::blocking(move || {
        let studio = ensure_default_studio(&db)?;
        db.list_skill_definitions(&studio.id)?
            .into_iter()
            .find(|s| {
                s.definition.id.as_str() == skill_id
                    && s.source_enabled
                    && s.definition.owner_scope == ScopeRef::studio(&studio.id)
            })
            .map(|s| s.body)
            .ok_or_else(|| AppError::new(ErrorCode::NotFound, "技能已停用或不可用。"))
    })
    .await
}

fn desk_db(
    services: &WorkServices,
    expected_work_id: &str,
    write: bool,
) -> Result<(Arc<WorkDb>, WorkId), AppError> {
    let mgr = services
        .manager
        .lock()
        .map_err(|_| AppError::new(ErrorCode::Internal, "作品状态暂时不可用。"))?;
    let work = mgr
        .active()
        .filter(|w| w.manifest().id == expected_work_id && !(write && w.read_only()))
        .ok_or_else(|| AppError::new(ErrorCode::Conflict, "作品已切换或不可写。"))?;
    Ok((
        Arc::clone(work.db()),
        WorkId::parse(expected_work_id)
            .map_err(|e| AppError::new(ErrorCode::Parse, e.to_string()))?,
    ))
}

#[tauri::command]
#[specta::specta]
pub async fn harness_desk_threads(
    offset: Option<u32>,
    services: State<'_, WorkServices>,
    expected_work_id: String,
) -> Result<Vec<String>, AppError> {
    let (db, work) = desk_db(&services, &expected_work_id, false)?;
    super::agent::blocking(move || {
        Ok(zembla_storage::harness_store::page_desk_threads(
            &db,
            &work,
            offset.unwrap_or_default(),
        )?)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn harness_save_desk_thread(
    services: State<'_, WorkServices>,
    expected_work_id: String,
    payload: String,
) -> Result<(), AppError> {
    let (db, work) = desk_db(&services, &expected_work_id, true)?;
    super::agent::blocking(move || {
        zembla_storage::harness_store::save_desk_thread(&db, &work, &payload)?;
        Ok(())
    })
    .await
}

// ============================================================================
// 阶段 4A–4E：统一执行路径、恢复核对、七层记忆、技能绑定、幂等补位、模板与迁移
// ============================================================================

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct ReconcileSummaryDto {
    pub runs_marked_reconcile: u32,
    pub attempts_marked_unknown: u32,
    pub approvals_expired: u32,
    pub change_sets_applied: u32,
    pub change_sets_stale: u32,
    pub change_sets_pending: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct IdempotentIdDto {
    pub id: String,
    pub duplicate: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct AttemptDto {
    pub id: String,
    pub run_id: String,
    pub step_id: String,
    pub attempt_number: u32,
    pub assistant_id: Option<String>,
    pub assignment_id: Option<String>,
    pub status: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct ArtifactDto {
    pub id: String,
    pub run_id: String,
    pub step_id: String,
    pub attempt_id: String,
    pub kind: String,
    pub title: String,
    pub content_json: String,
    pub evidence_ids: Vec<String>,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct ApprovalRecordDto {
    pub id: String,
    pub run_id: String,
    pub step_id: String,
    pub attempt_id: String,
    pub operation_id: String,
    pub capability_id: String,
    pub target_summary: String,
    pub target_revision: String,
    pub approval_mode: String,
    pub outcome: String,
    pub decided_by: Option<String>,
    pub reason: Option<String>,
    pub created_at: String,
    pub decided_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct ChangeSetRecordDto {
    pub id: String,
    pub run_id: String,
    pub step_id: String,
    pub attempt_id: String,
    pub target_path: String,
    pub operation_kind: String,
    pub base_hash: String,
    pub snapshot_id: Option<String>,
    pub status: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct HarnessEventRecordDto {
    pub event_id: String,
    pub run_id: Option<String>,
    pub step_id: Option<String>,
    pub attempt_id: Option<String>,
    pub event_type: String,
    pub idempotency_key: String,
    pub payload_json: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct RunRecordsDto {
    pub run_id: String,
    pub attempts: Vec<AttemptDto>,
    pub artifacts: Vec<ArtifactDto>,
    pub approvals: Vec<ApprovalRecordDto>,
    pub change_sets: Vec<ChangeSetRecordDto>,
    pub events: Vec<HarnessEventRecordDto>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct ContextPoolHitDto {
    pub id: String,
    pub record_kind: String,
    pub canonical_name: String,
    pub aliases: Vec<String>,
    pub source_path: String,
    pub disclosure_chapter_order: Option<u32>,
    pub stale: bool,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct RoleTemplateDto {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub responsibilities: String,
    pub role_prompt: String,
    pub deliverable_spec: String,
    pub source: String,
    pub status: String,
    pub revision: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct StaffRoleResultDto {
    pub role: WorkRoleDto,
    pub assignment: AssignmentDto,
    pub deduplicated: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct MigrationExecuteResultDto {
    pub migration_id: String,
    pub work_id: String,
    pub markdown_files_verified: u32,
    pub assistants_migrated: u32,
    pub roles_migrated: u32,
    pub skills_migrated: u32,
    pub historical_papyrus_runs_migrated: u32,
    pub decisions_migrated: u32,
    pub backup_checkpoint_id: Option<String>,
    pub review_item_count: u32,
    pub deduplicated: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct MigrationRunSummaryDto {
    pub id: String,
    pub status: String,
    pub review_item_count: u32,
    pub created_at: String,
    pub updated_at: String,
}

/// 进程启动/打开作品时核对前一次进程遗留的在途运行与尝试，绝不静默重放副作用。
#[tauri::command]
#[specta::specta]
pub async fn harness_reconcile_runs(
    services: State<'_, WorkServices>,
    expected_work_id: String,
) -> Result<ReconcileSummaryDto, AppError> {
    let (root_path, db, work_id, inst_id, _) = desk_session(&services, &expected_work_id, false)?;
    super::agent::blocking(move || {
        let now = now_iso_stamp();
        let summary = reconcile_interrupted_runs(&db, &work_id, &inst_id, &now)?;
        let mut change_sets_applied = 0u32;
        let mut change_sets_stale = 0u32;
        let mut change_sets_pending = 0u32;
        if let Ok(root) = WorkRoot::new(&root_path) {
            let reconciling = list_reconciling_change_sets(&db, &work_id)?;
            for cs in reconciling {
                if let Ok(verdict) =
                    zembla_snapshot::reconcile_change_set(&root, &db, &work_id, &cs.id, &now)
                {
                    match verdict {
                        zembla_core::harness::scheduler::ChangeSetReconcileVerdict::AlreadyAppliedOnDisk => {
                            change_sets_applied = change_sets_applied.saturating_add(1);
                        }
                        zembla_core::harness::scheduler::ChangeSetReconcileVerdict::StaleExternalModification => {
                            change_sets_stale = change_sets_stale.saturating_add(1);
                        }
                        zembla_core::harness::scheduler::ChangeSetReconcileVerdict::NotAppliedYet => {
                            change_sets_pending = change_sets_pending.saturating_add(1);
                        }
                    }
                }
            }
        }
        Ok(ReconcileSummaryDto {
            runs_marked_reconcile: u32::try_from(summary.runs_marked_reconcile).unwrap_or(0),
            attempts_marked_unknown: u32::try_from(summary.attempts_marked_unknown).unwrap_or(0),
            approvals_expired: u32::try_from(summary.approvals_expired).unwrap_or(0),
            change_sets_applied,
            change_sets_stale,
            change_sets_pending,
        })
    })
    .await
}

#[derive(Debug, Clone, Deserialize, Type)]
pub struct StartAttemptInput {
    pub expected_work_id: String,
    pub run_id: String,
    pub step_id: String,
    pub assistant_id: Option<String>,
    pub assignment_id: Option<String>,
    pub context_snapshot_id: Option<String>,
    pub prompt_assembly_id: Option<String>,
    pub tool_grant_id: Option<String>,
}

/// 启动一次持久化 `WorkflowAttempt`，推进运行与步骤状态并记录审计事件。
#[tauri::command]
#[specta::specta]
pub async fn harness_start_step_attempt(
    services: State<'_, WorkServices>,
    input: StartAttemptInput,
) -> Result<AttemptDto, AppError> {
    let StartAttemptInput {
        expected_work_id,
        run_id,
        step_id,
        assistant_id,
        assignment_id,
        context_snapshot_id,
        prompt_assembly_id,
        tool_grant_id,
    } = input;
    let (_, db, work_id, proc_inst, inst_gen) = desk_session(&services, &expected_work_id, true)?;
    let parsed_run =
        WorkflowRunId::parse(run_id).map_err(|e| AppError::new(ErrorCode::Parse, e.to_string()))?;
    let parsed_step =
        StepId::parse(step_id).map_err(|e| AppError::new(ErrorCode::Parse, e.to_string()))?;
    let parsed_assistant = assistant_id
        .filter(|s| !s.trim().is_empty())
        .map(AssistantId::parse)
        .transpose()
        .map_err(|e| AppError::new(ErrorCode::Parse, e.to_string()))?;
    let parsed_assignment = assignment_id
        .filter(|s| !s.trim().is_empty())
        .map(AssignmentId::parse)
        .transpose()
        .map_err(|e| AppError::new(ErrorCode::Parse, e.to_string()))?;
    let parsed_ctx = context_snapshot_id
        .filter(|s| !s.trim().is_empty())
        .map(ContextSnapshotId::parse)
        .transpose()
        .map_err(|e| AppError::new(ErrorCode::Parse, e.to_string()))?;
    let parsed_pas = prompt_assembly_id
        .filter(|s| !s.trim().is_empty())
        .map(PromptAssemblyId::parse)
        .transpose()
        .map_err(|e| AppError::new(ErrorCode::Parse, e.to_string()))?;
    let parsed_grant = tool_grant_id
        .filter(|s| !s.trim().is_empty())
        .map(ToolGrantId::parse)
        .transpose()
        .map_err(|e| AppError::new(ErrorCode::Parse, e.to_string()))?;

    super::agent::blocking(move || {
        let now = now_iso_stamp();
        let Some(run) = get_workflow_run(&db, &work_id, &parsed_run)? else {
            return Err(AppError::new(ErrorCode::NotFound, "目标工作流运行不存在。"));
        };
        if matches!(
            run.status,
            WorkflowRunStatus::Cancelled | WorkflowRunStatus::Completed | WorkflowRunStatus::Failed
        ) {
            return Err(AppError::new(
                ErrorCode::Conflict,
                "工作流已结束，不能再启动新尝试。",
            ));
        }
        if matches!(
            run.status,
            WorkflowRunStatus::Draft | WorkflowRunStatus::Planned
        ) {
            let _ = transition_workflow_run_status(
                &db,
                &work_id,
                &parsed_run,
                WorkflowRunStatus::Running,
                &now,
            )?;
        } else if matches!(
            run.status,
            WorkflowRunStatus::Paused | WorkflowRunStatus::NeedsReconcile
        ) {
            let _ = resume_workflow_run(&db, &work_id, &parsed_run, &proc_inst, inst_gen, &now)?;
        }

        let prior = list_attempts(&db, &work_id, &parsed_run)?;
        let attempt_number =
            u32::try_from(prior.iter().filter(|a| a.step_id == parsed_step).count() + 1)
                .unwrap_or(1);
        let attempt_id = AttemptId::generate();
        let attempt = WorkflowAttempt {
            id: attempt_id.clone(),
            run_id: parsed_run.clone(),
            step_id: parsed_step.clone(),
            work_instance_generation: inst_gen,
            attempt_number,
            assistant_id: parsed_assistant,
            assignment_id: parsed_assignment,
            context_snapshot_id: parsed_ctx,
            prompt_assembly_id: parsed_pas,
            tool_grant_id: parsed_grant,
            status: AttemptStatus::Requesting,
            created_at: now.clone(),
            updated_at: now.clone(),
        };
        create_workflow_attempt(&db, &attempt)?;

        let steps = list_workflow_steps(&db, &parsed_run)?;
        if let Some(step) = steps.iter().find(|s| s.id == parsed_step) {
            if step.status == StepStatus::Pending {
                let _ = transition_step_status(
                    &db,
                    &work_id,
                    StepTransition {
                        step_id: &parsed_step,
                        next: StepStatus::Ready,
                        wait_reason: None,
                        active_attempt_id: None,
                        accepted_artifact_id: None,
                        updated_at: &now,
                    },
                )?;
            }
            if step.status != StepStatus::Running {
                let _ = transition_step_status(
                    &db,
                    &work_id,
                    StepTransition {
                        step_id: &parsed_step,
                        next: StepStatus::Running,
                        wait_reason: None,
                        active_attempt_id: Some(&attempt_id),
                        accepted_artifact_id: None,
                        updated_at: &now,
                    },
                )?;
            }
        }

        let event = HarnessEvent {
            event_id: EventId::generate(),
            event_type: "attempt.started".into(),
            causation_id: None,
            correlation_id: parsed_run.as_str().to_owned(),
            idempotency_key: IdempotencyKey::parse(format!(
                "attempt-start:{}:{}",
                parsed_step.as_str(),
                attempt_id.as_str()
            ))
            .map_err(|e| AppError::new(ErrorCode::Internal, e.to_string()))?,
            scope: ScopeRef::work(&work_id),
            revision: Revision::INITIAL,
            payload: serde_json::json!({
                "attempt_number": attempt_number,
                "step_id": parsed_step.as_str(),
            }),
            created_at: now.clone(),
        };
        let _ = append_harness_event(
            &db,
            &work_id,
            Some(&proc_inst),
            Some(&parsed_run),
            Some(&parsed_step),
            Some(&attempt_id),
            &event,
        )?;

        Ok(AttemptDto {
            id: attempt.id.as_str().to_owned(),
            run_id: attempt.run_id.as_str().to_owned(),
            step_id: attempt.step_id.as_str().to_owned(),
            attempt_number: attempt.attempt_number,
            assistant_id: attempt.assistant_id.map(|v| v.as_str().to_owned()),
            assignment_id: attempt.assignment_id.map(|v| v.as_str().to_owned()),
            status: attempt.status.as_str().to_owned(),
            created_at: attempt.created_at,
            updated_at: attempt.updated_at,
        })
    })
    .await
}

#[derive(Debug, Clone, Deserialize, Type)]
pub struct FinishAttemptInput {
    pub expected_work_id: String,
    pub run_id: String,
    pub step_id: String,
    pub attempt_id: String,
    pub outcome: String,
    pub artifact_kind: Option<String>,
    pub artifact_title: Option<String>,
    pub artifact_content_json: Option<String>,
    pub evidence_ids: Vec<String>,
    pub idempotency_key: String,
}

/// 结束一次 `WorkflowAttempt`：严格拦截过期/中断/未知尝试的迟到回执，并持久化带证据交付物。
#[tauri::command]
#[specta::specta]
pub async fn harness_finish_step_attempt(
    services: State<'_, WorkServices>,
    input: FinishAttemptInput,
) -> Result<Option<ArtifactDto>, AppError> {
    let FinishAttemptInput {
        expected_work_id,
        run_id,
        step_id,
        attempt_id,
        outcome,
        artifact_kind,
        artifact_title,
        artifact_content_json,
        evidence_ids,
        idempotency_key,
    } = input;
    let (_, db, work_id, proc_inst, inst_gen) = desk_session(&services, &expected_work_id, true)?;
    let parsed_run =
        WorkflowRunId::parse(run_id).map_err(|e| AppError::new(ErrorCode::Parse, e.to_string()))?;
    let parsed_step =
        StepId::parse(step_id).map_err(|e| AppError::new(ErrorCode::Parse, e.to_string()))?;
    let parsed_attempt =
        AttemptId::parse(attempt_id).map_err(|e| AppError::new(ErrorCode::Parse, e.to_string()))?;
    let parsed_idem = IdempotencyKey::parse(idempotency_key)
        .map_err(|e| AppError::new(ErrorCode::Parse, e.to_string()))?;

    super::agent::blocking(move || {
        let now = now_iso_stamp();
        let Some(attempt) = get_attempt(&db, &work_id, &parsed_attempt)? else {
            return Err(AppError::new(ErrorCode::NotFound, "目标尝试不存在。"));
        };
        if attempt.run_id != parsed_run || attempt.step_id != parsed_step {
            return Err(AppError::new(
                ErrorCode::Conflict,
                "尝试与步骤或工作流运行不匹配。",
            ));
        }
        let Some(run) = get_workflow_run(&db, &work_id, &parsed_run)? else {
            return Err(AppError::new(ErrorCode::NotFound, "目标工作流运行不存在。"));
        };
        if run.work_instance_generation != inst_gen || attempt.work_instance_generation != inst_gen {
            return Err(AppError::new(
                ErrorCode::Conflict,
                "作品打开代次已变更，拒绝旧代次尝试的迟到回执。",
            ));
        }
        // 迟到回执拦截：已过期、已中断、已拒绝或状态未知的尝试不得推进步骤或产出交付
        if matches!(
            attempt.status,
            AttemptStatus::Expired
                | AttemptStatus::Interrupted
                | AttemptStatus::Rejected
                | AttemptStatus::Unknown
        ) {
            return Err(AppError::new(
                ErrorCode::Conflict,
                format!(
                    "尝试已处于 {} 状态，拒绝迟到回执推进旧步骤。",
                    attempt.status.as_str()
                ),
            ));
        }

        let mut saved_artifact: Option<ArtifactDto> = None;
        let mut accepted_artifact_id: Option<ArtifactId> = None;

        match outcome.as_str() {
            "accepted" | "completed" | "awaiting_review" => {
                if attempt.status == AttemptStatus::Requesting {
                    let _ = transition_attempt_status(
                        &db,
                        &work_id,
                        &parsed_attempt,
                        AttemptStatus::Delivering,
                        &now,
                    )?;
                }
                let has_evidence = !evidence_ids.is_empty();
                let is_verification_kind = matches!(
                    artifact_kind.as_deref(),
                    Some("review" | "audit" | "research" | "plan")
                );
                let hold_for_review =
                    outcome == "awaiting_review" || (is_verification_kind && !has_evidence);
                if let Some(content_raw) = artifact_content_json {
                    let content: serde_json::Value = serde_json::from_str(&content_raw)
                        .unwrap_or_else(|_| serde_json::json!({ "text": content_raw }));
                    let mut parsed_ev = Vec::new();
                    for raw_ev in evidence_ids {
                        if let Ok(ev) = EvidenceId::parse(raw_ev) {
                            parsed_ev.push(ev);
                        }
                    }
                    let art_id = ArtifactId::generate();
                    let artifact = Artifact {
                        id: art_id.clone(),
                        work_id: work_id.clone(),
                        run_id: parsed_run.clone(),
                        step_id: parsed_step.clone(),
                        attempt_id: parsed_attempt.clone(),
                        kind: artifact_kind.unwrap_or_else(|| "deliverable".into()),
                        title: artifact_title.unwrap_or_else(|| "步骤交付".into()),
                        source_version: Revision::INITIAL,
                        content,
                        evidence_ids: parsed_ev,
                        created_at: now.clone(),
                    };
                    save_artifact(&db, &work_id, &artifact)?;
                    accepted_artifact_id = Some(art_id.clone());
                    saved_artifact = Some(ArtifactDto {
                        id: artifact.id.as_str().to_owned(),
                        run_id: artifact.run_id.as_str().to_owned(),
                        step_id: artifact.step_id.as_str().to_owned(),
                        attempt_id: artifact.attempt_id.as_str().to_owned(),
                        kind: artifact.kind,
                        title: artifact.title,
                        content_json: serde_json::to_string(&artifact.content).unwrap_or_default(),
                        evidence_ids: artifact
                            .evidence_ids
                            .into_iter()
                            .map(|e| e.as_str().to_owned())
                            .collect(),
                        created_at: artifact.created_at,
                    });
                }
                let _ = transition_attempt_status(
                    &db,
                    &work_id,
                    &parsed_attempt,
                    AttemptStatus::Accepted,
                    &now,
                )?;
                let _ = transition_step_status(
                    &db,
                    &work_id,
                    StepTransition {
                        step_id: &parsed_step,
                        next: StepStatus::AwaitingReview,
                        wait_reason: None,
                        active_attempt_id: Some(&parsed_attempt),
                        accepted_artifact_id: accepted_artifact_id.as_ref(),
                        updated_at: &now,
                    },
                )?;
                if (outcome == "completed" || outcome == "accepted") && !hold_for_review {
                    let _ = transition_step_status(
                        &db,
                        &work_id,
                        StepTransition {
                            step_id: &parsed_step,
                            next: StepStatus::Completed,
                            wait_reason: None,
                            active_attempt_id: Some(&parsed_attempt),
                            accepted_artifact_id: accepted_artifact_id.as_ref(),
                            updated_at: &now,
                        },
                    )?;
                }
            }
            "rejected" | "failed" => {
                let _ = transition_attempt_status(
                    &db,
                    &work_id,
                    &parsed_attempt,
                    AttemptStatus::Rejected,
                    &now,
                )?;
                let _ = transition_step_status(
                    &db,
                    &work_id,
                    StepTransition {
                        step_id: &parsed_step,
                        next: StepStatus::Failed,
                        wait_reason: None,
                        active_attempt_id: Some(&parsed_attempt),
                        accepted_artifact_id: None,
                        updated_at: &now,
                    },
                )?;
            }
            "interrupted" => {
                let _ = transition_attempt_status(
                    &db,
                    &work_id,
                    &parsed_attempt,
                    AttemptStatus::Interrupted,
                    &now,
                )?;
            }
            _ => {
                return Err(AppError::new(
                    ErrorCode::Parse,
                    "不支持的尝试结束状态（支持 accepted / completed / awaiting_review / rejected / failed / interrupted）。",
                ));
            }
        }

        // 若该运行下全部步骤都已完成，推进运行至 Reviewing / Completed；若仅待审则停在 Reviewing
        let steps = list_workflow_steps(&db, &parsed_run)?;
        if !steps.is_empty() && steps.iter().all(|s| s.status == StepStatus::Completed) {
            if let Some(run) = get_workflow_run(&db, &work_id, &parsed_run)? {
                if run.status == WorkflowRunStatus::Running {
                    let _ = transition_workflow_run_status(
                        &db,
                        &work_id,
                        &parsed_run,
                        WorkflowRunStatus::Reviewing,
                        &now,
                    )?;
                }
                let _ = transition_workflow_run_status(
                    &db,
                    &work_id,
                    &parsed_run,
                    WorkflowRunStatus::Completed,
                    &now,
                )?;
            }
        } else if !steps.is_empty() && steps.iter().any(|s| s.status == StepStatus::AwaitingReview) {
            if let Some(run) = get_workflow_run(&db, &work_id, &parsed_run)? {
                if run.status == WorkflowRunStatus::Running {
                    let _ = transition_workflow_run_status(
                        &db,
                        &work_id,
                        &parsed_run,
                        WorkflowRunStatus::Reviewing,
                        &now,
                    )?;
                }
            }
        }

        let event = HarnessEvent {
            event_id: EventId::generate(),
            event_type: format!("attempt.{outcome}"),
            causation_id: None,
            correlation_id: parsed_run.as_str().to_owned(),
            idempotency_key: parsed_idem,
            scope: ScopeRef::work(&work_id),
            revision: Revision::INITIAL,
            payload: serde_json::json!({
                "outcome": outcome,
                "artifact_id": accepted_artifact_id.as_ref().map(ArtifactId::as_str),
            }),
            created_at: now,
        };
        let _ = append_harness_event(
            &db,
            &work_id,
            Some(&proc_inst),
            Some(&parsed_run),
            Some(&parsed_step),
            Some(&parsed_attempt),
            &event,
        )?;

        Ok(saved_artifact)
    })
    .await
}

/// 改派步骤：使旧活跃尝试和待审批过期，绑定新的同作品有效任职，并将步骤切回 `ready`。
#[tauri::command]
#[specta::specta]
pub async fn harness_reassign_step(
    services: State<'_, WorkServices>,
    expected_work_id: String,
    step_id: String,
    new_assignment_id: String,
) -> Result<(), AppError> {
    let (db, work_id) = desk_db(&services, &expected_work_id, true)?;
    let parsed_step =
        StepId::parse(step_id).map_err(|e| AppError::new(ErrorCode::Parse, e.to_string()))?;
    let parsed_asg = AssignmentId::parse(new_assignment_id)
        .map_err(|e| AppError::new(ErrorCode::Parse, e.to_string()))?;
    super::agent::blocking(move || {
        reassign_step(&db, &work_id, &parsed_step, &parsed_asg, &now_iso_stamp())?;
        Ok(())
    })
    .await
}

#[derive(Debug, Clone, Deserialize, Type)]
pub struct RecordApprovalInput {
    pub expected_work_id: String,
    pub run_id: String,
    pub step_id: String,
    pub attempt_id: String,
    pub operation_id: String,
    pub capability_id: String,
    pub target_summary: String,
    pub target_revision: String,
    pub approval_mode: String,
    pub idempotency_key: String,
}

/// 按幂等键登记一条工具/写入审批请求。
#[tauri::command]
#[specta::specta]
pub async fn harness_record_approval(
    services: State<'_, WorkServices>,
    input: RecordApprovalInput,
) -> Result<IdempotentIdDto, AppError> {
    let RecordApprovalInput {
        expected_work_id,
        run_id,
        step_id,
        attempt_id,
        operation_id,
        capability_id,
        target_summary,
        target_revision,
        approval_mode,
        idempotency_key,
    } = input;
    let (_, db, work_id, proc_inst, inst_gen) = desk_session(&services, &expected_work_id, true)?;
    let parsed_run =
        WorkflowRunId::parse(run_id).map_err(|e| AppError::new(ErrorCode::Parse, e.to_string()))?;
    let parsed_step =
        StepId::parse(step_id).map_err(|e| AppError::new(ErrorCode::Parse, e.to_string()))?;
    let parsed_attempt =
        AttemptId::parse(attempt_id).map_err(|e| AppError::new(ErrorCode::Parse, e.to_string()))?;
    let parsed_op = OperationId::parse(operation_id)
        .map_err(|e| AppError::new(ErrorCode::Parse, e.to_string()))?;
    let parsed_cap = CapabilityId::parse(capability_id)
        .map_err(|e| AppError::new(ErrorCode::Parse, e.to_string()))?;
    let parsed_idem = IdempotencyKey::parse(idempotency_key)
        .map_err(|e| AppError::new(ErrorCode::Parse, e.to_string()))?;
    let mode = match approval_mode.as_str() {
        "strict" => ApprovalMode::Strict,
        "auto" => ApprovalMode::Auto,
        "full" => ApprovalMode::Full,
        _ => return Err(AppError::new(ErrorCode::Parse, "未知的审批模式。")),
    };
    super::agent::blocking(move || {
        let decision = ApprovalDecision {
            id: ApprovalDecisionId::generate(),
            work_id: work_id.clone(),
            work_instance_id: proc_inst,
            work_instance_generation: inst_gen,
            run_id: parsed_run,
            step_id: parsed_step,
            attempt_id: parsed_attempt,
            operation_id: parsed_op,
            capability_id: parsed_cap,
            target_summary,
            target_revision,
            mode,
            outcome: ApprovalOutcome::Pending,
            decided_by: None,
            reason: None,
            idempotency_key: parsed_idem,
            created_at: now_iso_stamp(),
            decided_at: None,
        };
        match create_approval_request(&db, &work_id, &decision)? {
            IdempotentCreate::Inserted(id) => Ok(IdempotentIdDto {
                id: id.as_str().to_owned(),
                duplicate: false,
            }),
            IdempotentCreate::Duplicate(id) => Ok(IdempotentIdDto {
                id: id.as_str().to_owned(),
                duplicate: true,
            }),
        }
    })
    .await
}

/// 裁决一条待审批记录（`approved` / `denied` / `revoked` / `expired`）。
#[tauri::command]
#[specta::specta]
pub async fn harness_decide_approval(
    services: State<'_, WorkServices>,
    expected_work_id: String,
    decision_id: String,
    outcome: String,
    decided_by: String,
    reason: Option<String>,
) -> Result<String, AppError> {
    let (db, work_id) = desk_db(&services, &expected_work_id, true)?;
    let parsed_id = ApprovalDecisionId::parse(decision_id)
        .map_err(|e| AppError::new(ErrorCode::Parse, e.to_string()))?;
    let next = match outcome.as_str() {
        "approved" => ApprovalOutcome::Approved,
        "denied" => ApprovalOutcome::Denied,
        "revoked" => ApprovalOutcome::Revoked,
        "expired" => ApprovalOutcome::Expired,
        _ => return Err(AppError::new(ErrorCode::Parse, "不支持的审批裁决。")),
    };
    super::agent::blocking(move || {
        let res = decide_approval(
            &db,
            &work_id,
            &parsed_id,
            next,
            &decided_by,
            reason.as_deref(),
            &now_iso_stamp(),
        )?;
        Ok(format!("{res:?}").to_lowercase())
    })
    .await
}

#[derive(Debug, Clone, Deserialize, Type)]
pub struct RecordChangeSetInput {
    pub expected_work_id: String,
    pub run_id: String,
    pub step_id: String,
    pub attempt_id: String,
    pub target_path: String,
    pub operation_kind: String,
    pub base_hash: String,
    pub patch_json: String,
    pub idempotency_key: String,
}

/// 按幂等键登记一条受基准哈希约束的 `ChangeSet`。
#[tauri::command]
#[specta::specta]
pub async fn harness_record_change_set(
    services: State<'_, WorkServices>,
    input: RecordChangeSetInput,
) -> Result<IdempotentIdDto, AppError> {
    let RecordChangeSetInput {
        expected_work_id,
        run_id,
        step_id,
        attempt_id,
        target_path,
        operation_kind,
        base_hash,
        patch_json,
        idempotency_key,
    } = input;
    let (_, db, work_id, proc_inst, inst_gen) = desk_session(&services, &expected_work_id, true)?;
    let parsed_run =
        WorkflowRunId::parse(run_id).map_err(|e| AppError::new(ErrorCode::Parse, e.to_string()))?;
    let parsed_step =
        StepId::parse(step_id).map_err(|e| AppError::new(ErrorCode::Parse, e.to_string()))?;
    let parsed_attempt =
        AttemptId::parse(attempt_id).map_err(|e| AppError::new(ErrorCode::Parse, e.to_string()))?;
    let parsed_idem = IdempotencyKey::parse(idempotency_key)
        .map_err(|e| AppError::new(ErrorCode::Parse, e.to_string()))?;
    let payload: serde_json::Value =
        serde_json::from_str(&patch_json).unwrap_or_else(|_| serde_json::json!({}));

    super::agent::blocking(move || {
        let now = now_iso_stamp();
        let cs = ChangeSet {
            id: ChangeSetId::generate(),
            work_id: work_id.clone(),
            work_instance_id: proc_inst,
            work_instance_generation: inst_gen,
            run_id: parsed_run,
            step_id: parsed_step,
            attempt_id: parsed_attempt,
            target_path,
            operation_kind,
            base_hash,
            snapshot_id: None,
            idempotency_key: parsed_idem,
            status: ChangeSetStatus::Proposed,
            created_at: now.clone(),
            updated_at: now,
        };
        match create_change_set(&db, &work_id, &cs, &payload)? {
            IdempotentCreate::Inserted(id) => Ok(IdempotentIdDto {
                id: id.as_str().to_owned(),
                duplicate: false,
            }),
            IdempotentCreate::Duplicate(id) => Ok(IdempotentIdDto {
                id: id.as_str().to_owned(),
                duplicate: true,
            }),
        }
    })
    .await
}

/// 更新变更集状态与写前快照 ID（已落盘 `applied` 严禁回退）。
#[tauri::command]
#[specta::specta]
pub async fn harness_update_change_set(
    services: State<'_, WorkServices>,
    expected_work_id: String,
    change_set_id: String,
    status: String,
    snapshot_id: Option<String>,
) -> Result<(), AppError> {
    let (db, work_id) = desk_db(&services, &expected_work_id, true)?;
    let parsed_id = ChangeSetId::parse(change_set_id)
        .map_err(|e| AppError::new(ErrorCode::Parse, e.to_string()))?;
    let next = match status.as_str() {
        "proposed" => ChangeSetStatus::Proposed,
        "approved" => ChangeSetStatus::Approved,
        "applied" => ChangeSetStatus::Applied,
        "rejected" => ChangeSetStatus::Rejected,
        "stale" => ChangeSetStatus::Stale,
        "reconciling" => ChangeSetStatus::Reconciling,
        _ => return Err(AppError::new(ErrorCode::Parse, "未知的变更集状态。")),
    };
    super::agent::blocking(move || {
        update_change_set_status(
            &db,
            &work_id,
            &parsed_id,
            next,
            snapshot_id.as_deref(),
            &now_iso_stamp(),
        )?;
        Ok(())
    })
    .await
}

/// 查询某次运行的持久化尝试、交付、审批、变更集与审计事件。
#[tauri::command]
#[specta::specta]
pub async fn harness_list_run_records(
    services: State<'_, WorkServices>,
    expected_work_id: String,
    run_id: String,
) -> Result<RunRecordsDto, AppError> {
    let (db, work_id) = desk_db(&services, &expected_work_id, false)?;
    let parsed_run =
        WorkflowRunId::parse(run_id).map_err(|e| AppError::new(ErrorCode::Parse, e.to_string()))?;
    super::agent::blocking(move || {
        let attempts = list_attempts(&db, &work_id, &parsed_run)?
            .into_iter()
            .map(|a| AttemptDto {
                id: a.id.as_str().to_owned(),
                run_id: a.run_id.as_str().to_owned(),
                step_id: a.step_id.as_str().to_owned(),
                attempt_number: a.attempt_number,
                assistant_id: a.assistant_id.map(|v| v.as_str().to_owned()),
                assignment_id: a.assignment_id.map(|v| v.as_str().to_owned()),
                status: a.status.as_str().to_owned(),
                created_at: a.created_at,
                updated_at: a.updated_at,
            })
            .collect();
        let artifacts = list_artifacts(&db, &work_id, &parsed_run)?
            .into_iter()
            .map(|a| ArtifactDto {
                id: a.id.as_str().to_owned(),
                run_id: a.run_id.as_str().to_owned(),
                step_id: a.step_id.as_str().to_owned(),
                attempt_id: a.attempt_id.as_str().to_owned(),
                kind: a.kind,
                title: a.title,
                content_json: serde_json::to_string(&a.content).unwrap_or_default(),
                evidence_ids: a
                    .evidence_ids
                    .into_iter()
                    .map(|e| e.as_str().to_owned())
                    .collect(),
                created_at: a.created_at,
            })
            .collect();
        let approvals = list_approvals(&db, &work_id, &parsed_run)?
            .into_iter()
            .map(|a| ApprovalRecordDto {
                id: a.id.as_str().to_owned(),
                run_id: a.run_id.as_str().to_owned(),
                step_id: a.step_id.as_str().to_owned(),
                attempt_id: a.attempt_id.as_str().to_owned(),
                operation_id: a.operation_id.as_str().to_owned(),
                capability_id: a.capability_id.as_str().to_owned(),
                target_summary: a.target_summary,
                target_revision: a.target_revision,
                approval_mode: format!("{:?}", a.mode).to_lowercase(),
                outcome: format!("{:?}", a.outcome).to_lowercase(),
                decided_by: a.decided_by,
                reason: a.reason,
                created_at: a.created_at,
                decided_at: a.decided_at,
            })
            .collect();
        let change_sets = list_change_sets(&db, &work_id, &parsed_run)?
            .into_iter()
            .map(|c| ChangeSetRecordDto {
                id: c.id.as_str().to_owned(),
                run_id: c.run_id.as_str().to_owned(),
                step_id: c.step_id.as_str().to_owned(),
                attempt_id: c.attempt_id.as_str().to_owned(),
                target_path: c.target_path,
                operation_kind: c.operation_kind,
                base_hash: c.base_hash,
                snapshot_id: c.snapshot_id,
                status: format!("{:?}", c.status).to_lowercase(),
                created_at: c.created_at,
                updated_at: c.updated_at,
            })
            .collect();
        let events = list_harness_events(&db, &work_id, Some(&parsed_run), 100)?
            .into_iter()
            .map(|v| HarnessEventRecordDto {
                event_id: v["event_id"].as_str().unwrap_or_default().to_owned(),
                run_id: v["run_id"].as_str().map(ToOwned::to_owned),
                step_id: v["step_id"].as_str().map(ToOwned::to_owned),
                attempt_id: v["attempt_id"].as_str().map(ToOwned::to_owned),
                event_type: v["event_type"].as_str().unwrap_or_default().to_owned(),
                idempotency_key: v["idempotency_key"].as_str().unwrap_or_default().to_owned(),
                payload_json: serde_json::to_string(&v["payload"]).unwrap_or_default(),
                created_at: v["created_at"].as_str().unwrap_or_default().to_owned(),
            })
            .collect();
        Ok(RunRecordsDto {
            run_id: parsed_run.as_str().to_owned(),
            attempts,
            artifacts,
            approvals,
            change_sets,
            events,
        })
    })
    .await
}

#[derive(Debug, Clone, Deserialize, Type)]
pub struct SaveWorkMemoryInput {
    pub expected_work_id: String,
    pub scope_kind: String,
    pub owner_id: String,
    pub topic: String,
    pub statement: String,
    pub status: Option<String>,
    pub disclosure_chapter_order: Option<u32>,
    pub spoiler_sensitive: Option<bool>,
    pub supersedes_id: Option<String>,
}

/// 保存一条作品级七层记忆（`work` / `work_role` / `assignment` / `goal` / `thread`）。
#[tauri::command]
#[specta::specta]
pub async fn harness_save_work_memory(
    services: State<'_, WorkServices>,
    input: SaveWorkMemoryInput,
) -> Result<MemoryItemDto, AppError> {
    let SaveWorkMemoryInput {
        expected_work_id,
        scope_kind,
        owner_id,
        topic,
        statement,
        status,
        disclosure_chapter_order,
        spoiler_sensitive,
        supersedes_id,
    } = input;
    if topic.trim().is_empty() || statement.trim().is_empty() {
        return Err(AppError::new(ErrorCode::Parse, "记忆主题与内容不能为空。"));
    }
    let parsed_scope = match scope_kind.as_str() {
        "work" => MemoryScopeKind::Work,
        "work_role" => MemoryScopeKind::WorkRole,
        "assignment" => MemoryScopeKind::Assignment,
        "goal" => MemoryScopeKind::Goal,
        "thread" => MemoryScopeKind::Thread,
        _ => {
            return Err(AppError::new(
                ErrorCode::Parse,
                "作品记忆仅支持 work / work_role / assignment / goal / thread 作用域。",
            ));
        }
    };
    let parsed_status = match status.as_deref().unwrap_or("active") {
        "active" => MemoryStatus::Active,
        "candidate" => MemoryStatus::Candidate,
        "excluded" => MemoryStatus::Excluded,
        "needs_review" => MemoryStatus::NeedsReview,
        _ => return Err(AppError::new(ErrorCode::Parse, "未知的记忆初始状态。")),
    };
    let parsed_supersedes = supersedes_id
        .filter(|s| !s.trim().is_empty())
        .map(MemoryEntryId::parse)
        .transpose()
        .map_err(|e| AppError::new(ErrorCode::Parse, e.to_string()))?;
    let (db, work_id) = desk_db(&services, &expected_work_id, true)?;
    super::agent::blocking(move || {
        let now = now_iso_stamp();
        let mem_id = MemoryEntryId::generate();
        let resolved_owner = if owner_id.trim().is_empty() {
            work_id.as_str().to_owned()
        } else {
            owner_id.trim().to_owned()
        };
        let record = MemoryRecordInput {
            entry: MemoryEntry {
                id: mem_id.clone(),
                scope_kind: parsed_scope,
                owner_id: resolved_owner.clone(),
                topic: topic.trim().to_owned(),
                statement: statement.trim().to_owned(),
                source_kind: "author_explicit".into(),
                source_version: None,
                evidence_ids: vec![],
                status: parsed_status,
                revision: Revision::INITIAL,
                superseded_by: None,
                created_at: now.clone(),
                updated_at: now.clone(),
            },
            work_id: Some(work_id.clone()),
            applicable_task_types: vec![],
            condition_key: None,
            disclosure_chapter_order,
            spoiler_sensitive: spoiler_sensitive.unwrap_or(false),
            excluded_in_current_scope: false,
        };
        upsert_work_memory(&db, &work_id, &record)?;
        if let Some(old_id) = parsed_supersedes {
            let _ = update_work_memory_status(
                &db,
                &work_id,
                &old_id,
                MemoryStatus::Superseded,
                None,
                Some(&mem_id),
                &now,
            );
        }
        Ok(MemoryItemDto {
            id: mem_id.as_str().to_owned(),
            scope_kind,
            owner_id: resolved_owner,
            topic: record.entry.topic,
            statement: record.entry.statement,
            status: format!("{parsed_status:?}").to_lowercase(),
            revision: 1,
            disclosure_chapter_order,
            spoiler_sensitive: record.spoiler_sensitive,
        })
    })
    .await
}

/// 采纳、更正、排除、替代或遗忘记忆条目（支持 `studio` 与 `work` 两级库）。
#[tauri::command]
#[specta::specta]
pub async fn harness_update_memory_status(
    app: AppHandle,
    services: State<'_, WorkServices>,
    layer: String,
    expected_work_id: Option<String>,
    memory_id: String,
    next_status: String,
    statement_override: Option<String>,
) -> Result<(), AppError> {
    let mem_id = MemoryEntryId::parse(memory_id)
        .map_err(|e| AppError::new(ErrorCode::Parse, e.to_string()))?;
    let parsed_status = match next_status.as_str() {
        "active" => MemoryStatus::Active,
        "candidate" => MemoryStatus::Candidate,
        "excluded" => MemoryStatus::Excluded,
        "needs_review" => MemoryStatus::NeedsReview,
        "superseded" => MemoryStatus::Superseded,
        "forgotten" => MemoryStatus::Forgotten,
        _ => return Err(AppError::new(ErrorCode::Parse, "不支持的记忆状态。")),
    };
    if layer == "studio" {
        let studio_db = open_studio_db(&app, &services)?;
        super::agent::blocking(move || {
            let studio = ensure_default_studio(&studio_db)?;
            studio_db.update_studio_memory_status(
                &studio.id,
                &mem_id,
                parsed_status,
                statement_override.as_deref(),
                None,
                &now_iso_stamp(),
            )?;
            Ok(())
        })
        .await
    } else if layer == "work" {
        let work_id_str = expected_work_id
            .ok_or_else(|| AppError::new(ErrorCode::Parse, "更新作品记忆必须提供作品 ID。"))?;
        let (db, work_id) = desk_db(&services, &work_id_str, true)?;
        super::agent::blocking(move || {
            update_work_memory_status(
                &db,
                &work_id,
                &mem_id,
                parsed_status,
                statement_override.as_deref(),
                None,
                &now_iso_stamp(),
            )?;
            Ok(())
        })
        .await
    } else {
        Err(AppError::new(
            ErrorCode::Parse,
            "layer 必须为 studio 或 work。",
        ))
    }
}

/// 启停一条编辑室技能定义。
#[tauri::command]
#[specta::specta]
pub async fn harness_toggle_studio_skill(
    app: AppHandle,
    services: State<'_, WorkServices>,
    skill_id: String,
    enabled: bool,
) -> Result<(), AppError> {
    let parsed_skill =
        SkillId::parse(skill_id).map_err(|e| AppError::new(ErrorCode::Parse, e.to_string()))?;
    let studio_db = open_studio_db(&app, &services)?;
    super::agent::blocking(move || {
        let studio = ensure_default_studio(&studio_db)?;
        studio_db.toggle_skill_enabled(&studio.id, &parsed_skill, enabled, &now_iso_stamp())?;
        Ok(())
    })
    .await
}

#[derive(Debug, Clone, Deserialize, Type)]
pub struct UpsertSkillBindingInput {
    pub expected_work_id: String,
    pub skill_id: String,
    pub skill_revision: u32,
    pub target_kind: String,
    pub target_id: String,
    pub trigger_mode: String,
    pub enabled: bool,
    pub required: bool,
    pub priority: i32,
}

/// 绑定或更新作品/岗位/任职/步骤级 `SkillBinding`。
#[tauri::command]
#[specta::specta]
pub async fn harness_upsert_work_skill_binding(
    services: State<'_, WorkServices>,
    input: UpsertSkillBindingInput,
) -> Result<String, AppError> {
    let UpsertSkillBindingInput {
        expected_work_id,
        skill_id,
        skill_revision,
        target_kind,
        target_id,
        trigger_mode,
        enabled,
        required,
        priority,
    } = input;
    let (db, work_id) = desk_db(&services, &expected_work_id, true)?;
    let parsed_skill =
        SkillId::parse(skill_id).map_err(|e| AppError::new(ErrorCode::Parse, e.to_string()))?;
    let scope_kind: ScopeKind = serde_json::from_value(serde_json::Value::String(target_kind))
        .map_err(|_| AppError::new(ErrorCode::Parse, "不支持的技能绑定作用域。"))?;
    let trigger: SkillTriggerMode = serde_json::from_value(serde_json::Value::String(trigger_mode))
        .map_err(|_| AppError::new(ErrorCode::Parse, "不支持的技能触发方式。"))?;
    let rev = Revision::new(u64::from(skill_revision.max(1)))
        .map_err(|e| AppError::new(ErrorCode::Parse, e.to_string()))?;
    super::agent::blocking(move || {
        let now = now_iso_stamp();
        let binding_id = SkillBindingId::generate();
        let binding = SkillBinding {
            id: binding_id.clone(),
            skill_id: parsed_skill,
            skill_revision: rev,
            target_scope: ScopeRef {
                kind: scope_kind,
                id: if target_id.trim().is_empty() {
                    work_id.as_str().to_owned()
                } else {
                    target_id.trim().to_owned()
                },
            },
            trigger_mode: trigger,
            enabled,
            required,
            priority,
            revision: Revision::INITIAL,
        };
        upsert_work_skill_binding(&db, &work_id, &binding, &now, &now)?;
        Ok(binding_id.as_str().to_owned())
    })
    .await
}

/// 在当前作品的受控可见范围与盲读截止点内查询共享上下文池索引。
#[tauri::command]
#[specta::specta]
pub async fn harness_search_context_pool(
    services: State<'_, WorkServices>,
    expected_work_id: String,
    keyword: String,
    allowed_prefixes: Vec<String>,
    blind_read: bool,
    cutoff_chapter_order: Option<u32>,
) -> Result<Vec<ContextPoolHitDto>, AppError> {
    let (_, db, work_id, proc_inst, _) = desk_session(&services, &expected_work_id, false)?;
    super::agent::blocking(move || {
        let vis = MaterialVisibility {
            work_id: work_id.clone(),
            work_instance_id: proc_inst,
            allowed_prefixes,
            cutoff_chapter: cutoff_chapter_order.map(|n| format!("第 {n} 章")),
            blind_read,
        };
        let hits = query_scoped_index(&db, &vis, cutoff_chapter_order, &keyword)?;
        Ok(hits
            .into_iter()
            .map(|h| ContextPoolHitDto {
                id: h.record.id.as_str().to_owned(),
                record_kind: h.record.record_kind,
                canonical_name: h.record.canonical_name,
                aliases: h.record.aliases,
                source_path: h.source_path,
                disclosure_chapter_order: h.disclosure_chapter_order,
                stale: h.record.stale,
                updated_at: h.record.updated_at,
            })
            .collect())
    })
    .await
}

#[derive(Debug, Clone, Deserialize, Type)]
pub struct StaffRoleCommandInput {
    pub expected_work_id: String,
    pub need_id: String,
    pub role_name: String,
    pub role_kind: String,
    pub responsibilities: String,
    pub deliverable_spec: String,
    pub parent_work_role_id: Option<String>,
    pub assistant_id: String,
    pub slot_key: String,
    pub display_alias: Option<String>,
}

/// 幂等补齐本书岗位与任职（同作品、同需求与同槽位重复点击/并发/重启仅产生一份有效任职）。
#[tauri::command]
#[specta::specta]
pub async fn harness_staff_role_idempotent(
    services: State<'_, WorkServices>,
    input: StaffRoleCommandInput,
) -> Result<StaffRoleResultDto, AppError> {
    let StaffRoleCommandInput {
        expected_work_id,
        need_id,
        role_name,
        role_kind,
        responsibilities,
        deliverable_spec,
        parent_work_role_id,
        assistant_id,
        slot_key,
        display_alias,
    } = input;
    let (db, work_id) = desk_db(&services, &expected_work_id, true)?;
    let parsed_kind = match role_kind.as_str() {
        "editor_in_chief" => RoleKind::EditorInChief,
        "standard" => RoleKind::Standard,
        _ => return Err(AppError::new(ErrorCode::Parse, "未知的岗位类型。")),
    };
    let parsed_parent = parent_work_role_id
        .filter(|s| !s.trim().is_empty())
        .map(WorkRoleId::parse)
        .transpose()
        .map_err(|e| AppError::new(ErrorCode::Parse, e.to_string()))?;
    let parsed_assistant = AssistantId::parse(assistant_id)
        .map_err(|e| AppError::new(ErrorCode::Parse, e.to_string()))?;
    super::agent::blocking(move || {
        let now = now_iso_stamp();
        let res = staff_role_idempotent(
            &db,
            &work_id,
            IdempotentStaffInput {
                need_id: &need_id,
                role_name: &role_name,
                role_kind: parsed_kind,
                responsibilities: &responsibilities,
                deliverable_spec: &deliverable_spec,
                parent_work_role_id: parsed_parent.as_ref(),
                assistant_id: &parsed_assistant,
                slot_key: &slot_key,
                display_alias: display_alias.as_deref(),
                now: &now,
            },
        )?;
        Ok(StaffRoleResultDto {
            role: role_to_dto(res.role),
            assignment: AssignmentDto {
                id: res.assignment.id.as_str().to_owned(),
                work_role_id: res.assignment.work_role_id.as_str().to_owned(),
                assistant_id: res.assignment.assistant_id.as_str().to_owned(),
                slot_key: res.assignment.slot_key,
                display_alias: res.assignment.display_alias,
                custom_instructions: res.assignment.custom_instructions,
                status: format!("{:?}", res.assignment.status).to_lowercase(),
            },
            deduplicated: res.deduplicated,
        })
    })
    .await
}

#[derive(Debug, Clone, Deserialize, Type)]
pub struct CreateOpenQuestionInput {
    pub expected_work_id: String,
    pub run_id: String,
    pub step_id: Option<String>,
    pub topic_key: String,
    pub prompt: String,
    pub options: Vec<String>,
    pub recommended_option: Option<String>,
    pub blocking: bool,
}

/// 幂等登记一条作者待答问题（同运行同 `topic_key` 自动去重，不重复打扰作者）。
#[tauri::command]
#[specta::specta]
pub async fn harness_create_open_question(
    services: State<'_, WorkServices>,
    input: CreateOpenQuestionInput,
) -> Result<bool, AppError> {
    let CreateOpenQuestionInput {
        expected_work_id,
        run_id,
        step_id,
        topic_key,
        prompt,
        options,
        recommended_option,
        blocking,
    } = input;
    if topic_key.trim().is_empty() || prompt.trim().is_empty() {
        return Err(AppError::new(ErrorCode::Parse, "问题主题与内容不能为空。"));
    }
    let (db, work_id) = desk_db(&services, &expected_work_id, true)?;
    let parsed_run =
        WorkflowRunId::parse(run_id).map_err(|e| AppError::new(ErrorCode::Parse, e.to_string()))?;
    let parsed_step = step_id
        .filter(|s| !s.trim().is_empty())
        .map(StepId::parse)
        .transpose()
        .map_err(|e| AppError::new(ErrorCode::Parse, e.to_string()))?;
    super::agent::blocking(move || {
        let now = now_iso_stamp();
        let q = OpenQuestionRecord {
            id: format!("qst_{}", EventId::generate().as_str()),
            work_id: work_id.clone(),
            run_id: parsed_run,
            step_id: parsed_step,
            goal_revision: Revision::INITIAL,
            topic_key: topic_key.trim().to_owned(),
            prompt: prompt.trim().to_owned(),
            options,
            recommended_option,
            blocking,
            status: "open".into(),
            answer_text: None,
            answered_at: None,
            created_at: now,
        };
        Ok(create_open_question(&db, &q)?)
    })
    .await
}

/// 列出编辑室级可复用岗位模板（支持无书时由 Atlas 创建与管理）。
#[tauri::command]
#[specta::specta]
pub async fn harness_list_role_templates(
    app: AppHandle,
    services: State<'_, WorkServices>,
) -> Result<Vec<RoleTemplateDto>, AppError> {
    let studio_db = open_studio_db(&app, &services)?;
    super::agent::blocking(move || {
        let studio = ensure_default_studio(&studio_db)?;
        let rows = studio_db
            .list_role_templates(&studio.id)?
            .into_iter()
            .map(|r| RoleTemplateDto {
                id: r.id.as_str().to_owned(),
                name: r.name,
                kind: if r.kind == RoleKind::EditorInChief {
                    "editor_in_chief".into()
                } else {
                    "standard".into()
                },
                responsibilities: r.responsibilities,
                role_prompt: r.role_prompt,
                deliverable_spec: r.deliverable_spec,
                source: r.source,
                status: format!("{:?}", r.status).to_lowercase(),
                revision: u32::try_from(r.revision.value()).unwrap_or(1),
            })
            .collect();
        Ok(rows)
    })
    .await
}

/// 在编辑室中创建可复用岗位模板（不依赖打开作品，供 Atlas 与作者定制）。
#[tauri::command]
#[specta::specta]
pub async fn harness_create_role_template(
    app: AppHandle,
    services: State<'_, WorkServices>,
    name: String,
    kind: String,
    responsibilities: String,
    role_prompt: String,
    deliverable_spec: String,
) -> Result<RoleTemplateDto, AppError> {
    if name.trim().is_empty() {
        return Err(AppError::new(ErrorCode::Parse, "岗位模板名称不能为空。"));
    }
    let role_kind = match kind.as_str() {
        "editor_in_chief" => RoleKind::EditorInChief,
        "standard" => RoleKind::Standard,
        _ => return Err(AppError::new(ErrorCode::Parse, "未知的岗位模板类型。")),
    };
    let studio_db = open_studio_db(&app, &services)?;
    super::agent::blocking(move || {
        let studio = ensure_default_studio(&studio_db)?;
        let now = now_iso_stamp();
        let tpl = RoleTemplate {
            id: RoleTemplateId::generate(),
            studio_id: studio.id,
            name: name.trim().to_owned(),
            kind: role_kind,
            responsibilities: responsibilities.trim().to_owned(),
            role_prompt: role_prompt.trim().to_owned(),
            deliverable_spec: deliverable_spec.trim().to_owned(),
            source: "author_custom".into(),
            upstream_version: None,
            status: EntityLifecycleStatus::Active,
            revision: Revision::INITIAL,
            created_at: now.clone(),
            updated_at: now,
        };
        studio_db.create_role_template(&tpl)?;
        Ok(RoleTemplateDto {
            id: tpl.id.as_str().to_owned(),
            name: tpl.name,
            kind,
            responsibilities: tpl.responsibilities,
            role_prompt: tpl.role_prompt,
            deliverable_spec: tpl.deliverable_spec,
            source: tpl.source,
            status: "active".into(),
            revision: 1,
        })
    })
    .await
}

/// 执行当前作品的旧数据无损迁移（重复执行幂等跳过，不修改 Markdown 字节，保存完整回滚账本）。
#[tauri::command]
#[specta::specta]
pub async fn harness_execute_migration(
    app: AppHandle,
    services: State<'_, WorkServices>,
    expected_work_id: String,
) -> Result<MigrationExecuteResultDto, AppError> {
    let settings = super::work::settings(&app, &services)?;
    let studio_db = open_studio_db(&app, &services)?;
    let (expected_db, _) = desk_db(&services, &expected_work_id, true)?;
    let (root_path, db, manifest, work_id) = active_work_handle(&services)?;
    if !Arc::ptr_eq(&expected_db, &db) {
        return Err(AppError::new(ErrorCode::Conflict, "作品已切换或不可写。"));
    }
    super::agent::blocking(move || {
        let studio = ensure_default_studio(&studio_db)?;
        let root = WorkRoot::new(&root_path)?;
        let profiles = settings.agent_profiles()?;
        let has_completed = list_migration_runs(&db, &work_id)?
            .into_iter()
            .any(|r| r["status"].as_str() == Some("completed"));
        let backup_checkpoint_id = if has_completed {
            None
        } else {
            let cp = zembla_snapshot::create_work_checkpoint(
                &root,
                &db,
                &manifest,
                "旧数据迁移前自动快照",
            )?;
            Some(cp.id)
        };
        let report = execute_legacy_migration(ExecuteMigrationParams {
            root: &root,
            work_db: &db,
            studio_db: &studio_db,
            studio_id: &studio.id,
            manifest: &manifest,
            profiles: &profiles,
            migrated_at: &now_iso_stamp(),
            simulate_work_db_failure: false,
        })?;
        Ok(MigrationExecuteResultDto {
            migration_id: report.migration_id,
            work_id: report.work_id.as_str().to_owned(),
            markdown_files_verified: u32::try_from(report.markdown_files_verified).unwrap_or(0),
            assistants_migrated: u32::try_from(report.assistants_migrated).unwrap_or(0),
            roles_migrated: u32::try_from(report.roles_migrated).unwrap_or(0),
            skills_migrated: u32::try_from(report.skills_migrated).unwrap_or(0),
            historical_papyrus_runs_migrated: u32::try_from(
                report.historical_papyrus_runs_migrated,
            )
            .unwrap_or(0),
            decisions_migrated: u32::try_from(report.decisions_migrated).unwrap_or(0),
            backup_checkpoint_id: if report.deduplicated {
                None
            } else {
                backup_checkpoint_id
            },
            review_item_count: u32::try_from(report.review_queue.len()).unwrap_or(0),
            deduplicated: report.deduplicated,
        })
    })
    .await
}

/// 回滚指定迁移批次，清除新写入对象并完整保留原 Markdown 与旧历史表。
#[tauri::command]
#[specta::specta]
pub async fn harness_rollback_migration(
    app: AppHandle,
    services: State<'_, WorkServices>,
    expected_work_id: String,
    migration_id: String,
) -> Result<(), AppError> {
    let studio_db = open_studio_db(&app, &services)?;
    let (db, work_id) = desk_db(&services, &expected_work_id, true)?;
    super::agent::blocking(move || {
        let runs = list_migration_runs(&db, &work_id)?;
        let Some(target) = runs
            .into_iter()
            .find(|r| r["id"].as_str() == Some(migration_id.as_str()))
        else {
            return Err(AppError::new(ErrorCode::NotFound, "未找到该迁移记录。"));
        };
        if target["status"].as_str() != Some("completed") {
            return Err(AppError::new(
                ErrorCode::Conflict,
                "该迁移记录已回滚或未完成，无需重复回滚。",
            ));
        }
        let ledger: MigrationRollbackLedger =
            serde_json::from_value(target["rollback_ledger"].clone())
                .map_err(|e| AppError::new(ErrorCode::Internal, e.to_string()))?;
        rollback_legacy_migration(&db, &studio_db, &migration_id, &ledger, &now_iso_stamp())?;
        Ok(())
    })
    .await
}

/// 列出当前作品的迁移运行历史（含状态与待审项数量）。
#[tauri::command]
#[specta::specta]
pub async fn harness_list_migration_runs(
    services: State<'_, WorkServices>,
    expected_work_id: String,
) -> Result<Vec<MigrationRunSummaryDto>, AppError> {
    let (db, work_id) = desk_db(&services, &expected_work_id, false)?;
    super::agent::blocking(move || {
        let rows = list_migration_runs(&db, &work_id)?
            .into_iter()
            .map(|r| MigrationRunSummaryDto {
                id: r["id"].as_str().unwrap_or_default().to_owned(),
                status: r["status"].as_str().unwrap_or_default().to_owned(),
                review_item_count: u32::try_from(
                    r["review_queue"].as_array().map(|a| a.len()).unwrap_or(0),
                )
                .unwrap_or(0),
                created_at: r["created_at"].as_str().unwrap_or_default().to_owned(),
                updated_at: r["updated_at"].as_str().unwrap_or_default().to_owned(),
            })
            .collect();
        Ok(rows)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn harness_revise_goal(
    services: State<'_, WorkServices>,
    expected_work_id: String,
    run_id: String,
    expected_goal: String,
    next_goal: String,
) -> Result<(), AppError> {
    let (db, work) = desk_db(&services, &expected_work_id, true)?;
    let run =
        WorkflowRunId::parse(run_id).map_err(|e| AppError::new(ErrorCode::Parse, e.to_string()))?;
    super::agent::blocking(move || {
        zembla_storage::harness_store::revise_goal(
            &db,
            &work,
            &run,
            &expected_goal,
            &next_goal,
            &now_iso_stamp(),
        )?;
        Ok(())
    })
    .await
}
