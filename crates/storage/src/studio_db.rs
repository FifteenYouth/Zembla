//! 编辑室（Studio）级全局 SQLite 数据库连接、迁移框架与核心对象最小仓储。
//!
//! 位于受控的应用配置目录（如 `%APPDATA%\Zembla\studio.db`），与现有 `settings.json`、
//! 旧版 `agents/` 档案及作品内 `.zembla/project.db` 严格隔离，不存放任何密钥或作品正文。

use crate::{Error, Result, db::ensure_not_link};
use rusqlite::{Connection, OptionalExtension, params};
use std::{path::Path, sync::Mutex};
use zembla_core::harness::{
    context::{MemoryEntry, MemoryScopeKind, MemoryStatus, SkillDefinition},
    identity::{
        Assistant, EntityLifecycleStatus, RoleKind, RoleTemplate, ScopeKind, ScopeRef, Studio,
        WorkRegistration, normalize_entity_name,
    },
    ids::{
        AssistantId, EventId, EvidenceId, MemoryEntryId, Revision, RoleTemplateId, SkillId,
        StudioId, WorkId,
    },
    runtime::HarnessEvent,
    skills_memory::{MemoryRecordInput, SkillCatalogEntry},
};

const STUDIO_MIGRATIONS: &[(i32, &str)] = &[
    (
        1,
        include_str!("../migrations_studio/0001_studio_harness_init.sql"),
    ),
    (
        2,
        include_str!("../migrations_studio/0002_studio_preferences.sql"),
    ),
    (
        3,
        include_str!("../migrations_studio/0003_persona_and_default.sql"),
    ),
];

/// 编辑室数据库当前支持的最高 schema 版本。
pub const LATEST_STUDIO_SCHEMA_VERSION: i32 = 3;

/// 幂等事件写入结果。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum EventAppendOutcome {
    Inserted(EventId),
    Duplicate(EventId),
}

/// 持有编辑室 SQLite 连接的线程安全包装。
#[derive(Debug)]
pub struct StudioDb {
    conn: Mutex<Connection>,
}

impl StudioDb {
    /// 打开或创建指定路径的 `studio.db`，启用 WAL 与外键约束并执行只增不改迁移。
    pub fn open(db_path: &Path) -> Result<Self> {
        ensure_not_link(db_path)?;
        if let Some(parent) = db_path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let mut conn = Connection::open(db_path)?;
        configure_connection(&conn, true)?;
        apply_migrations(&mut conn)?;
        Ok(Self {
            conn: Mutex::new(conn),
        })
    }

    /// 打开内存编辑室数据库，用于离线测试与无磁盘验证。
    pub fn open_in_memory() -> Result<Self> {
        let mut conn = Connection::open_in_memory()?;
        configure_connection(&conn, false)?;
        apply_migrations(&mut conn)?;
        Ok(Self {
            conn: Mutex::new(conn),
        })
    }

    pub fn with_conn<T>(&self, f: impl FnOnce(&mut Connection) -> Result<T>) -> Result<T> {
        let mut guard = self
            .conn
            .lock()
            .map_err(|_| Error::DbState("编辑室数据库连接锁已损坏".into()))?;
        f(&mut guard)
    }

    pub fn schema_version(&self) -> Result<i32> {
        self.with_conn(|conn| {
            let version: i32 = conn.pragma_query_value(None, "user_version", |row| row.get(0))?;
            Ok(version)
        })
    }

    /// 创建或更新编辑室基础记录。
    pub fn upsert_studio(&self, studio: &Studio) -> Result<()> {
        let clean_name = normalize_entity_name(&studio.name, "编辑室名称")?;
        let rev = i64::try_from(studio.revision.value())
            .map_err(|_| Error::DbState("编辑室版本号溢出".into()))?;
        self.with_conn(|conn| {
            conn.execute(
                "INSERT INTO studios (id, name, revision, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5)
                 ON CONFLICT(id) DO UPDATE SET
                   name = excluded.name,
                   revision = excluded.revision,
                   updated_at = excluded.updated_at",
                params![
                    studio.id.as_str(),
                    clean_name,
                    rev,
                    &studio.created_at,
                    &studio.updated_at
                ],
            )?;
            Ok(())
        })
    }

    pub fn get_studio(&self, studio_id: &StudioId) -> Result<Option<Studio>> {
        self.with_conn(|conn| {
            let row = conn
                .query_row(
                    "SELECT id, name, revision, created_at, updated_at FROM studios WHERE id = ?1",
                    [studio_id.as_str()],
                    |r| {
                        Ok((
                            r.get::<_, String>(0)?,
                            r.get::<_, String>(1)?,
                            r.get::<_, i64>(2)?,
                            r.get::<_, String>(3)?,
                            r.get::<_, String>(4)?,
                        ))
                    },
                )
                .optional()?;
            match row {
                None => Ok(None),
                Some((id, name, rev, created_at, updated_at)) => Ok(Some(Studio {
                    id: StudioId::parse(id)?,
                    name,
                    revision: parse_revision(rev)?,
                    created_at,
                    updated_at,
                })),
            }
        })
    }

