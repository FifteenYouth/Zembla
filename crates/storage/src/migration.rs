//! 旧数据向新 Harness 的无损迁移预览、事务执行、故障回滚与 Markdown 逐字节校验。
//!
//! 严格对齐 `docs/redesign/development-plan.md` 阶段 3 与 `docs/redesign/architecture-review.md` §11：
//! 1. 旧 Markdown 文件字节绝对不变（迁移前后逐文件比对 BLAKE3 哈希）；
//! 2. 旧会话、旧 `work_decisions` 与历史署名全部保留可读；
//! 3. 旧区域仅映射为默认岗位模板与资源边界，绝不再作为新身份；
//! 4. 迁移失败时自动原子回滚，已完成的迁移也支持按 `RollbackLedger` 完整回滚。

use crate::{
    Error, Result,
    agent::papyrus,
    db::WorkDb,
    skills::{SkillNode, load_skill_tree},
    studio_db::StudioDb,
    work_fs::WorkRoot,
};
use rusqlite::params;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;
use zembla_core::{
    agent_profile::AgentProfilesBundle,
    harness::{
        context::{MemoryEntry, MemoryScopeKind, MemoryStatus, SkillDefinition},
        identity::{Assistant, EntityLifecycleStatus, RoleKind, ScopeRef, WorkRole},
        ids::{
            AssistantId, MemoryEntryId, Revision, SkillBindingId, SkillId, StudioId, WorkId,
            WorkInstanceId, WorkRoleId, WorkflowRunId,
        },
        legacy_migration::{
            LegacyAreaRoleMapping, MigrationReviewItem, ParsedLegacyProfile,
            classify_legacy_profiles, default_legacy_area_mappings, map_legacy_skill_trigger,
        },
        skills_memory::{MemoryRecordInput, SkillCatalogEntry},
    },
    work::Manifest,
};

/// 迁移预览（纯只读，不产生任何数据库或磁盘写入）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LegacyMigrationPreview {
    pub work_id: WorkId,
    pub markdown_file_hashes: BTreeMap<String, String>,
    pub parsed_profiles: Vec<ParsedLegacyProfile>,
    pub area_role_mappings: Vec<LegacyAreaRoleMapping>,
    pub review_queue: Vec<MigrationReviewItem>,
    pub legacy_skill_count: usize,
    pub legacy_conversation_count: usize,
    pub legacy_papyrus_roster_count: usize,
    pub legacy_decision_count: usize,
}

/// 迁移回滚账本（精确记录本次迁移在两座数据库插入的全部新主键，用于失败或手动回滚）。
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct MigrationRollbackLedger {
    pub created_assistant_ids: Vec<String>,
    pub created_studio_skill_ids: Vec<String>,
    pub created_studio_memory_ids: Vec<String>,
    pub created_work_role_ids: Vec<String>,
    pub created_work_skill_binding_ids: Vec<String>,
    pub created_historical_run_ids: Vec<String>,
    #[serde(default)]
    pub created_work_memory_ids: Vec<String>,
}

/// 迁移执行结果报告。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LegacyMigrationReport {
    pub migration_id: String,
    pub work_id: WorkId,
    pub studio_id: StudioId,
    pub markdown_files_verified: usize,
    pub assistants_migrated: usize,
    pub roles_migrated: usize,
    pub skills_migrated: usize,
    pub historical_papyrus_runs_migrated: usize,
    #[serde(default)]
    pub decisions_migrated: usize,
    pub review_queue: Vec<MigrationReviewItem>,
    pub rollback_ledger: MigrationRollbackLedger,
    #[serde(default)]
    pub deduplicated: bool,
}

/// 递归计算作品文件夹下所有 Markdown 文件的 BLAKE3 哈希（用于验证迁移前后零字节改动）。
pub fn snapshot_all_markdown_hashes(root: &WorkRoot) -> Result<BTreeMap<String, String>> {
    let mut hashes = BTreeMap::new();
    let (files, _summary) = root.walk_files()?;
    for file in files {
        let path_str = file.path.as_str().to_owned();
        if path_str.to_ascii_lowercase().ends_with(".md") {
            let bytes = root.read(&file.path)?;
            let hash = blake3::hash(&bytes).to_hex().to_string();
            hashes.insert(path_str, hash);
        }
    }
    Ok(hashes)
}

