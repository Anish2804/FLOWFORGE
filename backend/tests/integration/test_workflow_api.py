from __future__ import annotations

import uuid

from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import Workflow, WorkflowExecution
from app.models.enums import ExecutionMode, ExecutionStatus
from tests.helpers import API, delay_task, diamond, import_workflow


def _create(client: TestClient, name: str = "Pipeline", description: str = "") -> dict:
    resp = client.post(f"{API}/workflows", json={"name": name, "description": description})
    assert resp.status_code == 201, resp.text
    return resp.json()


def _add_task(client: TestClient, wf_id: str, name: str) -> dict:
    resp = client.post(f"{API}/workflows/{wf_id}/tasks", json=delay_task(name))
    assert resp.status_code == 201, resp.text
    return resp.json()


class TestWorkflowCrud:
    def test_create_and_get(self, client: TestClient) -> None:
        wf = _create(client, "Customer pipeline", "cleans data")
        assert wf["status"] == "DRAFT"
        assert wf["version"] == 1
        assert wf["task_count"] == 0
        assert wf["last_execution"] is None
        detail = client.get(f"{API}/workflows/{wf['id']}").json()
        assert detail["name"] == "Customer pipeline"
        assert detail["tasks"] == [] and detail["dependencies"] == []

    def test_blank_name_rejected(self, client: TestClient) -> None:
        resp = client.post(f"{API}/workflows", json={"name": "   "})
        assert resp.status_code == 422
        assert resp.json()["error"]["code"] == "request_validation_failed"

    def test_get_missing_returns_404_envelope(self, client: TestClient) -> None:
        resp = client.get(f"{API}/workflows/{uuid.uuid4()}")
        assert resp.status_code == 404
        assert resp.json()["error"]["code"] == "not_found"

    def test_invalid_uuid_is_422(self, client: TestClient) -> None:
        assert client.get(f"{API}/workflows/not-a-uuid").status_code == 422

    def test_update_metadata_does_not_bump_version(self, client: TestClient) -> None:
        wf = _create(client)
        resp = client.put(f"{API}/workflows/{wf['id']}", json={"name": "Renamed", "description": "d"})
        assert resp.status_code == 200
        body = resp.json()
        assert body["name"] == "Renamed" and body["description"] == "d" and body["version"] == 1

    def test_delete(self, client: TestClient) -> None:
        wf = _create(client)
        _add_task(client, wf["id"], "a")
        assert client.delete(f"{API}/workflows/{wf['id']}").status_code == 204
        assert client.get(f"{API}/workflows/{wf['id']}").status_code == 404

    def test_list_search_filter_and_pagination(self, client: TestClient) -> None:
        for i in range(5):
            _create(client, f"Sales report {i}")
        _create(client, "Inventory sync", "nightly 100%_load")
        page = client.get(f"{API}/workflows", params={"limit": 2, "offset": 0}).json()
        assert page["total"] == 6 and len(page["items"]) == 2
        found = client.get(f"{API}/workflows", params={"search": "sales"}).json()
        assert found["total"] == 5
        # LIKE wildcards in the search term are matched literally
        assert client.get(f"{API}/workflows", params={"search": "100%_"}).json()["total"] == 1
        assert client.get(f"{API}/workflows", params={"search": "%"}).json()["total"] == 1
        drafts = client.get(f"{API}/workflows", params={"status": "DRAFT"}).json()
        assert drafts["total"] == 6
        assert client.get(f"{API}/workflows", params={"status": "VALID"}).json()["total"] == 0
        assert client.get(f"{API}/workflows", params={"status": "BOGUS"}).status_code == 422

    def test_duplicate_copies_tasks_and_edges(self, client: TestClient) -> None:
        wf = diamond(client)
        resp = client.post(f"{API}/workflows/{wf['id']}/duplicate")
        assert resp.status_code == 201
        copy = resp.json()
        assert copy["name"] == "Copy of diamond" and copy["id"] != wf["id"]
        detail = client.get(f"{API}/workflows/{copy['id']}").json()
        assert len(detail["tasks"]) == 4 and len(detail["dependencies"]) == 4


