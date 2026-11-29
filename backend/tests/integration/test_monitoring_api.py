from __future__ import annotations

import json
import logging
import threading
from datetime import timedelta

from fastapi.testclient import TestClient
from sqlalchemy import select

from app.core.logging import JsonFormatter
from app.database.session import session_scope
from app.engine import runner
from app.engine.dispatch import RecordingDispatcher, ThreadDispatcher
from app.models import BenchmarkRun, Worker
from app.models.base import utcnow
from app.models.enums import WorkerStatus
from tests.helpers import API, delay_task, diamond, execute, import_workflow, wait_for_execution


def _worker(id_: str, age_s: float, **kw: object) -> Worker:
    now = utcnow()
    return Worker(
        id=id_,
        hostname="h",
        pid=1,
        status=WorkerStatus.ONLINE,
        started_at=now - timedelta(hours=1),
        last_heartbeat=now - timedelta(seconds=age_s),
        **kw,
    )


class TestWorkersApi:
    def test_list_and_effective_status(self, client: TestClient) -> None:
        with session_scope() as s:
            s.add_all([_worker("w-fresh", 1, completed_tasks=4), _worker("w-stale", 600)])
        workers = {w["id"]: w for w in client.get(f"{API}/workers").json()}
        assert workers["w-fresh"]["status"] == "ONLINE" and workers["w-fresh"]["healthy"] is True
        assert workers["w-fresh"]["completed_tasks"] == 4
        # registry says ONLINE but heartbeat is old -> reported OFFLINE
        assert workers["w-stale"]["status"] == "OFFLINE" and workers["w-stale"]["healthy"] is False
        online = client.get(f"{API}/workers", params={"include_stopped": False}).json()
        assert [w["id"] for w in online] == ["w-fresh"]

    def test_detail_shows_assignments(self, client: TestClient, thread_dispatcher: ThreadDispatcher) -> None:
        wf = diamond(client)
        ex = execute(client, wf["id"])
        wait_for_execution(client, ex["id"])
        assert client.get(f"{API}/workers/nope").status_code == 404
        with session_scope() as s:
            s.add(_worker("thread-worker-1", 0))
        detail = client.get(f"{API}/workers/thread-worker-1").json()
        assert detail["attempts_total"] >= 1 and detail["current_tasks"] == []

    def test_sweeper_marks_silent_workers_offline(self, client: TestClient) -> None:
        from app.engine.recovery import sweep

        with session_scope() as s:
            s.add(_worker("w-silent", 600))
        assert sweep(RecordingDispatcher()).workers_offline == ["w-silent"]
        with session_scope() as s:
            assert s.get(Worker, "w-silent").status is WorkerStatus.OFFLINE


class TestMetrics:
    def test_summary_reflects_real_executions(self, client: TestClient, thread_dispatcher: ThreadDispatcher) -> None:
        empty = client.get(f"{API}/metrics/summary").json()
        assert empty["total_executions"] == 0 and empty["average_execution_ms"] is None
        wf = diamond(client)
        wait_for_execution(client, execute(client, wf["id"])["id"])
        bad = import_workflow(
            client,
            [
                delay_task(
                    "x", configuration={"seconds": 0, "fault_injection": {"fail_attempts": 1, "error": "permanent"}}
                )
            ],
            [],
        )
        wait_for_execution(client, execute(client, bad["id"])["id"])
        m = client.get(f"{API}/metrics/summary", params={"hours": 2}).json()
        assert (m["total_workflows"], m["total_executions"]) == (2, 2)
        assert (m["successful_executions"], m["failed_executions"], m["running_executions"]) == (1, 1, 0)
        assert m["average_execution_ms"] is not None
        assert m["tasks_by_status"] == {"COMPLETED": 4, "FAILED": 1}
        assert m["tasks_completed_last_minute"] == 4
        assert len(m["execution_trend"]) >= 2 and sum(r.get("COMPLETED", 0) for r in m["execution_trend"]) == 1
        assert len(m["task_throughput"]) == 60 and sum(p["completed"] for p in m["task_throughput"]) == 4
        assert len(m["execution_durations"]) == 2 and len(m["recent_executions"]) == 2

    def test_benchmarks_endpoint(self, client: TestClient) -> None:
        with session_scope() as s:
            s.add(
                BenchmarkRun(
                    name="b",
                    kind="workers",
                    parameters={"tasks": 1},
                    results={"target_met": True, "environment": {"cpu": "x"}},
                )
            )
        rows = client.get(f"{API}/metrics/benchmarks", params={"kind": "workers"}).json()
        assert rows[0]["results"] == {"target_met": True} and rows[0]["environment"] == {"cpu": "x"}
        assert client.get(f"{API}/metrics/benchmarks", params={"kind": "other"}).json() == []

    def test_prometheus_endpoint(self, client: TestClient, thread_dispatcher: ThreadDispatcher) -> None:
        wf = diamond(client)
        wait_for_execution(client, execute(client, wf["id"])["id"])
        with session_scope() as s:
            s.add(_worker("w1", 0))
        body = client.get("/metrics").text
        for name in (
            "flowforge_workflows_total",
            "flowforge_executions_total",
            "flowforge_execution_duration_seconds",
            "flowforge_task_execution_duration_seconds",
            "flowforge_tasks_total",
            "flowforge_tasks_failed_total",
            "flowforge_tasks_retried_total",
            "flowforge_active_workers",
            "flowforge_queue_depth",
            "flowforge_task_throughput",
        ):
            assert f"# TYPE {name.removesuffix('_total')}" in body or f"# TYPE {name}" in body, name
        assert 'flowforge_executions_total{mode="PARALLEL",status="COMPLETED"} 1.0' in body
        assert 'flowforge_tasks_total{status="COMPLETED",task_type="DELAY"} 4.0' in body
        assert "flowforge_active_workers 1.0" in body
        assert 'flowforge_execution_duration_seconds_count{mode="PARALLEL"} 1.0' in body
        assert "flowforge_metrics_collector_up 1.0" in body
        assert "execution_id" not in body  # no high-cardinality labels