fn collect_on_disk_skills<'a>(node: &'a SkillNode, out: &mut Vec<&'a SkillNode>) {
    if node.on_disk && !node.is_root {
        out.push(node);
    }
    for child in &node.children {
        collect_on_disk_skills(child, out);
    }
}

/// 生成只读迁移预览（不改动磁盘与数据库）。
pub fn preview_legacy_migration(
    root: &WorkRoot,
    work_db: &WorkDb,
    manifest: &Manifest,
    profiles: &AgentProfilesBundle,
) -> Result<LegacyMigrationPreview> {
    let work_id = WorkId::parse(&manifest.id)?;
    let markdown_file_hashes = snapshot_all_markdown_hashes(root)?;
    let (parsed_profiles, review_queue) = classify_legacy_profiles(profiles);
    let area_role_mappings = default_legacy_area_mappings();

    let tree = load_skill_tree(root, manifest)?;
    let mut on_disk_skills = Vec::new();
    collect_on_disk_skills(&tree.root, &mut on_disk_skills);

    let legacy_conversation_count = work_db.with_conn(|conn| {
        let count: i64 = conn.query_row("SELECT COUNT(*) FROM conversations", [], |r| r.get(0))?;
        Ok(usize::try_from(count).unwrap_or(0))
    })?;

    let legacy_decision_count = work_db.with_conn(|conn| {
        let count: i64 = conn.query_row("SELECT COUNT(*) FROM work_decisions", [], |r| r.get(0))?;
        Ok(usize::try_from(count).unwrap_or(0))
    })?;

    let papyrus_json = papyrus::manage(work_db, None)?;
    let papyrus_rows: Vec<Value> = serde_json::from_str(&papyrus_json)?;

    Ok(LegacyMigrationPreview {
        work_id,
        markdown_file_hashes,
        parsed_profiles,
        area_role_mappings,
        review_queue,
        legacy_skill_count: on_disk_skills.len(),
        legacy_conversation_count,
        legacy_papyrus_roster_count: papyrus_rows.len(),
        legacy_decision_count,
    })
}

/// 迁移执行参数包。
pub struct ExecuteMigrationParams<'a> {
    pub root: &'a WorkRoot,
    pub work_db: &'a WorkDb,
    pub studio_db: &'a StudioDb,
    pub studio_id: &'a StudioId,
    pub manifest: &'a Manifest,
    pub profiles: &'a AgentProfilesBundle,
    pub migrated_at: &'a str,
    /// 测试故障注入：若为 `true`，在写入 `studio.db` 之后、提交 `project.db` 之前强制报错，验证双库自动回滚。
    pub simulate_work_db_failure: bool,
}

