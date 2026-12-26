"""Adversarial unit tests for Windows path guard, Win32 Job Objects, and role-scoped tools."""

from __future__ import annotations

import os
import sys
from pathlib import Path

import pytest

from app.execution.approval_waiter import ApprovalCoordinator
from app.tools.path_guard import PathViolationError, WorkspacePathGuard
from app.tools.registry import WorkspaceToolRegistry
from app.tools.win32_job import build_sanitized_env, run_contained_process


def test_workspace_path_guard_blocks_traversals_devices_ads_git_and_env(
    tmp_path: Path,
) -> None:
    ws = tmp_path / "isolated_wt"
    ws.mkdir()
    (ws / ".git" / "hooks").mkdir(parents=True)
    (ws / "src").mkdir()
    (ws / "src" / "main.py").write_text("print('ok')\n", encoding="utf-8")

    guard = WorkspacePathGuard(ws)
    assert guard.resolve_read_path("src/main.py").exists()

    # 1. Parent traversal
    with pytest.raises(PathViolationError):
        guard.resolve_read_path("../../Windows/System32/cmd.exe")

    # 2. Absolute and UNC paths
    with pytest.raises(PathViolationError):
        guard.resolve_read_path(r"\\evil-server\share\payload.txt")
    with pytest.raises(PathViolationError):
        guard.resolve_read_path(str(tmp_path / "outside.txt"))

    # 3. NTFS Alternate Data Stream
    with pytest.raises(PathViolationError):
        guard.resolve_write_path("src/main.py:hidden_stream")

    # 4. Windows reserved device names
    with pytest.raises(PathViolationError):
        guard.resolve_write_path("src/CON.txt")
    with pytest.raises(PathViolationError):
        guard.resolve_write_path("NUL")

    # 5. .git/hooks and .env protection
    with pytest.raises(PathViolationError):
        guard.resolve_write_path(".git/hooks/pre-commit")
    with pytest.raises(PathViolationError):
        guard.resolve_read_path(".env")
    with pytest.raises(PathViolationError):
        guard.resolve_write_path("dropper.exe")
    with pytest.raises(PathViolationError):
        guard.resolve_write_path("script.ps1")


async def test_win32_job_object_strips_secrets_and_kills_process_tree_on_timeout(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("GEMINI_API_KEY", "super-secret-gemini-key")
    monkeypatch.setenv("CONTROL_PLANE_INTERNAL_TOKEN", "super-secret-internal-token")

    clean_env = build_sanitized_env(tmp_path)
    assert "GEMINI_API_KEY" not in clean_env
    assert "CONTROL_PLANE_INTERNAL_TOKEN" not in clean_env

    # Verify child process cannot see secret env vars
    env_probe = await run_contained_process(
        [
            sys.executable,
            "-c",
            "import os; print('HAS_KEY=' + str('GEMINI_API_KEY' in os.environ))",
        ],
        cwd=tmp_path,
        timeout_seconds=10.0,
    )
    assert env_probe.exit_code == 0
    assert "HAS_KEY=False" in env_probe.stdout

    # Verify Win32 Job Object kills hanging child + grandchild process tree promptly
    grandchild_pid_file = tmp_path / "grandchild.pid"
    spawn_script = (
        "import subprocess, sys, time, pathlib\n"
        "p = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(60)'])\n"
        f"pathlib.Path(r'{grandchild_pid_file}').write_text(str(p.pid))\n"
        "time.sleep(60)\n"
    )
    timed_out_res = await run_contained_process(
        [sys.executable, "-c", spawn_script],
        cwd=tmp_path,
        timeout_seconds=1.2,
    )
    assert timed_out_res.timed_out is True

    if grandchild_pid_file.exists():
        g_pid = int(grandchild_pid_file.read_text().strip())
        # Verify grandchild was killed by Win32 Job Object closure
        with pytest.raises((ProcessLookupError, PermissionError, OSError)):
            os.kill(g_pid, 0)


async def test_role_scoped_tools_enforce_reviewer_readonly_and_approval_gates(
    tmp_path: Path,
) -> None:
    (tmp_path / "calc.py").write_text("def double(x):\n    return x * 2\n", encoding="utf-8")
    (tmp_path / "test_calc.py").write_text(
        "from calc import double\n\ndef test_double():\n    assert double(4) == 8\n",
        encoding="utf-8",
    )

    # REVIEWER tool registry (read-only + run_tests)
    reviewer_tools = WorkspaceToolRegistry(
        workspace_root=str(tmp_path),
        allowed_tools={"list_directory", "read_file", "search_workspace", "run_tests"},
    )
    blocked_write = await reviewer_tools.execute(
        "write_file", {"path": "calc.py", "content": "hacked"}
    )
    assert blocked_write.status == "blocked"
    assert "not allowed" in blocked_write.output

    # Allowlisted pytest run works inside Win32 Job Object
    test_run = await reviewer_tools.execute("run_tests", {"runner": "pytest", "args": []})
    assert test_run.status == "succeeded"
    assert test_run.exit_code == 0
    assert len(reviewer_tools.tests_executed) == 1
    assert reviewer_tools.tests_executed[0].passed == 1

    # Disallowed flag injection (-c) is blocked
    injected = await reviewer_tools.execute(
        "run_tests", {"runner": "pytest", "args": ["-c", "evil.ini"]}
    )
    assert injected.status == "blocked"

    # ApprovalCoordinator rejects tampered SHA-256 decisions
    coord = ApprovalCoordinator()
    fut = coord.register_waiter(
        attempt_id="att_1", approval_id="apr_1", expected_sha256="abc123sha"
    )
    coord.deliver_decision(
        attempt_id="att_1",
        approval_id="apr_1",
        decision="approved",
        action_sha256="tampered_sha",
    )
    res = await fut
    assert res.approved is False
    assert "SHA-256 mismatch" in (res.note or "")
