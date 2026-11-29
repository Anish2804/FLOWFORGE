"""End-to-end through the real transport: API -> PostgreSQL -> Redis -> Celery worker -> PostgreSQL.

Uses an embedded Celery worker (threads pool) connected to the test Redis database.
"""

from __future__ import annotations

from collections.abc import Iterator

import pytest
import redis
from celery.contrib.testing.worker import start_worker
from fastapi.testclient import TestClient

from app.core.config import get_settings
from app.workers.celery_app import celery_app
from tests.helpers import diamond, execute, intervals, max_overlap, tasks_by_name, wait_for_execution

pytestmark = pytest.mark.celery


@pytest.fixture(scope="module")
def celery_worker() -> Iterator[None]:
    url = get_settings().celery_broker_url
    try:
        redis.Redis.from_url(url, socket_connect_timeout=2).ping()
    except redis.RedisError:
        pytest.skip("Redis broker not available")
    redis.Redis.from_url(url).flushdb()
    import app.workers.tasks  # noqa: F401  (registers tasks)

    with start_worker(
        celery_app, pool="threads", concurrency=4, perform_ping_check=False, loglevel="WARNING", shutdown_timeout=30
    ):
        yield


def test_diamond_through_redis_and_celery(client: TestClient, celery_worker: None) -> None:
    wf = diamond(client, seconds=0.4)
    ex = execute(client, wf["id"], "PARALLEL")
    done = wait_for_execution(client, ex["id"], timeout=30)
    assert done["status"] == "COMPLETED"
    t = tasks_by_name(client, ex["id"])
    assert max_overlap(intervals({k: t[k] for k in "BC"})) == 2
    assert all(x["worker_id"] for x in t.values())


def test_retry_scheduled_through_celery(client: TestClient, celery_worker: None) -> None:
    from tests.helpers import import_workflow

    cfg = {"seconds": 0, "fault_injection": {"fail_attempts": 1}}
    wf = import_workflow(client, [{"name": "flaky", "task_type": "DELAY", "configuration": cfg, "max_retries": 2}], [])
    ex = execute(client, wf["id"])
    assert wait_for_execution(client, ex["id"], timeout=30)["status"] == "COMPLETED"
    assert tasks_by_name(client, ex["id"])["flaky"]["attempt_number"] == 2