class TestProcesses:
    def test_scheduler_loop_runs_and_stops(
        self, client: TestClient, recording_dispatcher: RecordingDispatcher, monkeypatch
    ) -> None:  # type: ignore[no-untyped-def]
        from app.workers import scheduler

        recording_dispatcher.fail_publish = True
        wf = import_workflow(client, [delay_task("a")], [])
        execute(client, wf["id"])  # publish fails -> left for the sweeper
        recording_dispatcher.fail_publish = False
        monkeypatch.setattr(scheduler, "get_dispatcher", lambda: recording_dispatcher)
        stop = threading.Event()
        threading.Timer(0.5, stop.set).start()
        scheduler.run_forever(stop)
        assert len(recording_dispatcher.history) == 1  # sweeper re-published the stuck task

    def test_worker_lifecycle_hooks(self, client: TestClient, monkeypatch) -> None:  # type: ignore[no-untyped-def]
        from app.workers import tasks as wt

        monkeypatch.setenv("FLOWFORGE_WORKER_ID", "worker-test")
        monkeypatch.setattr(runner, "IN_WORKER_PROCESS", False)
        monkeypatch.setattr(wt, "_heartbeat_stop", threading.Event())
        wt._on_process_init()
        assert runner.IN_WORKER_PROCESS is True
        with session_scope() as s:
            w = s.scalars(select(Worker).where(Worker.id == "worker-test")).one()
            assert w.status is WorkerStatus.ONLINE
        wt._on_shutting_down()
        wt._on_process_shutdown()
        with session_scope() as s:
            assert s.get(Worker, "worker-test").status is WorkerStatus.STOPPED

    def test_celery_task_entrypoints(self, client: TestClient, monkeypatch) -> None:  # type: ignore[no-untyped-def]
        from app.workers import tasks as wt

        d = RecordingDispatcher()
        monkeypatch.setattr(wt, "get_dispatcher", lambda: d)
        monkeypatch.setenv("FLOWFORGE_WORKER_ID", "worker-x")
        wf = import_workflow(client, [delay_task("a")], [])
        resp = client.post(f"{API}/workflows/{wf['id']}/execute", json={})
        assert resp.status_code == 202
        # The API used the default (Celery) dispatcher; run the message body directly instead.
        te = client.get(f"{API}/executions/{resp.json()['id']}/tasks").json()[0]
        assert wt.run_task.run(te["id"], te["attempt_number"]) == "COMPLETED"
        wt.advance_execution.run(resp.json()["id"])
        assert client.get(f"{API}/executions/{resp.json()['id']}").json()["status"] == "COMPLETED"


def test_json_log_formatter_redacts_secrets() -> None:
    rec = logging.LogRecord("x", logging.INFO, "f", 1, "hello %s", ("world",), None)
    rec.password = "hunter2"
    rec.worker_id = "w1"
    out = json.loads(JsonFormatter().format(rec))
    assert out["msg"] == "hello world" and out["password"] == "***" and out["worker_id"] == "w1"


