# Database Schema Specification

## 1. Engine Configuration (SQLite)

Managed exclusively by `services/control-plane` via **SQLx** numbered SQL migrations (`services/control-plane/migrations/`). Every pooled connection initializes with:

```sql
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;
PRAGMA temp_store = MEMORY;
```

## 2. Entity-Relationship Overview (12 Normalized Tables)

```mermaid
erDiagram
    agents ||--o{ task_attempts : executes
    tasks ||--o{ task_attempts : has
    tasks ||--o{ events : emits
    tasks ||--o{ agent_messages : records
    tasks ||--o{ approvals : gates
    tasks ||--o{ artifacts : produces
    task_attempts ||--o{ model_requests : invokes
    task_attempts ||--o{ tool_executions : runs
    task_attempts ||--o{ artifacts : outputs
    agents ||--o{ memory_entries : owns_private

    agents {
        TEXT id PK
        TEXT role
        TEXT display_name
        TEXT status
        TEXT current_task_id FK
        TEXT allowed_tools_json
        TEXT updated_at
    }
    tasks {
        TEXT id PK
        TEXT idempotency_key UK
        TEXT title
        TEXT description
        TEXT acceptance_criteria_json
        TEXT status
        TEXT privacy_level
        TEXT target_workspace_path
        TEXT isolated_worktree_path
        TEXT git_branch_name
        INTEGER current_revision
        INTEGER max_revisions
        INTEGER max_turns_per_attempt
        REAL budget_usd
        REAL spent_est_usd
        TEXT correlation_id
        TEXT failure_code
        TEXT failure_message
        TEXT created_at
        TEXT updated_at
        TEXT completed_at
    }
    task_attempts {
        TEXT id PK
        TEXT task_id FK
        TEXT agent_id FK
        TEXT phase
        INTEGER revision_number
        INTEGER attempt_number
        TEXT provider
        TEXT model_name
        TEXT status
        INTEGER turn_count
        TEXT decision_summary
        TEXT report_json
        TEXT started_at
        TEXT ended_at
    }
    events {
        INTEGER seq PK
        TEXT event_id UK
        TEXT timestamp
        TEXT event_type
        TEXT category
        TEXT source
        TEXT correlation_id
        TEXT task_id FK
        TEXT attempt_id FK
        TEXT agent_id FK
        TEXT severity
        TEXT summary
        TEXT payload_json
    }
```

## 3. Complete Table Definitions

### 3.1 `agents`
Stores registered agent definitions and live operational projection.
- `id TEXT PRIMARY KEY` (`'builder'`, `'reviewer'`, extensible)
- `role TEXT NOT NULL` (`'BUILDER'`, `'REVIEWER'`, etc.)
- `display_name TEXT NOT NULL`
- `description TEXT NOT NULL`
- `status TEXT NOT NULL CHECK (status IN ('idle','executing','waiting_approval','paused','error','offline'))`
- `current_task_id TEXT REFERENCES tasks(id) ON DELETE SET NULL`
- `current_attempt_id TEXT`
- `current_provider TEXT`
- `current_model TEXT`
- `current_operation TEXT`
- `allowed_tools_json TEXT NOT NULL` (JSON array of permitted tool identifiers)
- `created_at TEXT NOT NULL`, `updated_at TEXT NOT NULL`

### 3.2 `tasks`
Authoritative task lifecycle record.
- `id TEXT PRIMARY KEY`
- `idempotency_key TEXT UNIQUE`
- `title TEXT NOT NULL`
- `description TEXT NOT NULL`
- `acceptance_criteria_json TEXT NOT NULL` (non-empty JSON array of verifiable criteria)
- `status TEXT NOT NULL CHECK (status IN ('queued','preparing_workspace','building','reviewing','revision_requested','awaiting_approval','paused','completed','failed','cancelled'))`
- `paused_previous_status TEXT`
- `privacy_level TEXT NOT NULL CHECK (privacy_level IN ('public','internal','restricted_local'))`
- `complexity_hint TEXT NOT NULL DEFAULT 'standard' CHECK (complexity_hint IN ('lightweight','standard','complex'))`
- `preferred_provider TEXT CHECK (preferred_provider IN ('auto','gemini','ollama')) DEFAULT 'auto'`
- `preferred_model TEXT`
- `target_workspace_path TEXT NOT NULL`
- `isolated_worktree_path TEXT`
- `git_branch_name TEXT`
- `base_commit_sha TEXT`
- `current_revision INTEGER NOT NULL DEFAULT 0`
- `max_revisions INTEGER NOT NULL DEFAULT 2 CHECK (max_revisions BETWEEN 0 AND 5)`
- `max_turns_per_attempt INTEGER NOT NULL DEFAULT 12 CHECK (max_turns_per_attempt BETWEEN 1 AND 30)`
- `timeout_seconds INTEGER NOT NULL DEFAULT 300`
- `budget_usd REAL`
- `spent_est_usd REAL NOT NULL DEFAULT 0.0`
- `correlation_id TEXT NOT NULL`
- `failure_code TEXT`, `failure_message TEXT`
- `created_at TEXT NOT NULL`, `updated_at TEXT NOT NULL`, `started_at TEXT`, `completed_at TEXT`
- Indexes: `idx_tasks_status_created (status, created_at)`, `idx_tasks_correlation (correlation_id)`

