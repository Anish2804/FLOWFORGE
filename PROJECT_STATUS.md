# FLOWFORGE — Project Status

_Last updated: 2026-12-17_

## Current phase
**Phases 0–11 complete, plus the UI/UX, frontend-performance and deployment enhancement.** All five
fixed targets were re-measured on the final code after the redesign (fresh benchmark run, fresh
coverage run). Nothing below is copied from an earlier run.

## Final engineering report

| Metric | Target (fixed) | Actual — latest run on final code | Result | Evidence |
|---|---|---|---|---|
| Workflow size | 100+ tasks | 150 tasks / 263 dependencies; 150/150 completed with persisted results; DAG valid, 10 levels; history identical after an API restart | **PASS** | `backend/benchmarks/results/workflow_size_20261129T132959Z.json` |
| Worker count | 10+ | 10 independent processes all executed tasks (10–11 each); peak concurrency 10 | **PASS** | `results/workers_20261129T133012Z.json` |
| Parallel improvement | ≥30% lower median | I/O-bound **88.5%** (10.902 s → 1.253 s, 8.7×); CPU-bound **63.28%** (4.277 s → 1.571 s, 2.72×); 10 interleaved runs per mode | **PASS** | `results/sequential_parallel_20261129T133229Z.json`, `…T133340Z.json` |
| Reliability | ≥99% | **100.0%** (510/510 eligible) with transient errors on 89 tasks (68 once, 21 twice), 41 timeouts, 15 worker crashes, 2 SIGKILLed workers, 62 duplicate messages; 166 retries; 0 duplicate side effects | **PASS** | `results/reliability_20261129T133421Z.json` |
| Backend coverage | ≥80% | **94.51%** line + branch (2,875/2,993 statements, 449/524 branches), 112 tests | **PASS** | `backend/coverage.json` |

Supporting results (same run):
- Recovery: 3 attempts lost by killed workers were recovered and the execution completed; an
  execution also completed with the scheduler stopped and the API restarted (`results/recovery_20261129T133451Z.json`).
- Locust: 3,318 API requests from 30 users in 90 s, **0 failures**, median 16 ms, p95 57 ms, p99 87 ms (`results/locust_stats.csv`).

Run-to-run variation, stated plainly: the CPU-bound speed-up was 77.96% and 76.62% in earlier runs and
63.28% in this one (parallel runs ranged 1.21–1.94 s on an 8-logical-CPU laptop shared by 10 workers,
the API, PostgreSQL and Redis). It stays well above the 30% target; absolute numbers are hardware-specific.
Every run, including the failed 89.02% reliability run, is kept in `backend/benchmarks/results/` and
listed in [docs/BENCHMARKS.md](docs/BENCHMARKS.md) and the Benchmark Center.

## Feature verification (this session, against the live stack)

| Area | How it was verified | Result |
|---|---|---|
| Workflow CRUD, search, filter, duplicate, import/export, versioning, 409 edit guard | Backend integration tests; UI library test; manual UI run | pass |
| DAG validation (cycles, missing refs, self/duplicate edges, levels) | Unit + integration tests; builder refused a cycle in the browser | pass |
| Builder: drag-drop, connect, context menus, shortcuts, inspector, save/validate/execute | Playwright script against the live API (create → 3 drops → 2 edges → refused cycle → context add/delete → ⌘S → V → ⌘↵) | pass; execution COMPLETED, canvas showed the persisted states |
| Sequential and parallel execution, concurrency limit, cancellation | Engine tests; benchmarks | pass |
| Distributed workers, heartbeats, leases, recovery, retries, timeouts, idempotency, dead-letter | Reliability/recovery tests and benchmarks | pass |
| Execution monitoring (timeline, tasks, logs), worker monitor, overview | Live screenshots light/dark/phone; zero console errors | pass |
| Benchmark Center (required vs measured, history, re-computed verdicts) | Vitest (incl. verdict-mismatch flag); live data | pass |
| Coverage evidence endpoint, benchmark import CLI | New integration tests | pass |
| Password gate, caching, security headers | Built the UI image; 401/200/healthz/SPA/hash-only checks in Docker | pass |
| Prometheus/Grafana | Verified earlier in Phase 10 (configuration unchanged) | pass (not re-run) |

