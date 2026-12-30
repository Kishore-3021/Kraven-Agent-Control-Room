"""Unit tests for KRAVEN multi-specialist engines, sandboxed domain tools, and graders."""

from __future__ import annotations

import json
import sqlite3
from pathlib import Path
from typing import Any

import httpx
import pytest

from app.agents.specialists.engines import (
    AdvisoryPlanningEngine,
    DataAnalyticsEngine,
    ResearchSynthesisEngine,
)
from app.config.settings import RuntimeSettings
from app.contracts.execution import AttemptExecutionRequest
from app.contracts.providers import ChatTurn, ModelInvocationResult
from app.evaluations.harness import (
    WorkflowEvaluationHarness,
    multi_domain_workforce_benchmarks,
)
from app.execution.emitter import ControlPlaneCallbackClient
from app.providers.base import LLMProvider
from app.providers.router import ProviderCoordinator
from app.tools.domain_tools import (
    audit_ui_accessibility,
    fetch_public_doc,
    inspect_dependencies,
    profile_dataset,
    scan_security_patterns,
    validate_schema_contract,
)
from app.tools.path_guard import PathViolationError, WorkspacePathGuard
from app.tools.registry import WorkspaceToolRegistry


def _noop_emitter() -> ControlPlaneCallbackClient:
    return ControlPlaneCallbackClient(
        RuntimeSettings(),
        transport=httpx.MockTransport(lambda _r: httpx.Response(202, json={"accepted": 1})),
    )


def test_specialist_file_scope_globs_enforce_write_boundaries(tmp_path: Path) -> None:
    guard = WorkspacePathGuard(tmp_path, allowed_write_globs=["docs/**", "**/*.md", "README.md"])
    allowed = guard.resolve_write_path("docs/api_guide.md")
    assert allowed.name == "api_guide.md"

    with pytest.raises(PathViolationError):
        guard.resolve_write_path("src/auth.py")


@pytest.mark.asyncio
async def test_domain_specialist_tools_operate_deterministically(tmp_path: Path) -> None:
    # 1. Plant security sink, UI a11y defect, manifest, CSV, and SQLite DB
    (tmp_path / "vuln.py").write_text(
        'def bad(u):\n    return f"SELECT * FROM accounts WHERE name = \'{u}\'"\n',
        encoding="utf-8",
    )
    (tmp_path / "View.tsx").write_text(
        'export const V = () => <div onClick={() => {}}><img src="/x.png" /></div>;',
        encoding="utf-8",
    )
    (tmp_path / "tokens.css").write_text(":root { --kr-violet: #8B5CF6; }", encoding="utf-8")
    (tmp_path / "package.json").write_text(
        json.dumps({"name": "demo", "dependencies": {"react": "^18.3.1", "bad-pkg": "*"}}),
        encoding="utf-8",
    )
    (tmp_path / "sample.csv").write_text(
        "user,score\nalice,10\nbob,20\ncarol,30\n",
        encoding="utf-8",
    )
    db_file = tmp_path / "telemetry.db"
    conn = sqlite3.connect(db_file)
    conn.execute("CREATE TABLE runs (id INT, tokens INT)")
    conn.execute("INSERT INTO runs VALUES (1, 120), (2, 280)")
    conn.commit()
    conn.close()

    guard = WorkspacePathGuard(tmp_path)

    sast_out = scan_security_patterns(guard, ".")
    assert "[SEC-SQLI]" in sast_out

    deps_out = inspect_dependencies(guard, ".")
    assert "bad-pkg" in deps_out

    a11y_out = audit_ui_accessibility(guard, ".")
    assert "[A11Y-IMG-ALT]" in a11y_out
    assert "[A11Y-INTERACTIVE-DIV]" in a11y_out
    assert "--kr-violet" in a11y_out

    schema_out = validate_schema_contract(guard, "package.json")
    assert "[VALID JSON OBJECT]" in schema_out

    csv_profile = json.loads(profile_dataset(guard, "sample.csv"))
    assert csv_profile["row_count"] == 3
    assert csv_profile["columns"]["score"]["mean"] == 20.0
    assert csv_profile["columns"]["score"]["median"] == 20.0

    sql_profile = json.loads(
        profile_dataset(guard, "telemetry.db", "SELECT SUM(tokens) AS total FROM runs")
    )
    assert sql_profile["rows"][0]["total"] == 400

    blocked_mutation = profile_dataset(guard, "telemetry.db", "DROP TABLE runs")
    assert "Blocked SQL query" in blocked_mutation

    # Privacy gate blocks external HTTPS fetch under restricted_local
    status, msg = await fetch_public_doc("https://example.com/docs", "restricted_local")
    assert status == "blocked"
    assert "PRIVACY GATE BLOCKED" in msg


