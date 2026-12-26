"""Google Gemini API adapter using the official google-genai SDK."""

from __future__ import annotations

import asyncio
import time
from typing import Any

from google import genai
from google.genai import errors as genai_errors
from google.genai import types

from app.config.settings import RuntimeSettings
from app.contracts.providers import (
    ChatTurn,
    InvalidAgentResponseError,
    ModelInvocationResult,
    PrivacyPolicyBlockedError,
    ProviderError,
    ProviderUnavailableError,
    ProviderUnconfiguredError,
)
from app.providers.base import LLMProvider, extract_json_object


class GeminiProviderAdapter(LLMProvider):
    provider_id = "gemini"

    def __init__(
        self,
        settings: RuntimeSettings,
        *,
        client_override: Any | None = None,
    ) -> None:
        self._settings = settings
        self._client_override = client_override

    def _get_client(self) -> Any:
        if self._client_override is not None:
            return self._client_override
        key = self._settings.gemini_api_key.strip()
        if not key:
            raise ProviderUnconfiguredError(
                "GEMINI_API_KEY is not configured in the server environment."
            )
        return genai.Client(api_key=key)

    async def health_check(self) -> dict[str, Any]:
        if not self._settings.gemini_configured and self._client_override is None:
            return {
                "status": "unconfigured",
                "configured": False,
                "default_model": self._settings.gemini_default_model,
                "detail": "GEMINI_API_KEY environment variable is unset",
            }
        return {
            "status": "healthy",
            "configured": True,
            "default_model": self._settings.gemini_default_model,
            "detail": None,
        }

    async def generate_json(
        self,
        *,
        model_name: str,
        privacy_level: str,
        messages: list[ChatTurn],
        json_schema: dict[str, Any],
        timeout_seconds: int | None = None,
    ) -> ModelInvocationResult:
        # Defense-in-depth hard privacy gate: NEVER transmit restricted_local data to cloud
        if privacy_level == "restricted_local":
            raise PrivacyPolicyBlockedError(
                "Defense-in-depth block: restricted_local data cannot be sent to Gemini."
            )

        client = self._get_client()
        system_parts = [m.content for m in messages if m.role == "system"]
        contents: list[types.Content] = []
        for m in messages:
            if m.role == "system":
                continue
            role = "model" if m.role == "assistant" else "user"
            contents.append(types.Content(role=role, parts=[types.Part.from_text(text=m.content)]))

        config = types.GenerateContentConfig(
            system_instruction="\n\n".join(system_parts) if system_parts else None,
            temperature=0.1,
            response_mime_type="application/json",
        )

        effective_timeout = timeout_seconds or self._settings.gemini_timeout_seconds
        max_attempts = 1 + max(0, self._settings.gemini_max_retries)
        last_err: ProviderError | None = None

        for attempt_idx in range(max_attempts):
            started = time.perf_counter()
            try:
                async with asyncio.timeout(effective_timeout):
                    response = await client.aio.models.generate_content(
                        model=model_name,
                        contents=contents,
                        config=config,
                    )
                latency_ms = int((time.perf_counter() - started) * 1000)
                raw_text = (getattr(response, "text", None) or "").strip()
                parsed = extract_json_object(raw_text)

                usage = getattr(response, "usage_metadata", None)
                prompt_tokens = getattr(usage, "prompt_token_count", None) if usage else None
                completion_tokens = (
                    getattr(usage, "candidates_token_count", None) if usage else None
                )
                thinking_tokens = getattr(usage, "thoughts_token_count", None) if usage else None
                total_tokens = getattr(usage, "total_token_count", None) if usage else None

                return ModelInvocationResult(
                    provider="gemini",
                    model_name=model_name,
                    latency_ms=latency_ms,
                    prompt_tokens=prompt_tokens,
                    completion_tokens=completion_tokens,
                    thinking_tokens=thinking_tokens,
                    total_tokens=total_tokens,
                    raw_text=raw_text,
                    parsed_payload=parsed,
                )

            except InvalidAgentResponseError as exc:
                if attempt_idx == 0:
                    schema_keys = list(json_schema.get("properties", {}).keys())
                    repair_msg = (
                        "Your previous output was not valid JSON. "
                        f"Return ONLY a JSON object with keys: {schema_keys}."
                    )
                    contents.append(
                        types.Content(
                            role="user",
                            parts=[types.Part.from_text(text=repair_msg)],
                        )
                    )
                    last_err = exc
                    continue
                raise
            except TimeoutError as exc:
                last_err = ProviderUnavailableError(
                    "PROVIDER_TIMEOUT",
                    f"Gemini request timed out after {effective_timeout}s",
                    retryable=True,
                )
                if attempt_idx + 1 >= max_attempts:
                    raise last_err from exc
            except genai_errors.APIError as exc:
                code_num = getattr(exc, "code", 500) or 500
                if code_num in (401, 403):
                    raise ProviderError(
                        "PROVIDER_AUTH_FAILED",
                        f"Gemini authentication failed (HTTP {code_num})",
                        retryable=False,
                    ) from exc
                if code_num == 429:
                    last_err = ProviderUnavailableError(
                        "PROVIDER_RATE_LIMITED",
                        "Gemini rate limit or quota exceeded (HTTP 429)",
                        retryable=True,
                    )
                else:
                    last_err = ProviderUnavailableError(
                        "PROVIDER_UNAVAILABLE",
                        f"Gemini API error (HTTP {code_num}): {exc}",
                        retryable=code_num >= 500,
                    )
                if not last_err.retryable or attempt_idx + 1 >= max_attempts:
                    raise last_err from exc
            except ProviderError:
                raise
            except Exception as exc:
                raise ProviderUnavailableError(
                    "PROVIDER_ERROR",
                    f"Unexpected Gemini error: {exc}",
                    retryable=False,
                ) from exc

            await asyncio.sleep(1.0 * (attempt_idx + 1))

        assert last_err is not None
        raise last_err
