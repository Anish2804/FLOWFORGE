"""FIXED TARGET 2 — 10+ independent workers actually process tasks.

Workload: source -> N independent DELAY tasks -> sink, PARALLEL mode.
Evidence: online worker registry, distinct worker_id per attempt, per-worker counts, maximum observed
concurrency computed from attempt [start, end) intervals.

    python -m benchmarks.benchmark_workers --tasks 100 --seconds 1.0 --min-workers 10
"""

from __future__ import annotations

import argparse
from collections import Counter

from benchmarks.common import Api, attempt_spans, environment, fanout_workflow, max_concurrency, save


def main() -> int:
    p = argparse.ArgumentParser()
    p.add_argument("--tasks", type=int, default=100)
    p.add_argument("--seconds", type=float, default=1.0)
    p.add_argument("--min-workers", type=int, default=10)
    args = p.parse_args()

    api = Api()
    env = environment(api)
    online = env["online_workers"]
    print(f"online workers: {online} {env['worker_ids']}")
    tasks, edges = fanout_workflow(args.tasks, {"task_type": "DELAY", "configuration": {"seconds": args.seconds}})
    wf = api.import_workflow(f"bench-workers-{args.tasks}", tasks, edges)
    ex = api.run(wf["id"], "PARALLEL", concurrency=max(args.min_workers, online) * 2)
    tlist = api.tasks(ex["id"])
    spans = attempt_spans(tlist)
    per_worker = Counter(w for w, _, _ in spans)
    concurrency = max_concurrency([(s, e) for _, s, e in spans])
    results = {
        "execution_id": ex["id"],
        "status": ex["status"],
        "total_tasks": ex["total_tasks"],
        "duration_ms": ex["duration_ms"],
        "configured_min_workers": args.min_workers,
        "online_workers": online,
        "unique_workers_used": len(per_worker),
        "tasks_per_worker": dict(sorted(per_worker.items())),
        "max_observed_concurrency": concurrency,
        "environment": env,
    }
    results["target_met"] = (
        ex["status"] == "COMPLETED" and len(per_worker) >= args.min_workers and concurrency >= args.min_workers
    )
    save(
        f"{len(per_worker)} workers, {args.tasks} parallel tasks",
        "workers",
        {"tasks": args.tasks, "task_seconds": args.seconds, "workflow_tasks": ex["total_tasks"]},
        results,
    )
    print({k: v for k, v in results.items() if k != "environment"})
    return 0 if results["target_met"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
