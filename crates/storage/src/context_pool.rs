//! 作品共享上下文池、索引查询、证据失效传播、作品级技能/记忆与可恢复待答问题存储。
//!
//! 严格对齐 `docs/redesign/harness-context.md` 与 `docs/redesign/architecture-review.md` §7：
//! - 索引只负责引路（记录位置、别名、披露章节与失效状态），绝不代替正文核实；
//! - 原稿保存或改动后，立即把依赖旧路径与覆盖扫描范围的索引和证据标为 `stale`；
//! - 每次材料核读均经 `WorkRoot` 读取当前磁盘字节并核验 BLAKE3 哈希，绝不越出作品与盲读边界。

use crate::{
    Error, Result,
    db::WorkDb,
    studio_db::{
        memory_scope_as_str, memory_status_as_str, parse_memory_scope, parse_memory_status,
        parse_revision,
    },
    work_fs::WorkRoot,
};
use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use zembla_core::{
    harness::{
        capability::MaterialVisibility,
        context::{
            ContextSnapshot, Evidence, IndexRecord, MemoryEntry, PromptAssemblyManifest,
            SkillBinding, SkillTriggerMode,
        },
        identity::{ScopeKind, ScopeRef},
        ids::{
            AttemptId, ContextSnapshotId, EvidenceId, IndexRecordId, MemoryEntryId, Revision,
            SkillBindingId, SkillId, StepId, WorkId, WorkflowRunId,
        },
        prompt_assembly::MaterialExcerpt,
        skills_memory::MemoryRecordInput,
    },
    path::WorkPath,
};

/// 索引检索命中项（附带路径、披露章节与过期标志）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ScopedIndexHit {
    pub record: IndexRecord,
    pub source_path: String,
    pub disclosure_chapter_order: Option<u32>,
}

/// 可恢复的作者待答问题记录。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct OpenQuestionRecord {
    pub id: String,
    pub work_id: WorkId,
    pub run_id: WorkflowRunId,
    pub step_id: Option<StepId>,
    pub goal_revision: Revision,
    pub topic_key: String,
    pub prompt: String,
    pub options: Vec<String>,
    pub recommended_option: Option<String>,
    pub blocking: bool,
    pub status: String,
    pub answer_text: Option<String>,
    pub answered_at: Option<String>,
    pub created_at: String,
}

/// 持久化作品级 `SkillBinding`。
pub fn upsert_work_skill_binding(
    db: &WorkDb,
    expected_work_id: &WorkId,
    binding: &SkillBinding,
    created_at: &str,
    updated_at: &str,
) -> Result<()> {
    let target_kind = serde_json::to_value(binding.target_scope.kind)?
        .as_str()
        .unwrap_or("work")
        .to_owned();
    let trigger_mode = serde_json::to_value(binding.trigger_mode)?
        .as_str()
        .unwrap_or("on_demand")
        .to_owned();
    let skill_rev = i64::try_from(binding.skill_revision.value())
        .map_err(|_| Error::DbState("技能修订号溢出".into()))?;
    let rev = i64::try_from(binding.revision.value())
        .map_err(|_| Error::DbState("绑定版本号溢出".into()))?;
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO work_skill_bindings (
                id, work_id, skill_id, skill_revision, target_kind, target_id,
                trigger_mode, enabled, required, priority, override_mode,
                revision, created_at, updated_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, 'explicit', ?11, ?12, ?13)
             ON CONFLICT(id) DO UPDATE SET
                skill_revision = excluded.skill_revision,
                trigger_mode = excluded.trigger_mode,
                enabled = excluded.enabled,
                required = excluded.required,
                priority = excluded.priority,
                revision = excluded.revision,
                updated_at = excluded.updated_at",
            params![
                binding.id.as_str(),
                expected_work_id.as_str(),
                binding.skill_id.as_str(),
                skill_rev,
                target_kind,
                &binding.target_scope.id,
                trigger_mode,
                i32::from(binding.enabled),
                i32::from(binding.required),
                binding.priority,
                rev,
                created_at,
                updated_at,
            ],
        )?;
        Ok(())
    })
}

