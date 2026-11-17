CREATE TABLE files (
    id           TEXT PRIMARY KEY,
    path         TEXT NOT NULL UNIQUE,
    kind         TEXT NOT NULL,
    content_hash TEXT,
    mtime_ns     INTEGER,
    deleted_at   TEXT
);
CREATE INDEX files_path ON files(path);

CREATE TABLE links (
    source_id    TEXT NOT NULL REFERENCES files(id),
    target_text  TEXT NOT NULL,
    target_id    TEXT REFERENCES files(id),
    byte_start   INTEGER NOT NULL,
    byte_end     INTEGER NOT NULL
);
CREATE INDEX links_target ON links(target_id);
CREATE INDEX links_source ON links(source_id);

CREATE TABLE blobs (
    hash    TEXT PRIMARY KEY,
    bytes   BLOB NOT NULL,
    size    INTEGER NOT NULL
);

CREATE TABLE snapshots (
    id          TEXT PRIMARY KEY,
    file_id     TEXT NOT NULL REFERENCES files(id),
    blob_hash   TEXT NOT NULL REFERENCES blobs(hash),
    created_at  TEXT NOT NULL,
    source      TEXT NOT NULL,
    label       TEXT,
    base_hash   TEXT
);
CREATE INDEX snapshots_file_time ON snapshots(file_id, created_at);

CREATE TABLE work_snapshots (
    id         TEXT PRIMARY KEY,
    created_at TEXT NOT NULL,
    label      TEXT NOT NULL,
    members    TEXT NOT NULL
);

CREATE TABLE conversations (
    id         TEXT PRIMARY KEY,
    mode       TEXT NOT NULL,
    title      TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    messages   TEXT NOT NULL
);

CREATE TABLE annotations (
    id          TEXT PRIMARY KEY,
    file_id     TEXT NOT NULL REFERENCES files(id),
    anchor_hash TEXT NOT NULL,
    context     TEXT NOT NULL,
    byte_start  INTEGER NOT NULL,
    byte_end    INTEGER NOT NULL,
    author      TEXT NOT NULL,
    body        TEXT NOT NULL,
    resolved    INTEGER NOT NULL DEFAULT 0,
    created_at  TEXT NOT NULL
);

CREATE TABLE proposals (
    id              TEXT PRIMARY KEY,
    conversation_id TEXT,
    file_id         TEXT NOT NULL REFERENCES files(id),
    base_hash       TEXT NOT NULL,
    diff            TEXT NOT NULL,
    status          TEXT NOT NULL,
    created_at      TEXT NOT NULL
);
