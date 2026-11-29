# Testing

## Strategy

Tests run against **real PostgreSQL** (database `flowforge_test`, migrated with Alembic once per
session, tables truncated between tests). The engine's correctness depends on PostgreSQL behaviour
such as row locks, `SKIP LOCKED`, `ON CONFLICT`, JSONB and arrays, so SQLite is not used.

Concurrency is real. The `ThreadDispatcher` runs published attempts on a 4-thread pool (4 single-slot
"workers" in-process). The Celery tests start an embedded Celery worker against a real Redis database
(`redis://localhost:6381/1`). The `RecordingDispatcher` lets reliability tests step through
at-least-once edge cases one message at a time.

| Suite | Path | What it proves |
|---|---|---|
| Unit — DAG | `tests/unit/test_dag.py` | Kahn order on random DAGs (every edge respected, deterministic), diamond levels, 1,000-node graph, cycle paths per SCC, 5,000-node cycle without recursion limits, missing/self/duplicate detection, ready-task identification |
| Unit — handlers | `tests/unit/test_handlers.py` | Read → validate → dedupe → transform → export chain on a CSV, aggregate/fill, encoding and size limits, path traversal and symlink escape, SSRF blocking (127.0.0.1, ::1, 10.x, 169.254.169.254), HTTP status classification against a real local server, response size cap, registered-operations-only, fault-injection gating |
| Integration — API | `tests/integration/test_workflow_api.py`, `test_validation_api.py` | CRUD, search (LIKE wildcards literal), filters, pagination, duplicate, versioning, 409 guard during active executions, import/export round trip, definition replace, validation endpoint, 150-task validation |
| Integration — engine | `tests/integration/test_execution_engine.py` | Diamond: B/C overlap in time and D waits for both; sequential never overlaps; concurrency limit; skip propagation; retries; retry exhaustion → dead letter; timeout → retry; invalid DAG refused; cancellation; sequential ≡ parallel results |
| Integration — Celery | `tests/integration/test_celery_workers.py` | Same path through Redis + a real Celery worker, including retries |
| Integration — monitoring | `tests/integration/test_monitoring_api.py` | Worker health from heartbeats, metrics summary numbers, Prometheus exposition (names, values, no high-cardinality labels), scheduler loop, worker lifecycle hooks, JSON log redaction |
| Reliability | `tests/reliability/test_recovery.py` | Duplicate delivery executes once, idempotent side effects, crash after claim recovered via lease, no premature recovery, retries exhausted → FAILED, late result from a recovered attempt discarded, unpublished task republished, lost message republished, simulated crash, 16 concurrent `advance()` calls never double-queue |
| End-to-end | `tests/e2e/test_customer_pipeline.py` | The sample pipeline built through the API task by task, validated, executed; output CSV, dedupe counts, summary, logs, persistence |
| Frontend | `frontend/src/**/*.test.ts(x)` | Graph ↔ API conversion, client-side cycle/duplicate/self checks, auto-layout, edge execution-state rules, API client error envelope, connection-interruption state, pages rendering API data (library, empty states, worker health, overview headline), Benchmark Center target/measurement separation and verdict-mismatch flag |
| UI end-to-end (manual script) | Playwright against the live stack | Create workflow, drag-drop tasks, connect, refused cycle, context menus, shortcuts, save/validate/execute, persisted states on canvas, 150-task canvas frame-time probe — see [FRONTEND.md](FRONTEND.md) |

System-level evidence (the 10-process worker fleet, real `os._exit` crashes, SIGKILL, API restarts)
comes from the benchmark suite in `backend/benchmarks/` (see BENCHMARKS.md).

## Commands (WSL, repository root)

```bash
make infra migrate          # PostgreSQL :5434 + Redis :6381, migrate main + test DBs
make test                   # scripts/ff.sh python -m pytest -q
make cov                    # with coverage; fails below 80%
make lint                   # ruff check + format check
make frontend-test          # tsc, vitest, production build
```

Single file: `scripts/ff.sh python -m pytest tests/reliability -q`.

## Coverage

Measured with `pytest-cov` (line + branch) over `backend/app`. The only exclusions are `pragma: no cover`,
`TYPE_CHECKING` blocks and `raise NotImplementedError`; migrations live outside `app/` and are not counted.
The latest figure is recorded in `PROJECT_STATUS.md` (machine-readable: `backend/coverage.json`).

## Failure injection

Tasks accept a `fault_injection` block, honoured only when `FAULT_INJECTION_ENABLED=true` and rejected
at validation time otherwise:

```json
{"seconds": 0, "fault_injection": {"fail_attempts": 2, "error": "transient", "timeout_attempts": 0, "crash_attempts": 0}}
```

- `fail_attempts` — attempts 1..N raise a retryable (or `"permanent"`) error
- `timeout_attempts` — attempts 1..N exceed the task timeout
- `crash_attempts` — attempts 1..N kill the worker process (`os._exit`) in a real worker; in tests the
  attempt is abandoned without finalising, exactly like a dead worker

## Load test

`backend/benchmarks/locustfile.py` exercises browsing, dashboard, worker listing and the
create → validate → execute → poll flow (see the benchmarks README for the command).
