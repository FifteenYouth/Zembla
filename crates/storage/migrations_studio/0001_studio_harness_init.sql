-- 编辑室（Studio）级全局持久化数据库（schema v1）。
-- 存放跨作品的编辑室身份、助手名册、岗位模板、作品库索引、编辑室级技能/方案/记忆与幂等事件。
-- 严禁保存模型密钥或单部作品正文内容。

CREATE TABLE studios (
    id            TEXT PRIMARY KEY,
    name          TEXT NOT NULL,
    revision      INTEGER NOT NULL DEFAULT 1,
    created_at    TEXT NOT NULL,
    updated_at    TEXT NOT NULL,
    metadata_json TEXT NOT NULL DEFAULT '{}'
);

CREATE TABLE assistants (
    id                    TEXT PRIMARY KEY,
    studio_id             TEXT NOT NULL REFERENCES studios(id),
    display_name          TEXT NOT NULL,
    persona_doc_path      TEXT NOT NULL UNIQUE,
    persona_revision      INTEGER NOT NULL DEFAULT 1,
    personal_instructions TEXT NOT NULL DEFAULT '',
    default_model_ref     TEXT,
    status                TEXT NOT NULL DEFAULT 'active',
    revision              INTEGER NOT NULL DEFAULT 1,
    created_at            TEXT NOT NULL,
    updated_at            TEXT NOT NULL,
    metadata_json         TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX idx_studio_assistants_studio ON assistants(studio_id, status);

CREATE TABLE role_templates (
    id                      TEXT PRIMARY KEY,
    studio_id               TEXT NOT NULL REFERENCES studios(id),
    name                    TEXT NOT NULL,
    kind                    TEXT NOT NULL,
    responsibilities        TEXT NOT NULL DEFAULT '',
    role_prompt             TEXT NOT NULL DEFAULT '',
    deliverable_spec        TEXT NOT NULL DEFAULT '',
    capability_ceiling_json TEXT NOT NULL DEFAULT '[]',
    source                  TEXT NOT NULL DEFAULT 'studio',
    upstream_version        TEXT,
    status                  TEXT NOT NULL DEFAULT 'active',
    revision                INTEGER NOT NULL DEFAULT 1,
    created_at              TEXT NOT NULL,
    updated_at              TEXT NOT NULL
);
CREATE INDEX idx_studio_role_templates_studio ON role_templates(studio_id, status);

CREATE TABLE studio_works (
    work_id         TEXT PRIMARY KEY,
    studio_id       TEXT NOT NULL REFERENCES studios(id),
    title           TEXT NOT NULL,
    last_known_path TEXT NOT NULL,
    pinned          INTEGER NOT NULL DEFAULT 0,
    status          TEXT NOT NULL DEFAULT 'active',
    registered_at   TEXT NOT NULL,
    last_opened_at  TEXT,
    metadata_json   TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX idx_studio_works_studio ON studio_works(studio_id, status);

CREATE TABLE skill_definitions (
    id               TEXT PRIMARY KEY,
    studio_id        TEXT NOT NULL REFERENCES studios(id),
    owner_scope_kind TEXT NOT NULL,
    owner_scope_id   TEXT NOT NULL,
    source_kind      TEXT NOT NULL,
    name             TEXT NOT NULL,
    description      TEXT NOT NULL DEFAULT '',
    command_slug     TEXT,
    revision         INTEGER NOT NULL DEFAULT 1,
    content_hash     TEXT NOT NULL,
    status           TEXT NOT NULL DEFAULT 'active',
    created_at       TEXT NOT NULL,
    updated_at       TEXT NOT NULL,
    metadata_json    TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX idx_studio_skills_owner ON skill_definitions(studio_id, owner_scope_kind, owner_scope_id, status);

CREATE TABLE workflow_definitions (
    id              TEXT PRIMARY KEY,
    studio_id       TEXT NOT NULL REFERENCES studios(id),
    name            TEXT NOT NULL,
    description     TEXT NOT NULL DEFAULT '',
    revision        INTEGER NOT NULL DEFAULT 1,
    definition_json TEXT NOT NULL,
    status          TEXT NOT NULL DEFAULT 'active',
    created_at      TEXT NOT NULL,
    updated_at      TEXT NOT NULL
);
CREATE INDEX idx_studio_workflows_studio ON workflow_definitions(studio_id, status);

CREATE TABLE studio_memory_entries (
    id                TEXT PRIMARY KEY,
    studio_id         TEXT NOT NULL REFERENCES studios(id),
    scope_kind        TEXT NOT NULL,
    owner_id          TEXT NOT NULL,
    topic             TEXT NOT NULL,
    statement         TEXT NOT NULL,
    source_kind       TEXT NOT NULL,
    evidence_ref_json TEXT NOT NULL DEFAULT '[]',
    conditions_json   TEXT NOT NULL DEFAULT '{}',
    status            TEXT NOT NULL DEFAULT 'active',
    revision          INTEGER NOT NULL DEFAULT 1,
    superseded_by     TEXT,
    created_at        TEXT NOT NULL,
    updated_at        TEXT NOT NULL
);
CREATE INDEX idx_studio_memory_owner ON studio_memory_entries(studio_id, scope_kind, owner_id, status);

CREATE TABLE studio_events (
    event_id        TEXT PRIMARY KEY,
    studio_id       TEXT NOT NULL REFERENCES studios(id),
    event_type      TEXT NOT NULL,
    causation_id    TEXT,
    correlation_id  TEXT NOT NULL,
    idempotency_key TEXT NOT NULL,
    scope_kind      TEXT NOT NULL,
    scope_id        TEXT NOT NULL,
    revision        INTEGER NOT NULL DEFAULT 1,
    payload_json    TEXT NOT NULL DEFAULT '{}',
    created_at      TEXT NOT NULL,
    UNIQUE(studio_id, idempotency_key)
);
CREATE INDEX idx_studio_events_studio ON studio_events(studio_id, created_at);
