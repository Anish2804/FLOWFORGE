"""At-least-once delivery edge cases, driven step by step with a RecordingDispatcher."""

from __future__ import annotations

import time
import uuid
from datetime import timedelta

from fastapi.testclient import TestClient
from sqlalchemy import func, select, update

from app.database.session import session_scope
from app.engine import recovery, runner
from app.engine.dispatch import RecordingDispatcher, ThreadDispatcher
from app.engine.orchestrator import advance
from app.models import TaskAttempt, TaskExecution, TaskSideEffect
from app.models.base import utcnow
from app.models.enums import AttemptStatus, TaskStatus
from tests.helpers import API, delay_task, execute, import_workflow, tasks_by_name, wait_for_execution


def _single(client: TestClient, configuration: dict | None = None, **extra: object) -> tuple[dict, dict]:
    task = {"name": "t", "task_type": "DELAY", "configuration": configuration or {"seconds": 0}, **extra}
    wf = import_workflow(client, [task], [])
    return wf, execute(client, wf["id"])


def _te(ex_id: str) -> TaskExecution:
    with session_scope() as s:
        return s.scalars(select(TaskExecution).where(TaskExecution.workflow_execution_id == uuid.UUID(ex_id))).one()


def _expire_lease(te_id: uuid.UUID) -> None:
    with session_scope() as s:
        s.execute(
            update(TaskExecution)
            .where(TaskExecution.id == te_id)
            .values(lease_expires_at=utcnow() - timedelta(seconds=1))
        )


def test_duplicate_delivery_executes_once(client: TestClient, recording_dispatcher: RecordingDispatcher) -> None:
    effect = {"operation": "record_side_effect", "params": {"label": "dup"}}
    wf = import_workflow(client, [{"name": "fx", "task_type": "PYTHON_OPERATION", "configuration": effect}], [])
    ex = execute(client, wf["id"])
    te_id, attempt = recording_dispatcher.published.popleft()
    # the broker delivers the same message twice
    first = runner.execute_task(te_id, attempt, worker_id="w1", dispatcher=recording_dispatcher)
    second = runner.execute_task(te_id, attempt, worker_id="w2", dispatcher=recording_dispatcher)
    assert (first, second) == (runner.Outcome.COMPLETED, runner.Outcome.DUPLICATE)
    with session_scope() as s:
        assert s.scalar(select(func.count()).select_from(TaskAttempt)) == 1
        assert s.scalar(select(func.count()).select_from(TaskSideEffect)) == 1
    assert client.get(f"{API}/executions/{ex['id']}").json()["status"] == "COMPLETED"
    events = [e["event"] for e in client.get(f"{API}/executions/{ex['id']}/logs").json()["items"]]
    assert "duplicate_delivery_ignored" in events


def test_side_effect_is_idempotent_across_retries(client: TestClient, thread_dispatcher: ThreadDispatcher) -> None:
    # a later attempt (retry or redelivery) replaying the same effect must not record it again
    effect = {"operation": "record_side_effect", "params": {"label": "once"}}
    wf = import_workflow(client, [{"name": "fx", "task_type": "PYTHON_OPERATION", "configuration": effect}], [])
    ex = execute(client, wf["id"])
    wait_for_execution(client, ex["id"])
    te = _te(ex["id"])
    # replay the same logical side effect as a later attempt would
    assert runner.record_side_effect(te.id, f"effect:{te.id}", "benchmark_effect", {}) is False
    with session_scope() as s:
        assert s.scalar(select(func.count()).select_from(TaskSideEffect)) == 1


def test_crash_after_claim_is_recovered_by_lease_expiry(
    client: TestClient, recording_dispatcher: RecordingDispatcher
) -> None:
    _, ex = _single(client, max_retries=2)
    te_id, attempt = recording_dispatcher.published.popleft()
    assert runner.claim(te_id, attempt, "dead-worker") is not None  # worker claims... then dies
    # a sweep before the lease expires must NOT touch the running task
    assert recovery.sweep(recording_dispatcher).leases_recovered == []
    _expire_lease(te_id)
    report = recovery.sweep(recording_dispatcher)
    assert report.leases_recovered == [te_id]
    te_id2, attempt2 = recording_dispatcher.published.popleft()
    assert (te_id2, attempt2) == (te_id, 2)
    assert runner.execute_task(te_id, 2, worker_id="w2", dispatcher=recording_dispatcher) is runner.Outcome.COMPLETED
    t = tasks_by_name(client, ex["id"])["t"]
    assert [(a["attempt_number"], a["status"], a["worker_id"]) for a in t["attempts"]] == [
        (1, "LOST", "dead-worker"),
        (2, "SUCCEEDED", "w2"),
    ]
    events = [e["event"] for e in client.get(f"{API}/executions/{ex['id']}/logs").json()["items"]]
    assert "worker_heartbeat_missed" in events and "recovery_started" in events


