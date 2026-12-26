# Local Deployment & Service Startup Guide (Windows)

> **Status Note**: All three runtime tiers (`services/control-plane`, `services/agent-runtime`, `apps/control-room`) and Windows PowerShell automation scripts (`infra/scripts/setup.ps1`, `check.ps1`, `dev.ps1`) are implemented and verified.

## 1. Prerequisites (Verified on Host)

- **OS**: Windows 10/11 x64
- **Git**: `>= 2.40` (Verified: `2.56.1.windows.1`)
- **Rust**: `>= 1.85` via `rustup` (Verified: `1.98.1`)
- **Python & `uv`**: Python `>= 3.12` + `uv` (Verified: Python `3.13.17`, `uv 0.14.0`)
- **Node.js & npm**: Node `>= 20` (Verified: Node `v26.13.1`, `npm.cmd 12.2.3`)
- **Ollama**: `>= 0.30` (Verified: `0.40.21`) with at least one coding/reasoning model (`qwen2.5-coder:7b` and `qwen3.5:4b` already installed locally)

## 2. Environment Configuration

1. Copy `.env.example` to `.env` at the repository root:
   ```powershell
   Copy-Item ".env.example" ".env"
   ```
2. Edit `.env`:
   - Set a unique 32+ character `CONTROL_PLANE_INTERNAL_TOKEN`.
   - Optionally set `GEMINI_API_KEY=<your-google-ai-studio-key>` (leave blank to run 100% locally via Ollama).
   - Confirm `OLLAMA_DEFAULT_BUILDER_MODEL=qwen2.5-coder:7b` and `OLLAMA_DEFAULT_REVIEWER_MODEL=qwen3.5:4b` match `ollama list`.

## 3. Dependency Installation & Database Migration (Phase 2+)

Each tier remains independently installable and runnable without Docker:

```powershell
# 1. Python Agent Runtime (creates isolated .venv via uv)
Push-Location "services\agent-runtime"
uv sync --all-extras
Pop-Location

# 2. Frontend Control Room (use npm.cmd to bypass PowerShell .ps1 policy)
Push-Location "apps\control-room"
npm.cmd install
Pop-Location

# 3. Rust Control Plane (builds binary; embedded SQLx migrations run automatically on startup or via CLI flag)
Push-Location "services\control-plane"
cargo build
Pop-Location
```

## 4. Independent Service Startup

Open three terminals (or use `powershell -ExecutionPolicy Bypass -File .\infra\scripts\dev.ps1` once created in Phase 2):

1. **Ensure Local Ollama Daemon is Running** (Port `11434`):
   ```powershell
   ollama list
   ```
2. **Start Rust Control Plane** (`http://127.0.0.1:8080` — applies SQLite migrations automatically into `data/control_room.db`):
   ```powershell
   Push-Location "services\control-plane"
   cargo run
   Pop-Location
   ```
3. **Start Python Agent Runtime** (`http://127.0.0.1:8090`):
   ```powershell
   Push-Location "services\agent-runtime"
   uv run python -m app.main
   Pop-Location
   ```
4. **Start React Control Room** (`http://127.0.0.1:5173`):
   ```powershell
   Push-Location "apps\control-room"
   npm.cmd run dev
   Pop-Location
   ```