    /// 创建一名独立助手（允许重名，通过稳定 `AssistantId` 与独立 `PERSONA.md` 路径隔离）。
    pub fn create_assistant(&self, assistant: &Assistant) -> Result<()> {
        let clean_name = normalize_entity_name(&assistant.display_name, "助手名称")?;
        let persona_rev = i64::try_from(assistant.persona_revision.value())
            .map_err(|_| Error::DbState("人格版本号溢出".into()))?;
        let rev = i64::try_from(assistant.revision.value())
            .map_err(|_| Error::DbState("助手版本号溢出".into()))?;
        self.with_conn(|conn| {
            conn.execute(
                "INSERT INTO assistants (
                    id, studio_id, display_name, persona_doc_path, persona_revision,
                    personal_instructions, default_model_ref, status, revision, created_at, updated_at
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
                params![
                    assistant.id.as_str(),
                    assistant.studio_id.as_str(),
                    clean_name,
                    &assistant.persona_doc_path,
                    persona_rev,
                    &assistant.personal_instructions,
                    &assistant.default_model_ref,
                    lifecycle_as_str(assistant.status),
                    rev,
                    &assistant.created_at,
                    &assistant.updated_at,
                ],
            )?;
            Ok(())
        })
    }

    pub fn list_assistants(&self, studio_id: &StudioId) -> Result<Vec<Assistant>> {
        self.with_conn(|conn| {
            let mut stmt = conn.prepare(
                "SELECT id, studio_id, display_name, persona_doc_path, persona_revision,
                        personal_instructions, default_model_ref, status, revision, created_at, updated_at
                 FROM assistants
                 WHERE studio_id = ?1
                 ORDER BY created_at ASC, rowid ASC",
            )?;
            let rows = stmt.query_map([studio_id.as_str()], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, i64>(4)?,
                    r.get::<_, String>(5)?,
                    r.get::<_, Option<String>>(6)?,
                    r.get::<_, String>(7)?,
                    r.get::<_, i64>(8)?,
                    r.get::<_, String>(9)?,
                    r.get::<_, String>(10)?,
                ))
            })?;
            let mut out = Vec::new();
            for row in rows {
                let (
                    id,
                    studio_id,
                    display_name,
                    persona_doc_path,
                    persona_rev,
                    personal_instructions,
                    default_model_ref,
                    status,
                    rev,
                    created_at,
                    updated_at,
                ) = row?;
                out.push(Assistant {
                    id: AssistantId::parse(id)?,
                    studio_id: StudioId::parse(studio_id)?,
                    display_name,
                    persona_doc_path,
                    persona_revision: parse_revision(persona_rev)?,
                    personal_instructions,
                    default_model_ref,
                    status: parse_lifecycle(&status)?,
                    revision: parse_revision(rev)?,
                    created_at,
                    updated_at,
                });
            }
            Ok(out)
        })
    }

    pub fn default_assistant_id(&self, studio: &StudioId) -> Result<Option<String>> {
        self.with_conn(|conn| {
            Ok(conn.query_row(
                "SELECT default_assistant_id FROM studios WHERE id=?1",
                [studio.as_str()],
                |r| r.get(0),
            )?)
        })
    }

    pub fn assistant_persona(&self, studio: &StudioId, assistant: &AssistantId) -> Result<String> {
        self.with_conn(|conn| {
            Ok(conn.query_row(
                "SELECT personal_persona FROM assistants WHERE studio_id=?1 AND id=?2",
                params![studio.as_str(), assistant.as_str()],
                |r| r.get(0),
            )?)
        })
    }

    /// 更新已有助手的显示名称、独立人格与个人指令。
    pub fn update_assistant(
        &self,
        studio_id: &StudioId,
        assistant_id: &AssistantId,
        display_name: &str,
        personal_instructions: &str,
        personal_persona: Option<&str>,
        updated_at: &str,
    ) -> Result<Assistant> {
        let clean_name = normalize_entity_name(display_name, "助手名称")?;
        self.with_conn(|conn| {
            let changed = conn.execute(
                "UPDATE assistants
                 SET display_name = ?1,
                     personal_instructions = ?2,
                     personal_persona = COALESCE(?6,personal_persona),
                     persona_revision = persona_revision + CASE WHEN ?6 IS NOT NULL AND ?6!=personal_persona THEN 1 ELSE 0 END,
                     revision = revision + 1,
                     updated_at = ?3
                 WHERE id = ?4 AND studio_id = ?5",
                params![
                    clean_name,
                    personal_instructions.trim(),
                    updated_at,
                    assistant_id.as_str(),
                    studio_id.as_str(),
                    personal_persona,
                ],
            )?;
            if changed == 0 {
                return Err(Error::InvalidPath("目标助手不存在。".into()));
            }
            Ok(())
        })?;
        self.list_assistants(studio_id)?
            .into_iter()
            .find(|a| &a.id == assistant_id)
            .ok_or_else(|| Error::InvalidPath("目标助手不存在。".into()))
    }

    /// 读取编辑室级默认偏好 JSON（未配置时返回 `{}`）。
    pub fn get_studio_preferences(&self, studio_id: &StudioId) -> Result<String> {
        self.with_conn(|conn| {
            let found: Option<String> = conn
                .query_row(
                    "SELECT prefs_json FROM studio_preferences WHERE studio_id = ?1",
                    [studio_id.as_str()],
                    |r| r.get(0),
                )
                .optional()?;
            Ok(found.unwrap_or_else(|| "{}".to_owned()))
        })
    }

    /// 保存编辑室级默认偏好 JSON（必须是合法 JSON 对象）。
    pub fn save_studio_preferences(
        &self,
        studio_id: &StudioId,
        prefs_json: &str,
        updated_at: &str,
    ) -> Result<()> {
        let parsed: serde_json::Value = serde_json::from_str(prefs_json)?;
        if !parsed.is_object() {
            return Err(Error::InvalidPath("编辑室偏好必须是 JSON 对象。".into()));
        }
        self.with_conn(|conn| {
            conn.execute(
                "INSERT INTO studio_preferences (studio_id, prefs_json, updated_at)
                 VALUES (?1, ?2, ?3)
                 ON CONFLICT(studio_id) DO UPDATE SET
                   prefs_json = excluded.prefs_json,
                   updated_at = excluded.updated_at",
                params![studio_id.as_str(), prefs_json, updated_at],
            )?;
            Ok(())
        })
    }
    pub fn create_role_template(&self, template: &RoleTemplate) -> Result<()> {
        let clean_name = normalize_entity_name(&template.name, "岗位模板名称")?;
        let rev = i64::try_from(template.revision.value())
            .map_err(|_| Error::DbState("模板版本号溢出".into()))?;
        self.with_conn(|conn| {
            conn.execute(
                "INSERT INTO role_templates (
                    id, studio_id, name, kind, responsibilities, role_prompt,
                    deliverable_spec, source, upstream_version, status, revision, created_at, updated_at
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)",
                params![
                    template.id.as_str(),
                    template.studio_id.as_str(),
                    clean_name,
                    role_kind_as_str(template.kind),
                    &template.responsibilities,
                    &template.role_prompt,
                    &template.deliverable_spec,
                    &template.source,
                    &template.upstream_version,
                    lifecycle_as_str(template.status),
                    rev,
                    &template.created_at,
                    &template.updated_at,
                ],
            )?;
            Ok(())
        })
    }

    pub fn list_role_templates(&self, studio_id: &StudioId) -> Result<Vec<RoleTemplate>> {
        self.with_conn(|conn| {
            let mut stmt = conn.prepare(
                "SELECT id, studio_id, name, kind, responsibilities, role_prompt,
                        deliverable_spec, source, upstream_version, status, revision, created_at, updated_at
                 FROM role_templates
                 WHERE studio_id = ?1
                 ORDER BY created_at ASC, id ASC",
            )?;
            let rows = stmt.query_map([studio_id.as_str()], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, String>(4)?,
                    r.get::<_, String>(5)?,
                    r.get::<_, String>(6)?,
                    r.get::<_, String>(7)?,
                    r.get::<_, Option<String>>(8)?,
                    r.get::<_, String>(9)?,
                    r.get::<_, i64>(10)?,
                    r.get::<_, String>(11)?,
                    r.get::<_, String>(12)?,
                ))
            })?;
            let mut out = Vec::new();
            for row in rows {
                let (
                    id,
                    studio_id,
                    name,
                    kind,
                    responsibilities,
                    role_prompt,
                    deliverable_spec,
                    source,
                    upstream_version,
                    status,
                    rev,
                    created_at,
                    updated_at,
                ) = row?;
                out.push(RoleTemplate {
                    id: RoleTemplateId::parse(id)?,
                    studio_id: StudioId::parse(studio_id)?,
                    name,
                    kind: parse_role_kind(&kind)?,
                    responsibilities,
                    role_prompt,
                    deliverable_spec,
                    source,
                    upstream_version,
                    status: parse_lifecycle(&status)?,
                    revision: parse_revision(rev)?,
                    created_at,
                    updated_at,
                });
            }
            Ok(out)
        })
    }

    /// 在作品库登记或更新一部作品的稳定 ID 与目录映射。
    pub fn register_work(&self, entry: &WorkRegistration) -> Result<()> {
        let clean_title = normalize_entity_name(&entry.title, "作品标题")?;
        self.with_conn(|conn| {
            conn.execute(
                "INSERT INTO studio_works (
                    work_id, studio_id, title, last_known_path, pinned, status, registered_at, last_opened_at
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
                 ON CONFLICT(work_id) DO UPDATE SET
                   title = excluded.title,
                   last_known_path = excluded.last_known_path,
                   pinned = excluded.pinned,
                   status = excluded.status,
                   last_opened_at = excluded.last_opened_at",
                params![
                    entry.work_id.as_str(),
                    entry.studio_id.as_str(),
                    clean_title,
                    &entry.last_known_path,
                    i32::from(entry.pinned),
                    lifecycle_as_str(entry.status),
                    &entry.registered_at,
                    &entry.last_opened_at,
                ],
            )?;
            Ok(())
        })
    }

    pub fn list_registered_works(&self, studio_id: &StudioId) -> Result<Vec<WorkRegistration>> {
        self.with_conn(|conn| {
            let mut stmt = conn.prepare(
                "SELECT work_id, studio_id, title, last_known_path, pinned, status, registered_at, last_opened_at
                 FROM studio_works
                 WHERE studio_id = ?1
                 ORDER BY pinned DESC, COALESCE(last_opened_at, registered_at) DESC",
            )?;
            let rows = stmt.query_map([studio_id.as_str()], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, i32>(4)?,
                    r.get::<_, String>(5)?,
                    r.get::<_, String>(6)?,
                    r.get::<_, Option<String>>(7)?,
                ))
            })?;
            let mut out = Vec::new();
            for row in rows {
                let (
                    work_id,
                    studio_id,
                    title,
                    last_known_path,
                    pinned,
                    status,
                    registered_at,
                    last_opened_at,
                ) = row?;
                out.push(WorkRegistration {
                    work_id: WorkId::parse(work_id)?,
                    studio_id: StudioId::parse(studio_id)?,
                    title,
                    last_known_path,
                    pinned: pinned != 0,
                    status: parse_lifecycle(&status)?,
                    registered_at,
                    last_opened_at,
                });
            }
            Ok(out)
        })
    }

    /// 按 `(studio_id, idempotency_key)` 幂等追加编辑室事件，重复调用不产生第二条记录。
    pub fn append_studio_event(
        &self,
        studio_id: &StudioId,
        event: &HarnessEvent,
    ) -> Result<EventAppendOutcome> {
        let rev = i64::try_from(event.revision.value())
            .map_err(|_| Error::DbState("事件版本号溢出".into()))?;
        let scope_kind = serde_json::to_value(event.scope.kind)?
            .as_str()
            .unwrap_or("studio")
            .to_owned();
        let payload_json = serde_json::to_string(&event.payload)?;

        self.with_conn(|conn| {
            let tx = conn.transaction()?;
            if let Some(existing) = tx
                .query_row(
                    "SELECT event_id FROM studio_events WHERE studio_id = ?1 AND idempotency_key = ?2",
                    params![studio_id.as_str(), event.idempotency_key.as_str()],
                    |r| r.get::<_, String>(0),
                )
                .optional()?
            {
                return Ok(EventAppendOutcome::Duplicate(EventId::parse(existing)?));
            }

            tx.execute(
                "INSERT INTO studio_events (
                    event_id, studio_id, event_type, causation_id, correlation_id,
                    idempotency_key, scope_kind, scope_id, revision, payload_json, created_at
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
                params![
                    event.event_id.as_str(),
                    studio_id.as_str(),
                    &event.event_type,
                    event.causation_id.as_ref().map(EventId::as_str),
                    &event.correlation_id,
                    event.idempotency_key.as_str(),
                    scope_kind,
                    &event.scope.id,
                    rev,
                    payload_json,
                    &event.created_at,
                ],
            )?;
            tx.commit()?;
            Ok(EventAppendOutcome::Inserted(event.event_id.clone()))
        })
    }

    /// 持久化编辑室级或助手级 `SkillDefinition`（含正文、适用任务类型、反例与盲读标记）。
    pub fn upsert_skill_definition(
        &self,
        studio_id: &StudioId,
        entry: &SkillCatalogEntry,
        created_at: &str,
        updated_at: &str,
    ) -> Result<()> {
        let rev = i64::try_from(entry.definition.revision.value())
            .map_err(|_| Error::DbState("技能版本号溢出".into()))?;
        let owner_kind = serde_json::to_value(entry.definition.owner_scope.kind)?
            .as_str()
            .unwrap_or("studio")
            .to_owned();
        let metadata = serde_json::json!({
            "body": entry.body,
            "applicableTaskTypes": entry.applicable_task_types,
            "antiExamples": entry.anti_examples,
            "requiredCapabilities": entry.required_capabilities,
            "sourceEnabled": entry.source_enabled,
            "disclosureChapterOrder": entry.disclosure_chapter_order,
            "containsSpoilerContext": entry.contains_spoiler_context,
        });
        let metadata_json = serde_json::to_string(&metadata)?;
        self.with_conn(|conn| {
            conn.execute(
                "INSERT INTO skill_definitions (
                    id, studio_id, owner_scope_kind, owner_scope_id, source_kind,
                    name, description, command_slug, revision, content_hash,
                    status, created_at, updated_at, metadata_json
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, 'active', ?11, ?12, ?13)
                 ON CONFLICT(id) DO UPDATE SET
                    owner_scope_kind = excluded.owner_scope_kind,
                    owner_scope_id = excluded.owner_scope_id,
                    source_kind = excluded.source_kind,
                    name = excluded.name,
                    description = excluded.description,
                    command_slug = excluded.command_slug,
                    revision = excluded.revision,
                    content_hash = excluded.content_hash,
                    updated_at = excluded.updated_at,
                    metadata_json = excluded.metadata_json",
                params![
                    entry.definition.id.as_str(),
                    studio_id.as_str(),
                    owner_kind,
                    &entry.definition.owner_scope.id,
                    &entry.definition.source_kind,
                    &entry.definition.name,
                    &entry.definition.description,
                    &entry.definition.command_slug,
                    rev,
                    &entry.definition.content_hash,
                    created_at,
                    updated_at,
                    metadata_json,
                ],
            )?;
            Ok(())
        })
    }

    /// 列出编辑室下所有技能定义（供路由层先隔离后检索）。
    pub fn list_skill_definitions(&self, studio_id: &StudioId) -> Result<Vec<SkillCatalogEntry>> {
        self.with_conn(|conn| {
            let mut stmt = conn.prepare(
                "SELECT id, owner_scope_kind, owner_scope_id, source_kind, name, description,
                        command_slug, revision, content_hash, metadata_json
                 FROM skill_definitions
                 WHERE studio_id = ?1 AND status = 'active'
                 ORDER BY created_at ASC, id ASC",
            )?;
            let rows = stmt.query_map([studio_id.as_str()], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, String>(4)?,
                    r.get::<_, String>(5)?,
                    r.get::<_, Option<String>>(6)?,
                    r.get::<_, i64>(7)?,
                    r.get::<_, String>(8)?,
                    r.get::<_, String>(9)?,
                ))
            })?;
            let mut out = Vec::new();
            for row in rows {
                let (
                    id,
                    owner_kind_raw,
                    owner_id,
                    source_kind,
                    name,
                    description,
                    command_slug,
                    rev,
                    content_hash,
                    metadata_json,
                ) = row?;
                let owner_kind: ScopeKind =
                    serde_json::from_value(serde_json::Value::String(owner_kind_raw))?;
                let meta: serde_json::Value = serde_json::from_str(&metadata_json)?;
                let body = meta
                    .get("body")
                    .and_then(|v| v.as_str())
                    .unwrap_or_default()
                    .to_owned();
                let applicable_task_types = parse_string_array(meta.get("applicableTaskTypes"));
                let anti_examples = parse_string_array(meta.get("antiExamples"));
                let required_capabilities = parse_string_array(meta.get("requiredCapabilities"));
                let source_enabled = meta
                    .get("sourceEnabled")
                    .and_then(|v| v.as_bool())
                    .unwrap_or(true);
                let disclosure_chapter_order = meta
                    .get("disclosureChapterOrder")
                    .and_then(|v| v.as_u64())
                    .and_then(|n| u32::try_from(n).ok());
                let contains_spoiler_context = meta
                    .get("containsSpoilerContext")
                    .and_then(|v| v.as_bool())
                    .unwrap_or(false);
                out.push(SkillCatalogEntry {
                    definition: SkillDefinition {
                        id: SkillId::parse(id)?,
                        owner_scope: ScopeRef {
                            kind: owner_kind,
                            id: owner_id,
                        },
                        source_kind,
                        name,
                        description,
                        command_slug,
                        revision: parse_revision(rev)?,
                        content_hash,
                    },
                    body,
                    applicable_task_types,
                    anti_examples,
                    required_capabilities,
                    source_enabled,
                    disclosure_chapter_order,
                    contains_spoiler_context,
                });
            }
            Ok(out)
        })
    }

    /// 持久化编辑室/作者或助手级记忆条目（绝不写入单部作品事实）。
    pub fn upsert_studio_memory(
        &self,
        studio_id: &StudioId,
        record: &MemoryRecordInput,
    ) -> Result<()> {
        if record.work_id.is_some()
            || !matches!(
                record.entry.scope_kind,
                MemoryScopeKind::Author | MemoryScopeKind::Assistant
            )
        {
            return Err(Error::InvalidPath(
                "编辑室记忆库只允许保存作者或助手级跨书通用条目，严禁混入单部作品事实。".into(),
            ));
        }
        let rev = i64::try_from(record.entry.revision.value())
            .map_err(|_| Error::DbState("记忆版本号溢出".into()))?;
        let scope_kind = memory_scope_as_str(record.entry.scope_kind);
        let status = memory_status_as_str(record.entry.status);
        let evidence_ref_json = serde_json::to_string(&record.entry.evidence_ids)?;
        let conditions_json = serde_json::to_string(&serde_json::json!({
            "applicableTaskTypes": record.applicable_task_types,
            "conditionKey": record.condition_key,
            "spoilerSensitive": record.spoiler_sensitive,
        }))?;
        self.with_conn(|conn| {
            let existing_status: Option<String> = conn
                .query_row(
                    "SELECT status FROM studio_memory_entries WHERE id = ?1",
                    [record.entry.id.as_str()],
                    |r| r.get(0),
                )
                .optional()?;
            if existing_status.as_deref() == Some("forgotten") {
                return Err(Error::Conflict("已遗忘的记忆条目禁止复活。".into()));
            }
            conn.execute(
                "INSERT INTO studio_memory_entries (
                    id, studio_id, scope_kind, owner_id, topic, statement, source_kind,
                    evidence_ref_json, conditions_json, status, revision, superseded_by,
                    created_at, updated_at
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)
                 ON CONFLICT(id) DO UPDATE SET
                    topic = excluded.topic,
                    statement = excluded.statement,
                    conditions_json = excluded.conditions_json,
                    status = excluded.status,
                    revision = excluded.revision,
                    superseded_by = excluded.superseded_by,
                    updated_at = excluded.updated_at",
                params![
                    record.entry.id.as_str(),
                    studio_id.as_str(),
                    scope_kind,
                    &record.entry.owner_id,
                    &record.entry.topic,
                    &record.entry.statement,
                    &record.entry.source_kind,
                    evidence_ref_json,
                    conditions_json,
                    status,
                    rev,
                    record
                        .entry
                        .superseded_by
                        .as_ref()
                        .map(MemoryEntryId::as_str),
                    &record.entry.created_at,
                    &record.entry.updated_at,
                ],
            )?;
            Ok(())
        })
    }

    /// 读取编辑室级与助手级记忆记录（含状态供投影器显式隔离）。
    pub fn list_studio_memories(&self, studio_id: &StudioId) -> Result<Vec<MemoryRecordInput>> {
        self.with_conn(|conn| {
            let mut stmt = conn.prepare(
                "SELECT id, scope_kind, owner_id, topic, statement, source_kind,
                        evidence_ref_json, conditions_json, status, revision,
                        superseded_by, created_at, updated_at
                 FROM studio_memory_entries
                 WHERE studio_id = ?1
                 ORDER BY created_at ASC, id ASC",
            )?;
            let rows = stmt.query_map([studio_id.as_str()], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, String>(4)?,
                    r.get::<_, String>(5)?,
                    r.get::<_, String>(6)?,
                    r.get::<_, String>(7)?,
                    r.get::<_, String>(8)?,
                    r.get::<_, i64>(9)?,
                    r.get::<_, Option<String>>(10)?,
                    r.get::<_, String>(11)?,
                    r.get::<_, String>(12)?,
                ))
            })?;
            let mut out = Vec::new();
            for row in rows {
                let (
                    id,
                    scope_raw,
                    owner_id,
                    topic,
                    statement,
                    source_kind,
                    evidence_ref_json,
                    conditions_json,
                    status_raw,
                    rev,
                    superseded_by,
                    created_at,
                    updated_at,
                ) = row?;
                let evidence_ids: Vec<EvidenceId> = serde_json::from_str(&evidence_ref_json)?;
                let cond: serde_json::Value = serde_json::from_str(&conditions_json)?;
                out.push(MemoryRecordInput {
                    entry: MemoryEntry {
                        id: MemoryEntryId::parse(id)?,
                        scope_kind: parse_memory_scope(&scope_raw)?,
                        owner_id,
                        topic,
                        statement,
                        source_kind,
                        source_version: None,
                        evidence_ids,
                        status: parse_memory_status(&status_raw)?,
                        revision: parse_revision(rev)?,
                        superseded_by: superseded_by.map(MemoryEntryId::parse).transpose()?,
                        created_at,
                        updated_at,
                    },
                    work_id: None,
                    applicable_task_types: parse_string_array(cond.get("applicableTaskTypes")),
                    condition_key: cond
                        .get("conditionKey")
                        .and_then(|v| v.as_str())
                        .map(ToOwned::to_owned),
                    disclosure_chapter_order: None,
                    spoiler_sensitive: cond
                        .get("spoilerSensitive")
                        .and_then(|v| v.as_bool())
                        .unwrap_or(false),
                    excluded_in_current_scope: false,
                });
            }
            Ok(out)
        })
    }

    /// 遗忘一条编辑室/助手记忆：清空原文声明仅留去重墓碑，防止后台重建复活。
    pub fn forget_studio_memory(
        &self,
        studio_id: &StudioId,
        memory_id: &MemoryEntryId,
        forgotten_at: &str,
    ) -> Result<()> {
        self.with_conn(|conn| {
            let changed = conn.execute(
                "UPDATE studio_memory_entries
                 SET status = 'forgotten', statement = '', revision = revision + 1, updated_at = ?1
                 WHERE id = ?2 AND studio_id = ?3",
                params![forgotten_at, memory_id.as_str(), studio_id.as_str()],
            )?;
            if changed == 0 {
                return Err(Error::InvalidPath("待遗忘的编辑室记忆不存在。".into()));
            }
            Ok(())
        })
    }

    /// 采纳、更正、排除或替代一条编辑室/助手级记忆（支持 4B 记忆生命周期与失效传播）。
    pub fn update_studio_memory_status(
        &self,
        studio_id: &StudioId,
        memory_id: &MemoryEntryId,
        next_status: MemoryStatus,
        statement_override: Option<&str>,
        superseded_by: Option<&MemoryEntryId>,
        updated_at: &str,
    ) -> Result<()> {
        if next_status == MemoryStatus::Forgotten {
            return self.forget_studio_memory(studio_id, memory_id, updated_at);
        }
        let status_str = memory_status_as_str(next_status);
        self.with_conn(|conn| {
            let changed = if let Some(stmt) = statement_override {
                conn.execute(
                    "UPDATE studio_memory_entries
                     SET status = ?1, statement = ?2, superseded_by = COALESCE(?3, superseded_by),
                         revision = revision + 1, updated_at = ?4
                     WHERE id = ?5 AND studio_id = ?6 AND status != 'forgotten'",
                    params![
                        status_str,
                        stmt.trim(),
                        superseded_by.map(MemoryEntryId::as_str),
                        updated_at,
                        memory_id.as_str(),
                        studio_id.as_str(),
                    ],
                )?
            } else {
                conn.execute(
                    "UPDATE studio_memory_entries
                     SET status = ?1, superseded_by = COALESCE(?2, superseded_by),
                         revision = revision + 1, updated_at = ?3
                     WHERE id = ?4 AND studio_id = ?5 AND status != 'forgotten'",
                    params![
                        status_str,
                        superseded_by.map(MemoryEntryId::as_str),
                        updated_at,
                        memory_id.as_str(),
                        studio_id.as_str(),
                    ],
                )?
            };
            if changed == 0 {
                return Err(Error::InvalidPath(
                    "目标编辑室记忆不存在或已被遗忘，无法修改。".into(),
                ));
            }
            Ok(())
        })
    }

    /// 启用或停用一条编辑室技能定义（更新 `metadata_json.sourceEnabled` 与版本号）。
    pub fn toggle_skill_enabled(
        &self,
        studio_id: &StudioId,
        skill_id: &SkillId,
        enabled: bool,
        updated_at: &str,
    ) -> Result<()> {
        self.with_conn(|conn| {
            let raw: Option<String> = conn
                .query_row(
                    "SELECT metadata_json FROM skill_definitions WHERE id = ?1 AND studio_id = ?2",
                    params![skill_id.as_str(), studio_id.as_str()],
                    |r| r.get(0),
                )
                .optional()?;
            let Some(raw) = raw else {
                return Err(Error::InvalidPath("目标技能不存在。".into()));
            };
            let mut meta: serde_json::Value =
                serde_json::from_str(&raw).unwrap_or_else(|_| serde_json::json!({}));
            if let Some(obj) = meta.as_object_mut() {
                obj.insert("sourceEnabled".into(), serde_json::Value::Bool(enabled));
            }
            let updated_json = serde_json::to_string(&meta)?;
            conn.execute(
                "UPDATE skill_definitions
                 SET metadata_json = ?1, revision = revision + 1, updated_at = ?2
                 WHERE id = ?3 AND studio_id = ?4",
                params![
                    updated_json,
                    updated_at,
                    skill_id.as_str(),
                    studio_id.as_str()
                ],
            )?;
            Ok(())
        })
    }
}

