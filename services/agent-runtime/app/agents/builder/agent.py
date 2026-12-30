"""Functional BUILDER software development agent."""

from __future__ import annotations

import json
from typing import Any

from app.agents.base import BaseBoundedAgent
from app.contracts.execution import (
    AttemptExecutionRequest,
    BuilderExecutionReport,
    CandidateLesson,
    CriterionCoverage,
    FindingResolution,
)
from app.contracts.providers import ChatTurn
from app.memory.adapter import format_memory_context_block
from app.tools.registry import WorkspaceToolRegistry

BUILDER_SYSTEM_PROMPT = """You are BUILDER, an autonomous senior software engineering agent
operating inside an isolated Git worktree.

RULES:
1. Work strictly against the provided Task Description and Acceptance Criteria.
2. Inspect relevant existing files before modifying code. Never invent nonexistent paths or APIs.
3. Implement clean, modular, production-quality code AND automated tests where applicable.
4. Execute `run_tests` to verify your implementation before finalizing whenever tests apply.
5. Never claim tests passed if `run_tests` was not executed or failed.
6. Respond ONLY with a single valid JSON object matching this exact structure:
{
  "decision_summary": "Concise 1-sentence operator summary (<= 240 chars, no chain-of-thought)",
  "action": "call_tool" | "finalize",
  "tool_name": "name_of_tool_when_calling_tool_or_null",
  "tool_arguments": { ... },
  "final_report": {
    "summary": "Detailed summary of changes implemented and verification results",
    "architecture_notes": "Key design choices",
    "criteria_coverage": [
      {"criterion_index": 0, "satisfied": true, "evidence": "Exact file/function and test output"}
    ],
    "finding_resolutions": [
      {"finding_id": "FND-001", "status": "addressed", "resolution_detail": "Fix + verification"}
    ],
    "self_assessment": "ready_for_review" | "blocked" | "incomplete",
    "candidate_lessons": []
  }
}
Set `final_report` to `null` when calling a tool, and populate `final_report` when finalizing.
"""


