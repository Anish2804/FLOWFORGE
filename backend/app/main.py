from __future__ import annotations

import hmac

from fastapi import APIRouter, FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from app.api.errors import install_error_handlers
from app.api.v1 import executions, health, metrics, workers, workflows
from app.core.config import get_settings
from app.core.logging import configure_logging
from app.monitoring.prometheus import register as register_metrics

WRITE_METHODS = frozenset({"POST", "PUT", "PATCH", "DELETE"})


def _is_admin(request: Request, token: str) -> bool:
    supplied = request.headers.get("x-demo-admin-token", "")
    return bool(token) and hmac.compare_digest(supplied.encode(), token.encode())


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

    @app.middleware("http")
    async def read_only_demo(request: Request, call_next):  # type: ignore[no-untyped-def]
        cfg = get_settings()
        if (
            cfg.demo_read_only
            and request.method in WRITE_METHODS
            and request.url.path.startswith("/api/v1/")
            and not _is_admin(request, cfg.demo_admin_token)
        ):
            return JSONResponse(
                status_code=403,
                content={
                    "error": {
                        "code": "read_only_demo",
                        "message": "This is a read-only public demo: browsing works, changes are disabled.",
                        "details": None,
                    }
                },
            )
        return await call_next(request)

    v1 = APIRouter(prefix="/api/v1")
    for module in (health, workflows, executions, workers, metrics):
        v1.include_router(module.router)
    app.include_router(v1)
    app.include_router(metrics.prometheus_router)  # Prometheus scrape endpoint: GET /metrics
    return app


app = create_app()
