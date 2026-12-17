# FlowForge — Enterprise Workflow Automation and Execution Engine

**[Open the demo →](https://flowforge-anish.vercel.app/)** ([mirror](https://anish2804.github.io/FLOWFORGE/)) The real UI replaying recorded runs from the 10-worker system,
including a killed worker being recovered. It has no live backend, so running workflows needs the
[Docker quick start](#quick-start-docker-compose).

FlowForge is a DAG-based workflow automation platform. You design data-processing workflows on a
visual canvas, the backend validates the dependency graph, and an orchestrator runs independent tasks
concurrently across a fleet of distributed workers. Execution state is persistent, recoverable, and
observable.

| Fixed target | Measured (latest run, 2026-11-29) | Evidence |
|---|---|---|
| 100+ tasks in one workflow | 150 tasks / 263 dependencies, 150/150 completed with persisted results; history identical after an API restart | `backend/benchmarks/results/workflow_size_*.json` |
| 10+ independent workers | 10 worker processes all executed tasks (10–11 each); peak concurrency 10 | `results/workers_*.json` |
| ≥30% lower median (parallel vs sequential) | 88.5% I/O-bound (10.902 s → 1.253 s), 63.3% CPU-bound (4.277 s → 1.571 s); 10 runs per mode | `results/sequential_parallel_*.json` |
| ≥99% task reliability under faults | 100.0% (510/510) with transient errors, timeouts, worker crashes, 2 SIGKILLed workers, 62 duplicate messages; 0 duplicate side effects | `results/reliability_*.json` |
| ≥80% backend coverage | 94.51% line + branch, 112 tests | `backend/coverage.json` |

Methodology, per-run numbers, and one failed run with its root cause are in
[docs/BENCHMARKS.md](docs/BENCHMARKS.md). Current status is in [PROJECT_STATUS.md](PROJECT_STATUS.md).

## Features

- **Workflow management**: create, edit, duplicate, delete, search, filter by status, version history,
  import/export (`flowforge.workflow/v1` JSON).
- **Visual builder** (React Flow): drag-and-drop task library, orthogonal dependency "pipework" that
  shows progress during a run, client-side cycle/duplicate prevention, schema-driven inspector, context
  menus, keyboard shortcuts, minimap/zoom/fit, auto-layout, click-to-locate validation errors,
  unsaved-change guard, and a live overlay of each task's persisted state. Smooth at 150 tasks.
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
- **Monitoring**: overview, per-worker execution timeline (one bar per persisted attempt + a
  concurrency curve), virtualised task table and log console, worker floor with heartbeat freshness,
  an evidence-style benchmark center (required vs measured, re-computed verdicts, full run history),
  Prometheus metrics, and a Grafana dashboard.
- **Interface**: an original "drafting table" design system (warm paper / graphite themes, one ember
  accent, status always shown as glyph + label), light and dark modes, responsive down to phones,
  keyboard-first, no extra UI dependencies. See [docs/FRONTEND.md](docs/FRONTEND.md).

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

All captured against the live 10-worker backend (real data, nothing mocked).

| | |
|---|---|
| ![Overview](docs/screenshots/dashboard.png) | ![Builder, 150-task workflow running](docs/screenshots/builder-live-run.png) |
| ![Execution timeline by worker](docs/screenshots/execution.png) | ![Benchmark evidence](docs/screenshots/benchmarks.png) |

More (dark mode, phone, workers, tasks, Grafana) in [docs/screenshots/](docs/screenshots/).

## Production deployment

Tag a release (`git tag v1.1.0 && git push origin v1.1.0`): GitHub Actions publishes multi-arch images to
GitHub Container Registry and smoke-tests them. On any Linux VM with Docker:

```bash
cp .env.prod.example .env.prod   # domain + secrets
docker compose -f docker-compose.prod.yml --env-file .env.prod up -d --wait
```

Caddy terminates HTTPS automatically and an nginx password gate protects the UI and API. Details,
sizing, upgrades and backups: [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md#3-production-on-a-single-vm-published-images).

## Documentation

[ARCHITECTURE](docs/ARCHITECTURE.md) · [DATABASE](docs/DATABASE.md) · [API](docs/API.md) ·
[BENCHMARKS](docs/BENCHMARKS.md) · [TESTING](docs/TESTING.md) · [DEPLOYMENT](docs/DEPLOYMENT.md) ·
[DESIGN_DECISIONS](docs/DESIGN_DECISIONS.md) · [FRONTEND](docs/FRONTEND.md) · [IMPLEMENTATION_PLAN](IMPLEMENTATION_PLAN.md) ·
[PROJECT_STATUS](PROJECT_STATUS.md)

## Known limitations

- No user accounts or multi-tenancy. Public deployments use the single shared-credential password gate in `docker-compose.prod.yml`; do not expose the API without it.
- The HTTP_REQUEST SSRF check does not defend against DNS rebinding; enforce egress at the network layer too.
- Timeouts are cooperative for in-thread work; the Celery hard time limit is the backstop.
- Delivery is at-least-once; idempotency is guaranteed for FlowForge's own handlers, but external
  systems called over HTTP see one request per attempt.
- Benchmarks ran on a single laptop (WSL2, 8 logical CPUs). Absolute numbers will differ on other hardware.
