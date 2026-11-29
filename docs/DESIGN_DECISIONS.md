# Design Decisions

Each entry: decision, reason, trade-off.

## Security boundaries and known limitations
- **No arbitrary code**: tasks run only registered handlers; PYTHON_OPERATION selects a named function
  and passes Pydantic-validated parameters. No `eval`/`exec` is used anywhere.
- **Files**: reads only from `INPUT_DIR` (.csv, size-limited, strict encoding); writes only generated
  names in `OUTPUT_DIR`/`ARTIFACTS_DIR`. Paths are resolved, including symlinks, and must stay under their root.
- **HTTP_REQUEST**: http(s) only; no credentials in URLs; restricted headers; all resolved addresses must
  be public unless the host is allow-listed; no redirects; connect/read timeouts; capped response size.
  *Limitation*: DNS rebinding between the check and the connection is not prevented. A production
  deployment should also enforce egress rules at the network layer.
- **API**: Pydantic validation on every input, uniform error envelope, no stack traces in responses,
  CORS restricted by configuration. *Limitation*: there is no authentication or authorisation; this is a
  single-tenant portfolio system and must not be exposed publicly as-is.
- **Secrets** come only from the environment; `.env` is git-ignored; log fields whose names look
  secret are redacted.
- **Timeouts** are cooperative for in-thread work (Python cannot kill a thread). The Celery hard time
  limit bounds runaway tasks.
- **Clocks**: leases compare timestamps written by different processes; hosts must be NTP-synchronised.

### D1 — Canonical docs live in `docs/`
The master instructions list ARCHITECTURE/DECISIONS/BENCHMARKS at the root and the product spec lists
them under `docs/`. To avoid two copies drifting, they live in `docs/` (`DECISIONS.md` →
`docs/DESIGN_DECISIONS.md`). `PROJECT_STATUS.md` and `IMPLEMENTATION_PLAN.md` stay at the root.

### D2 — Synchronous SQLAlchemy in API and workers
Celery workers are synchronous; one sync data-access layer is shared by the API (FastAPI runs sync
routes in its thread pool) and workers. asyncio is used where it gives real benefit (benchmark
drivers polling many executions). Trade-off: the API holds a thread per in-flight request; fine at
this scale.

### D3 — PostgreSQL row lock per execution for scheduling
`SELECT … FOR UPDATE` on the execution row serialises `advance()` calls for that execution. It is
simple and correct; contention is per execution, not global. Alternative (advisory locks, a single
scheduler leader) adds moving parts without benefit at this scale.

### D4 — Transactional outbox for dispatch
Commit QUEUED state first, publish after; the sweeper republishes unpublished/unclaimed tasks.
Duplicates are made harmless by guarded claim updates. See ARCHITECTURE §2.

### D5 — One `task_executions` row per (execution, task) plus `task_attempts` history
`task_executions` holds current state (fast scheduler queries, unique per execution+task);
`task_attempts` records every attempt (worker, timing, outcome) with unique
(task_execution_id, attempt_number).

### D6 — Cooperative timeouts + Celery hard time limit backstop
Handlers run in a thread with a deadline; on expiry the attempt is marked TIMEOUT (retryable) and the
handler is signalled via a cancel event. Celery `time_limit` (prefork pool, concurrency 1) kills a
stuck child process as a last resort. Python cannot safely kill a thread; this is documented.

### D7 — Parquet artifacts for intermediate data
Preserves dtypes between data tasks; Celery messages carry references only.

### D8 — Dedicated ports for local infrastructure
Other projects on the dev machine already use 5432/5433/6379/6380. FlowForge dev uses PostgreSQL
**5434** and Redis **6381**.

### D10 — Worker-driven scheduling plus a sweeper instead of a central scheduler loop
Each worker calls `advance()` right after finishing a task, so dependents are queued with no polling
delay. The separate scheduler only handles exceptional work: expired leases, unpublished or lost
messages, and due retries. The benchmark `control-plane restart` scenario shows executions still finish
with the scheduler stopped and the API restarted.

### D11 — Prometheus metrics derived from PostgreSQL at scrape time
Per-process counters would be split across 10+ worker containers and need multiprocess mode or a
pushgateway. Reading aggregates from the source of truth keeps every metric consistent and requires
only one scrape target. Trade-off: a few indexed aggregate queries every 15 s, and counters can drop
if history is deleted (Prometheus treats that as a reset).

### D12 — Prefetch 1, late acks, reject on worker loss
These Celery settings give even task distribution across single-slot workers (measured 10–11 tasks per
worker for 100 tasks) and make a killed worker's message return to the queue. Duplicate deliveries
are expected and absorbed by the guarded claim.

### D13 — Task names as the stable key in definitions
Import/export and the builder's Save reference dependencies by task name (unique per workflow), so a
definition file is human-readable and diff-friendly. Database IDs are an internal detail.

### D14 — Pinned, settled dependency versions
Frontend packages were pinned to the newest stable release that was at least two weeks old at
development time (for example `@xyflow/react` 12.12.1 rather than the just-released 13.0).
Backend packages are pinned exactly in `requirements.txt`.

### D15 — Benchmark stack configuration is persisted
After a benchmark run measured 89% reliability because restarted workers lacked
`FAULT_INJECTION_ENABLED`, `scripts/stack.sh` records the stack's configuration and reapplies it to
any process it restarts. Fleet-wide configuration consistency is a correctness requirement.

### D16 — Evidence is served, not re-typed
The Benchmark Center reads measurements from `benchmark_runs` and coverage from the recorded
`coverage.json` through `GET /metrics/coverage`. `python -m app.cli import-benchmarks` loads the
committed `benchmarks/results/*.json` into a fresh database (idempotent by file name) so a new
deployment shows the recorded evidence. The UI re-computes each verdict from the measurement and the
fixed threshold and flags any disagreement with the verdict the benchmark recorded.

### D17 — Frontend without new runtime dependencies
The redesign added no UI, icon or virtualisation library: the icon set, virtual list, dialog (native
`<dialog>`), menus, toasts and the execution timeline are small in-repo components. This keeps the
bundle and the dependency surface small; see [FRONTEND.md](FRONTEND.md).

### D18 — Polling with structural sharing instead of WebSockets
Execution state already lives in PostgreSQL, so the UI polls it: identical payloads cause no
re-render, requests never overlap, hidden tabs pause, failures back off exponentially, and polling
stops when an execution is terminal. This keeps the API stateless and horizontally scalable. Push
(SSE/WebSocket) remains a documented next step for very large fleets.

### D9 — Fault injection is a gated test feature
Transient errors, timeouts and worker crashes are injected through a task's `fault_injection`
config, honoured only when `FAULT_INJECTION_ENABLED=true`. Production config leaves it off.