/// 读取作品内全部 `SkillBinding`。
pub fn list_work_skill_bindings(
    db: &WorkDb,
    expected_work_id: &WorkId,
) -> Result<Vec<SkillBinding>> {
    db.with_conn(|conn| {
        let mut stmt = conn.prepare(
            "SELECT id, skill_id, skill_revision, target_kind, target_id,
                    trigger_mode, enabled, required, priority, revision
             FROM work_skill_bindings
             WHERE work_id = ?1
             ORDER BY created_at ASC, id ASC",
        )?;
        let rows = stmt.query_map([expected_work_id.as_str()], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, i64>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, String>(4)?,
                r.get::<_, String>(5)?,
                r.get::<_, i32>(6)?,
                r.get::<_, i32>(7)?,
                r.get::<_, i32>(8)?,
                r.get::<_, i64>(9)?,
            ))
        })?;
        let mut out = Vec::new();
        for row in rows {
            let (
                id,
                skill_id,
                skill_rev,
                target_kind_raw,
                target_id,
                trigger_raw,
                enabled,
                required,
                priority,
                rev,
            ) = row?;
            let kind: ScopeKind = serde_json::from_value(Value::String(target_kind_raw))?;
            let trigger_mode: SkillTriggerMode =
                serde_json::from_value(Value::String(trigger_raw))?;
            out.push(SkillBinding {
                id: SkillBindingId::parse(id)?,
                skill_id: SkillId::parse(skill_id)?,
                skill_revision: parse_revision(skill_rev)?,
                target_scope: ScopeRef {
                    kind,
                    id: target_id,
                },
                trigger_mode,
                enabled: enabled != 0,
                required: required != 0,
                priority,
                revision: parse_revision(rev)?,
            });
        }
        Ok(out)
    })
}

