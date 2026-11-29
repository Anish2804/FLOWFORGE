"""DATA_* handlers. Data moves between tasks as Parquet artifacts referenced by path."""

from __future__ import annotations

import hashlib
import re
from typing import Annotated, Any, ClassVar, Literal

import pandas as pd
from pydantic import Field, field_validator

from app.core.config import get_settings
from app.models.enums import TaskType
from app.tasks.base import HandlerConfig, HandlerOutput, PermanentTaskError, TaskContext, TaskHandler
from app.tasks.files import atomic_write, read_frame, resolve_within, upstream_artifact, write_frame

COLUMN = Annotated[str, Field(min_length=1, max_length=200)]
ColumnType = Literal["int", "float", "string", "bool", "date"]

_FORMATS: dict[str, re.Pattern[str]] = {
    # Predefined, linear-time patterns only; user-supplied regexes are not accepted (ReDoS risk).
    "email": re.compile(r"^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$"),
    "phone": re.compile(r"^\+?[0-9][0-9 ()-]{6,20}$"),
    "zip": re.compile(r"^[0-9]{5}(-[0-9]{4})?$"),
}
_BOOL_TRUE = {"true", "1", "yes", "y", "t"}
_BOOL_FALSE = {"false", "0", "no", "n", "f"}


class DataOutput(HandlerOutput):
    artifact: str
    rows: int
    columns: list[str]


def _convert(series: pd.Series, to: str) -> pd.Series:
    """Convert a series; values that cannot be converted become NA."""
    if to == "int":
        num = pd.to_numeric(series, errors="coerce")
        whole = num.where(num.isna() | (num % 1 == 0))
        return whole.astype("Int64")
    if to == "float":
        return pd.to_numeric(series, errors="coerce").astype("Float64")
    if to == "string":
        return series.astype("string")
    if to == "bool":
        lowered = series.astype("string").str.strip().str.lower()
        out = pd.Series(pd.NA, index=series.index, dtype="boolean")
        out[lowered.isin(_BOOL_TRUE)] = True
        out[lowered.isin(_BOOL_FALSE)] = False
        return out
    if to == "date":
        return pd.to_datetime(series, errors="coerce", format="mixed")
    raise PermanentTaskError(f"Unsupported type '{to}'")


def _require_columns(df: pd.DataFrame, columns: list[str]) -> None:
    missing = [c for c in columns if c not in df.columns]
    if missing:
        raise PermanentTaskError(f"Missing columns: {missing}")


# ======================================================================== DATA_READ


class ReadConfig(HandlerConfig):
    path: str = Field(min_length=1, max_length=500, description="CSV path relative to INPUT_DIR")
    encoding: Literal["utf-8", "utf-8-sig", "latin-1", "ascii"] = "utf-8"
    delimiter: Literal[",", ";", "\t", "|"] = ","

    @field_validator("path")
    @classmethod
    def _csv_relative(cls, v: str) -> str:
        if not v.lower().endswith(".csv"):
            raise ValueError("only .csv files are supported")
        try:
            resolve_within(get_settings().input_dir, v)
        except PermanentTaskError as exc:  # surface as a validation error, not a task error
            raise ValueError(exc.message) from exc
        return v


class ReadOutput(DataOutput):
    source: str
    size_bytes: int
    dtypes: dict[str, str]


class DataReadHandler(TaskHandler[ReadConfig]):
    task_type = TaskType.DATA_READ
    Config = ReadConfig
    Output = ReadOutput
    description = "Read a CSV file from the approved input directory"

    def execute(self, config: ReadConfig, ctx: TaskContext) -> ReadOutput:
        settings = get_settings()
        path = resolve_within(ctx.input_dir, config.path)
        if not path.is_file():
            raise PermanentTaskError(f"Input file '{config.path}' does not exist")
        size = path.stat().st_size
        if size > settings.max_input_file_bytes:
            raise PermanentTaskError(f"Input file is {size} bytes; limit is {settings.max_input_file_bytes}")
        try:
            df = pd.read_csv(
                path,
                encoding=config.encoding,
                sep=config.delimiter,
                dtype="string",
                keep_default_na=True,
                encoding_errors="strict",
            )
        except UnicodeDecodeError as exc:
            raise PermanentTaskError(f"File is not valid {config.encoding}: {exc.reason}") from exc
        except (pd.errors.ParserError, pd.errors.EmptyDataError) as exc:
            raise PermanentTaskError(f"Could not parse CSV: {str(exc)[:200]}") from exc
        artifact = write_frame(ctx, df)
        return ReadOutput(
            artifact=artifact,
            rows=len(df),
            columns=list(df.columns),
            source=config.path,
            size_bytes=size,
            dtypes={c: str(t) for c, t in df.dtypes.items()},
        )


