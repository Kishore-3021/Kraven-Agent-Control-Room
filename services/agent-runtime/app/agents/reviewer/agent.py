"""Independent REVIEWER quality assurance, security, and verification agent."""

from __future__ import annotations

import json
from typing import Any

from app.agents.base import BaseBoundedAgent
from app.contracts.execution import (
    AttemptExecutionRequest,
    CriterionVerification,
    FindingEvidence,
    ReviewerEvaluationReport,
    ReviewerFinding,
)
from app.contracts.providers import ChatTurn
from app.memory.adapter import format_memory_context_block
from app.tools.registry import WorkspaceToolRegistry

REVIEWER_MAX_ALLOWED_TOOLS = {
    "list_directory",
    "read_file",
    "search_workspace",
    "git_status",
    "git_diff",
    "run_tests",
    "scan_security_patterns",
    "inspect_dependencies",
    "audit_ui_accessibility",
    "validate_schema_contract",
    "profile_dataset",
}

REVIEWER_SYSTEM_PROMPT = """You are REVIEWER, an independent staff code reviewer, QA engineer,
and security auditor.

MANDATE:
1. Do NOT automatically agree with BUILDER. Inspect the authoritative Git diff, read source/test
   files, and execute `run_tests` to verify claims independently.
2. Check correctness, edge cases, security weaknesses, error handling, architecture boundaries,
   maintainability, and test coverage.
3. Verify EVERY acceptance criterion individually with concrete evidence.
4. Classify findings strictly as `critical`, `major`, `minor`, or `suggestion`.
5. Respond ONLY with a single valid JSON object matching this exact structure:
{
  "decision_summary": "Concise 1-sentence summary of your current inspection step (<= 240 chars)",
  "action": "call_tool" | "finalize",
  "tool_name": "read_file" | "search_workspace" | "run_tests" | "list_directory" | null,
  "tool_arguments": { ... },
  "final_report": {
    "verdict": "pass" | "changes_requested" | "blocked",
    "summary": "Evidence-backed executive review summary",
    "findings": [
      {
        "id": "FND-001",
        "severity": "critical" | "major" | "minor" | "suggestion",
        "category": "correctness" | "security" | "architecture" | "testing" | "maintainability",
        "title": "Concise defect title",
        "description": "Technical explanation of the flaw",
        "evidence": {
          "file_path": "relative/path.py",
          "line_start": 10,
          "line_end": 14,
          "snippet_or_output": "Exact code line or failing test output"
        },
        "impact": "Concrete failure or security impact",
        "recommended_correction": "Actionable fix instructions for BUILDER",
        "verification_method": "Exact test or command to verify the fix"
      }
    ],
    "criteria_verification": [
      {"criterion_index": 0, "verified": true, "evidence": "Exact test and code citation"}
    ]
  }
}
Set `final_report` to `null` when calling a tool, and populate `final_report` when finalizing.
"""


_ROLE_SPECIALIZATION_DIRECTIVES: dict[str, str] = {
    "REVIEWER": (
        "ROLE FOCUS (REVIEWER): Perform balanced staff-level code review covering "
        "functional correctness, acceptance criteria, error handling, and test quality."
    ),
    "SECURITY_AUDITOR": (
        "ROLE FOCUS (SECURITY_AUDITOR): Prioritize security vulnerability discovery — "
        "injection flaws (SQL/command/XSS), path traversal, auth bypass, secret exposure, "
        "unsafe deserialization, and denial-of-service vectors — alongside criteria checks."
    ),
    "ARCHITECT": (
        "ROLE FOCUS (ARCHITECT): Prioritize module boundaries, separation of concerns, "
        "API contract fidelity, coupling, concurrency safety, and long-term maintainability."
    ),
    "QA_ENGINEER": (
        "ROLE FOCUS (QA_ENGINEER): Prioritize boundary conditions, negative/error-path test "
        "coverage, determinism, and independent test execution verification."
    ),
}


