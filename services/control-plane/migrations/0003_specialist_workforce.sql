-- =============================================================================
-- 0003_specialist_workforce.sql
-- Extends KRAVEN's agent registry and task orchestration for multi-domain
-- specialist execution engines, capability-based matching, non-worktree
-- deliverable/audit task modes, and persisted specialist evaluation scorecards.
-- =============================================================================

ALTER TABLE agents
    ADD COLUMN domain TEXT NOT NULL DEFAULT 'software_engineering';

ALTER TABLE agents
    ADD COLUMN engine_class TEXT NOT NULL DEFAULT 'workspace_producer';

ALTER TABLE agents
    ADD COLUMN execution_mode TEXT NOT NULL DEFAULT 'worktree_mutation';

ALTER TABLE agents
    ADD COLUMN capabilities_json TEXT NOT NULL DEFAULT '[]';

ALTER TABLE agents
    ADD COLUMN file_scope_globs_json TEXT NOT NULL DEFAULT '[]';

ALTER TABLE agents
    ADD COLUMN system_directive TEXT NOT NULL DEFAULT '';

ALTER TABLE agents
    ADD COLUMN default_privacy_level TEXT NOT NULL DEFAULT 'internal';

ALTER TABLE agents
    ADD COLUMN enabled INTEGER NOT NULL DEFAULT 1;

-- Backfill metadata on seeded built-in agents without adding extra default rows
-- (preserves deterministic initial agent count for existing integration tests)
UPDATE agents
SET domain = 'software_engineering',
    engine_class = 'workspace_producer',
    execution_mode = 'worktree_mutation',
    capabilities_json = '["software_engineering","code_generation","rust","python","typescript","react","bugfix","unit_testing"]',
    system_directive = 'Implement clean, modular, production-grade software and automated tests strictly satisfying every acceptance criterion.'
WHERE id = 'builder';

UPDATE agents
SET domain = 'qa',
    engine_class = 'independent_auditor',
    execution_mode = 'readonly_audit',
    capabilities_json = '["qa","code_review","verification","quality_assurance","regression_check"]',
    system_directive = 'Independently verify every acceptance criterion using authoritative diffs, file inspection, and test execution.'
WHERE id = 'reviewer';

UPDATE agents
SET domain = 'cybersecurity',
    engine_class = 'independent_auditor',
    execution_mode = 'readonly_audit',
    capabilities_json = '["cybersecurity","security_audit","sast","vulnerability_detection","owasp","code_review"]',
    allowed_tools_json = '["list_directory","read_file","search_workspace","git_status","git_diff","scan_security_patterns","inspect_dependencies","run_tests"]',
    system_directive = 'Execute scan_security_patterns and inspect code changes for OWASP Top 10 vulnerabilities, injection sinks, path traversal, and exposed secrets.'
WHERE id = 'security-auditor';

-- Extend tasks for multi-mode execution and capability-based specialist matching
ALTER TABLE tasks
    ADD COLUMN task_mode TEXT NOT NULL DEFAULT 'workspace_mutation';

ALTER TABLE tasks
    ADD COLUMN assignment_mode TEXT NOT NULL DEFAULT 'manual';

ALTER TABLE tasks
    ADD COLUMN required_capabilities_json TEXT NOT NULL DEFAULT '[]';

ALTER TABLE tasks
    ADD COLUMN matched_score_summary TEXT;

-- Persistent domain evaluation runs & per-specialist benchmark scorecards
CREATE TABLE IF NOT EXISTS evaluation_runs (
    id TEXT PRIMARY KEY,
    suite_id TEXT NOT NULL,
    agent_id TEXT,
    engine_class TEXT NOT NULL,
    domain TEXT NOT NULL,
    provider TEXT NOT NULL,
    model_name TEXT NOT NULL,
    total_cases INTEGER NOT NULL,
    passed_cases INTEGER NOT NULL,
    pass_rate REAL NOT NULL,
    avg_duration_ms INTEGER NOT NULL,
    avg_tokens INTEGER NOT NULL DEFAULT 0,
    outcomes_json TEXT NOT NULL,
    recommendations_json TEXT NOT NULL,
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_eval_runs_agent_created
    ON evaluation_runs(agent_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_eval_runs_domain_created
    ON evaluation_runs(domain, created_at DESC);
