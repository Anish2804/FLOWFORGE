"""Record a running FlowForge stack for the static GitHub Pages demo (frontend/demo-snapshot/).

    python scripts/record_demo_snapshot.py --api http://localhost:8000/api/v1 --token <DEMO_ADMIN_TOKEN> \
        --kill-command "docker kill <one worker container>"

Runs real workflows on the given (fresh) stack and stores the API's own JSON responses. Nothing is
synthesised or edited. The resilience scenarios need FAULT_INJECTION_ENABLED=true on that stack.
"""

from __future__ import annotations

import argparse
import json
import shutil
import subprocess
import time
import urllib.request
from datetime import UTC, datetime
from pathlib import Path

from seed_demo_runs import showcase_definition

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "frontend" / "demo-snapshot"
TERMINAL = {"COMPLETED", "FAILED", "CANCELLED"}


class Client:
    def __init__(self, base: str, token: str) -> None:
        self.base, self.token = base, token

    def __call__(self, method: str, path: str, body: object | None = None):
        req = urllib.request.Request(
            self.base + path,
            method=method,
            data=None if body is None else json.dumps(body).encode(),
            headers={"Content-Type": "application/json", "X-Demo-Admin-Token": self.token},
        )
        with urllib.request.urlopen(req, timeout=30) as resp:
            return json.loads(resp.read())

    def pages(self, path: str, size: int) -> list:
        items: list = []
        while True:
            page = self("GET", f"{path}?limit={size}&offset={len(items)}")
            items += page["items"]
            if len(items) >= page["total"] or not page["items"]:
                return items


def definition(name: str, description: str, tasks: list[dict], deps: list[tuple[str, str]]) -> dict:
    return {
        "format": "flowforge.workflow/v1",
        "name": name,
        "description": description,
        "tasks": tasks,
        "dependencies": [{"task": t, "depends_on": d} for t, d in deps],
    }


def delay(name: str, seconds: float, fault: dict | None = None, **extra) -> dict:
    config: dict = {"seconds": seconds}
    if fault:
        config["fault_injection"] = fault
    return {"name": name, "task_type": "DELAY", "configuration": config, **extra}


def resilience() -> dict:
    tasks = [delay("start", 0)]
    for i in range(30):
        fault = {"fail_attempts": 1} if i % 6 == 0 else {"timeout_attempts": 1} if i % 10 == 3 else None
        tasks.append(delay(f"job_{i + 1:02d}", 2, fault, timeout_seconds=5))
    tasks.append(
        {"name": "finish", "task_type": "PYTHON_OPERATION", "configuration": {"operation": "summarize_upstream"}}
    )
    jobs = [t["name"] for t in tasks[1:-1]]
    return definition(
        "Resilience: injected faults and a killed worker",
        "Transient errors and timeouts are injected on purpose, and one worker process was killed mid-run.",
        tasks,
        [(j, "start") for j in jobs] + [("finish", j) for j in jobs],
    )


def failure() -> dict:
    tasks = [
        delay("extract", 0.5),
        delay("load_orders", 0.5),
        delay("load_payments", 0.5, {"fail_attempts": 1, "error": "permanent"}),
        delay("reconcile", 0.5),
        delay("publish_orders", 0.5),
    ]
    return definition(
        "Failure isolation: one branch fails",
        "A permanent error is injected into load_payments: only its dependents are skipped.",
        tasks,
        [
            ("load_orders", "extract"),
            ("load_payments", "extract"),
            ("reconcile", "load_orders"),
            ("reconcile", "load_payments"),
            ("publish_orders", "load_orders"),
        ],
    )


def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument("--api", required=True)
    p.add_argument("--token", default="")
    p.add_argument("--kill-command", help="run 3 s into the resilience run; should kill one busy worker")
    args = p.parse_args()
    call = Client(args.api.rstrip("/"), args.token)
    if call("GET", "/executions?limit=1")["total"]:
        raise SystemExit("this stack already has executions; record from a fresh one")

    def run(wf: str, mode: str, limit: int = 10, kill: str | None = None) -> None:
        ex = call("POST", f"/workflows/{wf}/execute", {"mode": mode, "concurrency_limit": limit})
        if kill:
            time.sleep(3)
            subprocess.run(kill, shell=True, check=True)
        deadline = time.time() + 300
        while (state := call("GET", f"/executions/{ex['id']}"))["status"] not in TERMINAL:
            if time.time() > deadline:
                raise SystemExit(f"{ex['id']} did not finish")
            time.sleep(0.5)
        print(f"{state['workflow_name']:<50} {mode:<10} {state['status']:<9} {state['duration_ms']} ms", flush=True)

    speedup = json.loads((ROOT / "backend" / "samples" / "parallel_speedup_demo.json").read_text(encoding="utf-8"))
    ids = {"customer": call("GET", "/workflows?search=Customer")["items"][0]["id"]}
    for key, d in (
        ("showcase", showcase_definition()),
        ("speedup", speedup),
        ("resilience", resilience()),
        ("failure", failure()),
    ):
        ids[key] = call("POST", "/workflows/import", d)["id"]
    validations = {wf: call("POST", f"/workflows/{wf}/validate") for wf in ids.values()}

    run(ids["customer"], "SEQUENTIAL")
    run(ids["customer"], "PARALLEL")
    run(ids["failure"], "PARALLEL")
    run(ids["resilience"], "PARALLEL", kill=args.kill_command)
    run(ids["speedup"], "SEQUENTIAL")
    run(ids["speedup"], "PARALLEL")
    run(ids["showcase"], "PARALLEL")

    if OUT.exists():
        shutil.rmtree(OUT)

    def save(path: str, data: object) -> None:
        f = OUT / path
        f.parent.mkdir(parents=True, exist_ok=True)
        f.write_bytes(json.dumps(data, separators=(",", ":")).encode())

    save("meta.json", {"captured_at": datetime.now(UTC).isoformat()})
    for name, path in (
        ("health", "/health"),
        ("workers", "/workers"),
        ("task-types", "/task-types"),
        ("summary", "/metrics/summary?hours=24"),
        ("benchmarks", "/metrics/benchmarks"),
        ("coverage", "/metrics/coverage"),
    ):
        save(f"{name}.json", call("GET", path))
    save("workflows.json", call.pages("/workflows", 100))
    executions = call.pages("/executions", 100)
    save("executions.json", executions)
    for wf in ids.values():
        save(f"workflows/{wf}.json", call("GET", f"/workflows/{wf}"))
        save(f"workflows/{wf}.export.json", call("GET", f"/workflows/{wf}/export"))
        save(f"workflows/{wf}.validate.json", validations[wf])
    for ex in executions:
        save(f"executions/{ex['id']}.tasks.json", call("GET", f"/executions/{ex['id']}/tasks"))
        save(f"executions/{ex['id']}.logs.json", call.pages(f"/executions/{ex['id']}/logs", 500))
    size = sum(f.stat().st_size for f in OUT.rglob("*.json"))
    print(f"recorded {len(executions)} executions, {size / 1024:.0f} KB in {OUT.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
