"""Worker-side execution of one task attempt.

Message delivery is at-least-once, so everything here is guarded:
- claim:    UPDATE ... SET RUNNING WHERE status='QUEUED' AND attempt_number=:n  (duplicates → 0 rows)
- heartbeat extends the lease only while this worker still owns the attempt
- finalize: UPDATE ... WHERE status='RUNNING' AND attempt_number=:n AND worker_id=:me
            (if the sweeper already recovered the attempt, the stale result is discarded)
"""

from __future__ import annotations

import json
import os
import random
import threading
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from concurrent.futures import TimeoutError as FutureTimeout
from dataclasses import dataclass
from datetime import timedelta
from enum import StrEnum
from typing import Any

from sqlalchemy import select, update
from sqlalchemy.dialects.postgresql import insert as pg_insert

from app.core.config import get_settings
from app.core.logging import get_logger
from app.database.session import session_scope
from app.engine import events
from app.engine.dispatch import Dispatcher
from app.engine.orchestrator import advance
from app.models import TaskAttempt, TaskExecution, TaskSideEffect, Worker, WorkflowExecution
from app.models.base import utcnow
from app.models.enums import AttemptStatus, LogLevel, TaskStatus
from app.tasks.base import (
    PermanentTaskError,
    RetryableTaskError,
    RetryPolicy,
    TaskCancelledError,
    TaskContext,
    TaskTimeoutError,
    classify,
)
from app.tasks.registry import get_handler, parse_config

log = get_logger("flowforge.runner")

MAX_RESULT_BYTES = 256 * 1024
# Set by the Celery worker process; enables a real process crash for crash fault injection.
IN_WORKER_PROCESS = False


class Outcome(StrEnum):
    COMPLETED = "COMPLETED"
    RETRYING = "RETRYING"
    FAILED = "FAILED"
    CANCELLED = "CANCELLED"
    DUPLICATE = "DUPLICATE"  # message for an attempt that is not QUEUED any more
    STALE = "STALE"  # lease lost before finishing; result discarded
    CRASHED = "CRASHED"  # simulated crash (in-process); left for lease recovery


class SimulatedCrash(BaseException):
    """Abandons an attempt without finalizing it, as a dead worker would."""


@dataclass
class Claim:
    execution_id: uuid.UUID
    task_name: str
    task_type: str
    configuration: dict[str, Any]
    upstream_ids: list[uuid.UUID]
    timeout_seconds: int
    max_retries: int


def backoff_seconds(attempt: int) -> float:
    s = get_settings()
    base = RetryPolicy(s.retry_backoff_base_seconds, s.retry_backoff_max_seconds).delay_for(attempt)
    return base + random.uniform(0, base * 0.25)


# ------------------------------------------------------------------ claim


def claim(te_id: uuid.UUID, attempt: int, worker_id: str) -> Claim | None:
    settings = get_settings()
    now = utcnow()
    with session_scope() as s:
        cancelled = (
            select(WorkflowExecution.cancel_requested)
            .where(WorkflowExecution.id == TaskExecution.workflow_execution_id)
            .scalar_subquery()
        )
        row = s.execute(
            update(TaskExecution)
            .where(
                TaskExecution.id == te_id,
                TaskExecution.attempt_number == attempt,
                TaskExecution.status == TaskStatus.QUEUED,
                cancelled.is_(False),
            )
            .values(
                status=TaskStatus.RUNNING,
                worker_id=worker_id,
                started_at=now,
                heartbeat_at=now,
                lease_expires_at=now + timedelta(seconds=settings.lease_seconds),
                completed_at=None,
            )
            .returning(
                TaskExecution.workflow_execution_id,
                TaskExecution.task_name,
                TaskExecution.task_type,
                TaskExecution.configuration,
                TaskExecution.upstream_ids,
                TaskExecution.timeout_seconds,
                TaskExecution.max_retries,
            )
        ).first()
        if row is None:
            current = s.get(TaskExecution, te_id)
            if current is not None:
                events.record(
                    s,
                    current.workflow_execution_id,
                    "duplicate_delivery_ignored",
                    f"Ignored message for '{current.task_name}' attempt {attempt} (status {current.status.value}, "
                    f"current attempt {current.attempt_number})",
                    level=LogLevel.DEBUG,
                    task_execution_id=te_id,
                    task_name=current.task_name,
                    worker_id=worker_id,
                    attempt=attempt,
                )
            return None
        s.add(
            TaskAttempt(
                task_execution_id=te_id,
                workflow_execution_id=row.workflow_execution_id,
                attempt_number=attempt,
                worker_id=worker_id,
                started_at=now,
            )
        )
        s.execute(update(Worker).where(Worker.id == worker_id).values(active_tasks=Worker.active_tasks + 1))
        events.record(
            s,
            row.workflow_execution_id,
            "task_started",
            f"Task '{row.task_name}' started on {worker_id}",
            task_execution_id=te_id,
            task_name=row.task_name,
            worker_id=worker_id,
            attempt=attempt,
        )
        return Claim(
            row.workflow_execution_id,
            row.task_name,
            row.task_type,
            dict(row.configuration),
            list(row.upstream_ids),
            row.timeout_seconds,
            row.max_retries,
        )


