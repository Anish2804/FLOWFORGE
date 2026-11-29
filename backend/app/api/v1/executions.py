from __future__ import annotations

import uuid

from fastapi import APIRouter, Depends, Query, status
from sqlalchemy.orm import Session

from app.database.session import get_db
from app.engine.dispatch import Dispatcher
from app.models.enums import ExecutionStatus, LogLevel
from app.schemas.common import Page
from app.schemas.execution import ExecuteRequest, ExecutionRead, LogRead, TaskExecutionRead
from app.services import executions as svc
from app.workers.celery_app import get_dispatcher

router = APIRouter(tags=["executions"])


@router.post("/workflows/{workflow_id}/execute", response_model=ExecutionRead, status_code=status.HTTP_202_ACCEPTED)
def execute_workflow(
    workflow_id: uuid.UUID,
    body: ExecuteRequest | None = None,
    db: Session = Depends(get_db),
    dispatcher: Dispatcher = Depends(get_dispatcher),
) -> ExecutionRead:
    ex = svc.start_execution(db, workflow_id, body or ExecuteRequest(), dispatcher)
    return svc.get_execution(db, ex.id)


@router.get("/executions", response_model=Page[ExecutionRead])
def list_executions(
    workflow_id: uuid.UUID | None = None,
    status_filter: ExecutionStatus | None = Query(default=None, alias="status"),
    limit: int = Query(default=20, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    db: Session = Depends(get_db),
) -> Page[ExecutionRead]:
    items, total = svc.list_executions(db, workflow_id=workflow_id, status=status_filter, limit=limit, offset=offset)
    return Page(items=items, total=total, limit=limit, offset=offset)


@router.get("/executions/{execution_id}", response_model=ExecutionRead)
def get_execution(execution_id: uuid.UUID, db: Session = Depends(get_db)) -> ExecutionRead:
    return svc.get_execution(db, execution_id)


@router.get("/executions/{execution_id}/tasks", response_model=list[TaskExecutionRead])
def get_execution_tasks(execution_id: uuid.UUID, db: Session = Depends(get_db)) -> list[TaskExecutionRead]:
    return svc.list_task_executions(db, execution_id)


@router.get("/executions/{execution_id}/logs", response_model=Page[LogRead])
def get_execution_logs(
    execution_id: uuid.UUID,
    level: LogLevel | None = None,
    task_execution_id: uuid.UUID | None = None,
    limit: int = Query(default=200, ge=1, le=1000),
    offset: int = Query(default=0, ge=0),
    db: Session = Depends(get_db),
) -> Page[LogRead]:
    items, total = svc.list_logs(
        db,
        execution_id,
        limit=limit,
        offset=offset,
        level=level.value if level else None,
        task_execution_id=task_execution_id,
    )
    return Page(items=items, total=total, limit=limit, offset=offset)


@router.post("/executions/{execution_id}/cancel", response_model=ExecutionRead)
def cancel_execution(
    execution_id: uuid.UUID, db: Session = Depends(get_db), dispatcher: Dispatcher = Depends(get_dispatcher)
) -> ExecutionRead:
    return svc.cancel_execution(db, execution_id, dispatcher)
