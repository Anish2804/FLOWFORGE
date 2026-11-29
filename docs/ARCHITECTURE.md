# FLOWFORGE Architecture

> Implemented and verified. See `PROJECT_STATUS.md` for test and benchmark evidence.

## 0. Code map

| Layer | Path | Responsibility |
|---|---|---|
| API | `backend/app/api/v1/*.py` | Thin FastAPI routes: parse, call a service, shape the response |
| Services | `backend/app/services/` | Business rules and transactions (workflows, validation, executions, workers, metrics) |
| Repositories | `backend/app/repositories/` | Query helpers |
| DAG engine | `backend/app/dag/graph.py` | Pure algorithms (no I/O) |
| Execution engine | `backend/app/engine/` | `orchestrator.advance()`, worker `runner`, `recovery` sweeper, dispatcher interface, event log |
| Task layer | `backend/app/tasks/` | Handler contract, registry, 8 handlers, safe file helpers |
| Processes | `backend/app/workers/` | Celery app + task entrypoints + worker lifecycle, scheduler loop |
| Monitoring | `backend/app/monitoring/prometheus.py` | DB-derived Prometheus collector |
| Frontend | `frontend/src/` | React pages, React Flow builder, Recharts dashboards, typed API client |

## 1. Components

```
 ┌────────────┐   REST /api/v1    ┌──────────────────────┐
 │  React UI  │ ────────────────▶ │  FastAPI (API)       │
 │ (Vite, RF) │ ◀──── polling ─── │  routes → services   │
 └────────────┘                   │  → repositories      │
                                  └────────┬─────────────┘
                                           │ SQL (transactions, row locks)
                                           ▼
                                  ┌──────────────────────┐
                                  │ PostgreSQL           │  source of truth:
                                  │ workflows, versions, │  definitions, execution
                                  │ task executions,     │  state, attempts, logs,
                                  │ attempts, logs, ...  │  worker registry
                                  └────────▲─────────────┘
                                           │
  publish after commit                     │ claim / heartbeat / complete
 ┌──────────────────────┐   Celery msgs   ┌┴─────────────────────┐
 │ Redis (broker)       │ ──────────────▶ │ Celery workers ×N    │
 │ queue "flowforge.    │                 │ (independent procs,  │
 │ tasks"               │                 │  concurrency 1 each) │
 └──────────────────────┘                 └──────────────────────┘
                                           ▲
 ┌──────────────────────┐                  │ re-dispatch / recover
 │ Scheduler/Recovery   │ ─────────────────┘
 │ loop (sweeper)       │  retries due, stale leases, unpublished QUEUED tasks
 └──────────────────────┘
 Prometheus ◀── /metrics (API)      Grafana ◀── Prometheus
```

## 2. Execution model

**Orchestration is event-driven and stateless in memory.** All scheduling decisions are made from
PostgreSQL state inside `Orchestrator.advance(execution_id)`:

1. `SELECT … FROM workflow_executions WHERE id = :id FOR UPDATE` — serialises every scheduler
   invocation for one execution (API, any worker, the sweeper). Two processes can never dispatch the
   same eligible task at the same time.
2. PENDING tasks whose dependencies are all COMPLETED → READY.
3. PENDING tasks with any dependency FAILED / SKIPPED / CANCELLED → SKIPPED (transitively).
4. RETRYING tasks whose `next_attempt_at` has passed → eligible again.
5. Capacity = `1` (SEQUENTIAL) or `concurrency_limit` (PARALLEL) minus in-flight tasks.
6. Up to capacity READY tasks (ordered by topological index) → QUEUED, attempt number incremented,
   `dispatched_at = NULL`. Commit.
7. After commit, publish one Celery message per newly queued task, then set `dispatched_at`.
8. When no task is non-terminal, the execution becomes COMPLETED, FAILED or CANCELLED.

`advance()` is called by the execute API, by a worker after every task completion/failure, and
periodically by the sweeper.

### Database → Redis dispatch boundary (transactional outbox)
State is committed **before** the message is published. Failure cases:

| Crash point | Result | Recovery |
|---|---|---|
| Before commit | Nothing changed | Next `advance()` recomputes from DB |
| After commit, before publish | Task QUEUED with `dispatched_at IS NULL` | Sweeper re-publishes tasks with `dispatched_at IS NULL` older than a grace period |
| After publish, before `dispatched_at` update | Message may be published twice | Worker claim is a guarded `UPDATE … WHERE status='QUEUED' AND attempt_number=:n`; the second delivery updates 0 rows and is acknowledged as a duplicate |
| Message lost in broker | QUEUED, dispatched, never claimed | Sweeper re-publishes QUEUED tasks not claimed within `QUEUE_STALE_SECONDS` |

