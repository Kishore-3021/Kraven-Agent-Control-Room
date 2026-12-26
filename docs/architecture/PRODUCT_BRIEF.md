# Product Brief — Hybrid AI Agent Control Room

## 1. Mission

Build a locally operated, production-grade **Hybrid AI Agent Control Room** that gives an engineer real-time operational command over collaborative software agents (**BUILDER** and **REVIEWER**), routing workloads transparently across **Google Gemini API** (cloud) and **Ollama** (local GPU) under strict lifecycle, security, budget, and human-approval controls.

## 2. Core Operator Capabilities

1. **Real-Time Operational Visibility**: Watch active agents, state transitions, tool executions, model invocations, and inter-agent review handoffs chronologically as they occur.
2. **Structured Task Assignment**: Submit engineering tasks with explicit acceptance criteria, target workspace paths, privacy classifications, revision limits, and cost/turn budgets.
3. **Concise Decision Summaries**: Inspect structured summaries of *why* an agent selected an action, tool, or finding—never raw hidden chain-of-thought dumps or fabricated progress messages.
4. **Bounded Multi-Agent Collaboration**: Coordinate a disciplined `BUILDER -> REVIEWER -> (bounded revision) -> VERIFICATION` workflow where the Reviewer independently tests and critiques outputs with concrete evidence.
5. **Hybrid Cloud/Local Model Control**: Switch between Gemini and local Ollama models per agent, task complexity, or privacy tier, with live health status, latency tracking, token usage, and clearly labeled cost estimates.
6. **Artifact & Code Diff Inspection**: Examine generated files, unified Git diffs, and test execution outputs inside isolated Git worktrees prior to integrating changes.
7. **Human-in-the-Loop Governance**: Pause, resume, or emergency-stop running tasks, and explicitly approve or reject consequential operations (destructive edits, non-standard commands, or merging worktree changes).
8. **Controlled Memory Management**: Curate shared project memory (architectural decisions, verified lessons) separately from private agent working memory, with explicit inspection and deletion controls.
9. **Safe Workflow Evaluation**: Measure agent pass rates, revision counts, provider latencies, and failure causes against reproducible benchmarks.

## 3. Initial Agent Roster & Extensibility

- **BUILDER (`role: BUILDER`)**: Software implementation agent operating inside an isolated task worktree against explicit acceptance criteria. Reads/modifies permitted workspace files, runs tests, and emits structured implementation reports.
- **REVIEWER (`role: REVIEWER`)**: Independent quality assurance, security, and verification agent operating with read-only + test-execution permissions on the Builder's worktree. Produces severity-ranked, evidence-backed defects (`critical`, `major`, `minor`, `suggestion`).

The registry and orchestration engine are data-driven: adding future specialized agents (e.g., `ARCHITECT`, `SECURITY_AUDITOR`, `BENCHMARK_RUNNER`) requires registering a new agent descriptor, prompt/tool profile, and workflow step transition rather than refactoring core services.

## 4. Target Hardware & Operational Envelope

| Resource | Target Specification | Engineering Implication |
| :--- | :--- | :--- |
| Host Machine | ASUS TUF F16 (Windows 10/11 x64) | Native Windows process management, NTFS path canonicalization, PowerShell setup scripts |
| CPU | Intel Core i7 (14th Generation) | Ample multi-core headroom for concurrent Rust Axum + Tokio, Python FastAPI, and Vite dev server |
| GPU | NVIDIA RTX 5060 Laptop GPU (8 GB VRAM) | Comfortably hosts **one** 4B–8B Q4_K_M local model in VRAM at a time (`qwen2.5-coder:7b` ~4.7 GB, `qwen3.5:4b` ~3.3 GB); simultaneous multi-7B residency would spill to system RAM |
| System RAM | 16 GB | Requires lean Rust control plane, bounded Python worker memory, and serialized local Ollama requests (`OLLAMA_MAX_CONCURRENT_REQUESTS=1`) |
| Storage | NVMe SSD | Fast SQLite WAL commits and lightweight `git worktree` checkouts |

## 5. Explicit Non-Goals

- **Not a static mockup or chat wrapper**: Every metric, event, diff, and status in the UI originates from persisted Rust state and real runtime execution.
- **Not unrestricted autonomous self-modification**: Agents cannot alter their own permission policies, bypass revision caps, or push/overwrite protected host directories without human approval.
- **Not a multi-tenant cloud SaaS**: Designed first as a hardened, single-operator local control room bound to `127.0.0.1`.