class TestEvidence:
    def test_coverage_endpoint_reads_recorded_report(self, client: TestClient, tmp_path, monkeypatch) -> None:
        from app.core.config import get_settings

        report = tmp_path / "coverage.json"
        report.write_text(
            json.dumps(
                {
                    "meta": {"timestamp": "2026-11-29T12:00:00", "version": "7.17.5", "branch_coverage": True},
                    "totals": {
                        "percent_covered": 91.234,
                        "percent_statements_covered": 93.0,
                        "percent_branches_covered": 85.5,
                        "num_statements": 100,
                        "covered_lines": 93,
                        "num_branches": 20,
                        "covered_branches": 17,
                    },
                }
            )
        )
        monkeypatch.setattr(get_settings(), "coverage_report_path", report)
        body = client.get(f"{API}/metrics/coverage").json()
        assert body["available"] is True and body["percent_covered"] == 91.23
        assert body["target_percent"] == 80.0 and body["target_met"] is True
        assert body["measured_at"] == "2026-11-29T12:00:00" and body["branch_coverage"] is True

        report.write_text(json.dumps({"meta": {}, "totals": {"percent_covered": 42.0}}))
        assert client.get(f"{API}/metrics/coverage").json()["target_met"] is False

        monkeypatch.setattr(get_settings(), "coverage_report_path", tmp_path / "missing.json")
        missing = client.get(f"{API}/metrics/coverage").json()
        assert missing["available"] is False and "percent_covered" not in missing

    def test_import_benchmark_results_is_idempotent(self, client: TestClient, tmp_path) -> None:
        from app.services.metrics import import_benchmark_results

        doc = {
            "name": "Reliability",
            "kind": "reliability",
            "parameters": {"n": 1},
            "results": {"reliability_percent": 100.0, "target_met": True},
        }
        (tmp_path / "reliability_20261129T124237Z.json").write_text(json.dumps(doc))
        (tmp_path / "notes.json").write_text("{}")  # not a result file name: ignored
        with session_scope() as s:
            assert import_benchmark_results(s, tmp_path) == (1, 1)
        with session_scope() as s:
            assert import_benchmark_results(s, tmp_path) == (0, 2)
        runs = client.get(f"{API}/metrics/benchmarks").json()
        assert len(runs) == 1 and runs[0]["results"]["raw_file"] == "reliability_20261129T124237Z.json"
        assert runs[0]["created_at"].startswith("2026-11-29T12:42:37")

    def test_worker_reports_offline_threshold(self, client: TestClient) -> None:
        with session_scope() as s:
            s.add(_worker("w-x", 1))
        w = client.get(f"{API}/workers").json()[0]
        assert w["offline_after_seconds"] >= 1


class TestReadOnlyDemo:
    def test_writes_rejected_reads_allowed_and_admin_token_overrides(self, client: TestClient, monkeypatch) -> None:
        from app.core.config import get_settings

        settings = get_settings()
        monkeypatch.setattr(settings, "demo_read_only", True)
        monkeypatch.setattr(settings, "demo_admin_token", "owner-token")
        assert client.get(f"{API}/health").json()["read_only"] is True
        assert client.get(f"{API}/workflows").status_code == 200
        denied = client.post(f"{API}/workflows", json={"name": "x", "description": ""})
        assert denied.status_code == 403 and denied.json()["error"]["code"] == "read_only_demo"
        assert (
            client.post(f"{API}/workflows", json={"name": "x"}, headers={"X-Demo-Admin-Token": "wrong"}).status_code
            == 403
        )
        ok = client.post(
            f"{API}/workflows", json={"name": "x", "description": ""}, headers={"X-Demo-Admin-Token": "owner-token"}
        )
        assert ok.status_code == 201
        assert client.delete(f"{API}/workflows/{ok.json()['id']}").status_code == 403

    def test_empty_admin_token_never_overrides(self, client: TestClient, monkeypatch) -> None:
        from app.core.config import get_settings

        monkeypatch.setattr(get_settings(), "demo_read_only", True)
        monkeypatch.setattr(get_settings(), "demo_admin_token", "")
        r = client.post(f"{API}/workflows", json={"name": "x"}, headers={"X-Demo-Admin-Token": ""})
        assert r.status_code == 403
        assert client.get(f"{API}/health").json()["read_only"] is True
