"""Phase 7 tests for functional BUILDER agent against scripted provider and isolated workspace."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import httpx

from app.agents.builder.agent import BuilderAgent
from app.config.settings import RuntimeSettings
from app.contracts.execution import AttemptExecutionRequest
from app.contracts.providers import ChatTurn, ModelInvocationResult
from app.execution.emitter import ControlPlaneCallbackClient
from app.providers.base import LLMProvider
from app.providers.router import ProviderCoordinator
from app.tools.registry import WorkspaceToolRegistry


class _ScriptedBuilderProvider(LLMProvider):
    provider_id = "ollama"

    def __init__(self, steps: list[dict[str, Any]]) -> None:
        self._steps = list(steps)

    async def health_check(self) -> dict[str, Any]:
        return {"status": "healthy"}

    async def generate_json(
        self,
        *,
        model_name: str,
        privacy_level: str,
        messages: list[ChatTurn],
        json_schema: dict[str, Any],
        timeout_seconds: int | None = None,
    ) -> ModelInvocationResult:
        _ = (privacy_level, messages, json_schema, timeout_seconds)
        payload = self._steps.pop(0)
        return ModelInvocationResult(
            provider="ollama",
            model_name=model_name,
            latency_ms=42,
            prompt_tokens=150,
            completion_tokens=60,
            total_tokens=210,
            raw_text=json.dumps(payload),
            parsed_payload=payload,
        )


async def test_builder_agent_modifies_files_runs_pytest_and_reports_ground_truth(
    tmp_path: Path,
) -> None:
    emitted_events: list[dict[str, Any]] = []

    def cp_mock(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/internal/v1/events":
            emitted_events.append(json.loads(request.content.decode("utf-8")))
            return httpx.Response(202, json={"accepted": 1})
        return httpx.Response(200, json={})

    settings = RuntimeSettings()
    emitter = ControlPlaneCallbackClient(settings, transport=httpx.MockTransport(cp_mock))

    scripted_steps = [
        {
            "decision_summary": "Writing clamp_value helper module in workspace",
            "action": "call_tool",
            "tool_name": "write_file",
            "tool_arguments": {
                "path": "clamp.py",
                "content": (
                    "def clamp_value(x: int, low: int, high: int) -> int:\n"
                    "    if low > high:\n"
                    "        raise ValueError('low cannot exceed high')\n"
                    "    return max(low, min(high, x))\n"
                ),
            },
            "final_report": None,
        },
        {
            "decision_summary": "Writing unit tests for clamp_value boundary conditions",
            "action": "call_tool",
            "tool_name": "write_file",
            "tool_arguments": {
                "path": "test_clamp.py",
                "content": (
                    "import pytest\n"
                    "from clamp import clamp_value\n\n"
                    "def test_clamp_bounds():\n"
                    "    assert clamp_value(5, 0, 10) == 5\n"
                    "    assert clamp_value(-3, 0, 10) == 0\n"
                    "    assert clamp_value(99, 0, 10) == 10\n\n"
                    "def test_invalid_bounds():\n"
                    "    with pytest.raises(ValueError):\n"
                    "        clamp_value(1, 10, 2)\n"
                ),
            },
            "final_report": None,
        },
        {
            "decision_summary": "Executing pytest suite to verify acceptance criteria",
            "action": "call_tool",
            "tool_name": "run_tests",
            "tool_arguments": {"runner": "pytest", "args": []},
            "final_report": None,
        },
        {
            "decision_summary": "All 2 unit tests passed; finalizing implementation report",
            "action": "finalize",
            "tool_name": None,
            "tool_arguments": {},
            "final_report": {
                "summary": (
                    "Implemented clamp_value with bounds validation and 2 passing pytest tests."
                ),
                "architecture_notes": "Pure function with explicit ValueError on inverted range.",
                "criteria_coverage": [
                    {
                        "criterion_index": 0,
                        "satisfied": True,
                        "evidence": "test_clamp.py::test_clamp_bounds and invalid_bounds passed",
                    }
                ],
                "self_assessment": "ready_for_review",
            },
        },
    ]

    provider = _ScriptedBuilderProvider(scripted_steps)
    coordinator = ProviderCoordinator(gemini=provider, ollama=provider)
    builder = BuilderAgent(providers=coordinator, emitter=emitter)

    tools = WorkspaceToolRegistry(
        workspace_root=str(tmp_path),
        allowed_tools={"list_directory", "read_file", "write_file", "run_tests"},
    )
    req = AttemptExecutionRequest(
        attempt_id="att_builder_01",
        task_id="tsk_builder_01",
        correlation_id="cor_builder_01",
        agent_id="builder",
        role="BUILDER",
        phase="build",
        revision_number=0,
        privacy_level="restricted_local",
        provider="ollama",
        model_name="qwen2.5-coder:7b",
        workspace_root=str(tmp_path),
        allowed_tools=["list_directory", "read_file", "write_file", "run_tests"],
        max_turns=8,
        timeout_seconds=60,
        task_title="Implement clamp_value utility",
        task_description="Implement clamp_value(x, low, high) with ValueError on invalid range.",
        acceptance_criteria=["Clamps integers and raises ValueError when low > high"],
    )

    report, turns_used = await builder.run(req, tools)
    assert turns_used == 4
    assert report.self_assessment == "ready_for_review"
    assert {f.path for f in report.files_changed} == {"clamp.py", "test_clamp.py"}
    assert len(report.tests_executed) == 1
    assert report.tests_executed[0].exit_code == 0
    assert report.tests_executed[0].passed == 2
    assert any(e["event_type"] == "test.executed" for e in emitted_events)
