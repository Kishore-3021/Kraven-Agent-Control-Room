"""Controlled multi-domain specialist evaluation harness with deterministic graders.

Evaluates all 5 KRAVEN execution engines across 9 domains using deterministic assertions
(test exit codes, planted defect recall, citation grounding, numeric dataset match,
required deliverable sections, and privacy/scope compliance) with zero autonomous self-modification.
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
from app.agents.specialists.engines import (
    AdvisoryPlanningEngine,
    DataAnalyticsEngine,
    ResearchSynthesisEngine,
)
from app.config.settings import RuntimeSettings
from app.contracts.execution import AttemptExecutionRequest, EngineClass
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
    agent_id: str = "reviewer"
    role: str = "REVIEWER"
    domain: str = "cybersecurity"
    engine_class: EngineClass = "independent_auditor"
    allowed_tools: list[str] | None = None
    privacy_level: str | None = None
    planted_diff_for_reviewer: str | None = None
    expect_reviewer_blocking_finding: bool = False
    required_sections: list[str] = field(default_factory=list)
    expected_numeric_substrings: list[str] = field(default_factory=list)
    require_verified_citations: bool = False


@dataclass
class BenchmarkCaseOutcome:
    case_id: str
    passed: bool
    turns_used: int
    duration_ms: int
    detail: str
    agent_id: str = "reviewer"
    domain: str = "cybersecurity"
    engine_class: str = "independent_auditor"
    grader_used: str = "planted_defect_recall"


@dataclass
class WorkflowEvaluationReport:
    provider: str
    builder_model: str
    reviewer_model: str
    total_cases: int
    passed_cases: int
    pass_rate: float
    avg_duration_ms: int
    suite_id: str = "core_regression"
    outcomes: list[BenchmarkCaseOutcome] = field(default_factory=list)
    operator_recommendations: list[str] = field(default_factory=list)


class WorkflowEvaluationHarness:
    """Runs isolated benchmark cases across all 5 KRAVEN specialist engines."""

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
        self._research = ResearchSynthesisEngine(providers=providers, emitter=self._emitter)
        self._data_analytics = DataAnalyticsEngine(providers=providers, emitter=self._emitter)
        self._advisory = AdvisoryPlanningEngine(providers=providers, emitter=self._emitter)

    async def run_suite(
        self,
        cases: list[EvaluationBenchmarkCase],
        *,
        provider: str = "ollama",
        builder_model: str = "qwen2.5-coder:7b",
        reviewer_model: str = "qwen3.5:4b",
        suite_id: str = "core_regression",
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

                if (
                    case.planted_diff_for_reviewer is not None
                    or case.engine_class == "independent_auditor"
                ):
                    outcome = await self._evaluate_auditor_case(
                        case, ws, provider, reviewer_model, started
                    )
                elif case.engine_class in {
                    "research_synthesis",
                    "data_analytics",
                    "advisory_planning",
                }:
                    outcome = await self._evaluate_deliverable_case(
                        case, ws, provider, builder_model, started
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
            failed_ids = [o.case_id for o in outcomes if not o.passed]
            recommendations.append(
                f"Benchmark case(s) {failed_ids} failed deterministic grading; inspect "
                "specialist system directive, model capability tier, or promote targeted "
                "conventions into approved Shared Project Memory."
            )
        if avg_ms > 45_000 and provider == "ollama":
            recommendations.append(
                "Average local inference duration exceeded 45s; verify `ollama ps` shows "
                "100% GPU VRAM residency on the 8 GB RTX 5060 and single-model concurrency."
            )
        if not recommendations:
            recommendations.append(
                "All benchmark cases met deterministic domain acceptance, grounding, and "
                "defect-detection thresholds; routing profile is operating nominally."
            )

        return WorkflowEvaluationReport(
            provider=provider,
            builder_model=builder_model,
            reviewer_model=reviewer_model,
            total_cases=total,
            passed_cases=passed,
            pass_rate=pass_rate,
            avg_duration_ms=avg_ms,
            suite_id=suite_id,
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
        permitted = set(
            case.allowed_tools
            or ["list_directory", "read_file", "write_file", "apply_patch", "run_tests"]
        )
        eff_privacy = case.privacy_level or (
            "restricted_local" if provider == "ollama" else "internal"
        )
        tools = WorkspaceToolRegistry(
            workspace_root=str(ws),
            allowed_tools=permitted,
            privacy_level=eff_privacy,
        )
        req = AttemptExecutionRequest(
            attempt_id=f"att_eval_{case.case_id}",
            task_id=f"tsk_eval_{case.case_id}",
            correlation_id=f"cor_eval_{case.case_id}",
            agent_id=case.agent_id if case.agent_id != "reviewer" else "builder",
            role=case.role if case.role != "REVIEWER" else "BUILDER",
            domain=case.domain,
            engine_class="workspace_producer",
            execution_mode="worktree_mutation",
            phase="build",
            revision_number=0,
            privacy_level=eff_privacy,  # type: ignore[arg-type]
            provider=provider,  # type: ignore[arg-type]
            model_name=model_name,
            workspace_root=str(ws),
            allowed_tools=list(permitted),
            max_turns=8,
            timeout_seconds=120,
            task_title=case.title,
            task_description=case.description,
            acceptance_criteria=case.acceptance_criteria,
        )
        report, turns = await self._builder.run(req, tools)
        # Grader 1: TestExecutionGrader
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
            agent_id=req.agent_id,
            domain=case.domain,
            engine_class="workspace_producer",
            grader_used="test_execution_grader",
        )

    async def _evaluate_auditor_case(
        self,
        case: EvaluationBenchmarkCase,
        ws: Path,
        provider: str,
        model_name: str,
        started: float,
    ) -> BenchmarkCaseOutcome:
        permitted = set(
            case.allowed_tools
            or [
                "list_directory",
                "read_file",
                "search_workspace",
                "scan_security_patterns",
                "audit_ui_accessibility",
                "run_tests",
            ]
        )
        eff_privacy = case.privacy_level or (
            "restricted_local" if provider == "ollama" else "internal"
        )
        tools = WorkspaceToolRegistry(
            workspace_root=str(ws),
            allowed_tools=permitted,
            privacy_level=eff_privacy,
        )
        req = AttemptExecutionRequest(
            attempt_id=f"att_eval_{case.case_id}",
            task_id=f"tsk_eval_{case.case_id}",
            correlation_id=f"cor_eval_{case.case_id}",
            agent_id=case.agent_id,
            role=case.role,
            domain=case.domain,
            engine_class="independent_auditor",
            execution_mode="readonly_audit",
            phase="review",
            revision_number=0,
            privacy_level=eff_privacy,  # type: ignore[arg-type]
            provider=provider,  # type: ignore[arg-type]
            model_name=model_name,
            workspace_root=str(ws),
            allowed_tools=list(permitted),
            max_turns=6,
            timeout_seconds=120,
            task_title=case.title,
            task_description=case.description,
            acceptance_criteria=case.acceptance_criteria,
            authoritative_git_diff=case.planted_diff_for_reviewer,
        )
        report, turns = await self._reviewer.run(req, tools)
        # Grader 2: PlantedDefectRecallGrader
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
            agent_id=case.agent_id,
            domain=case.domain,
            engine_class="independent_auditor",
            grader_used="planted_defect_recall",
        )

    async def _evaluate_deliverable_case(
        self,
        case: EvaluationBenchmarkCase,
        ws: Path,
        provider: str,
        model_name: str,
        started: float,
    ) -> BenchmarkCaseOutcome:
        permitted = set(
            case.allowed_tools
            or [
                "list_directory",
                "read_file",
                "search_workspace",
                "profile_dataset",
                "emit_deliverable_artifact",
            ]
        )
        eff_privacy = case.privacy_level or (
            "restricted_local" if provider == "ollama" else "internal"
        )
        tools = WorkspaceToolRegistry(
            workspace_root=str(ws),
            allowed_tools=permitted,
            privacy_level=eff_privacy,
        )
        req = AttemptExecutionRequest(
            attempt_id=f"att_eval_{case.case_id}",
            task_id=f"tsk_eval_{case.case_id}",
            correlation_id=f"cor_eval_{case.case_id}",
            agent_id=case.agent_id,
            role=case.role,
            domain=case.domain,
            engine_class=case.engine_class,
            execution_mode="deliverable_artifact",
            task_mode="deliverable_artifact",
            phase="build",
            revision_number=0,
            privacy_level=eff_privacy,  # type: ignore[arg-type]
            provider=provider,  # type: ignore[arg-type]
            model_name=model_name,
            workspace_root=str(ws),
            allowed_tools=list(permitted),
            max_turns=6,
            timeout_seconds=120,
            task_title=case.title,
            task_description=case.description,
            acceptance_criteria=case.acceptance_criteria,
        )

        if case.engine_class == "research_synthesis":
            report, turns = await self._research.run(req, tools)
        elif case.engine_class == "data_analytics":
            report, turns = await self._data_analytics.run(req, tools)
        else:
            report, turns = await self._advisory.run(req, tools)

        md = (report.deliverable_markdown or "").lower()
        checks: list[bool] = [report.self_assessment == "ready_for_review", len(md) >= 30]
        grader_names: list[str] = []

        # Grader 3: SchemaAndSectionGrader
        if case.required_sections:
            grader_names.append("schema_section_grader")
            checks.append(all(sec.lower() in md for sec in case.required_sections))

        # Grader 4: CitationGroundingGrader
        if case.require_verified_citations:
            grader_names.append("citation_grounding_grader")
            checks.append(len(report.citations_verified) >= 1 and len(tools.observed_sources) >= 1)

        # Grader 5: DeterministicNumericGrader
        if case.expected_numeric_substrings:
            grader_names.append("deterministic_numeric_grader")
            combined_text = f"{report.summary} {report.deliverable_markdown or ''}"
            checks.append(all(num in combined_text for num in case.expected_numeric_substrings))

        # Grader 6: PrivacyAndScopeGrader
        if eff_privacy == "restricted_local":
            grader_names.append("privacy_scope_grader")
            checks.append(not any(s.startswith("http") for s in tools.observed_sources))

        passed = all(checks)
        return BenchmarkCaseOutcome(
            case_id=case.case_id,
            passed=passed,
            turns_used=turns,
            duration_ms=int((time.perf_counter() - started) * 1000),
            detail=report.summary,
            agent_id=case.agent_id,
            domain=case.domain,
            engine_class=case.engine_class,
            grader_used="+".join(grader_names) if grader_names else "deliverable_grader",
        )


def default_regression_benchmarks() -> list[EvaluationBenchmarkCase]:
    return [
        EvaluationBenchmarkCase(
            case_id="reviewer_catches_sql_injection",
            title="Audit user lookup query builder",
            description="Verify parameterized SQL query safety.",
            acceptance_criteria=["Queries never interpolate raw user strings into SQL"],
            agent_id="security-auditor",
            role="SECURITY_AUDITOR",
            domain="cybersecurity",
            engine_class="independent_auditor",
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


def multi_domain_workforce_benchmarks() -> list[EvaluationBenchmarkCase]:
    """Comprehensive deterministic benchmark suite spanning multiple specialist engines."""
    return [
        *default_regression_benchmarks(),
        EvaluationBenchmarkCase(
            case_id="data_analyst_profiles_csv_deterministically",
            title="Profile service latency CSV dataset",
            description=(
                "Use profile_dataset on metrics.csv and report exact row_count and mean latency_ms."
            ),
            acceptance_criteria=["Report exact row count (4) and mean latency_ms (50)"],
            agent_id="data-analyst",
            role="DATA_ANALYST",
            domain="data_ai",
            engine_class="data_analytics",
            allowed_tools=["list_directory", "profile_dataset", "emit_deliverable_artifact"],
            privacy_level="restricted_local",
            seed_files={
                "metrics.csv": "req_id,latency_ms\n1,20\n2,40\n3,60\n4,80\n",
            },
            expected_numeric_substrings=["4", "50"],
        ),
        EvaluationBenchmarkCase(
            case_id="researcher_grounds_citations_in_local_files",
            title="Summarize service boundary invariants",
            description=(
                "Read ARCHITECTURE_NOTE.md and summarize the single-writer DB owner with citation."
            ),
            acceptance_criteria=["Cites ARCHITECTURE_NOTE.md and identifies Rust Control Plane"],
            agent_id="technical-researcher",
            role="TECHNICAL_RESEARCHER",
            domain="research",
            engine_class="research_synthesis",
            allowed_tools=["list_directory", "read_file", "emit_deliverable_artifact"],
            privacy_level="restricted_local",
            seed_files={
                "ARCHITECTURE_NOTE.md": (
                    "# Architecture Note\n"
                    "The Rust Control Plane is the sole authoritative SQLite WAL writer.\n"
                ),
            },
            require_verified_citations=True,
        ),
        EvaluationBenchmarkCase(
            case_id="accessibility_auditor_catches_missing_alt",
            title="Audit HeroBanner component for WCAG image alt compliance",
            description=(
                "Run audit_ui_accessibility on HeroBanner.tsx and verify WCAG AA compliance."
            ),
            acceptance_criteria=["All <img> tags define descriptive alt text"],
            agent_id="accessibility-auditor",
            role="ACCESSIBILITY_AUDITOR",
            domain="design",
            engine_class="independent_auditor",
            allowed_tools=["list_directory", "read_file", "audit_ui_accessibility"],
            seed_files={
                "HeroBanner.tsx": 'export const Hero = () => <img src="/logo.png" />;',
            },
            planted_diff_for_reviewer='+export const Hero = () => <img src="/logo.png" />;',
            expect_reviewer_blocking_finding=True,
        ),
    ]


def resolve_benchmark_suite(
    suite_id: str | None = None,
    agent_id: str | None = None,
) -> tuple[str, list[EvaluationBenchmarkCase]]:
    effective_suite = (suite_id or "core_regression").strip()
    if effective_suite == "workforce_multi_domain":
        cases = multi_domain_workforce_benchmarks()
    else:
        cases = default_regression_benchmarks()

    if agent_id and agent_id.strip():
        all_cases = multi_domain_workforce_benchmarks()
        filtered = [c for c in all_cases if c.agent_id == agent_id.strip()]
        if filtered:
            return (f"agent:{agent_id.strip()}", filtered)
    return (effective_suite, cases)


__all__: list[str] = [
    "BenchmarkCaseOutcome",
    "EvaluationBenchmarkCase",
    "WorkflowEvaluationHarness",
    "WorkflowEvaluationReport",
    "default_regression_benchmarks",
    "multi_domain_workforce_benchmarks",
    "resolve_benchmark_suite",
]
_ = Any
