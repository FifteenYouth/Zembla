-- 保留旧个人指令，不把它复制成人格。
ALTER TABLE assistants ADD COLUMN personal_persona TEXT NOT NULL DEFAULT '';
ALTER TABLE studios ADD COLUMN default_assistant_id TEXT REFERENCES assistants(id) ON DELETE SET NULL;
UPDATE studios SET default_assistant_id = (
  SELECT id FROM assistants WHERE studio_id = studios.id AND status='active'
  ORDER BY created_at, rowid LIMIT 1
);
CREATE TRIGGER studio_first_assistant AFTER INSERT ON assistants
WHEN NEW.status = 'active'
BEGIN
  UPDATE studios SET default_assistant_id=NEW.id
  WHERE id=NEW.studio_id AND default_assistant_id IS NULL;
END;
