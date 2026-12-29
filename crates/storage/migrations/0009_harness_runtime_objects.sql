-- 作品级 Harness 对象与双层 Runtime 持久层（schema v9）。
-- 仅新增表与索引，不改动 0001–0008 旧表与数据，保留全部旧迁移入口。

CREATE TABLE work_roles (
    id                      TEXT PRIMARY KEY,
    work_id                 TEXT NOT NULL,
    role_template_id        TEXT,
    template_revision       INTEGER,
    parent_work_role_id     TEXT REFERENCES work_roles(id),
    name                    TEXT NOT NULL,
    kind                    TEXT NOT NULL,
    responsibilities        TEXT NOT NULL DEFAULT '',
    custom_prompt           TEXT NOT NULL DEFAULT '',
    deliverable_spec        TEXT NOT NULL DEFAULT '',
    capability_ceiling_json TEXT NOT NULL DEFAULT '[]',
    material_scope_json     TEXT NOT NULL DEFAULT '{}',
    handoff_summary         TEXT NOT NULL DEFAULT '',
    status                  TEXT NOT NULL DEFAULT 'active',
    revision                INTEGER NOT NULL DEFAULT 1,
    created_at              TEXT NOT NULL,
    updated_at              TEXT NOT NULL
);
CREATE INDEX idx_work_roles_work ON work_roles(work_id, status);
CREATE INDEX idx_work_roles_parent ON work_roles(parent_work_role_id);

CREATE TABLE assignments (
    id                    TEXT PRIMARY KEY,
    work_id               TEXT NOT NULL,
    work_role_id          TEXT NOT NULL REFERENCES work_roles(id),
    assistant_id          TEXT NOT NULL,
    slot_key              TEXT NOT NULL,
    display_alias         TEXT,
    scope_json            TEXT NOT NULL DEFAULT '{}',
    custom_instructions   TEXT NOT NULL DEFAULT '',
    capability_limit_json TEXT NOT NULL DEFAULT '[]',
    status                TEXT NOT NULL DEFAULT 'active',
    revision              INTEGER NOT NULL DEFAULT 1,
    started_at            TEXT NOT NULL,
    ended_at              TEXT,
    updated_at            TEXT NOT NULL
);
CREATE INDEX idx_assignments_work_role ON assignments(work_id, work_role_id, status);
CREATE INDEX idx_assignments_assistant ON assignments(assistant_id, status);
CREATE UNIQUE INDEX uq_assignments_active_slot
    ON assignments(work_id, work_role_id, slot_key)
    WHERE status = 'active';

CREATE TABLE work_skill_bindings (
    id              TEXT PRIMARY KEY,
    work_id         TEXT NOT NULL,
    skill_id        TEXT NOT NULL,
    skill_revision  INTEGER NOT NULL,
    target_kind     TEXT NOT NULL,
    target_id       TEXT NOT NULL,
    trigger_mode    TEXT NOT NULL,
    enabled         INTEGER NOT NULL DEFAULT 1,
    required        INTEGER NOT NULL DEFAULT 0,
    priority        INTEGER NOT NULL DEFAULT 0,
    override_mode   TEXT NOT NULL DEFAULT 'inherit',
    revision        INTEGER NOT NULL DEFAULT 1,
    created_at      TEXT NOT NULL,
    updated_at      TEXT NOT NULL
);
CREATE INDEX idx_work_skill_bindings_target ON work_skill_bindings(work_id, target_kind, target_id);

CREATE TABLE work_memory_entries (
    id                    TEXT PRIMARY KEY,
    work_id               TEXT NOT NULL,
    scope_kind            TEXT NOT NULL,
    owner_id              TEXT NOT NULL,
    topic                 TEXT NOT NULL,
    statement             TEXT NOT NULL,
    source_kind           TEXT NOT NULL,
    source_version        TEXT,
    evidence_ref_json     TEXT NOT NULL DEFAULT '[]',
    visibility_scope_json TEXT NOT NULL DEFAULT '{}',
    status                TEXT NOT NULL DEFAULT 'active',
    revision              INTEGER NOT NULL DEFAULT 1,
    superseded_by         TEXT,
    invalidated_reason    TEXT,
    created_at            TEXT NOT NULL,
    updated_at            TEXT NOT NULL
);
CREATE INDEX idx_work_memory_scope ON work_memory_entries(work_id, scope_kind, owner_id, status);

CREATE TABLE workflow_runs (
    id                       TEXT PRIMARY KEY,
    work_id                  TEXT NOT NULL,
    work_instance_id         TEXT NOT NULL,
    work_instance_generation INTEGER NOT NULL,
    workflow_definition_id   TEXT,
    definition_revision      INTEGER,
    thread_id                TEXT,
    goal_id                  TEXT,
    goal_revision            INTEGER NOT NULL DEFAULT 1,
    goal_text                TEXT NOT NULL,
    baseline_json            TEXT NOT NULL,
    status                   TEXT NOT NULL,
    budget_json              TEXT NOT NULL DEFAULT '{}',
    checkpoint_seq           INTEGER NOT NULL DEFAULT 0,
    created_at               TEXT NOT NULL,
    updated_at               TEXT NOT NULL
);
CREATE INDEX idx_workflow_runs_work_status ON workflow_runs(work_id, status);

