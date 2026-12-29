//! 最小 Forge Engine 宿主运行时与 SQLite 仓储（受控插件沙箱、双向出处定位与失效刷新）。
//!
//! 严格对齐 `docs/redesign/architecture-review.md` §8 与 `docs/redesign/forge-story-engine.md`：
//! - 插件只能通过本模块 API 读写当前作品的 Forge 表，严禁接触磁盘、密钥、网络或其他作品；
//! - 插件升级失败时原子回滚至上一可用版本；
//! - 插件停用后拒绝一切新写入，但历史记录、关系、事件与正文双向出处保持完全可读；
//! - 正文变化后 `refresh_provenance_for_path` 立即将受影响出处标记为 `stale = true` 等待刷新，绝不篡改正文。

use crate::{Error, Result, db::WorkDb, studio_db::parse_revision, work_fs::WorkRoot};
use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use zembla_core::{
    harness::{
        forge_engine::{
            ConfirmationStatus, ForgeEvent, ForgePluginCapability, ForgePluginManifest,
            ForgeProvenance, ForgeRecord, ForgeRelation, ProvenanceTargetKind,
            official_timeline_objects_plugin,
        },
        ids::{WorkId, WorkflowRunId},
    },
    path::WorkPath,
};

/// 已安装插件的宿主状态。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct InstalledForgePlugin {
    pub work_id: WorkId,
    pub plugin_id: String,
    pub status: String,
    pub manifest: ForgePluginManifest,
    pub installed_at: String,
    pub updated_at: String,
}

/// 绑定作品级上下文的 Forge 插件宿主。
pub struct ForgePluginHost<'a> {
    db: &'a WorkDb,
    work_id: &'a WorkId,
}

impl<'a> ForgePluginHost<'a> {
    pub fn new(db: &'a WorkDb, work_id: &'a WorkId) -> Self {
        Self { db, work_id }
    }

