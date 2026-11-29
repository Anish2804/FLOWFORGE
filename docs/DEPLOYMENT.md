# Deployment

Two supported ways to run FlowForge:

1. **Docker Compose** — the complete environment in containers (recommended for a demo).
2. **Local processes** in WSL/Linux, with PostgreSQL and Redis in containers (used for development and benchmarks).

## 1. Docker Compose

```bash
cp .env.example .env              # change POSTGRES_PASSWORD and GRAFANA_ADMIN_PASSWORD
docker compose up -d --build --wait
```

| Service | Role | Host port | Health check |
|---|---|---|---|
| `postgres` | PostgreSQL 16 | — (internal) | `pg_isready` |
| `redis` | Celery broker | — (internal) | `redis-cli ping` |
| `migrate` | One-shot: `alembic upgrade head`, synthetic sample data, demo workflow | — | must exit 0 |
| `api` | FastAPI (2 uvicorn workers) | 8000 | `GET /api/v1/health` |
| `scheduler` | Recovery sweeper | — | — |
| `worker` × `WORKER_REPLICAS` (10) | Celery, prefork, concurrency 1 | — | heartbeats in `workers` table |
| `frontend` | nginx: built UI + `/api` reverse proxy | 8080 | — |
| `prometheus` | Scrapes `api:8000/metrics` | 9090 | — |
| `grafana` | Provisioned "FlowForge overview" dashboard | 3000 | — |

Start-up order is enforced with `depends_on` conditions: DB/Redis healthy → `migrate` completed →
API/scheduler/workers → frontend (after the API is healthy) → Prometheus → Grafana.

- UI: http://localhost:8080 · API docs: http://localhost:8000/api/v1/docs
- Grafana: http://localhost:3000 (anonymous viewer, or `admin` / `GRAFANA_ADMIN_PASSWORD`)
- Scale workers: `docker compose up -d --scale worker=12`
- Stop: `docker compose down` (keeps volumes) · reset everything: `docker compose down -v`

Workers shut down gracefully. `SIGTERM` triggers Celery's warm shutdown, which finishes the current task.
`stop_grace_period` is 60 s. If a worker is killed anyway, its lease expires and the scheduler retries the task.

## 2. Local processes (WSL / Linux)

Prerequisites: Python 3.12+ (developed on 3.14), Docker, Node 24 (for the UI), `make`.

```bash
cp .env.example .env
make infra                       # PostgreSQL on :5434, Redis on :6381 (infrastructure/docker-compose.dev.yml)
make install                     # venv at ~/.venvs/flowforge (override with FLOWFORGE_VENV)
make migrate                     # main + test databases
make seed                        # sample CSV + "Customer Data Preparation Pipeline"
make dev                         # API :8000 + scheduler + 10 workers (scripts/stack.sh)
make frontend-install frontend-dev   # UI on http://localhost:5173 (proxies /api to :8000)
```

`scripts/stack.sh status|stop|restart-api|workers N` manages the processes. Logs are written to
`backend/.run/logs/*.log`.

On Windows, the repository can live on the Windows filesystem. Run the backend commands inside WSL
(`wsl -d <distro>`), and run the UI from Windows or WSL. WSL2 forwards `localhost` ports.

## Environment variables

All configuration is read from the environment (or `.env`). See `.env.example` for the full list.

| Variable | Default | Meaning |
|---|---|---|
| `DATABASE_URL` / `TEST_DATABASE_URL` | localhost:5434 | SQLAlchemy URLs (`postgresql+psycopg://…`) |
| `REDIS_URL`, `CELERY_BROKER_URL` | redis://localhost:6381/0 | Health check / broker |
| `CORS_ORIGINS` | http://localhost:5173 | Comma-separated allowed origins |
| `INPUT_DIR`, `OUTPUT_DIR`, `ARTIFACTS_DIR` | backend/data/… | File roots; tasks cannot escape them |
| `MAX_INPUT_FILE_BYTES` | 50 MiB | DATA_READ size limit |
| `DEFAULT_CONCURRENCY_LIMIT` | 50 | Parallel mode default |
| `LEASE_SECONDS` / `HEARTBEAT_SECONDS` | 30 / 5 | Task lease and renewal interval |
| `SWEEP_INTERVAL_SECONDS` | 2 | Scheduler sweep period |
| `QUEUE_STALE_SECONDS` | 60 | Re-publish a QUEUED task not claimed within this time |
| `MAX_DELAY_SECONDS` | 60 | Upper bound for DELAY tasks |
| `HTTP_ALLOWED_PRIVATE_HOSTS` | (empty) | Hosts HTTP_REQUEST may call even if they resolve privately |
| `FAULT_INJECTION_ENABLED` | false | Enables `fault_injection` configs (testing/benchmarks only) |

## Health checks

- `GET /api/v1/health` → `{"status": "ok", "checks": {"database": "ok", "redis": "ok"}}` (503 if degraded)
- Worker liveness: `GET /api/v1/workers` (`healthy`, `seconds_since_heartbeat`)
- Prometheus: `flowforge_metrics_collector_up`, `flowforge_active_workers`

## Troubleshooting

| Symptom | Cause / fix |
|---|---|
| `port is already allocated` | Another service uses 5434/6381/8000/8080/9090/3000. Change the `*_HOST_PORT` variables or stop it |
| Executions stay QUEUED | No workers online (`GET /workers`) or the broker URL differs between API and workers |
| Tasks fail with `invalid_configuration … FAULT_INJECTION_ENABLED` | Fault-injected workflows on a stack without the flag. Use `scripts/start_benchmark_stack.sh` |
| `409 conflict` when editing | An execution of this workflow is running. Wait or cancel it |
| Worker shows OFFLINE | Its heartbeat stopped for more than 20 s; check `backend/.run/logs/worker-NN.log` or `docker compose logs worker` |
| Frontend shows "API unreachable" | API not running on :8000 (dev) or the `api` container is unhealthy |
| Alembic `connection refused` | `make infra` not running or the wrong `DATABASE_URL` |
