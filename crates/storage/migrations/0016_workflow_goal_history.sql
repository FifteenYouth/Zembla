CREATE TABLE workflow_goal_history(
    run_id TEXT NOT NULL REFERENCES workflow_runs(id),
    revision INTEGER NOT NULL,
    goal_text TEXT NOT NULL,
    replaced_at TEXT NOT NULL,
    PRIMARY KEY(run_id,revision)
);
