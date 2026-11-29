from __future__ import annotations

import json
import threading
import uuid
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from typing import Any

import pandas as pd
import pytest

from app.core.config import get_settings
from app.core.errors import ValidationFailedError
from app.models.enums import TaskType
from app.tasks.base import PermanentTaskError, RetryableTaskError, TaskCancelledError, TaskContext, classify
from app.tasks.files import resolve_within
from app.tasks.registry import describe, get_handler, parse_config, validate_config

CSV = """customer_id,name,email,age,country,signup_date
1,Ada Lovelace,ada@example.com,36,UK,2024-01-03
2,Alan Turing,alan@example.com,41,UK,2024-02-11
2,Alan Turing,alan@example.com,41,UK,2024-02-11
3,grace hopper,not-an-email,,US,2024-03-15
4,Linus T,linus@example.com,abc,FI,2024-04-01
"""


@pytest.fixture
def ctx(tmp_path: Path) -> TaskContext:
    s = get_settings()
    return TaskContext(
        execution_id=uuid.uuid4(),
        task_execution_id=uuid.uuid4(),
        task_name="t",
        attempt_number=1,
        worker_id="w",
        upstream={},
        artifacts_dir=s.artifacts_dir.resolve(),
        input_dir=s.input_dir.resolve(),
        output_dir=s.output_dir.resolve(),
    )


@pytest.fixture
def customers(input_dir: Path) -> str:
    (input_dir / "unit_customers.csv").write_text(CSV, encoding="utf-8")
    return "unit_customers.csv"


def run(task_type: TaskType, config: dict[str, Any], ctx: TaskContext, name: str = "t") -> dict[str, Any]:
    h = get_handler(task_type)
    ctx.task_name = name
    ctx.task_execution_id = uuid.uuid4()
    out = h.execute(parse_config(task_type, config), ctx).model_dump(mode="json")
    ctx.upstream[name] = out
    return out


class TestDataHandlers:
    def test_read_validate_dedupe_transform_export_chain(self, ctx: TaskContext, customers: str) -> None:
        read = run(TaskType.DATA_READ, {"path": customers}, ctx, "read")
        assert read["rows"] == 5 and read["columns"][0] == "customer_id" and read["size_bytes"] > 0

        ctx.upstream = {"read": read}
        val = run(
            TaskType.DATA_VALIDATE,
            {
                "required_columns": ["customer_id", "email", "phone"],
                "column_types": {"age": "int", "signup_date": "date"},
                "formats": {"email": "email"},
                "non_null": ["age"],
                "ranges": {"age": {"min": 18, "max": 120}},
                "allowed_values": {"country": ["UK", "US"]},
            },
            ctx,
            "validate",
        )
        assert val["valid"] is False
        assert val["missing_columns"] == ["phone"]
        assert val["missing_values"]["age"] == 1
        assert val["invalid_values"] == {"age": 2, "email": 1, "country": 1}

        ctx.upstream = {"read": read}
        dd = run(TaskType.DATA_DEDUPLICATE, {"key_columns": ["customer_id"]}, ctx, "dedupe")
        assert (dd["original_count"], dd["removed_count"], dd["remaining_count"]) == (5, 1, 4)

        ctx.upstream = {"dedupe": dd}
        tr = run(
            TaskType.DATA_TRANSFORM,
            {
                "operations": [
                    {"op": "derive", "column": "name", "transform": "title", "source": "name"},
                    {"op": "derive", "column": "email", "transform": "lower", "source": "email"},
                    {"op": "cast", "column": "age", "to": "int"},
                    {"op": "filter", "column": "age", "operator": "not_null"},
                    {"op": "filter", "column": "age", "operator": "ge", "value": 37},
                    {"op": "rename", "mapping": {"customer_id": "id"}},
                    {"op": "sort", "by": ["id"], "ascending": False},
                    {"op": "select", "columns": ["id", "name", "age"]},
                ]
            },
            ctx,
            "transform",
        )
        assert tr["rows"] == 1 and tr["columns"] == ["id", "name", "age"] and tr["input_rows"] == 4

        ctx.upstream = {"transform": tr}
        ex = run(TaskType.DATA_EXPORT, {"filename_prefix": "clean"}, ctx, "export")
        out = ctx.output_dir / ex["output_file"]
        assert out.exists() and ex["rows"] == 1 and ex["output_file"].startswith("clean_")
        assert pd.read_csv(out).to_dict("records") == [{"id": 2, "name": "Alan Turing", "age": 41}]

    def test_aggregate_and_fill(self, ctx: TaskContext, customers: str) -> None:
        read = run(TaskType.DATA_READ, {"path": customers}, ctx, "read")
        ctx.upstream = {"read": read}
        agg = run(
            TaskType.DATA_TRANSFORM,
            {
                "operations": [
                    {"op": "fillna", "column": "age", "value": "0"},
                    {
                        "op": "aggregate",
                        "group_by": ["country"],
                        "metrics": {
                            "customers": {"column": "customer_id", "func": "count"},
                            "max_age": {"column": "age", "func": "max"},
                        },
                    },
                    {"op": "sort", "by": ["country"]},
                ]
            },
            ctx,
            "agg",
        )
        df = pd.read_parquet(ctx.artifacts_dir / agg["artifact"])
        assert df.to_dict("records")[-1] == {"country": "US", "customers": 1, "max_age": 0.0}
        assert dict(zip(df["country"], df["customers"], strict=True)) == {"FI": 1, "UK": 3, "US": 1}

    def test_validate_fail_on_error_is_permanent(self, ctx: TaskContext, customers: str) -> None:
        ctx.upstream = {"read": run(TaskType.DATA_READ, {"path": customers}, ctx, "read")}
        with pytest.raises(PermanentTaskError, match="Validation failed"):
            run(TaskType.DATA_VALIDATE, {"required_columns": ["nope"], "fail_on_error": True}, ctx)

    def test_missing_file_and_bad_encoding(self, ctx: TaskContext, input_dir: Path) -> None:
        with pytest.raises(PermanentTaskError, match="does not exist"):
            run(TaskType.DATA_READ, {"path": "absent.csv"}, ctx)
        (input_dir / "latin.csv").write_bytes("name\nJos\xe9\n".encode("latin-1"))
        with pytest.raises(PermanentTaskError, match="not valid utf-8"):
            run(TaskType.DATA_READ, {"path": "latin.csv"}, ctx)
        assert run(TaskType.DATA_READ, {"path": "latin.csv", "encoding": "latin-1"}, ctx)["rows"] == 1

    def test_file_size_limit(self, ctx: TaskContext, input_dir: Path, settings, monkeypatch) -> None:  # type: ignore[no-untyped-def]
        (input_dir / "big.csv").write_text("a\n" + "1\n" * 100)
        monkeypatch.setattr(settings, "max_input_file_bytes", 10)
        with pytest.raises(PermanentTaskError, match="limit"):
            run(TaskType.DATA_READ, {"path": "big.csv"}, ctx)

    def test_upstream_selection_rules(self, ctx: TaskContext) -> None:
        with pytest.raises(PermanentTaskError, match="No upstream"):
            run(TaskType.DATA_DEDUPLICATE, {}, ctx)
        ctx.upstream = {"a": {"artifact": "x.parquet"}, "b": {"artifact": "y.parquet"}}
        with pytest.raises(PermanentTaskError, match="set 'input'"):
            run(TaskType.DATA_DEDUPLICATE, {}, ctx)
        with pytest.raises(PermanentTaskError, match="not an upstream"):
            run(TaskType.DATA_DEDUPLICATE, {"input": "zzz"}, ctx)

    def test_missing_column_in_transform(self, ctx: TaskContext, customers: str) -> None:
        ctx.upstream = {"read": run(TaskType.DATA_READ, {"path": customers}, ctx, "read")}
        with pytest.raises(PermanentTaskError, match="Missing columns"):
            run(TaskType.DATA_TRANSFORM, {"operations": [{"op": "select", "columns": ["nope"]}]}, ctx)


