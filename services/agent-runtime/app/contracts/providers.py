"""Provider-independent LLM invocation models and normalized error hierarchy."""

from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, Field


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
        min_length=3,
        max_length=360,
        description="Concise operator-facing summary of why this step was chosen (no hidden CoT).",
    )
    action: Literal["call_tool", "finalize"]
    tool_name: str | None = None
    tool_arguments: dict[str, Any] = Field(default_factory=dict)
    final_report: dict[str, Any] | None = None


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