# ======================================================================== DATA_VALIDATE


class RangeRule(HandlerConfig):
    min: float | None = None
    max: float | None = None


class ValidateConfig(HandlerConfig):
    input: str | None = None
    required_columns: list[COLUMN] = Field(default_factory=list)
    column_types: dict[str, ColumnType] = Field(default_factory=dict)
    non_null: list[COLUMN] = Field(default_factory=list)
    allowed_values: dict[str, list[str]] = Field(default_factory=dict)
    ranges: dict[str, RangeRule] = Field(default_factory=dict)
    formats: dict[str, Literal["email", "phone", "zip"]] = Field(default_factory=dict)
    fail_on_error: bool = False
    max_reported_errors: int = Field(default=50, ge=0, le=1000)


class ValidateOutput(DataOutput):
    valid: bool
    missing_columns: list[str]
    missing_values: dict[str, int]
    invalid_values: dict[str, int]
    errors: list[str]


class DataValidateHandler(TaskHandler[ValidateConfig]):
    task_type = TaskType.DATA_VALIDATE
    Config = ValidateConfig
    Output = ValidateOutput
    description = "Check columns, types, missing and invalid values"

    def execute(self, config: ValidateConfig, ctx: TaskContext) -> ValidateOutput:
        _, ref = upstream_artifact(ctx, config.input)
        df = read_frame(ctx, ref)
        errors: list[str] = []
        missing_cols = [c for c in config.required_columns if c not in df.columns]
        errors += [f"Required column '{c}' is missing" for c in missing_cols]
        missing_values = {c: int(df[c].isna().sum()) for c in df.columns}
        invalid: dict[str, int] = {}

        def add_invalid(col: str, mask: pd.Series, reason: str) -> None:
            n = int(mask.sum())
            if n:
                invalid[col] = invalid.get(col, 0) + n
                rows = list(mask[mask].index[:5])
                errors.append(f"Column '{col}': {n} value(s) {reason} (rows {rows})")

        for col in config.non_null:
            if col in df.columns:
                add_invalid(col, df[col].isna(), "are missing")
        for col, typ in config.column_types.items():
            if col in df.columns:
                converted = _convert(df[col], typ)
                add_invalid(col, df[col].notna() & converted.isna(), f"are not valid {typ}")
        for col, allowed in config.allowed_values.items():
            if col in df.columns:
                add_invalid(col, df[col].notna() & ~df[col].astype("string").isin(allowed), "are not allowed")
        for col, rule in config.ranges.items():
            if col in df.columns:
                num = pd.to_numeric(df[col], errors="coerce")
                mask = pd.Series(False, index=df.index)
                if rule.min is not None:
                    mask |= num < rule.min
                if rule.max is not None:
                    mask |= num > rule.max
                add_invalid(col, mask.fillna(False).astype(bool), "are out of range")
        for col, fmt in config.formats.items():
            if col in df.columns:
                pattern = _FORMATS[fmt]
                text = df[col].astype("string")
                ok = text.map(lambda v, p=pattern: bool(p.match(v)) if isinstance(v, str) else True)
                add_invalid(col, ~ok.astype(bool), f"are not a valid {fmt}")

        valid = not errors
        if not valid and config.fail_on_error:
            raise PermanentTaskError("Validation failed: " + "; ".join(errors[:5]))
        return ValidateOutput(
            artifact=ref,
            rows=len(df),
            columns=list(df.columns),
            valid=valid,
            missing_columns=missing_cols,
            missing_values=missing_values,
            invalid_values=invalid,
            errors=errors[: config.max_reported_errors],
        )


# ======================================================================== DATA_TRANSFORM


class SelectOp(HandlerConfig):
    op: Literal["select"]
    columns: list[COLUMN] = Field(min_length=1)


class RenameOp(HandlerConfig):
    op: Literal["rename"]
    mapping: dict[str, COLUMN] = Field(min_length=1)


class CastOp(HandlerConfig):
    op: Literal["cast"]
    column: COLUMN
    to: ColumnType


class FilterOp(HandlerConfig):
    op: Literal["filter"]
    column: COLUMN
    operator: Literal["eq", "ne", "gt", "ge", "lt", "le", "in", "not_in", "not_null", "is_null", "contains"]
    value: Any = None


