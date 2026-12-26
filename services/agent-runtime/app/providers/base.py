"""Base LLMProvider interface and deterministic structured JSON parsing helpers."""

from __future__ import annotations

import abc
import json
import re
from typing import Any

from app.contracts.providers import (
    ChatTurn,
    InvalidAgentResponseError,
    ModelInvocationResult,
)

_FENCE_RE = re.compile(r"```(?:json)?\s*(\{.*?\})\s*```", re.DOTALL)
_THINK_RE = re.compile(r"<think>.*?</think>", re.DOTALL | re.IGNORECASE)


def extract_json_object(raw_text: str) -> dict[str, Any]:
    """Deterministically extract a top-level JSON object from model output.

    Strips `<think>...</think>` blocks (emitted by local reasoning models such as Qwen3)
    so internal chain-of-thought is never persisted, then parses clean JSON or outer fences.
    """
    cleaned = _THINK_RE.sub("", raw_text).strip()
    if not cleaned:
        raise InvalidAgentResponseError("Model returned empty response body")

    try:
        parsed = json.loads(cleaned)
        if isinstance(parsed, dict):
            return parsed
    except json.JSONDecodeError:
        pass

    fence_match = _FENCE_RE.search(cleaned)
    if fence_match:
        try:
            parsed = json.loads(fence_match.group(1))
            if isinstance(parsed, dict):
                return parsed
        except json.JSONDecodeError:
            pass

    first_brace = cleaned.find("{")
    last_brace = cleaned.rfind("}")
    if first_brace != -1 and last_brace > first_brace:
        candidate = cleaned[first_brace : last_brace + 1]
        try:
            parsed = json.loads(candidate)
            if isinstance(parsed, dict):
                return parsed
        except json.JSONDecodeError as exc:
            raise InvalidAgentResponseError(
                f"Failed parsing JSON object from model output: {exc}"
            ) from exc

    raise InvalidAgentResponseError("Model response did not contain a valid JSON object")


class LLMProvider(abc.ABC):
    provider_id: str

    @abc.abstractmethod
    async def health_check(self) -> dict[str, Any]:
        """Probe provider availability without exposing credentials."""

    @abc.abstractmethod
    async def generate_json(
        self,
        *,
        model_name: str,
        privacy_level: str,
        messages: list[ChatTurn],
        json_schema: dict[str, Any],
        timeout_seconds: int | None = None,
    ) -> ModelInvocationResult:
        """Execute a structured JSON generation call returning normalized usage telemetry."""
