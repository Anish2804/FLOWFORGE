"""Celery application and the production dispatcher.

Worker settings chosen for correctness and even distribution:
- task_acks_late + task_reject_on_worker_lost: a message is acknowledged only after the task
  function returns; if the worker process dies the message is requeued. A redelivered message for an
  attempt that is already RUNNING is ignored by the guarded claim, and the lease sweeper recovers it.
- worker_prefetch_multiplier=1: a worker reserves only the task it is about to run, so idle workers
  get the next message instead of a busy worker hoarding it.
"""

from __future__ import annotations

import uuid

from celery import Celery

from app.core.config import get_settings

settings = get_settings()

celery_app = Celery("flowforge", broker=settings.celery_broker_url, include=["app.workers.tasks"])
celery_app.conf.update(
    task_default_queue=settings.celery_queue,
    task_serializer="json",
    accept_content=["json"],
    task_ignore_result=True,
    task_acks_late=True,
    task_reject_on_worker_lost=True,
    worker_prefetch_multiplier=1,
    worker_send_task_events=False,
    broker_connection_retry_on_startup=True,
    broker_transport_options={"visibility_timeout": 3600},
    worker_hijack_root_logger=False,
)

RUN_TASK = "flowforge.run_task"
ADVANCE = "flowforge.advance"


class CeleryDispatcher:
    def publish(self, task_execution_id: uuid.UUID, attempt_number: int, time_limit_seconds: int) -> None:
        celery_app.send_task(
            RUN_TASK,
            args=[str(task_execution_id), attempt_number],
            time_limit=time_limit_seconds,
        )

    def schedule_advance(self, execution_id: uuid.UUID, delay_seconds: float) -> None:
        celery_app.send_task(ADVANCE, args=[str(execution_id)], countdown=max(0.0, delay_seconds))


_dispatcher = CeleryDispatcher()


def get_dispatcher() -> CeleryDispatcher:
    return _dispatcher
