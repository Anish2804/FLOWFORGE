"""Registry of explicitly permitted task handlers. Only types registered here can be executed."""

from __future__ import annotations

from typing import Any

from pydantic import ValidationError

from app.core.config import get_settings
from app.core.errors import ValidationFailedError
from app.models.enums import TaskType
from app.tasks.base import HandlerConfig, TaskHandler
from app.tasks.handlers.data import (
    DataDeduplicateHandler,
    DataExportHandler,
    DataReadHandler,
    DataTransformHandler,
    DataValidateHandler,
)
from app.tasks.handlers.delay import DelayHandler
from app.tasks.handlers.http import HttpRequestHandler
from app.tasks.handlers.python_ops import OPERATIONS, PythonOperationHandler

_HANDLERS: dict[TaskType, TaskHandler[Any]] = {
    h.task_type: h
    for h in (
        DataReadHandler(),
        DataValidateHandler(),
        DataTransformHandler(),
        DataDeduplicateHandler(),
        DataExportHandler(),
        HttpRequestHandler(),
        DelayHandler(),
        PythonOperationHandler(),
    )
}
assert set(_HANDLERS) == set(TaskType), "every TaskType must have exactly one handler"


def get_handler(task_type: TaskType | str) -> TaskHandler[Any]:
    try:
        return _HANDLERS[TaskType(task_type)]
    except (KeyError, ValueError) as exc:
        raise ValidationFailedError(f"Unknown task type '{task_type}'") from exc


def parse_config(task_type: TaskType | str, configuration: dict[str, Any]) -> HandlerConfig:
    handler = get_handler(task_type)
    try:
        cfg = handler.parse(configuration or {})
    except ValidationError as exc:
        issues = [{"loc": ".".join(map(str, e["loc"])), "msg": e["msg"]} for e in exc.errors(include_url=False)]
        summary = "; ".join(f"{i['loc'] or 'configuration'}: {i['msg']}" for i in issues[:5])
        raise ValidationFailedError(summary, details=issues) from exc
    if cfg.fault_injection is not None and not get_settings().fault_injection_enabled:
        raise ValidationFailedError("fault_injection is only allowed when FAULT_INJECTION_ENABLED=true")
    return cfg


def validate_config(task_type: TaskType, configuration: dict[str, Any]) -> dict[str, Any]:
    """Validate and normalise; returns the configuration to store (defaults filled, unset omitted)."""
    return parse_config(task_type, configuration).model_dump(mode="json", exclude_unset=True)


def describe() -> list[dict[str, Any]]:
    """Catalog for the UI node library: type, description, JSON schemas, defaults."""
    out = []
    for t, h in _HANDLERS.items():
        item: dict[str, Any] = {
            "task_type": t.value,
            "description": h.description,
            "default_timeout_seconds": h.default_timeout_seconds,
            "input_schema": h.Config.model_json_schema(),
            "output_schema": h.Output.model_json_schema(),
        }
        if t is TaskType.PYTHON_OPERATION:
            item["operations"] = {
                name: {"description": op.description, "params_schema": op.params.model_json_schema()}
                for name, op in OPERATIONS.items()
            }
        out.append(item)
    return out
