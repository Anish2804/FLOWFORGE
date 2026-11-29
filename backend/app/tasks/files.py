"""Safe file helpers: every path is resolved and must stay inside its configured root."""

from __future__ import annotations

import os
import re
import tempfile
from pathlib import Path

import pandas as pd

from app.tasks.base import PermanentTaskError, TaskContext

_SAFE_SEGMENT = re.compile(r"[^A-Za-z0-9_.-]+")


def safe_name(value: str, max_len: int = 80) -> str:
    cleaned = _SAFE_SEGMENT.sub("_", value).strip("._") or "task"
    return cleaned[:max_len]


def resolve_within(root: Path, relative: str) -> Path:
    """Resolve ``relative`` under ``root``; reject absolute paths, traversal and symlink escapes."""
    if not relative or "\x00" in relative:
        raise PermanentTaskError("Path must be a non-empty relative path")
    candidate = Path(relative)
    if candidate.is_absolute() or candidate.drive:
        raise PermanentTaskError("Absolute paths are not allowed")
    root_resolved = root.resolve()
    target = (root_resolved / candidate).resolve()
    if not target.is_relative_to(root_resolved):
        raise PermanentTaskError("Path escapes the permitted directory")
    return target


def artifact_path(ctx: TaskContext) -> Path:
    # task execution id suffix keeps names unique even if two task names sanitise identically
    return ctx.execution_artifacts / f"{safe_name(ctx.task_name)}-{ctx.task_execution_id.hex[:12]}.parquet"


def atomic_write(target: Path, writer) -> None:  # type: ignore[no-untyped-def]
    """Write to a temp file in the same directory then rename: readers never see partial files and
    a retried/duplicated attempt simply replaces the file with identical content."""
    target.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=target.parent, prefix=".tmp-", suffix=target.suffix)
    os.close(fd)
    try:
        writer(Path(tmp))
        os.replace(tmp, target)
    finally:
        if os.path.exists(tmp):
            os.unlink(tmp)


def write_frame(ctx: TaskContext, df: pd.DataFrame) -> str:
    target = artifact_path(ctx)
    atomic_write(target, lambda p: df.to_parquet(p, index=False))
    return target.relative_to(ctx.artifacts_dir).as_posix()


def read_frame(ctx: TaskContext, artifact_ref: str) -> pd.DataFrame:
    path = resolve_within(ctx.artifacts_dir, artifact_ref)
    if not path.exists():
        raise PermanentTaskError(f"Upstream artifact '{artifact_ref}' does not exist")
    return pd.read_parquet(path)


def upstream_artifact(ctx: TaskContext, input_task: str | None) -> tuple[str, str]:
    """Pick the upstream data artifact: explicit ``input`` task name, else the single upstream that
    produced one. Returns (task_name, artifact_ref)."""
    if input_task:
        res = ctx.upstream.get(input_task)
        if res is None:
            raise PermanentTaskError(f"Input task '{input_task}' is not an upstream dependency of this task")
        if not res.get("artifact"):
            raise PermanentTaskError(f"Upstream task '{input_task}' did not produce a data artifact")
        return input_task, res["artifact"]
    producers = sorted((name, r["artifact"]) for name, r in ctx.upstream.items() if r and r.get("artifact"))
    if not producers:
        raise PermanentTaskError("No upstream task produced a data artifact; add a dependency on a data task")
    if len(producers) > 1:
        names = ", ".join(n for n, _ in producers)
        raise PermanentTaskError(f"Several upstream data artifacts ({names}); set 'input' to choose one")
    return producers[0]
