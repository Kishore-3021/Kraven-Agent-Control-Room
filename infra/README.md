# Infrastructure & Local Automation (`infra/`)

Provides native Windows PowerShell automation scripts (`infra/scripts/`) and optional container references (`infra/docker/`).

## Windows Developer Scripts

Invoke from the repository root (`powershell -ExecutionPolicy Bypass -File ...`):

- `infra/scripts/setup.ps1` — Copies `.env.example` to `.env` (if missing), installs Python `uv` environment, installs frontend `npm.cmd` packages, and compiles the Rust Control Plane.
- `infra/scripts/check.ps1` — Runs all static checks and automated unit/integration test suites across Rust, Python, and React.
- `infra/scripts/dev.ps1` — Launches the Rust Control Plane (`8080`), Python Agent Runtime (`8090`), and React Control Room (`5173`) locally.