class BuilderAgent(BaseBoundedAgent):
    """Executes bounded software implementation and revision turns inside an isolated worktree."""

    async def run(
        self,
        req: AttemptExecutionRequest,
        tools: WorkspaceToolRegistry,
    ) -> tuple[BuilderExecutionReport, int]:
        initial_listing = await tools.execute("list_directory", {"path": "."})
        criteria_block = "\n".join(
            f"  [{idx}] {c}" for idx, c in enumerate(req.acceptance_criteria)
        )
        findings_block = ""
        if req.prior_findings:
            serialized = json.dumps([f.model_dump() for f in req.prior_findings], indent=2)
            findings_block = (
                "\n\nPRIOR REVIEWER FINDINGS TO RESOLVE IN THIS REVISION:\n"
                f"{serialized}\n"
                "Resolve all critical/major findings, re-run tests, and fill `finding_resolutions`."
            )

        directive_block = ""
        if req.system_directive.strip():
            directive_block = (
                f"\nSPECIALIST DIRECTIVE ({req.role} · domain={req.domain}):\n"
                f"{req.system_directive}\n"
            )
        if req.file_scope_globs:
            directive_block += (
                f"\nWRITE SCOPE CONTAINMENT: You may ONLY create or modify files matching "
                f"{req.file_scope_globs}.\n"
            )

        system_msg = (
            f"{BUILDER_SYSTEM_PROMPT}\n"
            f"{directive_block}\n"
            f"PERMITTED TOOLS:\n{tools.describe_permitted_tools()}\n\n"
            f"MEMORY CONTEXT:\n{format_memory_context_block(req.memory_context)}"
        )
        user_msg = (
            f"TASK TITLE: {req.task_title}\n"
            f"REVISION: {req.revision_number}\n"
            f"MAX TURNS: {req.max_turns}\n\n"
            f"DESCRIPTION:\n{req.task_description}\n\n"
            f"ACCEPTANCE CRITERIA:\n{criteria_block}"
            f"{findings_block}\n\n"
            f"INITIAL WORKSPACE ROOT LISTING:\n{initial_listing.output}"
        )

        messages: list[ChatTurn] = [
            ChatTurn(role="system", content=system_msg),
            ChatTurn(role="user", content=user_msg),
        ]

        turns_used = 0
        raw_final_report: dict[str, Any] | None = None

        for turn in range(1, req.max_turns + 1):
            turns_used = turn
            if turn == req.max_turns:
                messages.append(
                    ChatTurn(
                        role="user",
                        content=(
                            f"FINAL TURN ({turn}/{req.max_turns}): You must now return "
                            '`"action": "finalize"` with a truthful `final_report` summarizing '
                            "exact work completed and evidence collected."
                        ),
                    )
                )

            decision, _ = await self.invoke_step(req, turn, messages)

            if decision.action == "finalize" or not decision.tool_name:
                raw_final_report = decision.final_report or {
                    "summary": decision.decision_summary,
                    "self_assessment": "ready_for_review" if tools.files_changed else "incomplete",
                }
                break

            outcome = await self.execute_tool_with_telemetry(
                req,
                turn,
                tools,
                decision.tool_name,
                decision.tool_arguments,
            )
            messages.append(
                ChatTurn(
                    role="assistant",
                    content=json.dumps(
                        {
                            "decision_summary": decision.decision_summary,
                            "action": "call_tool",
                            "tool_name": decision.tool_name,
                            "tool_arguments": decision.tool_arguments,
                        }
                    ),
                )
            )
            messages.append(
                ChatTurn(
                    role="user",
                    content=(
                        f"[Turn {turn}/{req.max_turns} Tool Result: "
                        f"{decision.tool_name} -> {outcome.status}]\n"
                        f"{outcome.output[:6000]}"
                    ),
                )
            )

        report = self._build_verified_report(req, tools, raw_final_report or {})
        return report, turns_used

    def _build_verified_report(
        self,
        req: AttemptExecutionRequest,
        tools: WorkspaceToolRegistry,
        raw: dict[str, Any],
    ) -> BuilderExecutionReport:
        summary = str(raw.get("summary") or "").strip()
        if len(summary) < 10:
            files_cnt = len(tools.files_changed)
            tests_cnt = len(tools.tests_executed)
            summary = (
                f"Completed build attempt for '{req.task_title}' "
                f"({files_cnt} file(s) modified, {tests_cnt} test run(s))."
            )

        raw_cov = raw.get("criteria_coverage")
        coverage: list[CriterionCoverage] = []
        if isinstance(raw_cov, list):
            for item in raw_cov:
                if isinstance(item, dict) and "criterion_index" in item:
                    coverage.append(
                        CriterionCoverage(
                            criterion_index=int(item.get("criterion_index", 0)),
                            satisfied=bool(item.get("satisfied", False)),
                            evidence=str(item.get("evidence") or "Reported by Builder"),
                        )
                    )
        if not coverage:
            default_ok = bool(tools.files_changed) and all(
                t.exit_code == 0 for t in tools.tests_executed
            )
            coverage = [
                CriterionCoverage(
                    criterion_index=i,
                    satisfied=default_ok,
                    evidence="Derived from workspace modifications and test execution state",
                )
                for i in range(len(req.acceptance_criteria))
            ]

        resolutions: list[FindingResolution] = []
        raw_res = raw.get("finding_resolutions")
        if isinstance(raw_res, list):
            for item in raw_res:
                if isinstance(item, dict) and item.get("finding_id"):
                    status = str(item.get("status", "addressed"))
                    if status not in {"addressed", "disputed_with_evidence"}:
                        status = "addressed"
                    resolutions.append(
                        FindingResolution(
                            finding_id=str(item["finding_id"]),
                            status=status,  # type: ignore[arg-type]
                            resolution_detail=str(
                                item.get("resolution_detail") or "Updated implementation"
                            ),
                        )
                    )

        lessons: list[CandidateLesson] = []
        raw_lessons = raw.get("candidate_lessons")
        if isinstance(raw_lessons, list):
            for item in raw_lessons[:2]:
                if isinstance(item, dict) and item.get("title") and item.get("content"):
                    lessons.append(
                        CandidateLesson(
                            title=str(item["title"]),
                            content=str(item["content"]),
                        )
                    )

        assessment = str(raw.get("self_assessment", "ready_for_review"))
        if assessment not in {"ready_for_review", "blocked", "incomplete"}:
            assessment = "ready_for_review"

        # Truthfulness guard: failed latest test run prevents ready_for_review claim
        if tools.tests_executed and tools.tests_executed[-1].exit_code != 0:
            assessment = "incomplete"

        return BuilderExecutionReport(
            attempt_id=req.attempt_id,
            task_id=req.task_id,
            summary=summary,
            architecture_notes=str(raw.get("architecture_notes") or ""),
            files_changed=list(tools.files_changed.values()),
            tests_executed=list(tools.tests_executed),
            criteria_coverage=coverage,
            finding_resolutions=resolutions,
            self_assessment=assessment,  # type: ignore[arg-type]
            candidate_lessons=lessons,
        )
