"""Provider-independent LLM invocation models and normalized error hierarchy."""

from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, Field, field_validator


class ProviderError(Exception):
    def __init__(self, code: str, message: str, *, retryable: bool = False) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.retryable = retryable


class PrivacyPolicyBlockedError(ProviderError):
    def __init__(self, message: str) -> None:
        super().__init__("PRIVACY_POLICY_CLOUD_BLOCKED", message, retryable=False)


class ProviderUnconfiguredError(ProviderError):
    def __init__(self, message: str) -> None:
        super().__init__("PROVIDER_UNCONFIGURED", message, retryable=False)


class ProviderUnavailableError(ProviderError):
    def __init__(self, code: str, message: str, *, retryable: bool = True) -> None:
        super().__init__(code, message, retryable=retryable)


class InvalidAgentResponseError(ProviderError):
    def __init__(self, message: str) -> None:
        super().__init__("INVALID_AGENT_RESPONSE", message, retryable=False)


class ToolSchemaSpec(BaseModel):
    name: str
    description: str
    parameters_json_schema: dict[str, Any]


class AgentStepDecision(BaseModel):
    """Structured single-turn agent decision produced by any provider."""

    decision_summary: str = Field(
        default="Executing next workflow action",
        min_length=1,
        max_length=400,
        description="Concise operator-facing summary of why this step was chosen (no hidden CoT).",
    )
    action: Literal["call_tool", "finalize"]
    tool_name: str | None = None
    tool_arguments: dict[str, Any] = Field(default_factory=dict)
    final_report: dict[str, Any] | None = None

    @field_validator("tool_arguments", mode="before")
    @classmethod
    def _coerce_null_tool_arguments(cls, v: Any) -> dict[str, Any]:
        if v is None:
            return {}
        if isinstance(v, dict):
            return v
        return {}

    @field_validator("decision_summary", mode="before")
    @classmethod
    def _coerce_summary(cls, v: Any) -> str:
        text = str(v or "").strip()
        return text[:400] if text else "Executing next workflow action"


class ChatTurn(BaseModel):
    role: Literal["system", "user", "assistant"]
    content: str


class ModelInvocationResult(BaseModel):
    provider: Literal["gemini", "ollama"]
    model_name: str
    latency_ms: int
    prompt_tokens: int | None = None
    completion_tokens: int | None = None
    thinking_tokens: int | None = None
    total_tokens: int | None = None
    raw_text: str
    parsed_payload: dict[str, Any]
