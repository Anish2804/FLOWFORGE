from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any

from pydantic import BaseModel, Field

from app.models.enums import AttemptStatus, ExecutionMode, ExecutionStatus, LogLevel, TaskStatus, TaskType
from app.schemas.common import ORMModel


class ExecuteRequest(BaseModel):
    mode: ExecutionMode = ExecutionMode.PARALLEL
    concurrency_limit: int | None = Field(default=None, ge=1, le=1000)


class ExecutionRead(ORMModel):
    id: uuid.UUID
    workflow_id: uuid.UUID
    workflow_name: str | None = None
    workflow_version: int
    execution_mode: ExecutionMode
    status: ExecutionStatus
    concurrency_limit: int
    total_tasks: int
    cancel_requested: bool
    created_at: datetime
    started_at: datetime | None
    completed_at: datetime | None
    duration_ms: int | None
    error_message: str | None
    task_status_counts: dict[str, int] = Field(default_factory=dict)
    progress_percent: float = 0.0


class AttemptRead(ORMModel):
    attempt_number: int
    worker_id: str
    status: AttemptStatus
    started_at: datetime
    completed_at: datetime | None
    duration_ms: int | None
    error_message: str | None
    error_type: str | None


class TaskExecutionRead(ORMModel):
    id: uuid.UUID
    workflow_task_id: uuid.UUID | None
    task_name: str
    task_type: TaskType
    status: TaskStatus
    attempt_number: int
    retry_count: int = 0
    max_retries: int
    timeout_seconds: int
    worker_id: str | None
    upstream_ids: list[uuid.UUID]
    topo_index: int
    queued_at: datetime | None
    started_at: datetime | None
    completed_at: datetime | None
    heartbeat_at: datetime | None
    lease_expires_at: datetime | None
    duration_ms: int | None
    result: dict[str, Any] | None
    error_message: str | None
    error_type: str | None
    attempts: list[AttemptRead] = Field(default_factory=list)


class LogRead(ORMModel):
    id: uuid.UUID
    task_execution_id: uuid.UUID | None
    task_name: str | None
    worker_id: str | None
    attempt_number: int | None
    level: LogLevel
    event: str
    message: str
    metadata: dict[str, Any] = Field(validation_alias="log_metadata")
    created_at: datetime