/// 持久化作品级记忆条目（作品约定、岗位交接、任职特例或目标约束）。
pub fn upsert_work_memory(
    db: &WorkDb,
    expected_work_id: &WorkId,
    record: &MemoryRecordInput,
) -> Result<()> {
    if record.work_id.as_ref() != Some(expected_work_id) {
        return Err(Error::InvalidPath("拒绝跨作品写入作品记忆条目。".into()));
    }
    let rev = i64::try_from(record.entry.revision.value())
        .map_err(|_| Error::DbState("记忆版本号溢出".into()))?;
    let evidence_ref_json = serde_json::to_string(&record.entry.evidence_ids)?;
    let visibility_scope_json = serde_json::to_string(&serde_json::json!({
        "applicableTaskTypes": record.applicable_task_types,
        "conditionKey": record.condition_key,
        "disclosureChapterOrder": record.disclosure_chapter_order,
        "spoilerSensitive": record.spoiler_sensitive,
        "excludedInCurrentScope": record.excluded_in_current_scope,
    }))?;
    db.with_conn(|conn| {
        let existing_status: Option<String> = conn
            .query_row(
                "SELECT status FROM work_memory_entries WHERE id = ?1",
                [record.entry.id.as_str()],
                |r| r.get(0),
            )
            .optional()?;
        if existing_status.as_deref() == Some("forgotten") {
            return Err(Error::Conflict("已遗忘的记忆条目禁止复活。".into()));
        }
        conn.execute(
            "INSERT INTO work_memory_entries (
                id, work_id, scope_kind, owner_id, topic, statement, source_kind,
                source_version, evidence_ref_json, visibility_scope_json, status,
                revision, superseded_by, created_at, updated_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)
             ON CONFLICT(id) DO UPDATE SET
                topic = excluded.topic,
                statement = excluded.statement,
                source_version = excluded.source_version,
                evidence_ref_json = excluded.evidence_ref_json,
                visibility_scope_json = excluded.visibility_scope_json,
                status = excluded.status,
                revision = excluded.revision,
                superseded_by = excluded.superseded_by,
                updated_at = excluded.updated_at",
            params![
                record.entry.id.as_str(),
                expected_work_id.as_str(),
                memory_scope_as_str(record.entry.scope_kind),
                &record.entry.owner_id,
                &record.entry.topic,
                &record.entry.statement,
                &record.entry.source_kind,
                &record.entry.source_version,
                evidence_ref_json,
                visibility_scope_json,
                memory_status_as_str(record.entry.status),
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

/// 读取作品级全部记忆条目。
pub fn list_work_memories(
    db: &WorkDb,
    expected_work_id: &WorkId,
) -> Result<Vec<MemoryRecordInput>> {
    db.with_conn(|conn| {
        let mut stmt = conn.prepare(
            "SELECT id, scope_kind, owner_id, topic, statement, source_kind,
                    source_version, evidence_ref_json, visibility_scope_json,
                    status, revision, superseded_by, created_at, updated_at
             FROM work_memory_entries
             WHERE work_id = ?1
             ORDER BY created_at ASC, id ASC",
        )?;
        let rows = stmt.query_map([expected_work_id.as_str()], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, String>(4)?,
                r.get::<_, String>(5)?,
                r.get::<_, Option<String>>(6)?,
                r.get::<_, String>(7)?,
                r.get::<_, String>(8)?,
                r.get::<_, String>(9)?,
                r.get::<_, i64>(10)?,
                r.get::<_, Option<String>>(11)?,
                r.get::<_, String>(12)?,
                r.get::<_, String>(13)?,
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
                source_version,
                evidence_ref_json,
                vis_json,
                status_raw,
                rev,
                superseded_by,
                created_at,
                updated_at,
            ) = row?;
            let evidence_ids: Vec<EvidenceId> = serde_json::from_str(&evidence_ref_json)?;
            let vis: Value = serde_json::from_str(&vis_json)?;
            let applicable_task_types = vis
                .get("applicableTaskTypes")
                .and_then(|v| v.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|x| x.as_str().map(ToOwned::to_owned))
                        .collect()
                })
                .unwrap_or_default();
            out.push(MemoryRecordInput {
                entry: MemoryEntry {
                    id: MemoryEntryId::parse(id)?,
                    scope_kind: parse_memory_scope(&scope_raw)?,
                    owner_id,
                    topic,
                    statement,
                    source_kind,
                    source_version,
                    evidence_ids,
                    status: parse_memory_status(&status_raw)?,
                    revision: parse_revision(rev)?,
                    superseded_by: superseded_by.map(MemoryEntryId::parse).transpose()?,
                    created_at,
                    updated_at,
                },
                work_id: Some(expected_work_id.clone()),
                applicable_task_types,
                condition_key: vis
                    .get("conditionKey")
                    .and_then(|v| v.as_str())
                    .map(ToOwned::to_owned),
                disclosure_chapter_order: vis
                    .get("disclosureChapterOrder")
                    .and_then(|v| v.as_u64())
                    .and_then(|n| u32::try_from(n).ok()),
                spoiler_sensitive: vis
                    .get("spoilerSensitive")
                    .and_then(|v| v.as_bool())
                    .unwrap_or(false),
                excluded_in_current_scope: vis
                    .get("excludedInCurrentScope")
                    .and_then(|v| v.as_bool())
                    .unwrap_or(false),
            });
        }
        Ok(out)
    })
}

/// 遗忘一条作品级记忆：清除正文内容、标为 `forgotten`，绝不静默复活。
pub fn forget_work_memory(
    db: &WorkDb,
    expected_work_id: &WorkId,
    memory_id: &MemoryEntryId,
    forgotten_at: &str,
) -> Result<()> {
    db.with_conn(|conn| {
        let changed = conn.execute(
            "UPDATE work_memory_entries
             SET status = 'forgotten', statement = '', invalidated_reason = 'author_forgotten',
                 revision = revision + 1, updated_at = ?1
             WHERE id = ?2 AND work_id = ?3",
            params![forgotten_at, memory_id.as_str(), expected_work_id.as_str()],
        )?;
        if changed == 0 {
            return Err(Error::InvalidPath(
                "待遗忘的作品记忆不存在或不属于当前作品。".into(),
            ));
        }
        Ok(())
    })
}

/// 采纳、更正、排除或替代一条作品级七层记忆（已遗忘的条目禁止复活）。
pub fn update_work_memory_status(
    db: &WorkDb,
    expected_work_id: &WorkId,
    memory_id: &MemoryEntryId,
    next_status: zembla_core::harness::context::MemoryStatus,
    statement_override: Option<&str>,
    superseded_by: Option<&MemoryEntryId>,
    updated_at: &str,
) -> Result<()> {
    if next_status == zembla_core::harness::context::MemoryStatus::Forgotten {
        return forget_work_memory(db, expected_work_id, memory_id, updated_at);
    }
    let status_str = memory_status_as_str(next_status);
    db.with_conn(|conn| {
        let changed = if let Some(stmt) = statement_override {
            conn.execute(
                "UPDATE work_memory_entries
                 SET status = ?1, statement = ?2, superseded_by = COALESCE(?3, superseded_by),
                     revision = revision + 1, updated_at = ?4
                 WHERE id = ?5 AND work_id = ?6 AND status != 'forgotten'",
                params![
                    status_str,
                    stmt.trim(),
                    superseded_by.map(MemoryEntryId::as_str),
                    updated_at,
                    memory_id.as_str(),
                    expected_work_id.as_str(),
                ],
            )?
        } else {
            conn.execute(
                "UPDATE work_memory_entries
                 SET status = ?1, superseded_by = COALESCE(?2, superseded_by),
                     revision = revision + 1, updated_at = ?3
                 WHERE id = ?4 AND work_id = ?5 AND status != 'forgotten'",
                params![
                    status_str,
                    superseded_by.map(MemoryEntryId::as_str),
                    updated_at,
                    memory_id.as_str(),
                    expected_work_id.as_str(),
                ],
            )?
        };
        if changed == 0 {
            return Err(Error::InvalidPath(
                "目标作品记忆不存在、不属于当前作品或已被遗忘。".into(),
            ));
        }
        Ok(())
    })
}

/// 记录一条可核对出处的证据（支持可选的章节范围元数据以捕获“否定结论依赖”）。
pub fn save_evidence(
    db: &WorkDb,
    expected_work_id: &WorkId,
    evidence: &Evidence,
    chapter_order: Option<u32>,
    spoiler_tagged: bool,
    search_scope_paths: &[String],
) -> Result<()> {
    if &evidence.work_id != expected_work_id {
        return Err(Error::InvalidPath("拒绝跨作品保存证据记录。".into()));
    }
    let scope_json = serde_json::to_string(search_scope_paths)?;
    let byte_start = evidence
        .byte_range
        .map(|(s, _)| i64::try_from(s).map_err(|_| Error::DbState("字节偏移溢出".into())))
        .transpose()?;
    let byte_end = evidence
        .byte_range
        .map(|(_, e)| i64::try_from(e).map_err(|_| Error::DbState("字节偏移溢出".into())))
        .transpose()?;
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO harness_evidence (
                id, work_id, source_path, source_version, excerpt_hash,
                byte_start, byte_end, chapter_order, spoiler_tagged,
                search_scope_json, stale, stale_reason, recorded_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, 0, NULL, ?11)
             ON CONFLICT(id) DO UPDATE SET
                source_version = excluded.source_version,
                excerpt_hash = excluded.excerpt_hash,
                stale = 0,
                stale_reason = NULL",
            params![
                evidence.id.as_str(),
                evidence.work_id.as_str(),
                &evidence.source_path,
                &evidence.source_version,
                &evidence.excerpt_hash,
                byte_start,
                byte_end,
                chapter_order.map(i64::from),
                i32::from(spoiler_tagged),
                scope_json,
                &evidence.recorded_at,
            ],
        )?;
        Ok(())
    })
}

