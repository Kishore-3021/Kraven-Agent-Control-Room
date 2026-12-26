# Rust Control Plane (`services/control-plane`)

Authoritative control plane service built with **Axum**, **Tokio**, **SQLx (SQLite WAL)**, and **Tracing**.

## Responsibilities
- Exclusive owner of SQLite database (`data/control_room.db`) and numbered migrations (`migrations/`).
- Public REST API (`/api/v1/*`) and gapless real-time WebSocket stream (`/api/v1/ws?after_seq=<n>`).
- Authenticated internal callbacks (`/internal/v1/*` via `X-Internal-Token`).
- Task lifecycle orchestration, isolated Git worktree management, privacy-aware model routing, and human approval enforcement.

## Commands
```powershell
cargo fmt --all -- --check
cargo clippy --all-targets --all-features -- -D warnings
cargo test
cargo run
```
