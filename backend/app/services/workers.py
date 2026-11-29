from __future__ import annotations

from datetime import datetime, timedelta

from pydantic import BaseModel
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.errors import NotFoundError
from app.models import TaskAttempt, TaskExecution, Worker
from app.models.base import utcnow
from app.models.enums import TaskStatus, WorkerStatus


class WorkerRead(BaseModel):
    id: str
    hostname: str
    pid: int
    status: WorkerStatus
    healthy: bool
    concurrency: int
    active_tasks: int
    completed_tasks: int
    failed_tasks: int
    attempts_total: int
    started_at: datetime
    last_heartbeat: datetime
    seconds_since_heartbeat: float
    offline_after_seconds: int


class WorkerDetail(WorkerRead):
    current_tasks: list[dict[str, str]]


def _effective_status(w: Worker, now: datetime) -> WorkerStatus:
    if w.status is WorkerStatus.ONLINE and now - w.last_heartbeat > timedelta(
        seconds=get_settings().worker_offline_seconds
    ):
        return WorkerStatus.OFFLINE
    return w.status


def _active_counts(session: Session) -> dict[str, int]:
    return dict(
        session.execute(
            select(TaskExecution.worker_id, func.count())
            .where(TaskExecution.status == TaskStatus.RUNNING)
            .group_by(TaskExecution.worker_id)
        ).all()
    )


def _attempt_counts(session: Session) -> dict[str, int]:
    return dict(session.execute(select(TaskAttempt.worker_id, func.count()).group_by(TaskAttempt.worker_id)).all())


def _read(w: Worker, now: datetime, active: dict[str, int], attempts: dict[str, int]) -> WorkerRead:
    status = _effective_status(w, now)
    return WorkerRead(
        id=w.id,
        hostname=w.hostname,
        pid=w.pid,
        status=status,
        healthy=status is WorkerStatus.ONLINE,
        concurrency=w.concurrency,
        active_tasks=active.get(w.id, 0),
        completed_tasks=w.completed_tasks,
        failed_tasks=w.failed_tasks,
        attempts_total=attempts.get(w.id, 0),
        started_at=w.started_at,
        last_heartbeat=w.last_heartbeat,
        seconds_since_heartbeat=round((now - w.last_heartbeat).total_seconds(), 1),
        offline_after_seconds=get_settings().worker_offline_seconds,
    )


def list_workers(session: Session, include_stopped: bool = True) -> list[WorkerRead]:
    now = utcnow()
    active, attempts = _active_counts(session), _attempt_counts(session)
    rows = session.scalars(select(Worker).order_by(Worker.id)).all()
    out = [_read(w, now, active, attempts) for w in rows]
    return out if include_stopped else [w for w in out if w.status is WorkerStatus.ONLINE]


def get_worker(session: Session, worker_id: str) -> WorkerDetail:
    w = session.get(Worker, worker_id)
    if w is None:
        raise NotFoundError(f"Worker {worker_id} not found")
    base = _read(w, utcnow(), _active_counts(session), _attempt_counts(session))
    current = session.execute(
        select(TaskExecution.id, TaskExecution.task_name, TaskExecution.workflow_execution_id).where(
            TaskExecution.worker_id == worker_id, TaskExecution.status == TaskStatus.RUNNING
        )
    ).all()
    return WorkerDetail(
        **base.model_dump(),
        current_tasks=[
            {"task_execution_id": str(r.id), "task_name": r.task_name, "execution_id": str(r.workflow_execution_id)}
            for r in current
        ],
    )
