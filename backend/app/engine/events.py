"""Execution event log: persisted to `execution_logs` (same transaction as the state change it
describes) and mirrored to structured JSON logs."""

from __future__ import annotations

import uuid
from typing import Any

from sqlalchemy.orm import Session

from app.core.logging import get_logger
from app.models import ExecutionLog
from app.models.enums import LogLevel

log = get_logger("flowforge.engine")

_LEVELS = {"DEBUG": 10, "INFO": 20, "WARNING": 30, "ERROR": 40}


def record(
    session: Session,
    execution_id: uuid.UUID,
    event: str,
    message: str,
    *,
    level: LogLevel | str = LogLevel.INFO,
    task_execution_id: uuid.UUID | None = None,
    task_name: str | None = None,
    worker_id: str | None = None,
    attempt: int | None = None,
    metadata: dict[str, Any] | None = None,
) -> None:
    lvl = LogLevel(level)
    session.add(
        ExecutionLog(
            workflow_execution_id=execution_id,
            task_execution_id=task_execution_id,
            level=lvl,
            event=event,
            message=message[:2000],
            task_name=task_name,
            worker_id=worker_id,
            attempt_number=attempt,
            log_metadata=metadata or {},
        )
    )
    log.log(
        _LEVELS[lvl.value],
        message,
        extra={
            "event": event,
            "execution_id": str(execution_id),
            "task_execution_id": str(task_execution_id) if task_execution_id else None,
            "task_name": task_name,
            "worker_id": worker_id,
            "attempt": attempt,
        },
    )
