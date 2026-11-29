"""Environment-based configuration. All settings come from env vars / .env, never hardcoded secrets."""

from __future__ import annotations

from functools import lru_cache
from pathlib import Path

from pydantic import Field, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

BACKEND_DIR = Path(__file__).resolve().parents[2]
REPO_DIR = BACKEND_DIR.parent


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=(str(REPO_DIR / ".env"), ".env"),
        env_file_encoding="utf-8",
        extra="ignore",
    )

    flowforge_env: str = "development"
    log_level: str = "INFO"
    api_host: str = "0.0.0.0"
    api_port: int = 8000
    cors_origins: str = "http://localhost:5173"

    database_url: str = "postgresql+psycopg://flowforge:change-me@localhost:5434/flowforge"
    db_pool_size: int = 10
    db_max_overflow: int = 20

    redis_url: str = "redis://localhost:6381/0"
    celery_broker_url: str = "redis://localhost:6381/0"
    celery_queue: str = "flowforge.tasks"

    input_dir: Path = BACKEND_DIR / "data" / "input"
    output_dir: Path = BACKEND_DIR / "data" / "output"
    artifacts_dir: Path = BACKEND_DIR / "data" / "artifacts"
    max_input_file_bytes: int = 50 * 1024 * 1024

    default_concurrency_limit: int = Field(default=50, ge=1, le=1000)
    lease_seconds: int = Field(default=30, ge=2)
    heartbeat_seconds: float = Field(default=5.0, gt=0)
    sweep_interval_seconds: float = Field(default=2.0, gt=0)
    queue_stale_seconds: int = Field(default=60, ge=1)
    dispatch_grace_seconds: int = Field(default=5, ge=0)
    worker_offline_seconds: int = Field(default=20, ge=1)
    max_delay_seconds: float = Field(default=60.0, gt=0)
    retry_backoff_base_seconds: float = Field(default=1.0, ge=0)
    retry_backoff_max_seconds: float = Field(default=60.0, ge=0)

    http_allowed_private_hosts: str = ""
    http_max_response_bytes: int = 1024 * 1024

    fault_injection_enabled: bool = False

    # Public demo: reject every write (POST/PUT/PATCH/DELETE) under /api/v1 unless the request carries
    # X-Demo-Admin-Token equal to demo_admin_token (empty token = no override possible).
    demo_read_only: bool = False
    demo_admin_token: str = ""

    # Evidence files served read-only to the Benchmark Center (produced by pytest-cov / benchmarks/*.py).
    coverage_report_path: Path = BACKEND_DIR / "coverage.json"
    benchmark_results_dir: Path = BACKEND_DIR / "benchmarks" / "results"

    @field_validator(
        "input_dir", "output_dir", "artifacts_dir", "coverage_report_path", "benchmark_results_dir", mode="after"
    )
    @classmethod
    def _absolute(cls, v: Path) -> Path:
        return v if v.is_absolute() else (BACKEND_DIR / v).resolve()

    @property
    def cors_origin_list(self) -> list[str]:
        return [o.strip() for o in self.cors_origins.split(",") if o.strip()]

    @property
    def allowed_private_hosts(self) -> set[str]:
        return {h.strip().lower() for h in self.http_allowed_private_hosts.split(",") if h.strip()}


@lru_cache
def get_settings() -> Settings:
    return Settings()
