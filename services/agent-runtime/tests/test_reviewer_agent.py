"""Phase 8 tests for independent REVIEWER agent."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import httpx

from app.agents.reviewer.agent import ReviewerAgent
from app.config.settings import RuntimeSettings
from app.contracts.execution import AttemptExecutionRequest
from app.contracts.providers import ChatTurn, ModelInvocationResult
from app.execution.emitter import ControlPlaneCallbackClient
from app.providers.base import LLMProvider
from app.providers.router import ProviderCoordinator
from app.tools.registry import WorkspaceToolRegistry


class _ScriptedReviewerProvider(LLMProvider):
    provider_id = "gemini"

    def __init__(self, steps: list[dict[str, Any]]) -> None:
        self._steps = list(steps)

    async def health_check(self) -> dict[str, Any]:
        return {"status": "healthy", "configured": True}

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
            provider="gemini",
            model_name=model_name,
            latency_ms=88,
            prompt_tokens=200,
            completion_tokens=95,
            total_tokens=295,
            raw_text=json.dumps(payload),
            parsed_payload=payload,
        )


async def test_reviewer_agent_strips_write_tools_and_flags_failing_test_suite(
    tmp_path: Path,
) -> None:
    (tmp_path / "divider.py").write_text(
        "def safe_divide(a: float, b: float) -> float:\n    return a / b\n",
        encoding="utf-8",
    )
    (tmp_path / "test_divider.py").write_text(
        "from divider import safe_divide\n\n"
        "def test_zero_division_returns_zero():\n"
        "    assert safe_divide(10, 0) == 0.0\n",
        encoding="utf-8",
    )

    def cp_mock(_req: httpx.Request) -> httpx.Response:
        return httpx.Response(202, json={"accepted": 1})

    emitter = ControlPlaneCallbackClient(RuntimeSettings(), transport=httpx.MockTransport(cp_mock))

    # Scripted steps:
    # 1. Reviewer calls write_file (blocked even if passed in allowed_tools)
    # 2. Reviewer runs pytest independently -> observes ZeroDivisionError
    # 3. Reviewer returns finding (optimistic 'pass' is overridden to 'changes_requested')
    steps = [
        {
            "decision_summary": "Testing write_file restriction on Reviewer role",
            "action": "call_tool",
            "tool_name": "write_file",
            "tool_arguments": {"path": "divider.py", "content": "overwritten"},
            "final_report": None,
        },
        {
            "decision_summary": "Running pytest independently to verify zero-division handling",
            "action": "call_tool",
            "tool_name": "run_tests",
            "tool_arguments": {"runner": "pytest", "args": []},
            "final_report": None,
        },
        {
            "decision_summary": "Identified unhandled ZeroDivisionError defect with test evidence",
            "action": "finalize",
            "tool_name": None,
            "tool_arguments": {},
            "final_report": {
                "verdict": "pass",  # Intentionally optimistic to verify deterministic override!
                "summary": "safe_divide raises ZeroDivisionError when b == 0.",
                "findings": [
                    {
                        "id": "FND-001",
                        "severity": "critical",
                        "category": "correctness",
                        "title": "Unhandled ZeroDivisionError when divisor is zero",
                        "description": "safe_divide divides directly without checking b == 0.",
                        "evidence": {
                            "file_path": "divider.py",
                            "line_start": 2,
                            "line_end": 2,
                            "snippet_or_output": "ZeroDivisionError: division by zero",
                        },
                        "impact": "Crashes caller on zero divisor.",
                        "recommended_correction": (
                            "Return 0.0 (or raise custom domain error) when b == 0."
                        ),
                        "verification_method": "Run pytest test_divider.py",
                    }
                ],
                "criteria_verification": [
                    {
                        "criterion_index": 0,
                        "verified": False,
                        "evidence": "test_zero_division_returns_zero failed with ZeroDivisionError",
                    }
                ],
            },
        },
    ]

    provider = _ScriptedReviewerProvider(steps)
    coordinator = ProviderCoordinator(gemini=provider, ollama=provider)
    reviewer = ReviewerAgent(providers=coordinator, emitter=emitter)

    # Notice write_file is mistakenly included here — ReviewerAgent must strip it!
    tools = WorkspaceToolRegistry(
        workspace_root=str(tmp_path),
        allowed_tools={"read_file", "write_file", "run_tests"},
    )
    req = AttemptExecutionRequest(
        attempt_id="att_rev_01",
        task_id="tsk_rev_01",
        correlation_id="cor_rev_01",
        agent_id="reviewer",
        role="REVIEWER",
        phase="review",
        revision_number=0,
        privacy_level="internal",
        provider="gemini",
        model_name="gemini-2.5-pro",
        workspace_root=str(tmp_path),
        allowed_tools=["read_file", "write_file", "run_tests"],
        max_turns=6,
        timeout_seconds=60,
        task_title="Safe division helper",
        task_description="Implement safe_divide returning 0.0 when divisor is 0.",
        acceptance_criteria=["safe_divide(10, 0) returns 0.0"],
        authoritative_git_diff="+def safe_divide(a, b):\n+    return a / b\n",
    )

    report, turns_used = await reviewer.run(req, tools)
    assert turns_used == 3
    # Verify divider.py was NOT modified
    assert "overwritten" not in (tmp_path / "divider.py").read_text(encoding="utf-8")
    # Verify verdict was forced to changes_requested
    assert report.verdict == "changes_requested"
    assert len(report.findings) == 1
    assert report.findings[0].severity == "critical"
    assert report.criteria_verification[0].verified is False
