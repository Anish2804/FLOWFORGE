from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, Query
from fastapi.responses import Response
from prometheus_client import CONTENT_TYPE_LATEST, generate_latest
from sqlalchemy.orm import Session

from app.database.session import get_db
from app.services import metrics as svc

router = APIRouter(tags=["metrics"])
prometheus_router = APIRouter(tags=["metrics"])


@router.get("/metrics/summary")
def metrics_summary(hours: int = Query(default=24, ge=1, le=168), db: Session = Depends(get_db)) -> dict[str, Any]:
    return svc.summary(db, hours=hours)


@router.get("/metrics/benchmarks")
def metrics_benchmarks(
    kind: str | None = Query(default=None, max_length=50),
    limit: int = Query(default=100, ge=1, le=500),
    db: Session = Depends(get_db),
) -> list[dict[str, Any]]:
    return svc.benchmarks(db, kind=kind, limit=limit)


@router.get("/metrics/coverage")
def metrics_coverage() -> dict[str, Any]:
    """Backend test coverage from the recorded coverage.py JSON report (read-only evidence)."""
    return svc.coverage_report()


@prometheus_router.get("/metrics", include_in_schema=False)
def prometheus_metrics() -> Response:
    return Response(generate_latest(), media_type=CONTENT_TYPE_LATEST)
