-- 最小 Forge Engine 统一记录/关系/出处/事件/插件生命周期 与 旧数据迁移审计表（schema v11）。
-- 仅新增表与索引，完整保留 v1–v10 全部旧表与历史会话数据。

CREATE TABLE forge_plugins (
    plugin_id               TEXT NOT NULL,
    work_id                 TEXT NOT NULL,
    name                    TEXT NOT NULL,
    version                 INTEGER NOT NULL,
    status                  TEXT NOT NULL DEFAULT 'active',
    manifest_json           TEXT NOT NULL,
    previous_manifest_json  TEXT,
    installed_at            TEXT NOT NULL,
    updated_at              TEXT NOT NULL,
    PRIMARY KEY (work_id, plugin_id)
);

CREATE TABLE forge_records (
    id                      TEXT PRIMARY KEY,
    work_id                 TEXT NOT NULL,
    plugin_id               TEXT NOT NULL,
    record_type             TEXT NOT NULL,
    title                   TEXT NOT NULL,
    aliases_json            TEXT NOT NULL DEFAULT '[]',
    branch                  TEXT NOT NULL DEFAULT 'main',
    fields_json             TEXT NOT NULL DEFAULT '{}',
    story_order             INTEGER,
    narrative_chapter_order INTEGER,
    confirmation_status     TEXT NOT NULL DEFAULT 'confirmed',
    manual_override         INTEGER NOT NULL DEFAULT 0,
    revision                INTEGER NOT NULL DEFAULT 1,
    created_at              TEXT NOT NULL,
    updated_at              TEXT NOT NULL
);
CREATE INDEX idx_forge_records_work_plugin ON forge_records(work_id, plugin_id, record_type);
CREATE INDEX idx_forge_records_work_branch ON forge_records(work_id, branch);

CREATE TABLE forge_relations (
    id                        TEXT PRIMARY KEY,
    work_id                   TEXT NOT NULL,
    plugin_id                 TEXT NOT NULL,
    relation_type             TEXT NOT NULL,
    from_record_id            TEXT NOT NULL REFERENCES forge_records(id) ON DELETE CASCADE,
    to_record_id              TEXT NOT NULL REFERENCES forge_records(id) ON DELETE CASCADE,
    role_label                TEXT NOT NULL DEFAULT '',
    branch                    TEXT NOT NULL DEFAULT 'main',
    effective_story_order     INTEGER,
    effective_narrative_order INTEGER,
    confirmation_status       TEXT NOT NULL DEFAULT 'confirmed',
    revision                  INTEGER NOT NULL DEFAULT 1,
    created_at                TEXT NOT NULL,
    updated_at                TEXT NOT NULL
);
CREATE INDEX idx_forge_relations_from ON forge_relations(work_id, from_record_id);
CREATE INDEX idx_forge_relations_to ON forge_relations(work_id, to_record_id);

CREATE TABLE forge_events (
    id                      TEXT PRIMARY KEY,
    work_id                 TEXT NOT NULL,
    plugin_id               TEXT NOT NULL,
    event_kind              TEXT NOT NULL,
    title                   TEXT NOT NULL,
    branch                  TEXT NOT NULL DEFAULT 'main',
    story_order             INTEGER,
    narrative_chapter_order INTEGER,
    participants_json       TEXT NOT NULL DEFAULT '[]',
    state_changes_json      TEXT NOT NULL DEFAULT '{}',
    confirmation_status     TEXT NOT NULL DEFAULT 'confirmed',
    source_run_id           TEXT,
    revision                INTEGER NOT NULL DEFAULT 1,
    created_at              TEXT NOT NULL,
    updated_at              TEXT NOT NULL
);
CREATE INDEX idx_forge_events_work_branch ON forge_events(work_id, branch, story_order);

CREATE TABLE forge_provenance (
    id                  TEXT PRIMARY KEY,
    work_id             TEXT NOT NULL,
    plugin_id           TEXT NOT NULL,
    target_kind         TEXT NOT NULL,
    target_id           TEXT NOT NULL,
    file_id             TEXT NOT NULL,
    source_path         TEXT NOT NULL,
    source_version_hash TEXT NOT NULL,
    byte_start          INTEGER NOT NULL,
    byte_end            INTEGER NOT NULL,
    excerpt_text        TEXT NOT NULL,
    context_before      TEXT NOT NULL DEFAULT '',
    context_after       TEXT NOT NULL DEFAULT '',
    chapter_order       INTEGER,
    stale               INTEGER NOT NULL DEFAULT 0,
    stale_reason        TEXT,
    recorded_at         TEXT NOT NULL
);
CREATE INDEX idx_forge_provenance_path ON forge_provenance(work_id, source_path, stale);
CREATE INDEX idx_forge_provenance_target ON forge_provenance(work_id, target_kind, target_id);

CREATE TABLE legacy_migration_runs (
    id                     TEXT PRIMARY KEY,
    work_id                TEXT NOT NULL,
    studio_id              TEXT NOT NULL,
    status                 TEXT NOT NULL,
    markdown_hashes_json   TEXT NOT NULL,
    review_queue_json      TEXT NOT NULL DEFAULT '[]',
    rollback_ledger_json   TEXT NOT NULL DEFAULT '{}',
    created_at             TEXT NOT NULL,
    updated_at             TEXT NOT NULL
);
CREATE INDEX idx_legacy_migration_runs_work ON legacy_migration_runs(work_id, created_at);
