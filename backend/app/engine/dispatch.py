"""Dispatcher abstraction: how a queued task attempt reaches a worker.

Production uses Celery over Redis (app.workers.celery_app.CeleryDispatcher). Tests can use
ThreadDispatcher (real concurrency, in process) or RecordingDispatcher (manual stepping).
"""

from __future__ import annotations

import threading
import uuid
from collections import deque
from concurrent.futures import Future, ThreadPoolExecutor
from dataclasses import dataclass, field
from typing import Protocol


class Dispatcher(Protocol):
    def publish(self, task_execution_id: uuid.UUID, attempt_number: int, time_limit_seconds: int) -> None: ...

    def schedule_advance(self, execution_id: uuid.UUID, delay_seconds: float) -> None: ...


@dataclass
class RecordingDispatcher:
    """Collects published messages; a test drives execution by calling ``drain``."""

    published: deque[tuple[uuid.UUID, int]] = field(default_factory=deque)
    history: list[tuple[uuid.UUID, int]] = field(default_factory=list)
    advances: list[tuple[uuid.UUID, float]] = field(default_factory=list)
    fail_publish: bool = False

    def publish(self, task_execution_id: uuid.UUID, attempt_number: int, time_limit_seconds: int) -> None:
        if self.fail_publish:
            raise ConnectionError("broker unavailable (simulated)")
        self.published.append((task_execution_id, attempt_number))
        self.history.append((task_execution_id, attempt_number))

    def schedule_advance(self, execution_id: uuid.UUID, delay_seconds: float) -> None:
        self.advances.append((execution_id, delay_seconds))


class ThreadDispatcher:
    """Runs each published attempt on a thread pool, emulating N single-slot workers in-process."""

    def __init__(self, workers: int = 4) -> None:
        self._pool = ThreadPoolExecutor(max_workers=workers, thread_name_prefix="ff-worker")
        self._lock = threading.Lock()
        self._futures: list[Future[object]] = []
        self.published: list[tuple[uuid.UUID, int]] = []
        self.worker_ids = [f"thread-worker-{i + 1}" for i in range(workers)]
        self._local = threading.local()
        self._counter = 0

    def _worker_id(self) -> str:
        if not hasattr(self._local, "wid"):
            with self._lock:
                self._local.wid = self.worker_ids[self._counter % len(self.worker_ids)]
                self._counter += 1
        return self._local.wid  # type: ignore[no-any-return]

    def _run(self, te_id: uuid.UUID, attempt: int) -> object:
        from app.engine.runner import execute_task

        return execute_task(te_id, attempt, worker_id=self._worker_id(), dispatcher=self)

    def publish(self, task_execution_id: uuid.UUID, attempt_number: int, time_limit_seconds: int) -> None:
        with self._lock:
            self.published.append((task_execution_id, attempt_number))
            self._futures.append(self._pool.submit(self._run, task_execution_id, attempt_number))

    def schedule_advance(self, execution_id: uuid.UUID, delay_seconds: float) -> None:
        from app.engine.orchestrator import advance

        timer = threading.Timer(delay_seconds, advance, args=(execution_id, self))
        timer.daemon = True
        timer.start()

    def raise_errors(self) -> None:
        with self._lock:
            futures = list(self._futures)
        for f in futures:
            if f.done() and f.exception() is not None:
                raise f.exception()  # type: ignore[misc]

    def shutdown(self) -> None:
        self._pool.shutdown(wait=True, cancel_futures=False)
