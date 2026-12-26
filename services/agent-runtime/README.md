# Python Agent Runtime (`services/agent-runtime`)

Stateless AI agent execution plane built with **FastAPI**, **Pydantic v2**, **AsyncIO**, **`google-genai`**, and **`httpx`**.

## Responsibilities
- Executes bounded **BUILDER** and **REVIEWER** task attempts dispatched by the Rust Control Plane.
- Enforces Windows workspace containment (NTFS path canonicalization, executable allowlisting, Win32 Job Objects).
- Integrates Google Gemini API and local Ollama HTTP API behind provider-independent interfaces.
- Streams real-time observability callbacks to Rust (`/internal/v1/*`).

## Commands
```powershell
uv sync --all-extras
uv run ruff check .
uv run pytest
uv run python -m app.main
```
