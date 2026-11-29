"""Shared helpers for building workflows through the public API."""

from __future__ import annotations

import time
from datetime import datetime
from typing import Any

from fastapi.testclient import TestClient

API = "/api/v1"


def delay_task(name: str, seconds: float = 0.0, **extra: Any) -> dict[str, Any]:
    return {"name": name, "task_type": "DELAY", "configuration": {"seconds": seconds}, **extra}


def import_workflow(
    client: TestClient,
    tasks: list[dict[str, Any]],
    edges: list[tuple[str, str]],
    name: str = "wf",
) -> dict[str, Any]:
    """edges are (task, depends_on) pairs."""
    body = {
        "name": name,
        "tasks": tasks,
        "dependencies": [{"task": t, "depends_on": d} for t, d in edges],
    }
    resp = client.post(f"{API}/workflows/import", json=body)
    assert resp.status_code == 201, resp.text
    return resp.json()


TERMINAL = {"COMPLETED", "FAILED", "CANCELLED"}


def execute(client: TestClient, wf_id: str, mode: str = "PARALLEL", concurrency: int | None = None) -> dict[str, Any]:
    body: dict[str, Any] = {"mode": mode}
    if concurrency:
        body["concurrency_limit"] = concurrency
    resp = client.post(f"{API}/workflows/{wf_id}/execute", json=body)
    assert resp.status_code == 202, resp.text
    return resp.json()


def wait_for_execution(client: TestClient, ex_id: str, timeout: float = 30.0) -> dict[str, Any]:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        ex = client.get(f"{API}/executions/{ex_id}").json()
        if ex["status"] in TERMINAL:
            return ex
        time.sleep(0.05)
    raise AssertionError(f"execution {ex_id} did not finish in {timeout}s: {ex}")


def tasks_by_name(client: TestClient, ex_id: str) -> dict[str, dict[str, Any]]:
    return {t["task_name"]: t for t in client.get(f"{API}/executions/{ex_id}/tasks").json()}


def max_overlap(intervals: list[tuple[datetime, datetime]]) -> int:
    """Maximum number of simultaneously open [start, end) intervals."""
    points = sorted([(s, 1) for s, _ in intervals] + [(e, -1) for _, e in intervals], key=lambda p: (p[0], p[1]))
    cur = best = 0
    for _, delta in points:
        cur += delta
        best = max(best, cur)
    return best


def intervals(tasks: dict[str, dict[str, Any]]) -> list[tuple[datetime, datetime]]:
    return [
        (datetime.fromisoformat(t["started_at"]), datetime.fromisoformat(t["completed_at"]))
        for t in tasks.values()
        if t["started_at"] and t["completed_at"]
    ]


def diamond(client: TestClient, seconds: float = 0.0) -> dict[str, Any]:
    tasks = [delay_task(n, seconds) for n in "ABCD"]
    return import_workflow(client, tasks, [("B", "A"), ("C", "A"), ("D", "B"), ("D", "C")], name="diamond")