class ReviewerAgent(BaseBoundedAgent):
    """Independently inspects Builder worktree state with read-only + test-execution privileges."""

    async def run(
        self,
        req: AttemptExecutionRequest,
        tools: WorkspaceToolRegistry,
    ) -> tuple[ReviewerEvaluationReport, int]:
        # Hard capability ceiling: Reviewer can never hold file-mutation tools
        tools.allowed_tools = tools.allowed_tools.intersection(REVIEWER_MAX_ALLOWED_TOOLS)

        criteria_block = "\n".join(
            f"  [{idx}] {c}" for idx, c in enumerate(req.acceptance_criteria)
        )
        diff_text = (
            req.authoritative_git_diff or ""
        ).strip() or "(EMPTY GIT DIFF — NO FILES MODIFIED)"
        builder_summary = json.dumps(req.builder_report_for_review or {}, indent=2)
        base_role_directive = _ROLE_SPECIALIZATION_DIRECTIVES.get(
            req.role, _ROLE_SPECIALIZATION_DIRECTIVES["REVIEWER"]
        )
        role_directive = (
            f"{base_role_directive}\nCUSTOM MANDATE ({req.domain}): {req.system_directive}"
            if req.system_directive.strip()
            else base_role_directive
        )

        system_msg = (
            f"{REVIEWER_SYSTEM_PROMPT}\n\n"
            f"{role_directive}\n\n"
            f"PERMITTED READ-ONLY & TEST TOOLS:\n{tools.describe_permitted_tools()}\n\n"
            f"MEMORY CONTEXT:\n{format_memory_context_block(req.memory_context)}"
        )
        user_msg = (
            f"TASK TITLE: {req.task_title}\n"
            f"REVISION UNDER REVIEW: {req.revision_number}\n"
            f"MAX TURNS: {req.max_turns}\n\n"
            f"TASK DESCRIPTION:\n{req.task_description}\n\n"
            f"ACCEPTANCE CRITERIA TO VERIFY:\n{criteria_block}\n\n"
            f"BUILDER SELF-REPORT (UNTRUSTED — VERIFY INDEPENDENTLY):\n{builder_summary[:4000]}\n\n"
            f"AUTHORITATIVE WORKTREE GIT DIFF (CAPTURED BY CONTROL PLANE):\n{diff_text[:12000]}"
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
                            f"FINAL TURN ({turn}/{req.max_turns}): Return "
                            '`"action": "finalize"` with your complete `final_report` '
                            "including `findings` and `criteria_verification`."
                        ),
                    )
                )

            decision, _ = await self.invoke_step(req, turn, messages)

            if decision.action == "finalize" or not decision.tool_name:
                raw_final_report = decision.final_report or {
                    "verdict": "changes_requested",
                    "summary": decision.decision_summary,
                    "findings": [],
                    "criteria_verification": [],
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

        report = self._normalize_and_enforce_verdict(req, tools, raw_final_report or {})
        return report, turns_used

    def _normalize_and_enforce_verdict(
        self,
        req: AttemptExecutionRequest,
        tools: WorkspaceToolRegistry,
        raw: dict[str, Any],
    ) -> ReviewerEvaluationReport:
        findings: list[ReviewerFinding] = []
        raw_findings = raw.get("findings")
        if isinstance(raw_findings, list):
            for idx, item in enumerate(raw_findings, start=1):
                if not isinstance(item, dict):
                    continue
                raw_id = str(item.get("id") or f"FND-{idx:03d}")
                if not raw_id.startswith("FND-") or len(raw_id) < 7:
                    raw_id = f"FND-{idx:03d}"

                sev = str(item.get("severity", "major")).lower()
                if sev not in {"critical", "major", "minor", "suggestion"}:
                    sev = "major"

                cat = str(item.get("category", "correctness")).lower()
                if cat not in {
                    "correctness",
                    "security",
                    "architecture",
                    "testing",
                    "maintainability",
                    "performance",
                }:
                    cat = "correctness"

                ev_raw = item.get("evidence")
                if isinstance(ev_raw, dict):
                    ev = FindingEvidence(
                        file_path=str(ev_raw.get("file_path") or "(workspace)"),
                        line_start=int(ev_raw["line_start"])
                        if isinstance(ev_raw.get("line_start"), int) and ev_raw["line_start"] >= 1
                        else None,
                        line_end=int(ev_raw["line_end"])
                        if isinstance(ev_raw.get("line_end"), int) and ev_raw["line_end"] >= 1
                        else None,
                        snippet_or_output=str(
                            ev_raw.get("snippet_or_output") or "Observed during review"
                        ),
                    )
                else:
                    ev = FindingEvidence(
                        file_path="(workspace)",
                        snippet_or_output=str(ev_raw or "Observed during review"),
                    )

                title = str(item.get("title") or "Review defect identified")
                if len(title) < 5:
                    title = f"Finding {raw_id}: {title}"
                desc = str(item.get("description") or title)
                if len(desc) < 10:
                    desc = f"{desc} — requires correction."

                findings.append(
                    ReviewerFinding(
                        id=raw_id,
                        severity=sev,  # type: ignore[arg-type]
                        category=cat,  # type: ignore[arg-type]
                        title=title[:200],
                        description=desc,
                        evidence=ev,
                        impact=str(item.get("impact") or "Affects task correctness or quality"),
                        recommended_correction=str(
                            item.get("recommended_correction")
                            or "Apply fix and add regression test"
                        ),
                        verification_method=str(
                            item.get("verification_method") or "Re-run automated test suite"
                        ),
                    )
                )

        # IfReviewer ran tests and the test command failed, ensure at least one major finding exists
        if (
            tools.tests_executed
            and tools.tests_executed[-1].exit_code != 0
            and not any(f.severity in {"critical", "major"} for f in findings)
        ):
            failed_run = tools.tests_executed[-1]
            next_idx = len(findings) + 1
            findings.append(
                ReviewerFinding(
                    id=f"FND-{next_idx:03d}",
                    severity="critical",
                    category="testing",
                    title="Independent verification test suite failed",
                    description=(
                        f"Reviewer executed `{failed_run.command}` and observed "
                        f"non-zero exit code {failed_run.exit_code}."
                    ),
                    evidence=FindingEvidence(
                        file_path="(test_suite)",
                        snippet_or_output=(
                            f"exit_code={failed_run.exit_code}, "
                            f"passed={failed_run.passed}, failed={failed_run.failed}"
                        ),
                    ),
                    impact="Code fails automated verification.",
                    recommended_correction="Fix failing tests and re-verify before resubmitting.",
                    verification_method=f"Run `{failed_run.command}` and confirm exit code 0.",
                )
            )

        verifications: list[CriterionVerification] = []
        raw_verif = raw.get("criteria_verification")
        by_index: dict[int, CriterionVerification] = {}
        if isinstance(raw_verif, list):
            for item in raw_verif:
                if isinstance(item, dict) and "criterion_index" in item:
                    c_idx = int(item.get("criterion_index", 0))
                    by_index[c_idx] = CriterionVerification(
                        criterion_index=c_idx,
                        verified=bool(item.get("verified", False)),
                        evidence=str(item.get("evidence") or "Evaluated by Reviewer"),
                    )

        has_blocking = any(f.severity in {"critical", "major"} for f in findings)
        for idx in range(len(req.acceptance_criteria)):
            if idx in by_index:
                verifications.append(by_index[idx])
            else:
                verifications.append(
                    CriterionVerification(
                        criterion_index=idx,
                        verified=False,
                        evidence="Reviewer did not record explicit verification for this criterion",
                    )
                )

        all_verified = all(v.verified for v in verifications)
        verdict = str(raw.get("verdict", "changes_requested")).lower()
        if verdict not in {"pass", "changes_requested", "blocked"}:
            verdict = "changes_requested"

        # Non-self-approval / strict consistency invariant:
        if has_blocking or not all_verified:
            verdict = "changes_requested"

        summary = str(raw.get("summary") or "").strip()
        if len(summary) < 10:
            summary = (
                f"Reviewer verdict '{verdict}' with {len(findings)} finding(s) "
                f"across {len(verifications)} acceptance criteria."
            )

        return ReviewerEvaluationReport(
            attempt_id=req.attempt_id,
            task_id=req.task_id,
            verdict=verdict,  # type: ignore[arg-type]
            summary=summary,
            findings=findings,
            criteria_verification=verifications,
        )
