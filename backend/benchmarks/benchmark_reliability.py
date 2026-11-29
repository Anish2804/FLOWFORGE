"""FIXED TARGET 4 — >=99% successful completion of eligible task executions under controlled faults.

Eligible task execution: every task execution in the reliability workflows (source, 100 effect tasks,
sink per workflow). None of them is configured to fail permanently, so every one of them should be
able to succeed through retries/recovery. A separate control workflow contains tasks configured to
fail permanently; it is reported separately and is not part of the eligible population.

Injected faults (deterministic, seeded):
  transient errors (1 or 2 failing attempts), timeouts on the first attempt, real worker process
  crashes (os._exit in the prefork child), duplicate Celery messages for in-flight attempts, and
  SIGKILL of whole worker processes (main + child) while tasks run.

Requires the stack started with FAULT_INJECTION_ENABLED=true (see backend/benchmarks/README.md).

    python -m benchmarks.benchmark_reliability --workflows 5 --tasks 100 --kill-workers 2
"""

from __future__ import annotations

import argparse
import os
import random
import signal
import subprocess
import threading
import time
import uuid
from collections import Counter
from pathlib import Path
from typing import Any

from sqlalchemy import func, select

from benchmarks.common import Api, environment, save

ROOT = Path(__file__).resolve().parents[2]
RUN_DIR = ROOT / "backend" / ".run"


def build_workflow(n: int, rng: random.Random) -> tuple[list[dict[str, Any]], list[tuple[str, str]], Counter[str]]:
    plan: Counter[str] = Counter()
    tasks = [{"name": "source", "task_type": "DELAY", "configuration": {"seconds": 0}}]
    for i in range(n):
        r = rng.random()
        fault: dict[str, Any] | None
        if r < 0.15:
            fault, kind = {"fail_attempts": 1}, "transient_1"
        elif r < 0.20:
            fault, kind = {"fail_attempts": 2}, "transient_2"
        elif r < 0.25:
            fault, kind = {"timeout_attempts": 1}, "timeout"
        elif r < 0.27:
            fault, kind = {"crash_attempts": 1}, "crash"
        else:
            fault, kind = None, "none"
        plan[kind] += 1
        cfg: dict[str, Any] = {"operation": "record_side_effect", "params": {"label": f"e{i}"}}
        if fault:
            cfg["fault_injection"] = fault
        tasks.append(
            {
                "name": f"e{i:03d}",
                "task_type": "PYTHON_OPERATION",
                "configuration": cfg,
                "timeout_seconds": 2,
                "max_retries": 3,
            }
        )
    tasks.append(
        {"name": "sink", "task_type": "PYTHON_OPERATION", "configuration": {"operation": "summarize_upstream"}}
    )
    edges = [(f"e{i:03d}", "source") for i in range(n)] + [("sink", f"e{i:03d}") for i in range(n)]
    return tasks, edges, plan


class DuplicateInjector(threading.Thread):
    """Publishes a second copy of the message for in-flight attempts (duplicate dispatch)."""

    def __init__(self, api: Api, execution_ids: list[str], limit: int) -> None:
        super().__init__(daemon=True)
        self.api, self.execution_ids, self.limit = api, execution_ids, limit
        self.sent: set[tuple[str, int]] = set()
        self.stop = threading.Event()

    def run(self) -> None:
        from app.workers.celery_app import RUN_TASK, celery_app

        rng = random.Random(7)
        while not self.stop.is_set() and len(self.sent) < self.limit:
            for ex_id in self.execution_ids:
                for t in self.api.tasks(ex_id):
                    key = (t["id"], t["attempt_number"])
                    if t["status"] in ("QUEUED", "RUNNING") and key not in self.sent and rng.random() < 0.3:
                        celery_app.send_task(RUN_TASK, args=[t["id"], t["attempt_number"]], time_limit=60)
                        self.sent.add(key)
            self.stop.wait(0.3)


def kill_worker(name: str) -> int | None:
    pid_file = RUN_DIR / f"{name}.pid"
    if not pid_file.exists():
        return None
    pid = int(pid_file.read_text())
    try:
        os.killpg(os.getpgid(pid), signal.SIGKILL)  # main process AND its prefork child, no cleanup
    except ProcessLookupError:
        return None
    return pid


