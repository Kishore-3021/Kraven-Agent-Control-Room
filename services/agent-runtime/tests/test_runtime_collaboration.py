"""Phase 9 tests for Python runtime endpoints, approval suspension, and cancellation."""

from __future__ import annotations

import asyncio
import hashlib
import json
from pathlib import Path
from typing import Any

import httpx

from app.config.settings import RuntimeSettings
from app.contracts.providers import ChatTurn, ModelInvocationResult
from app.execution.emitter import ControlPlaneCallbackClient
from app.main import create_app
from app.providers.base import LLMProvider
from app.providers.router import ProviderCoordinator


class _GatedDeleteBuilderProvider(LLMProvider):
    provider_id = "ollama"

    def __init__(self) -> None:
        self._call = 0

    async def health_check(self) -> dict[str, Any]:
        return {
            "status": "healthy",
            "base_url": "http://127.0.0.1:11434",
            "available_models": [],
            "loaded_models": [],
        }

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
        self._call += 1
        if self._call == 1:
            payload: dict[str, Any] = {
                "decision_summary": "Requesting deletion of deprecated legacy.py file",
                "action": "call_tool",
                "tool_name": "delete_file",
                "tool_arguments": {
                    "path": "legacy.py",
                    "reason": "Remove deprecated module per task requirements",
                },
                "final_report": None,
            }
        else:
            payload = {
                "decision_summary": "Legacy module deleted following human approval",
                "action": "finalize",
                "tool_name": None,
                "tool_arguments": {},
                "final_report": {
                    "summary": "Removed legacy.py after explicit operator approval.",
                    "self_assessment": "ready_for_review",
                },
            }
        return ModelInvocationResult(
            provider="ollama",
            model_name=model_name,
            latency_ms=25,
            prompt_tokens=90,
            completion_tokens=40,
            total_tokens=130,
            raw_text=json.dumps(payload),
            parsed_payload=payload,
        )


async def test_runtime_dispatch_approval_gate_and_completion_flow(
    tmp_path: Path,
) -> None:
    legacy_file = tmp_path / "legacy.py"
    legacy_file.write_text("# deprecated\n", encoding="utf-8")

    approval_created_event = asyncio.Event()
    completed_event = asyncio.Event()
    captured_approval: dict[str, Any] = {}
    captured_completion: dict[str, Any] = {}

    def cp_handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/internal/v1/events":
            return httpx.Response(202, json={"accepted": 1})
        if request.url.path == "/internal/v1/approvals":
            body = json.loads(request.content.decode("utf-8"))
            changes_str = json.dumps(body["proposed_changes"], separators=(",", ":"))
            sha = hashlib.sha256(changes_str.encode("utf-8")).hexdigest()
            captured_approval["id"] = "apr_test_001"
            captured_approval["sha"] = sha
            approval_created_event.set()
            return httpx.Response(
                201,
                json={"id": "apr_test_001", "action_sha256": sha, "status": "pending"},
            )
        if request.url.path.endswith("/complete"):
            captured_completion.update(json.loads(request.content.decode("utf-8")))
            completed_event.set()
            return httpx.Response(200, json={"status": "finalized"})
        return httpx.Response(404)

    settings = RuntimeSettings(CONTROL_PLANE_INTERNAL_TOKEN="test-secret-token-12345678")
    prov = _GatedDeleteBuilderProvider()
    coord = ProviderCoordinator(gemini=prov, ollama=prov)
    emitter = ControlPlaneCallbackClient(settings, transport=httpx.MockTransport(cp_handler))
    app = create_app(
        settings_override=settings,
        providers_override=coord,
        emitter_override=emitter,
    )

    headers = {"X-Internal-Token": settings.internal_token}
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app),
        base_url="http://runtime.local",
    ) as client:
        # Dispatch attempt
        resp = await client.post(
            "/internal/v1/executions",
            headers=headers,
            json={
                "attempt_id": "att_collab_01",
                "task_id": "tsk_collab_01",
                "correlation_id": "cor_collab_01",
                "agent_id": "builder",
                "role": "BUILDER",
                "phase": "build",
                "revision_number": 0,
                "privacy_level": "internal",
                "provider": "ollama",
                "model_name": "qwen2.5-coder:7b",
                "workspace_root": str(tmp_path),
                "allowed_tools": ["list_directory", "delete_file"],
                "max_turns": 5,
                "timeout_seconds": 30,
                "task_title": "Remove deprecated legacy.py",
                "task_description": "Delete legacy.py safely with operator approval.",
                "acceptance_criteria": ["legacy.py is removed"],
                "memory_context": [],
            },
        )
        assert resp.status_code == 202

        # Wait until Builder suspends at human approval gate
        await asyncio.wait_for(approval_created_event.wait(), timeout=5.0)
        assert legacy_file.exists(), "File must NOT be deleted before operator approves"

        # Deliver human approval decision
        decide_resp = await client.post(
            "/internal/v1/executions/att_collab_01/approval-decision",
            headers=headers,
            json={
                "approval_id": captured_approval["id"],
                "decision": "approved",
                "action_sha256": captured_approval["sha"],
                "note": "Approved removal of legacy.py",
            },
        )
        assert decide_resp.status_code == 200
        assert decide_resp.json()["delivered"] is True

        await asyncio.wait_for(completed_event.wait(), timeout=5.0)

    assert not legacy_file.exists(), "File must be deleted after approval"
    assert captured_completion["status"] == "succeeded"
    assert captured_completion["builder_report"]["files_changed"] == [
        {"path": "legacy.py", "change_type": "deleted"}
    ]
