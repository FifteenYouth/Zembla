-- Local numeric accounting only: no prompt, response, credentials or model logs.
CREATE TABLE conversation_usage (
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  request_id TEXT NOT NULL,
  turn_seq INTEGER NOT NULL,
  prompt INTEGER, completion INTEGER, total INTEGER, cached INTEGER,
  estimated_output INTEGER, elapsed_ms INTEGER, request_timing INTEGER NOT NULL DEFAULT 0, finished INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (conversation_id, request_id)
);
CREATE INDEX idx_usage_by_turn ON conversation_usage(conversation_id, turn_seq);
