from __future__ import annotations

from fastapi.testclient import TestClient

from tests.helpers import API, delay_task, diamond, import_workflow


def _validate(client: TestClient, wf_id: str) -> dict:
    resp = client.post(f"{API}/workflows/{wf_id}/validate")
    assert resp.status_code == 200, resp.text
    return resp.json()


def test_valid_diamond(client: TestClient) -> None:
    wf = diamond(client)
    r = _validate(client, wf["id"])
    assert r["valid"] is True
    assert r["topological_order"] == ["A", "B", "C", "D"]
    assert r["levels"] == [["A"], ["B", "C"], ["D"]]
    assert r["errors"] == [] and r["cycles"] == []
    assert client.get(f"{API}/workflows/{wf['id']}").json()["status"] == "VALID"


def test_cycle_rejected_and_status_invalid(client: TestClient) -> None:
    wf = import_workflow(
        client,
        [delay_task("A"), delay_task("B"), delay_task("C")],
        [("B", "A"), ("C", "B"), ("A", "C")],
    )
    r = _validate(client, wf["id"])
    assert r["valid"] is False
    assert r["cycles"] == [["A", "B", "C", "A"]]
    assert r["topological_order"] == []
    assert any("Cycle detected" in e for e in r["errors"])
    assert client.get(f"{API}/workflows/{wf['id']}").json()["status"] == "INVALID"


def test_empty_workflow_invalid(client: TestClient) -> None:
    wf = client.post(f"{API}/workflows", json={"name": "empty"}).json()
    r = _validate(client, wf["id"])
    assert r["valid"] is False and r["errors"] == ["Workflow has no tasks"]


def test_edit_after_validation_resets_to_draft(client: TestClient) -> None:
    wf = diamond(client)
    _validate(client, wf["id"])
    client.post(f"{API}/workflows/{wf['id']}/tasks", json=delay_task("E"))
    assert client.get(f"{API}/workflows/{wf['id']}").json()["status"] == "DRAFT"


def test_validate_unknown_workflow_404(client: TestClient) -> None:
    resp = client.post(f"{API}/workflows/00000000-0000-0000-0000-000000000001/validate")
    assert resp.status_code == 404


def test_hundred_task_workflow_validates(client: TestClient) -> None:
    tasks = [delay_task(f"t{i:03d}") for i in range(150)]
    edges = [(f"t{i:03d}", f"t{(i - 1) // 2:03d}") for i in range(1, 150)]  # binary tree
    wf = import_workflow(client, tasks, edges, name="tree-150")
    r = _validate(client, wf["id"])
    assert r["valid"] and len(r["topological_order"]) == 150
    assert r["topological_order"][0] == "t000"
