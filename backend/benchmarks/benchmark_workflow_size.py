"""FIXED TARGET 1 — a single workflow with 100+ tasks is persisted, validated, executed, and its
execution history survives an API restart.

Workload: layered DAG (default 10 layers x 15 tasks = 150 tasks); each task depends on 1-3 tasks of
the previous layer; mix of DELAY and PYTHON_OPERATION tasks.

    python -m benchmarks.benchmark_workflow_size --layers 10 --width 15
"""

from __future__ import annotations

import argparse
import random
import subprocess
import time
from pathlib import Path
from typing import Any

import httpx

from benchmarks.common import BASE_URL, Api, environment, save

ROOT = Path(__file__).resolve().parents[2]


def build(layers: int, width: int, rng: random.Random) -> tuple[list[dict[str, Any]], list[tuple[str, str]]]:
    tasks, edges = [], []
    for layer in range(layers):
        for i in range(width):
            name = f"L{layer:02d}_T{i:02d}"
            if (layer + i) % 3 == 0:
                task = {
                    "task_type": "PYTHON_OPERATION",
                    "configuration": {"operation": "fibonacci", "params": {"n": (layer * width + i) % 90}},
                }
            elif (layer + i) % 3 == 1:
                task = {
                    "task_type": "PYTHON_OPERATION",
                    "configuration": {"operation": "hash_text", "params": {"text": name}},
                }
            else:
                task = {"task_type": "DELAY", "configuration": {"seconds": 0.05}}
            tasks.append({"name": name, **task})
            if layer:
                for j in rng.sample(range(width), rng.randint(1, 3)):
                    edges.append((name, f"L{layer - 1:02d}_T{j:02d}"))
    return tasks, edges


def wait_healthy(timeout: float = 60) -> None:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        try:
            if httpx.get(f"{BASE_URL}/health", timeout=2).status_code == 200:
                return
        except httpx.HTTPError:
            pass
        time.sleep(0.5)
    raise TimeoutError("API did not become healthy")


def main() -> int:
    p = argparse.ArgumentParser()
    p.add_argument("--layers", type=int, default=10)
    p.add_argument("--width", type=int, default=15)
    p.add_argument("--seed", type=int, default=1)
    p.add_argument("--no-restart", action="store_true")
    args = p.parse_args()

    api = Api()
    env = environment(api)
    tasks, edges = build(args.layers, args.width, random.Random(args.seed))
    wf = api.import_workflow(f"bench-size-{len(tasks)}", tasks, edges)
    detail = api.get(f"/workflows/{wf['id']}")
    validation = api.post(f"/workflows/{wf['id']}/validate")
    ex = api.run(wf["id"], "PARALLEL", concurrency=env["online_workers"])
    before = {t["task_name"]: (t["status"], t["result"]) for t in api.tasks(ex["id"])}

    restarted = False
    if not args.no_restart:
        subprocess.run([str(ROOT / "scripts" / "stack.sh"), "restart-api"], check=True, capture_output=True)
        wait_healthy()
        restarted = True
    after_ex = Api().get(f"/executions/{ex['id']}")
    after = {t["task_name"]: (t["status"], t["result"]) for t in Api().tasks(ex["id"])}

    results = {
        "workflow_id": wf["id"],
        "execution_id": ex["id"],
        "tasks_defined": len(tasks),
        "dependencies_defined": len(edges),
        "tasks_persisted": len(detail["tasks"]),
        "dependencies_persisted": len(detail["dependencies"]),
        "validation_valid": validation["valid"],
        "cycles_found": len(validation["cycles"]),
        "topological_order_length": len(validation["topological_order"]),
        "dag_levels": len(validation["levels"]),
        "execution_status": ex["status"],
        "duration_ms": ex["duration_ms"],
        "terminal_tasks": sum(1 for s, _ in before.values() if s in ("COMPLETED", "FAILED", "SKIPPED", "CANCELLED")),
        "completed_tasks": sum(1 for s, _ in before.values() if s == "COMPLETED"),
        "tasks_with_persisted_result": sum(1 for _, r in before.values() if r),
        "api_restarted": restarted,
        "history_identical_after_restart": after == before and after_ex["status"] == ex["status"],
        "environment": env,
    }
    results["target_met"] = (
        len(tasks) >= 100
        and results["tasks_persisted"] == len(tasks)
        and results["dependencies_persisted"] == len(edges)
        and validation["valid"]
        and ex["status"] == "COMPLETED"
        and results["completed_tasks"] == len(tasks)
        and results["tasks_with_persisted_result"] == len(tasks)
        and results["history_identical_after_restart"]
    )
    save(
        f"Workflow size ({len(tasks)} tasks)",
        "workflow_size",
        {"layers": args.layers, "width": args.width, "seed": args.seed},
        results,
    )
    print({k: v for k, v in results.items() if k != "environment"})
    return 0 if results["target_met"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
