"""Runtime provider registry and privacy-checked fallback coordinator."""

from __future__ import annotations

from collections.abc import Awaitable, Callable
from typing import Any

from app.contracts.providers import (
    ChatTurn,
    ModelInvocationResult,
    PrivacyPolicyBlockedError,
    ProviderError,
)
from app.providers.base import LLMProvider


class ProviderCoordinator:
    def __init__(self, gemini: LLMProvider, ollama: LLMProvider) -> None:
        self._providers: dict[str, LLMProvider] = {
            "gemini": gemini,
            "ollama": ollama,
        }

    def get(self, provider_name: str) -> LLMProvider:
        if provider_name not in self._providers:
            raise ProviderError(
                "UNKNOWN_PROVIDER", f"Unsupported provider '{provider_name}'", retryable=False
            )
        return self._providers[provider_name]

    async def health_snapshot(self) -> dict[str, Any]:
        gemini_health = await self._providers["gemini"].health_check()
        ollama_health = await self._providers["ollama"].health_check()
        return {
            "gemini": gemini_health,
            "ollama": ollama_health,
        }

    async def invoke_with_policy_fallback(
        self,
        *,
        primary_provider: str,
        primary_model: str,
        fallback_provider: str | None,
        fallback_model: str | None,
        privacy_level: str,
        messages: list[ChatTurn],
        json_schema: dict[str, Any],
        timeout_seconds: int | None = None,
        on_fallback: Callable[[str, str, str], Awaitable[None]] | None = None,
    ) -> ModelInvocationResult:
        if privacy_level == "restricted_local" and primary_provider != "ollama":
            raise PrivacyPolicyBlockedError(
                "restricted_local task cannot execute on non-local primary provider"
            )

        try:
            return await self.get(primary_provider).generate_json(
                model_name=primary_model,
                privacy_level=privacy_level,
                messages=messages,
                json_schema=json_schema,
                timeout_seconds=timeout_seconds,
            )
        except ProviderError as primary_err:
            if not fallback_provider or not fallback_model:
                raise
            # NEVER fall back to cloud for restricted_local tasks
            if privacy_level == "restricted_local" and fallback_provider != "ollama":
                raise PrivacyPolicyBlockedError(
                    f"Local provider failed ({primary_err.code}); "
                    "restricted_local policy forbids cloud fallback."
                ) from primary_err
            if primary_err.code == "INVALID_AGENT_RESPONSE":
                raise

            if on_fallback is not None:
                await on_fallback(
                    f"{primary_provider}:{primary_model}",
                    f"{fallback_provider}:{fallback_model}",
                    primary_err.message,
                )

            return await self.get(fallback_provider).generate_json(
                model_name=fallback_model,
                privacy_level=privacy_level,
                messages=messages,
                json_schema=json_schema,
                timeout_seconds=timeout_seconds,
            )
