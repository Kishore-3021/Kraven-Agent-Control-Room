"""Baseline health and internal authentication smoke tests."""

from __future__ import annotations

from fastapi.testclient import TestClient

from app.config.settings import get_settings
from app.main import create_app


def test_internal_health_requires_token() -> None:
    client = TestClient(create_app())
    unauth = client.get("/internal/v1/health")
    assert unauth.status_code == 401

    settings = get_settings()
    auth = client.get(
        "/internal/v1/health",
        headers={"X-Internal-Token": settings.internal_token},
    )
    assert auth.status_code == 200
    body = auth.json()
    assert body["status"] == "healthy"
    assert isinstance(body["win32_job_objects_supported"], bool)
