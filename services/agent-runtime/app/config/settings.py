"""Configuration management for Python Agent Runtime."""

from __future__ import annotations

from pathlib import Path

from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict


def _find_env_file() -> Path | None:
    current = Path(__file__).resolve()
    for parent in current.parents:
        candidate = parent / ".env"
        if candidate.exists():
            return candidate
    return None


class RuntimeSettings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=_find_env_file(),
        env_file_encoding="utf-8",
        extra="ignore",
    )

    host: str = Field(default="127.0.0.1", validation_alias="AGENT_RUNTIME_HOST")
    port: int = Field(default=8090, validation_alias="AGENT_RUNTIME_PORT")

    control_plane_host: str = Field(default="127.0.0.1", validation_alias="CONTROL_PLANE_HOST")
    control_plane_port: int = Field(default=8080, validation_alias="CONTROL_PLANE_PORT")
    internal_token: str = Field(
        default="dev-change-me-32-byte-minimum-internal-secret-token",
        min_length=16,
        validation_alias="CONTROL_PLANE_INTERNAL_TOKEN",
    )

    gemini_api_key: str = Field(default="", validation_alias="GEMINI_API_KEY")
    gemini_default_model: str = Field(
        default="gemini-2.5-pro", validation_alias="GEMINI_DEFAULT_MODEL"
    )
    gemini_fast_model: str = Field(default="gemini-2.5-flash", validation_alias="GEMINI_FAST_MODEL")
    gemini_timeout_seconds: int = Field(default=90, validation_alias="GEMINI_TIMEOUT_SECONDS")
    gemini_max_retries: int = Field(default=2, validation_alias="GEMINI_MAX_RETRIES")

    ollama_base_url: str = Field(
        default="http://127.0.0.1:11434", validation_alias="OLLAMA_BASE_URL"
    )
    ollama_default_builder_model: str = Field(
        default="qwen2.5-coder:7b", validation_alias="OLLAMA_DEFAULT_BUILDER_MODEL"
    )
    ollama_default_reviewer_model: str = Field(
        default="qwen3.5:4b", validation_alias="OLLAMA_DEFAULT_REVIEWER_MODEL"
    )
    ollama_timeout_seconds: int = Field(default=120, validation_alias="OLLAMA_TIMEOUT_SECONDS")
    ollama_max_concurrent_requests: int = Field(
        default=1, ge=1, le=4, validation_alias="OLLAMA_MAX_CONCURRENT_REQUESTS"
    )
    ollama_keep_alive: str = Field(default="10m", validation_alias="OLLAMA_KEEP_ALIVE")

    default_tool_timeout_seconds: int = Field(
        default=60, validation_alias="DEFAULT_TOOL_TIMEOUT_SECONDS"
    )
    log_level: str = Field(default="INFO", validation_alias="PYTHON_LOG_LEVEL")

    @property
    def control_plane_base_url(self) -> str:
        return f"http://{self.control_plane_host}:{self.control_plane_port}"

    @property
    def gemini_configured(self) -> bool:
        return bool(self.gemini_api_key.strip())


def get_settings() -> RuntimeSettings:
    return RuntimeSettings()
