"""Unit tests for Gemini adapter, Ollama adapter, JSON extraction, and privacy fallback."""

from __future__ import annotations

from types import SimpleNamespace

import httpx
import pytest

from app.config.settings import RuntimeSettings
from app.contracts.providers import (
    AgentStepDecision,
    ChatTurn,
    PrivacyPolicyBlockedError,
    ProviderUnavailableError,
)
from app.providers.base import extract_json_object
from app.providers.gemini.adapter import GeminiProviderAdapter
from app.providers.ollama.adapter import OllamaProviderAdapter
from app.providers.router import ProviderCoordinator


def test_extract_json_strips_think_tags_and_markdown_fences() -> None:
    raw = (
        "<think>Internal reasoning that must never be persisted</think>\n"
        "```json\n"
        '{"decision_summary": "Inspecting workspace files", '
        '"action": "call_tool", "tool_name": "list_directory"}\n'
        "```"
    )
    parsed = extract_json_object(raw)
    assert parsed["decision_summary"] == "Inspecting workspace files"
    assert parsed["tool_name"] == "list_directory"

    # Regression test: local models (e.g., qwen3.5:4b) emit tool_arguments=null on finalize
    step = AgentStepDecision.model_validate(
        {
            "decision_summary": "Finalizing review report",
            "action": "finalize",
            "tool_name": None,
            "tool_arguments": None,
            "final_report": {"verdict": "pass"},
        }
    )
    assert step.tool_arguments == {}
    # Regression test: 4B local models sometimes emit tool name directly in `action`
    shorthand = AgentStepDecision.model_validate(
        {
            "decision_summary": "Running pytest independently",
            "action": "run_tests",
            "tool_arguments": {"runner": "pytest", "args": []},
        }
    )
    assert shorthand.action == "call_tool"
    assert shorthand.tool_name == "run_tests"


class _FakeGeminiModels:
    async def generate_content(self, *, model: str, contents: object, config: object) -> object:
        _ = (model, contents, config)
        return SimpleNamespace(
            text='{"decision_summary": "Verified criteria", "action": "finalize"}',
            usage_metadata=SimpleNamespace(
                prompt_token_count=120,
                candidates_token_count=45,
                thoughts_token_count=10,
                total_token_count=175,
            ),
        )


class _FakeGeminiClient:
    def __init__(self) -> None:
        self.aio = SimpleNamespace(models=_FakeGeminiModels())


async def test_gemini_adapter_enforces_restricted_local_privacy_gate() -> None:
    settings = RuntimeSettings(GEMINI_API_KEY="fake-test-key")
    adapter = GeminiProviderAdapter(settings, client_override=_FakeGeminiClient())

    with pytest.raises(PrivacyPolicyBlockedError):
        await adapter.generate_json(
            model_name="gemini-2.5-pro",
            privacy_level="restricted_local",
            messages=[ChatTurn(role="user", content="Private repository code")],
            json_schema={"properties": {"action": {"type": "string"}}},
        )

    ok_res = await adapter.generate_json(
        model_name="gemini-2.5-pro",
        privacy_level="internal",
        messages=[ChatTurn(role="user", content="Internal non-restricted task")],
        json_schema={"properties": {"action": {"type": "string"}}},
    )
    assert ok_res.provider == "gemini"
    assert ok_res.total_tokens == 175
    assert ok_res.parsed_payload["action"] == "finalize"


async def test_ollama_adapter_discovers_models_and_repairs_malformed_json() -> None:
    call_count = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal call_count
        if request.url.path == "/api/tags":
            return httpx.Response(
                200,
                json={
                    "models": [
                        {
                            "name": "qwen2.5-coder:7b",
                            "size": 4700000000,
                            "details": {
                                "parameter_size": "7.6B",
                                "quantization_level": "Q4_K_M",
                            },
                        }
                    ]
                },
            )
        if request.url.path == "/api/ps":
            return httpx.Response(
                200,
                json={"models": [{"name": "qwen2.5-coder:7b", "size_vram": 4700000000}]},
            )
        if request.url.path == "/api/chat":
            call_count += 1
            if call_count == 1:
                return httpx.Response(
                    200,
                    json={"message": {"content": "Not JSON on first try"}},
                )
            return httpx.Response(
                200,
                json={
                    "message": {
                        "content": (
                            '{"decision_summary": "Recovered valid JSON", "action": "finalize"}'
                        )
                    },
                    "prompt_eval_count": 80,
                    "eval_count": 22,
                },
            )
        return httpx.Response(404)

    settings = RuntimeSettings()
    ollama = OllamaProviderAdapter(settings, transport=httpx.MockTransport(handler))

    health = await ollama.health_check()
    assert health["status"] == "healthy"
    assert health["available_models"][0]["name"] == "qwen2.5-coder:7b"
    assert health["loaded_models"][0]["size_vram_bytes"] == 4700000000

    res = await ollama.generate_json(
        model_name="qwen2.5-coder:7b",
        privacy_level="restricted_local",
        messages=[ChatTurn(role="user", content="Run step")],
        json_schema={"properties": {"decision_summary": {}, "action": {}}},
    )
    assert call_count == 2
    assert res.total_tokens == 102
    assert res.parsed_payload["decision_summary"] == "Recovered valid JSON"


async def test_provider_coordinator_never_falls_back_to_cloud_for_restricted_local() -> None:
    def failing_ollama(_req: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("Ollama daemon stopped")

    settings = RuntimeSettings(GEMINI_API_KEY="fake-test-key")
    gemini = GeminiProviderAdapter(settings, client_override=_FakeGeminiClient())
    ollama = OllamaProviderAdapter(settings, transport=httpx.MockTransport(failing_ollama))
    coord = ProviderCoordinator(gemini=gemini, ollama=ollama)

    with pytest.raises(PrivacyPolicyBlockedError):
        await coord.invoke_with_policy_fallback(
            primary_provider="ollama",
            primary_model="qwen2.5-coder:7b",
            fallback_provider="gemini",
            fallback_model="gemini-2.5-flash",
            privacy_level="restricted_local",
            messages=[ChatTurn(role="user", content="Secret file")],
            json_schema={"properties": {"action": {}}},
        )

    # For public tasks with explicit fallback enabled, fallback succeeds and triggers callback
    fallback_events: list[tuple[str, str, str]] = []

    async def record_fb(src: str, dst: str, reason: str) -> None:
        fallback_events.append((src, dst, reason))

    public_res = await coord.invoke_with_policy_fallback(
        primary_provider="ollama",
        primary_model="qwen2.5-coder:7b",
        fallback_provider="gemini",
        fallback_model="gemini-2.5-flash",
        privacy_level="public",
        messages=[ChatTurn(role="user", content="Public task")],
        json_schema={"properties": {"action": {}}},
        on_fallback=record_fb,
    )
    assert public_res.provider == "gemini"
    assert len(fallback_events) == 1
    _ = ProviderUnavailableError  # silence import check if needed
