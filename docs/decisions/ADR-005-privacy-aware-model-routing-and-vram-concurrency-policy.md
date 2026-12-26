# ADR-005: Privacy-Aware Model Routing and 8GB VRAM Concurrency Policy

- **Status**: Accepted
- **Date**: 2026-12-26

## Context
The platform bridges cloud inference (**Google Gemini API**) and local GPU inference (**Ollama** on an **NVIDIA RTX 5060 Laptop GPU with 8 GB VRAM and 16 GB system RAM**). Workloads span public open-source code, internal projects, and strictly private local data.

## Problem
1. Unconditional cloud fallback on local model errors would leak private repository contents to an external API.
2. Concurrent local requests to different 5–7 GB models on an 8 GB GPU trigger repeated PCIe model unloading/reloading or system RAM spillover, degrading latency severely.

## Alternatives Considered
1. **Static per-agent provider binding (e.g., Builder always Ollama, Reviewer always Gemini)**: Violates provider independence and breaks offline or `restricted_local` workflows.
2. **Opportunistic fallback in either direction regardless of task metadata**: Convenient, but creates a severe data-exfiltration flaw when local Ollama times out on private code.
3. **Policy-Driven Router in Rust + Hard `restricted_local` Gate + Single-Concurrency Local VRAM Semaphore (Selected)**.

## Decision
Adopt **Alternative 3**:
- Every task carries `privacy_level` (`public` | `internal` | `restricted_local`).
- Both Rust `ModelRouter` and Python `GeminiProviderAdapter` enforce a hard block preventing `restricted_local` tasks from ever invoking Gemini—even on Ollama failure (`PRIVACY_POLICY_CLOUD_BLOCKED`).
- Configure `OLLAMA_MAX_CONCURRENT_REQUESTS = 1` (via `asyncio.Semaphore(1)`) and default local models to verified host-resident 4B–7B models (`qwen2.5-coder:7b` at 4.7 GB and `qwen3.5:4b` at 3.3 GB) with bounded `num_ctx = 16384`.
- Label all cloud USD calculations explicitly as **`Est.`** derived from configurable rate tables; record `NULL` when pricing is unconfigured.

## Trade-offs
- **Pros**: Zero accidental cloud data leakage; predictable 100%-GPU local inference speed on 8 GB VRAM; seamless operation even without a `GEMINI_API_KEY`.
- **Cons**: Multiple simultaneous local-only tasks queue behind the single local GPU semaphore rather than running in parallel.

## Consequences
- Routing policy is stored in `system_settings` / `provider_configs` and editable at runtime through `/api/v1/models/routing-policy`.
- Cross-provider pairing (e.g., `BUILDER` on Ollama `qwen2.5-coder:7b` or `gemini-2.5-flash`, `REVIEWER` on `gemini-2.5-pro`) is supported out-of-the-box for non-restricted tasks.
