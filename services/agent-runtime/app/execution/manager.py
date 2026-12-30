"""Asynchronous attempt execution manager, cancellation controller, and callback dispatcher."""

from __future__ import annotations

import asyncio
from typing import Any

from app.agents.builder.agent import BuilderAgent
from app.agents.reviewer.agent import ReviewerAgent
from app.agents.specialists.engines import (
    AdvisoryPlanningEngine,
    DataAnalyticsEngine,
    ResearchSynthesisEngine,
)
from app.config.settings import RuntimeSettings
from app.contracts.execution import AttemptExecutionRequest
from app.contracts.providers import ProviderError
from app.execution.approval_waiter import ApprovalCoordinator
from app.execution.emitter import ControlPlaneCallbackClient
from app.providers.router import ProviderCoordinator
from app.tools.registry import WorkspaceToolRegistry


class DuplicateAttemptError(RuntimeError):
    pass


class ExecutionManager:
    """Manages in-flight agent attempt coroutines, approvals, timeouts, and cancellations."""

    def __init__(
        self,
        settings: RuntimeSettings,
        providers: ProviderCoordinator,
        emitter: ControlPlaneCallbackClient,
    ) -> None:
        self._settings = settings
        self._providers = providers
        self._emitter = emitter
        self._approvals = ApprovalCoordinator()
        self._active_tasks: dict[str, asyncio.Task[None]] = {}
        self._builder = BuilderAgent(providers=providers, emitter=emitter)
        self._reviewer = ReviewerAgent(providers=providers, emitter=emitter)
        self._research = ResearchSynthesisEngine(providers=providers, emitter=emitter)
        self._data_analytics = DataAnalyticsEngine(providers=providers, emitter=emitter)
        self._advisory = AdvisoryPlanningEngine(providers=providers, emitter=emitter)

    @property
    def active_count(self) -> int:
        return len(self._active_tasks)

    def start_attempt(self, req: AttemptExecutionRequest) -> None:
        if req.attempt_id in self._active_tasks:
            raise DuplicateAttemptError(f"Attempt '{req.attempt_id}' is already running")
        task = asyncio.create_task(
            self._run_attempt_lifecycle(req),
            name=f"attempt-{req.attempt_id}",
        )
        self._active_tasks[req.attempt_id] = task
        task.add_done_callback(lambda _t: self._active_tasks.pop(req.attempt_id, None))

    def cancel_attempt(self, attempt_id: str) -> bool:
        self._approvals.cancel_for_attempt(attempt_id)
        running = self._active_tasks.get(attempt_id)
        if running is None or running.done():
            return False
        running.cancel()
        return True

    def deliver_approval_decision(
        self,
        *,
        attempt_id: str,
        approval_id: str,
        decision: str,
        action_sha256: str,
        note: str | None = None,
    ) -> bool:
        return self._approvals.deliver_decision(
            attempt_id=attempt_id,
            approval_id=approval_id,
            decision=decision,
            action_sha256=action_sha256,
            note=note,
        )

    async def shutdown(self) -> None:
        for aid in list(self._active_tasks.keys()):
            self.cancel_attempt(aid)
        if self._active_tasks:
            await asyncio.gather(*self._active_tasks.values(), return_exceptions=True)

    async def _run_attempt_lifecycle(self, req: AttemptExecutionRequest) -> None:
        async def _approval_bridge(
            action_type: str,
            risk_level: str,
            reason: str,
            proposed_changes: dict[str, Any],
        ) -> tuple[bool, str | None]:
            created = await self._emitter.request_approval(
                task_id=req.task_id,
                attempt_id=req.attempt_id,
                requesting_agent_id=req.agent_id,
                correlation_id=req.correlation_id,
                action_type=action_type,
                risk_level=risk_level,
                reason=reason,
                proposed_changes=proposed_changes,
            )
            apr_id = str(created["id"])
            expected_sha = str(created["action_sha256"])
            waiter = self._approvals.register_waiter(
                attempt_id=req.attempt_id,
                approval_id=apr_id,
                expected_sha256=expected_sha,
            )
            resolution = await waiter
            return resolution.approved, apr_id

        tools = WorkspaceToolRegistry(
            workspace_root=req.workspace_root,
            allowed_tools=set(req.allowed_tools),
            tool_timeout_seconds=self._settings.default_tool_timeout_seconds,
            privacy_level=req.privacy_level,
            allowed_write_globs=list(req.file_scope_globs),
            request_approval=_approval_bridge,
        )

        completion_payload: dict[str, Any]
        engine_class = req.resolved_engine_class()
        try:
            async with asyncio.timeout(req.timeout_seconds):
                if engine_class == "independent_auditor":
                    r_report, turns_used = await self._reviewer.run(req, tools)
                    completion_payload = {
                        "status": "succeeded",
                        "turn_count": turns_used,
                        "decision_summary": r_report.summary[:360],
                        "builder_report": None,
                        "reviewer_report": r_report.model_dump(),
                        "error_code": None,
                        "error_message": None,
                    }
                elif engine_class == "research_synthesis":
                    d_report, turns_used = await self._research.run(req, tools)
                    completion_payload = {
                        "status": "succeeded",
                        "turn_count": turns_used,
                        "decision_summary": d_report.summary[:360],
                        "builder_report": d_report.model_dump(),
                        "reviewer_report": None,
                        "error_code": None,
                        "error_message": None,
                    }
                elif engine_class == "data_analytics":
                    d_report, turns_used = await self._data_analytics.run(req, tools)
                    completion_payload = {
                        "status": "succeeded",
                        "turn_count": turns_used,
                        "decision_summary": d_report.summary[:360],
                        "builder_report": d_report.model_dump(),
                        "reviewer_report": None,
                        "error_code": None,
                        "error_message": None,
                    }
                elif engine_class == "advisory_planning":
                    d_report, turns_used = await self._advisory.run(req, tools)
                    completion_payload = {
                        "status": "succeeded",
                        "turn_count": turns_used,
                        "decision_summary": d_report.summary[:360],
                        "builder_report": d_report.model_dump(),
                        "reviewer_report": None,
                        "error_code": None,
                        "error_message": None,
                    }
                else:
                    b_report, turns_used = await self._builder.run(req, tools)
                    completion_payload = {
                        "status": "succeeded",
                        "turn_count": turns_used,
                        "decision_summary": b_report.summary[:360],
                        "builder_report": b_report.model_dump(),
                        "reviewer_report": None,
                        "error_code": None,
                        "error_message": None,
                    }
        except asyncio.CancelledError:
            completion_payload = {
                "status": "cancelled",
                "turn_count": 0,
                "decision_summary": "Attempt cancelled by Control Plane",
                "builder_report": None,
                "reviewer_report": None,
                "error_code": "CANCELLED",
                "error_message": "Execution cancelled cleanly.",
            }
        except TimeoutError:
            completion_payload = {
                "status": "failed",
                "turn_count": 0,
                "decision_summary": f"Attempt timed out after {req.timeout_seconds}s",
                "builder_report": None,
                "reviewer_report": None,
                "error_code": "ATTEMPT_TIMEOUT",
                "error_message": (f"Exceeded configured attempt timeout ({req.timeout_seconds}s)"),
            }
        except ProviderError as exc:
            completion_payload = {
                "status": "failed",
                "turn_count": 0,
                "decision_summary": f"Provider failure [{exc.code}]: {exc.message[:220]}",
                "builder_report": None,
                "reviewer_report": None,
                "error_code": exc.code,
                "error_message": exc.message,
            }
        except Exception as exc:
            completion_payload = {
                "status": "failed",
                "turn_count": 0,
                "decision_summary": f"Runtime execution error: {str(exc)[:220]}",
                "builder_report": None,
                "reviewer_report": None,
                "error_code": "RUNTIME_EXECUTION_ERROR",
                "error_message": str(exc),
            }
        finally:
            self._approvals.cancel_for_attempt(req.attempt_id)

        try:
            await self._emitter.complete_attempt(req.attempt_id, completion_payload)
        except Exception:
            # Control Plane watchdog recovers orphaned attempts if Control Plane is unreachable
            pass
