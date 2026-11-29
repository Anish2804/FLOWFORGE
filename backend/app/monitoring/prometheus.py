"""Prometheus metrics.

Execution state lives in PostgreSQL and is written by many processes (API replicas, N workers), so
per-process in-memory counters would each see only a fraction of activity. Instead a custom collector
derives the metrics from the database at scrape time; every scrape therefore reflects all processes.
Labels are low-cardinality only (status, mode, task_type) — never execution or task IDs.

Note: counters are derived from persisted rows; deleting workflows (which cascades their history)
can lower them. Prometheus treats such a decrease as a counter reset.
"""

from __future__ import annotations

from collections.abc import Iterator
from datetime import timedelta

import redis
from prometheus_client.core import (
    REGISTRY,
    CollectorRegistry,
    CounterMetricFamily,
    GaugeMetricFamily,
    HistogramMetricFamily,
    Metric,
)
from sqlalchemy import Float, and_, case, cast, func, literal, select

from app.core.config import get_settings
from app.core.logging import get_logger
from app.database.session import session_scope
from app.models import TaskAttempt, TaskExecution, Worker, Workflow, WorkflowExecution
from app.models.base import utcnow
from app.models.enums import AttemptStatus, TaskStatus, WorkerStatus

log = get_logger("flowforge.metrics")

EXECUTION_BUCKETS = (0.5, 1, 2, 5, 10, 30, 60, 120, 300, 600)
TASK_BUCKETS = (0.01, 0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10, 30, 60)


def _histogram(name: str, doc: str, buckets: tuple[float, ...], rows: list, label_names: list[str]) -> Metric:  # type: ignore[type-arg]
    """rows: (labels..., bucket_count_1..n, count, sum_seconds)."""
    h = HistogramMetricFamily(name, doc, labels=label_names)
    for row in rows:
        labels = [str(v) for v in row[: len(label_names)]]
        counts = row[len(label_names) : len(label_names) + len(buckets)]
        total, total_sum = row[-2], row[-1]
        h.add_metric(
            labels,
            [(str(b), float(c)) for b, c in zip(buckets, counts, strict=True)] + [("+Inf", float(total))],
            float(total_sum or 0.0),
        )
    return h


def _bucket_cols(duration_ms_col, buckets: tuple[float, ...]) -> list:  # type: ignore[no-untyped-def,type-arg]
    return [func.sum(case((duration_ms_col <= b * 1000, 1), else_=0)) for b in buckets]


