# Google Gemini Provider Adapter Specification

## 1. Overview

`services/agent-runtime/app/providers/gemini/` implements the `LLMProvider` interface for Google Gemini models using the maintained **`google-genai`** Python SDK (`genai.Client` async interface `client.aio.models.generate_content`).

## 2. Credential Security

- `GEMINI_API_KEY` is read exclusively from server-side environment variables by `services/agent-runtime` (and checked for boolean presence if needed).
- The API key is **never** stored in SQLite, **never** logged in tracing/uvicorn output, **never** passed into child tool subprocess environments, and **never** returned in any REST or WebSocket payload.
- If `GEMINI_API_KEY` is empty or unset:
  - Health endpoint reports `{"status": "unconfigured", "configured": false, "reason": "GEMINI_API_KEY not set in environment"}`.
  - System remains 100% operational using local Ollama models.

## 3. Supported Capabilities

- **Default Models**:
  - `gemini-2.5-pro`: Complex architecture, multi-file debugging, and independent `REVIEWER` evaluations.
  - `gemini-2.5-flash`: Fast iterative `BUILDER` coding turns and structured tool invocations.
  - Operator may configure any valid Gemini model ID in the **Models** dashboard.
- **Structured Outputs & Tool Calling**:
  - Uses native `FunctionDeclaration` tool schemas for bounded workspace tool calls.
  - Uses `response_mime_type="application/json"` + Pydantic `response_schema` for terminal `BuilderExecutionReport` and `ReviewerEvaluationReport` generation, validating responses strictly before returning.
- **Telemetry Extraction**:
  - Captures wall-clock `latency_ms`, `prompt_tokens`, `completion_tokens`, `thinking_tokens` (when present), `total_tokens`, and `finish_reason`.
  - Strips internal model thought blocks from persisted `decision_summary` fields so only concise, operator-readable action rationales are stored.

## 4. Error Mapping

| Upstream Condition | Normalized Error Code | Retryable? |
| :--- | :--- | :--- |
| `GEMINI_API_KEY` missing | `PROVIDER_UNCONFIGURED` | No |
| HTTP 401 / 403 Invalid Key | `PROVIDER_AUTH_FAILED` | No |
| HTTP 429 Resource Exhausted | `PROVIDER_RATE_LIMITED` | Yes (bounded, respects `Retry-After` up to timeout) |
| HTTP 500 / 503 Unavailable | `PROVIDER_UNAVAILABLE` | Yes (max 2 retries) |
| `asyncio.TimeoutError` | `PROVIDER_TIMEOUT` | Yes (1 retry if deadline permits) |
| Safety block / empty candidate | `PROVIDER_OUTPUT_BLOCKED` | No |
| Pydantic schema mismatch | `INVALID_AGENT_RESPONSE` | 1 structured repair retry, then fail |