class DeriveOp(HandlerConfig):
    """Create/overwrite a column with a predefined transformation (no expressions are evaluated)."""

    op: Literal["derive"]
    column: COLUMN
    transform: Literal["upper", "lower", "strip", "title", "length", "concat", "multiply", "add", "round", "copy"]
    source: COLUMN
    other: COLUMN | None = None  # second column for concat
    separator: str = Field(default=" ", max_length=10)
    value: float | None = None  # operand for multiply/add, digits for round


class SortOp(HandlerConfig):
    op: Literal["sort"]
    by: list[COLUMN] = Field(min_length=1)
    ascending: bool = True


class FillNaOp(HandlerConfig):
    op: Literal["fillna"]
    column: COLUMN
    value: str | float | int | bool


class Metric(HandlerConfig):
    column: COLUMN
    func: Literal["sum", "mean", "min", "max", "count", "nunique"]


class AggregateOp(HandlerConfig):
    op: Literal["aggregate"]
    group_by: list[COLUMN] = Field(min_length=1)
    metrics: dict[str, Metric] = Field(min_length=1)


Operation = Annotated[
    SelectOp | RenameOp | CastOp | FilterOp | DeriveOp | SortOp | FillNaOp | AggregateOp,
    Field(discriminator="op"),
]


class TransformConfig(HandlerConfig):
    input: str | None = None
    operations: list[Operation] = Field(min_length=1, max_length=50)


class TransformOutput(DataOutput):
    input_rows: int
    operations_applied: int


def _filter(df: pd.DataFrame, op: FilterOp) -> pd.DataFrame:
    col = df[op.column]
    if op.operator == "not_null":
        return df[col.notna()]
    if op.operator == "is_null":
        return df[col.isna()]
    if op.operator in ("in", "not_in"):
        if not isinstance(op.value, list):
            raise PermanentTaskError("'in'/'not_in' filters need a list value")
        mask = col.astype("string").isin([str(v) for v in op.value])
        return df[mask.fillna(False) if op.operator == "in" else ~mask.fillna(False)]
    if op.operator == "contains":
        return df[col.astype("string").str.contains(str(op.value), regex=False, na=False)]
    numeric = isinstance(op.value, (int, float)) and not isinstance(op.value, bool)
    left = pd.to_numeric(col, errors="coerce") if numeric else col.astype("string")
    right = op.value if numeric else str(op.value)
    mask = {
        "eq": left == right,
        "ne": left != right,
        "gt": left > right,
        "ge": left >= right,
        "lt": left < right,
        "le": left <= right,
    }[op.operator]
    return df[mask.fillna(False).astype(bool)]


def _derive(df: pd.DataFrame, op: DeriveOp) -> pd.DataFrame:
    _require_columns(df, [op.source] + ([op.other] if op.other else []))
    src = df[op.source]
    t = op.transform
    if t in ("upper", "lower", "strip", "title"):
        out = getattr(src.astype("string").str, t)()
    elif t == "length":
        out = src.astype("string").str.len()
    elif t == "copy":
        out = src
    elif t == "concat":
        if not op.other:
            raise PermanentTaskError("concat needs 'other'")
        out = src.astype("string").fillna("") + op.separator + df[op.other].astype("string").fillna("")
    else:
        num = pd.to_numeric(src, errors="coerce")
        if op.value is None:
            raise PermanentTaskError(f"{t} needs 'value'")
        out = num * op.value if t == "multiply" else num + op.value if t == "add" else num.round(int(op.value))
    df = df.copy()
    df[op.column] = out
    return df


def apply_operations(df: pd.DataFrame, operations: list[Any]) -> pd.DataFrame:
    for op in operations:
        if isinstance(op, SelectOp):
            _require_columns(df, op.columns)
            df = df[op.columns]
        elif isinstance(op, RenameOp):
            _require_columns(df, list(op.mapping))
            df = df.rename(columns=op.mapping)
        elif isinstance(op, CastOp):
            _require_columns(df, [op.column])
            df = df.copy()
            df[op.column] = _convert(df[op.column], op.to)
        elif isinstance(op, FilterOp):
            _require_columns(df, [op.column])
            df = _filter(df, op)
        elif isinstance(op, DeriveOp):
            df = _derive(df, op)
        elif isinstance(op, SortOp):
            _require_columns(df, op.by)
            df = df.sort_values(op.by, ascending=op.ascending, kind="mergesort")
        elif isinstance(op, FillNaOp):
            _require_columns(df, [op.column])
            df = df.copy()
            df[op.column] = df[op.column].fillna(op.value)
        elif isinstance(op, AggregateOp):
            _require_columns(df, op.group_by + [m.column for m in op.metrics.values()])
            work = df.copy()
            for m in op.metrics.values():
                if m.func in ("sum", "mean", "min", "max"):
                    work[m.column] = pd.to_numeric(work[m.column], errors="coerce")
            df = (
                work.groupby(op.group_by, dropna=False)
                .agg(**{name: (m.column, m.func) for name, m in op.metrics.items()})
                .reset_index()
            )
    return df.reset_index(drop=True)


