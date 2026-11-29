# Benchmarks

Every benchmark drives the system through its public HTTP API against a running stack. Each one writes
a JSON result to `results/` and records a row in `benchmark_runs`, which the UI's Benchmark Center reads.
Raw result files are never edited by hand.

## Setup (WSL / Linux, repository root)

```bash
make infra migrate                       # dev PostgreSQL + Redis, schema
scripts/start_benchmark_stack.sh 10      # API + scheduler + 10 workers; saves the config to backend/.run/stack.env
```

The benchmark stack uses `FAULT_INJECTION_ENABLED=true` (the reliability benchmark needs it),
`LEASE_SECONDS=10`, `HEARTBEAT_SECONDS=2`, `SWEEP_INTERVAL_SECONDS=1`, and `QUEUE_STALE_SECONDS=30`.
Workers restarted during a run (for example after a SIGKILL) reuse the same saved configuration.

## Scripts

| Script | Target | Command |
|---|---|---|
| `benchmark_workflow_size.py` | 100+ tasks | `scripts/ff.sh python -m benchmarks.benchmark_workflow_size` (restarts the API to prove persistence) |
| `benchmark_workers.py` | 10+ workers | `scripts/ff.sh python -m benchmarks.benchmark_workers --tasks 100 --seconds 1.0` |
| `benchmark_sequential_parallel.py` | ≥30% | `scripts/ff.sh python -m benchmarks.benchmark_sequential_parallel --workload io --runs 10` (and `--workload cpu`) |
| `benchmark_reliability.py` | ≥99% | `scripts/ff.sh python -m benchmarks.benchmark_reliability --workflows 5 --tasks 100 --kill-workers 2` |
| `benchmark_recovery.py` | recovery | `scripts/ff.sh python -m benchmarks.benchmark_recovery` |
| `generate_benchmark_report.py` | report | `scripts/ff.sh python -m benchmarks.generate_benchmark_report` → `docs/BENCHMARKS.md` |
| `locustfile.py` | API load | `scripts/ff.sh locust -f benchmarks/locustfile.py --host http://localhost:8000 --headless -u 30 -r 5 -t 2m --csv benchmarks/results/locust` |

`make bench` runs all of them in order. Methodology and results are in [`docs/BENCHMARKS.md`](../../docs/BENCHMARKS.md).
