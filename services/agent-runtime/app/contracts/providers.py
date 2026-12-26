"""Provider-independent LLM invocation models and normalized error hierarchy."""

from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, Field, field_validator, model_validator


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

    @model_validator(mode="before")
    @classmethod
    def _normalize_small_model_action_shorthand(cls, data: Any) -> Any:
        if not isinstance(data, dict):
            return data
        normalized = dict(data)
        raw_action = str(normalized.get("action") or "").strip()

        # Small quantized models (e.g., 4B) sometimes emit `"action": "run_tests"` directly
        known_tools = {
            "list_directory",
            "read_file",
            "search_workspace",
            "write_file",
            "apply_patch",
            "delete_file",
            "git_status",
            "git_diff",
            "run_tests",
            "run_restricted_cmd",
        }
        if raw_action in known_tools:
            normalized.setdefault("tool_name", raw_action)
            if not normalized.get("tool_name"):
                normalized["tool_name"] = raw_action
            if "tool_arguments" not in normalized and "args" in normalized:
                normalized["tool_arguments"] = normalized.get("args")
            normalized["action"] = "call_tool"
        elif raw_action.lower() in {
            "finalize",
            "final",
            "complete",
            "completed",
            "done",
            "finish",
            "submit",
            "pass",
            "changes_requested",
        }:
            if raw_action.lower() in {"pass", "changes_requested"} and not isinstance(
                normalized.get("final_report"), dict
            ):
                normalized["final_report"] = {
                    "verdict": raw_action.lower(),
                    "summary": str(normalized.get("decision_summary") or "Review finalized."),
                    "findings": normalized.get("findings") or [],
                    "criteria_verification": normalized.get("criteria_verification") or [],
                }
            normalized["action"] = "finalize"
        elif not raw_action:
            if isinstance(normalized.get("final_report"), dict) or "verdict" in normalized:
                if "verdict" in normalized and not isinstance(normalized.get("final_report"), dict):
                    normalized["final_report"] = {
                        "verdict": normalized.get("verdict"),
                        "summary": normalized.get("summary")
                        or normalized.get("decision_summary")
                        or "Review completed.",
                        "findings": normalized.get("findings") or [],
                        "criteria_verification": normalized.get("criteria_verification") or [],
                    }
                normalized["action"] = "finalize"
            elif normalized.get("tool_name"):
                normalized["action"] = "call_tool"

        # Handle top-level report fields returned directly on finalize
        if normalized.get("action") == "finalize" and not isinstance(
            normalized.get("final_report"), dict
        ):
            if any(
                k in normalized
                for k in ("verdict", "findings", "criteria_verification", "self_assessment")
            ):
                normalized["final_report"] = dict(normalized)

        return normalized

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
