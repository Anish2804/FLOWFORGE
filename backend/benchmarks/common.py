"""Shared benchmark harness. Benchmarks drive the system only through its public HTTP API (the same
path a user takes) and read evidence back from the API. Results are written as JSON to
benchmarks/results/ and recorded in the benchmark_runs table for the Benchmark Center UI."""

from __future__ import annotations

import json
import os
import platform
import statistics
import subprocess
import sys
import time
from datetime import UTC, datetime
from importlib import metadata
from pathlib import Path
from typing import Any

import httpx

BASE_URL = os.environ.get("FLOWFORGE_API", "http://localhost:8000/api/v1")
RESULTS_DIR = Path(__file__).resolve().parent / "results"
TERMINAL = {"COMPLETED", "FAILED", "CANCELLED"}


class Api:
    def __init__(self, base_url: str = BASE_URL) -> None:
        self.http = httpx.Client(base_url=base_url, timeout=60)

    def _check(self, resp: httpx.Response) -> Any:
        if resp.status_code >= 400:
            raise RuntimeError(f"{resp.request.method} {resp.request.url} -> {resp.status_code}: {resp.text[:500]}")
        return resp.json() if resp.content else None

    def get(self, path: str, **params: Any) -> Any:
        return self._check(self.http.get(path, params=params))

    def post(self, path: str, body: Any = None) -> Any:
        return self._check(self.http.post(path, json=body))

    def import_workflow(self, name: str, tasks: list[dict[str, Any]], edges: list[tuple[str, str]]) -> dict[str, Any]:
        return self.post(
            "/workflows/import",
            {
                "name": name,
                "description": "benchmark workload",
                "tasks": tasks,
                "dependencies": [{"task": t, "depends_on": d} for t, d in edges],
            },
        )

    def execute(self, wf_id: str, mode: str, concurrency: int | None = None) -> dict[str, Any]:
        body: dict[str, Any] = {"mode": mode}
        if concurrency:
            body["concurrency_limit"] = concurrency
        return self.post(f"/workflows/{wf_id}/execute", body)

    def wait(self, ex_id: str, timeout: float = 900, poll: float = 0.25) -> dict[str, Any]:
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            ex = self.get(f"/executions/{ex_id}")
            if ex["status"] in TERMINAL:
                return ex
            time.sleep(poll)
        raise TimeoutError(f"execution {ex_id} did not finish within {timeout}s")

    def run(self, wf_id: str, mode: str, concurrency: int | None = None, timeout: float = 900) -> dict[str, Any]:
        return self.wait(self.execute(wf_id, mode, concurrency)["id"], timeout)

    def tasks(self, ex_id: str) -> list[dict[str, Any]]:
        return self.get(f"/executions/{ex_id}/tasks")

    def online_workers(self) -> list[dict[str, Any]]:
        return [w for w in self.get("/workers") if w["status"] == "ONLINE"]


def parse_ts(v: str) -> datetime:
    return datetime.fromisoformat(v)


def max_concurrency(spans: list[tuple[datetime, datetime]]) -> int:
    points = sorted([(s, 1) for s, _ in spans] + [(e, -1) for _, e in spans], key=lambda p: (p[0], p[1]))
    cur = best = 0
    for _, d in points:
        cur += d
        best = max(best, cur)
    return best


def attempt_spans(tasks: list[dict[str, Any]]) -> list[tuple[str, datetime, datetime]]:
    return [
        (a["worker_id"], parse_ts(a["started_at"]), parse_ts(a["completed_at"]))
        for t in tasks
        for a in t["attempts"]
        if a["completed_at"]
    ]


def describe_stats(values: list[float]) -> dict[str, float]:
    return {
        "n": len(values),
        "median": statistics.median(values),
        "mean": statistics.fmean(values),
        "stdev": statistics.stdev(values) if len(values) > 1 else 0.0,
        "min": min(values),
        "max": max(values),
    }


def environment(api: Api | None = None) -> dict[str, Any]:
    def ver(pkg: str) -> str | None:
        try:
            return metadata.version(pkg)
        except metadata.PackageNotFoundError:
            return None

    cpu = platform.processor() or ""
    try:
        with open("/proc/cpuinfo") as f:
            cpu = next((ln.split(":", 1)[1].strip() for ln in f if ln.startswith("model name")), cpu)
    except OSError:
        pass
    mem_gb = None
    try:
        with open("/proc/meminfo") as f:
            mem_gb = round(int(f.readline().split()[1]) / 1024 / 1024, 1)
    except OSError:
        pass
    env: dict[str, Any] = {
        "timestamp_utc": datetime.now(UTC).isoformat(),
        "platform": platform.platform(),
        "kernel": platform.release(),
        "cpu_model": cpu,
        "logical_cpus": os.cpu_count(),
        "memory_gb_visible": mem_gb,
        "python": sys.version.split()[0],
        "packages": {p: ver(p) for p in ("fastapi", "celery", "sqlalchemy", "psycopg", "redis", "pandas")},
    }
    try:
        env["postgres"] = subprocess.run(
            ["docker", "exec", "flowforge-postgres", "postgres", "--version"],
            capture_output=True,
            text=True,
            timeout=10,
        ).stdout.strip()
        env["redis"] = subprocess.run(
            ["docker", "exec", "flowforge-redis", "redis-server", "--version"],
            capture_output=True,
            text=True,
            timeout=10,
        ).stdout.strip()[:40]
    except (OSError, subprocess.SubprocessError):
        pass
    if api is not None:
        workers = api.online_workers()
        env["online_workers"] = len(workers)
        env["worker_ids"] = [w["id"] for w in workers]
    return env


def save(name: str, kind: str, parameters: dict[str, Any], results: dict[str, Any]) -> Path:
    RESULTS_DIR.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now(UTC).strftime("%Y%m%dT%H%M%SZ")
    path = RESULTS_DIR / f"{kind}_{stamp}.json"
    doc = {"name": name, "kind": kind, "parameters": parameters, "results": results}
    path.write_text(json.dumps(doc, indent=2, default=str))
    try:  # also record for the Benchmark Center (same DB the API uses)
        sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
        from app.database.session import session_scope
        from app.models import BenchmarkRun

        with session_scope() as s:
            s.add(
                BenchmarkRun(
                    name=name,
                    kind=kind,
                    parameters=parameters,
                    results=json.loads(json.dumps(results, default=str)) | {"raw_file": path.name},
                )
            )
    except Exception as exc:  # the JSON file is the primary evidence
        print(f"warning: could not record benchmark run in DB: {exc}")
    print(f"saved {path}")
    return path


def fanout_workflow(
    n: int, task: dict[str, Any], prefix: str = "w"
) -> tuple[list[dict[str, Any]], list[tuple[str, str]]]:
    """source -> n independent tasks -> sink."""
    tasks = [{"name": "source", "task_type": "DELAY", "configuration": {"seconds": 0}}]
    tasks += [{**task, "name": f"{prefix}{i:03d}"} for i in range(n)]
    tasks.append(
        {"name": "sink", "task_type": "PYTHON_OPERATION", "configuration": {"operation": "summarize_upstream"}}
    )
    edges = [(f"{prefix}{i:03d}", "source") for i in range(n)] + [("sink", f"{prefix}{i:03d}") for i in range(n)]
    return tasks, edges
