//! 编辑室（Studio）级全局 SQLite 数据库连接、迁移框架与核心对象最小仓储。
//!
//! 位于受控的应用配置目录（如 `%APPDATA%\Zembla\studio.db`），与现有 `settings.json`、
//! 旧版 `agents/` 档案及作品内 `.zembla/project.db` 严格隔离，不存放任何密钥或作品正文。

use crate::{Error, Result, db::ensure_not_link};
use rusqlite::{Connection, OptionalExtension, params};
use std::{path::Path, sync::Mutex};
use zembla_core::harness::{
    identity::{
        Assistant, EntityLifecycleStatus, RoleKind, RoleTemplate, Studio, WorkRegistration,
        normalize_entity_name,
    },
    ids::{AssistantId, EventId, Revision, RoleTemplateId, StudioId, WorkId},
    runtime::HarnessEvent,
};

const STUDIO_MIGRATIONS: &[(i32, &str)] = &[(
    1,
    include_str!("../migrations_studio/0001_studio_harness_init.sql"),
)];

/// 编辑室数据库当前支持的最高 schema 版本。
pub const LATEST_STUDIO_SCHEMA_VERSION: i32 = 1;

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
                 ORDER BY created_at ASC, id ASC",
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

    /// 创建编辑室级可复用岗位模板。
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
