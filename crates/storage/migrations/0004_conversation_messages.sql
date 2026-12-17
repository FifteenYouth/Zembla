CREATE TABLE conversation_messages (
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    seq             INTEGER NOT NULL,
    role            TEXT NOT NULL,
    has_compaction  INTEGER NOT NULL DEFAULT 0,
    payload         TEXT NOT NULL,
    created_at      TEXT NOT NULL,
    PRIMARY KEY (conversation_id, seq)
);

CREATE INDEX conversation_messages_compaction
    ON conversation_messages(conversation_id, has_compaction, seq DESC);
