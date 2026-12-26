# Frontend Architecture — React Control Room

## 1. Visual & Interaction Philosophy

`apps/control-room` is designed as a **dark graphite mission-critical AI operations console**—cinematic yet restrained, high-density, legible during long engineering sessions, and completely free of decorative AI cliches.

### Design Token Foundation
- **Surface Hierarchy (Graphite Scale)**:
  - `--bg-canvas`: `#0B0D10` (Primary application backdrop)
  - `--bg-surface-1`: `#111419` (Primary panels & navigation rail)
  - `--bg-surface-2`: `#171B22` (Elevated cards, code diff headers, active rows)
  - `--bg-surface-3`: `#1F242D` (Interactive hover & modal containers)
  - `--border-subtle`: `#232933` (`1px` crisp structural hairlines—no neon glowing borders)
- **Typography**:
  - UI & Prose: `Inter` / system geometric sans with tabular numerals (`font-variant-numeric: tabular-nums`) on all counters, latencies, durations, and costs.
  - Code, Diffs, IDs & Event Traces: `JetBrains Mono` / `Cascadia Mono`.
- **Controlled Semantic Accents**:
  - Active / Nominal Execution: Steel Cyan (`#38BDF8`)
  - Healthy / Verified Pass: Emerald (`#10B981`)
  - Pending Approval / Warning: Amber (`#F59E0B`)
  - Defect / Failure / Restricted Gate: Crimson (`#EF4444`)
  - Reviewer / Audit Signal: Muted Violet (`#A78BFA`)

## 2. Technology Stack & Restraint

| Dependency | Exact Role | Justification |
| :--- | :--- | :--- |
| **React + TypeScript + Vite** | Core UI framework & fast dev/build toolchain | Type-safe component & contract modeling |
| **Tailwind CSS** | Design token utility styling | Zero-runtime CSS with strict custom graphite theme tokens |
| **Framer Motion** | Purposeful layout transitions, drawer reveals, live timeline insertion | Used sparingly with `prefers-reduced-motion` support; zero idle floating animations |
| **Recharts** | Usage analytics, latency distributions, token/cost & pass-rate charts | Activated on real persisted `model_requests` and `tasks` telemetry |
| **Native WebSocket Client** | Gapless real-time stream with `?after_seq` replay | Wrapped in custom `useEventStream` service without heavy socket frameworks |

## 3. Main Navigation (9 Dedicated Views)

1. **Overview (`/`)**: Global system health strip (Rust Control Plane, Python Runtime, Gemini, Ollama + active VRAM model), task queue counters (`queued`, `running`, `awaiting_approval`, `completed`, `failed`), active agent cards with live elapsed timers, and chronological live event feed.
2. **Agents (`/agents`, `/agents/:agentId`)**: Split master-detail inspector showing agent identity, role, status, assigned task, active provider/model, live duration, current operation summary, recent inter-agent messages, tool execution log, generated outputs, errors, and historical attempts.
3. **Tasks (`/tasks`, `/tasks/:taskId`)**: Task creation drawer (title, description, explicit acceptance criteria list, target workspace path, privacy level, max revisions, budget), filterable task list, bounded Builder-Reviewer revision stepper, unified Git diff & artifact viewer, test runner output, and pause/resume/cancel controls.
4. **Activity (`/activity`)**: Full-fidelity chronological observability timeline differentiating task events, agent state changes, tool calls, model requests, inter-agent messages, approvals, test runs, errors, and completions—filterable by agent, task, event category, correlation ID, and time window.
5. **Models (`/models`)**: Gemini & Ollama connection cards, discovered local Ollama models (`/api/tags` & `/api/ps` VRAM residency), configured routing policy editor, manual provider/model overrides, per-model request counts, p50/p95 latency, token totals, and clearly labeled estimated cloud costs (zero API key exposure).
6. **Memory (`/memory`)**: Segmented inspector for **Shared Project Memory** (decisions, architecture notes, approved lessons) and **Private Agent Memory** (`BUILDER` vs. `REVIEWER` working notes), with provenance links to originating tasks, search/tag filters, approval promotion, and explicit deletion.
7. **Analytics (`/analytics`)**: Real operational charts powered by Recharts: model latency comparisons (Gemini vs. Ollama), token consumption & estimated spend over time, Builder first-pass vs. post-revision Reviewer pass rates, and failure-cause breakdown.
8. **Approvals (`/approvals`)**: High-clarity governance queue with persistent sidebar badge count; displays requesting agent, task context, exact action/command/diff, rationale, color-coded risk tier (`low`/`medium`/`high`/`critical`), and explicit **Approve** / **Reject (with note)** actions.
9. **Settings (`/settings`)**: Global execution limits (`max_revisions`, `max_turns`, timeouts, default USD budget), merge-approval enforcement toggle, workspace base directory display, retention controls, and **Emergency Stop** test/status controls.

## 4. State Synchronization Rule

The frontend maintains **zero synthetic or optimistic agent states**. Command buttons (`Create Task`, `Cancel`, `Approve`, `Switch Model`) enter a deterministic `submitting` UI state while awaiting HTTP response from Rust, and domain entities update exclusively from Rust's HTTP responses and sequenced WebSocket `EventEnvelope` messages.
