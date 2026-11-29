"""Task handler contract.

A handler declares:
- ``task_type``                       — the TaskType it implements
- ``Config``                          — Pydantic input schema (validated on save AND before execution)
- ``Output``                          — Pydantic output schema (results are validated before persisting)
- ``default_timeout_seconds``         — used when the task has no explicit timeout
- ``retry_policy``                    — which errors are retryable is decided by the error class
- ``execute(config, ctx) -> Output``  — does the work; must be idempotent for the same task execution

Handlers never receive raw user code. Large data travels as artifact references, not in messages.
"""

from __future__ import annotations

import threading
import uuid
from abc import ABC, abstractmethod
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, ClassVar, Generic, TypeVar

from pydantic import BaseModel, ConfigDict, Field

from app.models.enums import TaskType

# ------------------------------------------------------------------ errors


class TaskError(Exception):
    """Base error raised by handlers. ``retryable`` drives the retry decision."""

    retryable: ClassVar[bool] = False
    error_type: ClassVar[str] = "task_error"

    def __init__(self, message: str) -> None:
        super().__init__(message)
        self.message = message


class RetryableTaskError(TaskError):
    retryable = True
    error_type = "retryable_error"


class PermanentTaskError(TaskError):
    retryable = False
    error_type = "permanent_error"


class TaskTimeoutError(RetryableTaskError):
    error_type = "timeout"


class TaskCancelledError(TaskError):
    retryable = False
    error_type = "cancelled"


def classify(exc: BaseException) -> tuple[bool, str, str]:
    """Return (retryable, error_type, safe_message) for any exception."""
    if isinstance(exc, TaskError):
        return exc.retryable, exc.error_type, exc.message
    from app.core.errors import ValidationFailedError

    if isinstance(exc, ValidationFailedError):  # configuration rejected at execution time
        return False, "invalid_configuration", exc.message[:500]
    if isinstance(exc, (ConnectionError, TimeoutError, OSError)):
        return True, "io_error", f"{type(exc).__name__}: {exc}"[:500]
    # Unknown programming errors are not retried: they would fail the same way again.
    return False, "internal_error", f"{type(exc).__name__}: {exc}"[:500]


# ------------------------------------------------------------------ schemas


class FaultInjection(BaseModel):
    """Test-only controlled failures; honoured only when FAULT_INJECTION_ENABLED=true.
    Each counter applies to attempts 1..N of the task execution."""

    model_config = ConfigDict(extra="forbid")
    fail_attempts: int = Field(default=0, ge=0, le=10)
    error: str = Field(default="transient", pattern="^(transient|permanent)$")
    timeout_attempts: int = Field(default=0, ge=0, le=10)
    crash_attempts: int = Field(default=0, ge=0, le=10)


class HandlerConfig(BaseModel):
    model_config = ConfigDict(extra="forbid")
    fault_injection: FaultInjection | None = None


class HandlerOutput(BaseModel):
    model_config = ConfigDict(extra="allow")


@dataclass(frozen=True)
class RetryPolicy:
    backoff_base_seconds: float = 1.0
    backoff_max_seconds: float = 60.0

    def delay_for(self, attempt: int) -> float:
        """Exponential backoff: base * 2^(attempt-1), capped. Jitter is applied by the caller."""
        return min(self.backoff_max_seconds, self.backoff_base_seconds * (2 ** max(0, attempt - 1)))


# ------------------------------------------------------------------ context


@dataclass
class TaskContext:
    execution_id: uuid.UUID
    task_execution_id: uuid.UUID
    task_name: str
    attempt_number: int
    worker_id: str
    upstream: dict[str, dict[str, Any]]  # upstream task name -> its persisted result
    artifacts_dir: Path
    input_dir: Path
    output_dir: Path
    cancel_event: threading.Event = field(default_factory=threading.Event)
    record_side_effect: Callable[[str, str, dict[str, Any]], bool] | None = None
    log: Callable[[str, str, dict[str, Any] | None], None] | None = None

    def check_cancelled(self) -> None:
        if self.cancel_event.is_set():
            raise TaskCancelledError("Task was cancelled or its lease was lost")

    @property
    def execution_artifacts(self) -> Path:
        return self.artifacts_dir / str(self.execution_id)

    def emit(self, message: str, level: str = "INFO", metadata: dict[str, Any] | None = None) -> None:
        if self.log is not None:
            self.log(level, message, metadata)


C = TypeVar("C", bound=HandlerConfig)


class TaskHandler(ABC, Generic[C]):
    task_type: ClassVar[TaskType]
    Config: ClassVar[type[HandlerConfig]]
    Output: ClassVar[type[HandlerOutput]] = HandlerOutput
    default_timeout_seconds: ClassVar[int] = 60
    retry_policy: ClassVar[RetryPolicy] = RetryPolicy()
    description: ClassVar[str] = ""

    def parse(self, configuration: dict[str, Any]) -> C:
        return self.Config.model_validate(configuration)  # type: ignore[return-value]

    @abstractmethod
    def execute(self, config: C, ctx: TaskContext) -> HandlerOutput: ...
