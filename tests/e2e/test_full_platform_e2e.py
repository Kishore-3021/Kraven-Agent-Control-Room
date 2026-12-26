"""End-to-end multi-process system tests across live Rust Control Plane and Python Agent Runtime.

Spawns the real compiled Rust `control-plane.exe` binary on a free loopback port and a real
`uvicorn` Python Agent Runtime HTTP server on another free loopback port, verifying all 8
mandatory system quality gates over real HTTP, SQLite WAL, Git worktrees, and WebSockets.
"""

from __future__ import annotations

import asyncio
import json
import os
import socket
import subprocess
import sys
from pathlib import Path
from typing import Any

import httpx
import pytest
import uvicorn
import websockets

REPO_ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO_ROOT / "services" / "agent-runtime"))

from app.config.settings import RuntimeSettings  # noqa: E402
from app.contracts.providers import (  # noqa: E402
    ChatTurn,
    InvalidAgentResponseError,
    ModelInvocationResult,
    ProviderUnavailableError,
)
from app.main import create_app  # noqa: E402
from app.providers.base import LLMProvider  # noqa: E402
from app.providers.router import ProviderCoordinator  # noqa: E402


def _find_free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


class _ScenarioScriptedOllamaProvider(LLMProvider):
    """Deterministic local provider driving full E2E scenarios without paid cloud calls."""

    provider_id = "ollama"

    def __init__(self) -> None:
        self.build_calls = 0
        self.review_calls = 0

    async def health_check(self) -> dict[str, Any]:
        return {
            "status": "healthy",
            "base_url": "http://127.0.0.1:11434",
            "available_models": [
                {
                    "name": "qwen2.5-coder:7b",
                    "size_bytes": 4_700_000_000,
                    "parameter_size": "7.6B",
                    "quantization_level": "Q4_K_M",
                },
                {
                    "name": "qwen3.5:4b",
                    "size_bytes": 3_300_000_000,
                    "parameter_size": "4B",
                    "quantization_level": "Q4_K_M",
                },
            ],
            "loaded_models": [{"name": "qwen2.5-coder:7b", "size_vram_bytes": 4_700_000_000}],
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
        _ = (privacy_level, json_schema, timeout_seconds)
        full_prompt = "\n".join(m.content for m in messages)

        # Scenario: Invalid Agent Response test
        if "TRIGGER_INVALID_RESPONSE" in full_prompt:
            raise InvalidAgentResponseError("Model produced unrecoverable malformed JSON")

        # Scenario: Provider Unavailability test
        if "TRIGGER_PROVIDER_FAILURE" in full_prompt:
            raise ProviderUnavailableError(
                "OLLAMA_UNREACHABLE",
                "Simulated local Ollama connection drop during generation",
                retryable=False,
            )

        # Scenario: Cancellation / Slow task test
        if "TRIGGER_SLOW_CANCELLABLE_TASK" in full_prompt:
            await asyncio.sleep(15.0)

        # Scenario: Gated file deletion requiring human approval
        if "TRIGGER_GATED_DELETE" in full_prompt:
            if "Tool Result: delete_file" not in full_prompt:
                payload: dict[str, Any] = {
                    "decision_summary": "Requesting human approval to delete obsolete.py",
                    "action": "call_tool",
                    "tool_name": "delete_file",
                    "tool_arguments": {
                        "path": "obsolete.py",
                        "reason": "Clean up deprecated module",
                    },
                    "final_report": None,
                }
            else:
                payload = {
                    "decision_summary": "Completed gated deletion task",
                    "action": "finalize",
                    "tool_name": None,
                    "tool_arguments": {},
                    "final_report": {
                        "summary": "Handled obsolete.py per operator approval decision.",
                        "self_assessment": "ready_for_review",
                    },
                }
            return self._wrap(model_name, payload)

        # Distinguish BUILDER vs REVIEWER from system prompt
        is_reviewer = "You are REVIEWER" in messages[0].content
        if not is_reviewer:
            return self._handle_builder_turn(model_name, full_prompt)
        return self._handle_reviewer_turn(model_name, full_prompt)

    def _handle_builder_turn(self, model_name: str, full_prompt: str) -> ModelInvocationResult:
        is_rev1 = "REVISION: 1" in full_prompt
        if "Tool Result: write_file" not in full_prompt:
            # Turn 1: write stats_util.py (Rev 0 has off-by-one/empty bug; Rev 1 fixes it!)
            code = (
                "def mean_non_negative(values: list[float]) -> float:\n"
                "    if not values:\n"
                "        return 0.0\n"
                "    valid = [v for v in values if v >= 0]\n"
                "    return sum(valid) / len(valid) if valid else 0.0\n"
                if is_rev1
                else "def mean_non_negative(values: list[float]) -> float:\n"
                "    valid = [v for v in values if v >= 0]\n"
                "    return sum(valid) / len(valid)  # ZeroDivisionError when empty!\n"
            )
            return self._wrap(
                model_name,
                {
                    "decision_summary": (
                        "Fixed empty-list ZeroDivisionError per FND-001"
                        if is_rev1
                        else "Creating initial stats_util.py implementation"
                    ),
                    "action": "call_tool",
                    "tool_name": "write_file",
                    "tool_arguments": {"path": "stats_util.py", "content": code},
                    "final_report": None,
                },
            )

        if "Tool Result: run_tests" not in full_prompt:
            if "test_stats_util.py" not in full_prompt:
                test_code = (
                    "from stats_util import mean_non_negative\n\n"
                    "def test_mean_basic():\n"
                    "    assert mean_non_negative([2.0, -5.0, 6.0]) == 4.0\n"
                    + (
                        "\ndef test_mean_empty():\n    assert mean_non_negative([]) == 0.0\n"
                        if is_rev1
                        else ""
                    )
                )
                return self._wrap(
                    model_name,
                    {
                        "decision_summary": "Writing pytest suite for stats_util.py",
                        "action": "call_tool",
                        "tool_name": "write_file",
                        "tool_arguments": {
                            "path": "test_stats_util.py",
                            "content": test_code,
                        },
                        "final_report": None,
                    },
                )
            return self._wrap(
                model_name,
                {
                    "decision_summary": "Executing pytest in isolated worktree",
                    "action": "call_tool",
                    "tool_name": "run_tests",
                    "tool_arguments": {"runner": "pytest", "args": []},
                    "final_report": None,
                },
            )

        return self._wrap(
            model_name,
            {
                "decision_summary": "Tests green; submitting BuilderExecutionReport to Reviewer",
                "action": "finalize",
                "tool_name": None,
                "tool_arguments": {},
                "final_report": {
                    "summary": (
                        "Resolved FND-001 empty-list guard and verified with 2 passing tests."
                        if is_rev1
                        else "Implemented mean_non_negative with basic unit test."
                    ),
                    "criteria_coverage": [
                        {
                            "criterion_index": 0,
                            "satisfied": True,
                            "evidence": "pytest passed in isolated worktree",
                        }
                    ],
                    "finding_resolutions": (
                        [
                            {
                                "finding_id": "FND-001",
                                "status": "addressed",
                                "resolution_detail": "Added empty guard + test_mean_empty",
                            }
                        ]
                        if is_rev1
                        else []
                    ),
                    "self_assessment": "ready_for_review",
                    "candidate_lessons": [
                        {
                            "title": "Guard empty collections before division",
                            "content": "Always test empty list inputs on aggregation helpers.",
                        }
                    ],
                },
            },
        )

    def _handle_reviewer_turn(self, model_name: str, full_prompt: str) -> ModelInvocationResult:
        is_rev1 = "REVISION UNDER REVIEW: 1" in full_prompt
        if "Tool Result: run_tests" not in full_prompt:
            return self._wrap(
                model_name,
                {
                    "decision_summary": "Independently running pytest on Builder worktree",
                    "action": "call_tool",
                    "tool_name": "run_tests",
                    "tool_arguments": {"runner": "pytest", "args": []},
                    "final_report": None,
                },
            )

        if not is_rev1:
            return self._wrap(
                model_name,
                {
                    "decision_summary": "Flagging major ZeroDivisionError defect on empty list",
                    "action": "finalize",
                    "tool_name": None,
                    "tool_arguments": {},
                    "final_report": {
                        "verdict": "changes_requested",
                        "summary": "mean_non_negative crashes with ZeroDivisionError on empty list",
                        "findings": [
                            {
                                "id": "FND-001",
                                "severity": "major",
                                "category": "correctness",
                                "title": "ZeroDivisionError when input or filtered list is empty",
                                "description": (
                                    "Divides by len(valid) without checking if valid is empty."
                                ),
                                "evidence": {
                                    "file_path": "stats_util.py",
                                    "line_start": 3,
                                    "line_end": 3,
                                    "snippet_or_output": "return sum(valid) / len(valid)",
                                },
                                "impact": "Raises unhandled ZeroDivisionError on [] or [-1.0].",
                                "recommended_correction": (
                                    "Return 0.0 when valid is empty and add test_mean_empty."
                                ),
                                "verification_method": "Run pytest test_stats_util.py",
                            }
                        ],
                        "criteria_verification": [
                            {
                                "criterion_index": 0,
                                "verified": False,
                                "evidence": "Fails empty-input acceptance requirement",
                            }
                        ],
                    },
                },
            )

        return self._wrap(
            model_name,
            {
                "decision_summary": "Verified FND-001 fix and all acceptance criteria pass",
                "action": "finalize",
                "tool_name": None,
                "tool_arguments": {},
                "final_report": {
                    "verdict": "pass",
                    "summary": "Verified empty-list guard and 2 passing pytest cases.",
                    "findings": [],
                    "criteria_verification": [
                        {
                            "criterion_index": 0,
                            "verified": True,
                            "evidence": "stats_util.py guards empty valid list; pytest 2 passed",
                        }
                    ],
                },
            },
        )

    def _wrap(self, model_name: str, payload: dict[str, Any]) -> ModelInvocationResult:
        return ModelInvocationResult(
            provider="ollama",
            model_name=model_name,
            latency_ms=35,
            prompt_tokens=140,
            completion_tokens=65,
            total_tokens=205,
            raw_text=json.dumps(payload),
            parsed_payload=payload,
        )


@pytest.mark.asyncio
async def test_end_to_end_platform_workflow_and_resilience_gates(
    tmp_path: Path,
) -> None:
    cp_exe = (
        REPO_ROOT
        / "services"
        / "control-plane"
        / "target"
        / "debug"
        / ("control-plane.exe" if sys.platform == "win32" else "control-plane")
    )
    assert cp_exe.exists(), f"Build control-plane binary before E2E test: {cp_exe}"

    cp_port = _find_free_port()
    rt_port = _find_free_port()
    mock_ollama_port = _find_free_port()
    token = "e2e-shared-internal-secret-token-99887766"

    target_workspace = tmp_path / "target_project"
    target_workspace.mkdir()
    (target_workspace / "README.md").write_text("# Sample Target\n", encoding="utf-8")
    (target_workspace / "obsolete.py").write_text("# remove me\n", encoding="utf-8")

    data_dir = tmp_path / "data"
    data_dir.mkdir()
    db_file = (data_dir / "e2e.db").as_posix()

    # Start lightweight mock Ollama HTTP server so Rust MonitoringService sees Ollama healthy!
    from fastapi import FastAPI as MiniFastAPI

    mock_ollama_app = MiniFastAPI()

    @mock_ollama_app.get("/api/tags")
    async def _tags() -> dict[str, Any]:
        return {
            "models": [
                {
                    "name": "qwen2.5-coder:7b",
                    "size": 4_700_000_000,
                    "details": {"parameter_size": "7.6B", "quantization_level": "Q4_K_M"},
                },
                {
                    "name": "qwen3.5:4b",
                    "size": 3_300_000_000,
                    "details": {"parameter_size": "4B", "quantization_level": "Q4_K_M"},
                },
            ]
        }

    @mock_ollama_app.get("/api/ps")
    async def _ps() -> dict[str, Any]:
        return {
            "models": [
                {"name": "qwen2.5-coder:7b", "size_vram": 4_700_000_000, "size": 4_700_000_000}
            ]
        }

    ollama_server = uvicorn.Server(
        uvicorn.Config(mock_ollama_app, host="127.0.0.1", port=mock_ollama_port, log_level="error")
    )
    ollama_task = asyncio.create_task(ollama_server.serve())

    # Start real Python Agent Runtime server
    rt_settings = RuntimeSettings(
        AGENT_RUNTIME_HOST="127.0.0.1",
        AGENT_RUNTIME_PORT=rt_port,
        CONTROL_PLANE_HOST="127.0.0.1",
        CONTROL_PLANE_PORT=cp_port,
        CONTROL_PLANE_INTERNAL_TOKEN=token,
        OLLAMA_BASE_URL=f"http://127.0.0.1:{mock_ollama_port}",
    )
    scripted_prov = _ScenarioScriptedOllamaProvider()
    rt_app = create_app(
        settings_override=rt_settings,
        providers_override=ProviderCoordinator(gemini=scripted_prov, ollama=scripted_prov),
    )
    rt_server = uvicorn.Server(
        uvicorn.Config(rt_app, host="127.0.0.1", port=rt_port, log_level="error")
    )
    rt_task = asyncio.create_task(rt_server.serve())

    # Spawn real Rust Control Plane binary
    cp_env = os.environ.copy()
    cp_env.update(
        {
            "CONTROL_PLANE_HOST": "127.0.0.1",
            "CONTROL_PLANE_PORT": str(cp_port),
            "AGENT_RUNTIME_URL": f"http://127.0.0.1:{rt_port}",
            "CONTROL_PLANE_INTERNAL_TOKEN": token,
            "DATABASE_URL": f"sqlite://{db_file}?mode=rwc",
            "DATA_DIR": str(data_dir),
            "WORKSPACES_DIR": str(data_dir / "workspaces"),
            "ARTIFACTS_DIR": str(data_dir / "artifacts"),
            "OLLAMA_BASE_URL": f"http://127.0.0.1:{mock_ollama_port}",
            "GEMINI_API_KEY": "",
            "REQUIRE_APPROVAL_FOR_MERGE": "true",
        }
    )
    cp_proc = subprocess.Popen(
        [str(cp_exe)],
        cwd=str(REPO_ROOT),
        env=cp_env,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )

    cp_base = f"http://127.0.0.1:{cp_port}"
    ws_base = f"ws://127.0.0.1:{cp_port}/api/v1/ws"

    try:
        async with httpx.AsyncClient(base_url=cp_base, timeout=15.0) as client:
            # Wait for Rust Control Plane readiness
            for _ in range(40):
                try:
                    h = await client.get("/api/v1/health")
                    if h.status_code == 200 and h.json()["agent_runtime"]["status"] == "healthy":
                        break
                except httpx.HTTPError:
                    pass
                await asyncio.sleep(0.25)

            health = (await client.get("/api/v1/health")).json()
            assert health["database"]["status"] == "healthy"
            assert health["agent_runtime"]["status"] == "healthy"
            assert health["providers"]["ollama"]["status"] == "healthy"

            # 1. End-to-End Task Execution + Revision Loop + Merge Approval + Candidate Memory
            create_resp = await client.post(
                "/api/v1/tasks",
                headers={"Idempotency-Key": "e2e-idem-1"},
                json={
                    "title": "Implement mean_non_negative helper",
                    "description": "Create stats_util.py with mean_non_negative(values).",
                    "acceptance_criteria": [
                        "Computes mean of non-negative values and returns 0.0 on empty input"
                    ],
                    "target_workspace_path": str(target_workspace),
                    "privacy_level": "restricted_local",
                    "max_revisions": 2,
                },
            )
            assert create_resp.status_code == 201
            task_id = create_resp.json()["id"]

            # 2. Duplicate Submission Handling
            dup_resp = await client.post(
                "/api/v1/tasks",
                headers={"Idempotency-Key": "e2e-idem-1"},
                json={
                    "title": "Implement mean_non_negative helper",
                    "description": "Create stats_util.py with mean_non_negative(values).",
                    "acceptance_criteria": [
                        "Computes mean of non-negative values and returns 0.0 on empty input"
                    ],
                    "target_workspace_path": str(target_workspace),
                    "privacy_level": "restricted_local",
                },
            )
            assert dup_resp.status_code == 200
            assert dup_resp.json()["id"] == task_id

            # Poll until Build Rev 0 -> Review Rev 0 -> Build Rev 1 -> Review Rev 1 -> approval
            for _ in range(120):
                detail = (await client.get(f"/api/v1/tasks/{task_id}")).json()
                if detail["task"]["status"] in {"awaiting_approval", "failed", "completed"}:
                    break
                await asyncio.sleep(0.25)

            assert detail["task"]["status"] == "awaiting_approval", detail["task"]
            assert detail["task"]["current_revision"] == 1
            assert len(detail["attempts"]) == 4  # build r0, review r0, build r1, review r1

            # Verify target workspace is STILL untouched before operator approves merge!
            assert not (target_workspace / "stats_util.py").exists()

            # Verify all 5 artifact types were persisted
            art_types = {a["artifact_type"] for a in detail["artifacts"]}
            assert {
                "git_diff",
                "file_snapshot",
                "test_report",
                "builder_report",
                "reviewer_report",
            }.issubset(art_types)

            # Approve merge_worktree in Approval Center
            approvals = (await client.get("/api/v1/approvals?status=pending")).json()["approvals"]
            merge_apr = next(a for a in approvals if a["task_id"] == task_id)
            decide = await client.post(
                f"/api/v1/approvals/{merge_apr['id']}/decide",
                json={"decision": "approved", "note": "Verified E2E diff and passing tests"},
            )
            assert decide.status_code == 200

            completed_detail = (await client.get(f"/api/v1/tasks/{task_id}")).json()
            assert completed_detail["task"]["status"] == "completed"
            assert (target_workspace / "stats_util.py").exists()

            # Verify candidate lesson was stored with approved=False (requiring operator promotion)
            memories = (await client.get("/api/v1/memory")).json()["entries"]
            assert any(
                m["title"] == "Guard empty collections before division" and m["approved"] is False
                for m in memories
            )

            # 3. WebSocket Reconnection & Gapless Replay
            async with websockets.connect(f"{ws_base}?after_seq=0") as ws:
                hello = json.loads(await asyncio.wait_for(ws.recv(), timeout=5.0))
                assert hello["frame_type"] == "stream.hello"
                first_replayed = json.loads(await asyncio.wait_for(ws.recv(), timeout=5.0))
                assert first_replayed["seq"] == 1
                assert first_replayed["replayed"] is True

            # 4. Provider Failure Reporting & Invalid Agent Response Handling
            fail_task = (
                await client.post(
                    "/api/v1/tasks",
                    json={
                        "title": "Test provider drop handling",
                        "description": "TRIGGER_PROVIDER_FAILURE simulated outage.",
                        "acceptance_criteria": ["Report failure accurately"],
                        "target_workspace_path": str(target_workspace),
                        "privacy_level": "restricted_local",
                    },
                )
            ).json()

            invalid_task = (
                await client.post(
                    "/api/v1/tasks",
                    json={
                        "title": "Test malformed response handling",
                        "description": "TRIGGER_INVALID_RESPONSE malformed JSON.",
                        "acceptance_criteria": ["Handle malformed JSON safely"],
                        "target_workspace_path": str(target_workspace),
                        "privacy_level": "internal",
                    },
                )
            ).json()

            for _ in range(60):
                ft = (await client.get(f"/api/v1/tasks/{fail_task['id']}")).json()["task"]
                it = (await client.get(f"/api/v1/tasks/{invalid_task['id']}")).json()["task"]
                if ft["status"] == "failed" and it["status"] == "failed":
                    break
                await asyncio.sleep(0.2)

            assert ft["status"] == "failed"
            assert ft["failure_code"] == "OLLAMA_UNREACHABLE"
            assert it["status"] == "failed"
            assert it["failure_code"] == "INVALID_AGENT_RESPONSE"

            # 5. Live Task Cancellation
            slow_task = (
                await client.post(
                    "/api/v1/tasks",
                    json={
                        "title": "Long running cancellable build",
                        "description": "TRIGGER_SLOW_CANCELLABLE_TASK for cancellation check.",
                        "acceptance_criteria": ["Can be cancelled cleanly"],
                        "target_workspace_path": str(target_workspace),
                        "privacy_level": "internal",
                    },
                )
            ).json()

            for _ in range(30):
                st = (await client.get(f"/api/v1/tasks/{slow_task['id']}")).json()["task"]
                if st["status"] == "building":
                    break
                await asyncio.sleep(0.15)

            cancel_res = await client.post(f"/api/v1/tasks/{slow_task['id']}/cancel")
            assert cancel_res.status_code == 200
            assert cancel_res.json()["status"] == "cancelled"

            # 6. Consequential Tool Approval Gate (delete_file rejected by human!)
            del_task = (
                await client.post(
                    "/api/v1/tasks",
                    json={
                        "title": "Attempt gated file deletion",
                        "description": "TRIGGER_GATED_DELETE on obsolete.py.",
                        "acceptance_criteria": ["Requires approval before deleting file"],
                        "target_workspace_path": str(target_workspace),
                        "privacy_level": "internal",
                        "max_revisions": 0,
                    },
                )
            ).json()

            del_apr = None
            for _ in range(40):
                pending_list = (await client.get("/api/v1/approvals?status=pending")).json()[
                    "approvals"
                ]
                del_apr = next(
                    (
                        a
                        for a in pending_list
                        if a["task_id"] == del_task["id"] and a["action_type"] == "delete_files"
                    ),
                    None,
                )
                if del_apr:
                    break
                await asyncio.sleep(0.2)

            assert del_apr is not None
            await client.post(
                f"/api/v1/approvals/{del_apr['id']}/decide",
                json={"decision": "rejected", "note": "Do not delete obsolete.py"},
            )
            assert (target_workspace / "obsolete.py").exists()

            # Verify Analytics endpoint reflects real recorded model_requests
            analytics = (await client.get("/api/v1/analytics/usage")).json()
            assert len(analytics["by_model"]) >= 1
            assert analytics["by_model"][0]["total_requests"] >= 4

    finally:
        cp_proc.terminate()
        try:
            cp_proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            cp_proc.kill()
        rt_server.should_exit = True
        ollama_server.should_exit = True
        await asyncio.gather(rt_task, ollama_task, return_exceptions=True)
