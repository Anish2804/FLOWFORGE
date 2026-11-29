# Database

PostgreSQL is the single source of truth for definitions, execution state, attempts, logs, and the
worker registry. The schema is managed by Alembic (`backend/migrations/versions/0001_initial_schema.py`).
All timestamps are `timestamptz` and written in UTC.

## ER diagram

```mermaid
erDiagram
    workflows ||--o{ workflow_tasks : contains
    workflows ||--o{ task_dependencies : has
    workflow_tasks ||--o{ task_dependencies : "task_id (dependent)"
    workflow_tasks ||--o{ task_dependencies : "depends_on_task_id (prerequisite)"
    workflows ||--o{ workflow_versions : "immutable snapshots"
    workflows ||--o{ workflow_executions : runs
    workflow_executions ||--o{ task_executions : "one per task"
    workflow_tasks |o--o{ task_executions : "source task (SET NULL)"
    task_executions ||--o{ task_attempts : "one per attempt"
    workflow_executions ||--o{ execution_logs : events
    task_executions |o--o{ execution_logs : events
    task_executions ||--o{ task_side_effects : "idempotent effects"
    workers ||..o{ task_attempts : "worker_id (logical)"
```

## Tables

| Table | Purpose | Key columns |
|---|---|---|
| `workflows` | Workflow metadata | `id`, `name`, `description`, `status`, `version`, `created_at`, `updated_at` |
| `workflow_tasks` | Task definitions | `workflow_id`, `name`, `task_type`, `configuration` JSONB, `timeout_seconds`, `max_retries`, `position_x/y` (builder layout) |
| `task_dependencies` | Edges: prerequisite → dependent | `workflow_id`, `task_id` (dependent), `depends_on_task_id` (prerequisite) |
| `workflow_versions` | Immutable definition snapshot per version | `workflow_id`, `version`, `definition` JSONB (`flowforge.workflow/v1`) |
| `workflow_executions` | One run of a workflow version | `workflow_version`, `execution_mode`, `status`, `concurrency_limit`, `total_tasks`, `cancel_requested`, `started_at`, `completed_at`, `duration_ms`, `error_message` |
| `task_executions` | Current state of one task in one execution | `status`, `attempt_number`, `worker_id`, `idempotency_key`, `lease_expires_at`, `heartbeat_at`, `queued_at`, `dispatched_at`, `next_attempt_at`, `started_at`, `completed_at`, `duration_ms`, `result` JSONB, `error_message`, `error_type`, plus a copy of `task_name`, `task_type`, `configuration`, `timeout_seconds`, `max_retries`, `upstream_ids` (uuid[]), `topo_index` from the snapshot |
| `task_attempts` | History of every attempt | `task_execution_id`, `attempt_number`, `worker_id`, `status` (RUNNING/SUCCEEDED/FAILED/TIMEOUT/LOST/CANCELLED), timings, error |
| `execution_logs` | Structured event log | `workflow_execution_id`, `task_execution_id?`, `level`, `event`, `message`, `task_name`, `worker_id`, `attempt_number`, `metadata` JSONB, `created_at` |
| `task_side_effects` | Externally visible effects, deduplicated | `idempotency_key` (unique), `task_execution_id`, `effect_type`, `payload` |
| `workers` | Worker registry, updated by heartbeats | `id` (worker identity), `hostname`, `pid`, `status`, `active_tasks`, `completed_tasks`, `failed_tasks`, `started_at`, `last_heartbeat` |
| `benchmark_runs` | Benchmark results for the UI | `name`, `kind`, `parameters`, `results` JSONB |

Task executions copy their definition from the snapshot. As a result, an execution never depends on
the live (editable) `workflow_tasks` rows: deleting or editing a task later does not change history.

## Constraints

| Constraint | Why |
|---|---|
| `uq_task_dependencies_edge (workflow_id, task_id, depends_on_task_id)` | No duplicate edges |
| `ck_task_dependencies_no_self_dependency` | A task cannot depend on itself |
| `uq_workflow_tasks_workflow_name (workflow_id, name)` | Task names are the stable key for import/export and dependencies |
| `uq_workflow_versions_workflow_version` | One snapshot per version |
| `uq_task_executions_exec_task (workflow_execution_id, task_name)` | One state row per task per execution |
| `task_executions.idempotency_key` UNIQUE (`<task_execution_id>:<attempt>`) | One dispatch identity per attempt |
| `uq_task_attempts_te_attempt (task_execution_id, attempt_number)` | A duplicate claim cannot create a second attempt record |
| `task_side_effects.idempotency_key` UNIQUE | Side effects happen at most once per task execution (`INSERT … ON CONFLICT DO NOTHING`) |
| CHECK constraints on every enum column, `timeout_seconds 1..3600`, `max_retries 0..10`, `concurrency_limit ≥ 1`, `version ≥ 1`, `attempt_number ≥ 0` | Invalid states cannot be stored |

Foreign keys cascade from `workflows` and `workflow_executions` downward. `task_executions.workflow_task_id`
uses `ON DELETE SET NULL` so history survives task deletion.

## Indexes

| Index | Serves |
|---|---|
| `ix_workflows_status`, `ix_workflows_updated_at` | Library filter and sort |
| `ix_workflow_tasks_workflow_id`, `ix_task_dependencies_{workflow_id,task_id,depends_on}` | Graph loading and dependency lookup |
| `ix_workflow_executions_{workflow_id,status,created_at}` | History, last execution, dashboard |
| `ix_task_executions_exec_status (workflow_execution_id, status)` | Scheduler and progress counts |
| `ix_task_executions_status_lease (status, lease_expires_at)` | Sweeper: expired leases |
| `ix_task_executions_worker_id`, `ix_task_attempts_worker_id` | Worker assignments |
| `ix_task_executions_completed_at` | Throughput metrics |
| `ix_execution_logs_exec_created` | Log pagination |
| `ix_workers_last_heartbeat` | Offline detection |

## Transactions and locking

- **Structural edits and execution start** both take `SELECT … FOR UPDATE` on the workflow row, so an
  execution never starts while the same workflow is half-edited.
- **Scheduling (`advance`)** holds `SELECT … FOR UPDATE` on the execution row for the whole decision,
  which serialises schedulers per execution.
- **Workers** never take the execution lock. They change task rows only with guarded `UPDATE … WHERE
  status = … AND attempt_number = … [AND worker_id = …]`.
- **The sweeper** uses `FOR UPDATE SKIP LOCKED`, so multiple sweepers do not block each other.
