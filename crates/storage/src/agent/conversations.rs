use crate::{Error, Result, db::WorkDb, work::current_utc};
use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};
use zembla_core::path::WorkPath;

#[derive(Clone, Copy, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Area {
    Manuscript,
    Outline,
    Entry,
    Material,
    Guide,
    Board,
    Preference,
}

impl Area {
    fn mode(self) -> &'static str {
        match self {
            Self::Manuscript => "harness",
            Self::Outline => "harness_outline",
            Self::Entry => "harness_entry",
            Self::Material => "harness_material",
            Self::Guide => "harness_guide",
            Self::Board => "harness_board",
            Self::Preference => "harness_preference",
        }
    }
}

#[derive(Clone, Copy, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Effort {
    #[default]
    Default,
    Off,
    None,
    Minimal,
    Low,
    Medium,
    High,
    Xhigh,
    Max,
    Ultra,
}

impl Effort {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Default => "default",
            Self::Off => "off",
            Self::None => "none",
            Self::Minimal => "minimal",
            Self::Low => "low",
            Self::Medium => "medium",
            Self::High => "high",
            Self::Xhigh => "xhigh",
            Self::Max => "max",
            Self::Ultra => "ultra",
        }
    }
}

#[derive(Clone, Serialize, Deserialize)]
pub struct Preferences {
    pub endpoint: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub provider_id: Option<String>,
    pub model: String,
    pub effort: Effort,
    #[serde(default)]
    pub native_effort: bool,
}

#[derive(Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Role {
    User,
    Assistant,
    Notice,
}