/// 当某个路径的原稿被保存、修改或回退时，立即把直接引用该路径或扫描范围覆盖该路径的证据与索引标为 `stale`。
///
/// 这直接解决 `harness-context.md` §3「第 12 章补写放回动作使第 9–14 章否定结论失效」的问题。
pub fn invalidate_for_changed_path(
    db: &WorkDb,
    expected_work_id: &WorkId,
    changed_path: &str,
    reason: &str,
    invalidated_at: &str,
) -> Result<(usize, usize)> {
    db.with_conn(|conn| {
        let tx = conn.transaction()?;
        // 1. 直接指向该路径的索引标 stale
        let stale_indexes = tx.execute(
            "UPDATE harness_index_records
             SET stale = 1, updated_at = ?1
             WHERE work_id = ?2 AND source_path = ?3 AND stale = 0",
            params![invalidated_at, expected_work_id.as_str(), changed_path],
        )?;

        // 2. 直接指向该路径，或 `search_scope_json` 覆盖该路径的证据标 stale
        let candidates: Vec<(String, Option<String>, String)> = {
            let mut stmt = tx.prepare(
                "SELECT id, source_path, search_scope_json
                 FROM harness_evidence
                 WHERE work_id = ?1 AND stale = 0",
            )?;
            let rows = stmt.query_map([expected_work_id.as_str()], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, Option<String>>(1)?,
                    r.get::<_, String>(2)?,
                ))
            })?;
            let mut list = Vec::new();
            for r in rows {
                list.push(r?);
            }
            list
        };

        let mut stale_evidence = 0usize;
        for (ev_id, src_path, scope_json) in candidates {
            let direct_hit = src_path.as_deref() == Some(changed_path);
            let scope_paths: Vec<String> = serde_json::from_str(&scope_json).unwrap_or_default();
            let scope_hit = scope_paths.iter().any(|p| p == changed_path);
            if direct_hit || scope_hit {
                tx.execute(
                    "UPDATE harness_evidence SET stale = 1, stale_reason = ?1 WHERE id = ?2",
                    params![reason, ev_id],
                )?;
                stale_evidence += 1;
            }
        }

        tx.commit()?;
        Ok((stale_indexes, stale_evidence))
    })
}

