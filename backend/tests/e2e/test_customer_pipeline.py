"""End-to-end: the sample Customer Data Preparation Pipeline built through the API (create, add tasks,
connect dependencies, validate, execute, verify results/logs/persistence)."""

from __future__ import annotations

import csv
import json

from fastapi.testclient import TestClient

from app.cli import SAMPLES, generate_sample_data, seed_demo
from app.core.config import get_settings
from app.engine.dispatch import ThreadDispatcher
from tests.helpers import API, execute, intervals, max_overlap, tasks_by_name, wait_for_execution


def test_customer_pipeline_end_to_end(client: TestClient, thread_dispatcher: ThreadDispatcher) -> None:
    src = generate_sample_data(rows=400)
    with src.open() as f:
        raw = list(csv.DictReader(f))
    definition = json.loads((SAMPLES / "customer_data_preparation.json").read_text())

    # Build it step by step through the API, as a user would in the builder.
    wf = client.post(f"{API}/workflows", json={"name": definition["name"], "description": "e2e"}).json()
    ids = {}
    for t in definition["tasks"]:
        resp = client.post(f"{API}/workflows/{wf['id']}/tasks", json=t)
        assert resp.status_code == 201, resp.text
        ids[t["name"]] = resp.json()["id"]
    for d in definition["dependencies"]:
        resp = client.post(
            f"{API}/workflows/{wf['id']}/dependencies",
            json={"task_id": ids[d["task"]], "depends_on_task_id": ids[d["depends_on"]]},
        )
        assert resp.status_code == 201, resp.text

    v = client.post(f"{API}/workflows/{wf['id']}/validate").json()
    assert v["valid"], v["errors"]
    assert v["levels"][1] == ["validate_columns", "extract_metadata", "detect_missing"]

    ex = execute(client, wf["id"], "PARALLEL")
    done = wait_for_execution(client, ex["id"], timeout=60)
    assert done["status"] == "COMPLETED", done
    t = tasks_by_name(client, ex["id"])

    # the three profiling tasks were independent and ran concurrently
    assert max_overlap(intervals({k: t[k] for k in ("validate_columns", "extract_metadata", "detect_missing")})) >= 2

    assert t["read_customers"]["result"]["rows"] == len(raw)
    val = t["validate_columns"]["result"]
    assert val["valid"] is False and val["invalid_values"]["email"] > 0 and val["missing_values"]["age"] > 0
    dd = t["deduplicate_customers"]["result"]
    assert dd["original_count"] == len(raw) and dd["removed_count"] == 400 // 20
    exported = t["export_clean_csv"]["result"]
    out = get_settings().output_dir / exported["output_file"]
    with out.open() as f:
        rows = list(csv.DictReader(f))
    assert len(rows) == exported["rows"] and rows[0].keys() == {
        "customer_id",
        "full_name",
        "email",
        "age",
        "country",
        "signup_date",
    }
    assert all(r["email"] == r["email"].lower() and "@" in r["email"] for r in rows)
    summary = t["processing_summary"]["result"]
    assert summary["upstream_tasks"] == 5
    assert summary["summary"]["deduplicate_customers"]["removed_count"] == dd["removed_count"]

    logs = client.get(f"{API}/executions/{ex['id']}/logs", params={"limit": 1000}).json()
    assert logs["total"] >= 8 * 3  # queued/started/completed per task at least

    # persisted: a fresh read returns the same history
    assert client.get(f"{API}/executions/{ex['id']}").json()["status"] == "COMPLETED"


def test_seed_demo_is_idempotent(client: TestClient) -> None:
    first = seed_demo()
    assert first.startswith("created")
    assert seed_demo() == "exists: " + first.split(": ")[1]
    wf = client.get(f"{API}/workflows", params={"search": "Customer Data"}).json()["items"][0]
    assert wf["task_count"] == 8
