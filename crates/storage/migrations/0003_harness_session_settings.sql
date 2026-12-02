ALTER TABLE conversations ADD COLUMN harness_settings TEXT;
CREATE INDEX conversations_mode_time ON conversations(mode, updated_at DESC, id DESC);
