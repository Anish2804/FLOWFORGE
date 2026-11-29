# API

Base path `/api/v1`. Interactive OpenAPI docs: `http://localhost:8000/api/v1/docs`
(schema at `/api/v1/openapi.json`). The Prometheus scrape endpoint is `GET /metrics`, outside the versioned prefix.

## Conventions

- JSON in and out. IDs are UUIDs. Timestamps are ISO-8601 UTC.
- Lists are paginated: `?limit=&offset=` → `{"items": [...], "total": n, "limit": l, "offset": o}`.
- Errors always use one envelope:

```json
{"error": {"code": "validation_failed", "message": "Workflow is not valid and cannot be executed",
           "details": {"cycles": [["A", "B", "A"]], "errors": ["Cycle detected: A -> B -> A"]}}}
```

| Status | `code` | When |
|---|---|---|
| 404 | `not_found` | Unknown workflow / task / dependency / execution / worker |
| 409 | `conflict` | Duplicate task name or edge; structural edit while an execution is active; cancelling a finished execution |
| 422 | `request_validation_failed` | Body or query fails the schema (field-level `details`) |
| 422 | `validation_failed` | Domain validation: invalid task configuration, invalid definition, executing an invalid DAG |
| 500 | `internal_error` | Unexpected; no stack trace is returned (it is logged) |

## Endpoints

| Method | Path | Description |
|---|---|---|
| GET | `/health` | DB + Redis checks; 200 `ok` or 503 `degraded` |
| POST | `/workflows` | Create `{name, description}` |
| GET | `/workflows?search=&status=&limit=&offset=` | List with task count and last execution |
| GET | `/workflows/{id}` | Detail incl. tasks and dependencies |
| PUT | `/workflows/{id}` | Update name/description (metadata; allowed during executions) |
| DELETE | `/workflows/{id}` | Delete (409 while an execution is active) |
| POST | `/workflows/{id}/duplicate` | Copy the configuration as "Copy of …" |
| GET | `/workflows/{id}/export` | Definition in `flowforge.workflow/v1` format |
| POST | `/workflows/import` | Create from a `flowforge.workflow/v1` document |
| PUT | `/workflows/{id}/definition` | Replace tasks + dependencies (builder Save; upserts tasks by name) |
| POST | `/workflows/{id}/validate` | DAG + configuration validation |
| POST | `/workflows/{id}/tasks` | Add a task |
| GET | `/workflows/{id}/tasks` | List tasks |
| PUT | `/tasks/{task_id}` | Update a task |
| DELETE | `/tasks/{task_id}` | Delete a task (its edges cascade) |
| POST | `/workflows/{id}/dependencies` | Add an edge `{task_id, depends_on_task_id}` |
| GET | `/workflows/{id}/dependencies` | List edges |
| DELETE | `/dependencies/{dependency_id}` | Delete an edge |
| POST | `/workflows/{id}/execute` | Start an execution `{mode, concurrency_limit?}` → **202** immediately |
| GET | `/executions?workflow_id=&status=` | Execution history |
| GET | `/executions/{id}` | Status, progress, task status counts |
| GET | `/executions/{id}/tasks` | Task states with attempts, worker, timings, results |
| GET | `/executions/{id}/logs?level=&task_execution_id=` | Persisted execution log |
| POST | `/executions/{id}/cancel` | Coordinated cancellation |
| GET | `/workers?include_stopped=` | Worker registry with derived health |
| GET | `/workers/{worker_id}` | Worker detail with current tasks |
| GET | `/task-types` | Registered handlers with input/output JSON schemas |
| GET | `/metrics/summary?hours=` | Dashboard aggregates |
| GET | `/metrics/benchmarks?kind=` | Recorded benchmark runs |
| GET | `/metrics/coverage` | Backend coverage totals read from the recorded `coverage.json` (`available: false` when absent; never estimated) |

## Examples

### Create a workflow and two tasks

