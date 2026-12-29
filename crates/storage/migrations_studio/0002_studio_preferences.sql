-- 编辑室级默认偏好表（schema v2）：存储跨书协作、技能提炼、Forge 展示等编辑室级默认设置。
CREATE TABLE studio_preferences (
    studio_id  TEXT PRIMARY KEY REFERENCES studios(id) ON DELETE CASCADE,
    prefs_json TEXT NOT NULL DEFAULT '{}',
    updated_at TEXT NOT NULL
);
