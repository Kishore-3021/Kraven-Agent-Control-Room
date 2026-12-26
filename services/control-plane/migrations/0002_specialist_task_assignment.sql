-- =============================================================================
-- 0002_specialist_task_assignment.sql
-- Enables assigning specific registered Builder and Reviewer/Specialist agents
-- (e.g., SECURITY_AUDITOR, ARCHITECT, QA_ENGINEER) per task.
-- =============================================================================

ALTER TABLE tasks
    ADD COLUMN builder_agent_id TEXT NOT NULL DEFAULT 'builder' REFERENCES agents(id);

ALTER TABLE tasks
    ADD COLUMN reviewer_agent_id TEXT NOT NULL DEFAULT 'reviewer' REFERENCES agents(id);
