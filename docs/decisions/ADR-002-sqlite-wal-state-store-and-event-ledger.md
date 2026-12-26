# ADR-002: SQLite WAL State Store and Monotonic Event Ledger

- **Status**: Accepted
- **Date**: 2026-12-26

## Context
The platform runs locally on a single Windows workstation (16 GB RAM, NVMe SSD) without Docker or external database servers required, yet must support concurrent dashboard reads, real-time WebSocket event streaming, reconnect catch-up, and normalized relational integrity across 12 entity types.

## Problem
How to persist authoritative task state, relational audit records, and ordered real-time events reliably without external infrastructure dependencies or lost WebSocket messages during browser reconnects.

## Alternatives Considered
1. **In-memory event bus + JSON files on disk**: Trivial setup, but prone to corruption on crash, lacks relational integrity, and cannot query historical analytics or filter events efficiently.
2. **Embedded SQLite with default rollback journal**: Readers block writers and vice versa, causing `SQLITE_BUSY` contention during live telemetry bursts.
3. **SQLite in WAL mode with SQLx migrations + monotonic `events.seq` ledger (Selected)**: Single local `.db` file with Write-Ahead Logging (`WAL`), `foreign_keys = ON`, `busy_timeout = 5000`, and transactional domain-mutation + event-append commits.

## Decision
Adopt **Alternative 3**:
- Use `sqlx` (bundled SQLite) with numbered SQL migrations creating all 12 normalized tables.
- Assign every event an `INTEGER PRIMARY KEY AUTOINCREMENT` (`seq`) alongside a globally unique `event_id`.
- Commit domain state changes and their corresponding `events` rows inside the same `BEGIN IMMEDIATE` transaction before broadcasting to WebSocket subscribers.

## Trade-offs
- **Pros**: Zero external daemon setup; ACID durability; readers never block the writer; WebSocket clients achieve gapless replay simply by reconnecting with `?after_seq=<last_seen_seq>`.
- **Cons**: Single concurrent writer per SQLite database requires keeping write transactions short (no network/LLM I/O inside an open SQL transaction).

## Consequences
- All database access is encapsulated in `services/control-plane/src/database/` repositories.
- Rust never holds a SQLite transaction open across an HTTP call to Python.
