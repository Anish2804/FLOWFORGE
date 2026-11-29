# Benchmarks

All numbers below come from the raw JSON files in `backend/benchmarks/results/`. The results section is
generated from those files by `python -m benchmarks.generate_benchmark_report`; nothing is typed in by hand.
How to reproduce: [backend/benchmarks/README.md](../backend/benchmarks/README.md) (`make bench`).

## Machine and software

- Laptop: Intel Core i5-1135G7 (4 cores / 8 threads, 2.4 GHz), 7.8 GB RAM, Windows 11 + WSL2 (Ubuntu);
  WSL sees 8 logical CPUs and about 3.8 GB RAM.
- Python 3.14, FastAPI, Celery 5.7 (Redis broker), SQLAlchemy 2.1, psycopg 3.3, PostgreSQL 16 and Redis 7
  in Docker. Exact versions are recorded in each result file under `environment`.
- Stack: 1 API process (2 uvicorn workers), 1 scheduler, **10 independent Celery worker processes**
  (prefork pool, concurrency 1, prefetch 1), started by `scripts/start_benchmark_stack.sh`.
- The API, workers and database all share the same laptop, so the benchmark measures the whole system
  under contention, not an idealised cluster.

## Methodology (fixed)

| Target | Workload | Measurement |
|---|---|---|
| **100+ tasks** | Layered DAG: 10 layers × 15 tasks (150 tasks, 263 edges); each task depends on 1–3 tasks of the previous layer; mix of DELAY 0.05 s, fibonacci and hash_text operations | Tasks and edges persisted; validation (no cycles, full topological order); every task terminal and COMPLETED with a persisted result; the API is then restarted and the execution history re-read and compared |
| **10+ workers** | source → 100 independent DELAY 1 s tasks → sink (102 tasks), PARALLEL | Online worker registry; distinct `worker_id` per attempt; tasks per worker; **maximum observed concurrency**, computed from attempt `[start, end)` intervals in the database |
| **≥30% improvement** | One workflow, source → 20 independent tasks → sink, run in both modes. I/O-bound: DELAY 0.5 s. CPU-bound: `cpu_work` 400k SHA-256 rounds | 1 warm-up per mode (discarded), then 10 measured runs per mode, interleaved SEQ/PAR. Duration = server-side `duration_ms` (first task queued → execution finished). `improvement = (seq_median − par_median) / seq_median × 100` |
| **≥99% reliability** | 5 workflows × (source + 100 effect tasks + sink) = 510 task executions, run concurrently. Each effect task records an idempotent side effect | See *Eligible population* below |

### Eligible population (reliability)

Every task execution in the five reliability workflows counts as eligible. None of them is configured
to fail permanently, so each should be able to succeed through retries and recovery. Faults are
injected deterministically (seed 42) per task:

- 15% fail on attempt 1 (transient)
- 5% fail on attempts 1–2 (transient)
- 5% time out on attempt 1 (task timeout 2 s)
- 2% crash the worker process (`os._exit`) on attempt 1

All tasks have `max_retries = 3`. While the run is in progress, the benchmark also:

- publishes about 60 **duplicate Celery messages** for in-flight attempts
- **SIGKILLs two whole worker processes** (main process and child), then restarts them

A separate control workflow of 5 tasks configured to fail **permanently** checks that permanent errors
are not retried. It is reported separately and is **not** part of the denominator. Failed, skipped or
otherwise unfinished eligible tasks all count against reliability.

## Bottlenecks and optimisation notes

- **Per-task scheduling overhead.** For the I/O workload, sequential mode takes about 11.9 s for
  22 tasks with 10 s of actual work. That is about 85 ms of overhead per task: DB commit → Redis
  publish → worker claim → finalize → `advance()`. Two choices keep it low:
  - Dependents are scheduled by the worker that just finished, with no polling loop.
  - Workers prefetch only one message, so an idle worker always gets the next task.
- **Parallel wave latency.** With 10 workers, the 102-task fan-out takes about 12.9 s for 10 s of
  work. The extra 0.2–0.3 s per wave of 10 tasks is the claim/finalize/advance round trip. The
  per-execution row lock serialises `advance()` calls, which is cheap at this scale. It would be the
  first thing to shard for executions with thousands of concurrent tasks.
- **CPU-bound speed-up is capped by cores.** The laptop has 4 physical cores and 8 threads, so 10 CPU-bound
  processes cannot run 10× faster. The measured speed-up is about 4.5×, which is the honest ceiling on
  this machine.
- **Crash recovery time** is bounded by `LEASE_SECONDS` (10 s in the benchmark stack) plus the sweep
  interval. Replacement attempts started about 10.7 s after a worker was killed. Shorter leases
  recover faster but generate more heartbeat writes.

