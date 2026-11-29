from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from app.database.session import get_db
from app.services import workers as svc
from app.tasks.registry import describe

router = APIRouter(tags=["workers"])


@router.get("/workers", response_model=list[svc.WorkerRead])
def list_workers(include_stopped: bool = True, db: Session = Depends(get_db)) -> list[svc.WorkerRead]:
    return svc.list_workers(db, include_stopped=include_stopped)


@router.get("/workers/{worker_id}", response_model=svc.WorkerDetail)
def get_worker(worker_id: str, db: Session = Depends(get_db)) -> svc.WorkerDetail:
    return svc.get_worker(db, worker_id)


@router.get("/task-types", tags=["tasks"])
def task_types() -> list[dict[str, Any]]:
    """Catalog of registered task handlers with their input/output JSON schemas."""
    return describe()
