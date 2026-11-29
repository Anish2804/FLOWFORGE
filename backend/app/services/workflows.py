"""Workflow management business logic.

Rules:
- Structural edits (tasks, dependencies, definition replace, delete) lock the workflow row and are
  refused with 409 while an execution of the workflow is QUEUED or RUNNING. Execution start takes
  the same lock, so edit and execute cannot interleave.
- Every structural edit bumps `workflows.version` and resets status to DRAFT (must re-validate).
"""

from __future__ import annotations

import uuid
from typing import Any

from sqlalchemy import delete
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.errors import ConflictError, NotFoundError, ValidationFailedError
from app.models import TaskDependency, Workflow, WorkflowTask
from app.models.enums import TaskType, WorkflowStatus
from app.repositories import workflows as repo
from app.schemas.workflow import (
    DefinitionReplace,
    DefinitionTask,
    DependencyCreate,
    LastExecution,
    TaskCreate,
    TaskUpdate,
    WorkflowCreate,
    WorkflowDefinition,
    WorkflowDetail,
    WorkflowRead,
    WorkflowUpdate,
)


def validate_task_config(task_type: TaskType, configuration: dict[str, Any], task_name: str) -> dict[str, Any]:
    """Validate a task configuration against its registered handler's input schema."""
    from app.tasks.registry import validate_config  # local import: tasks layer depends on services

    try:
        return validate_config(task_type, configuration)
    except ValidationFailedError as exc:
        raise ValidationFailedError(
            f"Invalid configuration for task '{task_name}': {exc.message}", details=exc.details
        ) from exc


# ---------------------------------------------------------------- helpers


def _require_workflow(session: Session, workflow_id: uuid.UUID, *, lock: bool = False) -> Workflow:
    wf = repo.get_workflow(session, workflow_id, lock=lock)
    if wf is None:
        raise NotFoundError(f"Workflow {workflow_id} not found")
    return wf


def _lock_for_structural_edit(session: Session, workflow_id: uuid.UUID) -> Workflow:
    wf = _require_workflow(session, workflow_id, lock=True)
    if repo.has_active_execution(session, workflow_id):
        raise ConflictError("Workflow has an active execution; its configuration cannot be modified until it finishes")
    return wf


def _bump(wf: Workflow) -> None:
    wf.version += 1
    wf.status = WorkflowStatus.DRAFT


def _commit(session: Session, conflict_message: str) -> None:
    try:
        session.commit()
    except IntegrityError as exc:
        session.rollback()
        raise ConflictError(conflict_message) from exc


def to_read(session: Session, workflows: list[Workflow]) -> list[WorkflowRead]:
    ids = [w.id for w in workflows]
    counts = repo.task_counts(session, ids)
    lasts = repo.last_executions(session, ids)
    out: list[WorkflowRead] = []
    for w in workflows:
        item = WorkflowRead.model_validate(w)
        item.task_count = counts.get(w.id, 0)
        last = lasts.get(w.id)
        if last is not None:
            item.last_execution = LastExecution(id=last.id, status=last.status, created_at=last.created_at)
        out.append(item)
    return out


# ---------------------------------------------------------------- workflows


def create_workflow(session: Session, data: WorkflowCreate) -> Workflow:
    wf = Workflow(name=data.name, description=data.description)
    session.add(wf)
    session.commit()
    return wf


def list_workflows(
    session: Session, *, search: str | None, status: WorkflowStatus | None, limit: int, offset: int
) -> tuple[list[WorkflowRead], int]:
    rows, total = repo.list_workflows(session, search=search, status=status, limit=limit, offset=offset)
    return to_read(session, list(rows)), total


def get_workflow_detail(session: Session, workflow_id: uuid.UUID) -> WorkflowDetail:
    wf = _require_workflow(session, workflow_id)
    base = to_read(session, [wf])[0]
    return WorkflowDetail(
        **base.model_dump(),
        tasks=list(repo.list_tasks(session, workflow_id)),
        dependencies=list(repo.list_dependencies(session, workflow_id)),
    )


