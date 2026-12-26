# ADR-003: Loopback Authenticated HTTP IPC and Event Callback Protocol

- **Status**: Accepted
- **Date**: 2026-12-26

## Context
Rust (`127.0.0.1:8080`) and Python (`127.0.0.1:8090`) run as independent OS processes on Windows so each tier can be developed, tested, restarted, and debugged independently. Agent attempts can run for 10–300 seconds and pause indefinitely awaiting human approval.

## Problem
Synchronous request-response RPC over a single HTTP call for an entire agent run ties up sockets, obscures intermediate tool/model events until completion, and complicates mid-run human approvals and cancellations.

## Alternatives Considered
1. **Long-lived blocking HTTP POST from Rust to Python**: Simple, but intermediate observability events are delayed, timeouts become brittle during human approval waits, and dropped connections lose terminal reports.
2. **gRPC bidirectional streaming**: Strong typing, but adds `protoc` codegen build friction across Windows Rust + Python environments without meaningful throughput benefit for local control messages.
3. **Asynchronous Authenticated HTTP Dispatch + Incremental Callback Pattern (Selected)**: Rust dispatches `POST /internal/v1/executions` (`202 Accepted`); Python pushes incremental events (`POST /internal/v1/events`), approval requests (`POST /internal/v1/approvals`), and terminal reports (`POST /internal/v1/executions/{id}/complete`) back to Rust, authenticated via constant-time `X-Internal-Token`.

## Decision
Adopt **Alternative 3**:
- Bind both services strictly to `127.0.0.1`.
- Authenticate all `/internal/v1/*` calls in both directions with `X-Internal-Token` loaded from `.env`.
- Include `correlation_id`, `attempt_id`, and `event_id` idempotency keys on all callbacks, plus a periodic runtime heartbeat so Rust's watchdog detects crashed workers deterministically.

## Trade-offs
- **Pros**: Native FastAPI + Axum JSON tooling; real-time event streaming to UI as each tool/LLM call happens; clean pause/resume across human approval waits of arbitrary duration; zero `protoc` dependency.
- **Cons**: Requires two-way HTTP endpoint wiring and token configuration in `.env`.

## Consequences
- Both OpenAPI contracts (`control-plane.openapi.yaml` and `agent-runtime.openapi.yaml`) document the exact `/internal/v1/*` payloads.
- Missing or mismatched `X-Internal-Token` fails immediately with `401 Unauthorized` and logs a security event.