class TestPathSafety:
    @pytest.mark.parametrize("bad", ["../secret.csv", "/etc/passwd.csv", "a/../../x.csv", "", "x\x00.csv"])
    def test_resolve_within_rejects(self, tmp_path: Path, bad: str) -> None:
        with pytest.raises(PermanentTaskError):
            resolve_within(tmp_path, bad)

    def test_symlink_escape_rejected(self, tmp_path: Path) -> None:
        root = tmp_path / "root"
        root.mkdir()
        (root / "link").symlink_to(tmp_path)
        with pytest.raises(PermanentTaskError):
            resolve_within(root, "link/outside.csv")

    def test_read_config_rejects_traversal_and_non_csv(self) -> None:
        for path in ("../x.csv", "/abs.csv", "data.txt"):
            with pytest.raises(ValidationFailedError):
                validate_config(TaskType.DATA_READ, {"path": path})

    def test_export_prefix_is_restricted(self) -> None:
        with pytest.raises(ValidationFailedError):
            validate_config(TaskType.DATA_EXPORT, {"filename_prefix": "../../evil"})


class _Handler(BaseHTTPRequestHandler):
    def do_GET(self) -> None:
        code = int(self.path.strip("/") or 200)
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        self.wfile.write(json.dumps({"path": self.path}).encode())

    do_POST = do_GET

    def log_message(self, *args: object) -> None:
        pass