def update_workflow(session: Session, workflow_id: uuid.UUID, data: WorkflowUpdate) -> Workflow:
    """Name/description edits are metadata only and do not affect running executions."""
    wf = _require_workflow(session, workflow_id, lock=True)
    if data.name is not None:
        if not data.name.strip():
            raise ValidationFailedError("name must not be blank")
        wf.name = data.name.strip()
    if data.description is not None:
        wf.description = data.description
    session.commit()
    return wf


def delete_workflow(session: Session, workflow_id: uuid.UUID) -> None:
    wf = _lock_for_structural_edit(session, workflow_id)
    session.delete(wf)
    session.commit()


def duplicate_workflow(session: Session, workflow_id: uuid.UUID) -> Workflow:
    definition = export_definition(session, workflow_id)
    definition.name = f"Copy of {definition.name}"[:200]
    return import_definition(session, definition)


# ---------------------------------------------------------------- tasks


def create_task(session: Session, workflow_id: uuid.UUID, data: TaskCreate) -> WorkflowTask:
    wf = _lock_for_structural_edit(session, workflow_id)
    config = validate_task_config(data.task_type, data.configuration, data.name)
    task = WorkflowTask(workflow_id=wf.id, **data.model_dump(exclude={"configuration"}), configuration=config)
    session.add(task)
    _bump(wf)
    _commit(session, f"A task named '{data.name}' already exists in this workflow")
    return task


def _require_task(session: Session, task_id: uuid.UUID) -> WorkflowTask:
    task = repo.get_task(session, task_id)
    if task is None:
        raise NotFoundError(f"Task {task_id} not found")
    return task


def update_task(session: Session, task_id: uuid.UUID, data: TaskUpdate) -> WorkflowTask:
    task = _require_task(session, task_id)
    wf = _lock_for_structural_edit(session, task.workflow_id)
    changes = data.model_dump(exclude_unset=True)
    for field in ("name", "task_type", "timeout_seconds", "max_retries"):
        if changes.get(field) is None:
            changes.pop(field, None)
    layout_only = set(changes) <= {"position_x", "position_y"}
    for key, value in changes.items():
        if value is not None:
            setattr(task, key, value)
    if "configuration" in changes or "task_type" in changes:
        task.configuration = validate_task_config(task.task_type, task.configuration or {}, task.name)
    if not layout_only:
        _bump(wf)
    _commit(session, f"A task named '{task.name}' already exists in this workflow")
    return task


def delete_task(session: Session, task_id: uuid.UUID) -> None:
    task = _require_task(session, task_id)
    wf = _lock_for_structural_edit(session, task.workflow_id)
    session.delete(task)  # dependencies referencing it cascade in the database
    _bump(wf)
    session.commit()


def list_tasks(session: Session, workflow_id: uuid.UUID) -> list[WorkflowTask]:
    _require_workflow(session, workflow_id)
    return list(repo.list_tasks(session, workflow_id))


# ---------------------------------------------------------------- dependencies


def create_dependency(session: Session, workflow_id: uuid.UUID, data: DependencyCreate) -> TaskDependency:
    wf = _lock_for_structural_edit(session, workflow_id)
    if data.task_id == data.depends_on_task_id:
        raise ValidationFailedError("A task cannot depend on itself", details={"task_id": str(data.task_id)})
    missing = [
        str(tid)
        for tid in (data.task_id, data.depends_on_task_id)
        if (t := repo.get_task(session, tid)) is None or t.workflow_id != workflow_id
    ]
    if missing:
        raise ValidationFailedError(
            "Dependency references tasks that do not belong to this workflow", details={"missing_task_ids": missing}
        )
    if repo.dependency_exists(session, workflow_id, data.task_id, data.depends_on_task_id):
        raise ConflictError("This dependency already exists")
    dep = TaskDependency(workflow_id=workflow_id, task_id=data.task_id, depends_on_task_id=data.depends_on_task_id)
    session.add(dep)
    _bump(wf)
    _commit(session, "This dependency already exists")
    return dep


def list_dependencies(session: Session, workflow_id: uuid.UUID) -> list[TaskDependency]:
    _require_workflow(session, workflow_id)
    return list(repo.list_dependencies(session, workflow_id))