class TestTasksAndDependencies:
    def test_task_crud_bumps_version(self, client: TestClient) -> None:
        wf = _create(client)
        a = _add_task(client, wf["id"], "a")
        assert client.get(f"{API}/workflows/{wf['id']}").json()["version"] == 2
        resp = client.put(f"{API}/tasks/{a['id']}", json={"max_retries": 5, "timeout_seconds": 10})
        assert resp.status_code == 200 and resp.json()["max_retries"] == 5
        assert client.get(f"{API}/workflows/{wf['id']}").json()["version"] == 3
        # layout-only change does not create a new version
        client.put(f"{API}/tasks/{a['id']}", json={"position_x": 10.5, "position_y": 4})
        assert client.get(f"{API}/workflows/{wf['id']}").json()["version"] == 3
        tasks = client.get(f"{API}/workflows/{wf['id']}/tasks").json()
        assert [t["name"] for t in tasks] == ["a"]
        assert client.delete(f"{API}/tasks/{a['id']}").status_code == 204
        assert client.get(f"{API}/workflows/{wf['id']}/tasks").json() == []

    def test_duplicate_task_name_conflict(self, client: TestClient) -> None:
        wf = _create(client)
        _add_task(client, wf["id"], "a")
        resp = client.post(f"{API}/workflows/{wf['id']}/tasks", json=delay_task("a"))
        assert resp.status_code == 409

    def test_task_field_limits(self, client: TestClient) -> None:
        wf = _create(client)
        bad = [
            {**delay_task("x"), "timeout_seconds": 0},
            {**delay_task("x"), "max_retries": 11},
            {**delay_task("x"), "task_type": "SHELL"},
            delay_task("../etc"),
        ]
        for body in bad:
            assert client.post(f"{API}/workflows/{wf['id']}/tasks", json=body).status_code == 422, body

    def test_dependency_crud_and_rules(self, client: TestClient) -> None:
        wf = _create(client)
        a = _add_task(client, wf["id"], "a")
        b = _add_task(client, wf["id"], "b")
        url = f"{API}/workflows/{wf['id']}/dependencies"
        resp = client.post(url, json={"task_id": b["id"], "depends_on_task_id": a["id"]})
        assert resp.status_code == 201
        dep = resp.json()
        # duplicate edge
        assert client.post(url, json={"task_id": b["id"], "depends_on_task_id": a["id"]}).status_code == 409
        # self dependency
        resp = client.post(url, json={"task_id": a["id"], "depends_on_task_id": a["id"]})
        assert resp.status_code == 422 and "itself" in resp.json()["error"]["message"]
        # task from another workflow / missing
        other = _create(client, "other")
        c = _add_task(client, other["id"], "c")
        resp = client.post(url, json={"task_id": c["id"], "depends_on_task_id": a["id"]})
        assert resp.status_code == 422
        assert resp.json()["error"]["details"]["missing_task_ids"] == [c["id"]]
        assert [d["id"] for d in client.get(url).json()] == [dep["id"]]
        assert client.delete(f"{API}/dependencies/{dep['id']}").status_code == 204
        assert client.delete(f"{API}/dependencies/{dep['id']}").status_code == 404

    def test_deleting_task_removes_its_edges(self, client: TestClient) -> None:
        wf = diamond(client)
        detail = client.get(f"{API}/workflows/{wf['id']}").json()
        a = next(t for t in detail["tasks"] if t["name"] == "A")
        client.delete(f"{API}/tasks/{a['id']}")
        deps = client.get(f"{API}/workflows/{wf['id']}/dependencies").json()
        assert len(deps) == 2  # only B->D and C->D remain