@pytest.fixture
def local_server(settings, monkeypatch):  # type: ignore[no-untyped-def]
    server = HTTPServer(("127.0.0.1", 0), _Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    monkeypatch.setattr(settings, "http_allowed_private_hosts", "127.0.0.1")
    yield f"http://127.0.0.1:{server.server_port}"
    server.shutdown()


class TestHttpHandler:
    @pytest.mark.parametrize(
        "url",
        [
            "http://127.0.0.1/",
            "http://localhost:8000/",
            "http://10.0.0.5/",
            "http://169.254.169.254/latest/meta-data",
            "http://[::1]/",
        ],
    )
    def test_ssrf_blocked(self, ctx: TaskContext, url: str) -> None:
        with pytest.raises(PermanentTaskError, match="non-public"):
            run(TaskType.HTTP_REQUEST, {"url": url}, ctx)

    def test_config_validation(self) -> None:
        for cfg in (
            {"url": "ftp://example.com/x"},
            {"url": "http://u:p@example.com/"},
            {"url": "http://example.com", "headers": {"Host": "x"}},
            {"url": "http://example.com", "read_timeout": 999},
            {"url": "http://e.com", "method": "DELETE"},
        ):
            with pytest.raises(ValidationFailedError):
                validate_config(TaskType.HTTP_REQUEST, cfg)

    def test_success_and_status_classification(self, ctx: TaskContext, local_server: str) -> None:
        ok = run(TaskType.HTTP_REQUEST, {"url": f"{local_server}/200"}, ctx)
        assert ok["status_code"] == 200 and ok["body"] == {"path": "/200"}
        post = run(TaskType.HTTP_REQUEST, {"url": f"{local_server}/201", "method": "POST", "json_body": {"a": 1}}, ctx)
        assert post["status_code"] == 201
        with pytest.raises(RetryableTaskError):
            run(TaskType.HTTP_REQUEST, {"url": f"{local_server}/503"}, ctx)
        with pytest.raises(PermanentTaskError):
            run(TaskType.HTTP_REQUEST, {"url": f"{local_server}/404"}, ctx)
        assert run(TaskType.HTTP_REQUEST, {"url": f"{local_server}/404", "expected_status": [404]}, ctx)

    def test_connection_refused_is_retryable(self, ctx: TaskContext, settings, monkeypatch) -> None:  # type: ignore[no-untyped-def]
        monkeypatch.setattr(settings, "http_allowed_private_hosts", "127.0.0.1")
        with pytest.raises(RetryableTaskError):
            run(TaskType.HTTP_REQUEST, {"url": "http://127.0.0.1:1/", "connect_timeout": 1}, ctx)

    def test_response_size_limit(self, ctx: TaskContext, local_server: str, settings, monkeypatch) -> None:  # type: ignore[no-untyped-def]
        monkeypatch.setattr(settings, "http_max_response_bytes", 5)
        with pytest.raises(PermanentTaskError, match="exceeds"):
            run(TaskType.HTTP_REQUEST, {"url": f"{local_server}/200"}, ctx)


class TestOtherHandlers:
    def test_delay_is_capped_and_cancellable(self, ctx: TaskContext, settings) -> None:  # type: ignore[no-untyped-def]
        with pytest.raises(ValidationFailedError):
            validate_config(TaskType.DELAY, {"seconds": settings.max_delay_seconds + 1})
        ctx.cancel_event.set()
        with pytest.raises(TaskCancelledError):
            run(TaskType.DELAY, {"seconds": 5}, ctx)

    def test_python_operations_are_registered_only(self, ctx: TaskContext) -> None:
        assert run(TaskType.PYTHON_OPERATION, {"operation": "fibonacci", "params": {"n": 10}}, ctx)["value"] == 55
        assert run(TaskType.PYTHON_OPERATION, {"operation": "cpu_work", "params": {"iterations": 10}}, ctx)
        for bad in (
            {"operation": "os.system", "params": {}},
            {"operation": "eval", "params": {"code": "1+1"}},
            {"operation": "fibonacci", "params": {"n": 91}},
            {"operation": "fibonacci", "params": {"n": 1, "extra": 1}},
            {"operation": "fibonacci", "code": "import os"},
        ):
            with pytest.raises(ValidationFailedError):
                validate_config(TaskType.PYTHON_OPERATION, bad)

    def test_fault_injection_gated(self, settings, monkeypatch) -> None:  # type: ignore[no-untyped-def]
        cfg = {"seconds": 0, "fault_injection": {"fail_attempts": 1}}
        assert validate_config(TaskType.DELAY, cfg)["fault_injection"] == {"fail_attempts": 1}
        monkeypatch.setattr(settings, "fault_injection_enabled", False)
        with pytest.raises(ValidationFailedError, match="FAULT_INJECTION_ENABLED"):
            validate_config(TaskType.DELAY, cfg)

    def test_unknown_config_keys_rejected(self) -> None:
        with pytest.raises(ValidationFailedError):
            validate_config(TaskType.DELAY, {"seconds": 1, "shell": "rm -rf /"})

    def test_catalog_describes_every_type(self) -> None:
        catalog = describe()
        assert {c["task_type"] for c in catalog} == {t.value for t in TaskType}
        py = next(c for c in catalog if c["task_type"] == "PYTHON_OPERATION")
        assert "fibonacci" in py["operations"]

    def test_classify(self) -> None:
        assert classify(RetryableTaskError("x"))[:2] == (True, "retryable_error")
        assert classify(ConnectionError("down"))[0] is True
        assert classify(KeyError("bug"))[:2] == (False, "internal_error")
