// Static demo transport (VITE_SNAPSHOT=1, used only by the GitHub Pages build).
// Answers API reads from JSON recorded off a real stack by scripts/record_demo_snapshot.py, with the
// backend's search / filter / pagination semantics. There is no backend, so writes are refused.
import type { Execution, ExecutionLog, Page, Workflow } from "../types/api";
import { ApiError } from "./api";

const cache = new Map<string, Promise<unknown>>();

function load<T>(file: string): Promise<T> {
  let hit = cache.get(file);
  if (!hit) {
    hit = fetch(`${import.meta.env.BASE_URL}snapshot/${file}`).then((r) => {
      if (!r.ok) throw new ApiError(r.status, "not_found", "This item is not part of the recorded demo");
      return r.json();
    });
    hit.catch(() => cache.delete(file)); // allow a retry after a network failure
    cache.set(file, hit);
  }
  return hit as Promise<T>;
}

function paginate<T>(items: T[], q: URLSearchParams): Page<T> {
  const limit = Number(q.get("limit") ?? 20);
  const offset = Number(q.get("offset") ?? 0);
  return { items: items.slice(offset, offset + limit), total: items.length, limit, offset };
}

export const snapshotMeta = () => load<{ captured_at: string }>("meta.json");

const STATIC: Record<string, string> = {
  "/health": "health.json",
  "/workers": "workers.json",
  "/task-types": "task-types.json",
  "/metrics/summary": "summary.json",
  "/metrics/benchmarks": "benchmarks.json",
  "/metrics/coverage": "coverage.json",
};

export async function snapshotRequest(method: string, url: string): Promise<unknown> {
  const [path, query = ""] = url.split("?");
  const q = new URLSearchParams(query);
  const [, resource, id, sub] = path.split("/");

  if (method === "POST" && resource === "workflows" && sub === "validate") return load(`workflows/${id}.validate.json`);
  if (method !== "GET") {
    throw new ApiError(403, "recorded_demo", "This is a recorded demo without a live backend: creating, editing and running are disabled. Run FlowForge locally to try them.");
  }
  if (STATIC[path]) return load(STATIC[path]);

  if (resource === "workflows" && !id) {
    const term = (q.get("search") ?? "").toLowerCase();
    const status = q.get("status");
    const all = await load<Workflow[]>("workflows.json");
    return paginate(all.filter((w) => (!status || w.status === status)
      && (!term || `${w.name}\n${w.description}`.toLowerCase().includes(term))), q);
  }
  if (resource === "workflows") return load(sub === "export" ? `workflows/${id}.export.json` : `workflows/${id}.json`);

  if (resource === "executions") {
    const all = await load<Execution[]>("executions.json");
    if (!id) {
      const status = q.get("status");
      const workflow = q.get("workflow_id");
      return paginate(all.filter((e) => (!status || e.status === status) && (!workflow || e.workflow_id === workflow)), q);
    }
    if (sub === "tasks") return load(`executions/${id}.tasks.json`);
    if (sub === "logs") {
      const level = q.get("level");
      const logs = await load<ExecutionLog[]>(`executions/${id}.logs.json`);
      return paginate(level ? logs.filter((l) => l.level === level) : logs, q);
    }
    const found = all.find((e) => e.id === id);
    if (found) return found;
  }
  throw new ApiError(404, "not_found", "This item is not part of the recorded demo");
}