def main() -> int:
    p = argparse.ArgumentParser()
    p.add_argument("--workflows", type=int, default=5)
    p.add_argument("--tasks", type=int, default=100)
    p.add_argument("--kill-workers", type=int, default=2)
    p.add_argument("--duplicates", type=int, default=60)
    p.add_argument("--seed", type=int, default=42)
    args = p.parse_args()

    api = Api()
    env = environment(api)
    rng = random.Random(args.seed)
    plan_total: Counter[str] = Counter()
    wf_ids = []
    for w in range(args.workflows):
        tasks, edges, plan = build_workflow(args.tasks, rng)
        plan_total += plan
        wf_ids.append(api.import_workflow(f"bench-reliability-{w}", tasks, edges)["id"])
    control_tasks = [
        {
            "name": f"perm{i}",
            "task_type": "DELAY",
            "configuration": {"seconds": 0, "fault_injection": {"fail_attempts": 1, "error": "permanent"}},
            "max_retries": 3,
        }
        for i in range(5)
    ]
    control_wf = api.import_workflow("bench-reliability-permanent-control", control_tasks, [])["id"]

    started = time.monotonic()
    exec_ids = [api.execute(wf, "PARALLEL", concurrency=20)["id"] for wf in wf_ids]
    control_ex = api.execute(control_wf, "PARALLEL")["id"]
    injector = DuplicateInjector(api, exec_ids, args.duplicates)
    injector.start()

    killed = []
    time.sleep(3)
    for i in range(args.kill_workers):
        name = f"worker-{(i * 4) + 2:02d}"
        pid = kill_worker(name)
        killed.append({"worker": name, "pid": pid, "at_s": round(time.monotonic() - started, 2)})
        print(f"SIGKILL {name} (pid {pid})")
        time.sleep(1.5)
    time.sleep(3)
    subprocess.run([str(ROOT / "scripts" / "stack.sh"), "start", "10"], check=False, capture_output=True)
    print("restarted killed workers")

    finals = [api.wait(e, timeout=900) for e in exec_ids]
    injector.stop.set()
    control = api.wait(control_ex)
    elapsed = time.monotonic() - started

    # ---------------- evidence
    status_counts: Counter[str] = Counter()
    attempt_counts: Counter[str] = Counter()
    retries = 0
    effect_tasks_completed = 0
    for ex in exec_ids:
        for t in api.tasks(ex):
            status_counts[t["status"]] += 1
            retries += max(0, t["attempt_number"] - 1)
            attempt_counts.update(a["status"] for a in t["attempts"])
            if t["status"] == "COMPLETED" and t["task_name"].startswith("e"):
                effect_tasks_completed += 1
    dup_ignored = sum(api.get(f"/executions/{ex}/logs", limit=1, offset=0, level="DEBUG")["total"] for ex in exec_ids)

    from app.database.session import session_scope
    from app.models import TaskExecution, TaskSideEffect

    ids = [uuid.UUID(e) for e in exec_ids]
    with session_scope() as s:
        effects = (
            s.scalar(
                select(func.count())
                .select_from(TaskSideEffect)
                .join(TaskExecution, TaskExecution.id == TaskSideEffect.task_execution_id)
                .where(TaskExecution.workflow_execution_id.in_(ids))
            )
            or 0
        )
        effect_tasks_with_effect = (
            s.scalar(
                select(func.count(func.distinct(TaskSideEffect.task_execution_id)))
                .join(TaskExecution, TaskExecution.id == TaskSideEffect.task_execution_id)
                .where(TaskExecution.workflow_execution_id.in_(ids))
            )
            or 0
        )

    eligible = sum(status_counts.values())
    completed = status_counts["COMPLETED"]
    reliability = completed / eligible * 100 if eligible else 0.0
    control_tasks_state = api.tasks(control_ex)
    results = {
        "eligible_definition": "all task executions of the reliability workflows (none configured to fail "
        "permanently); permanent-failure control tasks reported separately",
        "eligible_task_executions": eligible,
        "successful_completions": completed,
        "failed_terminal": status_counts["FAILED"],
        "skipped": status_counts["SKIPPED"],
        "other_states": {k: v for k, v in status_counts.items() if k not in ("COMPLETED", "FAILED", "SKIPPED")},
        "reliability_percent": round(reliability, 3),
        "target_percent": 99.0,
        "target_met": reliability >= 99.0,
        "execution_statuses": Counter(f["status"] for f in finals),
        "retry_attempts": retries,
        "attempt_outcomes": dict(attempt_counts),
        "injected_fault_plan": dict(plan_total),
        "duplicate_messages_injected": len(injector.sent),
        "duplicate_deliveries_ignored": dup_ignored,
        "workers_killed": killed,
        "side_effects": {
            "effect_tasks_completed": effect_tasks_completed,
            "side_effect_rows": effects,
            "distinct_tasks_with_effect": effect_tasks_with_effect,
            "duplicate_side_effects": effects - effect_tasks_with_effect,
            "exactly_one_per_completed_task": effects == effect_tasks_with_effect == effect_tasks_completed,
        },
        "permanent_failure_control": {
            "tasks": len(control_tasks_state),
            "failed": sum(1 for t in control_tasks_state if t["status"] == "FAILED"),
            "attempts_each": sorted({t["attempt_number"] for t in control_tasks_state}),
            "execution_status": control["status"],
        },
        "wall_time_s": round(elapsed, 2),
        "execution_ids": exec_ids,
        "environment": env,
    }
    save(
        f"Reliability ({eligible} eligible task executions)",
        "reliability",
        {
            "workflows": args.workflows,
            "tasks_per_workflow": args.tasks,
            "kill_workers": args.kill_workers,
            "duplicates": args.duplicates,
            "seed": args.seed,
        },
        results,
    )
    print({k: v for k, v in results.items() if k not in ("environment", "execution_ids")})
    return 0 if results["target_met"] and results["side_effects"]["exactly_one_per_completed_task"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
