from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any, Literal

from pydantic import BaseModel, Field, field_validator

from app.models.enums import ExecutionStatus, TaskType, WorkflowStatus
from app.schemas.common import ORMModel

TASK_NAME_PATTERN = r"^[A-Za-z0-9][A-Za-z0-9 _\-.]{0,99}$"
MAX_TASKS_PER_WORKFLOW = 2000


class WorkflowCreate(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    description: str = Field(default="", max_length=5000)

    @field_validator("name")
    @classmethod
    def _strip(cls, v: str) -> str:
        v = v.strip()
        if not v:
            raise ValueError("name must not be blank")
        return v


class WorkflowUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=200)
    description: str | None = Field(default=None, max_length=5000)


class LastExecution(BaseModel):
    id: uuid.UUID
    status: ExecutionStatus
    created_at: datetime


class WorkflowRead(ORMModel):
    id: uuid.UUID
    name: str
    description: str
    status: WorkflowStatus
    version: int
    created_at: datetime
    updated_at: datetime
    task_count: int = 0
    last_execution: LastExecution | None = None


class TaskBase(BaseModel):
    task_type: TaskType
    configuration: dict[str, Any] = Field(default_factory=dict)
    timeout_seconds: int = Field(default=60, ge=1, le=3600)
    max_retries: int = Field(default=3, ge=0, le=10)
    position_x: float = 0.0
    position_y: float = 0.0


class TaskCreate(TaskBase):
    name: str = Field(pattern=TASK_NAME_PATTERN)


class TaskUpdate(BaseModel):
    name: str | None = Field(default=None, pattern=TASK_NAME_PATTERN)
    task_type: TaskType | None = None
    configuration: dict[str, Any] | None = None
    timeout_seconds: int | None = Field(default=None, ge=1, le=3600)
    max_retries: int | None = Field(default=None, ge=0, le=10)
    position_x: float | None = None
    position_y: float | None = None


class TaskRead(ORMModel):
    id: uuid.UUID
    workflow_id: uuid.UUID
    name: str
    task_type: TaskType
    configuration: dict[str, Any]
    timeout_seconds: int
    max_retries: int
    position_x: float
    position_y: float
    created_at: datetime
    updated_at: datetime


class DependencyCreate(BaseModel):
    task_id: uuid.UUID = Field(description="The dependent task")
    depends_on_task_id: uuid.UUID = Field(description="The prerequisite task")


class DependencyRead(ORMModel):
    id: uuid.UUID
    workflow_id: uuid.UUID
    task_id: uuid.UUID
    depends_on_task_id: uuid.UUID
    created_at: datetime


class WorkflowDetail(WorkflowRead):
    tasks: list[TaskRead]
    dependencies: list[DependencyRead]


# ---- Import / export / full-definition save (documented JSON format) ----


class DefinitionTask(TaskBase):
    name: str = Field(pattern=TASK_NAME_PATTERN)


class DefinitionEdge(BaseModel):
    task: str = Field(description="Name of the dependent task")
    depends_on: str = Field(description="Name of the prerequisite task")


class WorkflowDefinition(BaseModel):
    """Format `flowforge.workflow/v1`. Dependencies reference tasks by name."""

    format: Literal["flowforge.workflow/v1"] = "flowforge.workflow/v1"
    name: str = Field(min_length=1, max_length=200)
    description: str = Field(default="", max_length=5000)
    tasks: list[DefinitionTask] = Field(default_factory=list, max_length=MAX_TASKS_PER_WORKFLOW)
    dependencies: list[DefinitionEdge] = Field(default_factory=list)


class DefinitionReplace(BaseModel):
    """Body for PUT /workflows/{id}/definition (used by the visual builder's Save)."""

    tasks: list[DefinitionTask] = Field(default_factory=list, max_length=MAX_TASKS_PER_WORKFLOW)
    dependencies: list[DefinitionEdge] = Field(default_factory=list)
