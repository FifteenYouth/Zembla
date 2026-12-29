-- 为 Attempt / Approval / ChangeSet 补充 work_instance_generation 绑定（schema v14）。
ALTER TABLE workflow_attempts ADD COLUMN work_instance_generation INTEGER NOT NULL DEFAULT 1;
ALTER TABLE harness_approvals ADD COLUMN work_instance_generation INTEGER NOT NULL DEFAULT 1;
ALTER TABLE harness_change_sets ADD COLUMN work_instance_generation INTEGER NOT NULL DEFAULT 1;