### 3.3 `task_attempts`
Individual bounded execution run of an agent on a task phase (`build` or `review`).
- `id TEXT PRIMARY KEY`
- `task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE`
- `agent_id TEXT NOT NULL REFERENCES agents(id)`
- `phase TEXT NOT NULL CHECK (phase IN ('build','review'))`
- `revision_number INTEGER NOT NULL`
- `attempt_number INTEGER NOT NULL`
- `provider TEXT NOT NULL CHECK (provider IN ('gemini','ollama','mock'))`
- `model_name TEXT NOT NULL`
- `routing_reason TEXT NOT NULL`
- `status TEXT NOT NULL CHECK (status IN ('dispatched','running','waiting_approval','succeeded','failed','cancelled','timed_out'))`
- `turn_count INTEGER NOT NULL DEFAULT 0`
- `decision_summary TEXT`
- `report_json TEXT`
- `error_code TEXT`, `error_message TEXT`
- `started_at TEXT NOT NULL`, `heartbeat_at TEXT NOT NULL`, `ended_at TEXT`
- Indexes: `idx_attempts_task_rev (task_id, revision_number, attempt_number)`

### 3.4 `events`
Immutable, append-only observability ledger backing both the Activity view and WebSocket replay.
- `seq INTEGER PRIMARY KEY AUTOINCREMENT`
- `event_id TEXT NOT NULL UNIQUE`
- `timestamp TEXT NOT NULL`
- `event_type TEXT NOT NULL`
- `category TEXT NOT NULL`
- `source TEXT NOT NULL`
- `correlation_id TEXT NOT NULL`
- `task_id TEXT REFERENCES tasks(id) ON DELETE SET NULL`
- `attempt_id TEXT REFERENCES task_attempts(id) ON DELETE SET NULL`
- `agent_id TEXT REFERENCES agents(id) ON DELETE SET NULL`
- `severity TEXT NOT NULL CHECK (severity IN ('debug','info','warn','error'))`
- `summary TEXT NOT NULL`
- `payload_json TEXT NOT NULL`
- Indexes: `idx_events_task_seq (task_id, seq)`, `idx_events_agent_seq (agent_id, seq)`, `idx_events_type_ts (event_type, timestamp)`, `idx_events_corr (correlation_id)`

### 3.5 `agent_messages`
Structured inter-agent handoffs (e.g., Builder implementation summary to Reviewer; Reviewer defect list to Builder).
- `id TEXT PRIMARY KEY`
- `task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE`
- `attempt_id TEXT REFERENCES task_attempts(id) ON DELETE SET NULL`
- `revision_number INTEGER NOT NULL`
- `from_agent_id TEXT NOT NULL REFERENCES agents(id)`
- `to_agent_id TEXT NOT NULL REFERENCES agents(id)`
- `message_type TEXT NOT NULL CHECK (message_type IN ('build_submission','review_findings','revision_response','verification_verdict'))`
- `summary TEXT NOT NULL`
- `structured_content_json TEXT NOT NULL`
- `created_at TEXT NOT NULL`

### 3.6 `model_requests`
Granular LLM invocation metrics, latency, token usage, and clearly labeled cost estimates.
- `id TEXT PRIMARY KEY`
- `task_id TEXT REFERENCES tasks(id) ON DELETE SET NULL`
- `attempt_id TEXT REFERENCES task_attempts(id) ON DELETE SET NULL`
- `agent_id TEXT REFERENCES agents(id) ON DELETE SET NULL`
- `turn_number INTEGER NOT NULL`
- `provider TEXT NOT NULL`
- `model_name TEXT NOT NULL`
- `status TEXT NOT NULL CHECK (status IN ('succeeded','failed','timed_out','cancelled','rate_limited'))`
- `latency_ms INTEGER NOT NULL`
- `prompt_tokens INTEGER`
- `completion_tokens INTEGER`
- `thinking_tokens INTEGER`
- `total_tokens INTEGER`
- `estimated_cost_usd REAL` (NULL when pricing unknown; `0.0` for local Ollama)
- `is_cost_estimate INTEGER NOT NULL DEFAULT 1`
- `error_code TEXT`, `error_message TEXT`
- `created_at TEXT NOT NULL`
- Indexes: `idx_model_reqs_provider_created (provider, model_name, created_at)`, `idx_model_reqs_task (task_id)`