/// 查询某条证据是否已被标为过期。
pub fn is_evidence_stale(
    db: &WorkDb,
    expected_work_id: &WorkId,
    evidence_id: &EvidenceId,
) -> Result<Option<bool>> {
    db.with_conn(|conn| {
        let stale: Option<i32> = conn
            .query_row(
                "SELECT stale FROM harness_evidence WHERE id = ?1 AND work_id = ?2",
                params![evidence_id.as_str(), expected_work_id.as_str()],
                |r| r.get(0),
            )
            .optional()?;
        Ok(stale.map(|v| v != 0))
    })
}

/// 写入或更新一条目录/对象索引记录（仅引路，不替代正文核实）。
pub fn upsert_index_record(
    db: &WorkDb,
    expected_work_id: &WorkId,
    record: &IndexRecord,
    source_path: &str,
    disclosure_chapter_order: Option<u32>,
) -> Result<()> {
    if &record.work_id != expected_work_id {
        return Err(Error::InvalidPath("拒绝跨作品写入索引记录。".into()));
    }
    let aliases_json = serde_json::to_string(&record.aliases)?;
    let source_version = i64::try_from(record.source_version.value())
        .map_err(|_| Error::DbState("索引版本号溢出".into()))?;
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO harness_index_records (
                id, work_id, record_kind, canonical_name, aliases_json,
                source_path, disclosure_chapter_order, source_version, stale, updated_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
             ON CONFLICT(id) DO UPDATE SET
                canonical_name = excluded.canonical_name,
                aliases_json = excluded.aliases_json,
                source_path = excluded.source_path,
                disclosure_chapter_order = excluded.disclosure_chapter_order,
                source_version = excluded.source_version,
                stale = excluded.stale,
                updated_at = excluded.updated_at",
            params![
                record.id.as_str(),
                record.work_id.as_str(),
                &record.record_kind,
                &record.canonical_name,
                aliases_json,
                source_path,
                disclosure_chapter_order.map(i64::from),
                source_version,
                i32::from(record.stale),
                &record.updated_at,
            ],
        )?;
        Ok(())
    })
}

