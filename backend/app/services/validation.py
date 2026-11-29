"""Workflow validation: graph checks (DAG engine) + per-task configuration checks."""

from __future__ import annotations

import uuid
from collections.abc import Sequence

from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.core.errors import NotFoundError, ValidationFailedError
from app.dag.graph import DAG
from app.models import TaskDependency, WorkflowTask
from app.models.enums import EXECUTION_ACTIVE, WorkflowStatus
from app.repositories import workflows as repo
from app.services import workflows as wf_svc


class ValidationResponse(BaseModel):
    workflow_id: uuid.UUID
    version: int
    valid: bool
    errors: list[str] = Field(default_factory=list)
    cycles: list[list[str]] = Field(default_factory=list)
    missing_references: list[str] = Field(default_factory=list)
    self_dependencies: list[str] = Field(default_factory=list)
    duplicate_dependencies: list[list[str]] = Field(default_factory=list)
    task_errors: dict[str, str] = Field(default_factory=dict)
    topological_order: list[str] = Field(default_factory=list)
    levels: list[list[str]] = Field(default_factory=list)


def build_workflow_dag(tasks: Sequence[WorkflowTask], deps: Sequence[TaskDependency]) -> DAG[str]:
    """DAG keyed by task name. Unknown task ids are kept as their id string so they surface as
    missing references."""
    names = {t.id: t.name for t in tasks}
    edges = [
        (names.get(d.depends_on_task_id, str(d.depends_on_task_id)), names.get(d.task_id, str(d.task_id))) for d in deps
    ]
    ordered = sorted(tasks, key=lambda t: (t.created_at, t.name))
    return DAG([t.name for t in ordered], edges)


def evaluate(tasks: Sequence[WorkflowTask], deps: Sequence[TaskDependency]) -> tuple[DAG[str], ValidationResponse]:
    dag = build_workflow_dag(tasks, deps)
    r = dag.validate()
    task_errors: dict[str, str] = {}
    for t in tasks:
        try:
            wf_svc.validate_task_config(t.task_type, t.configuration or {}, t.name)
        except ValidationFailedError as exc:
            task_errors[t.name] = exc.message
    errors = list(r.errors) + [f"Task '{n}': {m}" for n, m in task_errors.items()]
    valid = r.valid and not task_errors
    resp = ValidationResponse(
        workflow_id=tasks[0].workflow_id if tasks else uuid.UUID(int=0),
        version=0,
        valid=valid,
        errors=errors,
        cycles=[list(map(str, c)) for c in r.cycles],
        missing_references=list(map(str, r.missing_references)),
        self_dependencies=list(map(str, r.self_dependencies)),
        duplicate_dependencies=[[str(a), str(b)] for a, b in r.duplicate_edges],
        task_errors=task_errors,
        topological_order=r.topological_order if valid else [],
        levels=dag.levels() if valid else [],
    )
    return dag, resp


def validate_workflow(session: Session, workflow_id: uuid.UUID) -> ValidationResponse:
    wf = repo.get_workflow(session, workflow_id, lock=True)
    if wf is None:
        raise NotFoundError(f"Workflow {workflow_id} not found")
    tasks = repo.list_tasks(session, workflow_id)
    deps = repo.list_dependencies(session, workflow_id)
    _, resp = evaluate(tasks, deps)
    resp.workflow_id = wf.id
    resp.version = wf.version
    # Do not overwrite an execution status (QUEUED/RUNNING) shown for the workflow.
    if wf.status not in EXECUTION_ACTIVE:
        wf.status = WorkflowStatus.VALID if resp.valid else WorkflowStatus.INVALID
    session.commit()
    return resp