class TestDefinitions:
    def test_export_import_round_trip(self, client: TestClient) -> None:
        wf = diamond(client)
        exported = client.get(f"{API}/workflows/{wf['id']}/export").json()
        assert exported["format"] == "flowforge.workflow/v1"
        assert {(d["task"], d["depends_on"]) for d in exported["dependencies"]} == {
            ("B", "A"),
            ("C", "A"),
            ("D", "B"),
            ("D", "C"),
        }
        exported["name"] = "imported"
        new = client.post(f"{API}/workflows/import", json=exported).json()
        again = client.get(f"{API}/workflows/{new['id']}/export").json()
        assert again["tasks"] == exported["tasks"]
        assert sorted(map(str, again["dependencies"])) == sorted(map(str, exported["dependencies"]))

    def test_import_reports_reference_errors(self, client: TestClient) -> None:
        body = {
            "name": "bad",
            "tasks": [delay_task("a"), delay_task("a"), delay_task("b")],
            "dependencies": [
                {"task": "b", "depends_on": "zzz"},
                {"task": "b", "depends_on": "b"},
                {"task": "b", "depends_on": "a"},
                {"task": "b", "depends_on": "a"},
            ],
        }
        resp = client.post(f"{API}/workflows/import", json=body)
        assert resp.status_code == 422
        details = resp.json()["error"]["details"]
        assert details == {
            "duplicate_task_names": ["a"],
            "missing_task_references": ["zzz"],
            "self_dependencies": ["b"],
            "duplicate_dependencies": ["b<-a"],
        }

    def test_replace_definition_upserts_by_name(self, client: TestClient) -> None:
        wf = diamond(client)
        before = {t["name"]: t["id"] for t in client.get(f"{API}/workflows/{wf['id']}").json()["tasks"]}
        body = {
            "tasks": [delay_task("A", 1), delay_task("B"), delay_task("E")],
            "dependencies": [{"task": "B", "depends_on": "A"}, {"task": "E", "depends_on": "B"}],
        }
        resp = client.put(f"{API}/workflows/{wf['id']}/definition", json=body)
        assert resp.status_code == 200, resp.text
        detail = resp.json()
        after = {t["name"]: t for t in detail["tasks"]}
        assert set(after) == {"A", "B", "E"}
        assert after["A"]["id"] == before["A"]  # kept identity
        assert after["A"]["configuration"] == {"seconds": 1}
        assert len(detail["dependencies"]) == 2
        assert detail["version"] == wf["version"] + 1


class TestActiveExecutionGuard:
    def test_structural_edits_blocked_while_execution_active(self, client: TestClient, db: Session) -> None:
        wf = diamond(client)
        wf_row = db.scalars(select(Workflow).where(Workflow.id == uuid.UUID(wf["id"]))).one()
        db.add(
            WorkflowExecution(
                workflow_id=wf_row.id,
                workflow_version=wf_row.version,
                execution_mode=ExecutionMode.PARALLEL,
                status=ExecutionStatus.RUNNING,
                concurrency_limit=4,
            )
        )
        db.commit()
        detail = client.get(f"{API}/workflows/{wf['id']}").json()
        task_id = detail["tasks"][0]["id"]
        dep_id = detail["dependencies"][0]["id"]
        attempts = [
            client.post(f"{API}/workflows/{wf['id']}/tasks", json=delay_task("Z")),
            client.put(f"{API}/tasks/{task_id}", json={"max_retries": 1}),
            client.delete(f"{API}/tasks/{task_id}"),
            client.delete(f"{API}/dependencies/{dep_id}"),
            client.put(f"{API}/workflows/{wf['id']}/definition", json={"tasks": [], "dependencies": []}),
            client.delete(f"{API}/workflows/{wf['id']}"),
        ]
        assert [r.status_code for r in attempts] == [409] * 6
        # metadata edits remain allowed
        assert client.put(f"{API}/workflows/{wf['id']}", json={"description": "x"}).status_code == 200
        # last execution is reported
        listed = client.get(f"{API}/workflows").json()["items"][0]
        assert listed["last_execution"]["status"] == "RUNNING"
        assert listed["task_count"] == 4


def test_health(client: TestClient) -> None:
    resp = client.get(f"{API}/health")
    assert resp.status_code == 200
    assert resp.json() == {"status": "ok", "checks": {"database": "ok", "redis": "ok"}, "read_only": False}


def test_import_helper_creates_draft(client: TestClient) -> None:
    wf = import_workflow(client, [delay_task("solo")], [])
    assert wf["status"] == "DRAFT" and wf["task_count"] == 1
