"""Recovery scenarios on the real stack.

A. Worker interruption: SIGKILL several workers while they run tasks. Measures how many attempts
   were recovered from expired leases and the time from kill to the replacement attempt starting.
B. Control-plane restart: stop the scheduler and restart the API while an execution is running.
   Workers keep advancing the DAG (advance() runs after every task), so the execution must still finish.

    python -m benchmarks.benchmark_recovery
"""

from __future__ import annotations

import os
import signal
import subprocess
import time
from datetime import UTC, datetime
from itertools import pairwise
from pathlib import Path

from benchmarks.benchmark_workflow_size import wait_healthy
from benchmarks.common import Api, environment, parse_ts, save

ROOT = Path(__file__).resolve().parents[2]
RUN = ROOT / "backend" / ".run"
STACK = str(ROOT / "scripts" / "stack.sh")


def running_workers(api: Api, ex_id: str) -> dict[str, str]:
    return {t["worker_id"]: t["task_name"] for t in api.tasks(ex_id) if t["status"] == "RUNNING"}


def scenario_worker_kill(api: Api, kills: int) -> dict:
    tasks = [
        {"name": f"long{i:02d}", "task_type": "DELAY", "configuration": {"seconds": 6}, "max_retries": 2}
        for i in range(10)
    ]
    wf = api.import_workflow("bench-recovery-kill", tasks, [])
    ex = api.execute(wf["id"], "PARALLEL", concurrency=10)
    deadline = time.monotonic() + 20
    while len(running_workers(api, ex["id"])) < 10 and time.monotonic() < deadline:
        time.sleep(0.2)
    victims = sorted(running_workers(api, ex["id"]))[:kills]
    kill_time = datetime.now(UTC)
    for w in victims:
        pid = int((RUN / f"{w}.pid").read_text())
        os.killpg(os.getpgid(pid), signal.SIGKILL)
    final = api.wait(ex["id"], timeout=300)
    subprocess.run([STACK, "start", "10"], capture_output=True)  # bring the killed workers back
    lost, recovery_delays = 0, []
    for t in api.tasks(ex["id"]):
        attempts = t["attempts"]
        for prev, nxt in pairwise(attempts):
            if prev["status"] == "LOST":
                lost += 1
                recovery_delays.append((parse_ts(nxt["started_at"]) - kill_time).total_seconds())
    return {
        "workers_killed": victims,
        "execution_status": final["status"],
        "lost_attempts_recovered": lost,
        "seconds_from_kill_to_replacement_start": sorted(round(d, 2) for d in recovery_delays),
        "all_tasks_completed": all(t["status"] == "COMPLETED" for t in api.tasks(ex["id"])),
        "pass": final["status"] == "COMPLETED" and lost == len(victims),
    }


def scenario_control_plane_restart(api: Api) -> dict:
    tasks = [{"name": f"t{i:02d}", "task_type": "DELAY", "configuration": {"seconds": 1}} for i in range(30)]
    edges = [(f"t{i:02d}", f"t{i - 5:02d}") for i in range(5, 30)]  # 5 chains of 6
    wf = api.import_workflow("bench-recovery-restart", tasks, edges)
    ex = api.execute(wf["id"], "PARALLEL", concurrency=5)
    time.sleep(1.5)
    sched_pid = int((RUN / "scheduler.pid").read_text())
    os.kill(sched_pid, signal.SIGTERM)  # scheduler down for the rest of the run
    subprocess.run([STACK, "restart-api"], check=True, capture_output=True)
    wait_healthy()
    api2 = Api()
    final = api2.wait(ex["id"], timeout=120)
    subprocess.run([STACK, "start", "10"], capture_output=True)  # restore the scheduler
    return {
        "scheduler_stopped": True,
        "api_restarted": True,
        "execution_status": final["status"],
        "duration_ms": final["duration_ms"],
        "pass": final["status"] == "COMPLETED",
    }


def main() -> int:
    api = Api()
    env = environment(api)
    a = scenario_worker_kill(api, kills=3)
    print("worker kill:", a)
    time.sleep(5)
    b = scenario_control_plane_restart(api)
    print("control-plane restart:", b)
    results = {
        "worker_interruption": a,
        "control_plane_restart": b,
        "target_met": a["pass"] and b["pass"],
        "environment": env,
    }
    save("Recovery scenarios", "recovery", {"kills": 3}, results)
    return 0 if results["target_met"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