# ------------------------------------------------------------------ lease keeper


class LeaseKeeper(threading.Thread):
    """Extends the lease while the attempt runs; signals cancellation if the lease is lost or the
    execution is cancelled."""

    def __init__(
        self, te_id: uuid.UUID, attempt: int, worker_id: str, execution_id: uuid.UUID, cancel_event: threading.Event
    ) -> None:
        super().__init__(daemon=True, name=f"lease-{te_id.hex[:8]}")
        self.te_id, self.attempt, self.worker_id, self.execution_id = te_id, attempt, worker_id, execution_id
        self.cancel_event = cancel_event
        self.stop_event = threading.Event()
        self.lost = False

    def run(self) -> None:
        settings = get_settings()
        while not self.stop_event.wait(settings.heartbeat_seconds):
            try:
                now = utcnow()
                with session_scope() as s:
                    ok = s.execute(
                        update(TaskExecution)
                        .where(
                            TaskExecution.id == self.te_id,
                            TaskExecution.attempt_number == self.attempt,
                            TaskExecution.status == TaskStatus.RUNNING,
                            TaskExecution.worker_id == self.worker_id,
                        )
                        .values(heartbeat_at=now, lease_expires_at=now + timedelta(seconds=settings.lease_seconds))
                        .returning(TaskExecution.id)
                    ).first()
                    cancel = s.scalar(
                        select(WorkflowExecution.cancel_requested).where(WorkflowExecution.id == self.execution_id)
                    )
                if ok is None:
                    self.lost = True
                    self.cancel_event.set()
                    return
                if cancel:
                    self.cancel_event.set()
            except Exception:  # a transient DB error must not kill the attempt; the lease has slack
                log.exception("heartbeat_failed", extra={"task_execution_id": str(self.te_id)})

    def stop(self) -> None:
        self.stop_event.set()


# ------------------------------------------------------------------ side effects


def record_side_effect(te_id: uuid.UUID, key: str, effect_type: str, payload: dict[str, Any]) -> bool:
    """INSERT ... ON CONFLICT DO NOTHING: returns True only for the first writer of ``key``."""
    with session_scope() as s:
        row = s.execute(
            pg_insert(TaskSideEffect)
            .values(
                id=uuid.uuid4(), idempotency_key=key, task_execution_id=te_id, effect_type=effect_type, payload=payload
            )
            .on_conflict_do_nothing(index_elements=["idempotency_key"])
            .returning(TaskSideEffect.id)
        ).first()
        return row is not None


# ------------------------------------------------------------------ run


def _apply_faults(config: dict[str, Any], attempt: int, timeout: int, ctx: TaskContext) -> None:
    fi = config.get("fault_injection")
    if not fi or not get_settings().fault_injection_enabled:
        return
    if attempt <= fi.get("crash_attempts", 0):
        if IN_WORKER_PROCESS:
            os._exit(137)  # real worker process death (prefork child); recovered via lease expiry
        raise SimulatedCrash()
    if attempt <= fi.get("timeout_attempts", 0):
        ctx.cancel_event.wait(timeout + 5)  # exceed the deadline; the runner records a timeout
        ctx.check_cancelled()
    if attempt <= fi.get("fail_attempts", 0):
        if fi.get("error") == "permanent":
            raise PermanentTaskError(f"Injected permanent failure on attempt {attempt}")
        raise RetryableTaskError(f"Injected transient failure on attempt {attempt}")