/// 按名称或别名在受控可见范围内查询索引（先隔离作品、前缀与盲读截止点，再匹配关键词）。
pub fn query_scoped_index(
    db: &WorkDb,
    visibility: &MaterialVisibility,
    cutoff_chapter_order: Option<u32>,
    keyword: &str,
) -> Result<Vec<ScopedIndexHit>> {
    let kw_lower = keyword.trim().to_lowercase();
    db.with_conn(|conn| {
        let mut stmt = conn.prepare(
            "SELECT id, work_id, record_kind, canonical_name, aliases_json,
                    source_path, disclosure_chapter_order, source_version, stale, updated_at
             FROM harness_index_records
             WHERE work_id = ?1
             ORDER BY updated_at DESC, id ASC",
        )?;
        let rows = stmt.query_map([visibility.work_id.as_str()], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, String>(4)?,
                r.get::<_, String>(5)?,
                r.get::<_, Option<i64>>(6)?,
                r.get::<_, i64>(7)?,
                r.get::<_, i32>(8)?,
                r.get::<_, String>(9)?,
            ))
        })?;

        let mut hits = Vec::new();
        for row in rows {
            let (
                id,
                work_id,
                record_kind,
                canonical_name,
                aliases_json,
                source_path,
                disclosure_raw,
                source_version,
                stale,
                updated_at,
            ) = row?;
            let parsed_work = WorkId::parse(work_id)?;
            if !visibility.allows_path(&parsed_work, &source_path) {
                continue;
            }
            let disclosure = disclosure_raw.and_then(|n| u32::try_from(n).ok());
            if let (Some(cutoff), Some(disc)) = (cutoff_chapter_order, disclosure)
                && disc > cutoff
            {
                continue;
            }
            let aliases: Vec<String> = serde_json::from_str(&aliases_json)?;
            let matched = kw_lower.is_empty()
                || canonical_name.to_lowercase().contains(&kw_lower)
                || aliases.iter().any(|a| a.to_lowercase().contains(&kw_lower));
            if !matched {
                continue;
            }
            hits.push(ScopedIndexHit {
                record: IndexRecord {
                    id: IndexRecordId::parse(id)?,
                    work_id: parsed_work,
                    record_kind,
                    canonical_name,
                    aliases,
                    source_version: parse_revision(source_version)?,
                    stale: stale != 0,
                    updated_at,
                },
                source_path,
                disclosure_chapter_order: disclosure,
            });
        }
        Ok(hits)
    })
}

/// 沿受控 `WorkRoot` 核读原文并生成带 BLAKE3 哈希的 `MaterialExcerpt`（拒绝跨作品与越界前缀）。
pub fn read_verified_excerpt(
    root: &WorkRoot,
    visibility: &MaterialVisibility,
    target_work_id: &WorkId,
    relative_path: &str,
    chapter_order: Option<u32>,
    cutoff_chapter_order: Option<u32>,
    required: bool,
) -> Result<MaterialExcerpt> {
    if !visibility.allows_path(target_work_id, relative_path) {
        return Err(Error::InvalidPath(
            "目标文件不在当前可见范围或作品边界内，拒绝核读。".into(),
        ));
    }
    if let (Some(cutoff), Some(ch)) = (cutoff_chapter_order, chapter_order)
        && ch > cutoff
    {
        return Err(Error::InvalidPath(
            "目标章节超过剧情披露截止点，拒绝核读。".into(),
        ));
    }
    let wp = WorkPath::new(relative_path)?;
    let bytes = root.read(&wp)?;
    let hash = blake3::hash(&bytes).to_hex().to_string();
    let content = String::from_utf8(bytes)
        .map_err(|_| Error::InvalidPath("目标文件不是有效的 UTF-8 文本。".into()))?;
    Ok(MaterialExcerpt {
        evidence_id: EvidenceId::generate(),
        work_id: target_work_id.clone(),
        source_path: relative_path.to_owned(),
        source_version: hash,
        chapter_order,
        spoiler_tagged: false,
        required,
        content,
    })
}

/// 持久化 `ContextSnapshot`（校验快照与可见范围的作品归属一致）。
pub fn save_context_snapshot(db: &WorkDb, snapshot: &ContextSnapshot) -> Result<()> {
    if snapshot.work_id != snapshot.visibility.work_id {
        return Err(Error::InvalidPath(
            "上下文快照与可见范围所属作品不一致，拒绝保存。".into(),
        ));
    }
    let work_rev = i64::try_from(snapshot.work_revision.value())
        .map_err(|_| Error::DbState("作品版本号溢出".into()))?;
    let visibility_json = serde_json::to_string(&snapshot.visibility)?;
    let evidence_ids_json = serde_json::to_string(&snapshot.evidence_ids)?;
    let selected_paths_json = serde_json::to_string(&snapshot.selected_paths)?;
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO harness_context_snapshots (
                id, work_id, work_revision, visibility_json,
                evidence_ids_json, selected_paths_json, created_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![
                snapshot.id.as_str(),
                snapshot.work_id.as_str(),
                work_rev,
                visibility_json,
                evidence_ids_json,
                selected_paths_json,
                &snapshot.created_at,
            ],
        )?;
        Ok(())
    })
}

