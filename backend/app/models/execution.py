from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import (
    BigInteger,
    Boolean,
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.dialects.postgresql import ARRAY, JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base, created_at_col, enum_col, uuid_pk
from app.models.enums import (
    AttemptStatus,
    ExecutionMode,
    ExecutionStatus,
    LogLevel,
    TaskStatus,
    TaskType,
)


class WorkflowExecution(Base):
    __tablename__ = "workflow_executions"

    id: Mapped[uuid.UUID] = uuid_pk()
    workflow_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("workflows.id", ondelete="CASCADE"), nullable=False
    )
    workflow_version: Mapped[int] = mapped_column(Integer, nullable=False)
    execution_mode: Mapped[ExecutionMode] = mapped_column(enum_col(ExecutionMode, "execution_mode"), nullable=False)
    status: Mapped[ExecutionStatus] = mapped_column(
        enum_col(ExecutionStatus, "execution_status"), nullable=False, default=ExecutionStatus.QUEUED
    )
    concurrency_limit: Mapped[int] = mapped_column(Integer, nullable=False)
    total_tasks: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    cancel_requested: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    created_at: Mapped[datetime] = created_at_col()
    started_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    completed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    duration_ms: Mapped[int | None] = mapped_column(BigInteger)
    error_message: Mapped[str | None] = mapped_column(Text)

    __table_args__ = (
        CheckConstraint("concurrency_limit >= 1", name="concurrency_positive"),
        Index("ix_workflow_executions_workflow_id", "workflow_id"),
        Index("ix_workflow_executions_status", "status"),
        Index("ix_workflow_executions_created_at", "created_at"),
    )


class TaskExecution(Base):
    """Current state of one task within one workflow execution."""

    __tablename__ = "task_executions"

    id: Mapped[uuid.UUID] = uuid_pk()
    workflow_execution_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("workflow_executions.id", ondelete="CASCADE"), nullable=False
    )
    workflow_task_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("workflow_tasks.id", ondelete="SET NULL")
    )
    task_name: Mapped[str] = mapped_column(String(100), nullable=False)
    task_type: Mapped[TaskType] = mapped_column(enum_col(TaskType, "te_task_type"), nullable=False)
    configuration: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False, default=dict)
    upstream_ids: Mapped[list[uuid.UUID]] = mapped_column(ARRAY(UUID(as_uuid=True)), nullable=False, default=list)
    topo_index: Mapped[int] = mapped_column(Integer, nullable=False)
    timeout_seconds: Mapped[int] = mapped_column(Integer, nullable=False)
    max_retries: Mapped[int] = mapped_column(Integer, nullable=False)
    attempt_number: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    status: Mapped[TaskStatus] = mapped_column(
        enum_col(TaskStatus, "task_status"), nullable=False, default=TaskStatus.PENDING
    )
    worker_id: Mapped[str | None] = mapped_column(String(200))
    idempotency_key: Mapped[str | None] = mapped_column(String(100), unique=True)
    queued_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    dispatched_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    next_attempt_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    lease_expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    heartbeat_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    started_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    completed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    duration_ms: Mapped[int | None] = mapped_column(BigInteger)
    result: Mapped[dict[str, Any] | None] = mapped_column(JSONB)
    error_message: Mapped[str | None] = mapped_column(Text)
    error_type: Mapped[str | None] = mapped_column(String(50))

    __table_args__ = (
        UniqueConstraint("workflow_execution_id", "task_name", name="uq_task_executions_exec_task"),
        CheckConstraint("attempt_number >= 0", name="attempt_nonnegative"),
        Index("ix_task_executions_exec_status", "workflow_execution_id", "status"),
        Index("ix_task_executions_status_lease", "status", "lease_expires_at"),
        Index("ix_task_executions_worker_id", "worker_id"),
        Index("ix_task_executions_completed_at", "completed_at"),
    )


class TaskAttempt(Base):
    """Immutable-ish history of every attempt of a task execution."""

    __tablename__ = "task_attempts"

    id: Mapped[uuid.UUID] = uuid_pk()
    task_execution_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("task_executions.id", ondelete="CASCADE"), nullable=False
    )
    workflow_execution_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("workflow_executions.id", ondelete="CASCADE"), nullable=False
    )
    attempt_number: Mapped[int] = mapped_column(Integer, nullable=False)
    worker_id: Mapped[str] = mapped_column(String(200), nullable=False)
    status: Mapped[AttemptStatus] = mapped_column(
        enum_col(AttemptStatus, "attempt_status"), nullable=False, default=AttemptStatus.RUNNING
    )
    started_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    completed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    duration_ms: Mapped[int | None] = mapped_column(BigInteger)
    error_message: Mapped[str | None] = mapped_column(Text)
    error_type: Mapped[str | None] = mapped_column(String(50))

    __table_args__ = (
        UniqueConstraint("task_execution_id", "attempt_number", name="uq_task_attempts_te_attempt"),
        Index("ix_task_attempts_exec", "workflow_execution_id"),
        Index("ix_task_attempts_worker_id", "worker_id"),
        Index("ix_task_attempts_started_at", "started_at"),
    )


class ExecutionLog(Base):
    __tablename__ = "execution_logs"

    id: Mapped[uuid.UUID] = uuid_pk()
    workflow_execution_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("workflow_executions.id", ondelete="CASCADE"), nullable=False
    )
    task_execution_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("task_executions.id", ondelete="CASCADE")
    )
    level: Mapped[LogLevel] = mapped_column(enum_col(LogLevel, "log_level"), nullable=False)
    event: Mapped[str] = mapped_column(String(50), nullable=False)
    message: Mapped[str] = mapped_column(Text, nullable=False)
    task_name: Mapped[str | None] = mapped_column(String(100))
    worker_id: Mapped[str | None] = mapped_column(String(200))
    attempt_number: Mapped[int | None] = mapped_column(Integer)
    log_metadata: Mapped[dict[str, Any]] = mapped_column("metadata", JSONB, nullable=False, default=dict)
    created_at: Mapped[datetime] = created_at_col()

    __table_args__ = (
        Index("ix_execution_logs_exec_created", "workflow_execution_id", "created_at"),
        Index("ix_execution_logs_task_execution_id", "task_execution_id"),
    )


class TaskSideEffect(Base):
    """Records externally visible side effects; the unique key makes them idempotent."""

    __tablename__ = "task_side_effects"

    id: Mapped[uuid.UUID] = uuid_pk()
    idempotency_key: Mapped[str] = mapped_column(String(200), nullable=False, unique=True)
    task_execution_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("task_executions.id", ondelete="CASCADE"), nullable=False
    )
    effect_type: Mapped[str] = mapped_column(String(50), nullable=False)
    payload: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False, default=dict)
    created_at: Mapped[datetime] = created_at_col()
