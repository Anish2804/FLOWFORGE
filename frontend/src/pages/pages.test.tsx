import { render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { connection, reportConnection } from "../services/connection";
import { BenchmarkCenterPage } from "./BenchmarkCenter";
import { DashboardPage } from "./Dashboard";
import { WorkerMonitorPage } from "./WorkerMonitor";
import { WorkflowLibraryPage } from "./WorkflowLibrary";

afterEach(() => vi.restoreAllMocks());

function mockApi(routes: Record<string, unknown>) {
  return vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = String(input);
    const key = Object.keys(routes).sort((a, b) => b.length - a.length).find((k) => url.startsWith(k));
    return new Response(JSON.stringify(key ? routes[key] : {}), { status: key ? 200 : 404 });
  });
}

const worker = (id: string, healthy: boolean, active: number) => ({
  id, hostname: "h", pid: 1, status: healthy ? "ONLINE" : "OFFLINE", healthy, concurrency: 1, active_tasks: active,
  completed_tasks: healthy ? 10 : 3, failed_tasks: healthy ? 0 : 1, attempts_total: healthy ? 10 : 4,
  started_at: "2026-11-29T10:00:00Z", last_heartbeat: "2026-11-29T10:00:00Z", seconds_since_heartbeat: healthy ? 1.2 : 3600,
  offline_after_seconds: 20,
});

describe("pages render API data", () => {
  it("workflow library lists workflows with status, size and last execution", async () => {
    mockApi({
      "/api/v1/workflows": {
        total: 1, limit: 20, offset: 0,
        items: [{ id: "w1", name: "Customer pipeline", description: "cleans data", status: "VALID", version: 3,
          created_at: "2026-11-29T10:00:00Z", updated_at: "2026-11-29T10:00:00Z", task_count: 8,
          last_execution: { id: "e1", status: "COMPLETED", created_at: "2026-11-29T10:05:00Z" } }],
      },
    });
    render(<MemoryRouter><WorkflowLibraryPage /></MemoryRouter>);
    expect(await screen.findByText("Customer pipeline")).toBeInTheDocument();
    const table = within(screen.getByRole("table"));
    expect(table.getByText("Valid")).toBeInTheDocument();
    expect(table.getByText("completed")).toBeInTheDocument();
    expect(table.getByText("8")).toBeInTheDocument();
  });

  it("workflow library shows a designed empty state", async () => {
    mockApi({ "/api/v1/workflows": { total: 0, limit: 20, offset: 0, items: [] } });
    render(<MemoryRouter><WorkflowLibraryPage /></MemoryRouter>);
    expect(await screen.findByText("Your library is empty")).toBeInTheDocument();
  });

  it("worker monitor derives health and utilisation from heartbeats", async () => {
    mockApi({ "/api/v1/workers": [worker("worker-01", true, 1), worker("worker-02", false, 0)] });
    render(<MemoryRouter><WorkerMonitorPage /></MemoryRouter>);
    expect(await screen.findByText("worker-01")).toBeInTheDocument();
    expect(screen.getByText("offline")).toBeInTheDocument();
    expect(screen.getByText("running 1")).toBeInTheDocument();
    const summary = within(screen.getByLabelText("Fleet summary"));
    await waitFor(() => expect(summary.getByText("100")).toBeInTheDocument()); // 1 of 1 online workers busy
  });

  it("dashboard headline is a sentence built from live figures", async () => {
    mockApi({
      "/api/v1/metrics/summary": {
        generated_at: new Date().toISOString(), total_workflows: 4, total_executions: 12, successful_executions: 9,
        failed_executions: 1, cancelled_executions: 0, running_executions: 2, average_execution_ms: 1500,
        tasks_by_status: { COMPLETED: 80, RUNNING: 2 }, tasks_completed_last_minute: 30, active_workers: 1,
        execution_trend: [], task_throughput: [], execution_durations: [], recent_executions: [],
      },
      "/api/v1/workers": [worker("worker-01", true, 1)],
    });
    render(<MemoryRouter><DashboardPage /></MemoryRouter>);
    expect(await screen.findByText("2 executions in flight across 1 worker.")).toBeInTheDocument();
    expect(screen.getByText("90.0")).toBeInTheDocument(); // 9 of 10 finished executions
  });
});

const run = (kind: string, created_at: string, results: Record<string, unknown>) => ({
  id: `${kind}-${created_at}`, name: kind, kind, created_at, parameters: {}, environment: null, results,
});

describe("benchmark center keeps targets and measurements apart", () => {
  it("shows required vs measured, history including failed runs, and an unmeasured target", async () => {
    mockApi({
      "/api/v1/metrics/benchmarks": [
        run("reliability", "2026-11-29T12:42:00Z", { reliability_percent: 100, successful_completions: 510, eligible_task_executions: 510, target_met: true, raw_file: "reliability_b.json" }),
        run("reliability", "2026-11-29T11:38:00Z", { reliability_percent: 89.02, successful_completions: 454, eligible_task_executions: 510, target_met: false, raw_file: "reliability_a.json" }),
        run("workflow_size", "2026-11-29T12:37:00Z", { completed_tasks: 150, tasks_defined: 150, target_met: true, raw_file: "size.json" }),
      ],
      "/api/v1/metrics/coverage": { available: true, source: "coverage.json", target_percent: 80, percent_covered: 94.59, target_met: true, measured_at: "2026-11-29T12:22:42" },
    });
    render(<MemoryRouter><BenchmarkCenterPage /></MemoryRouter>);
    expect(await screen.findByText("≥ 99% succeed")).toBeInTheDocument();
    expect(screen.getByText("≥ 100 tasks")).toBeInTheDocument();
    expect(screen.getByText("94.59")).toBeInTheDocument();
    expect(screen.getAllByText("Not measured yet")).toHaveLength(2); // workers + speed-up have no runs here
    expect(screen.getByText(/run below target — kept on record/)).toBeInTheDocument();
    expect(screen.getAllByText((_, el) => el?.textContent === "3 of 5 targets met by their latest measurement").length).toBeGreaterThan(0);
  });

  it("flags a recorded verdict that disagrees with the fixed threshold", async () => {
    mockApi({
      "/api/v1/metrics/benchmarks": [run("reliability", "2026-11-29T12:00:00Z", { reliability_percent: 97, target_met: true, raw_file: "x.json" })],
      "/api/v1/metrics/coverage": { available: false, source: "coverage.json", target_percent: 80 },
    });
    render(<MemoryRouter><BenchmarkCenterPage /></MemoryRouter>);
    expect(await screen.findByText(/Recorded verdict disagrees/)).toBeInTheDocument();
    expect(screen.getByText("Target missed")).toBeInTheDocument();
  });
});

describe("connection state", () => {
  it("needs two consecutive failures to report an interruption and one success to recover", () => {
    reportConnection(true);
    reportConnection(false);
    expect(connection.get().online).toBe(true);
    reportConnection(false);
    expect(connection.get().online).toBe(false);
    reportConnection(true);
    expect(connection.get()).toMatchObject({ online: true, failures: 0 });
  });
});
