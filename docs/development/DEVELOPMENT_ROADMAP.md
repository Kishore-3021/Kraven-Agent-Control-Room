# Prioritized Development Roadmap & Implementation Plan

All development proceeds strictly in sequential phases (**Phase 0 through Phase 12**). Each phase has explicit tasks, upstream dependencies, concrete outputs, verifiable acceptance criteria, and risk mitigations.

---

## Phase 0 — Repository Inspection & Architecture
- **Dependencies**: None.
- **Tasks**:
  - Audit existing workspace contents and verify Windows host toolchains (`git`, `cargo`, `python`/`uv`, `node`/`npm.cmd`, `ollama`).
  - Initialize Git repository (`main` branch), `.gitignore`, and `.env.example`.
  - Establish system architecture, hardware constraints (RTX 5060 8 GB VRAM, 16 GB RAM), and containment model.
- **Expected Outputs**: Initialized Git repo, `.gitignore`, `.env.example`, verified environment baseline.
- **Acceptance Criteria**: Zero secret files tracked; all local CLI tool quirks (e.g., PowerShell `npm.cmd`, workspace path space handling, installed Ollama models) documented and accounted for.
- **Risks & Mitigations**: *Risk*: Spaces in `x:\Multi agents` breaking unquoted shell scripts. *Mitigation*: Enforce `shell=False` argument arrays and quoted PowerShell `$PSScriptRoot` variables everywhere.

## Phase 1 — Documentation & Architectural Contracts
- **Dependencies**: Phase 0.
- **Tasks**:
  - Author all 27 required architecture, API, WebSocket, database, memory, agent, provider, security, testing, and operations specifications.
  - Write ADRs (`ADR-001` through `ADR-006`) covering core irreversible/structural choices.
  - Define machine-readable OpenAPI 3.1 specs and JSON Schemas + validated example payloads under `packages/contracts/`.
- **Expected Outputs**: Complete `docs/` tree, `packages/contracts/`, `README.md`, `PROGRESS.md`.
- **Acceptance Criteria**: Zero placeholder sections; internal consistency across table names, REST routes, event types, status enums, and schemas; zero empty directories.
- **Risks & Mitigations**: *Risk*: Spec drift during coding. *Mitigation*: Update contracts and `PROGRESS.md` synchronously in every phase gate.

## Phase 2 — Monorepo Foundation & Development Environment
- **Dependencies**: Phase 1 architectural review checkpoint.
- **Tasks**:
  - Scaffold `services/control-plane` (Cargo crate, workspace dependencies, config loader, structured tracing).
  - Scaffold `services/agent-runtime` (`pyproject.toml` via `uv`, FastAPI skeleton, Pydantic settings, pytest harness).
  - Scaffold `apps/control-room` (Vite + React + TypeScript + Tailwind graphite theme tokens + Vitest setup).
  - Create `infra/scripts/` PowerShell developer scripts (`setup.ps1`, `check.ps1`, `dev.ps1`) compatible with Windows PowerShell 5.1.
- **Expected Outputs**: Independently buildable/runnable skeletons for all three tiers + PowerShell automation scripts.
- **Acceptance Criteria**: `cargo check`, `uv run pytest`, and `npm.cmd run build` + `npm.cmd run typecheck` all succeed independently with zero errors.
- **Risks & Mitigations**: *Risk*: Native Rust SQLite build dependencies on Windows. *Mitigation*: Use `sqlx` with `sqlite` bundled libsqlite3 feature so no external Cite/vcpkg installation is required.

## Phase 3 — Rust Control Plane & Database
- **Dependencies**: Phase 2.
- **Tasks**:
  - Implement SQLite WAL connection pool and numbered SQLx migrations for all 12 normalized tables + seed agents/configs.
  - Build separated domain modules (`agents`, `tasks`, `events`, `approvals`, `models`, `memory`, `settings`, `security`) and repositories.
  - Expose `/api/v1/*` REST endpoints, `/api/v1/ws` WebSocket broadcaster with `?after_seq` replay, and `/internal/v1/*` token-authenticated callbacks.
- **Expected Outputs**: Functioning `control-plane` binary, SQL migrations, unit & API integration tests.
- **Acceptance Criteria**: `cargo clippy -- -D warnings` and `cargo test` pass; migrations run cleanly; REST + WebSocket replay verified by integration tests.
- **Risks & Mitigations**: *Risk*: SQLite `SQLITE_BUSY` under concurrent WS + callback writes. *Mitigation*: Enable `WAL` mode, `busy_timeout = 5000`, and short `BEGIN IMMEDIATE` write transactions.

