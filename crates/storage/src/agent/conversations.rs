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
    Low,
    Medium,
    High,
    Max,
}

impl Effort {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Default => "default",
            Self::Low => "low",
            Self::Medium => "medium",
            Self::High => "high",
            Self::Max => "max",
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
}

#[derive(Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Role {
    User,
    Assistant,
    Notice,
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

const MAX_APPEND_BATCH: usize = 256;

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
}

#[derive(Serialize)]
pub struct Conversation {
    pub summary: Summary,
    pub preferences: Preferences,
    pub messages: Vec<Message>,
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case")]
pub enum Update {
    Append { messages: Vec<Message> },
    Options { model: String, effort: Effort },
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
                "SELECT id, title, updated_at FROM conversations WHERE mode IN ('harness_entry', 'harness_material') AND harness_settings IS NOT NULL ORDER BY updated_at DESC, id DESC",
            )?;
            let rows = stmt.query_map([], |row| {
                Ok(Summary {
                    id: row.get(0)?,
                    title: row.get(1)?,
                    updated_at: row.get(2)?,
                })
            })?;
            return Ok(rows.collect::<std::result::Result<_, _>>()?);
        }
        let mut stmt = conn.prepare(
            "SELECT id, title, updated_at FROM conversations WHERE mode = ?1 AND harness_settings IS NOT NULL ORDER BY updated_at DESC, id DESC",
        )?;
        let rows = stmt.query_map([area.mode()], |row| {
            Ok(Summary {
                id: row.get(0)?,
                title: row.get(1)?,
                updated_at: row.get(2)?,
            })
        })?;
        Ok(rows.collect::<std::result::Result<_, _>>()?)
    })
}

pub fn load(db: &WorkDb, area: Area, id: &str) -> Result<Conversation> {
    db.with_conn(|conn| read(conn, area, id))
}

fn read(conn: &rusqlite::Connection, area: Area, id: &str) -> Result<Conversation> {
    let row: Option<(Option<String>, String, String, String)> = if area == Area::Entry {
        conn.query_row(
            "SELECT title, updated_at, harness_settings, messages FROM conversations WHERE id = ?1 AND mode IN ('harness_entry', 'harness_material') AND harness_settings IS NOT NULL",
            [id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .optional()?
    } else {
        conn.query_row(
            "SELECT title, updated_at, harness_settings, messages FROM conversations WHERE id = ?1 AND mode = ?2 AND harness_settings IS NOT NULL",
            [id, area.mode()],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .optional()?
    };
    let (title, updated_at, preferences, messages) =
        row.ok_or_else(|| Error::InvalidPath("当前区域没有这条助手会话。".into()))?;
    Ok(Conversation {
        summary: Summary {
            id: id.into(),
            title,
            updated_at,
        },
        preferences: serde_json::from_str(&preferences)?,
        messages: serde_json::from_str(&messages)?,
    })
}

pub fn create(db: &WorkDb, area: Area, preferences: Preferences) -> Result<Conversation> {
    validate_model(&preferences.model)?;
    let id = ulid::Ulid::generate().to_string();
    let now = current_utc()?;
    db.with_conn(|conn| {
        conn.execute("INSERT INTO conversations (id, mode, created_at, updated_at, messages, harness_settings) VALUES (?1, ?2, ?3, ?3, '[]', ?4)", params![id, area.mode(), now, serde_json::to_string(&preferences)?])?;
        Ok(Conversation { summary: Summary { id, title: None, updated_at: now }, preferences, messages: Vec::new() })
    })
}

pub fn update(db: &WorkDb, area: Area, id: &str, update: Update) -> Result<Conversation> {
    db.with_conn(|conn| {
        let tx = conn.transaction()?;
        let mut conversation = read(&tx, area, id)?;
        match update {
            Update::Append { messages } => {
                if messages.is_empty() || messages.len() > MAX_APPEND_BATCH {
                    return Err(Error::InvalidPath("会话消息数量无效。".into()));
                }
                for message in &messages {
                    if message.content.trim().is_empty() || message.content.len() > 2 * 1024 * 1024 {
                        return Err(Error::InvalidPath("会话消息为空或过长。".into()));
                    }
                    if let Some(context) = &message.model_context {
                        if !matches!(message.role, Role::Assistant)
                            || serde_json::to_vec(context)?.len() > 2 * 1024 * 1024
                        {
                            return Err(Error::InvalidPath("会话的模型上下文过长或无效。".into()));
                        }
                    }
                    if let Some(reasoning) = &message.reasoning {
                        if matches!(message.role, Role::User) || reasoning.len() > 512 * 1024 {
                            return Err(Error::InvalidPath("思考内容过长或无效。".into()));
                        }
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
                                    || WorkPath::new(&attachment.path).is_err()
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
                    if conversation.summary.title.is_none() && matches!(message.role, Role::User) {
                        let title: String = message.content.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(40).collect();
                        conversation.summary.title = Some(title);
                    }
                }
                conversation.messages.extend(messages);
                conversation.summary.updated_at = current_utc()?;
                tx.execute("UPDATE conversations SET title = ?2, updated_at = ?3, messages = ?4 WHERE id = ?1", params![id, conversation.summary.title, conversation.summary.updated_at, serde_json::to_string(&conversation.messages)?])?;
            }
            Update::Options { model, effort } => {
                validate_model(&model)?;
                conversation.preferences.model = model;
                conversation.preferences.effort = effort;
                tx.execute("UPDATE conversations SET harness_settings = ?2 WHERE id = ?1", params![id, serde_json::to_string(&conversation.preferences)?])?;
            }
        }
        tx.commit()?;
        Ok(conversation)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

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
    fn persists_reasoning_for_assistant_and_notice_but_rejects_user() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("project.db");
        let db = WorkDb::open(&path).unwrap();
        let preferences = Preferences {
            endpoint: "https://example.com/v1/chat/completions".into(),
            provider_id: None,
            model: "default-model".into(),
            effort: Effort::High,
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
            model_context: None,
            tool_event: None,
            compaction: None,
            plan: None,
            attachments: vec![MessageAttachment {
                path: "资料/附件/长文.pdf".into(),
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
        };
        let id = create(&db, Area::Manuscript, preferences)
            .unwrap()
            .summary
            .id;

        let make_notice = |idx: usize| Message {
            role: Role::Notice,
            content: format!("步骤 {idx}"),
            reasoning: None,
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
}
