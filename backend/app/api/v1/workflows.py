from __future__ import annotations

import uuid

from fastapi import APIRouter, Depends, Query, Response, status
from sqlalchemy.orm import Session

from app.database.session import get_db
from app.models.enums import WorkflowStatus
from app.schemas.common import Page
from app.schemas.workflow import (
    DefinitionReplace,
    DependencyCreate,
    DependencyRead,
    TaskCreate,
    TaskRead,
    TaskUpdate,
    WorkflowCreate,
    WorkflowDefinition,
    WorkflowDetail,
    WorkflowRead,
    WorkflowUpdate,
)
from app.services import validation
from app.services import workflows as svc
from app.services.validation import ValidationResponse

router = APIRouter(tags=["workflows"])


@router.post("/workflows", response_model=WorkflowRead, status_code=status.HTTP_201_CREATED)
def create_workflow(body: WorkflowCreate, db: Session = Depends(get_db)) -> WorkflowRead:
    wf = svc.create_workflow(db, body)
    return svc.to_read(db, [wf])[0]


@router.get("/workflows", response_model=Page[WorkflowRead])
def list_workflows(
    search: str | None = Query(default=None, max_length=200),
    status_filter: WorkflowStatus | None = Query(default=None, alias="status"),
    limit: int = Query(default=20, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    db: Session = Depends(get_db),
) -> Page[WorkflowRead]:
    items, total = svc.list_workflows(db, search=search, status=status_filter, limit=limit, offset=offset)
    return Page(items=items, total=total, limit=limit, offset=offset)


@router.post("/workflows/import", response_model=WorkflowRead, status_code=status.HTTP_201_CREATED)
def import_workflow(body: WorkflowDefinition, db: Session = Depends(get_db)) -> WorkflowRead:
    wf = svc.import_definition(db, body)
    return svc.to_read(db, [wf])[0]


@router.get("/workflows/{workflow_id}", response_model=WorkflowDetail)
def get_workflow(workflow_id: uuid.UUID, db: Session = Depends(get_db)) -> WorkflowDetail:
    return svc.get_workflow_detail(db, workflow_id)


@router.put("/workflows/{workflow_id}", response_model=WorkflowRead)
def update_workflow(workflow_id: uuid.UUID, body: WorkflowUpdate, db: Session = Depends(get_db)) -> WorkflowRead:
    wf = svc.update_workflow(db, workflow_id, body)
    return svc.to_read(db, [wf])[0]


@router.delete("/workflows/{workflow_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_workflow(workflow_id: uuid.UUID, db: Session = Depends(get_db)) -> Response:
    svc.delete_workflow(db, workflow_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/workflows/{workflow_id}/duplicate", response_model=WorkflowRead, status_code=status.HTTP_201_CREATED)
def duplicate_workflow(workflow_id: uuid.UUID, db: Session = Depends(get_db)) -> WorkflowRead:
    wf = svc.duplicate_workflow(db, workflow_id)
    return svc.to_read(db, [wf])[0]


@router.get("/workflows/{workflow_id}/export", response_model=WorkflowDefinition)
def export_workflow(workflow_id: uuid.UUID, db: Session = Depends(get_db)) -> WorkflowDefinition:
    return svc.export_definition(db, workflow_id)


@router.put("/workflows/{workflow_id}/definition", response_model=WorkflowDetail)
def replace_definition(
    workflow_id: uuid.UUID, body: DefinitionReplace, db: Session = Depends(get_db)
) -> WorkflowDetail:
    svc.replace_definition(db, workflow_id, body)
    return svc.get_workflow_detail(db, workflow_id)


@router.post("/workflows/{workflow_id}/validate", response_model=ValidationResponse)
def validate_workflow(workflow_id: uuid.UUID, db: Session = Depends(get_db)) -> ValidationResponse:
    return validation.validate_workflow(db, workflow_id)


# ---- tasks


@router.post("/workflows/{workflow_id}/tasks", response_model=TaskRead, status_code=status.HTTP_201_CREATED)
def create_task(workflow_id: uuid.UUID, body: TaskCreate, db: Session = Depends(get_db)) -> TaskRead:
    return TaskRead.model_validate(svc.create_task(db, workflow_id, body))


@router.get("/workflows/{workflow_id}/tasks", response_model=list[TaskRead])
def list_tasks(workflow_id: uuid.UUID, db: Session = Depends(get_db)) -> list[TaskRead]:
    return [TaskRead.model_validate(t) for t in svc.list_tasks(db, workflow_id)]


@router.put("/tasks/{task_id}", response_model=TaskRead)
def update_task(task_id: uuid.UUID, body: TaskUpdate, db: Session = Depends(get_db)) -> TaskRead:
    return TaskRead.model_validate(svc.update_task(db, task_id, body))


@router.delete("/tasks/{task_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_task(task_id: uuid.UUID, db: Session = Depends(get_db)) -> Response:
    svc.delete_task(db, task_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


# ---- dependencies


@router.post(
    "/workflows/{workflow_id}/dependencies", response_model=DependencyRead, status_code=status.HTTP_201_CREATED
)
def create_dependency(workflow_id: uuid.UUID, body: DependencyCreate, db: Session = Depends(get_db)) -> DependencyRead:
    return DependencyRead.model_validate(svc.create_dependency(db, workflow_id, body))


@router.get("/workflows/{workflow_id}/dependencies", response_model=list[DependencyRead])
def list_dependencies(workflow_id: uuid.UUID, db: Session = Depends(get_db)) -> list[DependencyRead]:
    return [DependencyRead.model_validate(d) for d in svc.list_dependencies(db, workflow_id)]


@router.delete("/dependencies/{dependency_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_dependency(dependency_id: uuid.UUID, db: Session = Depends(get_db)) -> Response:
    svc.delete_dependency(db, dependency_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)
