-- =============================================================================
-- 0002_specialist_task_assignment.sql
-- Enables assigning specific registered Builder and Reviewer/Specialist agents
-- (e.g., SECURITY_AUDITOR, ARCHITECT, QA_ENGINEER) per task.
-- Note: SQLite forbids inline REFERENCES with non-NULL DEFAULT in ALTER TABLE
-- when foreign_keys=ON and existing rows exist; referential & role integrity
-- are enforced by TaskService::create_task against the agents table.
-- =============================================================================

ALTER TABLE tasks
    ADD COLUMN builder_agent_id TEXT NOT NULL DEFAULT 'builder';

ALTER TABLE tasks
    ADD COLUMN reviewer_agent_id TEXT NOT NULL DEFAULT 'reviewer';