impl Role {
    fn as_str(self) -> &'static str {
        match self {
            Self::User => "user",
            Self::Assistant => "assistant",
            Self::Notice => "notice",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ToolEventStatus {
    Ok,
    Error,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ShellEvent {
    pub label: String,
    pub cwd: String,
    pub command: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub exit_code: Option<i32>,
    #[serde(default)]
    pub timed_out: bool,
    #[serde(default)]
    pub cancelled: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stdout: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stderr: Option<String>,
    #[serde(default)]
    pub truncated: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ToolEvent {
    pub tool: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target: Option<String>,
    pub status: ToolEventStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub summary: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub shell: Option<ShellEvent>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct CompactionRecord {
    pub summary: String,
    pub compacted_count: u32,
    pub before_tokens: u32,
    pub after_tokens: u32,
    pub created_at: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kept_recent_count: Option<u32>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct PlanStepRecord {
    pub title: String,
    pub status: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct PlanRecord {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    pub steps: Vec<PlanStepRecord>,
}

pub const DEFAULT_MESSAGE_PAGE_LIMIT: u32 = 80;
pub const MAX_MESSAGE_PAGE_LIMIT: u32 = 256;
const MAX_APPEND_BATCH: usize = 256;
/// 单次模型回复的正文与思考共用预算。工具步骤的思考会单独存为 Notice。
pub const MAX_REPLY_BYTES: usize = 16 * 1024 * 1024;
const MAX_INPUT_BYTES: usize = 2 * 1024 * 1024;
const PAGE_BYTE_BUDGET: usize = 2 * MAX_REPLY_BYTES;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct MessageAttachment {
    pub path: String,
    pub name: String,
    pub kind: String,
    pub extension: String,
    pub size_bytes: u64,
    pub hash: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub excerpt: Option<String>,
}

#[derive(Serialize, Deserialize)]
pub struct Message {
    /// Stored, not model input. Only the ContinueTurn action can set this flag.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub continue_turn: bool,
    pub role: Role,
    pub content: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reasoning: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model_context: Option<Vec<serde_json::Value>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool_event: Option<ToolEvent>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub compaction: Option<CompactionRecord>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub plan: Option<PlanRecord>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub attachments: Vec<MessageAttachment>,
}

#[derive(Serialize)]
pub struct Summary {
    pub id: String,
    pub title: Option<String>,
    pub updated_at: String,
    pub archived: bool,
    pub pinned: bool,
}

// 这只是可恢复的操作草稿，不代表已获得审批；真正写入时仍须走原来的校验。
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct RecoveryRecord {
    pub id: String,
    pub area: String,
    pub request: serde_json::Value,
    pub preview: serde_json::Value,
    pub state: RecoveryState,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RecoveryState {
    Preparing,
    Pending,
    InFlight,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct WorkDecision {
    pub id: String,
    pub content: String,
    pub source_conversation_id: String,
    pub updated_at: String,
}

fn read_decisions(conn: &rusqlite::Connection) -> Result<Vec<WorkDecision>> {
    let mut stmt = conn.prepare("SELECT id, content, source_conversation_id, updated_at FROM work_decisions ORDER BY updated_at DESC, id DESC")?;
    let rows = stmt.query_map([], |row| {
        Ok(WorkDecision {
            id: row.get(0)?,
            content: row.get(1)?,
            source_conversation_id: row.get(2)?,
            updated_at: row.get(3)?,
        })
    })?;
    Ok(rows.collect::<std::result::Result<Vec<_>, _>>()?)
}

mod usage;
pub use usage::{Counters, UsageTotals, begin_usage, finish_usage};
use usage::{round_totals, session_totals};

#[derive(Serialize)]
pub struct Conversation {
    pub usage: UsageTotals,
    pub round_usage: std::collections::BTreeMap<u32, UsageTotals>,
    pub summary: Summary,
    pub preferences: Preferences,
    pub messages: Vec<Message>,
    pub recovery: Vec<RecoveryRecord>,
    pub latest_plan: Option<PlanRecord>,
    pub decisions: Vec<WorkDecision>,
    /// 最后一条非过程消息是否为用户请求，不受显示窗口限制。
    pub has_unanswered_user: bool,
    pub total_messages: u32,
    pub oldest_seq: u32,
    pub has_more: bool,
}

#[derive(Serialize)]
pub struct MessagePage {
    pub round_usage: std::collections::BTreeMap<u32, UsageTotals>,
    pub messages: Vec<Message>,
    pub total_messages: u32,
    pub oldest_seq: u32,
    pub has_more: bool,
}

#[derive(Deserialize)]
pub struct ProviderRoute {
    pub id: String,
    pub endpoint: String,
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case")]
pub enum Update {
    Append {
        messages: Vec<Message>,
    },
    ContinueTurn {
        messages: Vec<Message>,
    },
    Options {
        model: String,
        effort: Effort,
        provider: Option<ProviderRoute>,
    },
    Recovery {
        records: Vec<RecoveryRecord>,
    },
    SaveDecision {
        id: Option<String>,
        content: String,
    },
    RemoveDecision {
        id: String,
    },
}

fn validate_model(model: &str) -> Result<()> {
    if model.trim().is_empty() || model.len() > 128 || model.chars().any(char::is_control) {
        return Err(Error::InvalidPath("模型名称无效。".into()));
    }
    Ok(())
}

pub fn list(db: &WorkDb, area: Area) -> Result<Vec<Summary>> {
    db.with_conn(|conn| {
        if area == Area::Entry {
            let mut stmt = conn.prepare(
                "SELECT id, title, updated_at, archived, pinned FROM conversations WHERE mode IN ('harness_entry', 'harness_material') AND harness_settings IS NOT NULL ORDER BY updated_at DESC, id DESC",
            )?;
            let rows = stmt.query_map([], |row| {
                Ok(Summary {
                    id: row.get(0)?,
                    title: row.get(1)?,
                    updated_at: row.get(2)?,
                    archived: row.get(3)?,
                    pinned: row.get(4)?,
                })
            })?;
            return Ok(rows.collect::<std::result::Result<_, _>>()?);
        }
        let mut stmt = conn.prepare(
            "SELECT id, title, updated_at, archived, pinned FROM conversations WHERE mode = ?1 AND harness_settings IS NOT NULL ORDER BY updated_at DESC, id DESC",
        )?;
        let rows = stmt.query_map([area.mode()], |row| {
            Ok(Summary {
                id: row.get(0)?,
                title: row.get(1)?,
                updated_at: row.get(2)?,
                    archived: row.get(3)?,
                    pinned: row.get(4)?,
            })
        })?;
        Ok(rows.collect::<std::result::Result<_, _>>()?)
    })
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case")]
pub enum Manage {
    Rename { title: String },
    Archive { archived: bool },
    Pin { pinned: bool },
    Delete,
}

pub fn manage(db: &WorkDb, area: Area, id: &str, action: Manage) -> Result<Option<Summary>> {
    db.with_conn(|conn| {
        let tx = conn.transaction()?;
        // Scope by assistant area before any write (including legacy material sessions).
        let (mut summary, _, _) = query_conversation_row(&tx, area, id)?;
        match action {
            Manage::Rename { title } => {
                let title = title.trim();
                if title.is_empty() || title.chars().count() > 80 || title.chars().any(char::is_control) {
                    return Err(Error::InvalidPath("会话名称须为 1 至 80 个字，不能换行。".into()));
                }
                tx.execute("UPDATE conversations SET title = ?2 WHERE id = ?1", params![id, title])?;
                summary.title = Some(title.to_owned());
            }
            Manage::Archive { archived } => {
                tx.execute("UPDATE conversations SET archived = ?2 WHERE id = ?1", params![id, archived])?;
                summary.archived = archived;
            }
            Manage::Pin { pinned } => {
                tx.execute("UPDATE conversations SET pinned = ?2 WHERE id = ?1", params![id, pinned])?;
                summary.pinned = pinned;
            }
            Manage::Delete => {
                let pending: bool = tx.query_row(
                    "SELECT EXISTS(SELECT 1 FROM conversation_recovery WHERE conversation_id = ?1 AND payload <> '[]')",
                    [id],
                    |row| row.get(0),
                )?;
                if pending {
                    return Err(Error::InvalidPath("请先处理这条会话中待确认的修改，再删除。".into()));
                }
                // SQLite cascades messages and recovery records; saved work decisions
                // are work-level data and retain their original source ID.
                tx.execute("DELETE FROM conversations WHERE id = ?1", [id])?;
                tx.commit()?;
                return Ok(None);
            }
        }
        tx.commit()?;
        Ok(Some(summary))
    })
}

fn clamp_page_limit(limit: u32) -> u32 {
    limit.clamp(1, MAX_MESSAGE_PAGE_LIMIT)
}

fn query_conversation_row(
    conn: &rusqlite::Connection,
    area: Area,
    id: &str,
) -> Result<(Summary, String, String)> {
    let read = |row: &rusqlite::Row<'_>| {
        Ok((
            Summary {
                id: id.into(),
                title: row.get(0)?,
                updated_at: row.get(1)?,
                archived: row.get(4)?,
                pinned: row.get(5)?,
            },
            row.get(2)?,
            row.get(3)?,
        ))
    };
    let row = if area == Area::Entry {
        conn.query_row(
            "SELECT title, updated_at, harness_settings, messages, archived, pinned FROM conversations WHERE id = ?1 AND mode IN ('harness_entry', 'harness_material') AND harness_settings IS NOT NULL",
            [id],
            read,
        )
        .optional()?
    } else {
        conn.query_row(
            "SELECT title, updated_at, harness_settings, messages, archived, pinned FROM conversations WHERE id = ?1 AND mode = ?2 AND harness_settings IS NOT NULL",
            [id, area.mode()],
            read,
        )
        .optional()?
    };
    row.ok_or_else(|| Error::InvalidPath("当前区域没有这条助手会话。".into()))
}

pub(crate) fn backfill_single_legacy_messages(
    conn: &rusqlite::Connection,
    conversation_id: &str,
    raw_messages: &str,
    created_at: &str,
) -> Result<()> {
    let trimmed = raw_messages.trim();
    if trimmed.is_empty() || trimmed == "[]" {
        return Ok(());
    }
    let items: Vec<serde_json::Value> = serde_json::from_str(trimmed)?;
    if !items.is_empty() {
        let base_seq: i64 = conn.query_row(
            "SELECT COALESCE(MAX(seq) + 1, 0) FROM conversation_messages WHERE conversation_id = ?1",
            [conversation_id],
            |row| row.get(0),
        )?;
        let mut stmt = conn.prepare(
            "INSERT INTO conversation_messages (conversation_id, seq, role, has_compaction, payload, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        )?;
        for (offset, item) in items.into_iter().enumerate() {
            let seq = base_seq + i64::try_from(offset).unwrap_or(i64::MAX);
            let role = item
                .get("role")
                .and_then(|v| v.as_str())
                .unwrap_or("notice");
            let has_compaction =
                i32::from(item.get("compaction").is_some_and(|value| !value.is_null()));
            let payload = serde_json::to_string(&item)?;
            stmt.execute(params![
                conversation_id,
                seq,
                role,
                has_compaction,
                payload,
                created_at,
            ])?;
        }
    }
    conn.execute(
        "UPDATE conversations SET messages = '[]' WHERE id = ?1",
        [conversation_id],
    )?;
    Ok(())
}

pub(crate) fn backfill_all_legacy_messages(conn: &rusqlite::Connection) -> Result<()> {
    let rows: Vec<(String, String, String)> = {
        let mut stmt = conn.prepare(
            "SELECT id, messages, updated_at FROM conversations WHERE TRIM(messages) != '' AND TRIM(messages) != '[]'",
        )?;
        let mapped = stmt.query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))?;
        mapped.collect::<std::result::Result<Vec<_>, _>>()?
    };
    for (id, raw_messages, updated_at) in rows {
        backfill_single_legacy_messages(conn, &id, &raw_messages, &updated_at)?;
    }
    Ok(())
}

fn legacy_compaction_anchor(messages: &[Message]) -> Option<usize> {
    for (idx, msg) in messages.iter().enumerate().rev() {
        let Some(ref comp) = msg.compaction else {
            continue;
        };
        let kept = usize::try_from(comp.kept_recent_count.unwrap_or(0)).unwrap_or(0);
        if kept == 0 {
            return Some(idx);
        }
        let mut count = 0usize;
        let mut anchor = idx;
        for j in (0..idx).rev() {
            if !matches!(messages[j].role, Role::Notice) {
                anchor = j;
                count += 1;
                if count >= kept {
                    break;
                }
            }
        }
        return Some(anchor);
    }
    None
}

pub fn load(db: &WorkDb, area: Area, id: &str) -> Result<Conversation> {
    db.with_conn(|conn| read_window(conn, area, id, DEFAULT_MESSAGE_PAGE_LIMIT))
}

/// 从最近一条向前读取，按整条消息分页。即使一条记录转义后超过预算也保证翻页前进。
fn read_page(
    conn: &rusqlite::Connection,
    id: &str,
    before: u32,
    limit: u32,
    budget: usize,
) -> Result<(Vec<Message>, u32)> {
    let mut stmt = conn.prepare(
        "SELECT seq, payload FROM conversation_messages WHERE conversation_id = ?1 AND seq < ?2 ORDER BY seq DESC LIMIT ?3",
    )?;
    let mut rows = stmt.query(params![id, before, limit])?;
    let mut messages = Vec::new();
    let mut remaining = budget;
    let mut oldest = before;
    while let Some(row) = rows.next()? {
        let payload: String = row.get(1)?;
        if !messages.is_empty() && payload.len() > remaining {
            break;
        }
        remaining = remaining.saturating_sub(payload.len());
        messages.push(serde_json::from_str(&payload)?);
        oldest = row.get(0)?;
    }
    messages.reverse();
    Ok((messages, oldest))
}

pub fn load_older(
    db: &WorkDb,
    area: Area,
    id: &str,
    before_seq: u32,
    limit: u32,
) -> Result<MessagePage> {
    db.with_conn(|conn| {
        let (_, _, legacy_raw) = query_conversation_row(conn, area, id)?;
        let total_i64: i64 = conn.query_row(
            "SELECT COUNT(*) FROM conversation_messages WHERE conversation_id = ?1",
            [id],
            |row| row.get(0),
        )?;
        let clamped = clamp_page_limit(limit);
        if total_i64 == 0 {
            let trimmed = legacy_raw.trim();
            if trimmed.is_empty() || trimmed == "[]" {
                return Ok(MessagePage {
                    round_usage: Default::default(),
                    messages: Vec::new(),
                    total_messages: 0,
                    oldest_seq: 0,
                    has_more: false,
                });
            }
            let legacy_all: Vec<Message> = serde_json::from_str(trimmed)?;
            let total = u32::try_from(legacy_all.len()).unwrap_or(u32::MAX);
            let end = usize::try_from(before_seq.min(total)).unwrap_or(legacy_all.len());
            let take = usize::try_from(clamped).unwrap_or(legacy_all.len());
            let start = end.saturating_sub(take);
            let oldest_seq = u32::try_from(start).unwrap_or(0);
            return Ok(MessagePage {
                round_usage: Default::default(),
                messages: legacy_all
                    .into_iter()
                    .skip(start)
                    .take(end - start)
                    .collect(),
                total_messages: total,
                oldest_seq,
                has_more: oldest_seq > 0,
            });
        }

        let total = u32::try_from(total_i64).unwrap_or(u32::MAX);
        let (messages, oldest_seq) = read_page(conn, id, before_seq, clamped, PAGE_BYTE_BUDGET)?;
        let empty = messages.is_empty();
        Ok(MessagePage {
            round_usage: round_totals(conn, id, oldest_seq, before_seq)?,
            messages,
            total_messages: total,
            oldest_seq,
            has_more: !empty && oldest_seq > 0,
        })
    })
}

fn read_window(
    conn: &rusqlite::Connection,
    area: Area,
    id: &str,
    limit: u32,
) -> Result<Conversation> {
    let (summary, preferences, legacy_raw) = query_conversation_row(conn, area, id)?;
    let recovery_row: Option<(String, Option<String>)> = conn
        .query_row(
            "SELECT payload, latest_plan FROM conversation_recovery WHERE conversation_id = ?1",
            [id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?;
    let (recovery, latest_plan): (Vec<RecoveryRecord>, Option<PlanRecord>) = match recovery_row {
        Some((raw, plan)) => (
            serde_json::from_str(&raw)?,
            plan.map(|raw| serde_json::from_str(&raw)).transpose()?,
        ),
        None => (Vec::new(), None),
    };
    // Older builds retained latest_plan across unrelated user requests. Check
    // the newest boundary even when the active turn spans several pages.
    let latest_plan = if latest_plan.is_some()
        && conn
            .query_row(
                "SELECT role = 'user' FROM conversation_messages
         WHERE conversation_id = ?1 AND (
            (role = 'user' AND COALESCE(json_extract(payload, '$.continue_turn'), 0) = 0)
            OR (role = 'notice' AND json_type(payload, '$.plan') = 'object')
         ) ORDER BY seq DESC LIMIT 1",
                [id],
                |row| row.get::<_, bool>(0),
            )
            .optional()?
            .unwrap_or(false)
    {
        None
    } else {
        latest_plan
    };
    let decisions = read_decisions(conn)?;
    let clamped = clamp_page_limit(limit);
    let total_i64: i64 = conn.query_row(
        "SELECT COUNT(*) FROM conversation_messages WHERE conversation_id = ?1",
        [id],
        |row| row.get(0),
    )?;

    if total_i64 == 0 {
        let trimmed = legacy_raw.trim();
        let all: Vec<Message> = if trimmed.is_empty() || trimmed == "[]" {
            Vec::new()
        } else {
            serde_json::from_str(trimmed)?
        };
        let total = u32::try_from(all.len()).unwrap_or(u32::MAX);
        let page_start = all
            .len()
            .saturating_sub(usize::try_from(clamped).unwrap_or(all.len()));
        let start_idx = legacy_compaction_anchor(&all)
            .map(|anchor| page_start.min(anchor))
            .unwrap_or(page_start);
        let oldest_seq = u32::try_from(start_idx).unwrap_or(0);
        let has_unanswered_user = all
            .iter()
            .rev()
            .find(|m| !matches!(m.role, Role::Notice))
            .is_some_and(|m| matches!(m.role, Role::User));
        let messages = all.into_iter().skip(start_idx).collect();
        return Ok(Conversation {
            usage: UsageTotals::default(),
            round_usage: Default::default(),
            summary,
            preferences: serde_json::from_str(&preferences)?,
            messages,
            recovery,
            latest_plan,
            decisions,
            has_unanswered_user,
            total_messages: total,
            oldest_seq,
            has_more: oldest_seq > 0,
        });
    }

    let total = u32::try_from(total_i64).unwrap_or(u32::MAX);
    let page_start = total.saturating_sub(clamped);
    let latest_compaction: Option<(i64, String)> = conn
        .query_row(
            "SELECT seq, payload FROM conversation_messages WHERE conversation_id = ?1 AND has_compaction = 1 ORDER BY seq DESC LIMIT 1",
            [id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?;
    let start_seq = if let Some((comp_seq_i64, comp_payload)) = latest_compaction {
        let comp_seq = u32::try_from(comp_seq_i64).unwrap_or(0);
        let comp_msg: Message = serde_json::from_str(&comp_payload)?;
        let kept = comp_msg
            .compaction
            .as_ref()
            .and_then(|c| c.kept_recent_count)
            .unwrap_or(0);
        let anchor = if kept > 0 {
            let min_seq_i64: i64 = conn.query_row(
                "SELECT COALESCE(MIN(seq), ?2) FROM (SELECT seq FROM conversation_messages WHERE conversation_id = ?1 AND seq < ?2 AND role != 'notice' ORDER BY seq DESC LIMIT ?3)",
                params![id, comp_seq_i64, i64::from(kept)],
                |row| row.get(0),
            )?;
            comp_seq.min(u32::try_from(min_seq_i64).unwrap_or(comp_seq))
        } else {
            comp_seq
        };
        page_start.min(anchor)
    } else {
        page_start
    };

    let (messages, start_seq) = read_page(
        conn,
        id,
        total,
        total.saturating_sub(start_seq),
        PAGE_BYTE_BUDGET,
    )?;

    let has_unanswered_user = conn
        .query_row(
            "SELECT role = 'user' FROM conversation_messages
             WHERE conversation_id = ?1 AND role != 'notice' ORDER BY seq DESC LIMIT 1",
            [id],
            |row| row.get::<_, bool>(0),
        )
        .optional()?
        .unwrap_or(false);
    Ok(Conversation {
        usage: session_totals(conn, id)?,
        round_usage: round_totals(conn, id, start_seq, total)?,
        summary,
        preferences: serde_json::from_str(&preferences)?,
        messages,
        recovery,
        latest_plan,
        decisions,
        has_unanswered_user,
        total_messages: total,
        oldest_seq: start_seq,
        has_more: start_seq > 0,
    })
}

pub fn create(db: &WorkDb, area: Area, mut preferences: Preferences) -> Result<Conversation> {
    preferences.native_effort = true;
    validate_model(&preferences.model)?;
    let id = ulid::Ulid::generate().to_string();
    let now = current_utc()?;
    db.with_conn(|conn| {
        conn.execute("INSERT INTO conversations (id, mode, created_at, updated_at, messages, harness_settings) VALUES (?1, ?2, ?3, ?3, '[]', ?4)", params![id, area.mode(), now, serde_json::to_string(&preferences)?])?;
        Ok(Conversation {
            usage: UsageTotals::default(),
            round_usage: Default::default(),
            summary: Summary { id, title: None, updated_at: now, archived: false, pinned: false },
            preferences,
            messages: Vec::new(),
            recovery: Vec::new(),
            latest_plan: None,
            decisions: read_decisions(conn)?,
            has_unanswered_user: false,
            total_messages: 0,
            oldest_seq: 0,
            has_more: false,
        })
    })
}

pub fn update(db: &WorkDb, area: Area, id: &str, update: Update) -> Result<Conversation> {
    db.with_conn(|conn| {
        let tx = conn.transaction()?;
        let (Summary { mut title, updated_at, .. }, preferences_raw, legacy_raw) =
            query_conversation_row(&tx, area, id)?;
        let continuing = matches!(update, Update::ContinueTurn { .. });
        match update {
            Update::Append { mut messages } | Update::ContinueTurn { mut messages } => {
                if messages.is_empty() || messages.len() > MAX_APPEND_BATCH {
                    return Err(Error::InvalidPath("会话消息数量无效。".into()));
                }
                backfill_single_legacy_messages(&tx, id, &legacy_raw, &updated_at)?;
                for message in &messages {
                    let reasoning_bytes = message.reasoning.as_ref().map_or(0, String::len);
                    let content_limit = match message.role {
                        Role::Assistant => MAX_REPLY_BYTES.saturating_sub(reasoning_bytes),
                        Role::User | Role::Notice => MAX_INPUT_BYTES,
                    };
                    if message.content.trim().is_empty() || message.content.len() > content_limit {
                        return Err(Error::InvalidPath("会话消息为空或过长。".into()));
                    }
                    if let Some(context) = &message.model_context {
                        if !matches!(message.role, Role::Assistant)
                            || serde_json::to_vec(context)?.len() > MAX_INPUT_BYTES
                        {
                            return Err(Error::InvalidPath("会话的模型上下文过长或无效。".into()));
                        }
                    }
                    if message.reasoning.is_some()
                        && (matches!(message.role, Role::User) || reasoning_bytes > MAX_REPLY_BYTES)
                    {
                        return Err(Error::InvalidPath("思考内容过长或无效。".into()));
                    }
                    if let Some(tool_event) = &message.tool_event {
                        if !matches!(message.role, Role::Notice)
                            || serde_json::to_vec(tool_event)?.len() > 128 * 1024
                        {
                            return Err(Error::InvalidPath("工具记录过长或无效。".into()));
                        }
                    }
                    if let Some(compaction) = &message.compaction {
                        if !matches!(message.role, Role::Notice)
                            || serde_json::to_vec(compaction)?.len() > 128 * 1024
                        {
                            return Err(Error::InvalidPath("会话压缩摘要过长或无效。".into()));
                        }
                    }
                    if let Some(plan) = &message.plan {
                        if !matches!(message.role, Role::Notice)
                            || serde_json::to_vec(plan)?.len() > 32 * 1024
                        {
                            return Err(Error::InvalidPath("会话执行计划过长或无效。".into()));
                        }
                    }
                    if !message.attachments.is_empty()
                        && (!matches!(message.role, Role::User)
                            || message.attachments.len() > 8
                            || message.attachments.iter().any(|attachment| {
                                attachment.path.is_empty()
                                    || attachment.path.len() > 1024
                                    || (WorkPath::new(&attachment.path).is_err()
                                        && !(matches!(attachment.kind.as_str(), "image" | "document")
                                            && crate::attachment::private_name(&attachment.path).is_some()))
                                    || attachment.hash.len() > 128
                                    || !matches!(attachment.kind.as_str(), "image" | "document" | "reference" | "selection")
                                    || attachment
                                        .excerpt
                                        .as_ref()
                                        .is_some_and(|excerpt| excerpt.chars().count() > 4500)
                            }))
                    {
                        return Err(Error::InvalidPath("会话附件信息无效或过多。".into()));
                    }
                    if title.is_none() && matches!(message.role, Role::User) {
                        let next_title: String = message
                            .content
                            .split_whitespace()
                            .collect::<Vec<_>>()
                            .join(" ")
                            .chars()
                            .take(40)
                            .collect();
                        title = Some(next_title);
                    }
                }
                let base_seq: i64 = tx.query_row(
                    "SELECT COALESCE(MAX(seq) + 1, 0) FROM conversation_messages WHERE conversation_id = ?1",
                    [id],
                    |row| row.get(0),
                )?;
                let now = current_utc()?;
                {
                    let mut stmt = tx.prepare(
                        "INSERT INTO conversation_messages (conversation_id, seq, role, has_compaction, payload, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                    )?;
                    for (offset, message) in messages.iter_mut().enumerate() {
                        let seq = base_seq + i64::try_from(offset).unwrap_or(i64::MAX);
                        // Derive this flag from the action, never trust a caller's payload.
                        message.continue_turn = continuing && matches!(message.role, Role::User);
                        let payload = serde_json::to_string(message)?;
                        stmt.execute(params![
                            id,
                            seq,
                            message.role.as_str(),
                            i32::from(message.compaction.is_some()),
                            payload,
                            &now,
                        ])?;
                    }
                }
                // A fresh user turn supersedes the active plan, never the proposal
                // recovery payload. Steering and explicit resumes stay in the same turn.
                let boundary = messages.iter().rev().find(|message|
                    message.plan.is_some() || (!continuing && matches!(message.role, Role::User))
                );
                if let Some(plan) = boundary.and_then(|message| message.plan.as_ref()) {
                    tx.execute(
                        "INSERT INTO conversation_recovery (conversation_id, payload, latest_plan) VALUES (?1, '[]', ?2) ON CONFLICT(conversation_id) DO UPDATE SET latest_plan = excluded.latest_plan",
                        params![id, serde_json::to_string(plan)?],
                    )?;
                } else if boundary.is_some() {
                    tx.execute("UPDATE conversation_recovery SET latest_plan = NULL WHERE conversation_id = ?1", [id])?;
                }
                tx.execute(
                    "UPDATE conversations SET title = ?2, updated_at = ?3 WHERE id = ?1",
                    params![id, title, now],
                )?;
            }
            Update::Recovery { records } => {
                let payload = serde_json::to_string(&records)?;
                let invalid = records.len() > 16 || payload.len() > 8 * 1024 * 1024
                    || records.iter().any(|record| {
                        record.id.is_empty() || record.id.len() > 128
                            || !matches!(record.area.as_str(), "manuscript" | "outline" | "entry" | "material" | "guide" | "board" | "preference")
                            || !record.request.is_object() || !record.preview.is_object()
                    });
                if invalid {
                    return Err(Error::InvalidPath("待确认修改的恢复数据无效或过多。".into()));
                }
                if records.is_empty() {
                    tx.execute("UPDATE conversation_recovery SET payload = '[]' WHERE conversation_id = ?1", [id])?;
                    tx.execute("DELETE FROM conversation_recovery WHERE conversation_id = ?1 AND latest_plan IS NULL", [id])?;
                } else {
                    tx.execute(
                        "INSERT INTO conversation_recovery (conversation_id, payload) VALUES (?1, ?2) ON CONFLICT(conversation_id) DO UPDATE SET payload = excluded.payload",
                        params![id, payload],
                    )?;
                }
            }
            Update::SaveDecision { id: decision_id, content } => {
                let content = content.trim();
                if content.is_empty() || content.chars().count() > 1000 {
                    return Err(Error::InvalidPath("作品决定不能为空或超过 1000 字。".into()));
                }
                let now = current_utc()?;
                match decision_id {
                    Some(decision_id) => {
                        let count = tx.execute("UPDATE work_decisions SET content = ?2, source_conversation_id = ?3, updated_at = ?4 WHERE id = ?1", params![decision_id, content, id, now])?;
                        if count == 0 { return Err(Error::InvalidPath("找不到这条作品决定。".into())); }
                    }
                    None => {
                        tx.execute("INSERT INTO work_decisions (id, content, source_conversation_id, updated_at) VALUES (?1, ?2, ?3, ?4)", params![ulid::Ulid::generate().to_string(), content, id, now])?;
                    }
                }
            }
            Update::RemoveDecision { id: decision_id } => {
                tx.execute("DELETE FROM work_decisions WHERE id = ?1", [decision_id])?;
            }
            Update::Options { model, effort, provider } => {
                validate_model(&model)?;
                let mut preferences: Preferences = serde_json::from_str(&preferences_raw)?;
                if let Some(provider) = provider {
                    preferences.provider_id = Some(provider.id);
                    preferences.endpoint = provider.endpoint;
                }
                preferences.model = model;
                preferences.effort = effort;
                preferences.native_effort = true;
                tx.execute(
                    "UPDATE conversations SET harness_settings = json_patch(COALESCE(harness_settings, '{}'), ?2) WHERE id = ?1",
                    params![id, serde_json::to_string(&preferences)?],
                )?;
            }
        }
        let conversation = read_window(&tx, area, id, DEFAULT_MESSAGE_PAGE_LIMIT)?;
        tx.commit()?;
        Ok(conversation)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preserves_legacy_effort_marker_until_options_are_explicitly_saved() {
        let folder = tempfile::tempdir().unwrap();
        let db = WorkDb::open(&folder.path().join("project.db")).unwrap();
        let raw = r#"{"endpoint":"https://api.openai.com/v1/chat/completions","model":"demo","effort":"max"}"#;
        let input: Preferences = serde_json::from_str(raw).unwrap();
        assert!(!input.native_effort);
        let session = create(&db, Area::Manuscript, input).unwrap();
        assert!(session.preferences.native_effort);
        db.with_conn(|conn| {
            conn.execute(
                "UPDATE conversations SET harness_settings = ?2 WHERE id = ?1",
                params![&session.summary.id, raw],
            )?;
            Ok(())
        })
        .unwrap();
        assert!(
            !load(&db, Area::Manuscript, &session.summary.id)
                .unwrap()
                .preferences
                .native_effort
        );
        let next = update(
            &db,
            Area::Manuscript,
            &session.summary.id,
            Update::Options {
                provider: None,
                model: "demo".into(),
                effort: Effort::Max,
            },
        )
        .unwrap();
        assert!(next.preferences.native_effort);
        assert!(matches!(next.preferences.effort, Effort::Max));
    }

    #[test]
    fn recovery_records_survive_reopen_are_scoped_and_can_be_cleared() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("project.db");
        let db = WorkDb::open(&path).unwrap();
        let prefs = Preferences {
            endpoint: "https://example.com".into(),
            provider_id: None,
            model: "demo".into(),
            effort: Effort::Default,
            native_effort: false,
        };
        let id = create(&db, Area::Manuscript, prefs).unwrap().summary.id;
        let record = RecoveryRecord {
            id: "proposal-1".into(),
            area: "manuscript".into(),
            request: serde_json::json!({"kind":"edit","base_hash":"old","content":"新"}),
            preview: serde_json::json!({"path":"正文/第一章.md"}),
            state: RecoveryState::Pending,
        };
        update(
            &db,
            Area::Manuscript,
            &id,
            Update::Append {
                messages: vec![Message {
                    role: Role::Notice,
                    content: "计划".into(),
                    reasoning: None,
                    continue_turn: false,
                    model_context: None,
                    tool_event: None,
                    compaction: None,
                    plan: Some(PlanRecord {
                        title: Some("待完成".into()),
                        steps: vec![PlanStepRecord {
                            title: "继续".into(),
                            status: "pending".into(),
                        }],
                    }),
                    attachments: Vec::new(),
                }],
            },
        )
        .unwrap();
        update(
            &db,
            Area::Manuscript,
            &id,
            Update::Recovery {
                records: vec![record.clone()],
            },
        )
        .unwrap();
        assert!(load(&db, Area::Outline, &id).is_err());
        drop(db);
        let db = WorkDb::open(&path).unwrap();
        let loaded = load(&db, Area::Manuscript, &id).unwrap();
        assert_eq!(loaded.recovery.len(), 1);
        assert_eq!(loaded.recovery[0].request["content"], "新");
        assert!(matches!(loaded.recovery[0].state, RecoveryState::Pending));
        let resume: Update = serde_json::from_str(
            r#"{"action":"continue_turn","messages":[{"role":"user","content":"继续执行"}]}"#,
        )
        .unwrap();
        assert!(
            update(&db, Area::Manuscript, &id, resume)
                .unwrap()
                .latest_plan
                .is_some()
        );
        let mut in_flight = record;
        in_flight.state = RecoveryState::InFlight;
        update(
            &db,
            Area::Manuscript,
            &id,
            Update::Recovery {
                records: vec![in_flight],
            },
        )
        .unwrap();
        assert!(matches!(
            load(&db, Area::Manuscript, &id).unwrap().recovery[0].state,
            RecoveryState::InFlight
        ));
        let fresh: Update = serde_json::from_str(
            r#"{"action":"append","messages":[{"role":"user","content":"另一个问题"}]}"#,
        )
        .unwrap();
        let next = update(&db, Area::Manuscript, &id, fresh).unwrap();
        assert!(next.latest_plan.is_none());
        assert_eq!(next.recovery.len(), 1);
        assert_eq!(
            next.messages[0].plan.as_ref().unwrap().title.as_deref(),
            Some("待完成")
        );
        update(
            &db,
            Area::Manuscript,
            &id,
            Update::Recovery { records: vec![] },
        )
        .unwrap();
        let cleared = load(&db, Area::Manuscript, &id).unwrap();
        assert!(cleared.recovery.is_empty());
        assert!(cleared.latest_plan.is_none());

        // Simulate a pre-fix database still carrying the first turn's plan.
        db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO conversation_recovery (conversation_id, payload, latest_plan)
                 VALUES (?1, '[]', ?2) ON CONFLICT(conversation_id) DO UPDATE SET latest_plan = excluded.latest_plan",
                params![id, serde_json::to_string(&loaded.latest_plan)?],
            )?;
            Ok(())
        }).unwrap();
        assert!(
            load(&db, Area::Manuscript, &id)
                .unwrap()
                .latest_plan
                .is_none()
        );
    }

    #[test]
    fn manages_sessions_across_reopen_and_only_deletes_session_owned_data() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("project.db");
        let db = WorkDb::open(&path).unwrap();
        let area = Area::Manuscript;
        let preferences = Preferences {
            endpoint: "https://example.com".into(),
            provider_id: None,
            model: "demo".into(),
            effort: Effort::Default,
            native_effort: true,
        };
        let id = create(&db, area, preferences.clone()).unwrap().summary.id;
        let other = create(&db, area, preferences).unwrap().summary.id;
        assert!(manage(&db, Area::Outline, &id, Manage::Delete).is_err());
        assert!(manage(&db, area, &id, Manage::Rename { title: " ".into() }).is_err());
        manage(
            &db,
            area,
            &id,
            Manage::Rename {
                title: "  章节考据  ".into(),
            },
        )
        .unwrap();
        manage(&db, area, &id, Manage::Archive { archived: true }).unwrap();
        manage(&db, area, &id, Manage::Pin { pinned: true }).unwrap();
        let message: Message = serde_json::from_value(serde_json::json!({
            "role":"user", "content":"保存这一条。"
        }))
        .unwrap();
        let session = update(
            &db,
            area,
            &id,
            Update::Append {
                messages: vec![message],
            },
        )
        .unwrap();
        assert_eq!(session.summary.title.as_deref(), Some("章节考据"));
        update(
            &db,
            area,
            &id,
            Update::SaveDecision {
                id: None,
                content: "保留第一人称".into(),
            },
        )
        .unwrap();
        let record = RecoveryRecord {
            id: "pending".into(),
            area: "manuscript".into(),
            request: serde_json::json!({}),
            preview: serde_json::json!({}),
            state: RecoveryState::Pending,
        };
        update(
            &db,
            area,
            &id,
            Update::Recovery {
                records: vec![record],
            },
        )
        .unwrap();
        assert!(manage(&db, area, &id, Manage::Delete).is_err());

        drop(db);
        let db = WorkDb::open(&path).unwrap();
        let summary = list(&db, area)
            .unwrap()
            .into_iter()
            .find(|item| item.id == id)
            .unwrap();
        assert!(summary.archived && summary.pinned);
        assert_eq!(load(&db, area, &id).unwrap().messages.len(), 1);
        assert!(
            !manage(&db, area, &id, Manage::Archive { archived: false })
                .unwrap()
                .unwrap()
                .archived
        );
        // Resolving a pending proposal leaves the latest plan, which must cascade too.
        db.with_conn(|conn| {
            conn.execute(
                "UPDATE conversation_recovery SET payload = '[]' WHERE conversation_id = ?1",
                [&id],
            )?;
            Ok(())
        })
        .unwrap();
        assert!(manage(&db, area, &id, Manage::Delete).unwrap().is_none());
        assert!(load(&db, area, &id).is_err());
        db.with_conn(|conn| {
            for table in ["conversation_messages", "conversation_recovery"] {
                let count: i64 = conn.query_row(
                    &format!("SELECT COUNT(*) FROM {table} WHERE conversation_id = ?1"),
                    [&id],
                    |row| row.get(0),
                )?;
                assert_eq!(count, 0);
            }
            Ok(())
        })
        .unwrap();
        let other = load(&db, area, &other).unwrap();
        assert_eq!(other.decisions[0].content, "保留第一人称");
        assert_eq!(other.decisions[0].source_conversation_id, id);
    }

    #[test]
    fn decisions_are_shared_between_sessions_survive_reopen_and_can_be_changed() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("project.db");
        let db = WorkDb::open(&path).unwrap();
        let prefs = Preferences {
            endpoint: "https://example.com".into(),
            provider_id: None,
            model: "demo".into(),
            effort: Effort::Default,
            native_effort: false,
        };
        let first = create(&db, Area::Manuscript, prefs.clone())
            .unwrap()
            .summary
            .id;
        let saved = update(
            &db,
            Area::Manuscript,
            &first,
            Update::SaveDecision {
                id: None,
                content: "叙事采用第三人称".into(),
            },
        )
        .unwrap();
        assert_eq!(saved.decisions.len(), 1);
        let decision_id = saved.decisions[0].id.clone();
        let second = create(&db, Area::Outline, prefs).unwrap().summary.id;
        assert_eq!(
            load(&db, Area::Outline, &second).unwrap().decisions[0].content,
            "叙事采用第三人称"
        );
        update(
            &db,
            Area::Outline,
            &second,
            Update::SaveDecision {
                id: Some(decision_id.clone()),
                content: "改为第一人称".into(),
            },
        )
        .unwrap();
        drop(db);
        let reopened = WorkDb::open(&path).unwrap();
        let loaded = load(&reopened, Area::Manuscript, &first).unwrap();
        assert_eq!(loaded.decisions[0].content, "改为第一人称");
        assert_eq!(loaded.decisions[0].source_conversation_id, second);
        update(
            &reopened,
            Area::Manuscript,
            &first,
            Update::RemoveDecision { id: decision_id },
        )
        .unwrap();
        assert!(
            load(&reopened, Area::Outline, &second)
                .unwrap()
                .decisions
                .is_empty()
        );
        assert!(
            update(
                &reopened,
                Area::Outline,
                &second,
                Update::SaveDecision {
                    id: None,
                    content: " ".into()
                }
            )
            .is_err()
        );
    }

    #[test]
    fn reopens_independent_conversations_with_their_models_and_messages() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("project.db");
        let db = WorkDb::open(&path).unwrap();
        let preferences = Preferences {
            endpoint: "https://example.com/v1/chat/completions".into(),
            provider_id: None,
            model: "default-model".into(),
            effort: Effort::Default,
            native_effort: false,
        };
        let first = create(&db, Area::Manuscript, preferences.clone())
            .unwrap()
            .summary
            .id;
        let second = create(&db, Area::Outline, preferences).unwrap().summary.id;
        update(
            &db,
            Area::Manuscript,
            &first,
            Update::Append {
                messages: vec![Message {
                    role: Role::User,
                    content: "续写 第一章".into(),
                    reasoning: None,
                    continue_turn: false,
                    model_context: None,
                    tool_event: None,
                    compaction: None,
                    plan: None,
                    attachments: Vec::new(),
                }],
            },
        )
        .unwrap();
        update(
            &db,
            Area::Manuscript,
            &first,
            Update::Options {
                provider: Some(ProviderRoute {
                    id: "gateway".into(),
                    endpoint: "https://gateway.example/v1/chat/completions".into(),
                }),
                model: "another-model".into(),
                effort: Effort::High,
            },
        )
        .unwrap();
        drop(db);

        let reopened = WorkDb::open(&path).unwrap();
        assert_eq!(list(&reopened, Area::Manuscript).unwrap()[0].id, first);
        assert_eq!(list(&reopened, Area::Manuscript).unwrap().len(), 1);
        assert_eq!(list(&reopened, Area::Outline).unwrap()[0].id, second);
        assert_eq!(list(&reopened, Area::Outline).unwrap().len(), 1);
        let saved = load(&reopened, Area::Manuscript, &first).unwrap();
        assert_eq!(saved.summary.title.as_deref(), Some("续写 第一章"));
        assert_eq!(saved.preferences.provider_id.as_deref(), Some("gateway"));
        assert_eq!(
            saved.preferences.endpoint,
            "https://gateway.example/v1/chat/completions"
        );
        assert_eq!(saved.preferences.model, "another-model");
        assert_eq!(saved.preferences.effort.as_str(), "high");
        assert_eq!(saved.messages[0].content, "续写 第一章");
        assert!(
            load(&reopened, Area::Outline, &second)
                .unwrap()
                .messages
                .is_empty()
        );
        assert!(load(&reopened, Area::Outline, &first).is_err());
        assert!(
            update(
                &reopened,
                Area::Outline,
                &first,
                Update::Options {
                    provider: None,
                    model: "unrelated".into(),
                    effort: Effort::Default
                }
            )
            .is_err()
        );
    }

    #[test]
    fn entry_area_lists_and_loads_legacy_material_conversations() {
        let folder = tempfile::tempdir().unwrap();
        let db = WorkDb::open(&folder.path().join("project.db")).unwrap();
        let preferences = Preferences {
            endpoint: "https://example.com/v1/chat/completions".into(),
            provider_id: None,
            model: "default-model".into(),
            effort: Effort::Default,
            native_effort: false,
        };
        let entry_id = create(&db, Area::Entry, preferences.clone())
            .unwrap()
            .summary
            .id;
        let legacy_material_id = create(&db, Area::Material, preferences).unwrap().summary.id;
        let list_for_entry = list(&db, Area::Entry).unwrap();
        assert_eq!(list_for_entry.len(), 2);
        assert!(list_for_entry.iter().any(|s| s.id == entry_id));
        assert!(list_for_entry.iter().any(|s| s.id == legacy_material_id));
        assert_eq!(
            load(&db, Area::Entry, &legacy_material_id)
                .unwrap()
                .summary
                .id,
            legacy_material_id
        );
    }

    #[test]
    fn persists_tool_events_and_keeps_legacy_notices_compatible() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("project.db");
        let db = WorkDb::open(&path).unwrap();
        let preferences = Preferences {
            endpoint: "https://example.com/v1/chat/completions".into(),
            provider_id: None,
            model: "default-model".into(),
            effort: Effort::Default,
            native_effort: false,
        };
        let id = create(&db, Area::Manuscript, preferences)
            .unwrap()
            .summary
            .id;

        update(
            &db,
            Area::Manuscript,
            &id,
            Update::Append {
                messages: vec![
                    Message {
                        role: Role::Notice,
                        content: "旧版纯文本记录".into(),
                        reasoning: None,
                        continue_turn: false,
                        model_context: None,
                        tool_event: None,
                        compaction: None,
                        plan: None,
                        attachments: Vec::new(),
                    },
                    Message {
                        role: Role::Notice,
                        content: "run_command · ls 正文".into(),
                        reasoning: None,
                        continue_turn: false,
                        model_context: None,
                        tool_event: Some(ToolEvent {
                            tool: "run_command".into(),
                            target: Some("ls 正文".into()),
                            status: ToolEventStatus::Error,
                            summary: Some("退出 2".into()),
                            shell: Some(ShellEvent {
                                label: "bash".into(),
                                cwd: ".".into(),
                                command: "ls 正文".into(),
                                exit_code: Some(2),
                                timed_out: false,
                                cancelled: false,
                                stdout: None,
                                stderr: Some("No such file or directory".into()),
                                truncated: false,
                            }),
                        }),
                        compaction: None,
                        plan: None,
                        attachments: Vec::new(),
                    },
                ],
            },
        )
        .unwrap();

        let loaded = load(&db, Area::Manuscript, &id).unwrap();
        assert_eq!(loaded.messages.len(), 2);
        assert!(loaded.messages[0].tool_event.is_none());
        let ev = loaded.messages[1].tool_event.as_ref().unwrap();
        assert_eq!(ev.status, ToolEventStatus::Error);
        assert_eq!(ev.shell.as_ref().unwrap().label, "bash");
        assert_eq!(
            ev.shell.as_ref().unwrap().stderr.as_deref(),
            Some("No such file or directory")
        );

        // 非 Notice 角色携带 tool_event 应被拒绝
        assert!(
            update(
                &db,
                Area::Manuscript,
                &id,
                Update::Append {
                    messages: vec![Message {
                        role: Role::User,
                        content: "非法".into(),
                        reasoning: None,
                        continue_turn: false,
                        model_context: None,
                        tool_event: Some(ToolEvent {
                            tool: "read_file".into(),
                            target: None,
                            status: ToolEventStatus::Ok,
                            summary: None,
                            shell: None,
                        }),
                        compaction: None,
                        plan: None,
                        attachments: Vec::new(),
                    }],
                },
            )
            .is_err()
        );
    }

    #[test]
    fn persists_compaction_records_and_keeps_legacy_compatible() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("project.db");
        let db = WorkDb::open(&path).unwrap();
        let preferences = Preferences {
            endpoint: "https://example.com/v1/chat/completions".into(),
            provider_id: None,
            model: "default-model".into(),
            effort: Effort::Default,
            native_effort: false,
        };
        let id = create(&db, Area::Manuscript, preferences)
            .unwrap()
            .summary
            .id;

        update(
            &db,
            Area::Manuscript,
            &id,
            Update::Append {
                messages: vec![Message {
                    role: Role::Notice,
                    content: "已压缩 8 条早期对话（约 12.4k → 1.8k tokens）".into(),
                    reasoning: None,
                    continue_turn: false,
                    model_context: None,
                    tool_event: None,
                    plan: None,
                    attachments: Vec::new(),
                    compaction: Some(CompactionRecord {
                        summary: "核心设定与已修改章节清单。".into(),
                        compacted_count: 8,
                        before_tokens: 12400,
                        after_tokens: 1800,
                        created_at: "2026-12-14T10:00:00Z".into(),
                        kept_recent_count: Some(2),
                    }),
                }],
            },
        )
        .unwrap();

        let loaded = load(&db, Area::Manuscript, &id).unwrap();
        assert_eq!(loaded.messages.len(), 1);
        let rec = loaded.messages[0].compaction.as_ref().unwrap();
        assert_eq!(rec.compacted_count, 8);
        assert_eq!(rec.before_tokens, 12400);
        assert_eq!(rec.after_tokens, 1800);
        assert_eq!(rec.summary, "核心设定与已修改章节清单。");
        assert_eq!(rec.kept_recent_count, Some(2));

        assert!(
            update(
                &db,
                Area::Manuscript,
                &id,
                Update::Append {
                    messages: vec![Message {
                        role: Role::Assistant,
                        content: "非法压缩字段".into(),
                        reasoning: None,
                        continue_turn: false,
                        model_context: None,
                        tool_event: None,
                        plan: None,
                        attachments: Vec::new(),
                        compaction: Some(rec.clone()),
                    }],
                },
            )
            .is_err()
        );
    }

    #[test]
    fn long_replies_survive_reopen_and_follow_up_without_relaxing_user_limits() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("project.db");
        let db = WorkDb::open(&path).unwrap();
        let area = Area::Preference;
        let id = create(
            &db,
            area,
            Preferences {
                endpoint: "https://example.com/v1/chat/completions".into(),
                provider_id: None,
                model: "demo".into(),
                effort: Effort::High,
                native_effort: false,
            },
        )
        .unwrap()
        .summary
        .id;
        let message = |role, content, reasoning| Message {
            role,
            content,
            reasoning,
            continue_turn: false,
            model_context: None,
            tool_event: None,
            compaction: None,
            plan: None,
            attachments: Vec::new(),
        };
        let append = |db: &WorkDb, messages| update(db, area, &id, Update::Append { messages });
        let content = format!("{}末", "文".repeat(699_051));
        let reasoning = "想".repeat(174_763);
        append(
            &db,
            vec![
                message(Role::User, "问题".into(), None),
                message(Role::Notice, "思考".into(), Some(reasoning.clone())),
                message(Role::Assistant, content.clone(), Some(reasoning.clone())),
            ],
        )
        .unwrap();
        drop(db);
        let db = WorkDb::open(&path).unwrap();
        let loaded = load(&db, area, &id).unwrap();
        assert!(!loaded.has_unanswered_user);
        assert_eq!(loaded.messages[1].reasoning.as_ref(), Some(&reasoning));
        assert_eq!(loaded.messages[2].content, content);
        assert_eq!(loaded.messages[2].reasoning.as_ref(), Some(&reasoning));
        assert!(append(&db, vec![message(Role::User, content, None)]).is_err());
        let exact = "a".repeat(MAX_REPLY_BYTES - 1);
        assert!(
            append(
                &db,
                vec![message(Role::Assistant, exact.clone(), Some("xx".into()))]
            )
            .is_err()
        );
        append(
            &db,
            vec![
                message(Role::User, "继续".into(), None),
                message(Role::Assistant, exact, Some("x".into())),
            ],
        )
        .unwrap();
        let loaded = load(&db, area, &id).unwrap();
        assert_eq!(loaded.total_messages, 5);
        assert_eq!(loaded.messages[4].content.len(), MAX_REPLY_BYTES - 1);
        assert!(!loaded.has_unanswered_user);
        db.with_conn(|conn| {
            let (last, before) = read_page(conn, &id, 5, 80, 1024)?;
            assert_eq!(before, 4);
            assert_eq!(last[0].content.len(), MAX_REPLY_BYTES - 1);
            let (previous, before) = read_page(conn, &id, before, 80, 1024)?;
            assert_eq!(before, 3);
            assert_eq!(previous[0].content, "继续");
            Ok(())
        })
        .unwrap();
    }

    #[test]
    fn persists_reasoning_for_assistant_and_notice_but_rejects_user() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("project.db");
        let db = WorkDb::open(&path).unwrap();
        let preferences = Preferences {
            endpoint: "https://example.com/v1/chat/completions".into(),
            provider_id: None,
            model: "default-model".into(),
            effort: Effort::High,
            native_effort: false,
        };
        let id = create(&db, Area::Manuscript, preferences)
            .unwrap()
            .summary
            .id;

        update(
            &db,
            Area::Manuscript,
            &id,
            Update::Append {
                messages: vec![
                    Message {
                        role: Role::Notice,
                        content: "思考".into(),
                        reasoning: Some("先读取章节再核对设定。".into()),
                        continue_turn: false,
                        model_context: None,
                        tool_event: None,
                        compaction: None,
                        plan: None,
                        attachments: Vec::new(),
                    },
                    Message {
                        role: Role::Assistant,
                        content: "已完成核对。".into(),
                        reasoning: Some("核对完毕，整理回复。".into()),
                        continue_turn: false,
                        model_context: None,
                        tool_event: None,
                        compaction: None,
                        plan: None,
                        attachments: Vec::new(),
                    },
                ],
            },
        )
        .unwrap();

        let loaded = load(&db, Area::Manuscript, &id).unwrap();
        assert_eq!(
            loaded.messages[0].reasoning.as_deref(),
            Some("先读取章节再核对设定。")
        );
        assert_eq!(
            loaded.messages[1].reasoning.as_deref(),
            Some("核对完毕，整理回复。")
        );

        assert!(
            update(
                &db,
                Area::Manuscript,
                &id,
                Update::Append {
                    messages: vec![Message {
                        role: Role::User,
                        content: "非法".into(),
                        reasoning: Some("不允许".into()),
                        continue_turn: false,
                        model_context: None,
                        tool_event: None,
                        compaction: None,
                        plan: None,
                        attachments: Vec::new(),
                    }],
                },
            )
            .is_err()
        );
    }

    #[test]
    fn persists_message_attachments_and_reads_legacy_messages() {
        let legacy: Message =
            serde_json::from_str(r#"{"role":"user","content":"旧消息"}"#).unwrap();
        assert!(legacy.attachments.is_empty());
        assert!(
            !serde_json::to_string(&legacy)
                .unwrap()
                .contains("attachments")
        );

        let message = Message {
            role: Role::User,
            content: "看看附件".into(),
            reasoning: None,
            continue_turn: false,
            model_context: None,
            tool_event: None,
            compaction: None,
            plan: None,
            attachments: vec![
                MessageAttachment {
                    path: "资料/附件/参考资料.pdf".into(),
                    name: "参考资料.pdf".into(),
                    kind: "document".into(),
                    extension: "pdf".into(),
                    size_bytes: 1024,
                    hash: "a".repeat(64),
                    excerpt: Some("第一段摘录".into()),
                },
                MessageAttachment {
                    path: "资料/附件/人物.png".into(),
                    name: "人物.png".into(),
                    kind: "image".into(),
                    extension: "png".into(),
                    size_bytes: 2048,
                    hash: "b".repeat(64),
                    excerpt: None,
                },
            ],
        };
        let json = serde_json::to_string(&message).unwrap();
        let restored: Message = serde_json::from_str(&json).unwrap();
        assert_eq!(restored.attachments.len(), 2);
        assert_eq!(restored.attachments[0].path, "资料/附件/参考资料.pdf");
        assert_eq!(
            restored.attachments[0].excerpt.as_deref(),
            Some("第一段摘录")
        );
        assert_eq!(restored.attachments[1].kind, "image");
        assert!(restored.attachments[1].excerpt.is_none());
    }

    #[test]
    fn accepts_long_chinese_attachment_excerpts() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("project.db");
        let db = WorkDb::open(&path).unwrap();
        let preferences = Preferences {
            endpoint: "https://example.com/v1/chat/completions".into(),
            provider_id: None,
            model: "default-model".into(),
            effort: Effort::Default,
            native_effort: false,
        };
        let id = create(&db, Area::Manuscript, preferences)
            .unwrap()
            .summary
            .id;
        let long_excerpt = "摘".repeat(4000);
        let message = Message {
            role: Role::User,
            content: "看看资料".into(),
            reasoning: None,
            continue_turn: false,
            model_context: None,
            tool_event: None,
            compaction: None,
            plan: None,
            attachments: vec![MessageAttachment {
                path: ".zembla/attachments/长文.pdf".into(),
                name: "长文.pdf".into(),
                kind: "document".into(),
                extension: "pdf".into(),
                size_bytes: 100,
                hash: "a".repeat(64),
                excerpt: Some(long_excerpt.clone()),
            }],
        };
        let saved = update(
            &db,
            Area::Manuscript,
            &id,
            Update::Append {
                messages: vec![message],
            },
        )
        .unwrap();
        assert_eq!(
            saved.messages[0].attachments[0].excerpt.as_deref(),
            Some(long_excerpt.as_str())
        );
    }

    #[test]
    fn appends_more_than_48_messages_in_long_turn_and_rejects_oversized_batch() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("project.db");
        let db = WorkDb::open(&path).unwrap();
        let preferences = Preferences {
            endpoint: "https://example.com/v1/chat/completions".into(),
            provider_id: None,
            model: "default-model".into(),
            effort: Effort::Default,
            native_effort: false,
        };
        let id = create(&db, Area::Manuscript, preferences)
            .unwrap()
            .summary
            .id;

        let make_notice = |idx: usize| Message {
            role: Role::Notice,
            content: format!("步骤 {idx}"),
            reasoning: None,
            continue_turn: false,
            model_context: None,
            tool_event: None,
            compaction: None,
            plan: None,
            attachments: Vec::new(),
        };

        let saved = update(
            &db,
            Area::Manuscript,
            &id,
            Update::Append {
                messages: (0..80).map(make_notice).collect(),
            },
        )
        .unwrap();
        assert_eq!(saved.messages.len(), 80);

        // 超过单批硬上限仍被拒绝
        assert!(
            update(
                &db,
                Area::Manuscript,
                &id,
                Update::Append {
                    messages: (0..=MAX_APPEND_BATCH).map(make_notice).collect(),
                },
            )
            .is_err()
        );

        // 旧版不含 kept_recent_count 的压缩记录仍向后兼容
        let legacy_compaction: CompactionRecord = serde_json::from_str(
            r#"{"summary":"旧摘要","compacted_count":4,"before_tokens":500,"after_tokens":50,"created_at":"2026-12-14T00:00:00Z"}"#, 
        )
        .unwrap();
        assert_eq!(legacy_compaction.kept_recent_count, None);
    }

    #[test]
    fn persists_plan_on_notice_and_rejects_non_notice_plan() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("project.db");
        let db = WorkDb::open(&path).unwrap();
        let preferences = Preferences {
            endpoint: "https://example.com/v1/chat/completions".into(),
            provider_id: None,
            model: "default-model".into(),
            effort: Effort::Default,
            native_effort: false,
        };
        let id = create(&db, Area::Manuscript, preferences)
            .unwrap()
            .summary
            .id;
        let plan = PlanRecord {
            title: Some("第二章润色计划".into()),
            steps: vec![
                PlanStepRecord {
                    title: "核对人物口吻".into(),
                    status: "done".into(),
                },
                PlanStepRecord {
                    title: "润色雨夜对白".into(),
                    status: "in_progress".into(),
                },
            ],
        };
        let saved = update(
            &db,
            Area::Manuscript,
            &id,
            Update::Append {
                messages: vec![Message {
                    role: Role::Notice,
                    content: "已更新计划：第二章润色计划".into(),
                    reasoning: None,
                    continue_turn: false,
                    model_context: None,
                    tool_event: None,
                    compaction: None,
                    plan: Some(plan.clone()),
                    attachments: Vec::new(),
                }],
            },
        )
        .unwrap();
        assert_eq!(saved.messages[0].plan.as_ref(), Some(&plan));

        assert!(
            update(
                &db,
                Area::Manuscript,
                &id,
                Update::Append {
                    messages: vec![Message {
                        role: Role::Assistant,
                        content: "非法挂计划".into(),
                        reasoning: None,
                        continue_turn: false,
                        model_context: None,
                        tool_event: None,
                        compaction: None,
                        plan: Some(plan),
                        attachments: Vec::new(),
                    }],
                },
            )
            .is_err()
        );
    }

    #[test]
    fn unanswered_user_survives_a_full_window_of_notices_until_the_reply() {
        let folder = tempfile::tempdir().unwrap();
        let db = WorkDb::open(&folder.path().join("project.db")).unwrap();
        let preferences = Preferences {
            endpoint: "https://example.com/v1/chat/completions".into(),
            provider_id: None,
            model: "default-model".into(),
            effort: Effort::Default,
            native_effort: false,
        };
        let id = create(&db, Area::Manuscript, preferences)
            .unwrap()
            .summary
            .id;
        for (role, expected) in [(Role::User, true), (Role::Assistant, false)] {
            let messages = (0..=88)
                .map(|i| Message {
                    role: if i == 0 { role } else { Role::Notice },
                    content: format!("记录 {i}"),
                    reasoning: None,
                    continue_turn: false,
                    model_context: None,
                    tool_event: None,
                    compaction: None,
                    plan: None,
                    attachments: Vec::new(),
                })
                .collect();
            update(&db, Area::Manuscript, &id, Update::Append { messages }).unwrap();
            let session = load(&db, Area::Manuscript, &id).unwrap();
            assert!(
                session
                    .messages
                    .iter()
                    .all(|m| matches!(m.role, Role::Notice))
            );
            assert_eq!(session.has_unanswered_user, expected);
        }
    }

    #[test]
    fn windows_long_conversations_preserves_compaction_anchor_and_pages_older_messages() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("project.db");
        let db = WorkDb::open(&path).unwrap();
        let preferences = Preferences {
            endpoint: "https://example.com/v1/chat/completions".into(),
            provider_id: None,
            model: "default-model".into(),
            effort: Effort::Default,
            native_effort: false,
        };
        let id = create(&db, Area::Manuscript, preferences)
            .unwrap()
            .summary
            .id;

        // 构造 120 条消息：第 25 条为压缩摘要（kept_recent_count = 2），其前 2 条非 notice 为 23、24
        let mut batch = Vec::new();
        for idx in 0..120u32 {
            if idx == 25 {
                batch.push(Message {
                    role: Role::Notice,
                    content: "已压缩早期对话".into(),
                    reasoning: None,
                    continue_turn: false,
                    model_context: None,
                    tool_event: None,
                    compaction: Some(CompactionRecord {
                        summary: "早期设定".into(),
                        compacted_count: 23,
                        before_tokens: 5000,
                        after_tokens: 400,
                        created_at: "2026-12-17T00:00:00Z".into(),
                        kept_recent_count: Some(2),
                    }),
                    plan: None,
                    attachments: Vec::new(),
                });
            } else {
                batch.push(Message {
                    role: if idx % 2 == 0 {
                        Role::User
                    } else {
                        Role::Assistant
                    },
                    content: format!("消息 #{idx}"),
                    reasoning: None,
                    continue_turn: false,
                    model_context: None,
                    tool_event: None,
                    compaction: None,
                    plan: None,
                    attachments: Vec::new(),
                });
            }
        }

        let updated = update(
            &db,
            Area::Manuscript,
            &id,
            Update::Append { messages: batch },
        )
        .unwrap();
        assert_eq!(updated.total_messages, 120);
        // 压缩锚点在第 23 条（比 120-80=40 更早），窗口应回退保底到 seq=23
        assert_eq!(updated.oldest_seq, 23);
        assert!(updated.has_more);
        assert_eq!(updated.messages.len(), 97);
        assert_eq!(updated.messages[0].content, "消息 #23");

        // 向前分页拉取更早的 [0..23)
        let page = load_older(&db, Area::Manuscript, &id, updated.oldest_seq, 15).unwrap();
        assert_eq!(page.total_messages, 120);
        assert_eq!(page.oldest_seq, 8);
        assert!(page.has_more);
        assert_eq!(page.messages.len(), 15);
        assert_eq!(page.messages[0].content, "消息 #8");
        assert_eq!(page.messages[14].content, "消息 #22");

        let first_page = load_older(&db, Area::Manuscript, &id, page.oldest_seq, 15).unwrap();
        assert_eq!(first_page.oldest_seq, 0);
        assert!(!first_page.has_more);
        assert_eq!(first_page.messages.len(), 8);
        assert_eq!(first_page.messages[0].content, "消息 #0");
        assert_eq!(first_page.messages[7].content, "消息 #7");
    }
}
