-- 作者明确保存的作品决定独立于会话摘要，跨区域共享。
CREATE TABLE work_decisions (
    id TEXT PRIMARY KEY,
    content TEXT NOT NULL,
    source_conversation_id TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