## Phase 4 — React Dashboard & Real Backend Connectivity
- **Dependencies**: Phase 3.
- **Tasks**:
  - Implement the dark graphite application shell and all 9 navigation views (`Overview`, `Agents`, `Tasks`, `Activity`, `Models`, `Memory`, `Analytics` empty-state-ready, `Approvals`, `Settings`).
  - Wire typed REST client and `useEventStream` WebSocket hook with automatic reconnection and `after_seq` gapless synchronization.
  - Build task submission drawer, live activity filterable timeline, agent inspector, and approval decision controls against real Rust endpoints.
- **Expected Outputs**: Live `apps/control-room` connected to `services/control-plane` with zero mocked/fake UI state.
- **Acceptance Criteria**: TypeScript check, ESLint, and Vitest component/store tests pass; UI reflects live backend health, task creation, and real-time WebSocket events.
- **Risks & Mitigations**: *Risk*: UI stuttering during rapid tool/event bursts. *Mitigation*: Batch high-frequency WebSocket store updates inside `requestAnimationFrame` / bounded timeline windowing.

## Phase 5 — Gemini & Ollama Provider Integrations
- **Dependencies**: Phase 2, Phase 3.
- **Tasks**:
  - Implement `LLMProvider` protocol, `GeminiProviderAdapter` (`google-genai`), and `OllamaProviderAdapter` (`httpx` + single-concurrency 8GB VRAM semaphore + `/api/tags` & `/api/ps` discovery).
  - Implement Rust `ModelRouter` enforcing privacy classification (`restricted_local`), complexity defaults, user overrides, health checks, timeouts, retries, and transparent cost estimation.
  - Wire `/api/v1/models/*` and `/internal/v1/providers/health` end-to-end to the **Models** dashboard view.
- **Expected Outputs**: Working Gemini and Ollama adapters, routing engine, live local model discovery in UI, adapter unit tests.
- **Acceptance Criteria**: Local Ollama models (`qwen2.5-coder:7b`, `qwen3.5:4b`, etc.) appear dynamically in UI; missing `GEMINI_API_KEY` reports `unconfigured` gracefully; `restricted_local` cloud block verified by tests.
- **Risks & Mitigations**: *Risk*: Local quantized models wrapping JSON in markdown fences. *Mitigation*: Deterministic JSON extractor + Pydantic validation + 1 bounded repair retry.

## Phase 6 — Python Agent Runtime & Communication Protocol
- **Dependencies**: Phase 3, Phase 5.
- **Tasks**:
  - Implement `ExecutionManager`, async attempt lifecycle, heartbeat loop, cancellation propagation, and ordered event emitter to Rust `/internal/v1/events`.
  - Implement `WorkspacePathGuard`, isolated Git worktree manager in Rust (`git worktree add/remove`), allowlisted tool registry (`shell=False`), and `Win32JobObject` process-tree containment in Python.
- **Expected Outputs**: Authenticated bidirectional Rust <-> Python execution pipeline + hardened Windows workspace tools.
- **Acceptance Criteria**: Sandbox traversal & Win32 Job Object process-tree kill tests pass; end-to-end task dispatch, telemetry streaming, and cancellation verified across Rust and Python.
- **Risks & Mitigations**: *Risk*: Windows file-handle locks preventing immediate worktree deletion after process exit. *Mitigation*: Ensure Win32 Job Object closes and processes exit before `git worktree remove --force` with bounded retry.

## Phase 7 — Functional BUILDER Agent
- **Dependencies**: Phase 6.
- **Tasks**:
  - Implement `BuilderAgent` bounded multi-turn loop (inspect -> plan -> edit -> run tests -> emit `BuilderExecutionReport`).
  - Implement server-side cross-check verifying reported test execution against actual `tool_executions` records and capturing unified Git diff artifacts.
- **Expected Outputs**: Working `BUILDER` agent producing real code changes, diffs, and test execution reports in isolated worktrees.
- **Acceptance Criteria**: Given a concrete coding task, `BUILDER` modifies files in an isolated worktree, runs tests, records artifacts, and surfaces diffs & test logs in the **Tasks** and **Agents** UI views.
- **Risks & Mitigations**: *Risk*: Agent burning all turns reading files without editing. *Mitigation*: Turn-budget awareness injected into each turn prompt (`Turn X of Y`) + finalization reserve turn.