/// 持久化 `PromptAssemblyManifest`（只存片段哈希与来源元数据，不存密钥或整份正文拷贝）。
pub fn save_prompt_assembly(
    db: &WorkDb,
    work_id: &WorkId,
    run_id: Option<&WorkflowRunId>,
    step_id: Option<&StepId>,
    attempt_id: Option<&AttemptId>,
    manifest: &PromptAssemblyManifest,
    created_at: &str,
) -> Result<()> {
    let budget_json = serde_json::to_string(&manifest.budget)?;
    let segments_json = serde_json::to_string(&manifest.segments)?;
    db.with_conn(|conn| {
        if let Some(att_id) = attempt_id {
            let row: Option<(String, String, String)> = conn
                .query_row(
                    "SELECT r.work_id, a.run_id, a.step_id
                     FROM workflow_attempts a
                     JOIN workflow_runs r ON r.id = a.run_id
                     WHERE a.id = ?1",
                    [att_id.as_str()],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )
                .optional()?;
            let Some((att_work, att_run, att_step)) = row else {
                return Err(Error::InvalidPath("装配清单关联的尝试不存在。".into()));
            };
            if att_work != work_id.as_str()
                || run_id.is_some_and(|r| r.as_str() != att_run)
                || step_id.is_some_and(|s| s.as_str() != att_step)
            {
                return Err(Error::InvalidPath(
                    "装配清单与尝试所属作品、运行或步骤不匹配。".into(),
                ));
            }
        }
        conn.execute(
            "INSERT INTO harness_prompt_assemblies (
                id, work_id, run_id, step_id, attempt_id, protocol_revision,
                context_snapshot_id, tool_grant_id, budget_json, segments_json,
                assembly_hash, created_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
            params![
                manifest.prompt_assembly_id.as_str(),
                work_id.as_str(),
                run_id.map(WorkflowRunId::as_str),
                step_id.map(StepId::as_str),
                attempt_id.map(AttemptId::as_str),
                &manifest.protocol_revision,
                manifest.context_snapshot_id.as_str(),
                manifest.tool_grant_id.as_str(),
                budget_json,
                segments_json,
                &manifest.assembly_hash,
                created_at,
            ],
        )?;
        Ok(())
    })
}

/// 读取最近保存的 `ContextSnapshot`。
pub fn get_context_snapshot(
    db: &WorkDb,
    expected_work_id: &WorkId,
    snapshot_id: &ContextSnapshotId,
) -> Result<Option<ContextSnapshot>> {
    db.with_conn(|conn| {
        let row = conn
            .query_row(
                "SELECT id, work_id, work_revision, visibility_json,
                        evidence_ids_json, selected_paths_json, created_at
                 FROM harness_context_snapshots
                 WHERE id = ?1 AND work_id = ?2",
                params![snapshot_id.as_str(), expected_work_id.as_str()],
                |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, i64>(2)?,
                        r.get::<_, String>(3)?,
                        r.get::<_, String>(4)?,
                        r.get::<_, String>(5)?,
                        r.get::<_, String>(6)?,
                    ))
                },
            )
            .optional()?;
        let Some((id, work_id, work_rev, vis_json, ev_json, paths_json, created_at)) = row else {
            return Ok(None);
        };
        Ok(Some(ContextSnapshot {
            id: ContextSnapshotId::parse(id)?,
            work_id: WorkId::parse(work_id)?,
            work_revision: parse_revision(work_rev)?,
            visibility: serde_json::from_str(&vis_json)?,
            evidence_ids: serde_json::from_str(&ev_json)?,
            selected_paths: serde_json::from_str(&paths_json)?,
            created_at,
        }))
    })
}

