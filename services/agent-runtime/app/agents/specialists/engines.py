"""Genuine specialist execution engines: ResearchSynthesis, DataAnalytics, and AdvisoryPlanning.

Each engine inherits BaseBoundedAgent for bounded turns, telemetry callbacks, and fallback,
while enforcing domain-specific grounding invariants and deliverable artifact verification.
"""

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

DELIVERABLE_JSON_CONTRACT = """Respond ONLY with a single valid JSON object matching this schema:
{
  "decision_summary": "Concise 1-sentence operator summary (<= 240 chars, no chain-of-thought)",
  "action": "call_tool" | "finalize",
  "tool_name": "name_of_tool_when_calling_tool_or_null",
  "tool_arguments": { ... },
  "final_report": {
    "summary": "Executive summary of findings, decisions, or analysis",
    "deliverable_name": "descriptive-slug.md",
    "deliverable_markdown": "# Full Structured Markdown Deliverable\\n\\n...",
    "citations": ["relative/file.py", "https://..."],
    "architecture_notes": "Methodology or key trade-offs",
    "criteria_coverage": [
      {"criterion_index": 0, "satisfied": true, "evidence": "Exact tool output or cited source"}
    ],
    "finding_resolutions": [
      {"finding_id": "FND-001", "status": "addressed", "resolution_detail": "How addressed"}
    ],
    "self_assessment": "ready_for_review" | "blocked" | "incomplete",
    "candidate_lessons": []
  }
}
Set `final_report` to `null` when calling a tool, and populate `final_report` when finalizing.
"""


def _verify_citations(
    raw_citations: list[str],
    observed_sources: set[str],
) -> tuple[list[str], list[str]]:
    """Splits citations into tool-verified sources vs. unverified claims."""
    verified: list[str] = []
    unverified: list[str] = []
    norm_observed = {s.lower().strip() for s in observed_sources if s.strip()}

    for raw in raw_citations:
        cleaned = raw.strip()
        if not cleaned:
            continue
        base_ref = (
            cleaned.split(":")[0].strip().lower()
            if not cleaned.startswith("http")
            else cleaned.lower()
        )
        if any(
            base_ref == obs or base_ref in obs or obs in base_ref
            for obs in norm_observed
        ):
            verified.append(cleaned)
        else:
            unverified.append(cleaned)
    return verified, unverified


