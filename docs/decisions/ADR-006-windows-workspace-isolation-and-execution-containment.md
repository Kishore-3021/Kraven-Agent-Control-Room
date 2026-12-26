# ADR-006: Windows Git Worktree Isolation and Win32 Job Object Containment

- **Status**: Accepted
- **Date**: 2026-12-26

## Context
The target machine runs Windows 10/11 x64 without Docker Desktop installed. Agents must edit files and execute automated test suites (`pytest`, `cargo test`, `npm.cmd test`) safely, with reliable cancellation, rollback, and protection against prompt-injected destructive actions.

## Problem
A naive Python `subprocess.Popen(..., shell=True)` on Windows provides zero filesystem isolation, exposes environment secrets (`GEMINI_API_KEY`), allows command chaining, and leaves orphaned grandchild processes running after `process.kill()` on timeout or cancellation.

## Alternatives Considered
1. **Require Docker / WSL2 containers for all agent execution**: Strong Linux namespace isolation, but Docker is not installed on the target host, adds multi-GB RAM overhead on a 16 GB machine, and breaks native Windows toolchain parity.
2. **Simple `subprocess.run` in the user's live directory**: Unacceptable risk of dirtying user work, leaking env vars, escaping directories, and leaking zombie test runners.
3. **Layered Native Windows Containment: Git Worktrees + NTFS Path Canonicalization + `shell=False` Executable Allowlist + Win32 Job Objects + Human Approval Gates (Selected)**.

## Decision
Adopt **Alternative 3**:
1. **Git Worktree Isolation**: Execute every task inside `<DATA_DIR>/workspaces/<task_id>` created via `git worktree add`, requiring operator approval (`merge_worktree`) by default before merging back.
2. **NTFS Canonical Path Guard**: Resolve symlinks/junctions (`os.path.realpath`), forbid `..`, UNC, Alternate Data Streams, reserved device names, `.git/*`, and `.env*`.
3. **No Shell + Allowlist**: Disallow `cmd.exe` / `powershell` arbitrary shell execution; run only allowlisted test/git executables with `shell=False` and validated flag rules.
4. **Win32 Job Objects**: Bind every spawned tool process via `ctypes` Win32 `CreateJobObjectW` with `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`, 2 GB job memory cap, and 16-process limit.
5. **Secret-Stripped Environment**: Construct minimal clean child `env` excluding API keys and internal tokens.

## Trade-offs
- **Pros**: Works natively on stock Windows with zero Docker/admin requirement; guaranteed whole-tree process termination on cancel/timeout; instant atomic Git rollback; honest threat-model documentation.
- **Cons**: Does not provide kernel-level filesystem virtualization or network firewalling against malicious code inside an allowlisted test suite (explicitly documented in `KNOWN_LIMITATIONS.md`).

## Consequences
- `Win32JobObject` and `WorkspacePathGuard` receive dedicated adversarial unit tests in `services/agent-runtime/tests/`.
- Any non-allowlisted command or tracked-file deletion pauses execution and requires human sign-off in the Approval Center.
