import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Execution, ExecutionLog, Page, TaskExecution, WorkerInfo, Workflow } from "../types/api";
import { snapshotRequest } from "./snapshot";

// Runs against the committed recording itself, so a bad re-recording fails here.
const files = import.meta.glob<string>("../../demo-snapshot/**/*.json", { query: "?raw", import: "default", eager: true });
beforeEach(() => {
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const text = files[`../../demo-snapshot/${String(input).split("snapshot/")[1]}`];
    return new Response(text ?? null, { status: text === undefined ? 404 : 200 });
  });
});
afterEach(() => vi.restoreAllMocks());

const executions = async (q = "limit=50") => (await snapshotRequest("GET", `/executions?${q}`)) as Page<Execution>;

describe("recorded demo transport", () => {
  it("searches, filters and paginates like the API", async () => {
    const found = (await snapshotRequest("GET", "/workflows?search=resilience&limit=20&offset=0")) as Page<Workflow>;
    expect(found.items.map((w) => w.name)).toEqual(["Resilience: injected faults and a killed worker"]);
    const failed = await executions("status=FAILED&limit=25");
    expect(failed.total).toBe(1);
    const all = await executions();
    const second = await executions("limit=2&offset=2");
    expect(second.items.map((e) => e.id)).toEqual(all.items.slice(2, 4).map((e) => e.id));
    expect(second.total).toBe(all.total);
  });

  it("has tasks and complete logs for every execution, and a detail file for every workflow", async () => {
    for (const e of (await executions()).items) {
      const tasks = (await snapshotRequest("GET", `/executions/${e.id}/tasks`)) as TaskExecution[];
      expect(tasks).toHaveLength(e.total_tasks);
      const logs = (await snapshotRequest("GET", `/executions/${e.id}/logs?limit=1000&offset=0`)) as Page<ExecutionLog>;
      expect(logs.items).toHaveLength(logs.total);
      const wf = (await snapshotRequest("GET", `/workflows/${e.workflow_id}`)) as Workflow;
      expect(await snapshotRequest("POST", `/workflows/${wf.id}/validate`)).toMatchObject({ valid: true });
    }
  });

  it("contains a real recovery: a lost attempt whose task still completed", async () => {
    const wf = (await snapshotRequest("GET", "/workflows?search=resilience")) as Page<Workflow>;
    const run = (await executions(`workflow_id=${wf.items[0].id}`)).items[0];
    const tasks = (await snapshotRequest("GET", `/executions/${run.id}/tasks`)) as TaskExecution[];
    expect(run.status).toBe("COMPLETED");
    const lost = tasks.filter((t) => t.attempts.some((a) => a.status === "LOST"));
    expect(lost.length).toBeGreaterThan(0);
    expect(lost.every((t) => t.status === "COMPLETED")).toBe(true);
  });

  it("was captured with the whole fleet back online", async () => {
    const workers = (await snapshotRequest("GET", "/workers")) as WorkerInfo[];
    expect(workers.filter((w) => w.healthy)).toHaveLength(10);
    expect(workers).toHaveLength(10);
  });

  it("refuses writes and unknown items", async () => {
    await expect(snapshotRequest("POST", "/workflows")).rejects.toMatchObject({ status: 403, code: "recorded_demo" });
    await expect(snapshotRequest("DELETE", "/workflows/x")).rejects.toMatchObject({ status: 403 });
    await expect(snapshotRequest("GET", "/executions/nope")).rejects.toMatchObject({ status: 404 });
    await expect(snapshotRequest("GET", "/workflows/nope")).rejects.toMatchObject({ status: 404 });
  });
});
