# Memory Architecture & Lifecycle Design

## 1. Design Goals

Raw model completions and ephemeral conversation transcripts pollute context windows, degrade reasoning precision, and risk cross-task prompt injection. Memory in the Hybrid AI Agent Control Room is **structured, scoped, access-controlled, and bounded**.

## 2. Two-Tier Memory Taxonomy

### Tier 1: Shared Project Memory (`scope = 'project_shared'`)
- **Contents**: Architectural invariants, repository conventions, verified build/test quirks, and operator-approved lessons learned.
- **Read Access**: Injected into both `BUILDER` and `REVIEWER` context envelopes when `approved == 1` and matching relevance filters.
- **Write Access**:
  - **Operator (UI / REST)**: Direct create, edit, approve, or delete (`approved = 1`).
  - **Agents**: Agents **cannot** write directly into active `project_shared` memory. An agent may include up to 2 `candidate_lessons` in its terminal attempt report, which Rust stores with `approved = 0` for explicit operator review/promotion in the **Memory** dashboard view.

### Tier 2: Private Agent Memory (`scope = 'agent_private'`)
- **Contents**: Role-specific working notes, recurring defect checklists (`REVIEWER`), or tool/test invocation reminders (`BUILDER`).
- **Isolation Rule**: Enforced by Rust before dispatching an execution payload:
  - `BUILDER` receives **only** `owner_agent_id = 'builder'` private entries (never `REVIEWER`'s private heuristics, preventing the Builder from gaming Reviewer patterns).
  - `REVIEWER` receives **only** `owner_agent_id = 'reviewer'` private entries (preserving independent judgment).
- **Task-Local Scratchpad**: Intra-attempt intermediate observations remain inside the attempt's ephemeral execution state and are **never** auto-persisted as permanent memory rows.

## 3. Retrieval & Context Budget Policy

When Rust prepares an `AttemptExecutionRequest`:
1. Queries active `project_shared` (`approved = 1`) and matching `agent_private` (`owner_agent_id = current_agent`) rows where `expires_at IS NULL OR expires_at > now()`.
2. Ranks entries by tag overlap with task keywords + recency (`updated_at`), selecting at most **10 shared entries** and **5 private entries**, capped at **2,000 tokens (~8,000 characters)** total memory payload so local 8K–16K Ollama contexts on 8GB VRAM remain fast and focused.
3. Updates `last_accessed_at` asynchronously for observability.

## 4. Retention, Expiration & Deletion

- **Candidate Unapproved Memories (`approved = 0`)**: Auto-expire after `14 days` unless promoted by the operator.
- **Private Working Notes (`category = 'working_note'`)**: Default TTL of `30 days` (`expires_at` populated on creation).
- **Curated Project Decisions (`category = 'architecture_decision'`)**: Retained indefinitely (`expires_at = NULL`) until edited or deleted by the operator.
- **Hard Deletion**: `DELETE /api/v1/memory/{memory_id}` immediately removes the SQLite row and emits `memory.deleted` to the audit log. No hidden vector-store shadow copies exist.