CREATE TABLE workflow_steps (
    id                   TEXT PRIMARY KEY,
    run_id               TEXT NOT NULL REFERENCES workflow_runs(id) ON DELETE CASCADE,
    step_key             TEXT NOT NULL,
    title                TEXT NOT NULL,
    work_role_id         TEXT REFERENCES work_roles(id),
    assignment_id        TEXT REFERENCES assignments(id),
    depends_on_json      TEXT NOT NULL DEFAULT '[]',
    step_scope_json      TEXT NOT NULL DEFAULT '{}',
    status               TEXT NOT NULL,
    wait_reason_json     TEXT,
    active_attempt_id    TEXT,
    accepted_artifact_id TEXT,
    revision             INTEGER NOT NULL DEFAULT 1,
    created_at           TEXT NOT NULL,
    updated_at           TEXT NOT NULL,
    UNIQUE(run_id, step_key)
);
CREATE INDEX idx_workflow_steps_run_status ON workflow_steps(run_id, status);

CREATE TABLE workflow_attempts (
    id                  TEXT PRIMARY KEY,
    run_id              TEXT NOT NULL REFERENCES workflow_runs(id) ON DELETE CASCADE,
    step_id             TEXT NOT NULL REFERENCES workflow_steps(id) ON DELETE CASCADE,
    attempt_number      INTEGER NOT NULL,
    assistant_id        TEXT,
    assignment_id       TEXT REFERENCES assignments(id),
    context_snapshot_id TEXT,
    prompt_assembly_id  TEXT,
    tool_grant_id       TEXT,
    status              TEXT NOT NULL,
    outcome_json        TEXT,
    usage_json          TEXT,
    created_at          TEXT NOT NULL,
    updated_at          TEXT NOT NULL,
    UNIQUE(step_id, attempt_number)
);
CREATE INDEX idx_workflow_attempts_step ON workflow_attempts(step_id, status);

CREATE TABLE harness_artifacts (
    id                TEXT PRIMARY KEY,
    work_id           TEXT NOT NULL,
    run_id            TEXT NOT NULL REFERENCES workflow_runs(id) ON DELETE CASCADE,
    step_id           TEXT NOT NULL REFERENCES workflow_steps(id) ON DELETE CASCADE,
    attempt_id        TEXT NOT NULL REFERENCES workflow_attempts(id) ON DELETE CASCADE,
    kind              TEXT NOT NULL,
    title             TEXT NOT NULL,
    source_version    INTEGER NOT NULL,
    content_json      TEXT NOT NULL,
    evidence_ids_json TEXT NOT NULL DEFAULT '[]',
    status            TEXT NOT NULL DEFAULT 'proposed',
    created_at        TEXT NOT NULL
);
CREATE INDEX idx_harness_artifacts_run ON harness_artifacts(run_id, step_id);

CREATE TABLE harness_change_sets (
    id               TEXT PRIMARY KEY,
    work_id          TEXT NOT NULL,
    work_instance_id TEXT NOT NULL,
    run_id           TEXT NOT NULL REFERENCES workflow_runs(id) ON DELETE CASCADE,
    step_id          TEXT NOT NULL REFERENCES workflow_steps(id) ON DELETE CASCADE,
    attempt_id       TEXT NOT NULL REFERENCES workflow_attempts(id) ON DELETE CASCADE,
    target_path      TEXT NOT NULL,
    operation_kind   TEXT NOT NULL,
    base_hash        TEXT NOT NULL,
    snapshot_id      TEXT,
    patch_json       TEXT NOT NULL DEFAULT '{}',
    idempotency_key  TEXT NOT NULL,
    status           TEXT NOT NULL,
    created_at       TEXT NOT NULL,
    updated_at       TEXT NOT NULL,
    UNIQUE(work_id, idempotency_key)
);
CREATE INDEX idx_harness_change_sets_run ON harness_change_sets(run_id, status);

CREATE TABLE harness_approvals (
    id               TEXT PRIMARY KEY,
    work_id          TEXT NOT NULL,
    work_instance_id TEXT NOT NULL,
    run_id           TEXT NOT NULL REFERENCES workflow_runs(id) ON DELETE CASCADE,
    step_id          TEXT NOT NULL REFERENCES workflow_steps(id) ON DELETE CASCADE,
    attempt_id       TEXT NOT NULL REFERENCES workflow_attempts(id) ON DELETE CASCADE,
    operation_id     TEXT NOT NULL,
    capability_id    TEXT NOT NULL,
    target_summary   TEXT NOT NULL,
    target_revision  TEXT NOT NULL,
    approval_mode    TEXT NOT NULL,
    outcome          TEXT NOT NULL,
    decided_by       TEXT,
    reason           TEXT,
    idempotency_key  TEXT NOT NULL,
    expires_at       TEXT,
    created_at       TEXT NOT NULL,
    decided_at       TEXT,
    UNIQUE(work_id, idempotency_key)
);
CREATE INDEX idx_harness_approvals_run ON harness_approvals(run_id, outcome);

CREATE TABLE harness_events (
    event_id         TEXT PRIMARY KEY,
    work_id          TEXT NOT NULL,
    work_instance_id TEXT,
    run_id           TEXT REFERENCES workflow_runs(id) ON DELETE CASCADE,
    step_id          TEXT REFERENCES workflow_steps(id) ON DELETE CASCADE,
    attempt_id       TEXT REFERENCES workflow_attempts(id) ON DELETE CASCADE,
    event_type       TEXT NOT NULL,
    causation_id     TEXT,
    correlation_id   TEXT NOT NULL,
    idempotency_key  TEXT NOT NULL,
    scope_kind       TEXT NOT NULL,
    scope_id         TEXT NOT NULL,
    revision         INTEGER NOT NULL DEFAULT 1,
    payload_json     TEXT NOT NULL DEFAULT '{}',
    created_at       TEXT NOT NULL,
    UNIQUE(work_id, idempotency_key)
);
CREATE INDEX idx_harness_events_run ON harness_events(run_id, created_at);
CREATE INDEX idx_harness_events_scope ON harness_events(work_id, scope_kind, scope_id);
