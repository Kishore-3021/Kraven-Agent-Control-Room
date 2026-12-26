# ADR-001: Authoritative Rust Control Plane and Stateless Python Runtime Split

- **Status**: Accepted
- **Date**: 2026-12-26

## Context
The Hybrid AI Agent Control Room requires both high-assurance orchestration (deterministic task state machines, transactional persistence, permissions, human approvals, gapless WebSocket fan-out) and rapid AI ecosystem integration (Gemini `google-genai` SDK, structured Pydantic prompting, multi-turn tool execution, evaluation harnesses).

## Problem
Many multi-agent platforms allow Python agent frameworks to manage their own SQLite databases, background loops, and retry state while an API gateway also tracks task state—creating split-brain state bugs, duplicate retries, orphaned background threads, and untraceable autonomy.

## Alternatives Considered
1. **Python-owned orchestration with Rust as a thin reverse proxy**: Fast initial prototyping, but forfeits Rust's type-safe state machine guarantees and allows Python exceptions or blocking code to corrupt authoritative task lifecycles.
2. **All-Rust single binary (no Python runtime)**: Eliminates IPC overhead, but sacrifices first-class Python AI SDK support (`google-genai`, `pydantic` structured outputs, evaluation libraries) and violates the fixed technology architecture.
3. **Authoritative Rust Control Plane + Stateless Python Attempt Executor (Selected)**: Rust exclusively owns SQLite, task scheduling, routing policy, permissions, approvals, and WebSockets; Python executes discrete, bounded `task_attempts` dispatched by Rust and reports telemetry via internal callbacks.

## Decision
Adopt **Alternative 3**:
- `services/control-plane` (Rust) is the sole database reader/writer and sole owner of task lifecycle state.
- `services/agent-runtime` (Python) maintains zero persistent database state and executes one bounded attempt (`build` or `review`) per dispatch from Rust.
- `x:\Multi agents` serves directly as the monorepo root so Git worktrees and build toolchains operate cleanly without a nested wrapper folder.

## Trade-offs
- **Pros**: Eliminates split-brain state; Python process crashes or restarts cannot corrupt task history or bypass `max_revisions` / human approvals; clear test seam between orchestration and LLM execution.
- **Cons**: Requires well-defined HTTP/JSON contracts and authentication (`X-Internal-Token`) across the Rust-Python boundary.

## Consequences
- Every cross-service payload must conform to `packages/contracts/` schemas and carry `correlation_id` and `idempotency_key`.
- Python never opens `data/control_room.db`; all telemetry, artifacts, and candidate memories flow through Rust's `/internal/v1/*` endpoints.
