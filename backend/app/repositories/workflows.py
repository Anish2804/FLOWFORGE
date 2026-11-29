"""Data access for workflows, tasks and dependencies. No business rules here."""

from __future__ import annotations

import uuid
from collections.abc import Sequence

from sqlalchemy import Select, and_, exists, func, or_, select
from sqlalchemy.orm import Session

from app.models import TaskDependency, Workflow, WorkflowExecution, WorkflowTask
from app.models.enums import EXECUTION_ACTIVE, WorkflowStatus


def _escape_like(term: str) -> str:
    return term.replace("\\", "\\\\").replace("%", r"\%").replace("_", r"\_")


def get_workflow(session: Session, workflow_id: uuid.UUID, *, lock: bool = False) -> Workflow | None:
    stmt = select(Workflow).where(Workflow.id == workflow_id)
    if lock:
        stmt = stmt.with_for_update()
    return session.scalars(stmt).first()


def list_workflows(
    session: Session,
    *,
    search: str | None,
    status: WorkflowStatus | None,
    limit: int,
    offset: int,
) -> tuple[Sequence[Workflow], int]:
    stmt: Select[tuple[Workflow]] = select(Workflow)
    if search:
        pattern = f"%{_escape_like(search)}%"
        stmt = stmt.where(
            or_(Workflow.name.ilike(pattern, escape="\\"), Workflow.description.ilike(pattern, escape="\\"))
        )
    if status:
        stmt = stmt.where(Workflow.status == status)
    total = session.scalar(select(func.count()).select_from(stmt.subquery())) or 0
    rows = session.scalars(stmt.order_by(Workflow.updated_at.desc(), Workflow.id).limit(limit).offset(offset)).all()
    return rows, total


def task_counts(session: Session, workflow_ids: Sequence[uuid.UUID]) -> dict[uuid.UUID, int]:
    if not workflow_ids:
        return {}
    rows = session.execute(
        select(WorkflowTask.workflow_id, func.count())
        .where(WorkflowTask.workflow_id.in_(workflow_ids))
        .group_by(WorkflowTask.workflow_id)
    ).all()
    return {wid: n for wid, n in rows}


def last_executions(session: Session, workflow_ids: Sequence[uuid.UUID]) -> dict[uuid.UUID, WorkflowExecution]:
    if not workflow_ids:
        return {}
    ranked = (
        select(
            WorkflowExecution.id,
            func.row_number()
            .over(partition_by=WorkflowExecution.workflow_id, order_by=WorkflowExecution.created_at.desc())
            .label("rn"),
        )
        .where(WorkflowExecution.workflow_id.in_(workflow_ids))
        .subquery()
    )
    rows = session.scalars(
        select(WorkflowExecution).join(ranked, and_(ranked.c.id == WorkflowExecution.id, ranked.c.rn == 1))
    ).all()
    return {r.workflow_id: r for r in rows}


def has_active_execution(session: Session, workflow_id: uuid.UUID) -> bool:
    return bool(
        session.scalar(
            select(
                exists().where(
                    WorkflowExecution.workflow_id == workflow_id,
                    WorkflowExecution.status.in_(EXECUTION_ACTIVE),
                )
            )
        )
    )


def list_tasks(session: Session, workflow_id: uuid.UUID) -> Sequence[WorkflowTask]:
    return session.scalars(
        select(WorkflowTask)
        .where(WorkflowTask.workflow_id == workflow_id)
        .order_by(WorkflowTask.created_at, WorkflowTask.name)
    ).all()


def get_task(session: Session, task_id: uuid.UUID) -> WorkflowTask | None:
    return session.get(WorkflowTask, task_id)


def find_task_by_name(session: Session, workflow_id: uuid.UUID, name: str) -> WorkflowTask | None:
    return session.scalars(
        select(WorkflowTask).where(WorkflowTask.workflow_id == workflow_id, WorkflowTask.name == name)
    ).first()


def list_dependencies(session: Session, workflow_id: uuid.UUID) -> Sequence[TaskDependency]:
    return session.scalars(
        select(TaskDependency).where(TaskDependency.workflow_id == workflow_id).order_by(TaskDependency.created_at)
    ).all()


def get_dependency(session: Session, dependency_id: uuid.UUID) -> TaskDependency | None:
    return session.get(TaskDependency, dependency_id)


def dependency_exists(session: Session, workflow_id: uuid.UUID, task_id: uuid.UUID, depends_on: uuid.UUID) -> bool:
    return bool(
        session.scalar(
            select(
                exists().where(
                    TaskDependency.workflow_id == workflow_id,
                    TaskDependency.task_id == task_id,
                    TaskDependency.depends_on_task_id == depends_on,
                )
            )
        )
    )
