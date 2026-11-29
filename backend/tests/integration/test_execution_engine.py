"""Orchestrator + runner behaviour with an in-process ThreadDispatcher (real concurrency, real
PostgreSQL). Celery/Redis transport is covered separately in test_celery_workers.py."""

from __future__ import annotations

from datetime import datetime

from fastapi.testclient import TestClient

from app.engine.dispatch import ThreadDispatcher
from tests.helpers import (
    API,
    delay_task,
    diamond,
    execute,
    import_workflow,
    intervals,
    max_overlap,
    tasks_by_name,
    wait_for_execution,
)


def ts(v: str) -> datetime:
    return datetime.fromisoformat(v)


class TestDependencyOrdering:
    def test_parallel_diamond_runs_b_and_c_concurrently(
        self, client: TestClient, thread_dispatcher: ThreadDispatcher
    ) -> None:
        wf = diamond(client, seconds=0.4)
        ex = execute(client, wf["id"], "PARALLEL")
        assert ex["status"] in ("QUEUED", "RUNNING")  # API returned before the workflow finished
        done = wait_for_execution(client, ex["id"])
        assert done["status"] == "COMPLETED" and done["progress_percent"] == 100.0
        t = tasks_by_name(client, ex["id"])
        assert all(x["status"] == "COMPLETED" for x in t.values())
        # B and C start only after A completes
        assert ts(t["B"]["started_at"]) >= ts(t["A"]["completed_at"])
        assert ts(t["C"]["started_at"]) >= ts(t["A"]["completed_at"])
        # D starts only after BOTH B and C complete
        assert ts(t["D"]["started_at"]) >= max(ts(t["B"]["completed_at"]), ts(t["C"]["completed_at"]))
        # B and C overlapped in time -> real concurrent execution
        assert max_overlap(intervals({k: t[k] for k in "BC"})) == 2
        assert t["B"]["worker_id"] != t["C"]["worker_id"]

    def test_sequential_never_overlaps(self, client: TestClient, thread_dispatcher: ThreadDispatcher) -> None:
        wf = diamond(client, seconds=0.15)
        ex = execute(client, wf["id"], "SEQUENTIAL")
        assert ex["concurrency_limit"] == 1
        done = wait_for_execution(client, ex["id"])
        assert done["status"] == "COMPLETED"
        t = tasks_by_name(client, ex["id"])
        assert max_overlap(intervals(t)) == 1
        order = sorted(t, key=lambda n: t[n]["started_at"])
        assert order[0] == "A" and order[-1] == "D"

    def test_concurrency_limit_is_respected(self, client: TestClient, thread_dispatcher: ThreadDispatcher) -> None:
        wf = import_workflow(client, [delay_task(f"t{i}", 0.25) for i in range(6)], [], name="wide")
        ex = execute(client, wf["id"], "PARALLEL", concurrency=2)
        wait_for_execution(client, ex["id"])
        assert max_overlap(intervals(tasks_by_name(client, ex["id"]))) == 2

    def test_snapshot_version_recorded(self, client: TestClient, thread_dispatcher: ThreadDispatcher) -> None:
        wf = diamond(client)
        ex = execute(client, wf["id"])
        wait_for_execution(client, ex["id"])
        assert ex["workflow_version"] == wf["version"]
        assert client.get(f"{API}/workflows/{wf['id']}").json()["status"] == "COMPLETED"


class TestFailures:
    def test_failed_dependency_skips_descendants_only(
        self, client: TestClient, thread_dispatcher: ThreadDispatcher
    ) -> None:
        tasks = [
            delay_task(
                "A", configuration={"seconds": 0, "fault_injection": {"fail_attempts": 1, "error": "permanent"}}
            ),
            delay_task("B"),
            delay_task("C"),
            delay_task("D"),
            delay_task("E"),
        ]
        wf = import_workflow(client, tasks, [("B", "A"), ("C", "A"), ("D", "B"), ("D", "C")])
        ex = execute(client, wf["id"])
        done = wait_for_execution(client, ex["id"])
        assert done["status"] == "FAILED"
        t = tasks_by_name(client, ex["id"])
        assert t["A"]["status"] == "FAILED" and t["A"]["attempt_number"] == 1  # permanent: no retry
        assert t["A"]["error_type"] == "permanent_error"
        assert {t[n]["status"] for n in "BCD"} == {"SKIPPED"}
        assert t["E"]["status"] == "COMPLETED"  # independent branch still runs
        assert done["task_status_counts"] == {"FAILED": 1, "SKIPPED": 3, "COMPLETED": 1}

    def test_transient_failures_are_retried(self, client: TestClient, thread_dispatcher: ThreadDispatcher) -> None:
        cfg = {"seconds": 0, "fault_injection": {"fail_attempts": 2}}
        wf = import_workflow(
            client, [{"name": "flaky", "task_type": "DELAY", "configuration": cfg, "max_retries": 3}], []
        )
        ex = execute(client, wf["id"])
        assert wait_for_execution(client, ex["id"])["status"] == "COMPLETED"
        t = tasks_by_name(client, ex["id"])["flaky"]
        assert t["attempt_number"] == 3 and t["retry_count"] == 2
        assert [a["status"] for a in t["attempts"]] == ["FAILED", "FAILED", "SUCCEEDED"]
        logs = client.get(f"{API}/executions/{ex['id']}/logs").json()["items"]
        assert sum(1 for entry in logs if entry["event"] == "retry_scheduled") == 2

    def test_retry_exhaustion_dead_letters(self, client: TestClient, thread_dispatcher: ThreadDispatcher) -> None:
        cfg = {"seconds": 0, "fault_injection": {"fail_attempts": 5}}
        wf = import_workflow(
            client, [{"name": "bad", "task_type": "DELAY", "configuration": cfg, "max_retries": 1}], []
        )
        ex = execute(client, wf["id"])
        assert wait_for_execution(client, ex["id"])["status"] == "FAILED"
        t = tasks_by_name(client, ex["id"])["bad"]
        assert t["status"] == "FAILED" and t["attempt_number"] == 2
        logs = client.get(f"{API}/executions/{ex['id']}/logs", params={"level": "ERROR"}).json()["items"]
        assert logs[-1]["event"] == "task_failed" and logs[-1]["metadata"]["dead_letter"] is True

    def test_timeout_then_retry_succeeds(self, client: TestClient, thread_dispatcher: ThreadDispatcher) -> None:
        cfg = {"seconds": 0, "fault_injection": {"timeout_attempts": 1}}
        wf = import_workflow(
            client,
            [{"name": "slow", "task_type": "DELAY", "configuration": cfg, "timeout_seconds": 1, "max_retries": 1}],
            [],
        )
        ex = execute(client, wf["id"])
        assert wait_for_execution(client, ex["id"])["status"] == "COMPLETED"
        t = tasks_by_name(client, ex["id"])["slow"]
        assert [a["status"] for a in t["attempts"]] == ["TIMEOUT", "SUCCEEDED"]
        assert t["attempts"][0]["error_type"] == "timeout"

    def test_invalid_workflow_cannot_execute(self, client: TestClient, thread_dispatcher: ThreadDispatcher) -> None:
        wf = import_workflow(client, [delay_task("A"), delay_task("B")], [("A", "B"), ("B", "A")])
        resp = client.post(f"{API}/workflows/{wf['id']}/execute", json={"mode": "PARALLEL"})
        assert resp.status_code == 422
        assert resp.json()["error"]["details"]["cycles"] == [["A", "B", "A"]]
        assert client.get(f"{API}/executions").json()["total"] == 0


