"""Workflow orchestrator: the only place that decides which tasks run next.

``advance(execution_id)`` is safe to call from any process at any time (API, every worker after each
task, the recovery sweeper). It holds a row lock on the execution for the duration of its
transaction, so scheduling decisions for one execution are serialised and a task can never be
queued twice for the same attempt. Messages are published only after the transaction commits
(transactional outbox); see docs/ARCHITECTURE.md §2.
"""

from __future__ import annotations

import uuid
from dataclasses import dataclass, field
from datetime import datetime

from sqlalchemy import select, update

from app.core.logging import get_logger
from app.database.session import session_scope
from app.engine import events
from app.engine.dispatch import Dispatcher
from app.models import TaskExecution, Workflow, WorkflowExecution
from app.models.base import utcnow
from app.models.enums import (
    EXECUTION_TERMINAL,
    TASK_IN_FLIGHT,
    TASK_TERMINAL,
    ExecutionMode,
    ExecutionStatus,
    LogLevel,
    TaskStatus,
    WorkflowStatus,
)

log = get_logger("flowforge.orchestrator")

_BLOCKING = {TaskStatus.FAILED, TaskStatus.SKIPPED, TaskStatus.CANCELLED}
_CANCELLABLE = (TaskStatus.PENDING, TaskStatus.READY, TaskStatus.QUEUED, TaskStatus.RETRYING)
PUBLISH_TIME_LIMIT_MARGIN = 30


@dataclass
class AdvanceResult:
    queued: list[tuple[uuid.UUID, int]] = field(default_factory=list)
    skipped: int = 0
    finished: ExecutionStatus | None = None
    publish_failures: int = 0


def capacity(mode: ExecutionMode, concurrency_limit: int, in_flight: int) -> int:
    limit = 1 if mode is ExecutionMode.SEQUENTIAL else concurrency_limit
    return max(0, limit - in_flight)


def advance(execution_id: uuid.UUID, dispatcher: Dispatcher, now: datetime | None = None) -> AdvanceResult:
    now = now or utcnow()
    result = AdvanceResult()
    to_publish: list[tuple[uuid.UUID, int, int]] = []

    with session_scope() as s:
        ex = s.scalars(select(WorkflowExecution).where(WorkflowExecution.id == execution_id).with_for_update()).first()
        if ex is None or ex.status in EXECUTION_TERMINAL:
            return result

        if ex.cancel_requested:
            cancelled = s.execute(
                update(TaskExecution)
                .where(TaskExecution.workflow_execution_id == ex.id, TaskExecution.status.in_(_CANCELLABLE))
                .values(
                    status=TaskStatus.CANCELLED,
                    completed_at=now,
                    lease_expires_at=None,
                    error_message="Execution cancelled",
                )
                .returning(TaskExecution.id)
            ).all()
            if cancelled:
                events.record(s, ex.id, "tasks_cancelled", f"Cancelled {len(cancelled)} task(s) not yet running")
            s.expire_all()
            ex = s.get(WorkflowExecution, execution_id)
            assert ex is not None

        tasks = s.scalars(
            select(TaskExecution).where(TaskExecution.workflow_execution_id == ex.id).order_by(TaskExecution.topo_index)
        ).all()
        status = {t.id: t.status for t in tasks}

        # 1. promote PENDING tasks / propagate skips (topological order makes propagation transitive)
        if not ex.cancel_requested:
            for t in tasks:
                if t.status is not TaskStatus.PENDING:
                    continue
                ups = [status[u] for u in t.upstream_ids]
                blocking = [u for u in ups if u in _BLOCKING]
                if blocking:
                    t.status = TaskStatus.SKIPPED
                    t.completed_at = now
                    t.error_message = "Skipped: an upstream dependency did not complete"
                    status[t.id] = TaskStatus.SKIPPED
                    result.skipped += 1
                    events.record(
                        s,
                        ex.id,
                        "task_skipped",
                        f"Task '{t.task_name}' skipped (upstream failed)",
                        level=LogLevel.WARNING,
                        task_execution_id=t.id,
                        task_name=t.task_name,
                    )
                elif all(u is TaskStatus.COMPLETED for u in ups):
                    t.status = TaskStatus.READY
                    status[t.id] = TaskStatus.READY

            # 2. queue eligible tasks up to the mode's capacity
            in_flight = sum(1 for st in status.values() if st in TASK_IN_FLIGHT)
            room = capacity(ex.execution_mode, ex.concurrency_limit, in_flight)
            eligible = [
                t
                for t in tasks
                if t.status is TaskStatus.READY
                or (t.status is TaskStatus.RETRYING and (t.next_attempt_at is None or t.next_attempt_at <= now))
            ]
            for t in eligible[:room]:
                retry = t.status is TaskStatus.RETRYING
                t.status = TaskStatus.QUEUED
                t.attempt_number += 1
                t.idempotency_key = f"{t.id}:{t.attempt_number}"
                t.queued_at = now
                t.dispatched_at = None
                t.next_attempt_at = None
                t.worker_id = None
                status[t.id] = TaskStatus.QUEUED
                to_publish.append((t.id, t.attempt_number, t.timeout_seconds + PUBLISH_TIME_LIMIT_MARGIN))
                events.record(
                    s,
                    ex.id,
                    "task_queued",
                    f"Task '{t.task_name}' queued (attempt {t.attempt_number}{', retry' if retry else ''})",
                    task_execution_id=t.id,
                    task_name=t.task_name,
                    attempt=t.attempt_number,
                )
            if to_publish and ex.status is ExecutionStatus.QUEUED:
                ex.status = ExecutionStatus.RUNNING
                ex.started_at = now
                _set_workflow_status(s, ex.workflow_id, WorkflowStatus.RUNNING)
                events.record(s, ex.id, "execution_started", f"Execution started in {ex.execution_mode.value} mode")

        # 3. completion
        if all(st in TASK_TERMINAL for st in status.values()):
            result.finished = _finish(s, ex, status, now)

    # 4. publish after commit (outbox). Failures leave dispatched_at NULL for the sweeper.
    published: list[tuple[uuid.UUID, int]] = []
    for te_id, attempt, limit in to_publish:
        try:
            dispatcher.publish(te_id, attempt, limit)
            published.append((te_id, attempt))
        except Exception:
            result.publish_failures += 1
            log.exception("publish_failed", extra={"task_execution_id": str(te_id), "attempt": attempt})
    if published:
        mark_dispatched(published)
    result.queued = [(te, a) for te, a, _ in to_publish]
    return result