def _upstream_results(upstream_ids: list[uuid.UUID]) -> dict[str, dict[str, Any]]:
    if not upstream_ids:
        return {}
    with session_scope() as s:
        rows = s.execute(
            select(TaskExecution.task_name, TaskExecution.result).where(TaskExecution.id.in_(upstream_ids))
        ).all()
    return {name: (result or {}) for name, result in rows}


def _run_handler(
    c: Claim, te_id: uuid.UUID, attempt: int, worker_id: str, cancel_event: threading.Event
) -> dict[str, Any]:
    settings = get_settings()
    handler = get_handler(c.task_type)
    config = parse_config(c.task_type, c.configuration)  # re-validated at execution time
    ctx = TaskContext(
        execution_id=c.execution_id,
        task_execution_id=te_id,
        task_name=c.task_name,
        attempt_number=attempt,
        worker_id=worker_id,
        upstream=_upstream_results(c.upstream_ids),
        artifacts_dir=settings.artifacts_dir.resolve(),
        input_dir=settings.input_dir.resolve(),
        output_dir=settings.output_dir.resolve(),
        cancel_event=cancel_event,
        record_side_effect=lambda key, kind, payload: record_side_effect(te_id, key, kind, payload),
    )
    holder: dict[str, BaseException] = {}

    def work() -> dict[str, Any]:
        try:
            _apply_faults(c.configuration, attempt, c.timeout_seconds, ctx)
            output = handler.execute(config, ctx)
            return handler.Output.model_validate(output.model_dump(mode="json")).model_dump(mode="json")
        except SimulatedCrash as exc:
            holder["crash"] = exc
            raise RuntimeError("simulated crash") from None

    pool = ThreadPoolExecutor(max_workers=1, thread_name_prefix=f"task-{te_id.hex[:6]}")
    future = pool.submit(work)
    try:
        result = future.result(timeout=c.timeout_seconds)
    except FutureTimeout:
        cancel_event.set()
        raise TaskTimeoutError(f"Task exceeded its timeout of {c.timeout_seconds}s") from None
    except RuntimeError:
        if "crash" in holder:
            raise holder["crash"] from None
        raise
    finally:
        pool.shutdown(wait=False, cancel_futures=True)
    if len(json.dumps(result)) > MAX_RESULT_BYTES:
        raise PermanentTaskError("Task result exceeds the 256 KiB limit; store large data as an artifact")
    return result


def execute_task(te_id: uuid.UUID, attempt: int, *, worker_id: str, dispatcher: Dispatcher) -> Outcome:
    c = claim(te_id, attempt, worker_id)
    if c is None:
        return Outcome.DUPLICATE
    cancel_event = threading.Event()
    keeper = LeaseKeeper(te_id, attempt, worker_id, c.execution_id, cancel_event)
    keeper.start()
    started = time.perf_counter()
    result: dict[str, Any] | None = None
    error: BaseException | None = None
    try:
        result = _run_handler(c, te_id, attempt, worker_id, cancel_event)
    except SimulatedCrash:
        keeper.stop()
        return Outcome.CRASHED
    except Exception as exc:
        error = exc
    finally:
        keeper.stop()
    duration_ms = int((time.perf_counter() - started) * 1000)
    if keeper.lost and error is not None:
        error = TaskCancelledError("Lease lost while running")
    outcome = finalize(te_id, attempt, worker_id, c, result, error, duration_ms, dispatcher)
    if outcome is not Outcome.STALE:
        advance(c.execution_id, dispatcher)
    return outcome


