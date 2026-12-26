# System Architecture

## 1. High-Level Topology

The platform is partitioned into three strictly separated runtime tiers communicating over explicit, versioned contracts on loopback (`127.0.0.1`):

```mermaid
flowchart TD
    User["Operator (Browser)"]
    UI["React Control Room (Vite + TS)\n127.0.0.1:5173"]
    
    subgraph ControlPlane["Rust Control Plane (Axum + Tokio + SQLx)\n127.0.0.1:8080"]
        API["Public REST & WS Layer (/api/v1)"]
        InternalAPI["Internal Callback Layer (/internal/v1)"]
        Orch["Task Orchestrator & State Machine"]
        Router["Model Routing Policy & VRAM Gate"]
        Perms["Permission & Approval Manager"]
        Events["Event Ledger & WS Broadcaster"]
        DB[("SQLite WAL Database\n12 Normalized Tables")]
    end

    subgraph Runtime["Python Agent Runtime (FastAPI + AsyncIO)\n127.0.0.1:8090"]
        Exec["Attempt Execution Coordinator"]
        Builder["BUILDER Agent"]
        Reviewer["REVIEWER Agent"]
        Tools["Contained Tool Registry\n(Win32 Job Object + Path Guard)"]
        MemAdapter["Memory Context Adapter"]
        Gemini["Gemini Provider Adapter"]
        Ollama["Ollama Provider Adapter"]
    end

    Worktree[("Isolated Git Worktrees\ndata/workspaces/<task_id>")]
    GeminiCloud["Google Gemini API\n(HTTPS)"]
    OllamaDaemon["Local Ollama Server\n127.0.0.1:11434"]

    User <-->|"HTTP / WebSocket"| UI
    UI <-->|"REST /api/v1/* + WS /api/v1/ws"| API
    API --> Orch
    API --> Perms
    API --> Router
    Orch <--> DB
    Perms <--> DB
    Events <--> DB
    Events -->|"Live Broadcast"| API
    Orch -->|"Authenticated Dispatch\nX-Internal-Token"| Exec
    Exec -->|"Structured Events & Reports\nX-Internal-Token"| InternalAPI
    InternalAPI --> Orch
    InternalAPI --> Events
    Exec --> Builder
    Exec --> Reviewer
    Builder --> Tools
    Reviewer --> Tools
    Tools --> Worktree
    Builder --> Gemini
    Builder --> Ollama
    Reviewer --> Gemini
    Reviewer --> Ollama
    Gemini --> GeminiCloud
    Ollama --> OllamaDaemon
```

## 2. Core Architectural Principles

### 2.1 Single Source of Truth
- **Rust owns state**: Every task status transition, revision counter, approval decision, memory entry, usage record, and audit event is committed to SQLite by the Rust Control Plane.
- **Python owns execution**: The Python Agent Runtime holds only ephemeral, in-flight attempt state (active `asyncio.Task` cancellation handles, open HTTP client sessions, and Active Win32 Job Object handles). If Python restarts, Rust detects orphaned attempts via heartbeat/timeout and transitions or recovers them cleanly.
- **React reflects state**: The React frontend hydrates initial state via REST (`/api/v1/*`) and applies incremental ordered mutations from `/api/v1/ws` using monotonic event sequence IDs (`seq`).

### 2.2 Separation of HTTP Transport from Domain Logic
Inside `services/control-plane`, Axum handlers in `src/api/` perform strictly request deserialization, validation, calling domain services (`tasks`, `orchestration`, `agents`, `models`, `approvals`, `events`), and mapping typed domain errors (`ControlPlaneError`) into RFC 7807-style JSON error envelopes. No SQL queries or orchestration loops reside inside HTTP route handlers.

### 2.3 Provider Independence
Agents never import `google.genai` or Ollama HTTP payloads directly. Agents program against an abstract `LLMProvider` protocol (`generate_structured`, `generate_with_tools`, `health_check`) taking canonical `ModelRequest` structures and returning normalized `ModelResponse` envelopes with token usage, latency, finish reason, and structured tool calls.

### 2.4 Failure Domains & Isolation

| Failure Scenario | System Response |
| :--- | :--- |
| **Python Agent Runtime offline / crash** | Rust health monitor marks runtime degraded; in-flight `task_attempts` fail cleanly on heartbeat/dispatch timeout; operator sees exact error event in Activity & Overview without crashing Control Plane or UI. |
| **Ollama daemon stopped or model missing** | Provider health check reports `offline` or `model_not_found`; tasks routed to Ollama fail fast or route to Gemini **only** if `fallback_allowed == true` and `privacy_level != restricted_local`. |
| **Gemini API timeout / 429 quota / missing key** | Bounded exponential retry (max 2 retries for transient 429/503); clear `PROVIDER_QUOTA_EXCEEDED` or `PROVIDER_AUTH_MISSING` event recorded; eligible non-private tasks can fall back to local Ollama if policy permits. |
| **WebSocket disconnect in browser** | Frontend reconnects with exponential backoff passing `?after_seq=<last_seen_seq>`; Rust replays missed events from the `events` table before resuming live broadcast. |
| **Runaway tool subprocess (e.g., hanging test)** | Python enforces per-tool wall-clock timeout and closes the Win32 Job Object handle, terminating the entire process tree immediately. |

## 3. Extensibility Model for Additional Agents

Adding a third or fourth agent (e.g., `SECURITY_AUDITOR` or `DOCS_WRITER`) requires zero database schema changes:
1. Insert agent definition into `agents` table (via seed migration or registration API) with `agent_id`, `role`, `allowed_tools`, and `default_routing_profile`.
2. Implement an `AgentRunner` subclass under `services/agent-runtime/app/agents/<role>/` conforming to the `BaseAgent` execution contract.
3. Add a stage rule in Rust's `WorkflowPolicy` specifying where the new role participates in the task pipeline.
