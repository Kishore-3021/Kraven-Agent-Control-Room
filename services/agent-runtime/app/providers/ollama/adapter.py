"""Local Ollama HTTP API adapter optimized for 8 GB VRAM single-concurrency execution."""

from __future__ import annotations

import asyncio
import time
from typing import Any

import httpx

from app.config.settings import RuntimeSettings
from app.contracts.providers import (
    ChatTurn,
    InvalidAgentResponseError,
    ModelInvocationResult,
    ProviderError,
    ProviderUnavailableError,
)
from app.providers.base import LLMProvider, extract_json_object


class OllamaProviderAdapter(LLMProvider):
    provider_id = "ollama"

    def __init__(
        self,
        settings: RuntimeSettings,
        *,
        transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        self._settings = settings
        self._base_url = settings.ollama_base_url.rstrip("/")
        self._transport = transport
        # 8 GB VRAM RTX 5060 guard: serialize local Ollama generation calls
        self._vram_semaphore = asyncio.Semaphore(settings.ollama_max_concurrent_requests)

    def _make_client(self, timeout_seconds: float) -> httpx.AsyncClient:
        return httpx.AsyncClient(
            base_url=self._base_url,
            timeout=httpx.Timeout(timeout_seconds, connect=5.0),
            transport=self._transport,
        )

    async def health_check(self) -> dict[str, Any]:
        try:
            async with self._make_client(5.0) as client:
                tags_resp = await client.get("/api/tags")
                tags_resp.raise_for_status()
                tags_data = tags_resp.json()

                available_models = [
                    {
                        "name": m.get("name", "unknown"),
                        "size_bytes": int(m.get("size", 0)),
                        "parameter_size": (m.get("details") or {}).get("parameter_size"),
                        "quantization_level": (m.get("details") or {}).get("quantization_level"),
                    }
                    for m in tags_data.get("models", [])
                ]

                loaded_models: list[dict[str, Any]] = []
                ps_resp = await client.get("/api/ps")
                if ps_resp.is_success:
                    for m in ps_resp.json().get("models", []):
                        loaded_models.append(
                            {
                                "name": m.get("name", "unknown"),
                                "size_vram_bytes": int(m.get("size_vram", 0)),
                            }
                        )

                return {
                    "status": "healthy",
                    "base_url": self._base_url,
                    "available_models": available_models,
                    "loaded_models": loaded_models,
                }
        except Exception as exc:
            return {
                "status": "offline",
                "base_url": self._base_url,
                "available_models": [],
                "loaded_models": [],
                "detail": str(exc),
            }

    async def generate_json(
        self,
        *,
        model_name: str,
        privacy_level: str,  # noqa: ARG002 - local inference permits all privacy tiers
        messages: list[ChatTurn],
        json_schema: dict[str, Any],
        timeout_seconds: int | None = None,
    ) -> ModelInvocationResult:
        effective_timeout = float(timeout_seconds or self._settings.ollama_timeout_seconds)
        chat_messages = [{"role": m.role, "content": m.content} for m in messages]

        async with self._vram_semaphore:
            # Dynamic 8 GB VRAM KV-cache budget: cap 9B+ models at 8192 ctx to prevent PCIe spill
            is_large = any(tag in model_name.lower() for tag in (":9b", ":14b", ":12b"))
            num_ctx = 8192 if is_large else 16384
            for attempt_idx in range(2):
                started = time.perf_counter()
                payload: dict[str, Any] = {
                    "model": model_name,
                    "messages": chat_messages,
                    "stream": False,
                    "format": "json",
                    "keep_alive": self._settings.ollama_keep_alive,
                    "options": {
                        "temperature": 0.1,
                        "num_ctx": num_ctx,
                    },
                }
                # Disable prolonged hidden reasoning mode on Qwen3 models when supported
                if model_name.startswith("qwen3"):
                    payload["think"] = False

                try:
                    async with self._make_client(effective_timeout) as client:
                        resp = await client.post("/api/chat", json=payload)

                    if resp.status_code == 404:
                        raise ProviderError(
                            "MODEL_NOT_INSTALLED",
                            f"Local Ollama model '{model_name}' is not installed.",
                            retryable=False,
                        )
                    resp.raise_for_status()
                    data = resp.json()
                except ProviderError:
                    raise
                except httpx.TimeoutException as exc:
                    raise ProviderUnavailableError(
                        "PROVIDER_TIMEOUT",
                        f"Local Ollama inference timed out after {int(effective_timeout)}s",
                        retryable=False,
                    ) from exc
                except httpx.HTTPError as exc:
                    raise ProviderUnavailableError(
                        "OLLAMA_UNREACHABLE",
                        f"Failed communicating with local Ollama daemon at {self._base_url}: {exc}",
                        retryable=False,
                    ) from exc

                latency_ms = int((time.perf_counter() - started) * 1000)
                raw_text = ((data.get("message") or {}).get("content") or "").strip()

                try:
                    parsed = extract_json_object(raw_text)
                except InvalidAgentResponseError:
                    if attempt_idx == 0:
                        req_keys = list(json_schema.get("properties", {}).keys())
                        chat_messages.append({"role": "assistant", "content": raw_text})
                        chat_messages.append(
                            {
                                "role": "user",
                                "content": (
                                    "Invalid JSON output. Reply ONLY with a valid JSON object "
                                    f"containing required fields: {req_keys}."
                                ),
                            }
                        )
                        continue
                    raise

                prompt_tokens = data.get("prompt_eval_count")
                completion_tokens = data.get("eval_count")
                total_tokens = (
                    (int(prompt_tokens) + int(completion_tokens))
                    if prompt_tokens is not None and completion_tokens is not None
                    else None
                )

                return ModelInvocationResult(
                    provider="ollama",
                    model_name=model_name,
                    latency_ms=latency_ms,
                    prompt_tokens=int(prompt_tokens) if prompt_tokens is not None else None,
                    completion_tokens=(
                        int(completion_tokens) if completion_tokens is not None else None
                    ),
                    thinking_tokens=None,
                    total_tokens=total_tokens,
                    raw_text=raw_text,
                    parsed_payload=parsed,
                )

        raise InvalidAgentResponseError("Ollama failed producing valid JSON after repair attempt")