### 3.7 `tool_executions`
Audit record of every tool invocation inside agent attempts.
- `id TEXT PRIMARY KEY`
- `task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE`
- `attempt_id TEXT NOT NULL REFERENCES task_attempts(id) ON DELETE CASCADE`
- `agent_id TEXT NOT NULL REFERENCES agents(id)`
- `turn_number INTEGER NOT NULL`
- `tool_name TEXT NOT NULL`
- `arguments_redacted_json TEXT NOT NULL`
- `status TEXT NOT NULL CHECK (status IN ('succeeded','failed','blocked','timed_out','rejected_by_human'))`
- `exit_code INTEGER`
- `duration_ms INTEGER NOT NULL`
- `output_preview TEXT`
- `artifact_id TEXT REFERENCES artifacts(id) ON DELETE SET NULL`
- `approval_id TEXT REFERENCES approvals(id) ON DELETE SET NULL`
- `created_at TEXT NOT NULL`

### 3.8 `approvals`
Human-in-the-loop governance gates.
- `id TEXT PRIMARY KEY`
- `task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE`
- `attempt_id TEXT REFERENCES task_attempts(id) ON DELETE SET NULL`
- `requesting_agent_id TEXT NOT NULL REFERENCES agents(id)`
- `action_type TEXT NOT NULL CHECK (action_type IN ('merge_worktree','delete_files','execute_restricted_command','modify_protected_path','manual_override'))`
- `risk_level TEXT NOT NULL CHECK (risk_level IN ('low','medium','high','critical'))`
- `reason TEXT NOT NULL`
- `proposed_changes_json TEXT NOT NULL` (command args, target paths, unified diff preview, SHA-256 action hash)
- `status TEXT NOT NULL CHECK (status IN ('pending','approved','rejected','expired','cancelled'))`
- `decision_note TEXT`
- `decided_at TEXT`
- `expires_at TEXT NOT NULL`
- `created_at TEXT NOT NULL`
- Indexes: `idx_approvals_status_created (status, created_at)`

### 3.9 `artifacts`
Metadata and content pointers for diffs, generated files, test logs, and structured reports.
- `id TEXT PRIMARY KEY`
- `task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE`
- `attempt_id TEXT REFERENCES task_attempts(id) ON DELETE SET NULL`
- `producer_agent_id TEXT REFERENCES agents(id)`
- `artifact_type TEXT NOT NULL CHECK (artifact_type IN ('git_diff','file_snapshot','test_report','builder_report','reviewer_report','workspace_manifest'))`
- `name TEXT NOT NULL`
- `relative_path TEXT`
- `storage_path TEXT NOT NULL` (under `data/artifacts/<task_id>/`)
- `mime_type TEXT NOT NULL`
- `size_bytes INTEGER NOT NULL`
- `sha256_hex TEXT NOT NULL`
- `summary_json TEXT`
- `created_at TEXT NOT NULL`

### 3.10 `memory_entries`
Controlled shared project memory and private agent memory.
- `id TEXT PRIMARY KEY`
- `scope TEXT NOT NULL CHECK (scope IN ('project_shared','agent_private'))`
- `owner_agent_id TEXT REFERENCES agents(id)` (`NULL` when `scope = 'project_shared'`; required when `scope = 'agent_private'`)
- `category TEXT NOT NULL CHECK (category IN ('architecture_decision','project_convention','approved_lesson','working_note','defect_pattern'))`
- `title TEXT NOT NULL`
- `content TEXT NOT NULL`
- `tags_json TEXT NOT NULL DEFAULT '[]'`
- `source_task_id TEXT REFERENCES tasks(id) ON DELETE SET NULL`
- `approved INTEGER NOT NULL DEFAULT 0` (`project_shared` lessons from agents start `0` until operator/policy approves)
- `expires_at TEXT`
- `last_accessed_at TEXT`
- `created_at TEXT NOT NULL`, `updated_at TEXT NOT NULL`
- Indexes: `idx_memory_scope_agent (scope, owner_agent_id, approved)`

### 3.11 `provider_configs`
Non-secret provider settings, pricing rates, and cached health state (secrets stay strictly in environment variables).
- `provider TEXT PRIMARY KEY CHECK (provider IN ('gemini','ollama'))`
- `enabled INTEGER NOT NULL DEFAULT 1`
- `base_url TEXT`
- `default_builder_model TEXT NOT NULL`
- `default_reviewer_model TEXT NOT NULL`
- `timeout_seconds INTEGER NOT NULL`
- `max_retries INTEGER NOT NULL`
- `max_concurrency INTEGER NOT NULL`
- `pricing_json TEXT NOT NULL` (per-1M input/output token USD table for transparent cost estimation)
- `last_health_status TEXT NOT NULL DEFAULT 'unknown'`
- `last_health_detail_json TEXT`
- `last_health_checked_at TEXT`
- `updated_at TEXT NOT NULL`

### 3.12 `system_settings`
Typed key-value configuration table for global routing rules, safety caps, and retention settings.
- `key TEXT PRIMARY KEY`
- `value_json TEXT NOT NULL`
- `description TEXT NOT NULL`
- `updated_at TEXT NOT NULL`
