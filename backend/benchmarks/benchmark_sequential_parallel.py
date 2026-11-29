"""FIXED TARGET 3 — parallel median execution time at least 30% lower than sequential.

Same workflow definition (one workflow, executed in both modes), same inputs, warm-up runs discarded,
>=10 measured runs per mode interleaved (SEQ, PAR, SEQ, PAR, ...) so drift affects both equally.
Duration = server-side execution duration (first task queued -> execution finished).

Workloads:
  io   — DELAY tasks (stand-in for I/O-bound work such as HTTP calls)
  cpu  — PYTHON_OPERATION cpu_work (repeated SHA-256; CPU-bound, limited by physical cores)

    python -m benchmarks.benchmark_sequential_parallel --workload io --tasks 20 --runs 10
"""

from __future__ import annotations

import argparse

from benchmarks.common import Api, describe_stats, environment, fanout_workflow, save

WORKLOADS = {
    "io": lambda a: {"task_type": "DELAY", "configuration": {"seconds": a.seconds}},
    "cpu": lambda a: {
        "task_type": "PYTHON_OPERATION",
        "configuration": {"operation": "cpu_work", "params": {"iterations": a.iterations}},
    },
}


def main() -> int:
    p = argparse.ArgumentParser()
    p.add_argument("--workload", choices=WORKLOADS, default="io")
    p.add_argument("--tasks", type=int, default=20, help="independent tasks between source and sink")
    p.add_argument("--seconds", type=float, default=0.5, help="io: duration of each DELAY task")
    p.add_argument("--iterations", type=int, default=400_000, help="cpu: hashing iterations per task")
    p.add_argument("--runs", type=int, default=10)
    p.add_argument("--warmup", type=int, default=1)
    args = p.parse_args()
    if args.runs < 10:
        raise SystemExit("methodology requires at least 10 measured runs per mode")

    api = Api()
    env = environment(api)
    tasks, edges = fanout_workflow(args.tasks, WORKLOADS[args.workload](args))
    wf = api.import_workflow(f"bench-seqpar-{args.workload}-{args.tasks}", tasks, edges)
    concurrency = max(1, env["online_workers"])

    def once(mode: str) -> float:
        ex = api.run(wf["id"], mode, concurrency=concurrency if mode == "PARALLEL" else None)
        if ex["status"] != "COMPLETED":
            raise RuntimeError(f"{mode} run {ex['id']} ended {ex['status']}")
        return ex["duration_ms"] / 1000.0

    for i in range(args.warmup):
        print(f"warm-up {i + 1}: seq={once('SEQUENTIAL'):.2f}s par={once('PARALLEL'):.2f}s")
    seq: list[float] = []
    par: list[float] = []
    for i in range(args.runs):
        seq.append(once("SEQUENTIAL"))
        par.append(once("PARALLEL"))
        print(f"run {i + 1:2d}: seq={seq[-1]:.3f}s par={par[-1]:.3f}s")

    s, q = describe_stats(seq), describe_stats(par)
    improvement = (s["median"] - q["median"]) / s["median"] * 100
    results = {
        "workflow_id": wf["id"],
        "workload": args.workload,
        "workflow_tasks": len(tasks),
        "independent_tasks": args.tasks,
        "dependency_structure": "source -> N independent tasks -> sink",
        "task_definition": WORKLOADS[args.workload](args),
        "worker_count": env["online_workers"],
        "parallel_concurrency_limit": concurrency,
        "sequential_runs_s": seq,
        "parallel_runs_s": par,
        "sequential": s,
        "parallel": q,
        "improvement_percent": round(improvement, 2),
        "speedup_x": round(s["median"] / q["median"], 2),
        "target_percent": 30.0,
        "target_met": improvement >= 30.0,
        "environment": env,
    }
    save(
        f"Sequential vs parallel ({args.workload}, {len(tasks)} tasks)",
        "sequential_parallel",
        {
            "workload": args.workload,
            "tasks": args.tasks,
            "runs": args.runs,
            "warmup": args.warmup,
            "seconds": args.seconds,
            "iterations": args.iterations,
        },
        results,
    )
    print(
        f"sequential median {s['median']:.3f}s, parallel median {q['median']:.3f}s, "
        f"improvement {improvement:.1f}% (target 30%) -> {'PASS' if results['target_met'] else 'FAIL'}"
    )
    return 0 if results["target_met"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