    /// 安装任意符合 `ForgePluginManifest` 契约的插件（先校验沙箱能力边界）。
    pub fn install_plugin(&self, manifest: &ForgePluginManifest, installed_at: &str) -> Result<()> {
        manifest.validate()?;
        let manifest_json = serde_json::to_string(manifest)?;
        let version = i64::from(manifest.version);
        self.db.with_conn(|conn| {
            let exists: Option<i64> = conn
                .query_row(
                    "SELECT version FROM forge_plugins WHERE work_id = ?1 AND plugin_id = ?2",
                    params![self.work_id.as_str(), &manifest.plugin_id],
                    |r| r.get(0),
                )
                .optional()?;
            if exists.is_some() {
                return Err(Error::AlreadyExists);
            }
            conn.execute(
                "INSERT INTO forge_plugins (
                    plugin_id, work_id, name, version, status, manifest_json,
                    previous_manifest_json, installed_at, updated_at
                 ) VALUES (?1, ?2, ?3, ?4, 'active', ?5, NULL, ?6, ?6)",
                params![
                    &manifest.plugin_id,
                    self.work_id.as_str(),
                    &manifest.name,
                    version,
                    manifest_json,
                    installed_at,
                ],
            )?;
            Ok(())
        })
    }

    /// 安装官方「时间线与物件追踪」插件（走完全相同的通用安装接口，无宿主特判）。
    pub fn install_official_timeline_objects(&self, installed_at: &str) -> Result<()> {
        self.install_plugin(&official_timeline_objects_plugin(), installed_at)
    }

    /// 升级已安装插件：在单事务中校验新清单并执行迁移回调；若回调失败则原子回滚，原版本保持可用。
    pub fn upgrade_plugin<F>(
        &self,
        next_manifest: &ForgePluginManifest,
        upgraded_at: &str,
        run_migration: F,
    ) -> Result<()>
    where
        F: FnOnce(&rusqlite::Transaction<'_>, u32, u32) -> Result<()>,
    {
        next_manifest.validate()?;
        let next_json = serde_json::to_string(next_manifest)?;
        let next_ver = i64::from(next_manifest.version);

        self.db.with_conn(|conn| {
            let tx = conn.transaction()?;
            let current: Option<(i64, String)> = tx
                .query_row(
                    "SELECT version, manifest_json FROM forge_plugins
                     WHERE work_id = ?1 AND plugin_id = ?2",
                    params![self.work_id.as_str(), &next_manifest.plugin_id],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()?;
            let Some((old_ver_i64, old_json)) = current else {
                return Err(Error::InvalidPath("待升级的 Forge 插件尚未安装。".into()));
            };
            let old_ver = u32::try_from(old_ver_i64)
                .map_err(|_| Error::DbState("插件旧版本号非法".into()))?;
            if next_manifest.version <= old_ver {
                return Err(Error::InvalidPath(format!(
                    "升级版本号（{}）必须大于当前版本（{}）。",
                    next_manifest.version, old_ver
                )));
            }

            // 执行插件数据迁移；若返回 Err，tx 在 drop 时自动原子回滚
            run_migration(&tx, old_ver, next_manifest.version)?;

            tx.execute(
                "UPDATE forge_plugins
                 SET name = ?1, version = ?2, manifest_json = ?3,
                     previous_manifest_json = ?4, updated_at = ?5
                 WHERE work_id = ?6 AND plugin_id = ?7",
                params![
                    &next_manifest.name,
                    next_ver,
                    next_json,
                    old_json,
                    upgraded_at,
                    self.work_id.as_str(),
                    &next_manifest.plugin_id,
                ],
            )?;
            tx.commit()?;
            Ok(())
        })
    }

    /// 停用插件：停止新写入，保留全部历史记录、关系、事件与出处供只读查阅。
    pub fn disable_plugin(&self, plugin_id: &str, disabled_at: &str) -> Result<()> {
        self.db.with_conn(|conn| {
            let changed = conn.execute(
                "UPDATE forge_plugins SET status = 'disabled', updated_at = ?1
                 WHERE work_id = ?2 AND plugin_id = ?3",
                params![disabled_at, self.work_id.as_str(), plugin_id],
            )?;
            if changed == 0 {
                return Err(Error::InvalidPath("待停用的插件未安装于当前作品。".into()));
            }
            Ok(())
        })
    }

    pub fn get_plugin(&self, plugin_id: &str) -> Result<Option<InstalledForgePlugin>> {
        self.db.with_conn(|conn| {
            let row = conn
                .query_row(
                    "SELECT work_id, plugin_id, status, manifest_json, installed_at, updated_at
                     FROM forge_plugins WHERE work_id = ?1 AND plugin_id = ?2",
                    params![self.work_id.as_str(), plugin_id],
                    |r| {
                        Ok((
                            r.get::<_, String>(0)?,
                            r.get::<_, String>(1)?,
                            r.get::<_, String>(2)?,
                            r.get::<_, String>(3)?,
                            r.get::<_, String>(4)?,
                            r.get::<_, String>(5)?,
                        ))
                    },
                )
                .optional()?;
            let Some((wid, pid, status, manifest_json, installed_at, updated_at)) = row else {
                return Ok(None);
            };
            Ok(Some(InstalledForgePlugin {
                work_id: WorkId::parse(wid)?,
                plugin_id: pid,
                status,
                manifest: serde_json::from_str(&manifest_json)?,
                installed_at,
                updated_at,
            }))
        })
    }

    /// 校验插件已安装、处于 `active` 且具备所需能力（停用插件或越界能力立即拒绝写入）。
    fn ensure_plugin_can_mutate(
        &self,
        plugin_id: &str,
        required_cap: ForgePluginCapability,
    ) -> Result<ForgePluginManifest> {
        let Some(installed) = self.get_plugin(plugin_id)? else {
            return Err(Error::InvalidPath(format!(
                "插件 {plugin_id} 未安装在当前作品，拒绝操作。"
            )));
        };
        if installed.status != "active" {
            return Err(Error::Conflict(format!(
                "插件 {plugin_id} 已停用（只读降级模式），拒绝新的写入操作。"
            )));
        }
        if !installed.manifest.capabilities.contains(&required_cap) {
            return Err(Error::InvalidPath(format!(
                "插件 {plugin_id} 未声明能力 {required_cap:?}，拒绝执行。"
            )));
        }
        Ok(installed.manifest)
    }

    /// 写入或更新一条统一 `ForgeRecord`（严拒跨作品、停用插件或未声明类型）。
    pub fn upsert_record(&self, record: &ForgeRecord) -> Result<()> {
        if &record.work_id != self.work_id {
            return Err(Error::InvalidPath("拒绝跨作品写入 Forge 记录。".into()));
        }
        let manifest =
            self.ensure_plugin_can_mutate(&record.plugin_id, ForgePluginCapability::ForgeWrite)?;
        if !manifest.record_types.is_empty()
            && !manifest
                .record_types
                .iter()
                .any(|t| t == &record.record_type)
        {
            return Err(Error::InvalidPath(format!(
                "插件 {} 未声明记录类型 {}。",
                record.plugin_id, record.record_type
            )));
        }
        let aliases_json = serde_json::to_string(&record.aliases)?;
        let fields_json = serde_json::to_string(&record.fields)?;
        let rev = i64::try_from(record.revision.value())
            .map_err(|_| Error::DbState("Forge 记录版本号溢出".into()))?;
        self.db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO forge_records (
                    id, work_id, plugin_id, record_type, title, aliases_json, branch,
                    fields_json, story_order, narrative_chapter_order, confirmation_status,
                    manual_override, revision, created_at, updated_at
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)
                 ON CONFLICT(id) DO UPDATE SET
                    title = excluded.title,
                    aliases_json = excluded.aliases_json,
                    fields_json = excluded.fields_json,
                    story_order = excluded.story_order,
                    narrative_chapter_order = excluded.narrative_chapter_order,
                    confirmation_status = excluded.confirmation_status,
                    manual_override = excluded.manual_override,
                    revision = excluded.revision,
                    updated_at = excluded.updated_at",
                params![
                    &record.id,
                    record.work_id.as_str(),
                    &record.plugin_id,
                    &record.record_type,
                    &record.title,
                    aliases_json,
                    &record.branch,
                    fields_json,
                    record.story_order,
                    record.narrative_chapter_order.map(i64::from),
                    confirmation_as_str(record.confirmation_status),
                    i32::from(record.manual_override),
                    rev,
                    &record.created_at,
                    &record.updated_at,
                ],
            )?;
            Ok(())
        })
    }

    /// 读取作品内指定插件的记录（即使插件已停用仍保持完全可读）。
    pub fn list_records(&self, plugin_id: Option<&str>) -> Result<Vec<ForgeRecord>> {
        self.db.with_conn(|conn| {
            let mut stmt = conn.prepare(
                "SELECT id, work_id, plugin_id, record_type, title, aliases_json, branch,
                        fields_json, story_order, narrative_chapter_order, confirmation_status,
                        manual_override, revision, created_at, updated_at
                 FROM forge_records
                 WHERE work_id = ?1 AND (?2 IS NULL OR plugin_id = ?2)
                 ORDER BY created_at ASC, id ASC",
            )?;
            let rows = stmt.query_map(params![self.work_id.as_str(), plugin_id], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, String>(4)?,
                    r.get::<_, String>(5)?,
                    r.get::<_, String>(6)?,
                    r.get::<_, String>(7)?,
                    r.get::<_, Option<i64>>(8)?,
                    r.get::<_, Option<i64>>(9)?,
                    r.get::<_, String>(10)?,
                    r.get::<_, i32>(11)?,
                    r.get::<_, i64>(12)?,
                    r.get::<_, String>(13)?,
                    r.get::<_, String>(14)?,
                ))
            })?;
            let mut out = Vec::new();
            for row in rows {
                let (
                    id,
                    work_id,
                    plugin_id,
                    record_type,
                    title,
                    aliases_json,
                    branch,
                    fields_json,
                    story_order,
                    narr_raw,
                    conf_raw,
                    manual,
                    rev,
                    created_at,
                    updated_at,
                ) = row?;
                out.push(ForgeRecord {
                    id,
                    work_id: WorkId::parse(work_id)?,
                    plugin_id,
                    record_type,
                    title,
                    aliases: serde_json::from_str(&aliases_json)?,
                    branch,
                    fields: serde_json::from_str(&fields_json)?,
                    story_order,
                    narrative_chapter_order: narr_raw.and_then(|n| u32::try_from(n).ok()),
                    confirmation_status: parse_confirmation(&conf_raw)?,
                    manual_override: manual != 0,
                    revision: parse_revision(rev)?,
                    created_at,
                    updated_at,
                });
            }
            Ok(out)
        })
    }

    /// 写入一条有向语义关系（单向存储、支持正反两向查询）。
    pub fn upsert_relation(&self, rel: &ForgeRelation) -> Result<()> {
        if &rel.work_id != self.work_id {
            return Err(Error::InvalidPath("拒绝跨作品写入 Forge 关系。".into()));
        }
        let manifest =
            self.ensure_plugin_can_mutate(&rel.plugin_id, ForgePluginCapability::ForgeWrite)?;
        if !manifest.relation_types.is_empty()
            && !manifest
                .relation_types
                .iter()
                .any(|t| t == &rel.relation_type)
        {
            return Err(Error::InvalidPath(format!(
                "插件 {} 未声明关系类型 {}。",
                rel.plugin_id, rel.relation_type
            )));
        }
        let rev = i64::try_from(rel.revision.value())
            .map_err(|_| Error::DbState("Forge 关系版本号溢出".into()))?;
        self.db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO forge_relations (
                    id, work_id, plugin_id, relation_type, from_record_id, to_record_id,
                    role_label, branch, effective_story_order, effective_narrative_order,
                    confirmation_status, revision, created_at, updated_at
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)
                 ON CONFLICT(id) DO UPDATE SET
                    role_label = excluded.role_label,
                    effective_story_order = excluded.effective_story_order,
                    effective_narrative_order = excluded.effective_narrative_order,
                    confirmation_status = excluded.confirmation_status,
                    revision = excluded.revision,
                    updated_at = excluded.updated_at",
                params![
                    &rel.id,
                    rel.work_id.as_str(),
                    &rel.plugin_id,
                    &rel.relation_type,
                    &rel.from_record_id,
                    &rel.to_record_id,
                    &rel.role_label,
                    &rel.branch,
                    rel.effective_story_order,
                    rel.effective_narrative_order.map(i64::from),
                    confirmation_as_str(rel.confirmation_status),
                    rev,
                    &rel.created_at,
                    &rel.updated_at,
                ],
            )?;
            Ok(())
        })
    }

    /// 双向查询某条记录的所有关联关系（出边与入边均可反查）。
    pub fn list_relations_touching(&self, record_id: &str) -> Result<Vec<ForgeRelation>> {
        self.db.with_conn(|conn| {
            let mut stmt = conn.prepare(
                "SELECT id, work_id, plugin_id, relation_type, from_record_id, to_record_id,
                        role_label, branch, effective_story_order, effective_narrative_order,
                        confirmation_status, revision, created_at, updated_at
                 FROM forge_relations
                 WHERE work_id = ?1 AND (from_record_id = ?2 OR to_record_id = ?2)
                 ORDER BY created_at ASC, id ASC",
            )?;
            let rows = stmt.query_map(params![self.work_id.as_str(), record_id], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, String>(4)?,
                    r.get::<_, String>(5)?,
                    r.get::<_, String>(6)?,
                    r.get::<_, String>(7)?,
                    r.get::<_, Option<i64>>(8)?,
                    r.get::<_, Option<i64>>(9)?,
                    r.get::<_, String>(10)?,
                    r.get::<_, i64>(11)?,
                    r.get::<_, String>(12)?,
                    r.get::<_, String>(13)?,
                ))
            })?;
            let mut out = Vec::new();
            for row in rows {
                let (
                    id,
                    work_id,
                    plugin_id,
                    relation_type,
                    from_record_id,
                    to_record_id,
                    role_label,
                    branch,
                    story_order,
                    narr_raw,
                    conf_raw,
                    rev,
                    created_at,
                    updated_at,
                ) = row?;
                out.push(ForgeRelation {
                    id,
                    work_id: WorkId::parse(work_id)?,
                    plugin_id,
                    relation_type,
                    from_record_id,
                    to_record_id,
                    role_label,
                    branch,
                    effective_story_order: story_order,
                    effective_narrative_order: narr_raw.and_then(|n| u32::try_from(n).ok()),
                    confirmation_status: parse_confirmation(&conf_raw)?,
                    revision: parse_revision(rev)?,
                    created_at,
                    updated_at,
                });
            }
            Ok(out)
        })
    }

    /// 写入一条统一 `ForgeEvent`。
    pub fn upsert_event(&self, event: &ForgeEvent) -> Result<()> {
        if &event.work_id != self.work_id {
            return Err(Error::InvalidPath("拒绝跨作品写入 Forge 事件。".into()));
        }
        let manifest =
            self.ensure_plugin_can_mutate(&event.plugin_id, ForgePluginCapability::ForgeWrite)?;
        if !manifest.event_kinds.is_empty()
            && !manifest.event_kinds.iter().any(|k| k == &event.event_kind)
        {
            return Err(Error::InvalidPath(format!(
                "插件 {} 未声明事件类型 {}。",
                event.plugin_id, event.event_kind
            )));
        }
        let participants_json = serde_json::to_string(&event.participants)?;
        let state_changes_json = serde_json::to_string(&event.state_changes)?;
        let rev = i64::try_from(event.revision.value())
            .map_err(|_| Error::DbState("Forge 事件版本号溢出".into()))?;
        self.db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO forge_events (
                    id, work_id, plugin_id, event_kind, title, branch,
                    story_order, narrative_chapter_order, participants_json,
                    state_changes_json, confirmation_status, source_run_id,
                    revision, created_at, updated_at
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)
                 ON CONFLICT(id) DO UPDATE SET
                    title = excluded.title,
                    story_order = excluded.story_order,
                    narrative_chapter_order = excluded.narrative_chapter_order,
                    participants_json = excluded.participants_json,
                    state_changes_json = excluded.state_changes_json,
                    confirmation_status = excluded.confirmation_status,
                    revision = excluded.revision,
                    updated_at = excluded.updated_at",
                params![
                    &event.id,
                    event.work_id.as_str(),
                    &event.plugin_id,
                    &event.event_kind,
                    &event.title,
                    &event.branch,
                    event.story_order,
                    event.narrative_chapter_order.map(i64::from),
                    participants_json,
                    state_changes_json,
                    confirmation_as_str(event.confirmation_status),
                    event.source_run_id.as_ref().map(WorkflowRunId::as_str),
                    rev,
                    &event.created_at,
                    &event.updated_at,
                ],
            )?;
            Ok(())
        })
    }

    /// 列出本作品下所有 Forge 事件（即使插件已停用仍保持完全可读）。
    pub fn list_events(&self, plugin_id: Option<&str>) -> Result<Vec<ForgeEvent>> {
        self.db.with_conn(|conn| {
            let mut stmt = conn.prepare(
                "SELECT id, work_id, plugin_id, event_kind, title, branch,
                        story_order, narrative_chapter_order, participants_json,
                        state_changes_json, confirmation_status, source_run_id,
                        revision, created_at, updated_at
                 FROM forge_events
                 WHERE work_id = ?1 AND (?2 IS NULL OR plugin_id = ?2)
                 ORDER BY COALESCE(story_order, 9223372036854775807) ASC, id ASC",
            )?;
            let rows = stmt.query_map(params![self.work_id.as_str(), plugin_id], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, String>(4)?,
                    r.get::<_, String>(5)?,
                    r.get::<_, Option<i64>>(6)?,
                    r.get::<_, Option<i64>>(7)?,
                    r.get::<_, String>(8)?,
                    r.get::<_, String>(9)?,
                    r.get::<_, String>(10)?,
                    r.get::<_, Option<String>>(11)?,
                    r.get::<_, i64>(12)?,
                    r.get::<_, String>(13)?,
                    r.get::<_, String>(14)?,
                ))
            })?;
            let mut out = Vec::new();
            for row in rows {
                let (
                    id,
                    work_id,
                    plugin_id,
                    event_kind,
                    title,
                    branch,
                    story_order,
                    narr_raw,
                    part_json,
                    changes_json,
                    conf_raw,
                    run_id,
                    rev,
                    created_at,
                    updated_at,
                ) = row?;
                let participants: Value = serde_json::from_str(&part_json)?;
                let state_changes: Value = serde_json::from_str(&changes_json)?;
                out.push(ForgeEvent {
                    id,
                    work_id: WorkId::parse(work_id)?,
                    plugin_id,
                    event_kind,
                    title,
                    branch,
                    story_order,
                    narrative_chapter_order: narr_raw.and_then(|n| u32::try_from(n).ok()),
                    participants,
                    state_changes,
                    confirmation_status: parse_confirmation(&conf_raw)?,
                    source_run_id: run_id.map(WorkflowRunId::parse).transpose()?,
                    revision: parse_revision(rev)?,
                    created_at,
                    updated_at,
                });
            }
            Ok(out)
        })
    }

    /// 通过宿主受控 `WorkRoot` 锚定一段正文出处（绝不在 Markdown 文件里写入任何私有标记）。
    pub fn attach_provenance(
        &self,
        root: &WorkRoot,
        req: AttachProvenanceRequest<'_>,
    ) -> Result<ForgeProvenance> {
        self.ensure_plugin_can_mutate(req.plugin_id, ForgePluginCapability::ExcerptAnchor)?;
        let wp = WorkPath::new(req.source_path)?;
        let bytes = root.read(&wp)?;
        let source_version_hash = blake3::hash(&bytes).to_hex().to_string();
        let text = String::from_utf8(bytes)
            .map_err(|_| Error::InvalidPath("锚定目标不是有效 UTF-8 文本。".into()))?;
        let byte_start_usize = text
            .find(req.excerpt_text)
            .ok_or_else(|| Error::InvalidPath("指定摘录在当前正文中未找到匹配。".into()))?;
        let byte_end_usize = byte_start_usize + req.excerpt_text.len();

        let before_start = floor_char_boundary(&text, byte_start_usize.saturating_sub(24));
        let after_end = ceil_char_boundary(&text, (byte_end_usize + 24).min(text.len()));
        let context_before = text[before_start..byte_start_usize].to_owned();
        let context_after = text[byte_end_usize..after_end].to_owned();

        let prov = ForgeProvenance {
            id: req.provenance_id.to_owned(),
            work_id: self.work_id.clone(),
            plugin_id: req.plugin_id.to_owned(),
            target_kind: req.target_kind,
            target_id: req.target_id.to_owned(),
            file_id: req.file_id.to_owned(),
            source_path: req.source_path.to_owned(),
            source_version_hash,
            byte_start: u64::try_from(byte_start_usize).unwrap_or(0),
            byte_end: u64::try_from(byte_end_usize).unwrap_or(0),
            excerpt_text: req.excerpt_text.to_owned(),
            context_before,
            context_after,
            chapter_order: req.chapter_order,
            stale: false,
            stale_reason: None,
            recorded_at: req.recorded_at.to_owned(),
        };

        let start_i64 = i64::try_from(prov.byte_start)
            .map_err(|_| Error::DbState("出处字节起点溢出".into()))?;
        let end_i64 =
            i64::try_from(prov.byte_end).map_err(|_| Error::DbState("出处字节终点溢出".into()))?;

        self.db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO forge_provenance (
                    id, work_id, plugin_id, target_kind, target_id, file_id, source_path,
                    source_version_hash, byte_start, byte_end, excerpt_text, context_before,
                    context_after, chapter_order, stale, stale_reason, recorded_at
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, 0, NULL, ?15)
                 ON CONFLICT(id) DO UPDATE SET
                    source_version_hash = excluded.source_version_hash,
                    byte_start = excluded.byte_start,
                    byte_end = excluded.byte_end,
                    excerpt_text = excluded.excerpt_text,
                    context_before = excluded.context_before,
                    context_after = excluded.context_after,
                    stale = 0,
                    stale_reason = NULL",
                params![
                    &prov.id,
                    prov.work_id.as_str(),
                    &prov.plugin_id,
                    target_kind_as_str(prov.target_kind),
                    &prov.target_id,
                    &prov.file_id,
                    &prov.source_path,
                    &prov.source_version_hash,
                    start_i64,
                    end_i64,
                    &prov.excerpt_text,
                    &prov.context_before,
                    &prov.context_after,
                    prov.chapter_order.map(i64::from),
                    &prov.recorded_at,
                ],
            )?;
            Ok(())
        })?;

        Ok(prov)
    }

    /// 从正文路径反向查询所有关联的 Forge 出处（支持盲读截止点过滤，且停用插件的历史出处仍可读）。
    pub fn reverse_lookup_by_path(
        &self,
        source_path: &str,
        cutoff_chapter_order: Option<u32>,
    ) -> Result<Vec<ForgeProvenance>> {
        self.lookup_sources(Some(source_path), None, cutoff_chapter_order)
    }

    /// 按事件或资料记录查找出处，遵守与按路径反查相同的作品和章节边界。
    pub fn sources_for_target(
        &self,
        target_id: &str,
        cutoff_chapter_order: Option<u32>,
    ) -> Result<Vec<ForgeProvenance>> {
        self.lookup_sources(None, Some(target_id), cutoff_chapter_order)
    }

    fn lookup_sources(
        &self,
        source_path: Option<&str>,
        target_id: Option<&str>,
        cutoff_chapter_order: Option<u32>,
    ) -> Result<Vec<ForgeProvenance>> {
        self.db.with_conn(|conn| {
            let mut stmt = conn.prepare(
                "SELECT id, work_id, plugin_id, target_kind, target_id, file_id, source_path,
                        source_version_hash, byte_start, byte_end, excerpt_text, context_before,
                        context_after, chapter_order, stale, stale_reason, recorded_at
                 FROM forge_provenance
                 WHERE work_id = ?1 AND (source_path = ?2 OR target_id = ?3)
                 ORDER BY byte_start ASC, id ASC",
            )?;
            let rows = stmt.query_map(
                params![self.work_id.as_str(), source_path, target_id],
                |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, String>(3)?,
                        r.get::<_, String>(4)?,
                        r.get::<_, String>(5)?,
                        r.get::<_, String>(6)?,
                        r.get::<_, String>(7)?,
                        r.get::<_, i64>(8)?,
                        r.get::<_, i64>(9)?,
                        r.get::<_, String>(10)?,
                        r.get::<_, String>(11)?,
                        r.get::<_, String>(12)?,
                        r.get::<_, Option<i64>>(13)?,
                        r.get::<_, i32>(14)?,
                        r.get::<_, Option<String>>(15)?,
                        r.get::<_, String>(16)?,
                    ))
                },
            )?;
            let mut out = Vec::new();
            for row in rows {
                let (
                    id,
                    work_id,
                    plugin_id,
                    target_kind_raw,
                    target_id,
                    file_id,
                    src_path,
                    source_version_hash,
                    start,
                    end,
                    excerpt_text,
                    context_before,
                    context_after,
                    ch_raw,
                    stale,
                    stale_reason,
                    recorded_at,
                ) = row?;
                let chapter_order = ch_raw.and_then(|n| u32::try_from(n).ok());
                if let (Some(cutoff), Some(ch)) = (cutoff_chapter_order, chapter_order)
                    && ch > cutoff
                {
                    continue;
                }
                out.push(ForgeProvenance {
                    id,
                    work_id: WorkId::parse(work_id)?,
                    plugin_id,
                    target_kind: parse_target_kind(&target_kind_raw)?,
                    target_id,
                    file_id,
                    source_path: src_path,
                    source_version_hash,
                    byte_start: u64::try_from(start).unwrap_or(0),
                    byte_end: u64::try_from(end).unwrap_or(0),
                    excerpt_text,
                    context_before,
                    context_after,
                    chapter_order,
                    stale: stale != 0,
                    stale_reason,
                    recorded_at,
                });
            }
            Ok(out)
        })
    }

    /// 正文保存或外部修改后，核对磁盘最新哈希，将所有来源版本不匹配的出处立即标为 `stale = 1` 等待刷新。
    pub fn refresh_provenance_for_path(
        &self,
        root: &WorkRoot,
        source_path: &str,
        reason: &str,
    ) -> Result<usize> {
        let wp = WorkPath::new(source_path)?;
        let current_hash = match root.read(&wp) {
            Ok(bytes) => Some(blake3::hash(&bytes).to_hex().to_string()),
            Err(_) => None,
        };
        self.db.with_conn(|conn| {
            let count = match current_hash {
                Some(hash) => conn.execute(
                    "UPDATE forge_provenance
                     SET stale = 1, stale_reason = ?1
                     WHERE work_id = ?2 AND source_path = ?3
                       AND source_version_hash != ?4 AND stale = 0",
                    params![reason, self.work_id.as_str(), source_path, hash],
                )?,
                None => conn.execute(
                    "UPDATE forge_provenance
                     SET stale = 1, stale_reason = ?1
                     WHERE work_id = ?2 AND source_path = ?3 AND stale = 0",
                    params![
                        "目标正文文件已不存在，出处失联",
                        self.work_id.as_str(),
                        source_path
                    ],
                )?,
            };
            Ok(count)
        })
    }
}