def finalize(
    te_id: uuid.UUID,
    attempt: int,
    worker_id: str,
    c: Claim,
    result: dict[str, Any] | None,
    error: BaseException | None,
    duration_ms: int,
    dispatcher: Dispatcher,
) -> Outcome:
    now = utcnow()
    guard = (
        TaskExecution.id == te_id,
        TaskExecution.attempt_number == attempt,
        TaskExecution.status == TaskStatus.RUNNING,
        TaskExecution.worker_id == worker_id,
    )
    retry_at = None
    with session_scope() as s:
        if error is None:
            outcome, attempt_status = Outcome.COMPLETED, AttemptStatus.SUCCEEDED
            values: dict[str, Any] = dict(
                status=TaskStatus.COMPLETED,
                result=result,
                error_message=None,
                error_type=None,
                completed_at=now,
                duration_ms=duration_ms,
                lease_expires_at=None,
            )
            err_type = err_msg = None
        else:
            retryable, err_type, err_msg = classify(error)
            cancelled = isinstance(error, TaskCancelledError)
            if cancelled:
                outcome, attempt_status = Outcome.CANCELLED, AttemptStatus.CANCELLED
                values = dict(status=TaskStatus.CANCELLED, completed_at=now)
            elif retryable and attempt <= c.max_retries:
                delay = backoff_seconds(attempt)
                retry_at = now + timedelta(seconds=delay)
                outcome = Outcome.RETRYING
                values = dict(status=TaskStatus.RETRYING, next_attempt_at=retry_at)
            else:
                outcome = Outcome.FAILED
                values = dict(status=TaskStatus.FAILED, completed_at=now)
            if not cancelled:
                attempt_status = AttemptStatus.TIMEOUT if isinstance(error, TaskTimeoutError) else AttemptStatus.FAILED
            values |= dict(error_message=err_msg, error_type=err_type, duration_ms=duration_ms, lease_expires_at=None)

        updated = s.execute(update(TaskExecution).where(*guard).values(**values).returning(TaskExecution.id)).first()
        if updated is None:
            events.record(
                s,
                c.execution_id,
                "stale_result_discarded",
                f"Result of '{c.task_name}' attempt {attempt} discarded: lease was recovered",
                level=LogLevel.WARNING,
                task_execution_id=te_id,
                task_name=c.task_name,
                worker_id=worker_id,
                attempt=attempt,
            )
            s.execute(
                update(Worker)
                .where(Worker.id == worker_id, Worker.active_tasks > 0)
                .values(active_tasks=Worker.active_tasks - 1)
            )
            return Outcome.STALE
        s.execute(
            update(TaskAttempt)
            .where(TaskAttempt.task_execution_id == te_id, TaskAttempt.attempt_number == attempt)
            .values(
                status=attempt_status,
                completed_at=now,
                duration_ms=duration_ms,
                error_message=err_msg,
                error_type=err_type,
            )
        )
        counter = Worker.completed_tasks if outcome is Outcome.COMPLETED else Worker.failed_tasks
        s.execute(
            update(Worker)
            .where(Worker.id == worker_id)
            .values({counter.key: counter + 1, "active_tasks": Worker.active_tasks - 1})
        )
        meta = {"duration_ms": duration_ms}
        if outcome is Outcome.COMPLETED:
            events.record(
                s,
                c.execution_id,
                "task_completed",
                f"Task '{c.task_name}' completed in {duration_ms} ms",
                task_execution_id=te_id,
                task_name=c.task_name,
                worker_id=worker_id,
                attempt=attempt,
                metadata=meta,
            )
        elif outcome is Outcome.RETRYING:
            events.record(
                s,
                c.execution_id,
                "retry_scheduled",
                f"Task '{c.task_name}' attempt {attempt} failed ({err_type}); retry at {retry_at:%H:%M:%S}",
                level=LogLevel.WARNING,
                task_execution_id=te_id,
                task_name=c.task_name,
                worker_id=worker_id,
                attempt=attempt,
                metadata=meta | {"error": err_msg},
            )
        elif outcome is Outcome.CANCELLED:
            events.record(
                s,
                c.execution_id,
                "task_cancelled",
                f"Task '{c.task_name}' stopped: {err_msg}",
                level=LogLevel.WARNING,
                task_execution_id=te_id,
                task_name=c.task_name,
                worker_id=worker_id,
                attempt=attempt,
            )
        else:
            events.record(
                s,
                c.execution_id,
                "task_failed",
                f"Task '{c.task_name}' failed permanently after {attempt} attempt(s): {err_msg}",
                level=LogLevel.ERROR,
                task_execution_id=te_id,
                task_name=c.task_name,
                worker_id=worker_id,
                attempt=attempt,
                metadata=meta | {"error_type": err_type, "dead_letter": True},
            )
    if retry_at is not None:
        dispatcher.schedule_advance(c.execution_id, max(0.0, (retry_at - utcnow()).total_seconds()))
    return outcome
