from __future__ import annotations

from fastapi import APIRouter, FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.api.errors import install_error_handlers
from app.api.v1 import executions, health, metrics, workers, workflows
from app.core.config import get_settings
from app.core.logging import configure_logging
from app.monitoring.prometheus import register as register_metrics


def create_app() -> FastAPI:
    settings = get_settings()
    configure_logging(settings.log_level)
    register_metrics()
    app = FastAPI(
        title="FLOWFORGE API",
        version="1.0.0",
        description="Enterprise Workflow Automation and Execution Engine",
        openapi_url="/api/v1/openapi.json",
        docs_url="/api/v1/docs",
    )
    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origin_list,
        allow_methods=["GET", "POST", "PUT", "DELETE"],
        allow_headers=["Content-Type"],
    )
    install_error_handlers(app)
    v1 = APIRouter(prefix="/api/v1")
    for module in (health, workflows, executions, workers, metrics):
        v1.include_router(module.router)
    app.include_router(v1)
    app.include_router(metrics.prometheus_router)  # Prometheus scrape endpoint: GET /metrics
    return app


app = create_app()