def test_stale_lease_without_retries_fails(client: TestClient, recording_dispatcher: RecordingDispatcher) -> None:
    _, ex = _single(client, max_retries=0)
    te_id, attempt = recording_dispatcher.published.popleft()
    runner.claim(te_id, attempt, "dead-worker")
    _expire_lease(te_id)
    recovery.sweep(recording_dispatcher)
    assert client.get(f"{API}/executions/{ex['id']}").json()["status"] == "FAILED"
    assert _te(ex["id"]).error_type == "worker_lost"


def test_late_result_from_recovered_attempt_is_discarded(
    client: TestClient, recording_dispatcher: RecordingDispatcher
) -> None:
    _, ex = _single(client, max_retries=2)
    te_id, attempt = recording_dispatcher.published.popleft()
    c = runner.claim(te_id, attempt, "slow-worker")
    assert c is not None
    _expire_lease(te_id)
    recovery.sweep(recording_dispatcher)  # attempt 1 marked LOST, attempt 2 queued
    late = runner.finalize(te_id, attempt, "slow-worker", c, {"slept_seconds": 0}, None, 5, recording_dispatcher)
    assert late is runner.Outcome.STALE
    te = _te(ex["id"])
    assert te.status is TaskStatus.QUEUED and te.attempt_number == 2 and te.result is None


def test_unpublished_queued_task_is_republished(client: TestClient, recording_dispatcher: RecordingDispatcher) -> None:
    recording_dispatcher.fail_publish = True  # crash/broker outage between commit and publish
    _, ex = _single(client)
    te = _te(ex["id"])
    assert te.status is TaskStatus.QUEUED and te.dispatched_at is None
    recording_dispatcher.fail_publish = False
    time.sleep(0.01)
    report = recovery.sweep(recording_dispatcher)
    assert report.republished == [te.id]
    assert _te(ex["id"]).dispatched_at is not None
    te_id, attempt = recording_dispatcher.published.popleft()
    runner.execute_task(te_id, attempt, worker_id="w1", dispatcher=recording_dispatcher)
    assert client.get(f"{API}/executions/{ex['id']}").json()["status"] == "COMPLETED"


def test_lost_message_is_republished_after_queue_timeout(
    client: TestClient, recording_dispatcher: RecordingDispatcher, settings
) -> None:  # type: ignore[no-untyped-def]
    _, ex = _single(client)
    recording_dispatcher.published.clear()  # the broker lost the message
    te = _te(ex["id"])
    assert recovery.sweep(recording_dispatcher).republished == []  # not stale yet
    later = utcnow() + timedelta(seconds=settings.queue_stale_seconds + 1)
    assert recovery.sweep(recording_dispatcher, now=later).republished == [te.id]


def test_simulated_worker_crash_recovers(client: TestClient, thread_dispatcher: ThreadDispatcher) -> None:
    cfg = {"seconds": 0, "fault_injection": {"crash_attempts": 1}}
    wf = import_workflow(client, [{"name": "t", "task_type": "DELAY", "configuration": cfg, "max_retries": 1}], [])
    ex = execute(client, wf["id"])
    deadline = time.monotonic() + 5
    while _te(ex["id"]).status is not TaskStatus.RUNNING and time.monotonic() < deadline:
        time.sleep(0.05)
    te = _te(ex["id"])
    assert te.status is TaskStatus.RUNNING  # abandoned: nobody heartbeats it any more
    time.sleep(0.5)
    assert _te(ex["id"]).heartbeat_at == te.heartbeat_at
    _expire_lease(te.id)
    recovery.sweep(thread_dispatcher)
    assert wait_for_execution(client, ex["id"])["status"] == "COMPLETED"
    with session_scope() as s:
        statuses = s.scalars(select(TaskAttempt.status).order_by(TaskAttempt.attempt_number)).all()
    assert statuses == [AttemptStatus.LOST, AttemptStatus.SUCCEEDED]


def test_concurrent_advance_never_double_queues(client: TestClient, recording_dispatcher: RecordingDispatcher) -> None:
    from concurrent.futures import ThreadPoolExecutor

    wf = import_workflow(client, [delay_task(f"t{i}") for i in range(20)], [])
    ex = execute(client, wf["id"], concurrency=5)
    ex_id = uuid.UUID(ex["id"])
    with ThreadPoolExecutor(8) as pool:
        list(pool.map(lambda _: advance(ex_id, recording_dispatcher), range(16)))
    # 5 slots: exactly 5 distinct attempts were ever published
    assert len(recording_dispatcher.history) == 5
    assert len(set(recording_dispatcher.history)) == 5