## History, including failed runs

The first reliability run (`reliability_20261129T113858Z.json`) measured **89.02%** and **failed**.
Cause: the benchmark restarted the two killed workers through `scripts/stack.sh`, which did not pass
`FAULT_INJECTION_ENABLED=true` to them. Those two workers then rejected every fault-injected task
configuration at execution time, which failed 51 tasks permanently.

This was a configuration-drift bug in the tooling, not in the engine's retry or recovery logic.
Fixes:

- `stack.sh` now saves the stack configuration and reapplies it to every restarted process.
- A configuration rejected at execution time is classified explicitly as `invalid_configuration`.

The run was repeated with identical parameters and seed. The failed result file is kept and listed
below.

## Limitations

- Single-machine measurements on WSL2. Absolute times depend on hardware, and production clusters would
  add network latency between components.
- DELAY tasks stand in for I/O-bound work such as HTTP calls; the CPU workload shows the core-bound case.
- Reliability is measured under the injected faults listed above. It does not cover broker or database
  failures (Redis and PostgreSQL were kept running) or retry budgets smaller than the injected faults.

<!-- RESULTS:START -->
## Measured results

_Generated by `python -m benchmarks.generate_benchmark_report`._

| Metric | Target | Actual (latest run) | Result | Evidence |
|---|---|---|---|---|
| Workflow size | 100+ tasks | 150 tasks / 263 edges, 150 completed, history intact after API restart: True | **PASS** | [`workflow_size_20261129T123722Z.json`](../backend/benchmarks/results/workflow_size_20261129T123722Z.json) |
| Worker count | 10+ | 10 workers executed tasks; max observed concurrency 10 | **PASS** | [`workers_20261129T123740Z.json`](../backend/benchmarks/results/workers_20261129T123740Z.json) |
| Parallel improvement (I/O-bound) | ≥30% | 87.77% (median 11.627 s → 1.422 s) | **PASS** | [`sequential_parallel_20261129T124011Z.json`](../backend/benchmarks/results/sequential_parallel_20261129T124011Z.json) |
| Parallel improvement (CPU-bound) | ≥30% | 76.62% (median 6.249 s → 1.461 s) | **PASS** | [`sequential_parallel_20261129T124147Z.json`](../backend/benchmarks/results/sequential_parallel_20261129T124147Z.json) |
| Reliability | ≥99% | 100.0% (510/510 eligible) | **PASS** | [`reliability_20261129T124237Z.json`](../backend/benchmarks/results/reliability_20261129T124237Z.json) |
| Recovery (supporting) | interrupted work recovers | 3 lost attempts recovered; control-plane restart: COMPLETED | **PASS** | [`recovery_20261129T124308Z.json`](../backend/benchmarks/results/recovery_20261129T124308Z.json) |

### Sequential vs parallel — per-run durations

**I/O-bound** — 22 tasks (source -> N independent tasks -> sink), task: `{"task_type": "DELAY", "configuration": {"seconds": 0.5}}`, 10 workers, 10 measured runs per mode (after warm-up, interleaved).

| Mode | Median (s) | Mean (s) | Std dev (s) | Min | Max | Runs (s) |
|---|---|---|---|---|---|---|
| Sequential | 11.627 | 11.642 | 0.083 | 11.522 | 11.836 | 11.84, 11.66, 11.61, 11.63, 11.69, 11.52, 11.58, 11.67, 11.62, 11.61 |
| Parallel | 1.422 | 1.435 | 0.045 | 1.375 | 1.520 | 1.48, 1.38, 1.40, 1.52, 1.40, 1.48, 1.41, 1.43, 1.45, 1.42 |

Improvement: **87.77%** (speed-up 8.17x).

**CPU-bound** — 22 tasks (source -> N independent tasks -> sink), task: `{"task_type": "PYTHON_OPERATION", "configuration": {"operation": "cpu_work", "params": {"iterations": 400000}}}`, 10 workers, 10 measured runs per mode (after warm-up, interleaved).

| Mode | Median (s) | Mean (s) | Std dev (s) | Min | Max | Runs (s) |
|---|---|---|---|---|---|---|
| Sequential | 6.249 | 6.359 | 0.423 | 5.939 | 7.326 | 6.21, 6.41, 6.71, 5.94, 7.33, 6.55, 6.29, 5.94, 6.20, 6.02 |
| Parallel | 1.461 | 1.596 | 0.235 | 1.395 | 2.017 | 1.89, 1.40, 1.54, 1.87, 2.02, 1.46, 1.46, 1.40, 1.46, 1.46 |

