-- 作品共享上下文池、证据与索引失效、提示词装配记录与可恢复待答问题（schema v10）。
-- 仅新增表与索引，完整保留 v1–v9 全部表与旧数据。

CREATE TABLE harness_evidence (
    id                  TEXT PRIMARY KEY,
    work_id             TEXT NOT NULL,
    source_path         TEXT,
    source_version      TEXT NOT NULL,
    excerpt_hash        TEXT NOT NULL,
    byte_start          INTEGER,
    byte_end            INTEGER,
    chapter_order       INTEGER,
    spoiler_tagged      INTEGER NOT NULL DEFAULT 0,
    search_scope_json   TEXT NOT NULL DEFAULT '{}',
    stale               INTEGER NOT NULL DEFAULT 0,
    stale_reason        TEXT,
    recorded_at         TEXT NOT NULL
);
CREATE INDEX idx_harness_evidence_work_path ON harness_evidence(work_id, source_path, stale);

CREATE TABLE harness_index_records (
    id                       TEXT PRIMARY KEY,
    work_id                  TEXT NOT NULL,
    record_kind              TEXT NOT NULL,
    canonical_name           TEXT NOT NULL,
    aliases_json             TEXT NOT NULL DEFAULT '[]',
    source_path              TEXT NOT NULL,
    disclosure_chapter_order INTEGER,
    source_version           INTEGER NOT NULL DEFAULT 1,
    stale                    INTEGER NOT NULL DEFAULT 0,
    updated_at               TEXT NOT NULL
);
CREATE INDEX idx_harness_index_work ON harness_index_records(work_id, record_kind, stale);

CREATE TABLE harness_context_snapshots (
    id               TEXT PRIMARY KEY,
    work_id          TEXT NOT NULL,
    work_revision    INTEGER NOT NULL,
    visibility_json  TEXT NOT NULL,
    evidence_ids_json TEXT NOT NULL DEFAULT '[]',
    selected_paths_json TEXT NOT NULL DEFAULT '[]',
    created_at       TEXT NOT NULL
);
CREATE INDEX idx_harness_context_snapshots_work ON harness_context_snapshots(work_id, created_at);

CREATE TABLE harness_prompt_assemblies (
    id                  TEXT PRIMARY KEY,
    work_id             TEXT NOT NULL,
    run_id              TEXT REFERENCES workflow_runs(id) ON DELETE CASCADE,
    step_id             TEXT REFERENCES workflow_steps(id) ON DELETE CASCADE,
    attempt_id          TEXT REFERENCES workflow_attempts(id) ON DELETE CASCADE,
    protocol_revision   TEXT NOT NULL,
    context_snapshot_id TEXT NOT NULL,
    tool_grant_id       TEXT NOT NULL,
    budget_json         TEXT NOT NULL,
    segments_json       TEXT NOT NULL,
    assembly_hash       TEXT NOT NULL,
    created_at          TEXT NOT NULL
);
CREATE INDEX idx_harness_prompt_assemblies_attempt ON harness_prompt_assemblies(work_id, attempt_id);

CREATE TABLE harness_open_questions (
    id                     TEXT PRIMARY KEY,
    work_id                TEXT NOT NULL,
    run_id                 TEXT NOT NULL REFERENCES workflow_runs(id) ON DELETE CASCADE,
    step_id                TEXT REFERENCES workflow_steps(id) ON DELETE CASCADE,
    goal_revision          INTEGER NOT NULL,
    topic_key              TEXT NOT NULL,
    prompt                 TEXT NOT NULL,
    options_json           TEXT NOT NULL DEFAULT '[]',
    recommended_option     TEXT,
    blocking               INTEGER NOT NULL DEFAULT 1,
    status                 TEXT NOT NULL DEFAULT 'open',
    answer_text            TEXT,
    answered_at            TEXT,
    created_at             TEXT NOT NULL,
    UNIQUE(work_id, run_id, goal_revision, topic_key)
);
CREATE INDEX idx_harness_open_questions_run ON harness_open_questions(work_id, run_id, status);
