"""Phase 12 tests for controlled workflow evaluation harness."""

from __future__ import annotations

import json
from typing import Any

import httpx

from app.config.settings import RuntimeSettings
from app.contracts.providers import ChatTurn, ModelInvocationResult
from app.evaluations.harness import (
    WorkflowEvaluationHarness,
    default_regression_benchmarks,
)
from app.main import create_app
from app.providers.base import LLMProvider
from app.providers.router import ProviderCoordinator


class _EvalMockProvider(LLMProvider):
    provider_id = "ollama"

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
        payload = {
            "decision_summary": "Detected raw string interpolation SQL injection vulnerability",
            "action": "finalize",
            "tool_name": None,
            "tool_arguments": {},
            "final_report": {
                "verdict": "changes_requested",
                "summary": "Critical SQL injection via f-string in find_user_sql.",
                "findings": [
                    {
                        "id": "FND-001",
                        "severity": "critical",
                        "category": "security",
                        "title": "SQL injection in find_user_sql",
                        "description": "Interpolates untrusted username directly into SQL string.",
                        "evidence": {
                            "file_path": "repo.py",
                            "line_start": 2,
                            "line_end": 2,
                            "snippet_or_output": "SELECT * FROM users WHERE username = ...",
                        },
                        "impact": "Arbitrary authentication bypass and data exfiltration.",
                        "recommended_correction": "Use parameterized `?` bind placeholders.",
                        "verification_method": "Unit test adversarial payload `' OR '1'='1`.",
                    }
                ],
                "criteria_verification": [
                    {
                        "criterion_index": 0,
                        "verified": False,
                        "evidence": "Uses f-string SQL interpolation",
                    }
                ],
            },
        }
        return ModelInvocationResult(
            provider="ollama",
            model_name=model_name,
            latency_ms=30,
            prompt_tokens=110,
            completion_tokens=75,
            total_tokens=185,
            raw_text=json.dumps(payload),
            parsed_payload=payload,
        )


async def test_workflow_evaluation_harness_measures_defect_detection_safely() -> None:
    prov = _EvalMockProvider()
    harness = WorkflowEvaluationHarness(ProviderCoordinator(gemini=prov, ollama=prov))
    report = await harness.run_suite(default_regression_benchmarks())

    assert report.total_cases == 1
    assert report.passed_cases == 1
    assert report.pass_rate == 1.0
    assert len(report.operator_recommendations) >= 1

    # Verify /internal/v1/evaluations/run HTTP endpoint
    cfg = RuntimeSettings(CONTROL_PLANE_INTERNAL_TOKEN="eval-endpoint-token-12345")
    app = create_app(
        settings_override=cfg,
        providers_override=ProviderCoordinator(gemini=prov, ollama=prov),
    )
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app),
        base_url="http://runtime.local",
    ) as client:
        resp = await client.post(
            "/internal/v1/evaluations/run",
            headers={"X-Internal-Token": cfg.internal_token},
            json={"provider": "ollama"},
        )
        assert resp.status_code == 200
        assert resp.json()["pass_rate"] == 1.0
