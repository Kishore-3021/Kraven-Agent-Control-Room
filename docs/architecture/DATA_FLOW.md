# Data Flow

## 1. End-to-End Task Execution Flow

```mermaid
sequenceDiagram
    autonumber
    actor Op as Operator (UI)
    participant CP as Rust Control Plane
    participant DB as SQLite (WAL)
    participant RT as Python Agent Runtime
    participant LLM as Gemini / Ollama

    Op->>CP: POST /api/v1/tasks (title, criteria, privacy, workspace)
    CP->>DB: INSERT task (status='queued') + event('task.created')
    CP-->>Op: 201 Created + WS broadcast('task.created')

    Note over CP: Scheduler picks queued task
    CP->>CP: Create isolated Git worktree & resolve Model Routing Policy
    CP->>DB: UPDATE task='building', INSERT task_attempt(phase='build', rev=0)
    CP-->>Op: WS broadcast('task.state_changed', 'agent.activated')

    CP->>RT: POST /internal/v1/executions (attempt_id, role='BUILDER', model, tools)
    RT-->>CP: 202 Accepted

    loop Bounded Agent Turns (<= max_turns)
        RT->>CP: POST /internal/v1/events ('model.requested')
        RT->>LLM: Generate structured tool action / plan
        LLM-->>RT: Response + usage stats
        RT->>CP: POST /internal/v1/events ('model.completed', tokens, latency_ms)
        RT->>RT: Execute allowlisted tool inside worktree + Win32 Job Object
        RT->>CP: POST /internal/v1/events ('tool.called' / 'tool.completed')
        CP->>DB: Persist events, model_requests, tool_executions
        CP-->>Op: WS broadcast live telemetry
    end

    RT->>CP: POST /internal/v1/executions/{attempt_id}/complete (BuilderReport + Diff)
    CP->>DB: Persist artifacts, UPDATE task='reviewing', INSERT task_attempt(phase='review')
    CP-->>Op: WS broadcast('artifact.created', 'task.state_changed')

    CP->>RT: POST /internal/v1/executions (attempt_id, role='REVIEWER', read-only tools)
    RT->>LLM: Critique diff, run verification tests, check acceptance criteria
    RT->>CP: POST /internal/v1/executions/{attempt_id}/complete (ReviewerReport)

    alt Critical/Major Findings AND rev < max_revisions
        CP->>DB: INSERT agent_message(Reviewer -> Builder), UPDATE task='building' (rev+1)
        CP-->>Op: WS broadcast('agent.message_sent', 'task.revision_scheduled')
        CP->>RT: Dispatch revised BUILDER attempt with findings
    else Verdict == PASS
        CP->>DB: UPDATE task='awaiting_approval' (if merge approval enabled) or 'completed'
        CP-->>Op: WS broadcast('task.completed' / 'approval.requested')
    else rev >= max_revisions with unresolved Critical/Major defects
        CP->>DB: UPDATE task='failed' (reason='MAX_REVISIONS_EXCEEDED')
        CP-->>Op: WS broadcast('task.failed')
    end
```

## 2. Human-in-the-Loop Approval Flow

1. During an active `task_attempt`, if an agent requests a gated operation (e.g., running an approval-gated command, deleting tracked files, or merging a validated worktree back to the target branch), Python pauses the attempt coroutine on an `asyncio.Event` and posts `POST /internal/v1/approvals` to Rust.
2. Rust inserts an `approvals` record (`status = 'pending'`), transitions the task to `awaiting_approval` and agent to `waiting_approval`, commits an `approval.requested` event, and broadcasts it over WebSocket.
3. The Operator inspects the requested action, reason, risk level, and proposed diff in the **Approval Center** and invokes `POST /api/v1/approvals/{approval_id}/decide` (`decision: "approved" | "rejected"`, `reviewer_note`).
4. Rust atomically records the decision in SQLite, emits `approval.decided`, and notifies Python via `POST /internal/v1/executions/{attempt_id}/approval-decision`.
5. Python unblocks the waiting attempt: on `approved`, executes the gated action once with exact hashed arguments; on `rejected`, returns a structured `ToolPermissionDenied` observation to the agent or halts the task cleanly.

## 3. Cancellation & Emergency Stop Flow

1. Operator clicks **Cancel Task** (`POST /api/v1/tasks/{task_id}/cancel`) or **Emergency Stop All** (`POST /api/v1/system/emergency-stop`).
2. Rust immediately marks the task `cancelling` -> `cancelled` in SQLite (authoritative guard preventing further transitions or revision loops) and calls `POST /internal/v1/executions/{attempt_id}/cancel` on Python.
3. Python cancels the active `asyncio.Task`, aborts any pending HTTP stream to Gemini/Ollama, and closes active Win32 Job Object handles (`CloseHandle`), terminating all child tool subprocesses instantly.
4. Isolated worktree state is preserved in a frozen state so the operator can inspect partial diffs or trigger a one-click Git worktree purge.

## 4. WebSocket State Synchronization & Gapless Replay

- Every persisted event in SQLite receives a strictly monotonic integer primary key `seq` (`1, 2, 3, ...`) alongside its UUID `event_id`.
- On initial load, the React app fetches REST snapshots (`/api/v1/overview`, `/api/v1/tasks`, `/api/v1/agents`) which include `latest_event_seq`.
- The WebSocket client connects to `ws://127.0.0.1:8080/api/v1/ws?after_seq=<latest_event_seq>`.
- Rust first queries `SELECT * FROM events WHERE seq > ? ORDER BY seq ASC LIMIT 500` to replay any events committed during page hydration or transient network drop, then attaches the socket to the live `tokio::sync::broadcast` channel, dropping any duplicate `seq <= last_sent_seq`.