/// 幂等登记一条可恢复的作者待答问题（按 `work_id + run_id + goal_revision + topic_key` 去重）。
pub fn create_open_question(db: &WorkDb, question: &OpenQuestionRecord) -> Result<bool> {
    let goal_rev = i64::try_from(question.goal_revision.value())
        .map_err(|_| Error::DbState("目标版本号溢出".into()))?;
    let options_json = serde_json::to_string(&question.options)?;
    db.with_conn(|conn| {
        let inserted = conn.execute(
            "INSERT OR IGNORE INTO harness_open_questions (
                id, work_id, run_id, step_id, goal_revision, topic_key,
                prompt, options_json, recommended_option, blocking, status,
                answer_text, answered_at, created_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, 'open', NULL, NULL, ?11)",
            params![
                &question.id,
                question.work_id.as_str(),
                question.run_id.as_str(),
                question.step_id.as_ref().map(StepId::as_str),
                goal_rev,
                &question.topic_key,
                &question.prompt,
                options_json,
                &question.recommended_option,
                i32::from(question.blocking),
                &question.created_at,
            ],
        )?;
        Ok(inserted > 0)
    })
}

/// 回答一条待答问题（同一待答问题只能作答一次，关闭面板或超时绝不视为同意）。
pub fn answer_open_question(
    db: &WorkDb,
    expected_work_id: &WorkId,
    question_id: &str,
    answer_text: &str,
    answered_at: &str,
) -> Result<()> {
    if answer_text.trim().is_empty() {
        return Err(Error::InvalidPath(
            "回答不能为空，未作答不能当作同意。".into(),
        ));
    }
    db.with_conn(|conn| {
        let changed = conn.execute(
            "UPDATE harness_open_questions
             SET status = 'answered', answer_text = ?1, answered_at = ?2
             WHERE id = ?3 AND work_id = ?4 AND status = 'open'",
            params![
                answer_text,
                answered_at,
                question_id,
                expected_work_id.as_str()
            ],
        )?;
        if changed == 0 {
            return Err(Error::Conflict(
                "待答问题不存在、不属于当前作品或已被作答。".into(),
            ));
        }
        Ok(())
    })
}

/// 列出一次运行中所有待答/已答问题（用于重启恢复与提问去重）。
pub fn list_open_questions(
    db: &WorkDb,
    expected_work_id: &WorkId,
    run_id: &WorkflowRunId,
) -> Result<Vec<OpenQuestionRecord>> {
    db.with_conn(|conn| {
        let mut stmt = conn.prepare(
            "SELECT id, work_id, run_id, step_id, goal_revision, topic_key,
                    prompt, options_json, recommended_option, blocking, status,
                    answer_text, answered_at, created_at
             FROM harness_open_questions
             WHERE work_id = ?1 AND run_id = ?2
             ORDER BY created_at ASC, id ASC",
        )?;
        let rows = stmt.query_map(params![expected_work_id.as_str(), run_id.as_str()], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, Option<String>>(3)?,
                r.get::<_, i64>(4)?,
                r.get::<_, String>(5)?,
                r.get::<_, String>(6)?,
                r.get::<_, String>(7)?,
                r.get::<_, Option<String>>(8)?,
                r.get::<_, i32>(9)?,
                r.get::<_, String>(10)?,
                r.get::<_, Option<String>>(11)?,
                r.get::<_, Option<String>>(12)?,
                r.get::<_, String>(13)?,
            ))
        })?;
        let mut out = Vec::new();
        for row in rows {
            let (
                id,
                work_id,
                run_id,
                step_id,
                goal_rev,
                topic_key,
                prompt,
                options_json,
                recommended_option,
                blocking,
                status,
                answer_text,
                answered_at,
                created_at,
            ) = row?;
            out.push(OpenQuestionRecord {
                id,
                work_id: WorkId::parse(work_id)?,
                run_id: WorkflowRunId::parse(run_id)?,
                step_id: step_id.map(StepId::parse).transpose()?,
                goal_revision: parse_revision(goal_rev)?,
                topic_key,
                prompt,
                options: serde_json::from_str(&options_json)?,
                recommended_option,
                blocking: blocking != 0,
                status,
                answer_text,
                answered_at,
                created_at,
            });
        }
        Ok(out)
    })
}
