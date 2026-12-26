# Hybrid AI Agent Control Room

A locally operated, hybrid cloud/local multi-agent engineering platform combining an authoritative **Rust Control Plane**, a **Python Agent Runtime**, and a real-time **React + TypeScript Operations Dashboard**, backed by **Google Gemini API** and **Ollama**.

> **Current Implementation Status**: **Phases 0 through 12 Complete & Verified** — Rust Control Plane (`services/control-plane`), Python Agent Runtime (`services/agent-runtime`), React Control Room (`apps/control-room`), cross-service contracts (`packages/contracts`), Windows PowerShell automation (`infra/scripts`), and multi-process end-to-end verification (`tests/e2e`) are all implemented and passing quality gates. See [`PROGRESS.md`](./PROGRESS.md) for the full verification ledger.

---

## Architectural Summary

```text
USER
  │
  ▼ (HTTP REST + WebSocket /api/v1/ws)
REACT CONTROL ROOM (apps/control-room — Port 5173)
  │
  ▼
RUST CONTROL PLANE (services/control-plane — Port 8080)
  ├── Task Lifecycle & Bounded Revision State Machine
  ├── Agent Registry & Capability Enforcement
  ├── Privacy-Aware Model Routing Policy & VRAM Gate
  ├── Human-in-the-Loop Approval Manager
  ├── Append-Only Event Ledger & WebSocket Broadcaster
  └── SQLite State Store (WAL mode, normalized 12-table schema)
  │
  ▼ (Authenticated Internal HTTP /internal/v1/* via X-Internal-Token)
PYTHON AGENT RUNTIME (services/agent-runtime — Port 8090)
  ├── BUILDER Agent (Software Development & Isolated Git Worktree Execution)
  ├── REVIEWER Agent (Independent Evidence-Backed Code Review & QA)
  ├── Contained Windows Tool Registry (Allowlisted Executables + Win32 Job Objects)
  ├── Controlled Project & Private Agent Memory Adapters
  └── Provider-Independent LLM Adapters (Gemini Cloud API + Local Ollama HTTP)
```

### Design Invariants

1. **Single Authoritative State Owner**: Rust (`services/control-plane`) is the sole owner of SQLite persistence, task lifecycle transitions, permissions, approvals, and revision limits.
2. **Stateless Execution Plane**: Python (`services/agent-runtime`) executes discrete, bounded agent attempts dispatched by Rust and reports structured telemetry callbacks to Rust.
3. **Zero Frontend State Invention**: React (`apps/control-room`) renders persisted state and live WebSocket events emitted by Rust without fabricating statuses, logs, or synthetic metrics.
4. **Hard Privacy Gate**: Tasks classified as `restricted_local` are strictly pinned to local Ollama execution; cloud fallback to Gemini is cryptographically/logically refused even if local inference fails.
5. **Bounded Collaboration**: Builder and Reviewer collaborate exclusively through structured handoffs coordinated by Rust, capped by `max_revisions` and `max_turns`.
6. **Hardware-Conscious Local Inference**: Tuned for an **ASUS TUF F16 (Intel Core i7 14th Gen, RTX 5060 8GB VRAM, 16GB RAM, Windows)** with single-concurrency local Ollama scheduling (`qwen2.5-coder:7b` / `qwen3.5:4b`).

---

## Verified Local Environment Baseline

| Component | Detected Version / Status | Notes |
| :--- | :--- | :--- |
| OS | Windows 10.0.26300 | PowerShell 5.1 (`RemoteSigned`/`Restricted` blocks `.ps1` shims; scripts use `npm.cmd`) |
| Git | `2.56.1.windows.1` | Supports `git worktree` isolation for workspace containment |
| Rust / Cargo | `1.98.1` | Primary toolchain for `services/control-plane` |
| Python / `uv` | Python `3.13.17` / `uv 0.14.0` | Reproducible dependency & virtualenv manager for `services/agent-runtime` |
| Node.js / npm | Node `v26.13.1` / `npm 12.2.3` | Invoke via `npm.cmd` under PowerShell 5.1 |
| Ollama | `0.40.21` | Local models available: `qwen2.5-coder:7b`, `qwen3.5:4b`, `qwen3.5:9b`, `qwen3.5:2b`, `gemma3:latest`, `qwen3:8b` |
| Docker | Not installed | Native Windows execution is the primary supported path |

---

## Documentation Index

### Product & System Architecture
- [`PRODUCT_BRIEF.md`](./docs/architecture/PRODUCT_BRIEF.md) — Product scope, operator workflows, non-goals, and target hardware constraints.
- [`SYSTEM_ARCHITECTURE.md`](./docs/architecture/SYSTEM_ARCHITECTURE.md) — End-to-end topology, failure domains, and component invariants.
- [`REPOSITORY_STRUCTURE.md`](./docs/architecture/REPOSITORY_STRUCTURE.md) — Monorepo layout and phase-gated directory creation policy.
- [`DATA_FLOW.md`](./docs/architecture/DATA_FLOW.md) — Request lifecycles, event streaming, reconnect replay, and approval flows.
- [`SERVICE_BOUNDARIES.md`](./docs/architecture/SERVICE_BOUNDARIES.md) — Explicit ownership matrix across React, Rust, and Python.
- [`RUST_CONTROL_PLANE.md`](./docs/architecture/RUST_CONTROL_PLANE.md) — Internal crate layout, Axum layers, SQLx pool, and state machine design.
- [`PYTHON_AGENT_RUNTIME.md`](./docs/architecture/PYTHON_AGENT_RUNTIME.md) — FastAPI internal worker, bounded tool loop, and telemetry emitter.
- [`FRONTEND.md`](./docs/architecture/FRONTEND.md) — Dark graphite visual system, 9 primary views, state synchronization, and UI principles.