def delete_dependency(session: Session, dependency_id: uuid.UUID) -> None:
    dep = repo.get_dependency(session, dependency_id)
    if dep is None:
        raise NotFoundError(f"Dependency {dependency_id} not found")
    wf = _lock_for_structural_edit(session, dep.workflow_id)
    session.delete(dep)
    _bump(wf)
    session.commit()


# ---------------------------------------------------------------- definitions (import/export/save)


def export_definition(session: Session, workflow_id: uuid.UUID) -> WorkflowDefinition:
    wf = _require_workflow(session, workflow_id)
    tasks = repo.list_tasks(session, workflow_id)
    names = {t.id: t.name for t in tasks}
    return WorkflowDefinition(
        name=wf.name,
        description=wf.description,
        tasks=[
            DefinitionTask(
                name=t.name,
                task_type=t.task_type,
                configuration=t.configuration,
                timeout_seconds=t.timeout_seconds,
                max_retries=t.max_retries,
                position_x=t.position_x,
                position_y=t.position_y,
            )
            for t in tasks
        ],
        dependencies=[
            {"task": names[d.task_id], "depends_on": names[d.depends_on_task_id]}
            for d in repo.list_dependencies(session, workflow_id)
        ],
    )


def _check_definition(tasks: list[DefinitionTask], edges: list[Any]) -> None:
    """Reference-level checks that the database cannot store. Cycles are allowed in a draft and are
    reported by validation instead."""
    names = [t.name for t in tasks]
    dupes = sorted({n for n in names if names.count(n) > 1})
    known = set(names)
    missing = sorted({n for e in edges for n in (e.task, e.depends_on) if n not in known})
    self_deps = sorted({e.task for e in edges if e.task == e.depends_on})
    pairs = [(e.task, e.depends_on) for e in edges]
    dup_edges = sorted({f"{a}<-{b}" for a, b in pairs if pairs.count((a, b)) > 1})
    errors: dict[str, list[str]] = {}
    if dupes:
        errors["duplicate_task_names"] = dupes
    if missing:
        errors["missing_task_references"] = missing
    if self_deps:
        errors["self_dependencies"] = self_deps
    if dup_edges:
        errors["duplicate_dependencies"] = dup_edges
    if errors:
        raise ValidationFailedError("Workflow definition is invalid", details=errors)


def _write_graph(session: Session, wf: Workflow, tasks: list[DefinitionTask], edges: list[Any]) -> None:
    existing = {t.name: t for t in repo.list_tasks(session, wf.id)}
    session.execute(delete(TaskDependency).where(TaskDependency.workflow_id == wf.id))
    keep = {t.name for t in tasks}
    for name, task in existing.items():
        if name not in keep:
            session.delete(task)
    session.flush()
    by_name: dict[str, WorkflowTask] = {}
    for t in tasks:
        config = validate_task_config(t.task_type, t.configuration, t.name)
        values = t.model_dump(exclude={"configuration"})
        current = existing.get(t.name)
        if current is None:
            current = WorkflowTask(workflow_id=wf.id, **values, configuration=config)
            session.add(current)
        else:
            for key, value in values.items():
                setattr(current, key, value)
            current.configuration = config
        by_name[t.name] = current
    session.flush()
    session.add_all(
        TaskDependency(workflow_id=wf.id, task_id=by_name[e.task].id, depends_on_task_id=by_name[e.depends_on].id)
        for e in edges
    )


def import_definition(session: Session, definition: WorkflowDefinition) -> Workflow:
    _check_definition(definition.tasks, definition.dependencies)
    wf = Workflow(name=definition.name, description=definition.description)
    session.add(wf)
    session.flush()
    _write_graph(session, wf, definition.tasks, definition.dependencies)
    _commit(session, "Workflow definition conflicts with existing data")
    return wf


def replace_definition(session: Session, workflow_id: uuid.UUID, body: DefinitionReplace) -> Workflow:
    wf = _lock_for_structural_edit(session, workflow_id)
    _check_definition(body.tasks, body.dependencies)
    _write_graph(session, wf, body.tasks, body.dependencies)
    _bump(wf)
    _commit(session, "Workflow definition conflicts with existing data")
    return wf
