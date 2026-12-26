# Service Boundaries

To prevent duplicate orchestration, split-brain state, and coupled failure modes, each tier has strict positive responsibilities and explicit prohibitions.

## 1. Ownership Matrix

| Capability / Domain | React Control Room (`apps/control-room`) | Rust Control Plane (`services/control-plane`) | Python Agent Runtime (`services/agent-runtime`) |
| :--- | :--- | :--- | :--- |
| **SQLite Database Access** | Forbidden | **Exclusive Owner (Read/Write)** | Forbidden (No direct DB file access) |
| **Task State Machine & Scheduling** | Read-only display + command requests | **Authoritative Owner** | Stateless attempt executor |
| **Revision Loop & Turn Enforcement** | Configures task limits | **Enforces `max_revisions` & timeouts** | Enforces per-attempt `max_turns` |
| **Model Routing Policy** | Edits policy via REST | **Resolves provider/model per attempt** | Executes against assigned provider/model |
| **Privacy Gate (`restricted_local`)** | Displays badge & selector | **Primary Gate (refuses cloud routing)** | **Secondary Defense-in-Depth Gate** |
| **API Keys (`GEMINI_API_KEY`)** | Never receives raw keys | Reads presence/metadata (or passes config) | **Uses server-side env key for HTTPS calls** |
| **Prompts & Agent Reasoning Loop** | Displays concise summaries | Stores summaries & structured outputs | **Exclusive Owner** |
| **Tool Execution & Win32 Sandbox** | Displays tool calls & results | Validates tool policy & approval state | **Executes tools inside worktree** |
| **Git Worktree Lifecycle** | Inspects diffs & triggers cleanup | **Creates, validates, merges/discards** | Reads/modifies files inside assigned worktree |
| **Approvals** | Renders pending queue & submits decision | **Persists & authorizes decisions** | Pauses on gated actions until Rust authorizes |

## 2. Boundary Contracts

### Boundary A: React Control Room <-> Rust Control Plane
- **Transport**: HTTP/1.1 JSON (`/api/v1/*`) + WebSocket (`/api/v1/ws`).
- **Contract Definition**: [`packages/contracts/openapi/control-plane.openapi.yaml`](../../packages/contracts/openapi/control-plane.openapi.yaml) and [`packages/contracts/json-schema/event-envelope.schema.json`](../../packages/contracts/json-schema/event-envelope.schema.json).
- **Rules**:
  - Frontend never talks directly to Python (`8090`), Ollama (`11434`), or Gemini.
  - All mutations return deterministic resource representations and emit corresponding WebSocket events.

### Boundary B: Rust Control Plane <-> Python Agent Runtime
- **Transport**: Loopback HTTP/1.1 JSON (`127.0.0.1:8080/internal/v1/*` and `127.0.0.1:8090/internal/v1/*`).
- **Authentication**: Mandatory `X-Internal-Token` shared secret verified in constant time on both sides. Requests missing or mismatching the token receive `401 Unauthorized` and generate a `security.auth_failed` event.
- **Contract Definition**: [`packages/contracts/openapi/agent-runtime.openapi.yaml`](../../packages/contracts/openapi/agent-runtime.openapi.yaml) and [`packages/contracts/json-schema/task-execution.schema.json`](../../packages/contracts/json-schema/task-execution.schema.json).
- **Rules**:
  - Rust dispatches asynchronous execution requests (`202 Accepted`) so long-running LLM calls never tie up HTTP connections.
  - Python pushes incremental telemetry batches/events to `/internal/v1/events` and terminal attempt results to `/internal/v1/executions/{attempt_id}/complete`.
  - Every payload carries `correlation_id`, `task_id`, `attempt_id`, and `idempotency_key` so retries never duplicate events or usage records.

### Boundary C: Python Agent Runtime <-> AI Providers
- **Gemini**: Outbound HTTPS (`generativelanguage.googleapis.com`) using official `google-genai` client wrapped in `GeminiProviderAdapter`.
- **Ollama**: Loopback HTTP (`http://127.0.0.1:11434/api/chat`, `/api/tags`, `/api/ps`) wrapped in `OllamaProviderAdapter` behind an `asyncio.Semaphore(OLLAMA_MAX_CONCURRENT_REQUESTS)`.