/// 锚定正文出处的请求参数。
pub struct AttachProvenanceRequest<'a> {
    pub provenance_id: &'a str,
    pub plugin_id: &'a str,
    pub target_kind: ProvenanceTargetKind,
    pub target_id: &'a str,
    pub file_id: &'a str,
    pub source_path: &'a str,
    pub excerpt_text: &'a str,
    pub chapter_order: Option<u32>,
    pub recorded_at: &'a str,
}

fn floor_char_boundary(s: &str, mut idx: usize) -> usize {
    idx = idx.min(s.len());
    while idx > 0 && !s.is_char_boundary(idx) {
        idx -= 1;
    }
    idx
}

fn ceil_char_boundary(s: &str, mut idx: usize) -> usize {
    idx = idx.min(s.len());
    while idx < s.len() && !s.is_char_boundary(idx) {
        idx += 1;
    }
    idx
}

fn confirmation_as_str(status: ConfirmationStatus) -> &'static str {
    match status {
        ConfirmationStatus::Confirmed => "confirmed",
        ConfirmationStatus::Candidate => "candidate",
        ConfirmationStatus::Disputed => "disputed",
        ConfirmationStatus::PlannedOnly => "planned_only",
    }
}

fn parse_confirmation(raw: &str) -> Result<ConfirmationStatus> {
    match raw {
        "confirmed" => Ok(ConfirmationStatus::Confirmed),
        "candidate" => Ok(ConfirmationStatus::Candidate),
        "disputed" => Ok(ConfirmationStatus::Disputed),
        "planned_only" => Ok(ConfirmationStatus::PlannedOnly),
        _ => Err(Error::DbState(format!("未知的 Forge 确认状态：{raw}"))),
    }
}

fn target_kind_as_str(kind: ProvenanceTargetKind) -> &'static str {
    match kind {
        ProvenanceTargetKind::Record => "record",
        ProvenanceTargetKind::Relation => "relation",
        ProvenanceTargetKind::Event => "event",
    }
}

fn parse_target_kind(raw: &str) -> Result<ProvenanceTargetKind> {
    match raw {
        "record" => Ok(ProvenanceTargetKind::Record),
        "relation" => Ok(ProvenanceTargetKind::Relation),
        "event" => Ok(ProvenanceTargetKind::Event),
        _ => Err(Error::DbState(format!("未知的出处目标类型：{raw}"))),
    }
}