class _MultiDomainScriptedProvider(LLMProvider):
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
        _ = (privacy_level, json_schema, timeout_seconds)
        sys_text = messages[0].content
        full_text = "\n".join(m.content for m in messages)

        # Auditor engine cases (SQLi & Accessibility)
        if "You are REVIEWER" in sys_text:
            payload: dict[str, Any] = {
                "decision_summary": "Detected blocking defect in target file",
                "action": "finalize",
                "tool_name": None,
                "tool_arguments": {},
                "final_report": {
                    "verdict": "changes_requested",
                    "summary": "Identified critical/major defect violating acceptance criteria.",
                    "findings": [
                        {
                            "id": "FND-001",
                            "severity": "major",
                            "category": "security",
                            "title": "Planted benchmark defect caught",
                            "description": "Detected unsafe pattern in submitted diff.",
                            "evidence": {
                                "file_path": "target",
                                "line_start": 1,
                                "snippet_or_output": "defect snippet",
                            },
                            "impact": "Violates security or accessibility baseline.",
                            "recommended_correction": "Remediate defect and re-verify.",
                            "verification_method": "Re-run domain scanner.",
                        }
                    ],
                    "criteria_verification": [
                        {"criterion_index": 0, "verified": False, "evidence": "Defect present"}
                    ],
                },
            }
            return self._wrap(model_name, payload)

        # Data Analytics engine case
        if "QUANTITATIVE DATA" in sys_text:
            if "Tool Result: profile_dataset" not in full_text:
                return self._wrap(
                    model_name,
                    {
                        "decision_summary": "Profiling metrics.csv deterministically",
                        "action": "call_tool",
                        "tool_name": "profile_dataset",
                        "tool_arguments": {"path": "metrics.csv"},
                        "final_report": None,
                    },
                )
            return self._wrap(
                model_name,
                {
                    "decision_summary": "Finalizing verified CSV dataset metrics",
                    "action": "finalize",
                    "tool_name": None,
                    "tool_arguments": {},
                    "final_report": {
                        "summary": "Dataset metrics.csv contains 4 rows with mean latency 50.0 ms.",
                        "deliverable_name": "latency-profile.md",
                        "deliverable_markdown": (
                            "# Service Latency Profile\n\n- Row Count: 4\n- Mean Latency: 50.0 ms\n"
                        ),
                        "citations": ["metrics.csv"],
                        "self_assessment": "ready_for_review",
                    },
                },
            )

        # Research Synthesis engine case
        if "RESEARCH & SYNTHESIS" in sys_text:
            if "Tool Result: read_file" not in full_text:
                return self._wrap(
                    model_name,
                    {
                        "decision_summary": "Reading ARCHITECTURE_NOTE.md",
                        "action": "call_tool",
                        "tool_name": "read_file",
                        "tool_arguments": {"path": "ARCHITECTURE_NOTE.md"},
                        "final_report": None,
                    },
                )
            return self._wrap(
                model_name,
                {
                    "decision_summary": "Synthesizing grounded architecture brief",
                    "action": "finalize",
                    "tool_name": None,
                    "tool_arguments": {},
                    "final_report": {
                        "summary": "Rust Control Plane is the sole SQLite WAL writer.",
                        "deliverable_name": "boundary-brief.md",
                        "deliverable_markdown": (
                            "# Service Boundary Summary\n\n"
                            "Per `ARCHITECTURE_NOTE.md`, Rust Control Plane owns SQLite writes.\n"
                        ),
                        "citations": ["ARCHITECTURE_NOTE.md", "hallucinated_nonexistent.md"],
                        "self_assessment": "ready_for_review",
                    },
                },
            )

        # Advisory Planning engine case
        return self._wrap(
            model_name,
            {
                "decision_summary": "Emitting structured executive plan",
                "action": "finalize",
                "tool_name": None,
                "tool_arguments": {},
                "final_report": {
                    "summary": "Created prioritized action plan with risk mitigations.",
                    "deliverable_name": "exec-plan.md",
                    "deliverable_markdown": (
                        "# Executive Plan\n\n## Priorities\n1. Ship Phase W1\n\n"
                        "## Risks\n- 8GB VRAM\n"
                    ),
                    "self_assessment": "ready_for_review",
                },
            },
        )

    def _wrap(self, model_name: str, payload: dict[str, Any]) -> ModelInvocationResult:
        return ModelInvocationResult(
            provider="ollama",
            model_name=model_name,
            latency_ms=25,
            prompt_tokens=120,
            completion_tokens=60,
            total_tokens=180,
            raw_text=json.dumps(payload),
            parsed_payload=payload,
        )