class DataTransformHandler(TaskHandler[TransformConfig]):
    task_type = TaskType.DATA_TRANSFORM
    Config = TransformConfig
    Output = TransformOutput
    description = "Select, rename, cast, filter, derive, sort, fill and aggregate columns"

    def execute(self, config: TransformConfig, ctx: TaskContext) -> TransformOutput:
        _, ref = upstream_artifact(ctx, config.input)
        df = read_frame(ctx, ref)
        out = apply_operations(df, list(config.operations))
        artifact = write_frame(ctx, out)
        return TransformOutput(
            artifact=artifact,
            rows=len(out),
            columns=[str(c) for c in out.columns],
            input_rows=len(df),
            operations_applied=len(config.operations),
        )


# ======================================================================== DATA_DEDUPLICATE


class DedupeConfig(HandlerConfig):
    input: str | None = None
    key_columns: list[COLUMN] | None = None
    keep: Literal["first", "last"] = "first"
    case_insensitive: bool = False


class DedupeOutput(DataOutput):
    original_count: int
    removed_count: int
    remaining_count: int


class DataDeduplicateHandler(TaskHandler[DedupeConfig]):
    task_type = TaskType.DATA_DEDUPLICATE
    Config = DedupeConfig
    Output = DedupeOutput
    description = "Remove duplicate records, optionally by key columns"

    def execute(self, config: DedupeConfig, ctx: TaskContext) -> DedupeOutput:
        _, ref = upstream_artifact(ctx, config.input)
        df = read_frame(ctx, ref)
        keys = config.key_columns or list(df.columns)
        _require_columns(df, keys)
        basis = df[keys]
        if config.case_insensitive:
            basis = basis.apply(lambda s: s.astype("string").str.strip().str.lower())
        out = df[~basis.duplicated(keep=config.keep)].reset_index(drop=True)
        artifact = write_frame(ctx, out)
        return DedupeOutput(
            artifact=artifact,
            rows=len(out),
            columns=list(out.columns),
            original_count=len(df),
            removed_count=len(df) - len(out),
            remaining_count=len(out),
        )


# ======================================================================== DATA_EXPORT


class ExportConfig(HandlerConfig):
    input: str | None = None
    filename_prefix: str = Field(default="export", pattern=r"^[A-Za-z0-9_-]{1,50}$")


class ExportOutput(HandlerOutput):
    output_file: str
    rows: int
    columns: list[str]
    size_bytes: int
    sha256: str
    side_effect_recorded: bool


class DataExportHandler(TaskHandler[ExportConfig]):
    task_type = TaskType.DATA_EXPORT
    Config = ExportConfig
    Output = ExportOutput
    description = "Export data to a CSV file with a generated safe name"
    side_effect: ClassVar[str] = "csv_export"

    def execute(self, config: ExportConfig, ctx: TaskContext) -> ExportOutput:
        _, ref = upstream_artifact(ctx, config.input)
        df = read_frame(ctx, ref)
        # Deterministic generated name per task execution: retries overwrite the same file (idempotent).
        filename = f"{config.filename_prefix}_{ctx.execution_id.hex[:8]}_{ctx.task_execution_id.hex[:8]}.csv"
        target = resolve_within(ctx.output_dir, filename)
        atomic_write(target, lambda p: df.to_csv(p, index=False))
        data = target.read_bytes()
        digest = hashlib.sha256(data).hexdigest()
        recorded = False
        if ctx.record_side_effect is not None:
            recorded = ctx.record_side_effect(
                f"export:{ctx.task_execution_id}", self.side_effect, {"file": filename, "sha256": digest}
            )
        return ExportOutput(
            output_file=filename,
            rows=len(df),
            columns=list(df.columns),
            size_bytes=len(data),
            sha256=digest,
            side_effect_recorded=recorded,
        )
