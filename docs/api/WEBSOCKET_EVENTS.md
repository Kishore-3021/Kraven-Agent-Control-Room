# WebSocket Events Specification

Canonical JSON Schema: [`packages/contracts/json-schema/event-envelope.schema.json`](../../packages/contracts/json-schema/event-envelope.schema.json).

## 1. Connection & Gapless Replay Protocol

- **Endpoint**: `ws://127.0.0.1:8080/api/v1/ws?after_seq=<last_seen_seq>`
- **Initial Handshake**:
  1. Upon upgrade, Rust sends a `stream.hello` frame carrying `server_time` and `current_max_seq`.
  2. If `after_seq` was supplied, Rust replays committed events where `seq > after_seq` in ascending `seq` order (`replayed: true`).
  3. If the gap exceeds 1,000 events, Rust emits `stream.resync_required` so the client performs a clean REST snapshot refresh before resuming live streaming.
  4. Rust transitions the connection to live broadcast delivery (`replayed: false`).
- **Keepalive**: Server sends WebSocket Ping every `20s` and application-level `stream.heartbeat` every `30s`. Client reconnects automatically with jittered backoff (`250ms -> 500ms -> 1s -> 2s -> 5s max`) passing its highest processed `seq`.

## 2. Canonical Event Envelope

Every domain event persisted in SQLite `events` and broadcast over WebSocket conforms to:

```json
{
  "seq": 142,
  "event_id": "evt_019401b4-8c10-7a11-b234-998877665544",
  "timestamp": "2026-12-26T04:05:12.418Z",
  "event_type": "tool.completed",
  "category": "tool",
  "source": "agent_runtime.builder",
  "correlation_id": "cor_019401a2-3b4c-7d8e-9f01-23456789abcd",
  "task_id": "tsk_019401a2-3b4c-7000-8000-112233445566",
  "attempt_id": "att_019401a5-1111-7222-8333-445566778899",
  "agent_id": "builder",
  "severity": "info",
  "summary": "Executed pytest in isolated worktree (4 passed, 0 failed in 1.18s)",
  "replayed": false,
  "payload": {
    "tool_execution_id": "tlx_019401b4-0001-7000-8000-abcdef012345",
    "tool_name": "run_tests",
    "exit_code": 0,
    "duration_ms": 1180,
    "passed": 4,
    "failed": 0
  }
}
```

## 3. Event Taxonomy

| Category | `event_type` Values | Emitted By | Description |
| :--- | :--- | :--- | :--- |
| `task` | `task.created`, `task.state_changed`, `task.paused`, `task.resumed`, `task.revision_scheduled`, `task.completed`, `task.failed`, `task.cancelled`, `task.timed_out`, `task.rolled_back` | `control_plane` | Authoritative lifecycle changes |
| `agent` | `agent.activated`, `agent.operation_updated`, `agent.idle`, `agent.waiting_approval`, `agent.error` | `control_plane` / `agent_runtime` | Live agent status & concise decision summaries |
| `model` | `model.routed`, `model.requested`, `model.completed`, `model.fallback_triggered`, `model.failed` | `control_plane` / `agent_runtime` | Routing choice, provider latency, token counts, estimated cost |
| `tool` | `tool.called`, `tool.completed`, `tool.blocked`, `tool.timed_out` | `agent_runtime` | Contained tool arguments (redacted), duration, exit status |
| `message` | `agent.message_sent` | `control_plane` | Structured handoffs (Builder report -> Reviewer; Reviewer findings -> Builder) |
| `artifact` | `artifact.created` | `control_plane` | Unified diffs, file snapshots, implementation & review reports |
| `test` | `test.executed` | `agent_runtime` | Structured test suite execution summary (command, pass/fail counts, log artifact link) |
| `approval` | `approval.requested`, `approval.decided`, `approval.expired` | `control_plane` | Human-in-the-loop gate requests and decisions |
| `memory` | `memory.created`, `memory.updated`, `memory.deleted` | `control_plane` | Shared project or private agent memory mutations |
| `system` | `system.health_updated`, `system.emergency_stop`, `security.policy_blocked` | `control_plane` | Provider health transitions, privacy/sandbox blocks, emergency stop |
