# Model Routing Policy Specification

Canonical JSON Schema: [`packages/contracts/json-schema/model-routing.schema.json`](../../packages/contracts/json-schema/model-routing.schema.json).

## 1. Decision Dimensions

The **Rust Control Plane** (`services/control-plane/src/models/`) evaluates routing deterministically before every `task_attempt` across seven inputs:

1. **Operator Override (`preferred_provider` / `preferred_model`)**: Explicit per-task or dashboard override takes precedence **unless** blocked by Privacy Classification.
2. **Privacy Classification (`privacy_level`)**:
   - `restricted_local`: **Hard Pin to `ollama`**. Cloud routing and cloud fallback are unconditionally prohibited.
   - `internal` / `public`: Eligible for `gemini` or `ollama` per policy rules.
3. **Agent Role & Task Complexity (`role` + `complexity_hint`)**:
   - `complex` tasks or `REVIEWER` independent verification default to `gemini` (`gemini-2.5-pro`) when cloud is configured and healthy—giving strong cross-provider adversarial independence when `BUILDER` runs on local Ollama or `gemini-2.5-flash`.
   - `lightweight` tasks and local file exploration default to `ollama` (`qwen2.5-coder:7b` for `BUILDER`, `qwen3.5:4b` for `REVIEWER` / fast checks).
4. **Provider Health & Credential Presence**: Cached health status (`healthy`, `degraded`, `unconfigured`, `offline`). If `GEMINI_API_KEY` is unset, `gemini` status is `unconfigured` and non-overridden tasks route cleanly to `ollama`.
5. **Budget & Quota Remaining**: Compares `tasks.spent_est_usd` (and daily global spend cap) against `budget_usd`. When cloud budget is exhausted and `fallback_to_local_on_budget == true`, routes to `ollama`.
6. **Latency Target**: Tracks rolling p50/p95 `latency_ms` from `model_requests` to surface degraded providers.
7. **Local Hardware / 8GB VRAM Availability**: Tracks active local inference attempts so the RTX 5060 (8GB VRAM) never thrushes trying to load two 5–7GB models simultaneously.

## 2. Default Routing Table (Configurable via UI & API)

| Agent Role | Task Complexity | Privacy = `public` / `internal` (Gemini Configured) | Privacy = `public` / `internal` (Gemini Unconfigured) | Privacy = `restricted_local` |
| :--- | :--- | :--- | :--- | :--- |
| `BUILDER` | `lightweight` | `ollama` (`qwen2.5-coder:7b`) | `ollama` (`qwen2.5-coder:7b`) | `ollama` (`qwen2.5-coder:7b`) |
| `BUILDER` | `standard` | `gemini` (`gemini-2.5-flash`) or `ollama` (`qwen2.5-coder:7b`) | `ollama` (`qwen2.5-coder:7b`) | `ollama` (`qwen2.5-coder:7b`) |
| `BUILDER` | `complex` | `gemini` (`gemini-2.5-pro`) | `ollama` (`qwen2.5-coder:7b`) | `ollama` (`qwen2.5-coder:7b`) |
| `REVIEWER` | `lightweight` / `standard` | `gemini` (`gemini-2.5-flash`) | `ollama` (`qwen3.5:4b`) | `ollama` (`qwen3.5:4b`) |
| `REVIEWER` | `complex` | `gemini` (`gemini-2.5-pro`) | `ollama` (`qwen3.5:9b` or `qwen2.5-coder:7b`) | `ollama` (`qwen2.5-coder:7b`) |

## 3. Failure, Retry & Fallback Rules

- **Timeouts**: Default `90s` for Gemini, `120s` for Ollama (accounts for cold model load from NVMe SSD into RTX 5060 VRAM).
- **Bounded Retries**: Maximum `2` retries with jittered backoff (`1s`, `3s`) **only** on transient errors (`HTTP 429`, `502`, `503`, `504`, connection reset). Invalid schema or `401/403` errors fail immediately (`0` retries).
- **Explicit Fallback Eligibility**:
  - `gemini -> ollama`: Allowed when `policy.allow_cloud_to_local_fallback == true` and Ollama is `healthy`. Emits `model.fallback_triggered`.
  - `ollama -> gemini`: Allowed **ONLY** when `policy.allow_local_to_cloud_fallback == true` **AND** `task.privacy_level != 'restricted_local'`. If `task.privacy_level == 'restricted_local'`, local failure fails closed with `PRIVACY_POLICY_CLOUD_BLOCKED`—private code/data is **never** leaked to cloud inference on local error.

## 4. Usage & Cost Accounting Integrity

- **Token Counts**: Recorded directly from Gemini `usage_metadata` (`prompt_token_count`, `candidates_token_count`, `thoughts_token_count`) and Ollama response fields (`prompt_eval_count`, `eval_count`).
- **Cost Labeling**:
  - Local Ollama requests record `estimated_cost_usd = 0.0`, `is_cost_estimate = 0` (local compute).
  - Gemini requests compute `estimated_cost_usd` from configurable per-1M token rate tables in `provider_configs.pricing_json` and set `is_cost_estimate = 1`. In the dashboard, all cloud USD figures carry an explicit **`Est.`** badge; if a custom/unknown model ID has no configured rate entry, `estimated_cost_usd` is stored as `NULL` and displayed as `N/A (unpriced model)` rather than inventing `$0.00`.
