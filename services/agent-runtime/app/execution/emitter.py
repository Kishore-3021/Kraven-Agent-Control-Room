"""Authenticated internal callback client to the Rust Control Plane."""

from __future__ import annotations

import uuid
from datetime import UTC, datetime
from typing import Any

import httpx

from app.config.settings import RuntimeSettings


class ControlPlaneCallbackClient:
    """Delivers real-time execution events, approval gates, and completion reports to Rust."""

    def __init__(
        self,
        settings: RuntimeSettings,
        *,
        transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        self._base_url = settings.control_plane_base_url.rstrip("/")
        self._headers = {"X-Internal-Token": settings.internal_token}
        self._transport = transport

    def _client(self) -> httpx.AsyncClient:
        return httpx.AsyncClient(
            base_url=self._base_url,
            headers=self._headers,
            timeout=httpx.Timeout(10.0, connect=5.0),
            transport=self._transport,
        )

    async def emit_event(
        self,
        *,
        event_type: str,
        category: str,
        source: str,
        correlation_id: str,
        task_id: str,
        attempt_id: str,
        agent_id: str,
        severity: str,
        summary: str,
        payload: dict[str, Any] | None = None,
        model_request: dict[str, Any] | None = None,
        tool_execution: dict[str, Any] | None = None,
    ) -> None:
        body: dict[str, Any] = {
            "event_id": f"evt_{uuid.uuid4()}",
            "timestamp": datetime.now(UTC).isoformat(),
            "event_type": event_type,
            "category": category,
            "source": source,
            "correlation_id": correlation_id,
            "task_id": task_id,
            "attempt_id": attempt_id,
            "agent_id": agent_id,
            "severity": severity,
            "summary": summary[:400],
            "payload": payload or {},
        }
        if model_request is not None:
            body["model_request"] = model_request
        if tool_execution is not None:
            body["tool_execution"] = tool_execution

        async with self._client() as client:
            resp = await client.post("/internal/v1/events", json=body)
            resp.raise_for_status()

    async def request_approval(
        self,
        *,
        task_id: str,
        attempt_id: str,
        requesting_agent_id: str,
        correlation_id: str,
        action_type: str,
        risk_level: str,
        reason: str,
        proposed_changes: dict[str, Any],
    ) -> dict[str, Any]:
        async with self._client() as client:
            resp = await client.post(
                "/internal/v1/approvals",
                json={
                    "task_id": task_id,
                    "attempt_id": attempt_id,
                    "requesting_agent_id": requesting_agent_id,
                    "correlation_id": correlation_id,
                    "action_type": action_type,
                    "risk_level": risk_level,
                    "reason": reason,
                    "proposed_changes": proposed_changes,
                },
            )
            resp.raise_for_status()
            return resp.json()

    async def complete_attempt(
        self,
        attempt_id: str,
        payload: dict[str, Any],
    ) -> None:
        async with self._client() as client:
            resp = await client.post(
                f"/internal/v1/executions/{attempt_id}/complete",
                json=payload,
            )
            resp.raise_for_status()