## Frontend performance (headless Chromium, 150-task / 263-edge workflow)

Pan, zoom, node drag, selection and a live 150-task execution each held a 16.7 ms median frame interval
with 0 frames over 50 ms; polling stopped as soon as the execution finished; JS heap 32 MB.
Production build: initial JS 101 KB gzipped (+10 KB CSS); route chunks — Builder 64 KB (React Flow),
Overview 113 KB (Recharts), Execution 7 KB, Benchmarks 5 KB, Library 3.5 KB, Workers 2.6 KB.
Details in [docs/FRONTEND.md](docs/FRONTEND.md).

## Tests executed (latest)
- Backend: `pytest --cov=app --cov-branch` → **112 passed, 0 failed**, coverage 94.51%; `ruff check` and `ruff format --check` clean.
- Frontend: `tsc -b` clean, **23 Vitest tests passed**, production build OK.

## CI / release
- CI (`.github/workflows/ci.yml`): lint + backend tests with the ≥80% coverage gate on PostgreSQL/Redis,
  frontend typecheck/tests/build, image builds, dev and production compose validation, password-gate check.
- Release (`.github/workflows/release.yml`): multi-arch images to GHCR on a `v*` tag, followed by a smoke
  test of `docker-compose.prod.yml` from the published images.
- Latest CI run on the final code: [46269808801](https://github.com/Anish2804/FLOWFORGE/actions/runs/46269808801) — backend ✓, frontend ✓, docker ✓ (incl. production compose + gate checks).
- Release [46269808930](https://github.com/Anish2804/FLOWFORGE/actions/runs/46269808930): images
  `ghcr.io/anish2804/flowforge-backend` and `ghcr.io/anish2804/flowforge-frontend` (linux/amd64 + linux/arm64;
  tags `1.1.0`, `1.1`, `latest`, `sha-*`) published; the smoke job started `docker-compose.prod.yml` from the
  published images, verified the password gate (401 without credentials), `/healthz`, API health, coverage and
  benchmark evidence, and executed the demo workflow to COMPLETED.
- The first `v1.1.0` release run (46269202573) published the images but its smoke step failed on an
  upper-case registry owner in the image reference; fixed in `cf34dad` and re-run successfully.
- The packages are private like the repository; to pull on a server either make them public or `docker login ghcr.io`.

- Public demo: https://flowforge-anish.vercel.app/ (Vercel, deployed from `main`), mirrored at
  https://anish2804.github.io/FLOWFORGE/ (GitHub Pages, `.github/workflows/pages.yml`). It is the real
  UI over recorded API responses, labelled as a recording; no backend is hosted. The full stack has not
  been deployed to a public server yet (`scripts/deploy_vm.sh` is untested on a real VM).

## Known defects and limitations
- An earlier reliability run measured **89.02%** (`results/reliability_20261129T113858Z.json`) because
  restarted workers lacked `FAULT_INJECTION_ENABLED`. The tooling bug is fixed; every later run was 100%.
- No user accounts or multi-tenancy; public deployments rely on a single shared-credential password gate.
- The SSRF guard does not defend against DNS rebinding.
- Timeouts are cooperative (Celery's hard limit is the backstop); leases require synchronised clocks.
- Data tasks share artifacts through a volume, so a deployment must keep all workers on one host
  (or move artifacts to object storage — not implemented).
- Benchmarks and frontend frame timings come from one laptop (WSL2, headless Chromium).
- The UI polls (with structural sharing and back-off) rather than using push updates.

## Next actions (optional improvements)
- User accounts / RBAC, per-tenant isolation.
- Object storage for artifacts to allow multi-host workers.
- Push-based UI updates (SSE) for very large fleets; shard scheduling locks for thousands of concurrent tasks.
