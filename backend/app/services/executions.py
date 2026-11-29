"""Execution lifecycle API-side logic: start (snapshot + task rows), read, cancel."""

from __future__ import annotations

import uuid
from collections import Counter
from collections.abc import Sequence

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.errors import ConflictError, NotFoundError, ValidationFailedError
from app.engine import events
from app.engine.dispatch import Dispatcher
from app.engine.orchestrator import advance
from app.models import ExecutionLog, TaskAttempt, TaskExecution, Workflow, WorkflowExecution, WorkflowVersion
from app.models.enums import EXECUTION_TERMINAL, TASK_TERMINAL, ExecutionMode, ExecutionStatus, WorkflowStatus
from app.repositories import workflows as wf_repo
from app.schemas.execution import AttemptRead, ExecuteRequest, ExecutionRead, LogRead, TaskExecutionRead
from app.services import validation
from app.services.workflows import export_definition


def start_execution(
    session: Session, workflow_id: uuid.UUID, req: ExecuteRequest, dispatcher: Dispatcher
) -> WorkflowExecution:
    wf = wf_repo.get_workflow(session, workflow_id, lock=True)  # serialises with structural edits
    if wf is None:
        raise NotFoundError(f"Workflow {workflow_id} not found")
    tasks = wf_repo.list_tasks(session, workflow_id)
    deps = wf_repo.list_dependencies(session, workflow_id)
    dag, report = validation.evaluate(tasks, deps)
    if not report.valid:
        wf.status = WorkflowStatus.INVALID
        session.commit()
        raise ValidationFailedError(
            "Workflow is not valid and cannot be executed",
            details=report.model_dump(
                include={
                    "errors",
                    "cycles",
                    "missing_references",
                    "self_dependencies",
                    "duplicate_dependencies",
                    "task_errors",
                }
            ),
        )

    # Immutable snapshot of this version (created once per version).
    snapshot = session.scalars(
        select(WorkflowVersion).where(WorkflowVersion.workflow_id == wf.id, WorkflowVersion.version == wf.version)
    ).first()
    if snapshot is None:
        session.add(
            WorkflowVersion(
                workflow_id=wf.id,
                version=wf.version,
                definition=export_definition(session, wf.id).model_dump(mode="json"),
            )
        )

    limit = req.concurrency_limit or get_settings().default_concurrency_limit
    ex = WorkflowExecution(
        workflow_id=wf.id,
        workflow_version=wf.version,
        execution_mode=req.mode,
        status=ExecutionStatus.QUEUED,
        concurrency_limit=1 if req.mode is ExecutionMode.SEQUENTIAL else limit,
        total_tasks=len(tasks),
    )
    session.add(ex)
    session.flush()

    order = {name: i for i, name in enumerate(report.topological_order)}
    te_ids = {t.name: uuid.uuid4() for t in tasks}
    session.add_all(
        TaskExecution(
            id=te_ids[t.name],
            workflow_execution_id=ex.id,
            workflow_task_id=t.id,
            task_name=t.name,
            task_type=t.task_type,
            configuration=t.configuration,
            topo_index=order[t.name],
            upstream_ids=[te_ids[p] for p in dag.predecessors[t.name]],
            timeout_seconds=t.timeout_seconds,
            max_retries=t.max_retries,
        )
        for t in tasks
    )
    wf.status = WorkflowStatus.QUEUED
    events.record(
        session,
        ex.id,
        "workflow_accepted",
        f"Execution accepted for '{wf.name}' v{wf.version} ({req.mode.value}, {len(tasks)} tasks)",
        metadata={"mode": req.mode.value, "concurrency_limit": ex.concurrency_limit},
    )
    events.record(
        session,
        ex.id,
        "workflow_validated",
        "DAG validated",
        metadata={"levels": len(report.levels), "max_width": max(map(len, report.levels))},
    )
    session.commit()
    advance(ex.id, dispatcher)
    session.refresh(ex)
    return ex


def _require(session: Session, execution_id: uuid.UUID) -> WorkflowExecution:
    ex = session.get(WorkflowExecution, execution_id)
    if ex is None:
        raise NotFoundError(f"Execution {execution_id} not found")
    return ex