fn parse_string_array(val: Option<&serde_json::Value>) -> Vec<String> {
    val.and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|item| item.as_str().map(ToOwned::to_owned))
                .collect()
        })
        .unwrap_or_default()
}

pub(crate) fn memory_scope_as_str(kind: MemoryScopeKind) -> &'static str {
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

pub(crate) fn parse_memory_scope(raw: &str) -> Result<MemoryScopeKind> {
    match raw {
        "author" => Ok(MemoryScopeKind::Author),
        "assistant" => Ok(MemoryScopeKind::Assistant),
        "work" => Ok(MemoryScopeKind::Work),
        "work_role" => Ok(MemoryScopeKind::WorkRole),
        "assignment" => Ok(MemoryScopeKind::Assignment),
        "goal" => Ok(MemoryScopeKind::Goal),
        "thread" => Ok(MemoryScopeKind::Thread),
        _ => Err(Error::DbState(format!("未知的记忆作用域：{raw}"))),
    }
}

pub(crate) fn memory_status_as_str(status: MemoryStatus) -> &'static str {
    match status {
        MemoryStatus::Candidate => "candidate",
        MemoryStatus::Active => "active",
        MemoryStatus::Excluded => "excluded",
        MemoryStatus::NeedsReview => "needs_review",
        MemoryStatus::Superseded => "superseded",
        MemoryStatus::Forgotten => "forgotten",
    }
}