pub fn execute_legacy_migration(
    params_in: ExecuteMigrationParams<'_>,
) -> Result<LegacyMigrationReport> {
    let preview = preview_legacy_migration(
        params_in.root,
        params_in.work_db,
        params_in.manifest,
        params_in.profiles,
    )?;
    let work_id = preview.work_id.clone();

    // 幂等保护：若该作品已存在未回滚的 completed 迁移记录，直接核验 Markdown 哈希并返回既有结果，绝不重复建对象。
    let prior_completed: Option<(String, String, String, String)> =
        params_in.work_db.with_conn(|conn| {
            use rusqlite::OptionalExtension;
            conn.query_row(
                "SELECT id, markdown_hashes_json, review_queue_json, rollback_ledger_json
                 FROM legacy_migration_runs
                 WHERE work_id = ?1 AND status = 'completed'
                 ORDER BY created_at DESC, rowid DESC
                 LIMIT 1",
                [work_id.as_str()],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .optional()
            .map_err(Into::into)
        })?;
    if let Some((existing_id, hashes_json, review_json, ledger_json)) = prior_completed {
        let saved_hashes: BTreeMap<String, String> = serde_json::from_str(&hashes_json)?;
        let saved_review: Vec<MigrationReviewItem> = serde_json::from_str(&review_json)?;
        let saved_ledger: MigrationRollbackLedger = serde_json::from_str(&ledger_json)?;
        if preview.markdown_file_hashes != saved_hashes {
            return Err(Error::Conflict(
                "检测到已迁移作品的 Markdown 哈希与迁移记录不一致，请先确认变更后再重试。".into(),
            ));
        }
        return Ok(LegacyMigrationReport {
            migration_id: existing_id,
            work_id,
            studio_id: params_in.studio_id.clone(),
            markdown_files_verified: saved_hashes.len(),
            assistants_migrated: saved_ledger.created_assistant_ids.len(),
            roles_migrated: saved_ledger.created_work_role_ids.len(),
            skills_migrated: saved_ledger.created_work_skill_binding_ids.len(),
            historical_papyrus_runs_migrated: saved_ledger.created_historical_run_ids.len(),
            decisions_migrated: saved_ledger.created_work_memory_ids.len(),
            review_queue: saved_review,
            rollback_ledger: saved_ledger,
            deduplicated: true,
        });
    }

    let migration_id = format!("mig_{}", ulid::Ulid::generate());
    let mut ledger = MigrationRollbackLedger::default();

    // 1. 写入 studio.db（独立助手、待审记忆候选与旧 Skill 定义）
    for prof in &preview.parsed_profiles {
        let assistant_id = AssistantId::generate();
        let assistant = Assistant {
            persona_doc_path: Assistant::default_persona_doc_path(&assistant_id),
            id: assistant_id.clone(),
            studio_id: params_in.studio_id.clone(),
            display_name: prof.suggested_display_name.clone(),
            persona_revision: Revision::INITIAL,
            personal_instructions: prof.persona_body.clone(),
            default_model_ref: None,
            status: EntityLifecycleStatus::Active,
            revision: Revision::INITIAL,
            created_at: params_in.migrated_at.to_owned(),
            updated_at: params_in.migrated_at.to_owned(),
        };
        params_in.studio_db.create_assistant(&assistant)?;
        ledger
            .created_assistant_ids
            .push(assistant_id.as_str().to_owned());
    }

    for item in &preview.review_queue {
        let mem_id = MemoryEntryId::generate();
        let rec = MemoryRecordInput {
            entry: MemoryEntry {
                id: mem_id.clone(),
                scope_kind: MemoryScopeKind::Author,
                owner_id: params_in.studio_id.as_str().to_owned(),
                topic: format!("legacy_review.{}", item.item_id),
                statement: item.raw_excerpt.clone(),
                source_kind: "legacy_migration_candidate".into(),
                source_version: None,
                evidence_ids: vec![],
                // 严禁把旧动态记忆自动当成 Active 跨书规则：一律标为 Candidate 等作者确认
                status: MemoryStatus::Candidate,
                revision: Revision::INITIAL,
                superseded_by: None,
                created_at: params_in.migrated_at.to_owned(),
                updated_at: params_in.migrated_at.to_owned(),
            },
            work_id: None,
            applicable_task_types: vec![],
            condition_key: None,
            disclosure_chapter_order: None,
            spoiler_sensitive: false,
            excluded_in_current_scope: false,
        };
        params_in
            .studio_db
            .upsert_studio_memory(params_in.studio_id, &rec)?;
        ledger
            .created_studio_memory_ids
            .push(mem_id.as_str().to_owned());
    }

    let skill_tree = load_skill_tree(params_in.root, params_in.manifest)?;
    let mut disk_skills = Vec::new();
    collect_on_disk_skills(&skill_tree.root, &mut disk_skills);
    let mut migrated_skills: Vec<(SkillId, &SkillNode)> = Vec::new();
    for node in &disk_skills {
        let skill_id = SkillId::generate();
        let content_hash = blake3::hash(node.body.as_bytes()).to_hex().to_string();
        let entry = SkillCatalogEntry {
            definition: SkillDefinition {
                id: skill_id.clone(),
                // 严格保留在原作品作用域，绝不自动全局化
                owner_scope: ScopeRef::work(&work_id),
                source_kind: "legacy_work_skill".into(),
                name: node.name.clone(),
                description: node.description.clone(),
                command_slug: if node.command.trim().is_empty() {
                    None
                } else {
                    Some(node.command.clone())
                },
                revision: Revision::INITIAL,
                content_hash,
            },
            body: node.body.clone(),
            applicable_task_types: vec![],
            anti_examples: vec![],
            required_capabilities: vec![],
            source_enabled: node.enabled,
            disclosure_chapter_order: None,
            contains_spoiler_context: false,
        };
        params_in.studio_db.upsert_skill_definition(
            params_in.studio_id,
            &entry,
            params_in.migrated_at,
            params_in.migrated_at,
        )?;
        ledger
            .created_studio_skill_ids
            .push(skill_id.as_str().to_owned());
        migrated_skills.push((skill_id, *node));
    }

    // 2. 在单个 SQLite 事务中写入 project.db；若中途失败则自动清理 studio.db 侧已写入记录
    let work_phase_res = (|| -> Result<usize> {
        if params_in.simulate_work_db_failure {
            return Err(Error::DbState("模拟迁移中途故障以验证原子回滚".into()));
        }
        let papyrus_json = papyrus::manage(params_in.work_db, None)?;
        let papyrus_rows: Vec<Value> = serde_json::from_str(&papyrus_json)?;

        params_in.work_db.with_conn(|conn| {
            let tx = conn.transaction()?;

            // 2a. 旧区域仅映射为本书岗位（带资源边界），绝不再充当身份
            for mapping in &preview.area_role_mappings {
                let role_id = WorkRoleId::generate();
                let kind_str = if mapping.is_editor_in_chief {
                    "editor_in_chief"
                } else {
                    "standard"
                };
                let scope_json = serde_json::to_string(&serde_json::json!({
                    "allowedPrefixes": mapping.allowed_prefixes,
                    "migratedFromLegacyArea": mapping.legacy_area,
                }))?;
                let work_role = WorkRole {
                    id: role_id.clone(),
                    work_id: work_id.clone(),
                    role_template_id: None,
                    template_revision: None,
                    parent_work_role_id: None,
                    name: mapping.role_name.clone(),
                    kind: if mapping.is_editor_in_chief {
                        RoleKind::EditorInChief
                    } else {
                        RoleKind::Standard
                    },
                    responsibilities: format!("由旧区域 {} 映射的岗位边界", mapping.legacy_area),
                    custom_prompt: String::new(),
                    deliverable_spec: String::new(),
                    handoff_summary: String::new(),
                    status: EntityLifecycleStatus::Active,
                    revision: Revision::INITIAL,
                    created_at: params_in.migrated_at.to_owned(),
                    updated_at: params_in.migrated_at.to_owned(),
                };
                tx.execute(
                    "INSERT INTO work_roles (
                        id, work_id, role_template_id, template_revision, parent_work_role_id,
                        name, kind, responsibilities, custom_prompt, deliverable_spec,
                        material_scope_json, handoff_summary, status, revision, created_at, updated_at
                     ) VALUES (?1, ?2, NULL, NULL, NULL, ?3, ?4, ?5, '', '', ?6, '', 'active', 1, ?7, ?7)",
                    params![
                        work_role.id.as_str(),
                        work_role.work_id.as_str(),
                        &work_role.name,
                        kind_str,
                        &work_role.responsibilities,
                        scope_json,
                        &work_role.created_at,
                    ],
                )?;
                ledger
                    .created_work_role_ids
                    .push(role_id.as_str().to_owned());
            }

            // 2b. 写入作品级 SkillBinding（保持原启停与路径范围，绝不放大可见范围）
            for (skill_id, node) in &migrated_skills {
                let binding_id = SkillBindingId::generate();
                let trigger_mode = map_legacy_skill_trigger(node.trigger);
                let trigger_str = serde_json::to_value(trigger_mode)?
                    .as_str()
                    .unwrap_or("on_demand")
                    .to_owned();
                tx.execute(
                    "INSERT INTO work_skill_bindings (
                        id, work_id, skill_id, skill_revision, target_kind, target_id,
                        trigger_mode, enabled, required, priority, override_mode,
                        revision, created_at, updated_at
                     ) VALUES (?1, ?2, ?3, 1, 'work', ?4, ?5, ?6, 0, 0, 'legacy_migrated', 1, ?7, ?7)",
                    params![
                        binding_id.as_str(),
                        work_id.as_str(),
                        skill_id.as_str(),
                        work_id.as_str(),
                        trigger_str,
                        i32::from(node.enabled),
                        params_in.migrated_at,
                    ],
                )?;
                ledger
                    .created_work_skill_binding_ids
                    .push(binding_id.as_str().to_owned());
            }

            // 2c. 保留旧 Papyrus 委派记录为只读历史 WorkflowRun（旧会话原表完全不动）
            let mut papyrus_runs = 0usize;
            for roster in &papyrus_rows {
                let session_id = roster
                    .get("session")
                    .and_then(|v| v.as_str())
                    .unwrap_or("legacy-session");
                let area = roster
                    .get("area")
                    .and_then(|v| v.as_str())
                    .unwrap_or("unknown");
                let run_id = WorkflowRunId::generate();
                let inst_id = WorkInstanceId::generate();
                let baseline_json = serde_json::to_string(&serde_json::json!({
                    "work_id": work_id.as_str(),
                    "work_revision": 1,
                    "branch": "main",
                    "cutoff_chapter": null,
                    "captured_at": params_in.migrated_at,
                    "legacy_source_session": session_id,
                    "legacy_area": area,
                }))?;
                tx.execute(
                    "INSERT INTO workflow_runs (
                        id, work_id, work_instance_id, work_instance_generation,
                        workflow_definition_id, definition_revision, thread_id, goal_id,
                        goal_revision, goal_text, baseline_json, status, checkpoint_seq,
                        created_at, updated_at
                     ) VALUES (?1, ?2, ?3, 1, NULL, NULL, ?4, NULL, 1, ?5, ?6, 'completed', 1, ?7, ?7)",
                    params![
                        run_id.as_str(),
                        work_id.as_str(),
                        inst_id.as_str(),
                        session_id,
                        format!("历史委派迁移（原区域 {area} · 会话 {session_id}）"),
                        baseline_json,
                        params_in.migrated_at,
                    ],
                )?;
                ledger
                    .created_historical_run_ids
                    .push(run_id.as_str().to_owned());
                papyrus_runs += 1;
            }

            // 2d. 将旧 work_decisions 映射为单书作用域 work_memory_entries（绝不升级为跨书记忆，原表保留只读）
            let decision_rows: Vec<(String, String, Option<String>, String)> = {
                let mut stmt = tx.prepare(
                    "SELECT id, content, source_conversation_id, updated_at
                     FROM work_decisions
                     ORDER BY updated_at ASC, id ASC",
                )?;
                stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))?
                    .collect::<std::result::Result<Vec<_>, _>>()?
            };
            for (decision_id, content, source_conversation_id, _updated_at) in decision_rows {
                let mem_id = MemoryEntryId::generate();
                let topic = format!("legacy_work_decision.{decision_id}");
                tx.execute(
                    "INSERT INTO work_memory_entries (
                        id, work_id, scope_kind, owner_id, topic, statement,
                        source_kind, source_version, evidence_ref_json, visibility_scope_json,
                        status, revision, superseded_by, invalidated_reason, created_at, updated_at
                     ) VALUES (?1, ?2, 'work', ?2, ?3, ?4, 'legacy_work_decision', ?5, '[]', '{}', 'active', 1, NULL, NULL, ?6, ?6)",
                    params![
                        mem_id.as_str(),
                        work_id.as_str(),
                        topic,
                        content,
                        source_conversation_id,
                        params_in.migrated_at,
                    ],
                )?;
                ledger
                    .created_work_memory_ids
                    .push(mem_id.as_str().to_owned());
            }

            // 2e. 写入迁移审计与回滚账本
            let hashes_json = serde_json::to_string(&preview.markdown_file_hashes)?;
            let review_json = serde_json::to_string(&preview.review_queue)?;
            let ledger_json = serde_json::to_string(&ledger)?;
            tx.execute(
                "INSERT INTO legacy_migration_runs (
                    id, work_id, studio_id, status, markdown_hashes_json,
                    review_queue_json, rollback_ledger_json, created_at, updated_at
                 ) VALUES (?1, ?2, ?3, 'completed', ?4, ?5, ?6, ?7, ?7)",
                params![
                    &migration_id,
                    work_id.as_str(),
                    params_in.studio_id.as_str(),
                    hashes_json,
                    review_json,
                    ledger_json,
                    params_in.migrated_at,
                ],
            )?;

            tx.commit()?;
            Ok(papyrus_runs)
        })
    })();

    let papyrus_runs = match work_phase_res {
        Ok(n) => n,
        Err(err) => {
            // 补偿回滚 studio.db 中刚写入的条目，确保双库均恢复到迁移前状态
            let _ = rollback_studio_entries(params_in.studio_db, &ledger);
            return Err(err);
        }
    };

    // 3. 迁移后逐字节核验全部 Markdown 文件（严防任何意外写盘）
    let after_hashes = snapshot_all_markdown_hashes(params_in.root)?;
    if after_hashes != preview.markdown_file_hashes {
        let _ = rollback_legacy_migration(
            params_in.work_db,
            params_in.studio_db,
            &migration_id,
            &ledger,
            params_in.migrated_at,
        );
        return Err(Error::DbState(
            "迁移后检测到 Markdown 文件字节发生变化，已触发强制回滚。".into(),
        ));
    }

    Ok(LegacyMigrationReport {
        migration_id,
        work_id,
        studio_id: params_in.studio_id.clone(),
        markdown_files_verified: after_hashes.len(),
        assistants_migrated: ledger.created_assistant_ids.len(),
        roles_migrated: ledger.created_work_role_ids.len(),
        skills_migrated: ledger.created_work_skill_binding_ids.len(),
        historical_papyrus_runs_migrated: papyrus_runs,
        decisions_migrated: ledger.created_work_memory_ids.len(),
        review_queue: preview.review_queue,
        rollback_ledger: ledger,
        deduplicated: false,
    })
}

