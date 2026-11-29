# FLOWFORGE — Implementation Plan

This plan breaks FLOWFORGE into 12 phases. Each phase has acceptance criteria. A phase is **done** only
when its criteria are verified by tests or recorded evidence, not when the code exists.

Fixed targets (never changed): **100+ tasks/workflow · 10+ independent workers · ≥30% lower median
parallel time vs sequential · ≥99% task reliability · ≥80% backend coverage.**

---

## Phase 0 — Workspace inspection and architecture planning
Deliverables: monorepo skeleton, `.gitignore`, `.env.example`, dev infrastructure compose file
(PostgreSQL + Redis), `Makefile`, this plan, `docs/ARCHITECTURE.md`, `docs/DESIGN_DECISIONS.md`,
`docs/BENCHMARKS.md` (methodology only), `PROJECT_STATUS.md`.
Acceptance: dev PostgreSQL and Redis containers start and pass health checks; backend dependencies
install and are pinned in `backend/requirements.txt`.

## Phase 1 — Backend foundation, database, CRUD APIs
- Settings (`pydantic-settings`), structured JSON logging, error envelope, CORS from config.
- SQLAlchemy 2.x models for all tables in the spec plus `workflow_versions`, `task_attempts`,
  `workers`, `task_side_effects`, `benchmark_runs`; Alembic migration.
- Repositories + services; routes for health, workflows (CRUD, search, status filter, pagination,
  duplicate), tasks, dependencies.
- Edits to a workflow are refused (409) while one of its executions is active.
Acceptance: migration applies on a fresh DB; API integration tests for every route pass against PostgreSQL.

## Phase 2 — DAG engine
- Pure-Python `dag` package: graph construction, missing reference / self-dependency / duplicate edge
  detection, cycle detection (with the cycle path reported), Kahn topological sort (deterministic
  tie-break), ready-task identification, dependency completion checks, level grouping.
- `POST /workflows/{id}/validate` returning valid flag, errors, cycles, missing refs, topological order;
  workflow status becomes VALID / INVALID.
Acceptance: deterministic unit tests including the diamond example (A→B, A→C, B→D, C→D) and a
1,000-node graph; API validation tests.

## Phase 3 — Orchestration, sequential and parallel execution
- Task registry with 8 handler types (input schema, output schema, validation, execute, timeout and retry
  policy). PYTHON_OPERATION runs only registered operations. No `eval`/`exec`.
- Workflow snapshot (`workflow_versions`) created on execute; executions reference a stable version.
- Orchestrator `advance()` — row-locks the execution, promotes PENDING→READY, propagates SKIPPED,
  enforces mode capacity (SEQUENTIAL = 1 in flight, PARALLEL = concurrency limit), marks QUEUED in the
  same transaction, publishes after commit (transactional outbox).
- Execution API returns immediately with an execution ID.
Acceptance: unit tests with an inline dispatcher prove ordering, the diamond example, capacity limits,
and skip propagation; sequential and parallel produce equivalent results for deterministic workflows.

## Phase 4 — Redis, Celery, distributed workers
- Celery app, `run_task` worker entrypoint with atomic claim (`QUEUED → RUNNING` guarded update),
  lease + heartbeat thread, worker registry table with heartbeat, graceful shutdown hooks.
- Scripts to launch N independent worker processes with unique identities, concurrency 1 each.
Acceptance: integration test with a real Redis broker and a real worker; 10 worker processes
observed processing tasks (worker IDs recorded per task attempt).

## Phase 5 — Reliability
- Retry with exponential backoff + jitter, retryable vs non-retryable classification, timeouts,
  `task_attempts` table, idempotency keys, duplicate-delivery protection, dead-letter state,
  stale-lease recovery sweeper, dispatch recovery for QUEUED-but-unpublished tasks, coordinated
  cancellation.
- Controlled fault injection (only when `FAULT_INJECTION_ENABLED=true`).
Acceptance: reliability tests for duplicate dispatch, stale lease, retry exhaustion, timeout, failed
dependencies, worker crash, restart.

## Phase 6 — React frontend + visual builder
Vite + React + TypeScript + Tailwind + React Flow + Recharts. Workflow library and builder
(node library, drag-and-drop, edges, config panel, save, validate, execute, import/export JSON,
minimap/zoom/fit). Only real API calls.
Acceptance: `npm run build` and `npm test` pass; builder round-trips a workflow through the API.

## Phase 7 — Monitoring UI
Dashboard, execution details (polling persisted state), worker monitor, benchmark center.
Acceptance: pages render data from a real backend run; no hardcoded execution data.

## Phase 8 — Testing, load testing, failure injection
Fill test gaps (unit / integration / e2e / reliability), Locust load file, coverage ≥ 80%.
Acceptance: coverage report ≥ 80% recorded in PROJECT_STATUS.md.

## Phase 9 — Benchmarks
`backend/benchmarks/` scripts: workflow size, sequential vs parallel, workers, reliability, recovery,
report generator. Raw JSON results stored in `backend/benchmarks/results/`.
Acceptance: each fixed target measured; results and environment recorded in `docs/BENCHMARKS.md`.

## Phase 10 — Observability, Docker Compose, CI
Prometheus metrics endpoint, Grafana dashboards (provisioned), full `docker-compose.yml` with health
checks and scalable workers, GitHub Actions (lint, backend tests, frontend tests, build).
Acceptance: `docker compose up` brings up the complete stack; Prometheus scrapes real metrics;
Grafana panels show data from a real run.

## Phase 11 — Documentation and final audit
README, ARCHITECTURE, DATABASE, API, BENCHMARKS, TESTING, DEPLOYMENT, DESIGN_DECISIONS; final
engineering report with target-vs-actual table linked to evidence.