pub(crate) fn parse_memory_status(raw: &str) -> Result<MemoryStatus> {
    match raw {
        "candidate" => Ok(MemoryStatus::Candidate),
        "active" => Ok(MemoryStatus::Active),
        "excluded" => Ok(MemoryStatus::Excluded),
        "needs_review" => Ok(MemoryStatus::NeedsReview),
        "superseded" => Ok(MemoryStatus::Superseded),
        "forgotten" => Ok(MemoryStatus::Forgotten),
        _ => Err(Error::DbState(format!("未知的记忆状态：{raw}"))),
    }
}

fn configure_connection(conn: &Connection, enable_wal: bool) -> Result<()> {
    if enable_wal {
        let _mode: String = conn.pragma_query_value(None, "journal_mode", |row| row.get(0))?;
        conn.pragma_update(None, "journal_mode", "WAL")?;
    }
    conn.pragma_update(None, "synchronous", "NORMAL")?;
    conn.pragma_update(None, "foreign_keys", "ON")?;
    conn.pragma_update(None, "busy_timeout", 5000)?;
    Ok(())
}

fn apply_migrations(conn: &mut Connection) -> Result<()> {
    let current: i32 = conn.pragma_query_value(None, "user_version", |row| row.get(0))?;
    if !(0..=LATEST_STUDIO_SCHEMA_VERSION).contains(&current) {
        return Err(Error::UnsupportedDbVersion {
            current,
            supported: LATEST_STUDIO_SCHEMA_VERSION,
        });
    }
    for &(version, sql) in STUDIO_MIGRATIONS {
        if version <= current {
            continue;
        }
        let tx = conn.transaction()?;
        tx.execute_batch(sql)?;
        tx.pragma_update(None, "user_version", version)?;
        tx.commit()?;
    }
    Ok(())
}