## Phase 8 — Functional REVIEWER Agent
- **Dependencies**: Phase 7.
- **Tasks**:
  - Implement `ReviewerAgent` with read-only + `run_tests` tool profile, authoritative diff inspection, severity classification (`critical`, `major`, `minor`, `suggestion`), and per-criterion verification evidence.
  - Enforce deterministic Rust validation ensuring `REVIEWER` cannot self-approve or pass outputs with open `critical`/`major` defects.
- **Expected Outputs**: Independent `REVIEWER` execution pipeline and structured findings UI renderer.
- **Acceptance Criteria**: `REVIEWER` detects planted defects in test workspaces with file/line evidence and recommended corrections; filesystem write attempts by `REVIEWER` fail closed.
- **Risks & Mitigations**: *Risk*: Reviewer rubber-stamping Builder output. *Mitigation*: Adversarial system prompt requiring independent verification command execution and explicit evidence citation per acceptance criterion.

## Phase 9 — Agent Collaboration & Bounded Revision Loop
- **Dependencies**: Phase 7, Phase 8.
- **Tasks**:
  - Wire complete Rust orchestration loop: `BUILDER (rev 0) -> REVIEWER (rev 0) -> agent_messages handoff -> BUILDER (rev 1..max_revisions) -> REVIEWER verification -> terminal outcome`.
  - Surface inter-agent communications and revision diffs side-by-side in the dashboard.
- **Expected Outputs**: Full bounded multi-agent revision lifecycle.
- **Acceptance Criteria**: Automated integration test demonstrates defect discovery on Rev 0, targeted fix by Builder on Rev 1, verification PASS by Reviewer on Rev 1, and hard termination when `max_revisions` is exceeded.
- **Risks & Mitigations**: *Risk*: Growing prompt context across revisions overflowing 16K local context. *Mitigation*: Pass structured finding records + current git diff rather than full raw multi-attempt chat transcripts.

## Phase 10 — Persistent Memory & Artifact Management
- **Dependencies**: Phase 9.
- **Tasks**:
  - Wire `project_shared` and `agent_private` memory retrieval into attempt dispatches, candidate lesson proposals (`approved=0`), operator approval/deletion in **Memory** view, and TTL expiration cleanup.
  - Complete artifact browser (syntax-highlighted unified diffs, file snapshots, downloadable JSON/test reports, SHA-256 integrity).
- **Expected Outputs**: Full Memory management UI/backend and comprehensive Artifact inspector.
- **Acceptance Criteria**: Private memories remain isolated per role; candidate shared lessons require operator promotion before cross-agent injection; memory deletion immediately removes future retrieval.
- **Risks & Mitigations**: *Risk*: Stale or noisy memories degrading prompt quality. *Mitigation*: Strict 2,000-token retrieval cap + operator approval gate for shared lessons.

## Phase 11 — Observability, Approvals & Security Hardening
- **Dependencies**: Phase 9, Phase 10.
- **Tasks**:
  - Complete end-to-end human approval suspension/resumption (`delete_files`, `execute_restricted_command`, `merge_worktree`), risk badges, SHA-256 single-use action binding, and expiration handling.
  - Complete real **Analytics** Recharts dashboards backed by operational `model_requests`, `tasks`, and `task_attempts` history.
  - Execute full 8-scenario system resilience & security verification matrix.
- **Expected Outputs**: Hardened Approval Center, operational Analytics view, passing E2E resilience & security suite.
- **Acceptance Criteria**: All 17 **Definition of Done** items verified end-to-end with recorded test outputs.
- **Risks & Mitigations**: *Risk*: Orphaned suspended coroutines if approval expires while user is away. *Mitigation*: Approval expiration watchdog wakes coroutine with `APPROVAL_EXPIRED` and transitions task cleanly.

## Phase 12 — Performance Optimization & Controlled Self-Improvement
- **Dependencies**: Phase 11.
- **Tasks**:
  - Implement `evaluations/` benchmark suite measuring Builder/Reviewer latency, token efficiency, and defect catch rate across model configurations without allowing autonomous prompt/permission self-mutation.
  - Optimize SQLite query plans (`EXPLAIN QUERY PLAN`), WebSocket batching, and Ollama warm-cache latency on the target machine.
- **Expected Outputs**: Evaluation CLI/endpoint, workflow comparison metrics, tuned runtime performance profile, final synchronized documentation.
- **Acceptance Criteria**: Evaluation suite runs reproducibly against mocked and local Ollama targets; zero unapproved self-modification paths exist.
- **Risks & Mitigations**: *Risk*: Uncontrolled self-improvement altering agent safety boundaries. *Mitigation*: Evaluations produce read-only comparison reports and operator-reviewable configuration recommendations only.