def mark_dispatched(items: list[tuple[uuid.UUID, int]]) -> None:
    now = utcnow()
    with session_scope() as s:
        for te_id, attempt in items:
            s.execute(
                update(TaskExecution)
                .where(
                    TaskExecution.id == te_id,
                    TaskExecution.attempt_number == attempt,
                    TaskExecution.dispatched_at.is_(None),
                )
                .values(dispatched_at=now)
            )


def _set_workflow_status(s, workflow_id: uuid.UUID, status: WorkflowStatus) -> None:  # type: ignore[no-untyped-def]
    s.execute(update(Workflow).where(Workflow.id == workflow_id).values(status=status))


def _finish(s, ex: WorkflowExecution, status: dict[uuid.UUID, TaskStatus], now: datetime) -> ExecutionStatus:  # type: ignore[no-untyped-def]
    values = list(status.values())
    failed = sum(1 for v in values if v is TaskStatus.FAILED)
    skipped = sum(1 for v in values if v is TaskStatus.SKIPPED)
    cancelled = sum(1 for v in values if v is TaskStatus.CANCELLED)
    if ex.cancel_requested:
        final = ExecutionStatus.CANCELLED
        ex.error_message = "Execution was cancelled"
    elif failed or skipped or cancelled:
        final = ExecutionStatus.FAILED
        ex.error_message = f"{failed} task(s) failed, {skipped} skipped"
    else:
        final = ExecutionStatus.COMPLETED
    ex.status = final
    ex.completed_at = now
    if ex.started_at is None:
        ex.started_at = now
    ex.duration_ms = int((now - ex.started_at).total_seconds() * 1000)
    _set_workflow_status(s, ex.workflow_id, WorkflowStatus(final.value))
    events.record(
        s,
        ex.id,
        "execution_finished",
        f"Execution {final.value.lower()} in {ex.duration_ms} ms",
        level=LogLevel.INFO if final is ExecutionStatus.COMPLETED else LogLevel.WARNING,
        metadata={"failed": failed, "skipped": skipped, "cancelled": cancelled, "total": len(values)},
    )
    return final
