"""Role-scoped workspace tool registry with human-in-the-loop approval hooks."""

from __future__ import annotations

import re
import shutil
import sys
import time
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from typing import Any

from app.contracts.execution import FileChangeRecord, TestExecutionSummary
from app.tools.domain_tools import (
    audit_ui_accessibility,
    fetch_public_doc,
    inspect_dependencies,
    profile_dataset,
    scan_security_patterns,
    validate_schema_contract,
)
from app.tools.path_guard import PathViolationError, WorkspacePathGuard
from app.tools.win32_job import run_contained_process

ApprovalCallback = Callable[[str, str, str, dict[str, Any]], Awaitable[tuple[bool, str | None]]]

_DISALLOWED_TEST_FLAGS = {"-c", "-e", "--eval", "--config", "-o"}
_PYTEST_SUMMARY_RE = re.compile(r"(\d+)\s+passed")
_PYTEST_FAIL_RE = re.compile(r"(\d+)\s+(?:failed|error)")
_CARGO_SUMMARY_RE = re.compile(r"test result: \w+\.\s+(\d+)\s+passed;\s+(\d+)\s+failed")


@dataclass
class ToolCallOutcome:
    tool_name: str
    status: str  # "succeeded" | "failed" | "blocked" | "timed_out" | "rejected_by_human"
    output: str
    duration_ms: int
    exit_code: int | None = None
    approval_id: str | None = None


@dataclass
class EmittedDeliverable:
    name: str
    title: str
    markdown_content: str
    citations: list[str] = field(default_factory=list)


