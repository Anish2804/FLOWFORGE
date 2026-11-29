"""Scheduler / recovery process: runs the sweeper loop.

    python -m app.workers.scheduler

Safe to run more than one instance (guarded updates + SKIP LOCKED), but one is enough.
"""

from __future__ import annotations

import signal
import threading

from app.core.config import get_settings
from app.core.logging import configure_logging, get_logger
from app.engine.recovery import sweep
from app.workers.celery_app import get_dispatcher

log = get_logger("flowforge.scheduler")


def run_forever(stop: threading.Event) -> None:
    settings = get_settings()
    dispatcher = get_dispatcher()
    log.info("scheduler_started", extra={"interval_s": settings.sweep_interval_seconds})
    while not stop.is_set():
        try:
            report = sweep(dispatcher)
            if report.leases_recovered or report.republished or report.workers_offline:
                log.warning(
                    "sweep_actions",
                    extra={
                        "leases_recovered": len(report.leases_recovered),
                        "republished": len(report.republished),
                        "workers_offline": report.workers_offline,
                    },
                )
        except Exception:
            log.exception("sweep_failed")
        stop.wait(settings.sweep_interval_seconds)
    log.info("scheduler_stopped")


def main() -> None:
    configure_logging(get_settings().log_level)
    stop = threading.Event()
    for sig in (signal.SIGINT, signal.SIGTERM):
        signal.signal(sig, lambda *_: stop.set())
    run_forever(stop)


if __name__ == "__main__":
    main()
