# Permissions & Human Approval Matrix

## 1. Role-Based Agent Permission Matrix

Permissions follow least-privilege separation between implementation (`BUILDER`), independent verification (`REVIEWER`), and operator governance (`HUMAN_OPERATOR`).

| Operation | `BUILDER` | `REVIEWER` | `HUMAN_OPERATOR` | Enforcement Layer |
| :--- | :--- | :--- | :--- | :--- |
| Read files / list dirs / search inside isolated worktree | Allowed | Allowed | Allowed | Python `WorkspacePathGuard` |
| Read files outside assigned worktree | **Denied** | **Denied** | N/A | Python `WorkspacePathGuard` |
| Create / edit source & test files inside worktree | Allowed | **Denied** | Allowed | Python `ToolRegistry` + Rust policy |
| Write to `.git/*` or `.env*` | **Denied** | **Denied** | Manual only | Python `WorkspacePathGuard` (hard block) |
| Delete tracked files in worktree | **Approval Required** | **Denied** | Approves/Rejects | Rust `ApprovalManager` |
| Inspect `git status` / `git diff` / `git log` | Allowed | Allowed | Allowed | Python `git_tools` (`shell=False`) |
| Run allowlisted test/lint suites (`pytest`, `cargo test`, `npm.cmd test`) | Allowed | Allowed | Allowed | Python `test_runner` + Win32 Job Object |
| Run non-allowlisted command (e.g., dependency install, migration) | **Approval Required** | **Denied** | Approves/Rejects | Rust `ApprovalManager` |
| Merge/apply validated worktree changes to target workspace | **Approval Required** | **Denied** | Approves/Rejects | Rust `TaskService` (`require_approval_for_merge`) |
| Read `project_shared` approved memory | Allowed | Allowed | Allowed | Rust `MemoryService` |
| Propose candidate `project_shared` lesson (`approved=0`) | Allowed | Allowed | Approves/Deletes | Rust `MemoryService` |
| Directly activate `project_shared` memory (`approved=1`) | **Denied** | **Denied** | Allowed | Rust `MemoryService` |
| Read other agent's `agent_private` memory | **Denied** | **Denied** | Allowed (Inspector) | Rust `MemoryService` |
| Modify routing policy, budgets, or agent permissions | **Denied** | **Denied** | Allowed | Public REST only (never exposed as agent tool) |
| Route `restricted_local` task to cloud Gemini API | **Denied** | **Denied** | Blocked unless task privacy changed | Rust `ModelRouter` + Python `GeminiAdapter` |

## 2. Consequential Action Approval Triggers & Risk Tiers

Whenever an operation marked **Approval Required** is requested, Rust creates a persisted `approvals` entry with an explicit risk level and SHA-256 payload digest:

| `action_type` | Default `risk_level` | Trigger Condition | Expiration |
| :--- | :--- | :--- | :--- |
| `merge_worktree` | `medium` (or `high` if >10 files) | Applying passed worktree branch back into user's target repo | `24 hours` |
| `delete_files` | `high` | Deleting existing tracked source/config files | `30 minutes` |
| `modify_protected_path` | `high` | Modifying top-level build/dependency manifests (`Cargo.toml`, `pyproject.toml`, `package.json`) when dependency-lock guard is active | `30 minutes` |
| `execute_restricted_command` | `critical` | Executing any tool command outside the read-only/test-runner allowlist | `15 minutes` |
| `manual_override` | `high` | Operator manually overriding `MAX_REVISIONS_EXCEEDED` | `24 hours` |

### Replay & Tamper Prevention on Approvals
An approval grant in SQLite binds strictly to `(attempt_id, action_type, sha256(proposed_changes_json))`. Python cannot substitute different arguments after receiving `"approved"`, and every approval token is single-use.
