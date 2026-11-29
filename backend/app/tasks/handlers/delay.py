from __future__ import annotations

import time

from pydantic import Field, field_validator

from app.core.config import get_settings
from app.models.enums import TaskType
from app.tasks.base import HandlerConfig, HandlerOutput, TaskContext, TaskHandler


class DelayConfig(HandlerConfig):
    seconds: float = Field(default=1.0, ge=0)

    @field_validator("seconds")
    @classmethod
    def _cap(cls, v: float) -> float:
        cap = get_settings().max_delay_seconds
        if v > cap:
            raise ValueError(f"seconds must be <= {cap}")
        return v


class DelayOutput(HandlerOutput):
    slept_seconds: float


class DelayHandler(TaskHandler[DelayConfig]):
    """Controlled waiting for test workloads. Interruptible through the cancel event."""

    task_type = TaskType.DELAY
    Config = DelayConfig
    Output = DelayOutput
    description = "Wait for a bounded number of seconds (test workloads)"

    def execute(self, config: DelayConfig, ctx: TaskContext) -> DelayOutput:
        start = time.perf_counter()
        ctx.cancel_event.wait(config.seconds)
        ctx.check_cancelled()
        return DelayOutput(slept_seconds=round(time.perf_counter() - start, 4))