### Contracts, API & Database
- [`packages/contracts/README.md`](./packages/contracts/README.md) — Canonical OpenAPI 3.1 specs, JSON Schemas, and payload examples.
- [`API_SPECIFICATION.md`](./docs/api/API_SPECIFICATION.md) — Public REST endpoints (`/api/v1/*`) and internal RPC endpoints (`/internal/v1/*`).
- [`WEBSOCKET_EVENTS.md`](./docs/api/WEBSOCKET_EVENTS.md) — Real-time event envelope, sequence replay, heartbeat, and event taxonomy.
- [`DATABASE_SCHEMA.md`](./docs/database/DATABASE_SCHEMA.md) — Normalized 12-table SQLite WAL schema, indexes, and migration rules.
- [`MEMORY_DESIGN.md`](./docs/database/MEMORY_DESIGN.md) — Shared project memory vs. private agent memory, access control, and retention.

### Agents & AI Providers
- [`AGENT_PROTOCOL.md`](./docs/agents/AGENT_PROTOCOL.md) — Bounded Builder–Reviewer collaboration protocol and loop termination rules.
- [`BUILDER.md`](./docs/agents/BUILDER.md) — Builder agent capabilities, acceptance-criteria discipline, and output schema.
- [`REVIEWER.md`](./docs/agents/REVIEWER.md) — Independent Reviewer severity rubric, evidence rules, and non-self-approval constraint.
- [`MODEL_ROUTING.md`](./docs/agents/MODEL_ROUTING.md) — Routing policy dimensions, privacy classification, budgets, and fallback rules.
- [`GEMINI_PROVIDER.md`](./docs/agents/GEMINI_PROVIDER.md) — Google Gemini adapter specification, usage accounting, and retry semantics.
- [`OLLAMA_PROVIDER.md`](./docs/agents/OLLAMA_PROVIDER.md) — Local Ollama adapter specification, 8GB VRAM scheduling, and model discovery.

### Security, Quality & Operations
- [`SECURITY.md`](./docs/security/SECURITY.md) — Threat model, Windows Job Object + path canonicalization sandbox, and secret isolation.
- [`PERMISSIONS.md`](./docs/security/PERMISSIONS.md) — Role-based agent tool matrix and human-in-the-loop approval triggers.
- [`TESTING_STRATEGY.md`](./docs/testing/TESTING_STRATEGY.md) — Unit, contract, integration, and E2E quality gates using deterministic mocks.
- [`DEVELOPMENT_ROADMAP.md`](./docs/development/DEVELOPMENT_ROADMAP.md) — Prioritized 12-phase engineering plan, dependencies, acceptance criteria, and risks.
- [`DEPLOYMENT.md`](./docs/operations/DEPLOYMENT.md) — Local Windows setup, database migrations, and independent service startup.
- [`TROUBLESHOOTING.md`](./docs/operations/TROUBLESHOOTING.md) — Diagnostics for PowerShell policies, ports, SQLite locks, and Ollama VRAM pressure.
- [`KNOWN_LIMITATIONS.md`](./docs/operations/KNOWN_LIMITATIONS.md) — Honest engineering boundaries of SQLite single-writer and Windows user-mode containment.
- [`PROGRESS.md`](./PROGRESS.md) — Phase-by-phase implementation log, verified checks, and open technical debt.

### Architectural Decision Records (ADRs)
- [`ADR-001`](./docs/decisions/ADR-001-authoritative-rust-control-plane-and-python-runtime-split.md) — Authoritative Rust Control Plane and Stateless Python Runtime Split
- [`ADR-002`](./docs/decisions/ADR-002-sqlite-wal-state-store-and-event-ledger.md) — SQLite WAL State Store and Monotonic Event Ledger
- [`ADR-003`](./docs/decisions/ADR-003-internal-authenticated-ipc-and-event-callback-protocol.md) — Loopback Authenticated HTTP IPC and Event Callback Protocol
- [`ADR-004`](./docs/decisions/ADR-004-bounded-builder-reviewer-collaboration-state-machine.md) — Bounded Builder–Reviewer Collaboration State Machine
- [`ADR-005`](./docs/decisions/ADR-005-privacy-aware-model-routing-and-vram-concurrency-policy.md) — Privacy-Aware Model Routing and 8GB VRAM Concurrency Policy
- [`ADR-006`](./docs/decisions/ADR-006-windows-workspace-isolation-and-execution-containment.md) — Windows Git Worktree Isolation and Win32 Job Object Containment
