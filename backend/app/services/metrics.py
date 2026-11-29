"""Aggregates for the dashboard (GET /metrics/summary) and benchmark history."""

from __future__ import annotations

import json
import re
from datetime import UTC, datetime, timedelta
from pathlib import Path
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


COVERAGE_TARGET_PERCENT = 80.0


def coverage_report(path: Path | None = None) -> dict[str, Any]:
    """Totals from the coverage.py JSON report (pytest --cov-report=json). Never invents a value:
    a missing or unreadable report is returned as ``available: false``."""
    path = path or get_settings().coverage_report_path
    base: dict[str, Any] = {"target_percent": COVERAGE_TARGET_PERCENT, "source": path.name}
    try:
        doc = json.loads(path.read_text(encoding="utf-8"))
        totals, meta = doc["totals"], doc.get("meta", {})
        percent = float(totals["percent_covered"])
    except (OSError, ValueError, KeyError, TypeError):
        return base | {"available": False}
    return base | {
        "available": True,
        "percent_covered": round(percent, 2),
        "percent_statements_covered": round(float(totals.get("percent_statements_covered", percent)), 2),
        "percent_branches_covered": (
            round(float(totals["percent_branches_covered"]), 2) if "percent_branches_covered" in totals else None
        ),
        "num_statements": totals.get("num_statements"),
        "covered_lines": totals.get("covered_lines"),
        "num_branches": totals.get("num_branches"),
        "covered_branches": totals.get("covered_branches"),
        "branch_coverage": bool(meta.get("branch_coverage", False)),
        "measured_at": meta.get("timestamp"),
        "tool_version": meta.get("version"),
        "target_met": percent >= COVERAGE_TARGET_PERCENT,
    }


_STAMP = re.compile(r"_(\d{8}T\d{6}Z)\.json$")


def import_benchmark_results(session: Session, directory: Path | None = None) -> tuple[int, int]:
    """Load recorded benchmarks/results/*.json files into benchmark_runs (idempotent by raw file name).
    Used to show the recorded evidence on a fresh database; it never runs or alters a benchmark."""
    directory = directory or get_settings().benchmark_results_dir
    known = {
        (r or {}).get("raw_file") for r in session.scalars(select(BenchmarkRun.results)).all() if isinstance(r, dict)
    }
    added = skipped = 0
    for path in sorted(directory.glob("*.json")):
        match = _STAMP.search(path.name)
        if path.name in known or not match:
            skipped += 1
            continue
        doc = json.loads(path.read_text(encoding="utf-8"))
        session.add(
            BenchmarkRun(
                name=doc["name"],
                kind=doc["kind"],
                parameters=doc.get("parameters", {}),
                results=doc["results"] | {"raw_file": path.name},
                created_at=datetime.strptime(match.group(1), "%Y%m%dT%H%M%SZ").replace(tzinfo=UTC),
            )
        )
        added += 1
    session.flush()
    return added, skipped
