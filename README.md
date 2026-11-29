# FlowForge — Enterprise Workflow Automation and Execution Engine

FlowForge is a DAG-based workflow automation platform. You design data-processing workflows on a
visual canvas, the backend validates the dependency graph, and an orchestrator runs independent tasks
concurrently across a fleet of distributed workers. Execution state is persistent, recoverable, and
observable.

| Fixed target | Measured | Evidence |
|---|---|---|
| 100+ tasks in one workflow | 150-task / 263-edge DAG executed, history intact after API restart | `backend/benchmarks/results/workflow_size_*.json` |
| 10+ independent workers | 10 processes all executed tasks; max observed concurrency 10 | `results/workers_*.json` |
| ≥30% lower median (parallel vs sequential) | 87.2% (I/O-bound), 78.0% (CPU-bound) | `results/sequential_parallel_*.json` |
| ≥99% task reliability under faults | 100.0% (510/510) with crashes, kills, duplicates, timeouts | `results/reliability_*.json` |
| ≥80% backend coverage | 94% (line + branch) | `backend/coverage.json` |

Methodology, per-run numbers, and one failed run with its root cause are in
[docs/BENCHMARKS.md](docs/BENCHMARKS.md). Current status is in [PROJECT_STATUS.md](PROJECT_STATUS.md).

## Features

- **Workflow management**: create, edit, duplicate, delete, search, filter by status, version history,
  import/export (`flowforge.workflow/v1` JSON).
- **Visual builder** (React Flow): drag-and-drop node library, dependency edges with client-side
  cycle/duplicate prevention, configuration panel driven by handler schemas, save, validate, execute,
  minimap/zoom/fit, auto-layout, and a live status overlay during execution.
- **DAG engine**: Kahn topological sort, concrete cycle paths (Tarjan SCC), missing-reference,
  self-dependency and duplicate-edge detection, level grouping, ready-task identification.
- **Execution**: sequential and parallel modes over the same definition; per-execution concurrency
  limit; immutable version snapshots; failure skips only the failed task's descendants.
- **Distributed workers**: Celery over Redis, independent single-slot processes with unique identities,
  heartbeats, a worker registry, and graceful shutdown.
- **Reliability**: retries with exponential backoff and jitter, retryable/permanent classification,
  timeouts, attempt history, idempotency keys, guarded claims (duplicate delivery is harmless),
  idempotent side effects, dead-lettering, lease-based recovery, outbox republishing, coordinated cancellation.
- **8 task types**: CSV read, validate, transform, deduplicate, export, HTTP request (SSRF-protected),
  delay, registered Python operations (no arbitrary code execution).
- **Monitoring**: dashboard, execution details with logs and attempts, worker monitor, benchmark
  center, Prometheus metrics, and a Grafana dashboard.

## Architecture

```
React UI ──REST──▶ FastAPI ──SQL──▶ PostgreSQL (source of truth)
                     │  commit, then publish (outbox)        ▲
                     ▼                                       │ claim / heartbeat / finalize / advance()
                   Redis ──Celery messages──▶ N workers ─────┘
                                       scheduler: expired leases, lost messages, due retries
Prometheus ◀── /metrics (derived from PostgreSQL) ──▶ Grafana
```

Every scheduling decision is made inside `advance(execution_id)` while it holds a row lock on the
execution. That lock serialises schedulers, so a task can never be queued twice for the same attempt.
Delivery is **at-least-once**; workers claim attempts with guarded updates, so duplicates are no-ops.
Exactly-once execution is not claimed. Details: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Technology stack

Python 3.14 · FastAPI · Pydantic v2 · SQLAlchemy 2 · Alembic · PostgreSQL 16 · Redis 7 · Celery 5 ·
pandas/pyarrow · React 19 · TypeScript · Vite · Tailwind CSS 4 · React Flow 12 · Recharts 3 · pytest ·
Vitest · Locust · Docker Compose · Prometheus · Grafana · GitHub Actions.

## Quick start (Docker Compose)

```bash
cp .env.example .env            # set POSTGRES_PASSWORD / GRAFANA_ADMIN_PASSWORD
docker compose up -d --build --wait
```

- UI: http://localhost:8080 (the **Customer Data Preparation Pipeline** is pre-loaded; open it and press *Execute*)
- API docs: http://localhost:8000/api/v1/docs
- Grafana: http://localhost:3000 · Prometheus: http://localhost:9090
- More workers: `docker compose up -d --scale worker=12`

## Local development (WSL / Linux)

Prerequisites: Python 3.12+, Docker, Node 24, make.

```bash
cp .env.example .env
make infra            # PostgreSQL :5434 and Redis :6381 in containers
make install          # backend virtualenv (~/.venvs/flowforge)
make migrate          # Alembic migrations (main + test DB)
make seed             # synthetic customers.csv + demo workflow
make dev              # API :8000 + scheduler + 10 workers  (scripts/stack.sh status|stop)
make frontend-install && make frontend-dev   # UI http://localhost:5173
```

The environment variables are listed in [.env.example](.env.example) and [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).

## Testing

```bash
make test             # 100+ backend tests against real PostgreSQL/Redis
make cov              # coverage, fails under 80%
make lint             # ruff
make frontend-test    # tsc + vitest + production build
```

See [docs/TESTING.md](docs/TESTING.md) for what each suite proves and how failure injection works.

## Benchmarking

```bash
make bench            # starts the benchmark stack and runs every benchmark, then regenerates the report
```

Individual scripts and the Locust load test are described in
[backend/benchmarks/README.md](backend/benchmarks/README.md).

## Monitoring

Prometheus metrics include `flowforge_workflows_total`, `flowforge_executions_total`,
`flowforge_execution_duration_seconds`, `flowforge_task_execution_duration_seconds`,
`flowforge_tasks_total`, `flowforge_tasks_failed_total`, `flowforge_tasks_retried_total`,
`flowforge_active_workers`, `flowforge_queue_depth`, and `flowforge_task_throughput`. The Grafana
dashboard covers workflow health, latency, throughput, worker utilisation, queue depth, and retry/failure
trends.

## Screenshots

Screenshots of the UI running against a live 10-worker backend are in [docs/screenshots/](docs/screenshots/).

## Documentation

[ARCHITECTURE](docs/ARCHITECTURE.md) · [DATABASE](docs/DATABASE.md) · [API](docs/API.md) ·
[BENCHMARKS](docs/BENCHMARKS.md) · [TESTING](docs/TESTING.md) · [DEPLOYMENT](docs/DEPLOYMENT.md) ·
[DESIGN_DECISIONS](docs/DESIGN_DECISIONS.md) · [IMPLEMENTATION_PLAN](IMPLEMENTATION_PLAN.md) ·
[PROJECT_STATUS](PROJECT_STATUS.md)

## Known limitations

- No authentication or multi-tenancy; do not expose the API publicly as-is.
- The HTTP_REQUEST SSRF check does not defend against DNS rebinding; enforce egress at the network layer too.
- Timeouts are cooperative for in-thread work; the Celery hard time limit is the backstop.
- Delivery is at-least-once; idempotency is guaranteed for FlowForge's own handlers, but external
  systems called over HTTP see one request per attempt.
- Benchmarks ran on a single laptop (WSL2, 8 logical CPUs). Absolute numbers will differ on other hardware.
