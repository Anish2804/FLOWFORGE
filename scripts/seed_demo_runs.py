"""Populate a fresh public demo with real executions (run inside the api container).

    docker compose -f docker-compose.prod.yml --env-file .env.prod exec -T api python - < scripts/seed_demo_runs.py

Uses the API with the owner's X-Demo-Admin-Token, so it works while the demo is read-only. It runs the
Customer Data Preparation Pipeline in parallel and sequential mode and a 150-task layered DAG across the
workers, waiting for each to finish. Does nothing if executions already exist.
"""

from __future__ import annotations

import json
import os
import random
import sys
import time
import urllib.request

API = "http://localhost:8000/api/v1"
TOKEN = os.environ.get("DEMO_ADMIN_TOKEN", "")


def call(method: str, path: str, body: object | None = None) -> dict:
    req = urllib.request.Request(
        f"{API}{path}",
        method=method,
        data=None if body is None else json.dumps(body).encode(),
        headers={"Content-Type": "application/json", "X-Demo-Admin-Token": TOKEN},
    )
    with urllib.request.urlopen(req, timeout=30) as resp:
        raw = resp.read()
        return json.loads(raw) if raw else {}


def run(workflow_id: str, mode: str, limit: int | None = None) -> None:
    body: dict[str, object] = {"mode": mode}
    if limit:
        body["concurrency_limit"] = limit
    ex = call("POST", f"/workflows/{workflow_id}/execute", body)
    for _ in range(300):
        state = call("GET", f"/executions/{ex['id']}")
        if state["status"] not in ("QUEUED", "RUNNING"):
            print(f"  {mode.lower():<10} {state['status']:<9} {state['total_tasks']:>3} tasks  {state['duration_ms']} ms")
            return
        time.sleep(1)
    print(f"  {mode.lower()} execution {ex['id']} still running; check the UI")


def showcase_definition(levels: int = 10, width: int = 15, seed: int = 7) -> dict:
    """A layered DAG: each task depends on one or two tasks of the previous level."""
    rng = random.Random(seed)
    tasks, deps = [], []
    for lv in range(levels):
        for i in range(width):
            name = f"L{lv:02d}_T{i:02d}"
            if (lv + i) % 3 == 0:
                tasks.append({"name": name, "task_type": "PYTHON_OPERATION",
                              "configuration": {"operation": "fibonacci", "params": {"n": 22}}})
            else:
                tasks.append({"name": name, "task_type": "DELAY", "configuration": {"seconds": 0.3}})
            if lv:
                for j in sorted(rng.sample(range(width), k=rng.choice((1, 2)))):
                    deps.append({"task": name, "depends_on": f"L{lv - 1:02d}_T{j:02d}"})
    return {"format": "flowforge.workflow/v1", "name": "Showcase: 150-task layered DAG",
            "description": "10 levels x 15 tasks; independent tasks of a level run in parallel across the workers.",
            "tasks": tasks, "dependencies": deps}


def main() -> int:
    if not TOKEN:
        print("DEMO_ADMIN_TOKEN is not set in the api container; nothing to do")
        return 1
    if call("GET", "/executions?limit=1")["total"] > 0:
        print("demo already has executions; skipping seeding")
        return 0
    demo = call("GET", "/workflows?search=Customer%20Data%20Preparation")["items"][0]
    print(f"{demo['name']}:")
    run(demo["id"], "PARALLEL")
    run(demo["id"], "SEQUENTIAL")
    showcase = call("POST", "/workflows/import", showcase_definition())
    print(f"{showcase['name']}:")
    run(showcase["id"], "PARALLEL", limit=10)
    return 0


if __name__ == "__main__":
    sys.exit(main())