@dataclass
class WorkspaceToolRegistry:
    workspace_root: str
    allowed_tools: set[str]
    tool_timeout_seconds: int = 60
    privacy_level: str = "internal"
    allowed_write_globs: list[str] = field(default_factory=list)
    request_approval: ApprovalCallback | None = None
    files_changed: dict[str, FileChangeRecord] = field(default_factory=dict)
    tests_executed: list[TestExecutionSummary] = field(default_factory=list)
    observed_sources: set[str] = field(default_factory=set)
    dataset_profiles_run: int = 0
    emitted_deliverable: EmittedDeliverable | None = None

    def __post_init__(self) -> None:
        self._guard = WorkspacePathGuard(
            self.workspace_root,
            allowed_write_globs=self.allowed_write_globs,
        )

    def describe_permitted_tools(self) -> str:
        catalog = {
            "list_directory": 'list_directory({"path": "."}) — List files/folders in relative path',
            "read_file": 'read_file({"path": "rel/file.py", "start_line": 1, "max_lines": 200})',
            "search_workspace": 'search_workspace({"pattern": "text_or_regex", "path": "."})',
            "write_file": 'write_file({"path": "rel/file.py", "content": "full text"})',
            "apply_patch": (
                'apply_patch({"path": "rel/file.py", "target": "old", "replacement": "new"})'
            ),
            "delete_file": (
                'delete_file({"path": "rel/file.py", "reason": "why"}) [REQUIRES APPROVAL]'
            ),
            "git_status": "git_status({}) — Show modified/untracked files in worktree",
            "git_diff": "git_diff({}) — Show unified git diff in worktree",
            "run_tests": (
                'run_tests({"runner": "pytest"|"cargo"|"npm"|"python_unittest", "args": []})'
            ),
            "run_restricted_cmd": (
                'run_restricted_cmd({"executable": "...", "args": [...], "reason": "..."}) '
                "[REQUIRES HUMAN APPROVAL]"
            ),
            "scan_security_patterns": (
                'scan_security_patterns({"path": "."}) — Static OWASP injection/secret/sink audit'
            ),
            "inspect_dependencies": (
                'inspect_dependencies({"path": "."}) — Audit Cargo/Python/npm manifests & lockfiles'
            ),
            "audit_ui_accessibility": (
                'audit_ui_accessibility({"path": "."}) — Audit JSX/HTML ARIA/alt & CSS tokens'
            ),
            "validate_schema_contract": (
                'validate_schema_contract({"path": "rel/spec.json"}) — Validate OpenAPI/Schema/TOML'
            ),
            "profile_dataset": (
                'profile_dataset({"path": "data.csv", "sql_query": null}) — '
                "Compute exact CSV/JSON/SQLite statistics"
            ),
            "fetch_public_doc": (
                'fetch_public_doc({"url": "https://..."}) — Read-only HTTPS docs '
                "(blocked under restricted_local)"
            ),
            "emit_deliverable_artifact": (
                'emit_deliverable_artifact({"name": "report.md", "title": "...", '
                '"markdown_content": "# ...", "citations": ["file.py"]})'
            ),
        }
        return "\n".join(
            f"- {desc}" for name, desc in catalog.items() if name in self.allowed_tools
        )

    async def execute(self, tool_name: str, args: dict[str, Any]) -> ToolCallOutcome:
        started = time.perf_counter()
        if tool_name not in self.allowed_tools:
            return ToolCallOutcome(
                tool_name=tool_name,
                status="blocked",
                output=f"Permission denied: tool '{tool_name}' is not allowed for this agent role.",
                duration_ms=int((time.perf_counter() - started) * 1000),
            )

        try:
            if tool_name == "list_directory":
                out = self._list_directory(str(args.get("path", ".")))
            elif tool_name == "read_file":
                out = self._read_file(
                    str(args.get("path", "")),
                    int(args.get("start_line", 1)),
                    int(args.get("max_lines", 200)),
                )
            elif tool_name == "search_workspace":
                out = self._search_workspace(
                    str(args.get("pattern", "")),
                    str(args.get("path", ".")),
                )
            elif tool_name == "write_file":
                out = self._write_file(
                    str(args.get("path", "")),
                    str(args.get("content", "")),
                )
            elif tool_name == "apply_patch":
                out = self._apply_patch(
                    str(args.get("path", "")),
                    str(args.get("target", "")),
                    str(args.get("replacement", "")),
                )
            elif tool_name == "delete_file":
                return await self._delete_file(
                    str(args.get("path", "")),
                    str(args.get("reason", "Agent requested file deletion")),
                    started,
                )
            elif tool_name == "git_status":
                return await self._run_git(["status", "--short"], tool_name)
            elif tool_name == "git_diff":
                return await self._run_git(["diff", "--", ".", ":!.agent-tmp"], tool_name)
            elif tool_name == "run_tests":
                return await self._run_tests(
                    str(args.get("runner", "pytest")),
                    [str(a) for a in (args.get("args") or [])],
                )
            elif tool_name == "run_restricted_cmd":
                return await self._run_restricted_cmd(
                    str(args.get("executable", "")),
                    [str(a) for a in (args.get("args") or [])],
                    str(args.get("reason", "Agent requested restricted command")),
                    started,
                )
            elif tool_name == "scan_security_patterns":
                out = scan_security_patterns(self._guard, str(args.get("path", ".")))
            elif tool_name == "inspect_dependencies":
                out = inspect_dependencies(self._guard, str(args.get("path", ".")))
            elif tool_name == "audit_ui_accessibility":
                out = audit_ui_accessibility(self._guard, str(args.get("path", ".")))
            elif tool_name == "validate_schema_contract":
                out = validate_schema_contract(self._guard, str(args.get("path", "")))
            elif tool_name == "profile_dataset":
                rel_ds = str(args.get("path", ""))
                sql_q = args.get("sql_query")
                out = profile_dataset(
                    self._guard,
                    rel_ds,
                    str(sql_q) if isinstance(sql_q, str) and sql_q.strip() else None,
                )
                self.dataset_profiles_run += 1
                self.observed_sources.add(rel_ds.replace("\\", "/"))
            elif tool_name == "fetch_public_doc":
                url = str(args.get("url", ""))
                st, text = await fetch_public_doc(url, self.privacy_level)
                if st == "succeeded":
                    self.observed_sources.add(url.strip())
                return ToolCallOutcome(
                    tool_name=tool_name,
                    status=st,
                    output=text,
                    duration_ms=int((time.perf_counter() - started) * 1000),
                    exit_code=0 if st == "succeeded" else 1,
                )
            elif tool_name == "emit_deliverable_artifact":
                name = str(args.get("name") or "deliverable.md").strip()
                if not name.endswith((".md", ".json")):
                    name = f"{name}.md"
                title = str(args.get("title") or "Specialist Deliverable").strip()
                md = str(args.get("markdown_content") or args.get("content") or "").strip()
                if len(md) < 20:
                    raise ValueError("markdown_content must contain at least 20 characters")
                raw_cites = args.get("citations")
                cites = [str(c).strip() for c in raw_cites] if isinstance(raw_cites, list) else []
                self.emitted_deliverable = EmittedDeliverable(
                    name=name,
                    title=title,
                    markdown_content=md,
                    citations=cites,
                )
                out = f"Recorded deliverable '{name}' ({len(md)} chars, {len(cites)} citation(s))"
            else:
                return ToolCallOutcome(
                    tool_name=tool_name,
                    status="blocked",
                    output=f"Unknown tool '{tool_name}'",
                    duration_ms=int((time.perf_counter() - started) * 1000),
                )

            return ToolCallOutcome(
                tool_name=tool_name,
                status="succeeded",
                output=out,
                duration_ms=int((time.perf_counter() - started) * 1000),
                exit_code=0,
            )
        except PathViolationError as exc:
            return ToolCallOutcome(
                tool_name=tool_name,
                status="blocked",
                output=f"[SANDBOX BLOCKED] {exc}",
                duration_ms=int((time.perf_counter() - started) * 1000),
            )
        except Exception as exc:
            return ToolCallOutcome(
                tool_name=tool_name,
                status="failed",
                output=f"Tool execution error: {exc}",
                duration_ms=int((time.perf_counter() - started) * 1000),
            )

    def _list_directory(self, rel_path: str) -> str:
        target = self._guard.resolve_read_path(rel_path)
        if not target.exists():
            return f"Directory does not exist: {rel_path}"
        if not target.is_dir():
            return f"Path is a file, not a directory: {rel_path}"

        entries: list[str] = []
        for item in sorted(target.iterdir(), key=lambda p: (not p.is_dir(), p.name.lower())):
            if item.name in {".git", ".agent-tmp", "__pycache__", "node_modules", "target"}:
                continue
            suffix = "/" if item.is_dir() else f" ({item.stat().st_size} B)"
            entries.append(f"{item.name}{suffix}")
        return "\n".join(entries[:200]) if entries else "(empty directory)"

    def _read_file(self, rel_path: str, start_line: int, max_lines: int) -> str:
        if not rel_path.strip():
            raise ValueError("path is required")
        target = self._guard.resolve_read_path(rel_path)
        if not target.exists() or not target.is_file():
            return f"File not found: {rel_path}"
        if target.stat().st_size > 512 * 1024:
            return f"File exceeds 512 KB read cap ({target.stat().st_size} bytes)"

        text = target.read_text(encoding="utf-8", errors="replace")
        self.observed_sources.add(self._guard.to_relative_posix(target))
        lines = text.splitlines()
        start_idx = max(0, start_line - 1)
        end_idx = min(len(lines), start_idx + max(1, min(400, max_lines)))
        numbered = [f"{i + 1:4d} | {lines[i]}" for i in range(start_idx, end_idx)]
        header = f"[{rel_path}: lines {start_idx + 1}-{end_idx} of {len(lines)}]\n"
        return header + "\n".join(numbered)

    def _search_workspace(self, pattern: str, rel_path: str) -> str:
        if not pattern:
            raise ValueError("pattern is required")
        base = self._guard.resolve_read_path(rel_path)
        regex = re.compile(pattern, re.IGNORECASE)
        matches: list[str] = []
        skip_dirs = {".git", ".agent-tmp", "__pycache__", "node_modules", "target", ".venv"}

        for file_path in base.rglob("*"):
            if any(part in skip_dirs for part in file_path.parts):
                continue
            if not file_path.is_file() or file_path.stat().st_size > 256 * 1024:
                continue
            try:
                rel = self._guard.to_relative_posix(file_path)
                if rel == ".env" or rel.startswith(".env."):
                    continue
                for idx, line in enumerate(
                    file_path.read_text(encoding="utf-8", errors="ignore").splitlines(),
                    start=1,
                ):
                    if regex.search(line):
                        self.observed_sources.add(rel)
                        matches.append(f"{rel}:{idx}: {line.strip()[:160]}")
                        if len(matches) >= 60:
                            return "\n".join(matches) + "\n... (truncated at 60 matches)"
            except OSError:
                continue
        return "\n".join(matches) if matches else "No matches found."

    def _write_file(self, rel_path: str, content: str) -> str:
        if not rel_path.strip():
            raise ValueError("path is required")
        target = self._guard.resolve_write_path(rel_path)
        existed = target.exists()
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(content, encoding="utf-8")
        norm = self._guard.to_relative_posix(target)
        change_type = "modified" if existed else "created"
        self.files_changed[norm] = FileChangeRecord(path=norm, change_type=change_type)
        return f"{change_type.capitalize()} {norm} ({len(content)} chars)"

    def _apply_patch(self, rel_path: str, target_snippet: str, replacement: str) -> str:
        if not rel_path.strip() or not target_snippet:
            raise ValueError("path and target are required")
        file_path = self._guard.resolve_write_path(rel_path)
        if not file_path.exists():
            raise FileNotFoundError(f"File does not exist: {rel_path}")
        original = file_path.read_text(encoding="utf-8")
        if target_snippet not in original:
            raise ValueError(f"Exact target snippet not found in {rel_path}")
        updated = original.replace(target_snippet, replacement, 1)
        file_path.write_text(updated, encoding="utf-8")
        norm = self._guard.to_relative_posix(file_path)
        if norm not in self.files_changed:
            self.files_changed[norm] = FileChangeRecord(path=norm, change_type="modified")
        return f"Patched {norm} successfully"

    async def _delete_file(self, rel_path: str, reason: str, started: float) -> ToolCallOutcome:
        target = self._guard.resolve_write_path(rel_path)
        if not target.exists():
            return ToolCallOutcome(
                tool_name="delete_file",
                status="failed",
                output=f"File does not exist: {rel_path}",
                duration_ms=int((time.perf_counter() - started) * 1000),
            )
        norm = self._guard.to_relative_posix(target)
        if self.request_approval is None:
            return ToolCallOutcome(
                tool_name="delete_file",
                status="blocked",
                output="File deletion requires human approval handler.",
                duration_ms=int((time.perf_counter() - started) * 1000),
            )

        approved, apr_id = await self.request_approval(
            "delete_files",
            "high",
            reason,
            {"path": norm, "size_bytes": target.stat().st_size},
        )
        if not approved:
            return ToolCallOutcome(
                tool_name="delete_file",
                status="rejected_by_human",
                output=f"Operator rejected deletion of {norm}",
                duration_ms=int((time.perf_counter() - started) * 1000),
                approval_id=apr_id,
            )

        target.unlink()
        self.files_changed[norm] = FileChangeRecord(path=norm, change_type="deleted")
        return ToolCallOutcome(
            tool_name="delete_file",
            status="succeeded",
            output=f"Deleted {norm} after human approval",
            duration_ms=int((time.perf_counter() - started) * 1000),
            exit_code=0,
            approval_id=apr_id,
        )

    async def _run_git(self, git_args: list[str], tool_name: str) -> ToolCallOutcome:
        git_bin = shutil.which("git") or "git"
        res = await run_contained_process(
            [git_bin, *git_args],
            cwd=self._guard.root,
            timeout_seconds=float(self.tool_timeout_seconds),
        )
        status = "timed_out" if res.timed_out else ("succeeded" if res.exit_code == 0 else "failed")
        combined = (res.stdout + ("\n" + res.stderr if res.stderr else "")).strip()
        return ToolCallOutcome(
            tool_name=tool_name,
            status=status,
            output=combined or "(clean / no diff)",
            duration_ms=res.duration_ms,
            exit_code=res.exit_code,
        )

    async def _run_tests(self, runner: str, extra_args: list[str]) -> ToolCallOutcome:
        for arg in extra_args:
            if arg in _DISALLOWED_TEST_FLAGS or any(ch in arg for ch in (";", "|", "&", "`")):
                return ToolCallOutcome(
                    tool_name="run_tests",
                    status="blocked",
                    output=f"Disallowed flag or shell metacharacter in test args: '{arg}'",
                    duration_ms=0,
                )

        if runner == "pytest":
            argv = [sys.executable, "-m", "pytest", "-q", *extra_args]
        elif runner == "python_unittest":
            argv = [sys.executable, "-m", "unittest", "discover", *extra_args]
        elif runner == "cargo":
            cargo_bin = shutil.which("cargo") or "cargo"
            argv = [cargo_bin, "test", *extra_args]
        elif runner == "npm":
            npm_bin = shutil.which("npm.cmd") or shutil.which("npm") or "npm.cmd"
            argv = [npm_bin, "test", *extra_args]
        else:
            return ToolCallOutcome(
                tool_name="run_tests",
                status="blocked",
                output=f"Unsupported runner '{runner}'. Use pytest, python_unittest, cargo, npm.",
                duration_ms=0,
            )

        res = await run_contained_process(
            argv,
            cwd=self._guard.root,
            timeout_seconds=float(self.tool_timeout_seconds),
        )
        combined = (res.stdout + ("\n" + res.stderr if res.stderr else "")).strip()
        passed, failed = _parse_test_counts(combined, res.exit_code)

        if not res.timed_out:
            self.tests_executed.append(
                TestExecutionSummary(
                    command=" ".join([runner, *extra_args]).strip(),
                    exit_code=res.exit_code,
                    passed=passed,
                    failed=failed,
                )
            )

        status = "timed_out" if res.timed_out else ("succeeded" if res.exit_code == 0 else "failed")
        return ToolCallOutcome(
            tool_name="run_tests",
            status=status,
            output=combined or f"Test command exited with code {res.exit_code}",
            duration_ms=res.duration_ms,
            exit_code=res.exit_code,
        )

    async def _run_restricted_cmd(
        self,
        executable: str,
        cmd_args: list[str],
        reason: str,
        started: float,
    ) -> ToolCallOutcome:
        if not executable.strip():
            return ToolCallOutcome(
                tool_name="run_restricted_cmd",
                status="failed",
                output="executable is required",
                duration_ms=0,
            )
        if self.request_approval is None:
            return ToolCallOutcome(
                tool_name="run_restricted_cmd",
                status="blocked",
                output="Restricted commands require human approval handler.",
                duration_ms=int((time.perf_counter() - started) * 1000),
            )

        approved, apr_id = await self.request_approval(
            "execute_restricted_command",
            "critical",
            reason,
            {
                "executable": executable,
                "args": cmd_args,
                "cwd": str(self._guard.root),
            },
        )
        if not approved:
            return ToolCallOutcome(
                tool_name="run_restricted_cmd",
                status="rejected_by_human",
                output=f"Operator rejected restricted command: {executable} {cmd_args}",
                duration_ms=int((time.perf_counter() - started) * 1000),
                approval_id=apr_id,
            )

        res = await run_contained_process(
            [executable, *cmd_args],
            cwd=self._guard.root,
            timeout_seconds=float(self.tool_timeout_seconds),
        )
        combined = (res.stdout + ("\n" + res.stderr if res.stderr else "")).strip()
        status = "timed_out" if res.timed_out else ("succeeded" if res.exit_code == 0 else "failed")
        return ToolCallOutcome(
            tool_name="run_restricted_cmd",
            status=status,
            output=combined,
            duration_ms=res.duration_ms,
            exit_code=res.exit_code,
            approval_id=apr_id,
        )


def _parse_test_counts(output: str, exit_code: int) -> tuple[int, int]:
    cargo_m = _CARGO_SUMMARY_RE.search(output)
    if cargo_m:
        return int(cargo_m.group(1)), int(cargo_m.group(2))

    p_m = _PYTEST_SUMMARY_RE.search(output)
    f_m = _PYTEST_FAIL_RE.search(output)
    if p_m or f_m:
        return (int(p_m.group(1)) if p_m else 0), (int(f_m.group(1)) if f_m else 0)

    if "OK" in output and exit_code == 0:
        return 1, 0
    return (1, 0) if exit_code == 0 else (0, 1)