class FlowForgeCollector:
    def collect(self) -> Iterator[Metric]:
        try:
            yield from self._collect()
        except Exception:  # scrape must not crash the endpoint; report collector health instead
            log.exception("metrics_collect_failed")
            g = GaugeMetricFamily("flowforge_metrics_collector_up", "1 if metrics could be collected")
            g.add_metric([], 0)
            yield g

    def _collect(self) -> Iterator[Metric]:
        settings = get_settings()
        now = utcnow()
        with session_scope() as s:
            wf = GaugeMetricFamily("flowforge_workflows_total", "Workflows by status", labels=["status"])
            for status, n in s.execute(select(Workflow.status, func.count()).group_by(Workflow.status)).all():
                wf.add_metric([status.value], n)
            yield wf

            ex = CounterMetricFamily(
                "flowforge_executions", "Workflow executions by status and mode", labels=["status", "mode"]
            )
            for status, mode, n in s.execute(
                select(WorkflowExecution.status, WorkflowExecution.execution_mode, func.count()).group_by(
                    WorkflowExecution.status, WorkflowExecution.execution_mode
                )
            ).all():
                ex.add_metric([status.value, mode.value], n)
            yield ex

            done = WorkflowExecution.duration_ms.is_not(None)
            rows = s.execute(
                select(
                    WorkflowExecution.execution_mode,
                    *_bucket_cols(WorkflowExecution.duration_ms, EXECUTION_BUCKETS),
                    func.count(),
                    func.sum(cast(WorkflowExecution.duration_ms, Float)) / 1000.0,
                )
                .where(done)
                .group_by(WorkflowExecution.execution_mode)
            ).all()
            yield _histogram(
                "flowforge_execution_duration_seconds",
                "Workflow execution duration",
                EXECUTION_BUCKETS,
                [(r[0].value, *r[1:]) for r in rows],
                ["mode"],
            )

            rows = s.execute(
                select(
                    TaskExecution.task_type,
                    *_bucket_cols(TaskExecution.duration_ms, TASK_BUCKETS),
                    func.count(),
                    func.sum(cast(TaskExecution.duration_ms, Float)) / 1000.0,
                )
                .where(TaskExecution.status == TaskStatus.COMPLETED, TaskExecution.duration_ms.is_not(None))
                .group_by(TaskExecution.task_type)
            ).all()
            yield _histogram(
                "flowforge_task_execution_duration_seconds",
                "Successful task execution duration",
                TASK_BUCKETS,
                [(r[0].value, *r[1:]) for r in rows],
                ["task_type"],
            )

            tasks = CounterMetricFamily(
                "flowforge_tasks", "Task executions by current status and type", labels=["status", "task_type"]
            )
            for status, ttype, n in s.execute(
                select(TaskExecution.status, TaskExecution.task_type, func.count()).group_by(
                    TaskExecution.status, TaskExecution.task_type
                )
            ).all():
                tasks.add_metric([status.value, ttype.value], n)
            yield tasks

            failed = CounterMetricFamily(
                "flowforge_tasks_failed", "Failed task attempts (incl. timeouts, lost)", labels=["reason"]
            )
            for status, n in s.execute(
                select(TaskAttempt.status, func.count())
                .where(TaskAttempt.status.in_((AttemptStatus.FAILED, AttemptStatus.TIMEOUT, AttemptStatus.LOST)))
                .group_by(TaskAttempt.status)
            ).all():
                failed.add_metric([status.value.lower()], n)
            yield failed

            retried = CounterMetricFamily("flowforge_tasks_retried", "Retry attempts (attempts beyond the first)")
            retried.add_metric(
                [],
                s.scalar(
                    select(func.coalesce(func.sum(func.greatest(TaskExecution.attempt_number - 1, literal(0))), 0))
                )
                or 0,
            )
            yield retried

            cutoff = now - timedelta(seconds=settings.worker_offline_seconds)
            active = GaugeMetricFamily("flowforge_active_workers", "Workers with a recent heartbeat")
            active.add_metric(
                [],
                s.scalar(
                    select(func.count())
                    .select_from(Worker)
                    .where(and_(Worker.status == WorkerStatus.ONLINE, Worker.last_heartbeat >= cutoff))
                )
                or 0,
            )
            yield active

            busy = GaugeMetricFamily("flowforge_running_tasks", "Task executions currently RUNNING")
            busy.add_metric(
                [],
                s.scalar(
                    select(func.count()).select_from(TaskExecution).where(TaskExecution.status == TaskStatus.RUNNING)
                )
                or 0,
            )
            yield busy

            depth = GaugeMetricFamily("flowforge_queue_depth", "Queued work", labels=["source"])
            depth.add_metric(
                ["database"],
                s.scalar(
                    select(func.count()).select_from(TaskExecution).where(TaskExecution.status == TaskStatus.QUEUED)
                )
                or 0,
            )
            try:
                r = redis.Redis.from_url(settings.celery_broker_url, socket_timeout=1, socket_connect_timeout=1)
                depth.add_metric(["broker"], r.llen(settings.celery_queue))
            except redis.RedisError:
                pass
            yield depth

            recent = s.scalar(
                select(func.count())
                .select_from(TaskExecution)
                .where(
                    TaskExecution.status == TaskStatus.COMPLETED,
                    TaskExecution.completed_at >= now - timedelta(seconds=60),
                )
            )
            tp = GaugeMetricFamily("flowforge_task_throughput", "Tasks completed per second over the last 60 s")
            tp.add_metric([], (recent or 0) / 60.0)
            yield tp

        up = GaugeMetricFamily("flowforge_metrics_collector_up", "1 if metrics could be collected")
        up.add_metric([], 1)
        yield up


_registered = False


def register(registry: CollectorRegistry = REGISTRY) -> None:
    global _registered
    if not _registered:
        registry.register(FlowForgeCollector())
        _registered = True
