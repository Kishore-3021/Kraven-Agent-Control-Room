"""FastAPI entrypoint for the Python Agent Runtime."""

from __future__ import annotations

import hmac
import sys
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from dataclasses import asdict
from typing import Annotated, Literal

import uvicorn
from fastapi import Depends, FastAPI, Header, HTTPException, status
from pydantic import BaseModel

from app.config.settings import RuntimeSettings, get_settings
from app.contracts.execution import AttemptExecutionRequest
from app.evaluations.harness import (
    WorkflowEvaluationHarness,
    resolve_benchmark_suite,
)
from app.execution.emitter import ControlPlaneCallbackClient
from app.execution.manager import DuplicateAttemptError, ExecutionManager
from app.providers.gemini.adapter import GeminiProviderAdapter
from app.providers.ollama.adapter import OllamaProviderAdapter
from app.providers.router import ProviderCoordinator


class ApprovalDecisionNotification(BaseModel):
    approval_id: str
    decision: str
    action_sha256: str
    note: str | None = None


class EvaluationRunRequest(BaseModel):
    provider: Literal["ollama", "gemini"] = "ollama"
    builder_model: str = "qwen2.5-coder:7b"
    reviewer_model: str = "qwen3.5:4b"
    suite_id: str | None = None
    agent_id: str | None = None


def verify_internal_token(
    settings: Annotated[RuntimeSettings, Depends(get_settings)],
    x_internal_token: Annotated[str | None, Header(alias="X-Internal-Token")] = None,
) -> None:
    if not x_internal_token or not hmac.compare_digest(
        x_internal_token.encode("utf-8"), settings.internal_token.encode("utf-8")
    ):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or missing X-Internal-Token",
        )


def create_app(
    *,
    settings_override: RuntimeSettings | None = None,
    providers_override: ProviderCoordinator | None = None,
    emitter_override: ControlPlaneCallbackClient | None = None,
) -> FastAPI:
    cfg = settings_override or get_settings()
    providers = providers_override or ProviderCoordinator(
        gemini=GeminiProviderAdapter(cfg),
        ollama=OllamaProviderAdapter(cfg),
    )
    emitter = emitter_override or ControlPlaneCallbackClient(cfg)
    exec_manager = ExecutionManager(settings=cfg, providers=providers, emitter=emitter)

    @asynccontextmanager
    async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
        yield
        await exec_manager.shutdown()

    app = FastAPI(
        title="Hybrid AI Agent Control Room — Python Agent Runtime",
        version="0.1.0",
        docs_url=None,
        redoc_url=None,
        lifespan=lifespan,
    )
    app.state.execution_manager = exec_manager
    app.state.provider_coordinator = providers

    def _auth_dep(
        x_internal_token: Annotated[str | None, Header(alias="X-Internal-Token")] = None,
    ) -> None:
        verify_internal_token(cfg, x_internal_token)

    @app.get("/internal/v1/health", dependencies=[Depends(_auth_dep)])
    async def health() -> dict[str, object]:
        return {
            "status": "healthy",
            "active_attempts": exec_manager.active_count,
            "python_version": sys.version.split()[0],
            "win32_job_objects_supported": sys.platform == "win32",
        }

    @app.get("/internal/v1/providers/health", dependencies=[Depends(_auth_dep)])
    async def providers_health() -> dict[str, object]:
        return await providers.health_snapshot()

    @app.post(
        "/internal/v1/executions",
        status_code=status.HTTP_202_ACCEPTED,
        dependencies=[Depends(_auth_dep)],
    )
    async def dispatch_execution(req: AttemptExecutionRequest) -> dict[str, object]:
        try:
            exec_manager.start_attempt(req)
        except DuplicateAttemptError as exc:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=str(exc),
            ) from exc
        return {"accepted": True, "attempt_id": req.attempt_id}

    @app.post(
        "/internal/v1/executions/{attempt_id}/cancel",
        dependencies=[Depends(_auth_dep)],
    )
    async def cancel_execution(attempt_id: str) -> dict[str, object]:
        cancelled = exec_manager.cancel_attempt(attempt_id)
        return {"cancelled": cancelled, "attempt_id": attempt_id}

    @app.post(
        "/internal/v1/executions/{attempt_id}/approval-decision",
        dependencies=[Depends(_auth_dep)],
    )
    async def deliver_approval(
        attempt_id: str,
        payload: ApprovalDecisionNotification,
    ) -> dict[str, object]:
        delivered = exec_manager.deliver_approval_decision(
            attempt_id=attempt_id,
            approval_id=payload.approval_id,
            decision=payload.decision,
            action_sha256=payload.action_sha256,
            note=payload.note,
        )
        return {"delivered": delivered, "attempt_id": attempt_id}

    @app.post(
        "/internal/v1/evaluations/run",
        dependencies=[Depends(_auth_dep)],
    )
    async def run_evaluations(payload: EvaluationRunRequest) -> dict[str, object]:
        harness = WorkflowEvaluationHarness(providers)
        resolved_suite_id, cases = resolve_benchmark_suite(payload.suite_id, payload.agent_id)
        report = await harness.run_suite(
            cases,
            provider=payload.provider,
            builder_model=payload.builder_model,
            reviewer_model=payload.reviewer_model,
            suite_id=resolved_suite_id,
        )
        return asdict(report)

    return app


app = create_app()


if __name__ == "__main__":
    cfg = get_settings()
    uvicorn.run("app.main:app", host=cfg.host, port=cfg.port, reload=False)
