"""Generate infrastructure/grafana/dashboards/flowforge.json (run: python scripts/build_grafana_dashboard.py)."""

import json
from pathlib import Path

DS = {"type": "prometheus", "uid": "prometheus"}
OUT = Path(__file__).resolve().parents[1] / "infrastructure" / "grafana" / "dashboards" / "flowforge.json"

panels = []
_id = 0


def panel(title, targets, kind="timeseries", w=12, h=8, unit=None, desc="", stack=False):
    global _id
    _id += 1
    p = {
        "id": _id, "type": kind, "title": title, "description": desc, "datasource": DS,
        "gridPos": {"w": w, "h": h, "x": 0, "y": 0},
        "targets": [{"refId": chr(65 + i), "datasource": DS, "expr": e, "legendFormat": l} for i, (e, l) in enumerate(targets)],
        "fieldConfig": {"defaults": {"unit": unit or "short"}, "overrides": []},
        "options": {"legend": {"displayMode": "list", "placement": "bottom"}, "tooltip": {"mode": "multi"}},
    }
    if kind == "timeseries":
        p["fieldConfig"]["defaults"]["custom"] = {"lineWidth": 2, "fillOpacity": 10,
                                                  "stacking": {"mode": "normal" if stack else "none"}}
    if kind == "stat":
        p["options"] = {"reduceOptions": {"calcs": ["lastNotNull"]}, "colorMode": "none", "graphMode": "area"}
    return p


def row(title):
    global _id
    _id += 1
    return {"id": _id, "type": "row", "title": title, "collapsed": False, "gridPos": {"w": 24, "h": 1, "x": 0, "y": 0}}


layout = [
    row("1. Overall workflow health"),
    panel("Workflows", [("sum(flowforge_workflows_total)", "workflows")], "stat", w=4, h=5),
    # "or vector(0)": a status that never occurred has no series; show 0 rather than "No data"
    panel("Completed executions", [('sum(flowforge_executions_total{status="COMPLETED"}) or vector(0)', "completed")],
          "stat", w=4, h=5),
    panel("Failed executions", [('sum(flowforge_executions_total{status="FAILED"}) or vector(0)', "failed")],
          "stat", w=4, h=5),
    panel("Executions by status", [("sum by (status) (flowforge_executions_total)", "{{status}}")], w=12, h=5),
    row("2. Execution latency"),
    panel("Execution duration p50 / p95 by mode", [
        ("histogram_quantile(0.5, sum by (le, mode) (flowforge_execution_duration_seconds_bucket))", "p50 {{mode}}"),
        ("histogram_quantile(0.95, sum by (le, mode) (flowforge_execution_duration_seconds_bucket))", "p95 {{mode}}"),
    ], unit="s", desc="Over all finished executions (cumulative histogram derived from PostgreSQL)."),
    panel("Mean task duration by type", [
        ("sum by (task_type) (flowforge_task_execution_duration_seconds_sum) / "
         "sum by (task_type) (flowforge_task_execution_duration_seconds_count)", "{{task_type}}"),
    ], unit="s"),
    row("3. Task throughput"),
    panel("Tasks completed per second", [
        ('sum(rate(flowforge_tasks_total{status="COMPLETED"}[1m]))', "rate (1m)"),
        ("flowforge_task_throughput", "last 60 s (app)"),
    ], unit="ops", w=24),
    row("4. Worker utilisation"),
    panel("Workers", [("flowforge_active_workers", "active workers"), ("flowforge_running_tasks", "running tasks")]),
    panel("Utilisation", [("flowforge_running_tasks / clamp_min(flowforge_active_workers, 1)", "busy fraction")],
          unit="percentunit"),
    row("5. Queue depth"),
    panel("Queued work", [("flowforge_queue_depth", "{{source}}")], w=24,
          desc="database = task executions in QUEUED state; broker = messages waiting in Redis."),
    row("6. Retry and failure trends"),
    panel("Retries (5 min increase)", [("increase(flowforge_tasks_retried_total[5m])", "retries")]),
    panel("Failed attempts by reason (5 min increase)",
          [("sum by (reason) (increase(flowforge_tasks_failed_total[5m]))", "{{reason}}")], stack=True),
]

# simple flow layout: fill rows of width 24
x = y = rowh = 0
for p in layout:
    w, h = p["gridPos"]["w"], p["gridPos"]["h"]
    if p["type"] == "row" or x + w > 24:
        x, y = 0, y + rowh
        rowh = 0
    p["gridPos"].update({"x": x, "y": y})
    x += w
    rowh = max(rowh, h)
    if p["type"] == "row":
        x, y, rowh = 0, y + 1, 0
    panels.append(p)

dashboard = {
    "uid": "flowforge-overview", "title": "FlowForge overview", "schemaVersion": 41, "version": 1,
    "time": {"from": "now-1h", "to": "now"}, "refresh": "15s", "tags": ["flowforge"], "panels": panels,
}
OUT.parent.mkdir(parents=True, exist_ok=True)
OUT.write_text(json.dumps(dashboard, indent=2))
print(f"wrote {OUT} ({len(panels)} panels)")
