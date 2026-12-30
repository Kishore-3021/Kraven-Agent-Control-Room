# Frontend Architecture — KRAVEN Control Room

## 1. Visual & Interaction Philosophy

`apps/control-room` is engineered as **KRAVEN — AI Agent Control Room**: a dark, cinematic, high-density AI orchestration environment built for software engineers and operators, prioritizing scannable hierarchy, deterministic telemetry, and zero decorative clutter.

### Design Token Foundation (`src/styles/index.css`)
- **Surface Hierarchy (Deep Charcoal & Obsidian Scale)**:
  - `--kr-canvas`: `#09090B` (Near-black application backdrop)
  - `--kr-surface-1`: `#0E0F13` (Primary panels, cards, and sticky navigation rail)
  - `--kr-surface-2`: `#14161D` (Elevated inner cards, table headers, hover rows)
  - `--kr-surface-3`: `#1B1E27` (Active tabs, badges, and raised controls)
  - `--kr-surface-code`: `#0B0C0F` (Recessed terminal, log, and unified diff wells)
  - `--kr-border-subtle`: `#222530` & `--kr-border-strong`: `#2F3342` (`1px` structural hairlines—zero neon glowing borders)
- **Typography**:
  - UI & Prose: `Inter` / geometric sans with strict `tabular-nums` (`font-variant-numeric: tabular-nums`) on all counters, latencies, token volumes, timestamps, and percentages.
  - Code, Diffs, IDs & Event Traces: `JetBrains Mono` / `Cascadia Mono`.
- **Restrained Violet & Semantic Accents**:
  - Primary Interactive & Active Workflow: Restrained Violet (`#7C3AED` / `#8B5CF6` / `#A78BFA` / `#C4B5FD`)
  - Healthy / Verified Pass / Approved: Emerald (`#10B981` / `#34D399`)
  - Pending Approval / Revision Requested / Warning: Amber (`#F59E0B` / `#FBBF24`)
  - Defect / Failure / Emergency Halt: Crimson (`#EF4444` / `#F87171`)

## 2. Reusable Design System & Modular Component Architecture

- **`src/components/ui/Icons.tsx`**: Precision `1.7px`-stroke geometric SVG operational icons + `KravenMark`.
- **`src/components/ui/Primitives.tsx`**: Shared `PageHeader`, `Surface`, `SurfaceHeader`, `Button` (`primary`, `secondary`, `ghost`, `danger`, `success`, `warning`), `Input`, `Select`, `Textarea`, `SwitchToggle`, `MetricCard`, `EmptyState`, `SegmentedTabs`, and `normalizeWindowsPath`.
- **`src/components/StatusBadge.tsx` & `src/components/DiffViewer.tsx`**: Non-wrapping semantic status badges with live pulse indicators, plus unified diff viewer with `+added / -removed` stats, line-wrap toggle, and one-click clipboard copy.
- **`src/layouts/AppShell.tsx`**: Viewport-pinned sticky desktop navigation rail (`lg:h-screen lg:sticky lg:top-0`), responsive `<1024px` slide-over drawer, `Alt+1..9` keyboard shortcuts, subsystem health strip, and guarded 2-step `Emergency Stop` confirmation.

## 3. Main Navigation (9 Dedicated Views)

1. **Overview (`01`)**: Operational KPIs, 3-column Agent Fleet cards, Pipeline Outcome Distribution bar, Providers & Host CPU/Memory gauges, Recent/Active Tasks list, and Live Execution Activity stream.
2. **Agents (`02`)**: Fleet roster selector, computed per-agent performance KPIs (attempts, pass rate, avg turns, avg tool latency), capability allowlist pills, collapsible tool output previews, inter-agent handoffs, attempt history table, and Specialist Agent Registration form.
3. **Tasks & Execution Inspector (`03`)**:
   - `TasksView.tsx`: Master-detail workspace with search, status filter, lifecycle controls (`Retry Task`, `Pause`, `Resume`, `Cancel`, `Rollback Worktree`), and Acceptance Criteria verification matrix.
   - `TaskPipelineStepper.tsx`: Non-truncating 5-stage specialist pipeline (`01 Queued`, `02 Build`, `03 Review`, `04 Approval`, `05 Complete`) displaying `@agent` assignments and revision counts.
   - `ExecutionInspector.tsx`: Chronological collaboration timeline merging persisted Builder/Reviewer attempts, handoff messages, inline audit findings, tool/test executions, model requests, and human approval gates across revision cycles with layer filters.
   - `TaskArtifactsPanel.tsx`: SHA-256 verified artifact selector and unified `DiffViewer`.
4. **Activity (`04`)**: Aligned chronological SQLite event ledger with semantic category badges, 4-way filtering + reset, task jump links, and expandable JSON evidence payloads.
5. **Models (`05`)**: Equal-height Google Gemini Cloud API and Local Ollama Daemon cards (VRAM residency + model discovery), custom `SwitchToggle` privacy/fallback controls, and per-model latency/token/cost table (zero API key exposure).
6. **Memory (`06`)**: Curated **Shared Project Memory** vs. **Role-Isolated Private Agent Memory**, candidate promotion, tag pills, and search.
7. **Analytics (`07`)**: Restrained Recharts visualizations (`Average Latency by Model`, `Task Outcomes & Revision Efficiency` with integer ticks and explicit `avg rev` breakdown, `Recent Inference Latency Series`) + `Safe Workflow Evaluation Benchmark Suite`.
8. **Approvals (`08`)**: Governance cards extracting target branch, worktree resource, changed files, risk tier, SHA-256 action hash, diff preview, operator audit note, and Approve/Reject actions + monotonically sorted audit history.
9. **Settings (`09`)**: Balanced 2-column configuration layout for bounded execution ceilings, human merge approval toggle, normalized Windows containment paths, and zero-trust credential invariants.

## 4. State Synchronization Rule

The frontend maintains **zero synthetic or optimistic agent states**. Domain entities update exclusively from the Rust Control Plane's authoritative REST responses and sequenced WebSocket `EventEnvelope` stream (`/api/v1/ws?after_seq=`).
