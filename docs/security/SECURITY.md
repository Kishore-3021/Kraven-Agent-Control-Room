# Security Architecture & Windows Containment Strategy

## 1. Threat Model

All LLM outputs (generated code, file paths, tool arguments, test scripts, and candidate memories) and repository contents inspected by agents are treated as **untrusted input**. Primary threats addressed:

1. **Prompt Injection -> Arbitrary Code Execution**: Malicious instructions in a file tricking an agent into running arbitrary shell commands.
2. **Path Traversal / Junction Escape**: Crafted paths (`..\..\Windows`, NTFS symlinks/junctions, UNC shares `\\server\share`, NTFS Alternate Data Streams `file.txt:zone`) escaping the workspace.
3. **Secret Exfiltration**: Agents reading `.env` or child processes inheriting `GEMINI_API_KEY` / `CONTROL_PLANE_INTERNAL_TOKEN`, or leaking `restricted_local` code to cloud APIs.
4. **Resource Exhaustion / Fork Bombs / Runaway Loops**: Infinite agent debates, hanging subprocesses, or memory exhaustion on a 16 GB RAM host.
5. **Privilege Escalation**: An agent attempting to modify its own tool permissions, approval rules, or `.git/hooks` (which would execute arbitrary code on the host when the operator next runs `git`).

## 2. Realistic Windows Containment Strategy

A plain Python `subprocess.Popen` on Windows is **not** a sandbox. Because Docker Desktop / Hyper-V is not installed (and shouldn't be required for local operation), the platform implements a **5-layer defense-in-depth containment architecture** native to Windows:

### Layer 1: Isolated Git Worktree Execution
- Agents never operate directly on the primary checkout during build/review turns.
- Rust prepares an isolated worktree under `<DATA_DIR>/workspaces/<task_id>/` on dedicated branch `agent/task-<short_id>`.
- Rollback (`POST /api/v1/tasks/{id}/rollback`) cleanly discards the worktree and deletes the temporary branch without touching the operator's working directory.

### Layer 2: Strict NTFS Path Canonicalization & Protected-Path Guard
Every filesystem tool validates paths through `WorkspacePathGuard`:
1. Rejects null bytes, UNC prefixes (`\\`, `//`), drive switches, Windows reserved device names (`CON`, `PRN`, `AUX`, `NUL`, `COM1..9`, `LPT1..9`), and NTFS Alternate Data Streams (`:` anywhere after drive prefix).
2. Joins relative path against worktree root and resolves real NTFS targets using `Path.resolve()` + `os.path.realpath()` (resolving symlinks and directory junctions).
3. Verifies `resolved_path.is_relative_to(canonical_worktree_root)`.
4. Blocks writes to high-risk internal paths even inside the worktree: `.git/` (specifically preventing `.git/hooks/*` and `.git/config` tampering!), `.env`, `.env.*`, and native binaries (`.exe`, `.dll`, `.sys`).

### Layer 3: No Arbitrary Shell + Strict Executable Allowlist
- No `run_shell`, `powershell -Command`, or `cmd.exe /c` tool is exposed to agents.
- Process execution uses `subprocess` with `shell=False` against an explicit executable allowlist (`pytest`, `python -m pytest`, `cargo`, `npm.cmd`, `git`), validating flags against disallowed metacharacters or arbitrary code flags (e.g., blocking `python -c`, `node -e`, `git -c core.sshCommand=...`).
- Any command outside the standard test/verify allowlist requires explicit **Human Approval** (`execute_restricted_command`) showing the exact executable, argument array, and working directory.

### Layer 4: Win32 Job Object Process-Tree Containment
Every child process spawned by the Python Agent Runtime on Windows is bound to a dedicated **Win32 Job Object** (`kernel32.CreateJobObjectW`, `SetInformationJobObject`, `AssignProcessToJobObject`):
- `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`: Guarantees that when a tool times out, a task is cancelled, or Python crashes, Windows kernel immediately terminates the **entire child process tree** (preventing orphaned background runners).
- `JOB_OBJECT_LIMIT_JOB_MEMORY`: Caps per-tool process tree memory (default `2048 MB` on the 16 GB host).
- `JOB_OBJECT_LIMIT_ACTIVE_PROCESS`: Caps active child processes (default `16`) to stop fork bombs.
- `CREATE_NO_WINDOW`: Prevents console popups stealing focus on Windows.

### Layer 5: Sanitized Subprocess Environment & Secret Isolation
- Child tool processes receive a constructed minimal `env` dictionary containing only essential system/toolchain variables (`SYSTEMROOT`, `WINDIR`, `COMSPEC`, `PATHEXT`, `PATH`, `RUSTUP_HOME`, `CARGO_HOME`, `VIRTUAL_ENV`, `TEMP`/`TMP` redirected to `<worktree>\.agent-tmp`).
- `GEMINI_API_KEY`, `CONTROL_PLANE_INTERNAL_TOKEN`, and personal user environment secrets are **stripped** before process creation.

## 3. Network & API Hardening

- **Loopback Binding**: Both Rust (`8080`) and Python (`8090`) bind strictly to `127.0.0.1` by default, never `0.0.0.0` (preventing LAN exposure without explicit configuration).
- **Authenticated Internal IPC**: Every `/internal/v1/*` call between Rust and Python requires `X-Internal-Token` verified with constant-time comparison (`subtle::ConstantTimeEq` in Rust, `hmac.compare_digest` in Python).
- **Immutable Agent Permissions at Runtime**: Permission profiles are loaded and enforced by Rust and Python static code/migrations; no agent tool or endpoint exists by which an agent can alter `agents.allowed_tools_json` or `system_settings`.
