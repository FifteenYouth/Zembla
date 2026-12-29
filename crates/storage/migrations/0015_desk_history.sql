-- Stable tie-break for paged thread history.
CREATE INDEX desk_history_page ON desk_threads(work_id,updated_at DESC,thread_id DESC);
