"""Load test for the HTTP API (Locust).

Simulates users browsing the library/dashboard, building small workflows and executing them.
Run against a running stack:

    locust -f benchmarks/locustfile.py --host http://localhost:8000 --headless -u 30 -r 5 -t 2m \
        --csv benchmarks/results/locust

Note: executions created here really run on the workers.
"""

from __future__ import annotations

import random
import uuid

from locust import HttpUser, between, task

API = "/api/v1"


class FlowForgeUser(HttpUser):
    wait_time = between(0.5, 2.0)

    def on_start(self) -> None:
        self.workflow_ids: list[str] = []

    @task(5)
    def browse_library(self) -> None:
        self.client.get(f"{API}/workflows?limit=20", name="GET /workflows")

    @task(3)
    def dashboard(self) -> None:
        self.client.get(f"{API}/metrics/summary", name="GET /metrics/summary")

    @task(2)
    def workers(self) -> None:
        self.client.get(f"{API}/workers", name="GET /workers")

    @task(2)
    def create_validate_execute(self) -> None:
        n = random.randint(3, 8)
        body = {
            "name": f"locust-{uuid.uuid4().hex[:8]}",
            "tasks": [{"name": f"t{i}", "task_type": "DELAY", "configuration": {"seconds": 0.1}} for i in range(n)],
            "dependencies": [{"task": f"t{i}", "depends_on": "t0"} for i in range(1, n)],
        }
        with self.client.post(
            f"{API}/workflows/import", json=body, name="POST /workflows/import", catch_response=True
        ) as r:
            if r.status_code != 201:
                r.failure(f"import failed: {r.status_code}")
                return
            wf_id = r.json()["id"]
        self.client.post(f"{API}/workflows/{wf_id}/validate", name="POST /workflows/{id}/validate")
        r = self.client.post(
            f"{API}/workflows/{wf_id}/execute", json={"mode": "PARALLEL"}, name="POST /workflows/{id}/execute"
        )
        if r.status_code == 202:
            ex_id = r.json()["id"]
            self.client.get(f"{API}/executions/{ex_id}", name="GET /executions/{id}")
            self.client.get(f"{API}/executions/{ex_id}/tasks", name="GET /executions/{id}/tasks")

    @task(1)
    def recent_executions(self) -> None:
        self.client.get(f"{API}/executions?limit=20", name="GET /executions")