Improvement: **76.62%** (speed-up 4.28x).

### Reliability — fault injection detail (latest run)

- Eligible population: all task executions of the reliability workflows (none configured to fail permanently); permanent-failure control tasks reported separately.
- Injected fault plan (per task): `{"none": 355, "transient_1": 68, "timeout": 41, "transient_2": 21, "crash": 15}`; duplicate messages injected: 61; workers SIGKILLed: worker-02, worker-06.
- Outcomes: 510 completed, 0 failed, 0 skipped; retry attempts 166; attempt outcomes `{"SUCCEEDED": 510, "FAILED": 110, "TIMEOUT": 40, "LOST": 16}`; duplicate deliveries ignored 75.
- Side effects: 500 rows for 500 completed effect tasks; duplicates 0 (exactly once per task: True).
- Permanent-failure control (reported separately, not in the denominator): 5/5 failed after attempts [1] (no retries for permanent errors).

### All recorded runs

| Raw file | Benchmark | Result |
|---|---|---|
| [`recovery_20261129T114324Z.json`](../backend/benchmarks/results/recovery_20261129T114324Z.json) | Recovery scenarios | **PASS** |
| [`recovery_20261129T124308Z.json`](../backend/benchmarks/results/recovery_20261129T124308Z.json) | Recovery scenarios | **PASS** |
| [`reliability_20261129T113858Z.json`](../backend/benchmarks/results/reliability_20261129T113858Z.json) | Reliability (510 eligible task executions) | **FAIL** |
| [`reliability_20261129T114153Z.json`](../backend/benchmarks/results/reliability_20261129T114153Z.json) | Reliability (510 eligible task executions) | **PASS** |
| [`reliability_20261129T124237Z.json`](../backend/benchmarks/results/reliability_20261129T124237Z.json) | Reliability (510 eligible task executions) | **PASS** |
| [`sequential_parallel_20261129T113543Z.json`](../backend/benchmarks/results/sequential_parallel_20261129T113543Z.json) | Sequential vs parallel (io, 22 tasks) | **PASS** |
| [`sequential_parallel_20261129T113727Z.json`](../backend/benchmarks/results/sequential_parallel_20261129T113727Z.json) | Sequential vs parallel (cpu, 22 tasks) | **PASS** |
| [`sequential_parallel_20261129T124011Z.json`](../backend/benchmarks/results/sequential_parallel_20261129T124011Z.json) | Sequential vs parallel (io, 22 tasks) | **PASS** |
| [`sequential_parallel_20261129T124147Z.json`](../backend/benchmarks/results/sequential_parallel_20261129T124147Z.json) | Sequential vs parallel (cpu, 22 tasks) | **PASS** |
| [`workers_20261129T113235Z.json`](../backend/benchmarks/results/workers_20261129T113235Z.json) | 10 workers, 100 parallel tasks | **PASS** |
| [`workers_20261129T123740Z.json`](../backend/benchmarks/results/workers_20261129T123740Z.json) | 10 workers, 100 parallel tasks | **PASS** |
| [`workflow_size_20261129T114250Z.json`](../backend/benchmarks/results/workflow_size_20261129T114250Z.json) | Workflow size (150 tasks) | **PASS** |
| [`workflow_size_20261129T123722Z.json`](../backend/benchmarks/results/workflow_size_20261129T123722Z.json) | Workflow size (150 tasks) | **PASS** |

### Environment (latest run)

```json
{
  "timestamp_utc": "2026-11-29T12:36:55.860689+00:00",
  "platform": "Linux-6.18.33.2-microsoft-standard-WSL2-x86_64-with-glibc2.43",
  "kernel": "6.18.33.2-microsoft-standard-WSL2",
  "cpu_model": "11th Gen Intel(R) Core(TM) i5-1135G7 @ 2.40GHz",
  "logical_cpus": 8,
  "memory_gb_visible": 3.7,
  "python": "3.14.4",
  "packages": {
    "fastapi": "0.165.0",
    "celery": "5.7.0",
    "sqlalchemy": "2.1.9",
    "psycopg": "3.3.9",
    "redis": "8.2.0",
    "pandas": "3.1.1"
  },
  "postgres": "postgres (PostgreSQL) 16.15",
  "redis": "Redis server v=7.4.12 sha=00000000:0 mal",
  "online_workers": 10,
  "worker_ids": [
    "worker-01",
    "worker-02",
    "worker-03",
    "worker-04",
    "worker-05",
    "worker-06",
    "worker-07",
    "worker-08",
    "worker-09",
    "worker-10"
  ]
}
```
<!-- RESULTS:END -->
