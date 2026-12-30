"""Cross-tier contract verification tests across JSON Schemas, examples, and Pydantic."""

from __future__ import annotations

import json
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO_ROOT / "services" / "agent-runtime"))

from app.contracts.execution import (  # noqa: E402
    BuilderExecutionReport,
    ReviewerEvaluationReport,
)


def test_contract_examples_validate_against_runtime_pydantic_models() -> None:
    examples_dir = REPO_ROOT / "packages" / "contracts" / "examples"

    builder_raw = json.loads((examples_dir / "builder-report.json").read_text(encoding="utf-8"))
    b_model = BuilderExecutionReport.model_validate(builder_raw)
    assert b_model.self_assessment == "ready_for_review"
    assert len(b_model.files_changed) == 2

    reviewer_raw = json.loads((examples_dir / "reviewer-findings.json").read_text(encoding="utf-8"))
    r_model = ReviewerEvaluationReport.model_validate(reviewer_raw)
    assert r_model.verdict == "changes_requested"
    assert r_model.findings[0].severity == "major"

    ws_raw = json.loads((examples_dir / "websocket-event.json").read_text(encoding="utf-8"))
    schema_raw = json.loads(
        (
            REPO_ROOT / "packages" / "contracts" / "json-schema" / "event-envelope.schema.json"
        ).read_text(encoding="utf-8")
    )
    required_fields = set(schema_raw["required"])
    assert required_fields.issubset(set(ws_raw.keys()))
    assert ws_raw["event_type"] in schema_raw["properties"]["event_type"]["enum"]

    catalogue_raw = json.loads(
        (
            REPO_ROOT / "packages" / "contracts" / "specialists" / "catalogue.json"
        ).read_text(encoding="utf-8")
    )
    specialists = catalogue_raw["specialists"]
    assert len(specialists) == 22
    domains = {s["domain"] for s in specialists}
    assert domains == {
        "software_engineering",
        "cybersecurity",
        "design",
        "qa",
        "research",
        "data_ai",
        "business",
        "infrastructure",
        "personal_assistance",
    }
