# Troubleshooting Guide

## 1. Windows PowerShell Blocks `npm` (`PSSecurityException: UnauthorizedAccess`)

- **Symptom**: Running `npm install` or `npm run dev` in Windows PowerShell 5.1 fails with `File C:\Program Files\nodejs\npm.ps1 cannot be loaded because running scripts is disabled on this system`.
- **Root Cause**: Windows default PowerShell ExecutionPolicy (`Restricted`) blocks `.ps1` wrapper shims while allowing native `.cmd` batch shims.
- **Resolution**:
  - Invoke `npm.cmd` explicitly (`npm.cmd install`, `npm.cmd run dev`), **or**
  - Run repo PowerShell helper scripts via `powershell -ExecutionPolicy Bypass -File .\infra\scripts\<script>.ps1`. All platform tooling and agent test runners invoke `npm.cmd` directly so system ExecutionPolicy changes are never required.

## 2. Spaces in Workspace Path (`x:\Multi agents`)

- **Symptom**: External CLI tools split arguments at `x:\Multi` and `agents`.
- **Resolution**: Always double-quote workspace paths in PowerShell (`"x:\Multi agents"`). Internally, Rust `std::process::Command` and Python `subprocess` (`shell=False`) pass argv arrays directly to Win32 `CreateProcessW`, avoiding shell word-splitting pitfalls.

## 3. Ollama Slow Throughput or High System RAM Usage on RTX 5060 (8 GB VRAM)

- **Symptom**: Local model generation drops below 5 tokens/sec or system RAM spikes toward 16 GB.
- **Diagnosis**: Run `ollama ps` to inspect the `PROCESSOR` column (`100% GPU` vs `CPU/GPU` split). Models larger than ~5.5 GB (or >16K `num_ctx` KV caches) spill layers across PCIe into system RAM.
- **Resolution**:
  - Prefer 4B–7B Q4 quantized models (`qwen2.5-coder:7b` at 4.7 GB, `qwen3.5:4b` at 3.3 GB, `gemma3:latest` at 3.4 GB).
  - Keep `OLLAMA_MAX_CONCURRENT_REQUESTS=1` so Builder and Reviewer never load two heavy models simultaneously.

## 4. `401 Unauthorized` Between Rust Control Plane and Python Agent Runtime

- **Symptom**: Dashboard shows `Agent Runtime: Auth Error` or `/internal/v1/*` logs `security.auth_failed`.
- **Resolution**: Ensure both `services/control-plane` and `services/agent-runtime` load the exact same `.env` file and `CONTROL_PLANE_INTERNAL_TOKEN` has no trailing whitespace differences.

## 5. Git Worktree Cleanup Lock on Windows

- **Symptom**: Rolling back a cancelled task reports `PermissionDenied` removing a file in `data/workspaces/<task_id>`.
- **Root Cause**: NTFS denies file deletion while an active process handle or antivirus scanner holds an open descriptor.
- **Resolution**: Win32 Job Object closure terminates child tool handles immediately; if Windows Defender holds a transient scan lock, Rust's worktree cleaner retries with short backoff (`100ms, 300ms, 1000ms`) and surfaces a clear `Retry Cleanup` button in the Task view if an external editor still has the folder open.
