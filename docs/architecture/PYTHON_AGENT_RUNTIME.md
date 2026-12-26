# Python Agent Runtime Architecture

## 1. Purpose

`services/agent-runtime` is the AI execution plane built with **Python 3.13**, **FastAPI**, **Pydantic v2**, and **AsyncIO**, managed reproducibly via **`uv`**. It executes bounded **BUILDER** and **REVIEWER** reasoning/tool loops inside isolated workspaces prepared by Rust, communicates with **Gemini** and **Ollama** through provider-independent interfaces, and streams structured telemetry back to the Rust Control Plane.

## 2. Package Structure

```text
services/agent-runtime/app/
├── main.py                  # FastAPI lifespan, internal auth middleware, routes
├── config/
│   └── settings.py          # Pydantic Settings (.env loader, limits, paths)
├── contracts/               # Strict Pydantic v2 schemas mirroring packages/contracts
│   ├── events.py
│   ├── execution.py
│   ├── providers.py
│   └── tools.py
├── execution/
│   ├── manager.py           # Active attempt registry, asyncio cancellation, heartbeats
│   ├── emitter.py           # Batched/ordered async event client -> Rust /internal/v1/events
│   └── approval_waiter.py   # Coroutine suspension & resumption for human approvals
├── agents/
│   ├── base.py              # Bounded turn loop, budget check, structured summary extraction
│   ├── builder/             # BUILDER prompts, planner, implementation & test runner, report builder
│   └── reviewer/            # REVIEWER independent prompt, diff analyzer, verification runner, rubric validator
├── providers/
│   ├── base.py              # Abstract LLMProvider interface & normalized error hierarchy
│   ├── gemini/              # Google Gemini adapter (google-genai SDK, structured JSON & tool calls)
│   └── ollama/              # Local Ollama HTTP adapter (httpx.AsyncClient + VRAM asyncio.Semaphore)
├── tools/
│   ├── registry.py          # Role-scoped tool catalog & JSON Schema argument validation
│   ├── filesystem.py        # Canonicalized workspace-jailed read/write/edit/list/search tools
│   ├── git_tools.py         # Safe git status/diff/log inside assigned worktree
│   ├── test_runner.py       # Allowlisted test/lint command runner (pytest, cargo, npm.cmd)
│   └── win32_job.py         # ctypes Win32 Job Object wrapper (kill-on-close, memory/process caps)
├── memory/
│   └── adapter.py           # Formats Rust-supplied project/private memory & proposes candidate memories
└── evaluations/
    └── harness.py           # Offline & deterministic evaluation benchmark suite
```

## 3. Bounded Execution Loop

Every dispatched attempt (`AttemptExecutionRequest`) executes inside `ExecutionManager.run_attempt()` under five hard guardrails:

1. **Wall-Clock Deadline**: Wrapped in `asyncio.timeout(request.timeout_seconds)`.
2. **Turn Cap**: `for turn in range(1, request.max_turns + 1)`—prevents runaway tool loops. If an agent reaches `max_turns - 1`, the system injects a finalization directive forcing the agent to emit its structured terminal report based on evidence collected so far.
3. **Cost / Token Budget Check**: Tracks cumulative tokens and estimated USD cost across turns; aborts cleanly with `BUDGET_EXCEEDED` if `request.budget_usd` is surpassed.
4. **Privacy Defense-in-Depth**: Before invoking `GeminiProviderAdapter`, asserts `request.privacy_level != "restricted_local"`. Even if misconfigured upstream, Python refuses to transmit restricted task content to an external endpoint.
5. **No Hidden Chain-of-Thought Persistence**: Prompts instruct models to produce concise, structured `decision_summary` fields (`<= 280 chars`) alongside tool invocations or findings. Provider thinking tokens (if returned by Gemini 2.5 or Qwen3 thinking models) are counted in token usage telemetry but stripped/excluded from persisted decision summaries.

## 4. Graceful Shutdown & Cancellation

When Rust sends `POST /internal/v1/executions/{attempt_id}/cancel` or when FastAPI shuts down:
- `ExecutionManager` cancels the attempt's `asyncio.Task`.
- `finally` blocks close all open Win32 Job Objects associated with that `attempt_id`, guaranteeing child processes (`pytest`, `cargo`, `node`, `git`) cannot outlive the attempt.
- A terminal `attempt.cancelled` callback is delivered to Rust.