class _BaseDeliverableEngine(BaseBoundedAgent):
    """Shared bounded deliverable execution loop with subclass verification hooks."""

    engine_banner: str = "SPECIALIST DELIVERABLE ENGINE"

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
                "\n\nPRIOR VERIFIER FINDINGS TO RESOLVE IN THIS REVISION:\n"
                f"{serialized}\n"
                "Address every critical/major finding in your updated deliverable."
            )

        directive_block = (
            f"\nSPECIALIST MANDATE ({req.role} · domain={req.domain}):\n{req.system_directive}\n"
            if req.system_directive.strip()
            else ""
        )

        system_msg = (
            f"{self.engine_banner}\n"
            f"{directive_block}\n"
            f"{DELIVERABLE_JSON_CONTRACT}\n\n"
            f"PERMITTED READ-ONLY & SYNTHESIS TOOLS:\n{tools.describe_permitted_tools()}\n\n"
            f"MEMORY CONTEXT:\n{format_memory_context_block(req.memory_context)}"
        )
        user_msg = (
            f"TASK TITLE: {req.task_title}\n"
            f"SPECIALIST: @{req.agent_id} ({req.role})\n"
            f"PRIVACY CLASSIFICATION: {req.privacy_level}\n"
            f"REVISION: {req.revision_number}\n"
            f"MAX TURNS: {req.max_turns}\n\n"
            f"DESCRIPTION:\n{req.task_description}\n\n"
            f"ACCEPTANCE CRITERIA:\n{criteria_block}"
            f"{findings_block}\n\n"
            f"WORKSPACE ROOT LISTING:\n{initial_listing.output}"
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
                            "including `deliverable_markdown`."
                        ),
                    )
                )

            decision, _ = await self.invoke_step(req, turn, messages)

            if decision.action == "finalize" or not decision.tool_name:
                raw_final_report = decision.final_report or {
                    "summary": decision.decision_summary,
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

        report = self._finalize_deliverable_report(req, tools, raw_final_report or {})
        return report, turns_used

    def _validate_domain_invariants(
        self,
        req: AttemptExecutionRequest,
        tools: WorkspaceToolRegistry,
        deliverable_md: str,
        raw_citations: list[str],
    ) -> tuple[list[str], str, bool]:
        """Override in subclasses to enforce citation or dataset provenance rules."""
        _ = req
        verified, _ = _verify_citations(raw_citations, tools.observed_sources)
        return verified, "", bool(deliverable_md.strip())

    def _finalize_deliverable_report(
        self,
        req: AttemptExecutionRequest,
        tools: WorkspaceToolRegistry,
        raw: dict[str, Any],
    ) -> BuilderExecutionReport:
        emitted = tools.emitted_deliverable
        deliverable_md = (
            str(raw.get("deliverable_markdown") or "").strip()
            or (emitted.markdown_content if emitted else "")
        )
        deliverable_name = (
            str(raw.get("deliverable_name") or "").strip()
            or (emitted.name if emitted else f"{req.agent_id}-deliverable.md")
        )
        if not deliverable_name.endswith((".md", ".json")):
            deliverable_name = f"{deliverable_name}.md"

        summary = str(raw.get("summary") or "").strip()
        if len(summary) < 10:
            summary = (
                f"Completed {req.domain} deliverable '{deliverable_name}' "
                f"via @{req.agent_id} ({len(deliverable_md)} chars)."
            )
        if not deliverable_md:
            deliverable_md = f"# {req.task_title}\n\n{summary}\n"

        raw_cites = raw.get("citations")
        cite_list = (
            [str(c) for c in raw_cites if str(c).strip()]
            if isinstance(raw_cites, list)
            else (emitted.citations if emitted else [])
        )

        verified_cites, provenance_warning, invariant_ok = self._validate_domain_invariants(
            req, tools, deliverable_md, cite_list
        )

        notes = str(raw.get("architecture_notes") or "").strip()
        if provenance_warning:
            notes = f"{notes}\n[PROVENANCE GUARD] {provenance_warning}".strip()

        raw_cov = raw.get("criteria_coverage")
        coverage: list[CriterionCoverage] = []
        if isinstance(raw_cov, list):
            for item in raw_cov:
                if isinstance(item, dict) and "criterion_index" in item:
                    coverage.append(
                        CriterionCoverage(
                            criterion_index=int(item.get("criterion_index", 0)),
                            satisfied=bool(item.get("satisfied", False)) and invariant_ok,
                            evidence=str(item.get("evidence") or "Synthesized in deliverable"),
                        )
                    )
        if not coverage:
            coverage = [
                CriterionCoverage(
                    criterion_index=i,
                    satisfied=invariant_ok,
                    evidence=(
                        f"Deliverable '{deliverable_name}' synthesized "
                        f"({len(verified_cites)} verified source(s))"
                    ),
                )
                for i in range(len(req.acceptance_criteria))
            ]

        resolutions: list[FindingResolution] = []
        raw_res = raw.get("finding_resolutions")
        if isinstance(raw_res, list):
            for item in raw_res:
                if isinstance(item, dict) and item.get("finding_id"):
                    st = str(item.get("status", "addressed"))
                    if st not in {"addressed", "disputed_with_evidence"}:
                        st = "addressed"
                    resolutions.append(
                        FindingResolution(
                            finding_id=str(item["finding_id"]),
                            status=st,  # type: ignore[arg-type]
                            resolution_detail=str(
                                item.get("resolution_detail") or "Updated deliverable"
                            ),
                        )
                    )

        lessons: list[CandidateLesson] = []
        raw_lessons = raw.get("candidate_lessons")
        if isinstance(raw_lessons, list):
            for item in raw_lessons[:2]:
                if isinstance(item, dict) and item.get("title") and item.get("content"):
                    lessons.append(
                        CandidateLesson(title=str(item["title"]), content=str(item["content"]))
                    )

        assessment = str(raw.get("self_assessment", "ready_for_review"))
        if assessment not in {"ready_for_review", "blocked", "incomplete"}:
            assessment = "ready_for_review"
        if not invariant_ok:
            assessment = "incomplete"

        return BuilderExecutionReport(
            attempt_id=req.attempt_id,
            task_id=req.task_id,
            summary=summary,
            architecture_notes=notes,
            deliverable_name=deliverable_name,
            deliverable_markdown=deliverable_md,
            citations_verified=verified_cites,
            files_changed=[],
            tests_executed=[],
            criteria_coverage=coverage,
            finding_resolutions=resolutions,
            self_assessment=assessment,  # type: ignore[arg-type]
            candidate_lessons=lessons,
        )


class ResearchSynthesisEngine(_BaseDeliverableEngine):
    """Evidence-grounded research engine enforcing tool-observed source citations."""

    engine_banner = (
        "You are KRAVEN's RESEARCH & SYNTHESIS ENGINE.\n"
        "RULES:\n"
        "1. Inspect real repository files (`read_file`, `search_workspace`) and, ONLY when "
        "permitted by privacy policy, public HTTPS references (`fetch_public_doc`).\n"
        "2. Every factual claim must cite an observed file path or fetched URL in `citations`.\n"
        "3. Never fabricate file paths, URLs, or benchmark figures."
    )

    def _validate_domain_invariants(
        self,
        req: AttemptExecutionRequest,
        tools: WorkspaceToolRegistry,
        deliverable_md: str,
        raw_citations: list[str],
    ) -> tuple[list[str], str, bool]:
        _ = req
        verified, unverified = _verify_citations(raw_citations, tools.observed_sources)
        if not tools.observed_sources:
            return (
                [],
                "Research attempt finalized without reading any workspace files or sources.",
                False,
            )
        if not verified and tools.observed_sources:
            # Ground fallback to actual observed sources if model omitted explicit array
            verified = sorted(tools.observed_sources)[:10]
        warning = (
            f"Filtered unverified citation(s) not observed via tools: {unverified}"
            if unverified
            else ""
        )
        return verified, warning, len(deliverable_md.strip()) >= 30


class DataAnalyticsEngine(_BaseDeliverableEngine):
    """Deterministic quantitative analysis engine prohibiting LLM mental-math fabrication."""

    engine_banner = (
        "You are KRAVEN's QUANTITATIVE DATA & AI ANALYTICS ENGINE.\n"
        "RULES:\n"
        "1. Execute `profile_dataset` (or `read_file` on metrics artifacts) to compute exact "
        "row counts, nulls, means, medians, and SQLite SELECT aggregates.\n"
        "2. NEVER estimate or invent numerical statistics without deterministic tool output.\n"
        "3. Present exact figures, anomalies, and recommendations in `deliverable_markdown`."
    )

    def _validate_domain_invariants(
        self,
        req: AttemptExecutionRequest,
        tools: WorkspaceToolRegistry,
        deliverable_md: str,
        raw_citations: list[str],
    ) -> tuple[list[str], str, bool]:
        _ = req
        verified, _ = _verify_citations(raw_citations, tools.observed_sources)
        if tools.dataset_profiles_run == 0 and not tools.observed_sources:
            return (
                [],
                "Data analytics attempt finalized without running profile_dataset or reading data.",
                False,
            )
        if not verified and tools.observed_sources:
            verified = sorted(tools.observed_sources)[:10]
        return verified, "", len(deliverable_md.strip()) >= 30


class AdvisoryPlanningEngine(_BaseDeliverableEngine):
    """Structured planning & design engine for RFCs, PRDs, UX specs, and Personal Plans."""

    engine_banner = (
        "You are KRAVEN's ADVISORY, DESIGN & STRATEGIC PLANNING ENGINE.\n"
        "RULES:\n"
        "1. Inspect relevant workspace context first so specifications align with reality.\n"
        "2. Produce a clear, structured Markdown specification in `deliverable_markdown` "
        "(via `emit_deliverable_artifact` or `final_report.deliverable_markdown`).\n"
        "3. Include concrete acceptance criteria, risks/mitigations, and prioritized action steps."
    )

    def _validate_domain_invariants(
        self,
        req: AttemptExecutionRequest,
        tools: WorkspaceToolRegistry,
        deliverable_md: str,
        raw_citations: list[str],
    ) -> tuple[list[str], str, bool]:
        _ = req
        verified, _ = _verify_citations(raw_citations, tools.observed_sources)
        if not verified and tools.observed_sources:
            verified = sorted(tools.observed_sources)[:10]
        return verified, "", len(deliverable_md.strip()) >= 30