```bash
curl -s -X POST localhost:8000/api/v1/workflows -H 'Content-Type: application/json' \
  -d '{"name": "Demo", "description": "two steps"}'
# {"id":"7d0…","name":"Demo","status":"DRAFT","version":1,"task_count":0,"last_execution":null,...}

curl -s -X POST localhost:8000/api/v1/workflows/7d0…/tasks -H 'Content-Type: application/json' \
  -d '{"name": "wait", "task_type": "DELAY", "configuration": {"seconds": 1}, "max_retries": 2}'
```

### Import a definition (format `flowforge.workflow/v1`)

```json
{
  "format": "flowforge.workflow/v1",
  "name": "Diamond",
  "description": "",
  "tasks": [
    {"name": "A", "task_type": "DELAY", "configuration": {"seconds": 0.5}},
    {"name": "B", "task_type": "DELAY", "configuration": {"seconds": 0.5}},
    {"name": "C", "task_type": "DELAY", "configuration": {"seconds": 0.5}},
    {"name": "D", "task_type": "PYTHON_OPERATION", "configuration": {"operation": "summarize_upstream"}}
  ],
  "dependencies": [
    {"task": "B", "depends_on": "A"}, {"task": "C", "depends_on": "A"},
    {"task": "D", "depends_on": "B"}, {"task": "D", "depends_on": "C"}
  ]
}
```

Each task may also set `timeout_seconds` (1–3600, default 60), `max_retries` (0–10, default 3) and
`position_x/position_y`. Unknown keys inside `configuration` are rejected.

### Validate

```json
POST /api/v1/workflows/{id}/validate
{"valid": true, "errors": [], "cycles": [], "missing_references": [], "self_dependencies": [],
 "duplicate_dependencies": [], "task_errors": {}, "topological_order": ["A", "B", "C", "D"],
 "levels": [["A"], ["B", "C"], ["D"]], "version": 2, "workflow_id": "…"}
```

### Execute and poll

```bash
curl -s -X POST localhost:8000/api/v1/workflows/{id}/execute -H 'Content-Type: application/json' \
  -d '{"mode": "PARALLEL", "concurrency_limit": 10}'
# 202 {"id": "e1…", "status": "RUNNING", "progress_percent": 0.0, "task_status_counts": {"QUEUED": 1, "PENDING": 3}, ...}

curl -s localhost:8000/api/v1/executions/e1…/tasks
# [{"task_name": "A", "status": "COMPLETED", "worker_id": "worker-03", "attempt_number": 1,
#   "attempts": [{"attempt_number": 1, "worker_id": "worker-03", "status": "SUCCEEDED", "duration_ms": 503}],
#   "result": {"slept_seconds": 0.5003}, ...}, ...]
```

## Task types and configuration

| Type | Configuration (validated by the handler's Pydantic input schema) |
|---|---|
| `DATA_READ` | `path` (CSV relative to `INPUT_DIR`), `encoding` (utf-8, utf-8-sig, latin-1, ascii), `delimiter` |
| `DATA_VALIDATE` | `input?`, `required_columns`, `column_types` {col: int/float/string/bool/date}, `non_null`, `allowed_values`, `ranges` {col: {min,max}}, `formats` {col: email/phone/zip}, `fail_on_error` |
| `DATA_TRANSFORM` | `input?`, `operations`: list of `select`, `rename`, `cast`, `filter` (eq, ne, gt, ge, lt, le, in, not_in, not_null, is_null, contains), `derive` (upper, lower, strip, title, length, concat, multiply, add, round, copy), `sort`, `fillna`, `aggregate` (sum, mean, min, max, count, nunique) |
| `DATA_DEDUPLICATE` | `input?`, `key_columns?`, `keep` first/last, `case_insensitive` |
| `DATA_EXPORT` | `input?`, `filename_prefix` (`[A-Za-z0-9_-]{1,50}`); the file name is generated |
| `HTTP_REQUEST` | `method` GET/POST, `url` http(s), `headers`, `json_body`, `connect_timeout` ≤10, `read_timeout` ≤60, `expected_status` |
| `DELAY` | `seconds` (0 … `MAX_DELAY_SECONDS`) |
| `PYTHON_OPERATION` | `operation` (one of the registered names — see `GET /task-types`), `params` |

`input` names the upstream task whose data artifact to use. It is optional when exactly one upstream
task produced an artifact. The full JSON schemas are available at `GET /task-types`.