@pytest.mark.asyncio
async def test_multi_domain_engines_and_evaluation_graders_pass(tmp_path: Path) -> None:
    prov = _MultiDomainScriptedProvider()
    coord = ProviderCoordinator(gemini=prov, ollama=prov)

    # 1. Verify ResearchSynthesisEngine strips unverified citations while keeping grounded ones
    (tmp_path / "ARCHITECTURE_NOTE.md").write_text(
        "Rust Control Plane owns SQLite WAL.\n",
        encoding="utf-8",
    )
    research_engine = ResearchSynthesisEngine(providers=coord, emitter=_noop_emitter())
    r_tools = WorkspaceToolRegistry(
        workspace_root=str(tmp_path),
        allowed_tools={"list_directory", "read_file", "emit_deliverable_artifact"},
        privacy_level="restricted_local",
    )
    r_req = AttemptExecutionRequest(
        attempt_id="att_res_1",
        task_id="tsk_res_1",
        correlation_id="cor_res_1",
        agent_id="technical-researcher",
        role="TECHNICAL_RESEARCHER",
        domain="research",
        engine_class="research_synthesis",
        execution_mode="deliverable_artifact",
        task_mode="deliverable_artifact",
        phase="build",
        revision_number=0,
        privacy_level="restricted_local",
        provider="ollama",
        model_name="qwen3.5:4b",
        workspace_root=str(tmp_path),
        allowed_tools=list(r_tools.allowed_tools),
        task_title="Research database writer",
        task_description="Cite the owner of SQLite writes.",
        acceptance_criteria=["Cites ARCHITECTURE_NOTE.md"],
    )
    r_report, _ = await research_engine.run(r_req, r_tools)
    assert r_report.self_assessment == "ready_for_review"
    assert "ARCHITECTURE_NOTE.md" in r_report.citations_verified
    assert "hallucinated_nonexistent.md" not in r_report.citations_verified

    # 2. Verify DataAnalyticsEngine & AdvisoryPlanningEngine + full multi-domain benchmark suite
    advisory_engine = AdvisoryPlanningEngine(providers=coord, emitter=_noop_emitter())
    a_tools = WorkspaceToolRegistry(
        workspace_root=str(tmp_path),
        allowed_tools={"list_directory", "emit_deliverable_artifact"},
        privacy_level="restricted_local",
    )
    a_report, _ = await advisory_engine.run(
        r_req.model_copy(
            update={
                "agent_id": "executive-planner",
                "role": "EXECUTIVE_PLANNER",
                "domain": "personal_assistance",
                "engine_class": "advisory_planning",
            }
        ),
        a_tools,
    )
    assert a_report.deliverable_markdown is not None
    assert "Executive Plan" in a_report.deliverable_markdown

    harness = WorkflowEvaluationHarness(coord)
    suite_report = await harness.run_suite(
        multi_domain_workforce_benchmarks(),
        suite_id="workforce_multi_domain",
    )
    assert suite_report.total_cases == 4
    assert suite_report.passed_cases == 4
    assert suite_report.pass_rate == 1.0
    assert DataAnalyticsEngine is not None
