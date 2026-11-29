"""PYTHON_OPERATION: runs one of a fixed set of registered Python functions.

User input selects an operation by name and supplies validated parameters. No source code is ever
accepted, evaluated or executed.
"""

from __future__ import annotations

import hashlib
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

from app.models.enums import TaskType
from app.tasks.base import HandlerConfig, HandlerOutput, PermanentTaskError, TaskContext, TaskHandler
from app.tasks.files import read_frame, upstream_artifact


class _Params(BaseModel):
    model_config = ConfigDict(extra="forbid")


class SumParams(_Params):
    values: list[float] = Field(min_length=1, max_length=10_000)


class TextParams(_Params):
    text: str = Field(max_length=100_000)


class FibonacciParams(_Params):
    n: int = Field(ge=0, le=90)


class CpuWorkParams(_Params):
    iterations: int = Field(ge=1, le=2_000_000)


class InputParams(_Params):
    input: str | None = None


class SideEffectParams(_Params):
    label: str = Field(default="effect", max_length=100)


class EmptyParams(_Params):
    pass


@dataclass(frozen=True)
class Operation:
    params: type[_Params]
    fn: Callable[[Any, TaskContext], dict[str, Any]]
    description: str


def _sum(p: SumParams, _: TaskContext) -> dict[str, Any]:
    return {"sum": sum(p.values), "count": len(p.values)}


def _word_count(p: TextParams, _: TaskContext) -> dict[str, Any]:
    return {"words": len(p.text.split()), "characters": len(p.text)}


def _hash_text(p: TextParams, _: TaskContext) -> dict[str, Any]:
    return {"sha256": hashlib.sha256(p.text.encode()).hexdigest()}


def _fibonacci(p: FibonacciParams, _: TaskContext) -> dict[str, Any]:
    a, b = 0, 1
    for _i in range(p.n):
        a, b = b, a + b
    return {"n": p.n, "value": a}


def _cpu_work(p: CpuWorkParams, ctx: TaskContext) -> dict[str, Any]:
    digest = b"flowforge"
    for i in range(p.iterations):
        digest = hashlib.sha256(digest).digest()
        if i % 50_000 == 0:
            ctx.check_cancelled()
    return {"iterations": p.iterations, "digest": digest.hex()[:16]}


def _extract_metadata(p: InputParams, ctx: TaskContext) -> dict[str, Any]:
    name, ref = upstream_artifact(ctx, p.input)
    df = read_frame(ctx, ref)
    return {
        "source_task": name,
        "rows": len(df),
        "column_count": len(df.columns),
        "columns": list(map(str, df.columns)),
        "dtypes": {str(c): str(t) for c, t in df.dtypes.items()},
        "memory_bytes": int(df.memory_usage(deep=True).sum()),
    }


def _detect_missing(p: InputParams, ctx: TaskContext) -> dict[str, Any]:
    name, ref = upstream_artifact(ctx, p.input)
    df = read_frame(ctx, ref)
    missing = {str(c): int(n) for c, n in df.isna().sum().items()}
    rows_with_missing = int(df.isna().any(axis=1).sum())
    total = len(df) * max(1, len(df.columns))
    return {
        "source_task": name,
        "missing_by_column": missing,
        "rows_with_missing": rows_with_missing,
        "missing_ratio": round(sum(missing.values()) / total, 6) if len(df) else 0.0,
    }


def _summarize_upstream(_: EmptyParams, ctx: TaskContext) -> dict[str, Any]:
    """Processing summary: compact view of every upstream result (no data copied)."""
    keep = (
        "rows",
        "original_count",
        "removed_count",
        "remaining_count",
        "valid",
        "output_file",
        "missing_by_column",
        "invalid_values",
        "rows_with_missing",
        "column_count",
    )
    summary = {name: {k: r[k] for k in keep if k in r} for name, r in sorted(ctx.upstream.items()) if r}
    return {"upstream_tasks": len(ctx.upstream), "summary": summary}


def _record_side_effect(p: SideEffectParams, ctx: TaskContext) -> dict[str, Any]:
    """Idempotent externally visible effect, keyed by task execution (used by reliability tests)."""
    if ctx.record_side_effect is None:
        raise PermanentTaskError("Side-effect recording is unavailable")
    created = ctx.record_side_effect(f"effect:{ctx.task_execution_id}", "benchmark_effect", {"label": p.label})
    return {"label": p.label, "created": created}


OPERATIONS: dict[str, Operation] = {
    "sum_numbers": Operation(SumParams, _sum, "Sum a list of numbers"),
    "word_count": Operation(TextParams, _word_count, "Count words and characters"),
    "hash_text": Operation(TextParams, _hash_text, "SHA-256 of a text"),
    "fibonacci": Operation(FibonacciParams, _fibonacci, "n-th Fibonacci number (n <= 90)"),
    "cpu_work": Operation(CpuWorkParams, _cpu_work, "Bounded CPU work (repeated hashing)"),
    "extract_metadata": Operation(InputParams, _extract_metadata, "Column/row metadata of an upstream dataset"),
    "detect_missing": Operation(InputParams, _detect_missing, "Missing value counts of an upstream dataset"),
    "summarize_upstream": Operation(EmptyParams, _summarize_upstream, "Summarise all upstream results"),
    "record_side_effect": Operation(SideEffectParams, _record_side_effect, "Record one idempotent side effect"),
}


class PythonOpConfig(HandlerConfig):
    operation: Literal[tuple(OPERATIONS)]  # type: ignore[valid-type]
    params: dict[str, Any] = Field(default_factory=dict)

    @model_validator(mode="after")
    def _params(self) -> PythonOpConfig:
        OPERATIONS[self.operation].params.model_validate(self.params)
        return self


class PythonOpOutput(HandlerOutput):
    operation: str


class PythonOperationHandler(TaskHandler[PythonOpConfig]):
    task_type = TaskType.PYTHON_OPERATION
    Config = PythonOpConfig
    Output = PythonOpOutput
    description = "Run a predefined registered Python operation"

    def execute(self, config: PythonOpConfig, ctx: TaskContext) -> PythonOpOutput:
        op = OPERATIONS[config.operation]
        params = op.params.model_validate(config.params)
        result = op.fn(params, ctx)
        return PythonOpOutput(operation=config.operation, **result)


__all__ = ["OPERATIONS", "PythonOperationHandler"]
