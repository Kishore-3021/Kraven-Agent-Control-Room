# Repository Structure

## 1. Monorepo Root Decision

The active workspace root (`x:\Multi agents`) serves directly as the monorepo root (`hybrid-agent-control-room/` in the logical specification). Placing the repository directly at the workspace root ensures Git (`git worktree`), Cargo, `uv`, Vite, and IDE path resolution operate cleanly without an artificial nested wrapper directory.

> **Path Hygiene Note (Windows)**: Because the workspace directory name (`Multi agents`) contains a space, all scripts, subprocess arguments, and Git worktree invocations MUST pass paths as discrete argument arrays (`shell=False`) or double-quoted strings in PowerShell.

## 2. Target Directory Layout

In accordance with the directive (*"Do not create empty directories merely to make the tree look impressive"*), directories are materialized **only when populated with real files** during their designated phase.

```text
hybrid-agent-control-room/ (Workspace Root)
├── apps/                                # [Phase 2 & Phase 4]
│   └── control-room/                    # React + TypeScript + Vite + Tailwind CSS
│       ├── src/
│       │   ├── components/              # Shared UI primitives (badges, panels, diffs, modals)
│       │   ├── layouts/                 # AppShell, Sidebar, TopStatusHeader
│       │   ├── pages/                   # 9 route-level pages matching main navigation
│       │   ├── features/
│       │   │   ├── dashboard/           # Overview metrics, system health, live feed
│       │   │   ├── agents/              # Agent detail inspector, history, tool trace
│       │   │   ├── tasks/               # Task creator, Kanban/list, diff & artifact viewer
│       │   │   ├── models/              # Gemini/Ollama status, model selector, routing policy
│       │   │   ├── memory/              # Shared project & private agent memory CRUD
│       │   │   ├── analytics/           # Recharts latency, token, cost & pass-rate charts
│       │   │   ├── approvals/           # Pending risk-ranked approvals & diff inspection
│       │   │   └── settings/            # Runtime budgets, limits, workspace defaults
│       │   ├── hooks/                   # WebSocket sync, polling fallbacks, keyboard shortcuts
│       │   ├── services/                # Typed REST client & WebSocket connection manager
│       │   ├── stores/                  # Authoritative server-synced state store
│       │   ├── types/                   # TypeScript types aligned with packages/contracts
│       │   └── styles/                  # Dark graphite design tokens & Tailwind CSS layers
│       ├── public/
│       ├── tests/
│       └── README.md
│
├── services/                            # [Phase 2, Phase 3, Phase 5-9]
│   ├── control-plane/                   # Authoritative Rust Backend (Axum + Tokio + SQLx)
│   │   ├── src/
│   │   │   ├── api/                     # Public REST (/api/v1), WS (/api/v1/ws), Internal (/internal/v1)
│   │   │   ├── agents/                  # Agent registry & live status projection
│   │   │   ├── tasks/                   # Task domain service, worktree manager, artifacts
│   │   │   ├── orchestration/           # Scheduler, bounded Builder-Reviewer state machine
│   │   │   ├── models/                  # Privacy-aware routing engine & usage accounting
│   │   │   ├── events/                  # Append-only event persistence & broadcast hub
│   │   │   ├── approvals/               # Human-in-the-loop gate lifecycle
│   │   │   ├── security/                # X-Internal-Token auth, path guards, permission checks
│   │   │   ├── database/                # SQLx SQLite WAL pool, repositories, transactions
│   │   │   ├── config/                  # Typed environment configuration & validation
│   │   │   ├── monitoring/              # Runtime & provider health probes, resource stats
│   │   │   └── main.rs
│   │   ├── migrations/                  # Numbered SQLx SQL migrations
│   │   ├── tests/                       # Rust API & state machine integration tests
│   │   ├── Cargo.toml
│   │   └── README.md
│   │
│   └── agent-runtime/                   # Stateless Python Execution Plane (FastAPI + AsyncIO)
│       ├── app/
│       │   ├── agents/
│       │   │   ├── builder/             # BUILDER prompt, loop, criteria verification, report
│       │   │   └── reviewer/            # REVIEWER independent critique, evidence & verdict
│       │   ├── providers/
│       │   │   ├── gemini/              # Google Gemini adapter
│       │   │   └── ollama/              # Local Ollama HTTP adapter + VRAM semaphore
│       │   ├── tools/                   # Allowlisted tools + Win32 Job Object containment
│       │   ├── memory/                  # Memory retrieval & proposal client
│       │   ├── execution/               # Attempt lifecycle, cancellation tokens, event callback
│       │   ├── contracts/               # Pydantic v2 models matching packages/contracts
│       │   ├── evaluations/             # Reproducible workflow benchmark runner
│       │   ├── config/                  # Pydantic Settings environment config
│       │   └── main.py
│       ├── tests/                       # Pytest unit, adapter, sandbox & protocol tests
│       ├── pyproject.toml
│       └── README.md
│
├── packages/
│   └── contracts/                       # [Phase 1 - Populated] Cross-service schemas
│       ├── openapi/                     # OpenAPI 3.1 specs for Control Plane & Agent Runtime
│       ├── json-schema/                 # Canonical Event, Execution & Routing JSON Schemas
│       ├── examples/                    # Verified example payloads
│       └── README.md
│
├── infra/                               # [Phase 2]
│   ├── scripts/                         # PowerShell setup, migration, start/stop & check scripts
│   ├── docker/                          # Optional container manifests (non-mandatory on Windows)
│   └── README.md
│
├── docs/                                # [Phase 1 - Populated] Comprehensive specifications
│   ├── architecture/
│   ├── api/
│   ├── agents/
│   ├── database/
│   ├── security/
│   ├── testing/
│   ├── operations/
│   ├── decisions/
│   └── development/
│
├── tests/                               # [Phase 6-11] Cross-service integration & E2E suites
│   ├── integration/
│   └── e2e/
│
├── data/                                # [Git-ignored runtime dir created on startup]
│   ├── control_room.db                  # SQLite WAL database
│   ├── workspaces/                      # Per-task isolated git worktrees
│   └── artifacts/                       # Stored diffs, test logs, execution reports
│
├── .env.example                         # [Phase 0 - Populated]
├── .gitignore                           # [Phase 0 - Populated]
├── PROGRESS.md                          # [Phase 1 - Populated & updated every phase]
└── README.md                            # [Phase 1 - Populated]
```

## 3. Architectural Deviations from Reference Tree

Zero structural removals were required. One explicit runtime addition is documented:
- **`/data/` (git-ignored runtime directory)**: Added to store the local SQLite database (`control_room.db`), isolated task Git worktrees (`data/workspaces/<task_id>`), and immutable build/review artifacts (`data/artifacts/<task_id>`) cleanly outside the tracked source tree.
