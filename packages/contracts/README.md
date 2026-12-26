# Cross-Service Architectural Contracts

`packages/contracts` is the canonical schema registry shared across:
1. **React Control Room** (`apps/control-room/src/types/`)
2. **Rust Control Plane** (`services/control-plane/src/api/` & domain models)
3. **Python Agent Runtime** (`services/agent-runtime/app/contracts/`)

## Contents

### OpenAPI 3.1 Specifications (`openapi/`)
- [`control-plane.openapi.yaml`](./openapi/control-plane.openapi.yaml) — Authoritative REST API (`/api/v1/*`), WebSocket upgrade (`/api/v1/ws`), and internal runtime callbacks (`/internal/v1/*`) exposed by the Rust Control Plane (`127.0.0.1:8080`).
- [`agent-runtime.openapi.yaml`](./openapi/agent-runtime.openapi.yaml) — Authenticated internal execution and provider-probe endpoints (`/internal/v1/*`) exposed by the Python Agent Runtime (`127.0.0.1:8090`).

### JSON Schemas (`json-schema/`, Draft 2020-12)
- [`event-envelope.schema.json`](./json-schema/event-envelope.schema.json) — Canonical observability event persisted in SQLite `events` and broadcast over WebSocket.
- [`task-execution.schema.json`](./json-schema/task-execution.schema.json) — `AttemptExecutionRequest`, `BuilderExecutionReport`, and `ReviewerEvaluationReport` collaboration contracts.
- [`model-routing.schema.json`](./json-schema/model-routing.schema.json) — Privacy-aware routing rules, fallback flags, and provider configurations.

### Example Payloads (`examples/`)
- [`task-create-request.json`](./examples/task-create-request.json)
- [`builder-report.json`](./examples/builder-report.json)
- [`reviewer-findings.json`](./examples/reviewer-findings.json)
- [`websocket-event.json`](./examples/websocket-event.json)

## Versioning & Change Discipline

Breaking changes to required fields, enum literals, or endpoint paths require updating these specifications, updating matching Rust/Python/TypeScript types in lockstep, and passing contract validation tests.
