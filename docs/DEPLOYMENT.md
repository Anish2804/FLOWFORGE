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

## 3. Production on a single VM (published images)

### 3a. Quick path — free, always-on, one command

1. **Make the images pullable** (once): GitHub → repository → *Packages* → `flowforge-backend` →
   *Package settings* → *Change visibility* → **Public**; repeat for `flowforge-frontend`.
2. **Create a VM**: Oracle Cloud *Always Free* → Compute → Create instance → image **Ubuntu 24.04**,
   shape **VM.Standard.A1.Flex** (Ampere ARM, up to 4 OCPU / 24 GB free) → add your SSH key → Create.
3. **Open ports 80/443 in the cloud firewall**: instance → subnet → *Security List* → *Add Ingress Rules* →
   source `0.0.0.0/0`, TCP, destination ports `80,443`.
4. **SSH in and run one command**:
   ```bash
   ssh ubuntu@<public-ip>
   curl -fsSL https://raw.githubusercontent.com/Anish2804/FLOWFORGE/main/scripts/deploy_vm.sh | bash
   ```
   The script installs Docker, opens the VM firewall, writes `.env.prod` with random secrets, starts the
   stack (HTTPS via Caddy on `<ip-with-dashes>.sslip.io`, or `DOMAIN=…` for your own domain), seeds demo
   executions (including a 150-task run across the 10 workers) and prints the URL.

The default is a **public read-only demo** (`DEMO_READ_ONLY=true`): anyone can browse workflows,
executions, workers and the benchmark evidence, while every write returns 403. The owner can still
make changes by sending the `X-Demo-Admin-Token` header (value in `.env.prod` on the server). Set
`BASIC_AUTH_USER`/`BASIC_AUTH_PASSWORD` to put a password in front of everything instead.

**Keeping it up 24/7.** Every container has `restart: unless-stopped` and Docker starts on boot, so
crashes and reboots recover automatically. Add a free uptime monitor (for example UptimeRobot, a
5-minute HTTP check on `https://<site>/healthz`) to get an email if it ever goes down. Oracle may
reclaim *idle* Always Free instances; upgrading the account to Pay-As-You-Go (still free within the
Always Free limits) prevents that. A single VM cannot promise zero downtime (host maintenance, image
upgrades); for that you would need two hosts behind a load balancer and a managed database.

### 3b. Manual path

FlowForge's data tasks pass Parquet artifacts between workers through a shared volume, so the whole
stack belongs on **one Docker host**. Any Linux VM with Docker works (for example Oracle Cloud Free
Tier Ampere, DigitalOcean, AWS Lightsail, Hetzner). Images are built for `linux/amd64` and
`linux/arm64`.

**Sizing.** 10 single-slot workers + API + scheduler + PostgreSQL + Redis run comfortably on
2 vCPU / 4 GB for demo traffic. Use `WORKER_REPLICAS` to scale.

**1. Publish images** (GitHub Actions, `.github/workflows/release.yml`):

```bash
git tag v1.1.0 && git push origin v1.1.0      # or run "Release images" manually in the Actions tab
```

This builds and pushes `ghcr.io/<owner>/flowforge-backend` and `ghcr.io/<owner>/flowforge-frontend`
(tags: version, `latest`, `sha-<commit>`), then a smoke job starts `docker-compose.prod.yml` from the
published images and checks the password gate (401 without credentials), `/healthz`, the API health,
the coverage evidence, the recorded benchmarks and the demo workflow. Packages of a private repository
are private: either make them public (GitHub → Packages → Package settings) or run
`docker login ghcr.io` on the server with a token that has `read:packages`.

**2. Prepare the server** (once):

```bash
# Docker Engine + compose plugin: https://docs.docker.com/engine/install/
sudo ufw allow 22,80,443/tcp            # or the cloud provider's firewall / security list
git clone https://github.com/<owner>/FLOWFORGE.git && cd FLOWFORGE
cp .env.prod.example .env.prod && chmod 600 .env.prod
# set SITE_ADDRESS/PUBLIC_URL to a DNS name pointing at the VM, and fill every empty secret:
openssl rand -hex 24                    # use for POSTGRES_PASSWORD, DEMO_ADMIN_TOKEN, GRAFANA_ADMIN_PASSWORD
```