class TestCancellationAndGuards:
    def test_cancel_running_execution(self, client: TestClient, thread_dispatcher: ThreadDispatcher) -> None:
        wf = import_workflow(client, [delay_task("long", 20), delay_task("after", 0)], [("after", "long")])
        ex = execute(client, wf["id"])
        # structural edit is refused while running
        assert client.post(f"{API}/workflows/{wf['id']}/tasks", json=delay_task("x")).status_code == 409
        resp = client.post(f"{API}/executions/{ex['id']}/cancel")
        assert resp.status_code == 200 and resp.json()["cancel_requested"] is True
        done = wait_for_execution(client, ex["id"], timeout=10)
        assert done["status"] == "CANCELLED"
        t = tasks_by_name(client, ex["id"])
        assert t["after"]["status"] == "CANCELLED"
        assert t["long"]["status"] == "CANCELLED"  # stopped cooperatively via the heartbeat
        assert client.post(f"{API}/executions/{ex['id']}/cancel").status_code == 409
        # editing allowed again afterwards
        assert client.post(f"{API}/workflows/{wf['id']}/tasks", json=delay_task("x")).status_code == 201


class TestEquivalence:
    def test_sequential_and_parallel_produce_same_results(
        self, client: TestClient, thread_dispatcher: ThreadDispatcher
    ) -> None:
        ops = ["fibonacci", "sum_numbers", "hash_text", "word_count"]
        params = [{"n": 50}, {"values": [1, 2, 3.5]}, {"text": "flowforge"}, {"text": "a b c"}]
        tasks = [
            {"name": op, "task_type": "PYTHON_OPERATION", "configuration": {"operation": op, "params": p}}
            for op, p in zip(ops, params, strict=True)
        ]
        tasks.append(
            {"name": "summary", "task_type": "PYTHON_OPERATION", "configuration": {"operation": "summarize_upstream"}}
        )
        wf = import_workflow(client, tasks, [("summary", op) for op in ops])
        results = {}
        for mode in ("SEQUENTIAL", "PARALLEL"):
            ex = execute(client, wf["id"], mode)
            assert wait_for_execution(client, ex["id"])["status"] == "COMPLETED"
            results[mode] = {n: t["result"] for n, t in tasks_by_name(client, ex["id"]).items()}
        assert results["SEQUENTIAL"] == results["PARALLEL"]
        assert results["PARALLEL"]["fibonacci"]["value"] == 12586269025


def test_execution_listing_and_logs(client: TestClient, thread_dispatcher: ThreadDispatcher) -> None:
    wf = diamond(client)
    ex = execute(client, wf["id"])
    wait_for_execution(client, ex["id"])
    listed = client.get(f"{API}/executions", params={"workflow_id": wf["id"]}).json()
    assert listed["total"] == 1 and listed["items"][0]["workflow_name"] == "diamond"
    assert client.get(f"{API}/executions", params={"status": "FAILED"}).json()["total"] == 0
    logs = client.get(f"{API}/executions/{ex['id']}/logs").json()
    events = [entry["event"] for entry in logs["items"]]
    assert events[:2] == ["workflow_accepted", "workflow_validated"]
    for required in ("execution_started", "task_queued", "task_started", "task_completed", "execution_finished"):
        assert required in events
    assert events[-1] == "execution_finished"
    started = [e for e in logs["items"] if e["event"] == "task_started"]
    assert all(e["worker_id"] and e["attempt_number"] == 1 for e in started)
