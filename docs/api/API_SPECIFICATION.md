# API Specification

Machine-readable OpenAPI 3.1 contracts live in:
- [`packages/contracts/openapi/control-plane.openapi.yaml`](../../packages/contracts/openapi/control-plane.openapi.yaml)
- [`packages/contracts/openapi/agent-runtime.openapi.yaml`](../../packages/contracts/openapi/agent-runtime.openapi.yaml)

## 1. Conventions

- **Base URLs**:
  - Rust Control Plane Public API: `http://127.0.0.1:8080/api/v1`
  - Rust Control Plane Internal Callback API: `http://127.0.0.1:8080/internal/v1`
  - Python Agent Runtime Internal API: `http://127.0.0.1:8090/internal/v1`
- **Timestamps**: ISO-8601 UTC strings (`2026-12-26T04:00:00.123Z`).
- **Identifiers**: Prefixed or canonical UUIDs (`tsk_...`, `att_...`, `evt_...`, `apr_...`, `art_...`, `mem_...`) plus monotonic `seq` integers on events.
- **Idempotency**: Task creation (`POST /api/v1/tasks`) and internal callbacks accept `Idempotency-Key` header (or payload `idempotency_key`) to reject accidental duplicate submissions safely.
- **Standard Error Envelope**:
  ```json
  {
    "error": {
      "code": "PRIVACY_POLICY_CLOUD_BLOCKED",
      "message": "Task privacy level 'restricted_local' forbids routing to cloud provider 'gemini'.",
      "correlation_id": "cor_019401a2-3b4c-7d8e-9f01-23456789abcd",
      "details": {}
    }
  }
  ```

## 2. Public REST Endpoints (React UI <-> Rust Control Plane)

### System & Overview
- `GET /api/v1/health` — Liveness & dependency readiness (`database`, `agent_runtime`, `gemini`, `ollama`, `host_resources`).
- `GET /api/v1/overview` — Aggregated counts (`queued`, `running`, `awaiting_approval`, `completed`, `failed`), active agents, active routing summary, `latest_event_seq`, and 25 most recent events.
- `POST /api/v1/system/emergency-stop` — Immediately cancels all active tasks and terminates running runtime attempts.

### Agents
- `GET /api/v1/agents` — List registered agents (`builder`, `reviewer`, plus any future registered roles) with live status, active task, active model, and elapsed duration.
- `GET /api/v1/agents/{agent_id}` — Detailed agent view including current operation, recent messages, tool executions, recent outputs, errors, and historical task attempts.

### Tasks & Artifacts
- `GET /api/v1/tasks` — Paginated & filterable task list (`?status=`, `?privacy_level=`, `?agent_id=`, `?limit=`, `?cursor=`).
- `POST /api/v1/tasks` — Create task (`title`, `description`, `acceptance_criteria[]`, `target_workspace_path`, `privacy_level`, `preferred_provider`, `max_revisions`, `budget_usd`).
- `GET /api/v1/tasks/{task_id}` — Full task detail, attempts, revision history, inter-agent messages, approvals, and artifacts.
- `POST /api/v1/tasks/{task_id}/pause` — Pause task at next safe turn boundary (or hold between attempts).
- `POST /api/v1/tasks/{task_id}/resume` — Resume paused task.
- `POST /api/v1/tasks/{task_id}/cancel` — Cancel task and terminate active execution immediately.
- `POST /api/v1/tasks/{task_id}/rollback` — Discard isolated Git worktree changes and clean temporary branch.
- `GET /api/v1/tasks/{task_id}/artifacts` — List generated artifacts (unified diffs, created/modified files, test reports, Builder/Reviewer JSON reports).
- `GET /api/v1/artifacts/{artifact_id}/content` — Retrieve artifact content safely with MIME/size metadata.

### Events & Activity Timeline
- `GET /api/v1/events` — Chronological query (`?after_seq=`, `?before_seq=`, `?task_id=`, `?agent_id=`, `?event_type=`, `?correlation_id=`, `?from=`, `?to=`, `?limit=`).
- `GET /api/v1/ws` — WebSocket upgrade (`?after_seq=<int>`).

### Models & Routing Policy
- `GET /api/v1/models/status` — Gemini & Ollama connection status, discovered local Ollama models, currently VRAM-loaded Ollama model(s), and configured model catalog (API keys redacted).
- `GET /api/v1/models/routing-policy` — Active routing policy rules & user overrides.
- `PUT /api/v1/models/routing-policy` — Update routing rules, fallback permissions, and default Builder/Reviewer models.
- `POST /api/v1/models/providers/{provider}/config` — Update non-secret provider parameters (base URL, default model, timeout, concurrency, pricing table).
- `POST /api/v1/models/providers/{provider}/health-check` — Trigger immediate provider health probe.

### Approvals
- `GET /api/v1/approvals` — List approvals (`?status=pending|approved|rejected|expired`).
- `GET /api/v1/approvals/{approval_id}` — Detailed approval request including proposed diff/command and risk assessment.
- `POST /api/v1/approvals/{approval_id}/decide` — Submit human decision (`{"decision": "approved" | "rejected", "note": "..."}`).

### Memory
- `GET /api/v1/memory` — Filter memory entries (`?scope=project|agent_private`, `?agent_id=`, `?category=`, `?query=`).
- `POST /api/v1/memory` — Create curated shared project memory entry.
- `PATCH /api/v1/memory/{memory_id}` — Edit or approve/promote a candidate memory entry.
- `DELETE /api/v1/memory/{memory_id}` — Permanently delete memory entry.

### Analytics & Settings
- `GET /api/v1/analytics/usage` — Aggregated token counts, request volumes, p50/p95 latencies, estimated USD spend, and revision pass rates (`?window=24h|7d|30d`).
- `GET /api/v1/settings` — Read persisted `system_settings`.
- `PATCH /api/v1/settings` — Update global operational thresholds (`default_max_revisions`, `default_max_turns`, `require_approval_for_merge`, retention days).

## 3. Internal Authenticated Endpoints (Rust <-> Python)

All `/internal/v1/*` endpoints require header `X-Internal-Token: <secret>`.

### Exposed by Python Agent Runtime (`127.0.0.1:8090`)
- `GET /internal/v1/health` — Runtime liveness, active attempt count, Python version, sandbox job-object support status.
- `GET /internal/v1/providers/health` — Live probe of Gemini config/reachability and Ollama `/api/tags` + `/api/ps`.
- `POST /internal/v1/executions` — Async dispatch of a `BUILDER` or `REVIEWER` attempt (`202 Accepted`).
- `POST /internal/v1/executions/{attempt_id}/cancel` — Immediate cancellation of running attempt & Win32 Job Objects.
- `POST /internal/v1/executions/{attempt_id}/approval-decision` — Deliver human approval/rejection to a suspended attempt.

### Exposed by Rust Control Plane (`127.0.0.1:8080`)
- `POST /internal/v1/events` — Append structured runtime telemetry events (tool calls, model requests, messages, heartbeats).
- `POST /internal/v1/approvals` — Register a pending consequential-action approval request from an active attempt.
- `POST /internal/v1/executions/{attempt_id}/complete` — Commit terminal `BuilderExecutionReport`, `ReviewerEvaluationReport`, or structured failure for an attempt.
