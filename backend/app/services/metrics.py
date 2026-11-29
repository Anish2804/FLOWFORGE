"""Aggregates for the dashboard (GET /metrics/summary) and benchmark history."""

from __future__ import annotations

from datetime import timedelta
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.models import BenchmarkRun, TaskExecution, Worker, Workflow, WorkflowExecution
from app.models.base import utcnow
from app.models.enums import ExecutionStatus, TaskStatus, WorkerStatus
from app.services.executions import to_read


def summary(session: Session, hours: int = 24) -> dict[str, Any]:
    now = utcnow()
    settings = get_settings()
    by_status = dict(
        session.execute(select(WorkflowExecution.status, func.count()).group_by(WorkflowExecution.status)).all()
    )
    total_exec = sum(by_status.values())
    avg_ms = session.scalar(
        select(func.avg(WorkflowExecution.duration_ms)).where(WorkflowExecution.status == ExecutionStatus.COMPLETED)
    )
    tasks_by_status = dict(
        session.execute(select(TaskExecution.status, func.count()).group_by(TaskExecution.status)).all()
    )
    last_minute = (
        session.scalar(
            select(func.count())
            .select_from(TaskExecution)
            .where(
                TaskExecution.status == TaskStatus.COMPLETED, TaskExecution.completed_at >= now - timedelta(minutes=1)
            )
        )
        or 0
    )
    active_workers = (
        session.scalar(
            select(func.count())
            .select_from(Worker)
            .where(
                Worker.status == WorkerStatus.ONLINE,
                Worker.last_heartbeat >= now - timedelta(seconds=settings.worker_offline_seconds),
            )
        )
        or 0
    )

    # hourly execution trend by status
    start = (now - timedelta(hours=hours - 1)).replace(minute=0, second=0, microsecond=0)
    hour = func.date_trunc("hour", WorkflowExecution.created_at)
    trend_rows = session.execute(
        select(hour, WorkflowExecution.status, func.count())
        .where(WorkflowExecution.created_at >= start)
        .group_by(hour, WorkflowExecution.status)
    ).all()
    trend: dict[str, dict[str, int]] = {}
    for i in range(hours):
        trend[(start + timedelta(hours=i)).isoformat()] = {}
    for h, status, n in trend_rows:
        trend.setdefault(h.isoformat(), {})[status.value] = n

    # per-minute task throughput, last 60 minutes
    tp_start = (now - timedelta(minutes=59)).replace(second=0, microsecond=0)
    minute = func.date_trunc("minute", TaskExecution.completed_at)
    tp_rows = dict(
        session.execute(
            select(minute, func.count())
            .where(TaskExecution.status == TaskStatus.COMPLETED, TaskExecution.completed_at >= tp_start)
            .group_by(minute)
        ).all()
    )
    throughput = [
        {
            "minute": (tp_start + timedelta(minutes=i)).isoformat(),
            "completed": tp_rows.get(tp_start + timedelta(minutes=i), 0),
        }
        for i in range(60)
    ]

    recent = session.scalars(select(WorkflowExecution).order_by(WorkflowExecution.created_at.desc()).limit(10)).all()
    durations = session.execute(
        select(
            WorkflowExecution.id,
            WorkflowExecution.execution_mode,
            WorkflowExecution.duration_ms,
            WorkflowExecution.completed_at,
            WorkflowExecution.total_tasks,
        )
        .where(WorkflowExecution.duration_ms.is_not(None))
        .order_by(WorkflowExecution.completed_at.desc())
        .limit(50)
    ).all()
    return {
        "generated_at": now.isoformat(),
        "total_workflows": session.scalar(select(func.count()).select_from(Workflow)) or 0,
        "total_executions": total_exec,
        "successful_executions": by_status.get(ExecutionStatus.COMPLETED, 0),
        "failed_executions": by_status.get(ExecutionStatus.FAILED, 0),
        "cancelled_executions": by_status.get(ExecutionStatus.CANCELLED, 0),
        "running_executions": by_status.get(ExecutionStatus.RUNNING, 0) + by_status.get(ExecutionStatus.QUEUED, 0),
        "average_execution_ms": round(float(avg_ms), 1) if avg_ms is not None else None,
        "tasks_by_status": {k.value: v for k, v in tasks_by_status.items()},
        "tasks_completed_last_minute": last_minute,
        "active_workers": active_workers,
        "execution_trend": [{"hour": h, **c} for h, c in sorted(trend.items())],
        "task_throughput": throughput,
        "execution_durations": [
            {
                "id": str(r.id),
                "mode": r.execution_mode.value,
                "duration_ms": r.duration_ms,
                "completed_at": r.completed_at.isoformat(),
                "total_tasks": r.total_tasks,
            }
            for r in reversed(durations)
        ],
        "recent_executions": [e.model_dump(mode="json") for e in to_read(session, recent)],
    }


def benchmarks(session: Session, kind: str | None = None, limit: int = 100) -> list[dict[str, Any]]:
    stmt = select(BenchmarkRun).order_by(BenchmarkRun.created_at.desc()).limit(limit)
    if kind:
        stmt = stmt.where(BenchmarkRun.kind == kind)
    return [
        {
            "id": str(b.id),
            "name": b.name,
            "kind": b.kind,
            "created_at": b.created_at.isoformat(),
            "parameters": b.parameters,
            "results": {k: v for k, v in b.results.items() if k != "environment"},
            "environment": b.results.get("environment"),
        }
        for b in session.scalars(stmt).all()
    ]