pub(crate) fn parse_revision(raw: i64) -> Result<Revision> {
    let val = u64::try_from(raw).map_err(|_| Error::DbState("数据库中的版本号非法".into()))?;
    Revision::new(val).map_err(Into::into)
}

pub(crate) fn lifecycle_as_str(status: EntityLifecycleStatus) -> &'static str {
    match status {
        EntityLifecycleStatus::Active => "active",
        EntityLifecycleStatus::Paused => "paused",
        EntityLifecycleStatus::Ended => "ended",
        EntityLifecycleStatus::Archived => "archived",
    }
}

pub(crate) fn parse_lifecycle(raw: &str) -> Result<EntityLifecycleStatus> {
    match raw {
        "active" => Ok(EntityLifecycleStatus::Active),
        "paused" => Ok(EntityLifecycleStatus::Paused),
        "ended" => Ok(EntityLifecycleStatus::Ended),
        "archived" => Ok(EntityLifecycleStatus::Archived),
        _ => Err(Error::DbState(format!("未知的生命周期状态：{raw}"))),
    }
}

pub(crate) fn role_kind_as_str(kind: RoleKind) -> &'static str {
    match kind {
        RoleKind::EditorInChief => "editor_in_chief",
        RoleKind::Standard => "standard",
    }
}

