"""Task execution, specialist producer/deliverable reports, and auditor Pydantic contracts."""

from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, Field


class MemoryContextItem(BaseModel):
    id: str
    scope: Literal["project_shared", "agent_private"]
    category: str
    title: str
    content: str


class FindingEvidence(BaseModel):
    file_path: str
    line_start: int | None = Field(default=None, ge=1)
    line_end: int | None = Field(default=None, ge=1)
    snippet_or_output: str


class ReviewerFinding(BaseModel):
    id: str = Field(pattern=r"^FND-[0-9]{3,}$")
    severity: Literal["critical", "major", "minor", "suggestion"]
    category: Literal[
        "correctness",
        "security",
        "architecture",
        "testing",
        "maintainability",
        "performance",
    ]
    title: str = Field(min_length=5, max_length=200)
    description: str = Field(min_length=10)
    evidence: FindingEvidence
    impact: str = Field(min_length=5)
    recommended_correction: str = Field(min_length=5)
    verification_method: str = Field(min_length=5)


EngineClass = Literal[
    "workspace_producer",
    "independent_auditor",
    "research_synthesis",
    "data_analytics",
    "advisory_planning",
]

ExecutionMode = Literal[
    "worktree_mutation",
    "readonly_audit",
    "deliverable_artifact",
]

TaskMode = Literal[
    "workspace_mutation",
    "readonly_audit",
    "deliverable_artifact",
]


class AttemptExecutionRequest(BaseModel):
    attempt_id: str
    task_id: str
    correlation_id: str
    agent_id: str
    role: str = Field(min_length=2, max_length=48)
    domain: str = "software_engineering"
    engine_class: EngineClass | None = None
    execution_mode: ExecutionMode | None = None
    task_mode: TaskMode = "workspace_mutation"
    complexity_hint: Literal["lightweight", "standard", "complex"] = "standard"
    file_scope_globs: list[str] = Field(default_factory=list)
    system_directive: str = ""
    phase: Literal["build", "review"]
    revision_number: int = Field(ge=0, le=5)
    privacy_level: Literal["public", "internal", "restricted_local"]
    provider: Literal["gemini", "ollama"]
    model_name: str
    fallback_provider: Literal["gemini", "ollama"] | None = None
    fallback_model_name: str | None = None
    workspace_root: str
    allowed_tools: list[str]
    max_turns: int = Field(default=12, ge=1, le=30)
    timeout_seconds: int = Field(default=300, ge=10, le=3600)
    budget_usd: float | None = None
    task_title: str
    task_description: str
    acceptance_criteria: list[str] = Field(min_length=1)
    prior_findings: list[ReviewerFinding] = Field(default_factory=list)
    authoritative_git_diff: str | None = None
    builder_report_for_review: dict[str, Any] | None = None
    memory_context: list[MemoryContextItem] = Field(default_factory=list)

    def resolved_engine_class(self) -> EngineClass:
        if self.engine_class is not None:
            return self.engine_class
        if self.phase == "review" or self.role in {
            "REVIEWER",
            "SECURITY_AUDITOR",
            "ARCHITECT",
            "QA_ENGINEER",
            "SUPPLY_CHAIN_AUDITOR",
            "ACCESSIBILITY_AUDITOR",
            "SRE_ANALYST",
        }:
            return "independent_auditor"
        return "workspace_producer"


class FileChangeRecord(BaseModel):
    path: str
    change_type: Literal["created", "modified", "deleted"]


class TestExecutionSummary(BaseModel):
    command: str
    exit_code: int
    passed: int = Field(ge=0)
    failed: int = Field(ge=0)


class CriterionCoverage(BaseModel):
    criterion_index: int = Field(ge=0)
    satisfied: bool
    evidence: str


class FindingResolution(BaseModel):
    finding_id: str
    status: Literal["addressed", "disputed_with_evidence"]
    resolution_detail: str


class CandidateLesson(BaseModel):
    title: str
    content: str


class BuilderExecutionReport(BaseModel):
    attempt_id: str
    task_id: str
    summary: str = Field(min_length=10)
    architecture_notes: str = ""
    deliverable_name: str | None = None
    deliverable_markdown: str | None = None
    citations_verified: list[str] = Field(default_factory=list)
    files_changed: list[FileChangeRecord] = Field(default_factory=list)
    tests_executed: list[TestExecutionSummary] = Field(default_factory=list)
    criteria_coverage: list[CriterionCoverage] = Field(default_factory=list)
    finding_resolutions: list[FindingResolution] = Field(default_factory=list)
    self_assessment: Literal["ready_for_review", "blocked", "incomplete"]
    candidate_lessons: list[CandidateLesson] = Field(default_factory=list, max_length=2)


class CriterionVerification(BaseModel):
    criterion_index: int = Field(ge=0)
    verified: bool
    evidence: str


class ReviewerEvaluationReport(BaseModel):
    attempt_id: str
    task_id: str
    verdict: Literal["pass", "changes_requested", "blocked"]
    summary: str = Field(min_length=10)
    findings: list[ReviewerFinding] = Field(default_factory=list)
    criteria_verification: list[CriterionVerification] = Field(min_length=1)
