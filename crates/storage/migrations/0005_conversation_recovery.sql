-- 恢复数据按会话独立保存，不依赖聊天记录的分页窗口。
CREATE TABLE conversation_recovery (
    conversation_id TEXT PRIMARY KEY REFERENCES conversations(id) ON DELETE CASCADE,
    payload TEXT NOT NULL,
    latest_plan TEXT
);

-- 迁移旧会话时保留最后一次已写入的计划，即使它早已离开当前消息页。
INSERT INTO conversation_recovery (conversation_id, payload, latest_plan)
SELECT message.conversation_id, '[]', json_extract(message.payload, '$.plan')
FROM conversation_messages AS message
WHERE json_type(message.payload, '$.plan') = 'object'
  AND message.seq = (
      SELECT MAX(other.seq)
      FROM conversation_messages AS other
      WHERE other.conversation_id = message.conversation_id
        AND json_type(other.payload, '$.plan') = 'object'
  );
