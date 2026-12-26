# ADR-004: Bounded Builder–Reviewer Collaboration State Machine

- **Status**: Accepted
- **Date**: 2026-12-26

## Context
Multi-agent coding systems frequently suffer from two opposite failure modes: (a) infinite conversational ping-pong consuming unbounded tokens/time, or (b) sycophantic reviewers rubber-stamping untested code claims made by builders.

## Problem
How to enable genuine quality improvement through `BUILDER` and `REVIEWER` collaboration while guaranteeing termination, independent evidence verification, and human control.

## Alternatives Considered
1. **Free-form multi-agent group chat with LLM supervisor deciding when to stop**: High token waste, non-deterministic termination, vulnerable to prompt loops.
2. **Single-pass Builder + Reviewer with no revision loop**: Deterministic, but forces human intervention even for straightforward defects the Reviewer clearly identified.
3. **Rust-Enforced Bounded State Machine with Authoritative Evidence Injection (Selected)**: Rust orchestrates `Build (rev 0) -> Review (rev 0) -> [if Critical/Major & rev < max_revisions: Build (rev k) -> Review (rev k)] -> Terminal Verdict`, injecting real disk `git diff` and SQLite `tool_executions` records directly into `REVIEWER`.

## Decision
Adopt **Alternative 3**:
- Default `max_revisions = 2` (configurable `0..=5` per task), plus per-attempt `max_turns = 12`.
- `REVIEWER` is hard-restricted to read-only filesystem tools + allowlisted `run_tests`.
- Rust deterministically overrides any `pass` verdict if `findings` contains any `critical` or `major` defect or an unverified acceptance criterion.
- Exceeding `max_revisions` with unresolved `critical`/`major` findings transitions the task deterministically to `failed` (`MAX_REVISIONS_EXCEEDED`).

## Trade-offs
- **Pros**: Structurally immune to infinite loops; Reviewer evaluates ground-truth Git diffs rather than Builder prose; full structured audit trail in `task_attempts` and `agent_messages`.
- **Cons**: Tasks requiring more than `max_revisions` iterations stop and surface findings to the operator rather than looping indefinitely.

## Consequences
- All inter-agent communication uses typed `BuilderExecutionReport` and `ReviewerEvaluationReport` schemas.
- `REVIEWER` can never modify workspace files or authorize human-only `approvals`.
