CREATE TABLE file_ops (
    id         TEXT PRIMARY KEY,
    kind       TEXT NOT NULL,
    status     TEXT NOT NULL,
    detail     TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX file_ops_status ON file_ops(status, created_at);

CREATE TABLE file_op_steps (
    id         TEXT PRIMARY KEY,
    op_id      TEXT NOT NULL REFERENCES file_ops(id),
    seq        INTEGER NOT NULL,
    step_kind  TEXT NOT NULL,
    file_id    TEXT,
    src_path   TEXT,
    dst_path   TEXT NOT NULL,
    prev_hash  TEXT,
    next_hash  TEXT,
    status     TEXT NOT NULL,
    UNIQUE(op_id, seq)
);
CREATE INDEX file_op_steps_op ON file_op_steps(op_id, seq);
