-- 单书偏好覆盖表（schema v12）：与编辑室默认值完全隔离，仅存储本书显式覆盖的键值。
CREATE TABLE book_preferences (
    work_id    TEXT PRIMARY KEY,
    prefs_json TEXT NOT NULL DEFAULT '{}',
    updated_at TEXT NOT NULL
);
