"""Shared bounded agent turn-execution loop and telemetry integration."""

from __future__ import annotations

import uuid
from typing import Any

from pydantic import ValidationError

from app.contracts.execution import AttemptExecutionRequest
from app.contracts.providers import AgentStepDecision, ChatTurn, InvalidAgentResponseError
from app.execution.emitter import ControlPlaneCallbackClient
from app.providers.router import ProviderCoordinator
from app.tools.registry import ToolCallOutcome, WorkspaceToolRegistry

STEP_DECISION_SCHEMA: dict[str, Any] = {
    "type": "object",
    "required": ["decision_summary", "action"],
    "properties": {
        "decision_summary": {"type": "string"},
        "action": {"type": "string", "enum": ["call_tool", "finalize"]},
        "tool_name": {"type": ["string", "null"]},
        "tool_arguments": {"type": "object"},
        "final_report": {"type": ["object", "null"]},
    },
}


def redact_tool_arguments(tool_name: str, args: dict[str, Any]) -> dict[str, Any]:
    """Redact bulky file bodies in telemetry while keeping paths and lengths auditable."""
    redacted: dict[str, Any] = {}
    for k, v in args.items():
        if tool_name in {"write_file", "apply_patch", "emit_deliverable_artifact"} and k in {
            "content",
            "target",
            "replacement",
            "markdown_content",
        }:
            text = str(v)
            redacted[f"{k}_chars"] = len(text)
            redacted[f"{k}_preview"] = text[:160] + ("…" if len(text) > 160 else "")
        else:
            redacted[k] = v
    return redacted


