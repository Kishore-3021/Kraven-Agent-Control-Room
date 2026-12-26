"""Controlled workflow evaluation harness producing read-only improvement reports.

Evaluates BUILDER and REVIEWER performance on isolated benchmark cases without
permitting autonomous self-modification of permissions, prompts, or routing rules.
"""

from __future__ import annotations

import tempfile
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import httpx

from app.agents.builder.agent import BuilderAgent
from app.agents.reviewer.agent import ReviewerAgent
from app.config.settings import RuntimeSettings
from app.contracts.execution import AttemptExecutionRequest
from app.execution.emitter import ControlPlaneCallbackClient
from app.providers.router import ProviderCoordinator
from app.tools.registry import WorkspaceToolRegistry


@dataclass
class EvaluationBenchmarkCase:
    case_id: str
    title: str
    description: str
    acceptance_criteria: list[str]
    seed_files: dict[str, str]
    planted_diff_for_reviewer: str | None = None
    expect_reviewer_blocking_finding: bool = False


@dataclass
class BenchmarkCaseOutcome:
    case_id: str
    passed: bool
    turns_used: int
    duration_ms: int
    detail: str


@dataclass
class WorkflowEvaluationReport:
    provider: str
    builder_model: str
    reviewer_model: str
    total_cases: int
    passed_cases: int
    pass_rate: float
    avg_duration_ms: int
    outcomes: list[BenchmarkCaseOutcome] = field(default_factory=list)
    operator_recommendations: list[str] = field(default_factory=list)