This gives **at-least-once delivery with idempotent claiming**. Exactly-once execution is not claimed.

### Worker task lifecycle
1. **Claim**: guarded update QUEUED→RUNNING, sets `worker_id`, `started_at`, `heartbeat_at`,
   `lease_expires_at`, and inserts a `task_attempts` row (unique on task execution + attempt number).
2. **Run** the registered handler with a cooperative deadline; a heartbeat thread extends the lease.
3. **Finish**: guarded update RUNNING→COMPLETED/RETRYING/FAILED `WHERE attempt_number=:n AND
   worker_id=:me`. If the lease was already recovered by the sweeper, this updates 0 rows and the
   result is discarded (the recovered attempt wins).
4. Call `advance()`.

### Task state machine
```
PENDING ─▶ READY ─▶ QUEUED ─▶ RUNNING ─▶ COMPLETED
   │                  ▲          │
   │                  │          ├─▶ RETRYING ─(backoff elapsed)─▶ QUEUED
   │                  └──────────┘ (lease expired → recovered)
   │                             └─▶ FAILED  (non-retryable or retries exhausted = dead-letter)
   └─▶ SKIPPED (a dependency did not complete)      any non-terminal ─▶ CANCELLED
```

### Recovery
The sweeper does **not** restart every RUNNING task. It only acts on tasks whose lease has expired
(`lease_expires_at < now()`), i.e. whose worker stopped heartbeating. Those attempts are recorded as
`LOST` and retried if attempts remain.

## 3. Data handling
Large data never travels through Redis. Data tasks read/write Parquet artifacts under
`ARTIFACTS_DIR/<execution_id>/<task_name>.parquet`; Celery messages carry only IDs, task results carry
artifact references and metadata. CSV input files are read only from `INPUT_DIR`; exports are written
only to `OUTPUT_DIR` with generated names. Paths are resolved and checked to stay inside those roots.

## 3b. Timeouts, retries and cancellation

- **Timeout**: the handler runs in a helper thread and the runner waits `timeout_seconds`. On expiry the
  attempt is recorded as `TIMEOUT` (retryable) and the handler's cancel event is set. Celery's hard
  `time_limit` (timeout + 30 s) kills the worker child process as a last resort.
- **Retry**: retryable errors (`RetryableTaskError`, timeouts, I/O errors, lost leases) are retried while
  `attempt_number ≤ max_retries`, with exponential backoff `base·2^(n-1)` (capped) plus up to 25% jitter.
  Permanent errors (`PermanentTaskError`, invalid configuration, unknown programming errors) fail
  immediately. A task that exhausts its retries is **dead-lettered**: it ends `FAILED` with a
  `task_failed` log event flagged `dead_letter: true`, and its descendants are `SKIPPED`.
- **Cancellation**: `POST /executions/{id}/cancel` sets `cancel_requested`. `advance()` cancels every task
  that is not running. Running tasks see the flag on their next heartbeat and stop cooperatively
  (DELAY and cpu_work check it; an in-flight HTTP call may still complete). The execution becomes
  `CANCELLED` when nothing is running.

## 3c. Data flow of one execution

```
UI/API ──POST /execute──▶ start_execution (lock workflow row, validate, snapshot, create task rows) ─commit─▶
advance() ─queue roots, commit─▶ publish to Redis ─▶ worker: claim → run handler → finalize ─commit─▶ advance()
   ▲                                                                                                 │
   └──────────── scheduler sweep (leases, unpublished/lost messages, due retries) ◀───────────────────┘
UI polls GET /executions/{id} and /tasks every second (persisted state only)
```

## 3d. Observability

- Structured JSON logs from every process (`app/core/logging.py`; secret-looking keys are redacted).
- `execution_logs` table: per-execution event history shown in the UI.
- Prometheus metrics computed from PostgreSQL at scrape time (one scrape target sees all processes).
  Labels are limited to status, mode, task_type and reason. Grafana provisions one dashboard with the
  six required sections.

## 4. Workflow versioning
Every structural change to a workflow increments `workflows.version`. Starting an execution stores a
snapshot of tasks + dependencies in `workflow_versions (workflow_id, version)`; the execution reads its
definition from that snapshot only. Structural edits are refused with HTTP 409 while an execution of
the workflow is QUEUED or RUNNING.
