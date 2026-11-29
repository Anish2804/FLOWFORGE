"""Recovery sweeper. Runs periodically (scheduler process) and is safe to run in several processes:
every change is a guarded update and rows are taken with FOR UPDATE SKIP LOCKED.

It does NOT restart every RUNNING task. It only recovers attempts whose lease has expired, i.e.
whose worker stopped heartbeating.
"""

from __future__ import annotations

import uuid
from dataclasses import dataclass, field
from datetime import datetime, timedelta

from sqlalchemy import and_, exists, or_, select, update

from app.core.config import get_settings
from app.core.logging import get_logger
from app.database.session import session_scope
from app.engine import events
from app.engine.dispatch import Dispatcher
from app.engine.orchestrator import PUBLISH_TIME_LIMIT_MARGIN, advance, mark_dispatched
from app.models import TaskAttempt, TaskExecution, Worker, WorkflowExecution
from app.models.base import utcnow
from app.models.enums import (
    EXECUTION_ACTIVE,
    AttemptStatus,
    LogLevel,
    TaskStatus,
    WorkerStatus,
)

log = get_logger("flowforge.recovery")


@dataclass
class SweepReport:
    leases_recovered: list[uuid.UUID] = field(default_factory=list)
    republished: list[uuid.UUID] = field(default_factory=list)
    advanced: list[uuid.UUID] = field(default_factory=list)
    workers_offline: list[str] = field(default_factory=list)


def recover_expired_leases(now: datetime, report: SweepReport) -> set[uuid.UUID]:
    touched: set[uuid.UUID] = set()
    with session_scope() as s:
        stale = s.scalars(
            select(TaskExecution)
            .where(TaskExecution.status == TaskStatus.RUNNING, TaskExecution.lease_expires_at < now)
            .with_for_update(skip_locked=True)
            .limit(500)
        ).all()
        for te in stale:
            retry = te.attempt_number <= te.max_retries
            te.status = TaskStatus.RETRYING if retry else TaskStatus.FAILED
            te.error_type = "worker_lost"
            te.error_message = f"Worker {te.worker_id} stopped heartbeating; lease expired"
            te.lease_expires_at = None
            te.next_attempt_at = now if retry else None
            if not retry:
                te.completed_at = now
            s.execute(
                update(TaskAttempt)
                .where(
                    TaskAttempt.task_execution_id == te.id,
                    TaskAttempt.attempt_number == te.attempt_number,
                    TaskAttempt.status == AttemptStatus.RUNNING,
                )
                .values(
                    status=AttemptStatus.LOST,
                    completed_at=now,
                    error_type="worker_lost",
                    error_message=te.error_message,
                )
            )
            if te.worker_id:
                s.execute(
                    update(Worker)
                    .where(Worker.id == te.worker_id, Worker.active_tasks > 0)
                    .values(active_tasks=Worker.active_tasks - 1, failed_tasks=Worker.failed_tasks + 1)
                )
            events.record(
                s,
                te.workflow_execution_id,
                "worker_heartbeat_missed",
                f"Lease of '{te.task_name}' attempt {te.attempt_number} expired on {te.worker_id}",
                level=LogLevel.WARNING,
                task_execution_id=te.id,
                task_name=te.task_name,
                worker_id=te.worker_id,
                attempt=te.attempt_number,
            )
            events.record(
                s,
                te.workflow_execution_id,
                "recovery_started",
                f"Recovering '{te.task_name}': " + ("will retry" if retry else "retries exhausted, failed"),
                level=LogLevel.WARNING,
                task_execution_id=te.id,
                task_name=te.task_name,
                attempt=te.attempt_number,
            )
            report.leases_recovered.append(te.id)
            touched.add(te.workflow_execution_id)
    return touched


def republish_queued(now: datetime, dispatcher: Dispatcher, report: SweepReport) -> None:
    """QUEUED tasks never published (crash between commit and publish) or published but never
    claimed (message lost). Re-publishing is safe: the claim is guarded."""
    s_cfg = get_settings()
    unpublished = and_(
        TaskExecution.dispatched_at.is_(None),
        TaskExecution.queued_at < now - timedelta(seconds=s_cfg.dispatch_grace_seconds),
    )
    unclaimed = TaskExecution.dispatched_at < now - timedelta(seconds=s_cfg.queue_stale_seconds)
    with session_scope() as s:
        rows = s.execute(
            select(
                TaskExecution.id,
                TaskExecution.attempt_number,
                TaskExecution.timeout_seconds,
                TaskExecution.workflow_execution_id,
                TaskExecution.task_name,
            )
            .where(TaskExecution.status == TaskStatus.QUEUED, or_(unpublished, unclaimed))
            .with_for_update(skip_locked=True)
            .limit(500)
        ).all()
        for r in rows:
            events.record(
                s,
                r.workflow_execution_id,
                "task_republished",
                f"Re-publishing '{r.task_name}' attempt {r.attempt_number}",
                level=LogLevel.WARNING,
                task_execution_id=r.id,
                task_name=r.task_name,
                attempt=r.attempt_number,
            )
            # clear so mark_dispatched() can set the new publish time
            s.execute(update(TaskExecution).where(TaskExecution.id == r.id).values(dispatched_at=None))
    published = []
    for r in rows:
        try:
            dispatcher.publish(r.id, r.attempt_number, r.timeout_seconds + PUBLISH_TIME_LIMIT_MARGIN)
            published.append((r.id, r.attempt_number))
            report.republished.append(r.id)
        except Exception:
            log.exception("republish_failed", extra={"task_execution_id": str(r.id)})
    if published:
        mark_dispatched(published)


def executions_needing_advance(now: datetime) -> list[uuid.UUID]:
    in_flight = exists().where(
        TaskExecution.workflow_execution_id == WorkflowExecution.id,
        TaskExecution.status.in_((TaskStatus.QUEUED, TaskStatus.RUNNING)),
    )
    due_retry = exists().where(
        TaskExecution.workflow_execution_id == WorkflowExecution.id,
        TaskExecution.status == TaskStatus.RETRYING,
        TaskExecution.next_attempt_at <= now,
    )
    with session_scope() as s:
        return list(
            s.scalars(
                select(WorkflowExecution.id)
                .where(
                    WorkflowExecution.status.in_(EXECUTION_ACTIVE),
                    or_(WorkflowExecution.cancel_requested, due_retry, ~in_flight),
                )
                .limit(200)
            ).all()
        )


def mark_offline_workers(now: datetime, report: SweepReport) -> None:
    cutoff = now - timedelta(seconds=get_settings().worker_offline_seconds)
    with session_scope() as s:
        gone = s.scalars(
            update(Worker)
            .where(Worker.status == WorkerStatus.ONLINE, Worker.last_heartbeat < cutoff)
            .values(status=WorkerStatus.OFFLINE)
            .returning(Worker.id)
        ).all()
    for wid in gone:
        log.warning("worker_heartbeat_missed", extra={"worker_id": wid})
        report.workers_offline.append(wid)


def sweep(dispatcher: Dispatcher, now: datetime | None = None) -> SweepReport:
    now = now or utcnow()
    report = SweepReport()
    touched = recover_expired_leases(now, report)
    republish_queued(now, dispatcher, report)
    for ex_id in touched | set(executions_needing_advance(now)):
        advance(ex_id, dispatcher)
        report.advanced.append(ex_id)
    mark_offline_workers(now, report)
    return report