def to_read(session: Session, executions: Sequence[WorkflowExecution]) -> list[ExecutionRead]:
    ids = [e.id for e in executions]
    counts: dict[uuid.UUID, Counter[str]] = {i: Counter() for i in ids}
    if ids:
        for ex_id, st, n in session.execute(
            select(TaskExecution.workflow_execution_id, TaskExecution.status, func.count())
            .where(TaskExecution.workflow_execution_id.in_(ids))
            .group_by(TaskExecution.workflow_execution_id, TaskExecution.status)
        ).all():
            counts[ex_id][st.value] = n
    names = (
        dict(
            session.execute(
                select(Workflow.id, Workflow.name).where(Workflow.id.in_({e.workflow_id for e in executions}))
            ).all()
        )
        if executions
        else {}
    )
    out = []
    for e in executions:
        c = counts[e.id]
        done = sum(n for st, n in c.items() if st in {s.value for s in TASK_TERMINAL})
        item = ExecutionRead.model_validate(e)
        item.workflow_name = names.get(e.workflow_id)
        item.task_status_counts = dict(c)
        item.progress_percent = round(100.0 * done / e.total_tasks, 1) if e.total_tasks else 100.0
        out.append(item)
    return out


def get_execution(session: Session, execution_id: uuid.UUID) -> ExecutionRead:
    return to_read(session, [_require(session, execution_id)])[0]


def list_executions(
    session: Session, *, workflow_id: uuid.UUID | None, status: ExecutionStatus | None, limit: int, offset: int
) -> tuple[list[ExecutionRead], int]:
    stmt = select(WorkflowExecution)
    if workflow_id:
        stmt = stmt.where(WorkflowExecution.workflow_id == workflow_id)
    if status:
        stmt = stmt.where(WorkflowExecution.status == status)
    total = session.scalar(select(func.count()).select_from(stmt.subquery())) or 0
    rows = session.scalars(stmt.order_by(WorkflowExecution.created_at.desc()).limit(limit).offset(offset)).all()
    return to_read(session, rows), total


def list_task_executions(session: Session, execution_id: uuid.UUID) -> list[TaskExecutionRead]:
    _require(session, execution_id)
    tasks = session.scalars(
        select(TaskExecution)
        .where(TaskExecution.workflow_execution_id == execution_id)
        .order_by(TaskExecution.topo_index)
    ).all()
    attempts: dict[uuid.UUID, list[TaskAttempt]] = {}
    for a in session.scalars(
        select(TaskAttempt)
        .where(TaskAttempt.workflow_execution_id == execution_id)
        .order_by(TaskAttempt.attempt_number)
    ).all():
        attempts.setdefault(a.task_execution_id, []).append(a)
    out = []
    for t in tasks:
        item = TaskExecutionRead.model_validate(t)
        item.attempts = [AttemptRead.model_validate(a) for a in attempts.get(t.id, [])]
        item.retry_count = max(0, t.attempt_number - 1)
        out.append(item)
    return out


def list_logs(
    session: Session,
    execution_id: uuid.UUID,
    *,
    limit: int,
    offset: int,
    level: str | None = None,
    task_execution_id: uuid.UUID | None = None,
) -> tuple[list[LogRead], int]:
    _require(session, execution_id)
    stmt = select(ExecutionLog).where(ExecutionLog.workflow_execution_id == execution_id)
    if level:
        stmt = stmt.where(ExecutionLog.level == level)
    if task_execution_id:
        stmt = stmt.where(ExecutionLog.task_execution_id == task_execution_id)
    total = session.scalar(select(func.count()).select_from(stmt.subquery())) or 0
    rows = session.scalars(stmt.order_by(ExecutionLog.created_at, ExecutionLog.id).limit(limit).offset(offset)).all()
    return [LogRead.model_validate(r) for r in rows], total


def cancel_execution(session: Session, execution_id: uuid.UUID, dispatcher: Dispatcher) -> ExecutionRead:
    """Coordinated cancellation: tasks not yet running are cancelled immediately; running tasks are
    signalled through their heartbeat and stop cooperatively (an in-progress external call may
    still complete)."""
    ex = session.scalars(
        select(WorkflowExecution).where(WorkflowExecution.id == execution_id).with_for_update()
    ).first()
    if ex is None:
        raise NotFoundError(f"Execution {execution_id} not found")
    if ex.status in EXECUTION_TERMINAL:
        raise ConflictError(f"Execution is already {ex.status.value}")
    if not ex.cancel_requested:
        ex.cancel_requested = True
        events.record(session, ex.id, "cancel_requested", "Cancellation requested")
    session.commit()
    advance(ex.id, dispatcher)
    session.expire_all()
    return get_execution(session, execution_id)