fn rollback_studio_entries(studio_db: &StudioDb, ledger: &MigrationRollbackLedger) -> Result<()> {
    studio_db.with_conn(|conn| {
        let tx = conn.transaction()?;
        for id in &ledger.created_studio_memory_ids {
            tx.execute("DELETE FROM studio_memory_entries WHERE id = ?1", [id])?;
        }
        for id in &ledger.created_studio_skill_ids {
            tx.execute("DELETE FROM skill_definitions WHERE id = ?1", [id])?;
        }
        for id in &ledger.created_assistant_ids {
            tx.execute("DELETE FROM assistants WHERE id = ?1", [id])?;
        }
        tx.commit()?;
        Ok(())
    })
}

/// 完整回滚一次已执行的迁移：清理新写入的对象并保留全部旧表与旧 Markdown 文件不动。
pub fn rollback_legacy_migration(
    work_db: &WorkDb,
    studio_db: &StudioDb,
    migration_id: &str,
    ledger: &MigrationRollbackLedger,
    rolled_back_at: &str,
) -> Result<()> {
    work_db.with_conn(|conn| {
        let tx = conn.transaction()?;
        for id in &ledger.created_work_memory_ids {
            tx.execute("DELETE FROM work_memory_entries WHERE id = ?1", [id])?;
        }
        for id in &ledger.created_historical_run_ids {
            tx.execute("DELETE FROM workflow_runs WHERE id = ?1", [id])?;
        }
        for id in &ledger.created_work_skill_binding_ids {
            tx.execute("DELETE FROM work_skill_bindings WHERE id = ?1", [id])?;
        }
        for id in &ledger.created_work_role_ids {
            tx.execute("DELETE FROM work_roles WHERE id = ?1", [id])?;
        }
        tx.execute(
            "UPDATE legacy_migration_runs SET status = 'rolled_back', updated_at = ?1 WHERE id = ?2",
            params![rolled_back_at, migration_id],
        )?;
        tx.commit()?;
        Ok(())
    })?;
    rollback_studio_entries(studio_db, ledger)?;
    Ok(())
}
