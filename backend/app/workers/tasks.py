"""Celery task entrypoints and worker lifecycle hooks."""

from __future__ import annotations

import os
import socket
import threading
import uuid

from celery.signals import worker_process_init, worker_process_shutdown, worker_shutting_down
from sqlalchemy.dialects.postgresql import insert as pg_insert

from app.core.config import get_settings
from app.core.logging import configure_logging, get_logger
from app.database.session import get_engine, session_scope
from app.engine import runner
from app.engine.orchestrator import advance
from app.models import Worker
from app.models.base import utcnow
from app.models.enums import WorkerStatus
from app.workers.celery_app import ADVANCE, RUN_TASK, celery_app, get_dispatcher

log = get_logger("flowforge.worker")

_heartbeat_stop = threading.Event()


def worker_identity() -> str:
    """Unique per process: launcher sets FLOWFORGE_WORKER_ID; containers fall back to hostname."""
    return os.environ.get("FLOWFORGE_WORKER_ID") or f"worker@{socket.gethostname()}"


def _upsert_worker(status: WorkerStatus) -> None:
    now = utcnow()
    values = dict(
        id=worker_identity(),
        hostname=socket.gethostname(),
        pid=os.getpid(),
        status=status,
        concurrency=1,
        started_at=now,
        last_heartbeat=now,
    )
    stmt = pg_insert(Worker).values(**values)
    update = {"pid": os.getpid(), "status": status, "last_heartbeat": now, "hostname": socket.gethostname()}
    if status is WorkerStatus.ONLINE:
        update["active_tasks"] = 0
    with session_scope() as s:
        s.execute(stmt.on_conflict_do_update(index_elements=["id"], set_=update))


def _heartbeat_loop(stop: threading.Event) -> None:
    interval = get_settings().heartbeat_seconds
    while not stop.wait(interval):
        try:
            _upsert_worker(WorkerStatus.ONLINE)
        except Exception:
            log.exception("worker_heartbeat_failed")


@worker_process_init.connect
def _on_process_init(**_: object) -> None:
    """Runs in the process that executes tasks (prefork child)."""
    configure_logging(get_settings().log_level)
    get_engine().dispose(close=False)  # never share pooled connections across fork
    runner.IN_WORKER_PROCESS = True
    _upsert_worker(WorkerStatus.ONLINE)
    threading.Thread(target=_heartbeat_loop, args=(_heartbeat_stop,), daemon=True, name="worker-heartbeat").start()
    log.info("worker_online", extra={"worker_id": worker_identity(), "pid": os.getpid()})


@worker_process_shutdown.connect
def _on_process_shutdown(**_: object) -> None:
    _heartbeat_stop.set()
    try:
        _upsert_worker(WorkerStatus.STOPPED)
    except Exception:
        log.exception("worker_stop_record_failed")


@worker_shutting_down.connect
def _on_shutting_down(**_: object) -> None:
    # Warm shutdown: Celery stops consuming and lets the current task finish (graceful).
    log.info("worker_shutting_down", extra={"worker_id": worker_identity()})


@celery_app.task(name=RUN_TASK, acks_late=True)
def run_task(task_execution_id: str, attempt_number: int) -> str:
    outcome = runner.execute_task(
        uuid.UUID(task_execution_id),
        int(attempt_number),
        worker_id=worker_identity(),
        dispatcher=get_dispatcher(),
    )
    return outcome.value


@celery_app.task(name=ADVANCE)
def advance_execution(execution_id: str) -> None:
    advance(uuid.UUID(execution_id), get_dispatcher())