pub(crate) fn parse_role_kind(raw: &str) -> Result<RoleKind> {
    match raw {
        "editor_in_chief" => Ok(RoleKind::EditorInChief),
        "standard" => Ok(RoleKind::Standard),
        _ => Err(Error::DbState(format!("未知的岗位协议类别：{raw}"))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use zembla_core::harness::{
        identity::ScopeRef,
        ids::{IdempotencyKey, WorkId},
    };

    #[test]
    fn supports_zero_work_studio_same_name_assistants_and_idempotent_events() {
        let tmp = tempfile::tempdir().unwrap();
        let db_path = tmp.path().join("studio.db");
        let studio_id = StudioId::generate();

        {
            let db = StudioDb::open(&db_path).unwrap();
            assert_eq!(db.schema_version().unwrap(), LATEST_STUDIO_SCHEMA_VERSION);

            db.upsert_studio(&Studio {
                id: studio_id.clone(),
                name: "我的编辑室".into(),
                revision: Revision::INITIAL,
                created_at: "2026-12-29T00:00:00Z".into(),
                updated_at: "2026-12-29T00:00:00Z".into(),
            })
            .unwrap();

            // 同名两位独立主笔，各自持有独立 ID 与 PERSONA.md 路径
            for _ in 0..2 {
                let id = AssistantId::generate();
                db.create_assistant(&Assistant {
                    persona_doc_path: Assistant::default_persona_doc_path(&id),
                    id,
                    studio_id: studio_id.clone(),
                    display_name: "林岚".into(),
                    persona_revision: Revision::INITIAL,
                    personal_instructions: String::new(),
                    default_model_ref: None,
                    status: EntityLifecycleStatus::Active,
                    revision: Revision::INITIAL,
                    created_at: "2026-12-29T00:00:00Z".into(),
                    updated_at: "2026-12-29T00:00:00Z".into(),
                })
                .unwrap();
            }

            let key = IdempotencyKey::staffing_need(
                &WorkId::parse("wrk_book1").unwrap(),
                "chief-writer",
                "need-1",
            )
            .unwrap();
            let evt1 = HarnessEvent {
                event_id: EventId::generate(),
                event_type: "assistant.created".into(),
                causation_id: None,
                correlation_id: "corr-1".into(),
                idempotency_key: key.clone(),
                scope: ScopeRef::studio(&studio_id),
                revision: Revision::INITIAL,
                payload: serde_json::json!({"slot": "chief-writer"}),
                created_at: "2026-12-29T00:00:00Z".into(),
            };
            let first = db.append_studio_event(&studio_id, &evt1).unwrap();
            assert_eq!(first, EventAppendOutcome::Inserted(evt1.event_id.clone()));

            let evt2 = HarnessEvent {
                event_id: EventId::generate(),
                ..evt1.clone()
            };
            let second = db.append_studio_event(&studio_id, &evt2).unwrap();
            assert_eq!(second, EventAppendOutcome::Duplicate(evt1.event_id));
        }

        // 重开数据库后数据完整保留
        let reopened = StudioDb::open(&db_path).unwrap();
        let assistants = reopened.list_assistants(&studio_id).unwrap();
        assert_eq!(assistants.len(), 2);
        let first = &assistants[0].id;
        assert_eq!(
            reopened
                .default_assistant_id(&studio_id)
                .unwrap()
                .as_deref(),
            Some(first.as_str())
        );
        reopened
            .update_assistant(
                &studio_id,
                first,
                "改名",
                "校对",
                Some("克制"),
                "2026-12-29T01:00:00Z",
            )
            .unwrap();
        assert_eq!(
            reopened.assistant_persona(&studio_id, first).unwrap(),
            "克制"
        );
        assert_eq!(
            reopened
                .assistant_persona(&studio_id, &assistants[1].id)
                .unwrap(),
            ""
        );
        assert_eq!(
            reopened
                .default_assistant_id(&studio_id)
                .unwrap()
                .as_deref(),
            Some(first.as_str())
        );
        assert_ne!(assistants[0].id, assistants[1].id);
        assert_ne!(
            assistants[0].persona_doc_path,
            assistants[1].persona_doc_path
        );
        assert!(
            reopened
                .list_registered_works(&studio_id)
                .unwrap()
                .is_empty()
        );
    }

    #[test]
    fn rejects_future_studio_schema_version() {
        let tmp = tempfile::tempdir().unwrap();
        let db_path = tmp.path().join("studio.db");
        {
            let conn = Connection::open(&db_path).unwrap();
            conn.pragma_update(None, "user_version", 99).unwrap();
        }
        assert!(matches!(
            StudioDb::open(&db_path),
            Err(Error::UnsupportedDbVersion {
                current: 99,
                supported: LATEST_STUDIO_SCHEMA_VERSION
            })
        ));
    }
}
