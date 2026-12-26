# Bounded Agent Collaboration Protocol

Canonical JSON Schema: [`packages/contracts/json-schema/task-execution.schema.json`](../../packages/contracts/json-schema/task-execution.schema.json).

## 1. Core Principles

1. **No Free-Form Infinite Agent Chat**: Agents never converse directly peer-to-peer in an unbounded socket loop. Every interaction is mediated by the **Rust Control Plane** as discrete, persisted `task_attempts` and structured `agent_messages`.
2. **Adversarial Independence**: `BUILDER` and `REVIEWER` operate under distinct system prompts, distinct tool permissions (`REVIEWER` cannot edit workspace source files), distinct private memories, and—where routing policy permits—distinct models/providers.
3. **Evidence Over Assertion**: Neither agent's claim is accepted without structured evidence (git diff, exit codes, test output, file/line citations).

## 2. State Machine & Bounded Revision Cycle

```mermaid
stateDiagram-v2
    [*] --> queued : Operator submits Task
    queued --> preparing_workspace : Scheduler claims task
    preparing_workspace --> building : Git worktree isolated (rev = 0)
    
    building --> awaiting_approval : Gated tool requested
    awaiting_approval --> building : Operator approves/rejects tool
    
    building --> reviewing : BuilderExecutionReport committed
    building --> failed : Unrecoverable error / timeout / budget exceeded
    
    reviewing --> revision_requested : Critical/Major defect AND rev < max_revisions
    revision_requested --> building : Increment rev, pass structured findings
    
    reviewing --> awaiting_approval : Verdict PASS & require_approval_for_merge=true
    reviewing --> completed : Verdict PASS & require_approval_for_merge=false
    awaiting_approval --> completed : Operator approves worktree merge/completion
    awaiting_approval --> revision_requested : Operator rejects with revision note (if rev < max_revisions)
    awaiting_approval --> cancelled : Operator rejects & terminates
    
    reviewing --> failed : Critical/Major defect AND rev >= max_revisions
    
    building --> paused : Operator pauses
    reviewing --> paused : Operator pauses
    paused --> building : Operator resumes
    paused --> reviewing : Operator resumes
    
    queued --> cancelled : Operator cancels
    building --> cancelled : Operator cancels
    reviewing --> cancelled : Operator cancels
```

## 3. Step-by-Step Handoff Contract

1. **Task Validation (Rust)**: Verifies non-empty `acceptance_criteria`, existing `target_workspace_path`, valid `max_revisions` (`0..=5`, default `2`), and privacy policy compatibility.
2. **Initial Build (`rev = 0`, `phase = build`)**:
   - `BUILDER` inspects the worktree, plans changes, modifies files, runs verification tests, and submits `BuilderExecutionReport` containing:
     - `summary`: Concise architectural/implementation summary.
     - `files_changed`: Added/modified/deleted relative paths.
     - `test_results`: Executed command, exit code, pass/fail counts, output artifact reference.
     - `criteria_coverage`: Explicit mapping from each acceptance criterion index to evidence of satisfaction.
     - `known_risks`: Any caveats discovered.
3. **Independent Review (`rev = 0`, `phase = review`)**:
   - Rust computes the authoritative `git diff` directly from the worktree (preventing a hallucinated or partial Builder diff report!) and passes the diff, acceptance criteria, and Builder report to `REVIEWER`.
   - `REVIEWER` inspects files, runs read-only checks/tests independently, and emits `ReviewerEvaluationReport`:
     - `verdict`: `pass` | `changes_requested` | `blocked`
     - `findings[]`: Each with `id`, `severity` (`critical` | `major` | `minor` | `suggestion`), `title`, `description`, `evidence` (`file_path`, `line_start`, `line_end`, `snippet_or_command_output`), `impact`, `recommended_correction`, `verification_method`.
     - `criteria_verification[]`: Independent `verified: boolean` + `evidence` per acceptance criterion.
4. **Deterministic Gate Evaluation (Rust)**:
   - Rust—not the LLM—enforces verdict consistency: if `findings` contains any `critical` or `major` item, or if any acceptance criterion has `verified == false`, Rust overrides any erroneously optimistic `pass` verdict to `changes_requested`.
   - If `changes_requested` and `current_revision < max_revisions`: Rust increments `current_revision`, persists an `agent_messages` record (`review_findings`), and dispatches `BUILDER` with the exact open `critical` and `major` findings (plus `minor` items).
   - In revision attempts (`rev >= 1`), `BUILDER` must return a `finding_resolutions[]` map referencing each finding `id` (`addressed` | `disputed_with_evidence`), which `REVIEWER` then explicitly re-verifies in the subsequent review cycle.
5. **Hard Termination**:
   - Once `current_revision == max_revisions`, if `REVIEWER` still finds unresolved `critical` or `major` defects, the loop terminates immediately with `status = 'failed'` and `failure_code = 'MAX_REVISIONS_EXCEEDED'`. Infinite debate is structurally impossible.