**3. Start:**

```bash
docker compose -f docker-compose.prod.yml --env-file .env.prod up -d --wait
docker compose -f docker-compose.prod.yml --env-file .env.prod ps
curl -s https://flowforge.example.com/healthz                       # ok (no credentials needed)
curl -s https://flowforge.example.com/api/v1/health                 # "read_only": true
```

Only Caddy listens publicly (80/443); it obtains and renews the TLS certificate automatically. The
nginx **password gate** (HTTP basic auth, credentials from `.env.prod`, stored only as an APR1 hash
inside the container) protects the UI, the API and the OpenAPI docs. PostgreSQL, Redis and the API
port are not published. Prometheus/Grafana are opt-in (`--profile monitoring`) and bound to
`127.0.0.1`; reach them with `ssh -L 3000:localhost:3000 <vm>`.

**Upgrade / rollback:** set `FLOWFORGE_VERSION` (for example `1.1.0` or `sha-abc1234`) in `.env.prod`, then
`docker compose -f docker-compose.prod.yml --env-file .env.prod pull && … up -d --wait`. Migrations
run in the one-shot `migrate` service before the API and workers start.

**Backup:**
`docker compose -f docker-compose.prod.yml exec postgres pg_dump -U flowforge flowforge | gzip > flowforge-$(date +%F).sql.gz`

**What the gate does not do:** it is a single shared credential, not user accounts or RBAC. Keep
`FAULT_INJECTION_ENABLED=false` (forced in the production file) and remember the HTTP_REQUEST SSRF
guard does not defend against DNS rebinding — restrict egress at the firewall if the instance is shared.

## 4. Recorded demo on GitHub Pages

https://anish2804.github.io/FLOWFORGE/ is the normal UI built with `VITE_SNAPSHOT=1`. Reads come from
`frontend/demo-snapshot/` (API responses recorded from a real 10-worker stack) and writes are refused.
`.github/workflows/pages.yml` publishes it on every push to `main` that touches `frontend/`.

The same build is on Vercel at https://flowforge-anish.vercel.app/ (project root `frontend`, settings in
`frontend/vercel.json`); Vercel redeploys it on every push to `main`.

To re-record, start a **fresh** stack with `FAULT_INJECTION_ENABLED=true` and run:

```bash
python scripts/record_demo_snapshot.py --api http://localhost:8000/api/v1 --token "$DEMO_ADMIN_TOKEN" \
  --kill-command "docker kill <worker container>" --restart-command "docker start <worker container>"
```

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
| `DEMO_READ_ONLY` | false (true in `docker-compose.prod.yml`) | Public demo: every POST/PUT/PATCH/DELETE under `/api/v1` returns 403 |
| `DEMO_ADMIN_TOKEN` | (empty) | Owner override for read-only mode via the `X-Demo-Admin-Token` header; empty = no override |

## Health checks

- `GET /api/v1/health` → `{"status": "ok", "checks": {"database": "ok", "redis": "ok"}}` (503 if degraded)
- Worker liveness: `GET /api/v1/workers` (`healthy`, `seconds_since_heartbeat`)
- Prometheus: `flowforge_metrics_collector_up`, `flowforge_active_workers`

## Troubleshooting

| Symptom | Cause / fix |
|---|---|
| `port is already allocated` | Another service uses 5434/6381/8000/8080/9090/3000. Change the `*_HOST_PORT` variables (for example `FRONTEND_HOST_PORT=8090 API_HOST_PORT=8010 docker compose up -d`) or stop it |
| Executions stay QUEUED | No workers online (`GET /workers`) or the broker URL differs between API and workers |
| Tasks fail with `invalid_configuration … FAULT_INJECTION_ENABLED` | Fault-injected workflows on a stack without the flag. Use `scripts/start_benchmark_stack.sh` |
| `409 conflict` when editing | An execution of this workflow is running. Wait or cancel it |
| Worker shows OFFLINE | Its heartbeat stopped for more than 20 s; check `backend/.run/logs/worker-NN.log` or `docker compose logs worker` |
| Frontend shows "API unreachable" | API not running on :8000 (dev) or the `api` container is unhealthy |
| Alembic `connection refused` | `make infra` not running or the wrong `DATABASE_URL` |
