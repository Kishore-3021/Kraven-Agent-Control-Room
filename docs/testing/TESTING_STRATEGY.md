# Testing Strategy & Quality Gates

## 1. Guiding Rule

No phase or feature is complete merely because it compiles, lints, or renders in a browser. Automated test suites must verify behavioral acceptance criteria deterministically **without requiring paid cloud API calls or live internet connectivity** during standard CI/local runs.

## 2. Per-Tier Quality Gates

### 2.1 Rust Control Plane (`services/control-plane`)
- **Static Checks**:
  - `cargo fmt --all -- --check`
  - `cargo clippy --all-targets --all-features -- -D warnings`
- **Database Migration Tests**:
  - Apply all SQLx migrations against fresh temporary SQLite databases; verify foreign-key constraints, `CHECK` constraints, WAL pragma activation, and seed rows (`builder`, `reviewer`, default `provider_configs`).
- **Domain Unit Tests**:
  - Bounded state machine transitions (`queued -> building -> reviewing -> revision_requested -> completed/failed`).
  - `max_revisions` termination enforcement and Reviewer verdict consistency override (preventing pass when critical/major defects exist).
  - Privacy-aware routing matrix (proving `restricted_local` never selects or falls back to `gemini`).
  - Constant-time `X-Internal-Token` authentication and duplicate `Idempotency-Key` rejection.
- **API & WebSocket Integration Tests**:
  - Full Axum router against ephemeral SQLite + mock Python runtime wire server (`axum` test server) testing task creation, event persistence, WebSocket `?after_seq` gapless replay, approval gating, and cancellation.

### 2.2 Python Agent Runtime (`services/agent-runtime`)
- **Static Checks**:
  - `uv run ruff check .`
  - `uv run ruff format --check .`
  - `uv run pytest`
- **Provider Adapter Tests (Mocked Transport)**:
  - `GeminiProviderAdapter` tested via deterministic `google-genai` / HTTP transport mocks covering structured JSON generation, tool calls, token accounting, 429 retry, missing key handling, and schema-repair fallback.
  - `OllamaProviderAdapter` tested via `httpx.MockTransport` covering `/api/tags`, `/api/ps`, `/api/chat`, single-concurrency VRAM semaphore serialization, and offline daemon error mapping.
- **Containment & Sandbox Security Tests**:
  - `WorkspacePathGuard` adversarial suite testing `..\` traversal, symlink/junction escape attempts, UNC paths, reserved Windows device names (`CON`, `NUL`), `.git/hooks` write attempts, and `.env` read/write blocks.
  - `Win32JobObject` tests spawning multi-level child Python processes (`parent -> child -> sleep`) and proving immediate tree termination on timeout and explicit cancel, plus secret-stripped child environments.
- **Agent Protocol Tests**:
  - `BUILDER` and `REVIEWER` loops driven by scripted mock `LLMProvider` sequences verifying multi-turn tool calls, test verification cross-checks, approval pause/resume, and structured report validation.

### 2.3 React Control Room (`apps/control-room`)
- **Static Checks**:
  - `npm.cmd run typecheck` (`tsc --noEmit`)
  - `npm.cmd run lint` (ESLint)
- **Component & Interaction Tests (Vitest + React Testing Library)**:
  - Task submission form validation (acceptance criteria, privacy badges).
  - Live WebSocket event stream store reducer (`seq` ordering, deduplication, reconnect replay).
  - Approval Center decision submission (`Approve` / `Reject` with note).
  - Model configuration panel verifying zero secret exposure and explicit `Est.` cost labeling.

## 3. System Integration & End-to-End Scenarios (`tests/integration`, `tests/e2e`)

Eight mandatory system scenarios must pass before Phase 11/12 sign-off:
1. **End-to-End Happy Path + Revision Loop**: Submit task -> Builder creates code & tests in isolated git worktree -> Reviewer flags 1 major defect -> Builder fixes defect on Revision 1 -> Reviewer verifies PASS -> Artifacts & diff persisted and visible via REST/WS.
2. **WebSocket Reconnection & Replay**: Disconnect client mid-task, emit 5 runtime events, reconnect with `?after_seq`, verify exact gapless state catch-up.
3. **Worker Failure Recovery**: Simulate Python runtime crash/timeout mid-attempt; verify Rust watchdog marks attempt failed/timed-out cleanly without wedging future tasks.
4. **Provider Unavailability & Privacy Enforcement**: Simulate local Ollama failure on a `restricted_local` task; verify cloud fallback is blocked (`PRIVACY_POLICY_CLOUD_BLOCKED`). Simulate Gemini 503 on a `public` task with fallback enabled; verify fallback to Ollama succeeds.
5. **Invalid Agent Response Handling**: Feed malformed JSON from mock LLM; verify single repair attempt followed by clean `INVALID_AGENT_RESPONSE` failure event.
6. **Task Cancellation & Emergency Stop**: Cancel an active build mid-tool-call; verify subprocess termination and frozen worktree preservation.
7. **Duplicate Submission Handling**: Submit two `POST /api/v1/tasks` requests with identical `Idempotency-Key`; verify single task creation.
8. **Permission & Approval Enforcement**: verify `REVIEWER` write attempt is blocked and `BUILDER` gated action halts in `awaiting_approval` until human decision.