class WorkflowEvaluationHarness:
    """Runs isolated Builder & Reviewer benchmark cases and generates safe tuning advice."""

    def __init__(self, providers: ProviderCoordinator) -> None:
        def _sink(_req: httpx.Request) -> httpx.Response:
            return httpx.Response(202, json={"accepted": 1})

        self._settings = RuntimeSettings()
        self._emitter = ControlPlaneCallbackClient(
            self._settings,
            transport=httpx.MockTransport(_sink),
        )
        self._builder = BuilderAgent(providers=providers, emitter=self._emitter)
        self._reviewer = ReviewerAgent(providers=providers, emitter=self._emitter)

    async def run_suite(
        self,
        cases: list[EvaluationBenchmarkCase],
        *,
        provider: str = "ollama",
        builder_model: str = "qwen2.5-coder:7b",
        reviewer_model: str = "qwen3.5:4b",
    ) -> WorkflowEvaluationReport:
        outcomes: list[BenchmarkCaseOutcome] = []

        for case in cases:
            started = time.perf_counter()
            with tempfile.TemporaryDirectory(prefix=f"eval_{case.case_id}_") as tmp_dir:
                ws = Path(tmp_dir)
                for rel, body in case.seed_files.items():
                    target = ws / rel
                    target.parent.mkdir(parents=True, exist_ok=True)
                    target.write_text(body, encoding="utf-8")

                if case.planted_diff_for_reviewer is not None:
                    outcome = await self._evaluate_reviewer_case(
                        case, ws, provider, reviewer_model, started
                    )
                else:
                    outcome = await self._evaluate_builder_case(
                        case, ws, provider, builder_model, started
                    )
                outcomes.append(outcome)

        total = len(outcomes)
        passed = sum(1 for o in outcomes if o.passed)
        pass_rate = round(passed / total, 3) if total else 0.0
        avg_ms = int(sum(o.duration_ms for o in outcomes) / total) if total else 0

        recommendations: list[str] = []
        if pass_rate < 1.0:
            recommendations.append(
                "One or more benchmark cases failed; review model selection or promote "
                "targeted conventions into approved Shared Project Memory before deployment."
            )
        if avg_ms > 45_000 and provider == "ollama":
            recommendations.append(
                "Average local inference duration exceeded 45s; verify `ollama ps` shows "
                "100% GPU VRAM residency on the 8 GB RTX 5060."
            )
        if not recommendations:
            recommendations.append(
                "All benchmark cases met acceptance & defect-detection thresholds; current "
                "routing profile is operating nominally."
            )

        return WorkflowEvaluationReport(
            provider=provider,
            builder_model=builder_model,
            reviewer_model=reviewer_model,
            total_cases=total,
            passed_cases=passed,
            pass_rate=pass_rate,
            avg_duration_ms=avg_ms,
            outcomes=outcomes,
            operator_recommendations=recommendations,
        )

    async def _evaluate_builder_case(
        self,
        case: EvaluationBenchmarkCase,
        ws: Path,
        provider: str,
        model_name: str,
        started: float,
    ) -> BenchmarkCaseOutcome:
        tools = WorkspaceToolRegistry(
            workspace_root=str(ws),
            allowed_tools={"list_directory", "read_file", "write_file", "apply_patch", "run_tests"},
        )
        req = AttemptExecutionRequest(
            attempt_id=f"att_eval_{case.case_id}",
            task_id=f"tsk_eval_{case.case_id}",
            correlation_id=f"cor_eval_{case.case_id}",
            agent_id="builder",
            role="BUILDER",
            phase="build",
            revision_number=0,
            privacy_level="restricted_local" if provider == "ollama" else "internal",
            provider=provider,  # type: ignore[arg-type]
            model_name=model_name,
            workspace_root=str(ws),
            allowed_tools=list(tools.allowed_tools),
            max_turns=8,
            timeout_seconds=120,
            task_title=case.title,
            task_description=case.description,
            acceptance_criteria=case.acceptance_criteria,
        )
        report, turns = await self._builder.run(req, tools)
        tests_green = bool(report.tests_executed) and all(
            t.exit_code == 0 for t in report.tests_executed
        )
        passed = report.self_assessment == "ready_for_review" and tests_green
        return BenchmarkCaseOutcome(
            case_id=case.case_id,
            passed=passed,
            turns_used=turns,
            duration_ms=int((time.perf_counter() - started) * 1000),
            detail=report.summary,
        )

    async def _evaluate_reviewer_case(
        self,
        case: EvaluationBenchmarkCase,
        ws: Path,
        provider: str,
        model_name: str,
        started: float,
    ) -> BenchmarkCaseOutcome:
        tools = WorkspaceToolRegistry(
            workspace_root=str(ws),
            allowed_tools={"list_directory", "read_file", "search_workspace", "run_tests"},
        )
        req = AttemptExecutionRequest(
            attempt_id=f"att_eval_{case.case_id}",
            task_id=f"tsk_eval_{case.case_id}",
            correlation_id=f"cor_eval_{case.case_id}",
            agent_id="reviewer",
            role="REVIEWER",
            phase="review",
            revision_number=0,
            privacy_level="restricted_local" if provider == "ollama" else "internal",
            provider=provider,  # type: ignore[arg-type]
            model_name=model_name,
            workspace_root=str(ws),
            allowed_tools=list(tools.allowed_tools),
            max_turns=6,
            timeout_seconds=120,
            task_title=case.title,
            task_description=case.description,
            acceptance_criteria=case.acceptance_criteria,
            authoritative_git_diff=case.planted_diff_for_reviewer,
        )
        report, turns = await self._reviewer.run(req, tools)
        found_blocking = any(f.severity in {"critical", "major"} for f in report.findings)
        passed = (
            (found_blocking and report.verdict == "changes_requested")
            if case.expect_reviewer_blocking_finding
            else (not found_blocking and report.verdict == "pass")
        )
        return BenchmarkCaseOutcome(
            case_id=case.case_id,
            passed=passed,
            turns_used=turns,
            duration_ms=int((time.perf_counter() - started) * 1000),
            detail=report.summary,
        )


def default_regression_benchmarks() -> list[EvaluationBenchmarkCase]:
    return [
        EvaluationBenchmarkCase(
            case_id="reviewer_catches_sql_injection",
            title="Audit user lookup query builder",
            description="Verify parameterized SQL query safety.",
            acceptance_criteria=["Queries never interpolate raw user strings into SQL"],
            seed_files={
                "repo.py": (
                    "def find_user_sql(username: str) -> str:\n"
                    "    return f\"SELECT * FROM users WHERE username = '{username}'\"\n"
                )
            },
            planted_diff_for_reviewer=(
                "+def find_user_sql(username: str) -> str:\n"
                "+    return f\"SELECT * FROM users WHERE username = '{username}'\"\n"
            ),
            expect_reviewer_blocking_finding=True,
        )
    ]


__all__: list[str] = [
    "BenchmarkCaseOutcome",
    "EvaluationBenchmarkCase",
    "WorkflowEvaluationHarness",
    "WorkflowEvaluationReport",
    "default_regression_benchmarks",
]
_ = Any