class BaseBoundedAgent:
    """Executes a bounded multi-turn LLM + tool loop with full observability callbacks."""

    def __init__(
        self,
        providers: ProviderCoordinator,
        emitter: ControlPlaneCallbackClient,
    ) -> None:
        self._providers = providers
        self._emitter = emitter

    async def invoke_step(
        self,
        req: AttemptExecutionRequest,
        turn_number: int,
        messages: list[ChatTurn],
    ) -> tuple[AgentStepDecision, int]:
        source = f"agent_runtime.{req.agent_id}"

        await self._emitter.emit_event(
            event_type="model.requested",
            category="model",
            source=source,
            correlation_id=req.correlation_id,
            task_id=req.task_id,
            attempt_id=req.attempt_id,
            agent_id=req.agent_id,
            severity="debug",
            summary=f"Turn {turn_number}/{req.max_turns}: querying {req.provider}:{req.model_name}",
            payload={"turn": turn_number, "provider": req.provider, "model": req.model_name},
        )

        async def _on_fallback(primary: str, fallback: str, reason: str) -> None:
            await self._emitter.emit_event(
                event_type="model.fallback_triggered",
                category="model",
                source=source,
                correlation_id=req.correlation_id,
                task_id=req.task_id,
                attempt_id=req.attempt_id,
                agent_id=req.agent_id,
                severity="warn",
                summary=f"Provider fallback {primary} -> {fallback}: {reason}",
                payload={"from": primary, "to": fallback, "reason": reason},
            )

        res = await self._providers.invoke_with_policy_fallback(
            primary_provider=req.provider,
            primary_model=req.model_name,
            fallback_provider=req.fallback_provider,
            fallback_model=req.fallback_model_name,
            privacy_level=req.privacy_level,
            messages=messages,
            json_schema=STEP_DECISION_SCHEMA,
            on_fallback=_on_fallback,
        )

        mr_id = f"mrq_{uuid.uuid4()}"
        await self._emitter.emit_event(
            event_type="model.completed",
            category="model",
            source=source,
            correlation_id=req.correlation_id,
            task_id=req.task_id,
            attempt_id=req.attempt_id,
            agent_id=req.agent_id,
            severity="info",
            summary=(
                f"Turn {turn_number}: {res.provider}:{res.model_name} responded in "
                f"{res.latency_ms}ms ({res.total_tokens or 0} tokens)"
            ),
            payload={
                "turn": turn_number,
                "latency_ms": res.latency_ms,
                "total_tokens": res.total_tokens,
            },
            model_request={
                "id": mr_id,
                "turn_number": turn_number,
                "provider": res.provider,
                "model_name": res.model_name,
                "status": "succeeded",
                "latency_ms": res.latency_ms,
                "prompt_tokens": res.prompt_tokens,
                "completion_tokens": res.completion_tokens,
                "thinking_tokens": res.thinking_tokens,
                "total_tokens": res.total_tokens,
                "error_code": None,
                "error_message": None,
            },
        )

        try:
            decision = AgentStepDecision.model_validate(res.parsed_payload)
        except ValidationError as first_exc:
            repair_messages = [
                *messages,
                ChatTurn(role="assistant", content=res.raw_text[:2000]),
                ChatTurn(
                    role="user",
                    content=(
                        f"Schema error: {first_exc}. Return ONLY valid JSON with "
                        '`"decision_summary"`, `"action"` ("call_tool" or "finalize"), '
                        '`"tool_name"`, `"tool_arguments"`, and `"final_report"`.'
                    ),
                ),
            ]
            repaired = await self._providers.invoke_with_policy_fallback(
                primary_provider=req.provider,
                primary_model=req.model_name,
                fallback_provider=req.fallback_provider,
                fallback_model=req.fallback_model_name,
                privacy_level=req.privacy_level,
                messages=repair_messages,
                json_schema=STEP_DECISION_SCHEMA,
                on_fallback=_on_fallback,
            )
            try:
                decision = AgentStepDecision.model_validate(repaired.parsed_payload)
            except ValidationError as exc:
                raise InvalidAgentResponseError(
                    f"Agent step JSON failed schema validation: {exc}"
                ) from exc

        await self._emitter.emit_event(
            event_type="agent.operation_updated",
            category="agent",
            source=source,
            correlation_id=req.correlation_id,
            task_id=req.task_id,
            attempt_id=req.attempt_id,
            agent_id=req.agent_id,
            severity="info",
            summary=decision.decision_summary,
            payload={"turn": turn_number, "action": decision.action},
        )
        return decision, res.total_tokens or 0

    async def execute_tool_with_telemetry(
        self,
        req: AttemptExecutionRequest,
        turn_number: int,
        tools: WorkspaceToolRegistry,
        tool_name: str,
        tool_args: dict[str, Any],
    ) -> ToolCallOutcome:
        source = f"agent_runtime.{req.agent_id}"
        redacted_args = redact_tool_arguments(tool_name, tool_args)

        await self._emitter.emit_event(
            event_type="tool.called",
            category="tool",
            source=source,
            correlation_id=req.correlation_id,
            task_id=req.task_id,
            attempt_id=req.attempt_id,
            agent_id=req.agent_id,
            severity="debug",
            summary=f"Calling tool '{tool_name}'",
            payload={"turn": turn_number, "tool_name": tool_name, "args": redacted_args},
        )

        outcome = await tools.execute(tool_name, tool_args)
        tlx_id = f"tlx_{uuid.uuid4()}"

        evt_type = (
            "tool.blocked"
            if outcome.status in {"blocked", "rejected_by_human"}
            else ("tool.timed_out" if outcome.status == "timed_out" else "tool.completed")
        )
        sev = "info" if outcome.status == "succeeded" else "warn"

        await self._emitter.emit_event(
            event_type=evt_type,
            category="tool",
            source=source,
            correlation_id=req.correlation_id,
            task_id=req.task_id,
            attempt_id=req.attempt_id,
            agent_id=req.agent_id,
            severity=sev,
            summary=f"Tool '{tool_name}' -> {outcome.status} ({outcome.duration_ms}ms)",
            payload={
                "tool_execution_id": tlx_id,
                "tool_name": tool_name,
                "status": outcome.status,
                "duration_ms": outcome.duration_ms,
                "exit_code": outcome.exit_code,
            },
            tool_execution={
                "id": tlx_id,
                "turn_number": turn_number,
                "tool_name": tool_name,
                "arguments_redacted": redacted_args,
                "status": outcome.status,
                "exit_code": outcome.exit_code,
                "duration_ms": outcome.duration_ms,
                "output_preview": outcome.output[:500],
                "approval_id": outcome.approval_id,
            },
        )

        if tool_name == "run_tests" and tools.tests_executed:
            latest = tools.tests_executed[-1]
            await self._emitter.emit_event(
                event_type="test.executed",
                category="test",
                source=source,
                correlation_id=req.correlation_id,
                task_id=req.task_id,
                attempt_id=req.attempt_id,
                agent_id=req.agent_id,
                severity="info" if latest.exit_code == 0 else "warn",
                summary=(
                    f"Test run `{latest.command}` exited {latest.exit_code} "
                    f"({latest.passed} passed, {latest.failed} failed)"
                ),
                payload=latest.model_dump(),
            )

        return outcome
