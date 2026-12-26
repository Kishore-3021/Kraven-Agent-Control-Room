# Rust Control Plane Architecture

## 1. Purpose

`services/control-plane` is the central nervous system and authoritative state owner of the Hybrid AI Agent Control Room. Written in Rust using **Axum**, **Tokio**, **SQLx (SQLite)**, **Serde**, and **Tracing**, it guarantees memory-safe concurrency, transactional state transitions, deterministic orchestration, and low-overhead real-time event streaming.

## 2. Crate & Module Structure

```text
services/control-plane/src/
├── main.rs                  # Process bootstrap, tracing init, graceful shutdown
├── lib.rs                   # Library target enabling full integration testing
├── config/                  # Env loading, validation, defaults, secret redaction
├── database/                # SQLx SQLite pool (WAL, FK=ON), migrations, tx helpers
├── api/
│   ├── mod.rs               # Router composition, CORS, trace & timeout middleware
│   ├── error.rs             # Typed ApiError -> HTTP status + structured error code
│   ├── ws.rs                # WebSocket upgrade, ?after_seq replay, heartbeat ping
│   ├── public/              # /api/v1/{health,overview,agents,tasks,models,memory,approvals,events,analytics,settings}
│   └── internal/            # /internal/v1/{events,executions,approvals,heartbeat} (X-Internal-Token middleware)
├── agents/                  # Agent registry service, status transitions, detail projection
├── tasks/                   # Task CRUD, duplicate submission guard, Git worktree isolation, artifact storage
├── orchestration/           # Background scheduler loop, Builder->Reviewer state machine, timeout watchdog
├── models/                  # Privacy-aware routing engine, provider health cache, cost/usage aggregation
├── events/                  # Monotonic event writer + tokio::sync::broadcast fan-out
├── approvals/               # Pending approval queue, expiration, human decision authorization
├── security/                # Constant-time internal token guard, workspace path validator, permission matrix
└── monitoring/              # System health aggregator (DB, Python runtime, Gemini, Ollama, host CPU/RAM)
```

## 3. Concurrency & Background Workers

The Rust service runs four lightweight supervised Tokio background loops alongside the Axum HTTP server, coordinated by a root `tokio_util::sync::CancellationToken`:

1. **Orchestration Dispatcher (`250ms` tick + `Notify` wake)**: Picks `queued` or `revision_requested` tasks respecting concurrency rules (at most 1 active local-Ollama task at a time on 8GB VRAM; configurable concurrency for cloud tasks), prepares worktrees, resolves model routing, and dispatches attempts to Python.
2. **Attempt Timeout & Orphan Watchdog (`5s` tick)**: Scans active `task_attempts` exceeding `timeout_seconds` or missing runtime heartbeats, cancels stalled executions, updates SQLite atomically, and emits `task.timed_out` or `runtime.orphan_recovered`.
3. **Provider & Runtime Health Prober (`15s` tick + on-demand)**: Queries Python `/internal/v1/health` and `/internal/v1/providers/health` (Ollama daemon reachability, loaded VRAM models via `/api/ps`, Gemini configuration/connectivity check without incurring paid token generation).
4. **WebSocket Keepalive & Lag Handler**: Sends `20s` ping frames; if a slow browser client lags behind the `broadcast` ring buffer (`RecvError::Lagged`), sends a `stream.resync_required` control frame instructing the client to fetch missed events from `last_seen_seq`.

## 4. Transactional Event Guarantee

Every state change in Rust follows the **Transactional State + Event Pattern**:
Within a single SQLite `BEGIN IMMEDIATE` transaction, domain services:
1. Mutate the domain table (`tasks`, `task_attempts`, `approvals`, etc.).
2. Insert the corresponding immutable record into `events` (returning monotonic `seq`).
3. Commit the transaction.
4. Publish the committed `EventEnvelope` (with its assigned `seq`) to the in-memory `tokio::sync::broadcast` channel.

This guarantees that the WebSocket stream never emits uncommitted phantom events and reconnecting clients always observe an identical history from SQLite.
