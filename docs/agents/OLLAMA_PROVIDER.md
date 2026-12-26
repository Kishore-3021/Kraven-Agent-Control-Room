# Local Ollama Provider Adapter Specification

## 1. Overview

`services/agent-runtime/app/providers/ollama/` integrates directly with the local Ollama HTTP daemon (`http://127.0.0.1:11434` by default) over async `httpx.AsyncClient` without heavyweight third-party wrappers.

## 2. Hardware Optimization for RTX 5060 (8 GB VRAM) & 16 GB RAM

On the target **ASUS TUF F16 (8 GB VRAM, 16 GB RAM)**, loading multiple 7B–9B models simultaneously causes Ollama to evict weights over PCIe or spill layers to system RAM, dropping throughput by 5x–10x. The adapter enforces three hardware-aware optimizations:

1. **Single-Concurrency Local Semaphore (`OLLAMA_MAX_CONCURRENT_REQUESTS=1`)**: Serializes local inference requests inside an `asyncio.Semaphore(1)` so two concurrent tasks never fight for the 8 GB framebuffer.
2. **VRAM-Friendly Model Defaults (Verified Installed on Host)**:
   - Default `BUILDER`: `qwen2.5-coder:7b` (`~4.7 GB` — fits 100% in 8 GB VRAM with 16K KV cache quantized/bounded).
   - Default `REVIEWER` (local mode): `qwen3.5:4b` (`~3.3 GB`) or `qwen2.5-coder:7b` (reusing `qwen2.5-coder:7b` avoids model-swap latency entirely when memory is tight; operator can switch freely among discovered models such as `gemma3:latest`, `qwen3:8b`, `qwen3.5:9b`, `qwen3.5:2b`).
3. **Bounded Context Window (`num_ctx`) & `keep_alive`**:
   - Explicitly sets `"options": {"num_ctx": 16384, "temperature": 0.1}` (configurable) rather than letting models allocate 32K–128K KV caches that overflow 8 GB VRAM.
   - Configures `"keep_alive": "10m"` so consecutive Builder -> Reviewer turns reuse hot weights in GPU memory.

## 3. Daemon Endpoints Used

- `GET /api/tags` — Discovers installed local models, parameter sizes, quantization levels, and byte sizes for the **Models** dashboard.
- `GET /api/ps` — Reports models currently resident in VRAM/RAM (`size_vram` vs `size`), displayed live in the Control Room health strip!
- `POST /api/chat` (`stream: false` with JSON schema `"format": <json_schema>` and native `"tools"` support; fallback JSON-envelope parser for models without native tool-call support).

## 4. Failure & Recovery Handling

- **Daemon Offline (`ConnectError`)**: Reports `status = "offline"` with clear remediation (`ollama serve`); never crashes Python runtime or Rust Control Plane.
- **Model Not Pulled (`HTTP 404 model not found`)**: Reports `MODEL_NOT_INSTALLED` naming the missing tag and listing available `/api/tags` alternatives.
- **Malformed JSON Output**: Local quantized models occasionally emit markdown code fences around JSON; the adapter strips outer fences deterministically, validates against Pydantic v2 schema, and allows at most **1 corrective schema-repair prompt** before failing cleanly with `INVALID_AGENT_RESPONSE`.
