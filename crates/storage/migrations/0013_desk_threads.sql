-- 作者发起的协作对话与工作流分开编号。记录仅存在本书的私有数据库。
CREATE TABLE desk_threads (
    work_id TEXT NOT NULL,
    thread_id TEXT NOT NULL,
    revision INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    payload TEXT NOT NULL,
    PRIMARY KEY(work_id,thread_id)
);
CREATE INDEX desk_threads_recent ON desk_threads(work_id,updated_at DESC);
