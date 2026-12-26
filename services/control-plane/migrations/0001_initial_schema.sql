-- =============================================================================
-- 0001_initial_schema.sql
-- Normalized 12-table SQLite WAL schema for Hybrid AI Agent Control Room
-- =============================================================================

CREATE TABLE IF NOT EXISTS agents (
    id TEXT PRIMARY KEY,
    role TEXT NOT NULL,
    display_name TEXT NOT NULL,
    description TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'idle'
        CHECK (status IN ('idle', 'executing', 'waiting_approval', 'paused', 'error', 'offline')),
    current_task_id TEXT,
    current_attempt_id TEXT,
    current_provider TEXT,
    current_model TEXT,
    current_operation TEXT,
    allowed_tools_json TEXT NOT NULL,
    started_operation_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS tasks (
    id TEXT PRIMARY KEY,
    idempotency_key TEXT UNIQUE,
    title TEXT NOT NULL,
    description TEXT NOT NULL,
    acceptance_criteria_json TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'queued'
        CHECK (status IN (
            'queued',
            'preparing_workspace',
            'building',
            'reviewing',
            'revision_requested',
            'awaiting_approval',
            'paused',
            'completed',
            'failed',
            'cancelled'
        )),
    paused_previous_status TEXT,
    assigned_agent_id TEXT REFERENCES agents(id) ON DELETE SET NULL,
    privacy_level TEXT NOT NULL DEFAULT 'internal'
        CHECK (privacy_level IN ('public', 'internal', 'restricted_local')),
    complexity_hint TEXT NOT NULL DEFAULT 'standard'
        CHECK (complexity_hint IN ('lightweight', 'standard', 'complex')),
    preferred_provider TEXT NOT NULL DEFAULT 'auto'
        CHECK (preferred_provider IN ('auto', 'gemini', 'ollama')),
    preferred_model TEXT,
    target_workspace_path TEXT NOT NULL,
    isolated_worktree_path TEXT,
    git_branch_name TEXT,
    base_commit_sha TEXT,
    is_git_worktree INTEGER NOT NULL DEFAULT 0,
    current_revision INTEGER NOT NULL DEFAULT 0,
    max_revisions INTEGER NOT NULL DEFAULT 2 CHECK (max_revisions BETWEEN 0 AND 5),
    max_turns_per_attempt INTEGER NOT NULL DEFAULT 12 CHECK (max_turns_per_attempt BETWEEN 1 AND 30),
    timeout_seconds INTEGER NOT NULL DEFAULT 300 CHECK (timeout_seconds BETWEEN 10 AND 3600),
    budget_usd REAL,
    spent_est_usd REAL NOT NULL DEFAULT 0.0,
    correlation_id TEXT NOT NULL,
    failure_code TEXT,
    failure_message TEXT,
    final_summary TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    started_at TEXT,
    completed_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_tasks_status_created ON tasks(status, created_at);
CREATE INDEX IF NOT EXISTS idx_tasks_correlation ON tasks(correlation_id);

CREATE TABLE IF NOT EXISTS task_attempts (
    id TEXT PRIMARY KEY,
    task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    agent_id TEXT NOT NULL REFERENCES agents(id),
    phase TEXT NOT NULL CHECK (phase IN ('build', 'review')),
    revision_number INTEGER NOT NULL,
    attempt_number INTEGER NOT NULL,
    provider TEXT NOT NULL CHECK (provider IN ('gemini', 'ollama', 'mock')),
    model_name TEXT NOT NULL,
    routing_reason TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'dispatched'
        CHECK (status IN (
            'dispatched',
            'running',
            'waiting_approval',
            'succeeded',
            'failed',
            'cancelled',
            'timed_out'
        )),
    turn_count INTEGER NOT NULL DEFAULT 0,
    decision_summary TEXT,
    report_json TEXT,
    error_code TEXT,
    error_message TEXT,
    started_at TEXT NOT NULL,
    heartbeat_at TEXT NOT NULL,
    ended_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_attempts_task_rev ON task_attempts(task_id, revision_number, attempt_number);
CREATE INDEX IF NOT EXISTS idx_attempts_status ON task_attempts(status, heartbeat_at);

CREATE TABLE IF NOT EXISTS events (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    event_id TEXT NOT NULL UNIQUE,
    timestamp TEXT NOT NULL,
    event_type TEXT NOT NULL,
    category TEXT NOT NULL,
    source TEXT NOT NULL,
    correlation_id TEXT NOT NULL,
    task_id TEXT REFERENCES tasks(id) ON DELETE SET NULL,
    attempt_id TEXT REFERENCES task_attempts(id) ON DELETE SET NULL,
    agent_id TEXT REFERENCES agents(id) ON DELETE SET NULL,
    severity TEXT NOT NULL CHECK (severity IN ('debug', 'info', 'warn', 'error')),
    summary TEXT NOT NULL,
    payload_json TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_events_task_seq ON events(task_id, seq);
CREATE INDEX IF NOT EXISTS idx_events_agent_seq ON events(agent_id, seq);
CREATE INDEX IF NOT EXISTS idx_events_category_seq ON events(category, seq);
CREATE INDEX IF NOT EXISTS idx_events_corr ON events(correlation_id);

CREATE TABLE IF NOT EXISTS agent_messages (
    id TEXT PRIMARY KEY,
    task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    attempt_id TEXT REFERENCES task_attempts(id) ON DELETE SET NULL,
    revision_number INTEGER NOT NULL,
    from_agent_id TEXT NOT NULL REFERENCES agents(id),
    to_agent_id TEXT NOT NULL REFERENCES agents(id),
    message_type TEXT NOT NULL
        CHECK (message_type IN ('build_submission', 'review_findings', 'revision_response', 'verification_verdict')),
    summary TEXT NOT NULL,
    structured_content_json TEXT NOT NULL,
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_agent_messages_task ON agent_messages(task_id, created_at);

CREATE TABLE IF NOT EXISTS model_requests (
    id TEXT PRIMARY KEY,
    task_id TEXT REFERENCES tasks(id) ON DELETE SET NULL,
    attempt_id TEXT REFERENCES task_attempts(id) ON DELETE SET NULL,
    agent_id TEXT REFERENCES agents(id) ON DELETE SET NULL,
    turn_number INTEGER NOT NULL DEFAULT 1,
    provider TEXT NOT NULL,
    model_name TEXT NOT NULL,
    status TEXT NOT NULL
        CHECK (status IN ('succeeded', 'failed', 'timed_out', 'cancelled', 'rate_limited')),
    latency_ms INTEGER NOT NULL,
    prompt_tokens INTEGER,
    completion_tokens INTEGER,
    thinking_tokens INTEGER,
    total_tokens INTEGER,
    estimated_cost_usd REAL,
    is_cost_estimate INTEGER NOT NULL DEFAULT 1,
    error_code TEXT,
    error_message TEXT,
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_model_requests_provider ON model_requests(provider, model_name, created_at);
CREATE INDEX IF NOT EXISTS idx_model_requests_task ON model_requests(task_id);

CREATE TABLE IF NOT EXISTS tool_executions (
    id TEXT PRIMARY KEY,
    task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    attempt_id TEXT NOT NULL REFERENCES task_attempts(id) ON DELETE CASCADE,
    agent_id TEXT NOT NULL REFERENCES agents(id),
    turn_number INTEGER NOT NULL DEFAULT 1,
    tool_name TEXT NOT NULL,
    arguments_redacted_json TEXT NOT NULL,
    status TEXT NOT NULL
        CHECK (status IN ('succeeded', 'failed', 'blocked', 'timed_out', 'rejected_by_human')),
    exit_code INTEGER,
    duration_ms INTEGER NOT NULL,
    output_preview TEXT,
    artifact_id TEXT,
    approval_id TEXT,
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_tool_executions_attempt ON tool_executions(attempt_id, created_at);
CREATE INDEX IF NOT EXISTS idx_tool_executions_agent ON tool_executions(agent_id, created_at);

CREATE TABLE IF NOT EXISTS approvals (
    id TEXT PRIMARY KEY,
    task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    attempt_id TEXT REFERENCES task_attempts(id) ON DELETE SET NULL,
    requesting_agent_id TEXT NOT NULL REFERENCES agents(id),
    action_type TEXT NOT NULL
        CHECK (action_type IN (
            'merge_worktree',
            'delete_files',
            'execute_restricted_command',
            'modify_protected_path',
            'manual_override'
        )),
    risk_level TEXT NOT NULL CHECK (risk_level IN ('low', 'medium', 'high', 'critical')),
    reason TEXT NOT NULL,
    proposed_changes_json TEXT NOT NULL,
    action_sha256 TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'approved', 'rejected', 'expired', 'cancelled')),
    decision_note TEXT,
    decided_at TEXT,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_approvals_status ON approvals(status, created_at);

CREATE TABLE IF NOT EXISTS artifacts (
    id TEXT PRIMARY KEY,
    task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    attempt_id TEXT REFERENCES task_attempts(id) ON DELETE SET NULL,
    producer_agent_id TEXT REFERENCES agents(id) ON DELETE SET NULL,
    artifact_type TEXT NOT NULL
        CHECK (artifact_type IN (
            'git_diff',
            'file_snapshot',
            'test_report',
            'builder_report',
            'reviewer_report',
            'workspace_manifest'
        )),
    name TEXT NOT NULL,
    relative_path TEXT,
    storage_path TEXT NOT NULL,
    mime_type TEXT NOT NULL,
    size_bytes INTEGER NOT NULL,
    sha256_hex TEXT NOT NULL,
    summary_json TEXT,
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_artifacts_task ON artifacts(task_id, created_at);

CREATE TABLE IF NOT EXISTS memory_entries (
    id TEXT PRIMARY KEY,
    scope TEXT NOT NULL CHECK (scope IN ('project_shared', 'agent_private')),
    owner_agent_id TEXT REFERENCES agents(id) ON DELETE CASCADE,
    category TEXT NOT NULL
        CHECK (category IN (
            'architecture_decision',
            'project_convention',
            'approved_lesson',
            'working_note',
            'defect_pattern'
        )),
    title TEXT NOT NULL,
    content TEXT NOT NULL,
    tags_json TEXT NOT NULL DEFAULT '[]',
    source_task_id TEXT REFERENCES tasks(id) ON DELETE SET NULL,
    approved INTEGER NOT NULL DEFAULT 0,
    expires_at TEXT,
    last_accessed_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    CHECK (
        (scope = 'project_shared' AND owner_agent_id IS NULL) OR
        (scope = 'agent_private' AND owner_agent_id IS NOT NULL)
    )
);

CREATE INDEX IF NOT EXISTS idx_memory_scope_owner ON memory_entries(scope, owner_agent_id, approved);

CREATE TABLE IF NOT EXISTS provider_configs (
    provider TEXT PRIMARY KEY CHECK (provider IN ('gemini', 'ollama')),
    enabled INTEGER NOT NULL DEFAULT 1,
    base_url TEXT,
    default_builder_model TEXT NOT NULL,
    default_reviewer_model TEXT NOT NULL,
    timeout_seconds INTEGER NOT NULL,
    max_retries INTEGER NOT NULL,
    max_concurrency INTEGER NOT NULL,
    pricing_json TEXT NOT NULL,
    last_health_status TEXT NOT NULL DEFAULT 'unknown',
    last_health_detail_json TEXT,
    last_health_checked_at TEXT,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS system_settings (
    key TEXT PRIMARY KEY,
    value_json TEXT NOT NULL,
    description TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

-- Seed initial extensible agent registry
INSERT OR IGNORE INTO agents (
    id, role, display_name, description, status, allowed_tools_json, created_at, updated_at
) VALUES
(
    'builder',
    'BUILDER',
    'Builder Agent',
    'Software development and implementation agent operating inside isolated Git worktrees against explicit acceptance criteria.',
    'idle',
    '["list_directory","read_file","search_workspace","write_file","apply_patch","delete_file","git_status","git_diff","run_tests","run_restricted_cmd"]',
    '2026-12-26T00:00:00Z',
    '2026-12-26T00:00:00Z'
),
(
    'reviewer',
    'REVIEWER',
    'Reviewer Agent',
    'Independent code review, security inspection, and quality assurance agent with read-only filesystem and verification test permissions.',
    'idle',
    '["list_directory","read_file","search_workspace","git_status","git_diff","run_tests"]',
    '2026-12-26T00:00:00Z',
    '2026-12-26T00:00:00Z'
);

-- Seed default provider configurations (no secrets stored)
INSERT OR IGNORE INTO provider_configs (
    provider, enabled, base_url, default_builder_model, default_reviewer_model,
    timeout_seconds, max_retries, max_concurrency, pricing_json,
    last_health_status, updated_at
) VALUES
(
    'gemini',
    1,
    'https://generativelanguage.googleapis.com',
    'gemini-2.5-flash',
    'gemini-2.5-pro',
    90,
    2,
    4,
    '{"gemini-2.5-pro":{"input_per_1m_usd":1.25,"output_per_1m_usd":10.0},"gemini-2.5-flash":{"input_per_1m_usd":0.30,"output_per_1m_usd":2.50}}',
    'unknown',
    '2026-12-26T00:00:00Z'
),
(
    'ollama',
    1,
    'http://127.0.0.1:11434',
    'qwen2.5-coder:7b',
    'qwen3.5:4b',
    120,
    1,
    1,
    '{}',
    'unknown',
    '2026-12-26T00:00:00Z'
);

-- Seed default system settings
INSERT OR IGNORE INTO system_settings (key, value_json, description, updated_at) VALUES
(
    'routing_policy',
    '{"default_mode":"hybrid_auto","enforce_restricted_local_gate":true,"allow_cloud_to_local_fallback":true,"allow_local_to_cloud_fallback_for_non_private":false,"prefer_cross_provider_review":true,"daily_cloud_budget_usd":5.0,"ollama_max_concurrent_requests":1,"role_rules":{"BUILDER":{"lightweight":{"provider":"ollama","model":"qwen2.5-coder:7b"},"standard":{"provider":"ollama","model":"qwen2.5-coder:7b"},"complex":{"provider":"gemini","model":"gemini-2.5-pro"},"local_restricted":{"provider":"ollama","model":"qwen2.5-coder:7b"}},"REVIEWER":{"lightweight":{"provider":"ollama","model":"qwen3.5:4b"},"standard":{"provider":"gemini","model":"gemini-2.5-flash"},"complex":{"provider":"gemini","model":"gemini-2.5-pro"},"local_restricted":{"provider":"ollama","model":"qwen3.5:4b"}}}}',
    'Privacy-aware model routing policy and role complexity matrix',
    '2026-12-26T00:00:00Z'
),
(
    'execution_limits',
    '{"default_max_revisions":2,"absolute_max_revisions":5,"default_max_turns":12,"default_task_timeout_seconds":300,"default_task_budget_usd":1.0,"require_approval_for_merge":true}',
    'Global task execution safety limits and human merge approval gate',
    '2026-12-26T00:00:00Z'
),
(
    'memory_policy',
    '{"max_shared_entries_per_prompt":10,"max_private_entries_per_prompt":5,"max_memory_chars_per_prompt":8000,"candidate_lesson_ttl_days":14,"private_note_ttl_days":30}',
    'Memory retrieval budget and retention settings',
    '2026-12-26T00:00:00Z'
);
