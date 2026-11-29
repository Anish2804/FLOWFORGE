import { render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WorkerMonitorPage } from "./WorkerMonitor";
import { WorkflowLibraryPage } from "./WorkflowLibrary";

afterEach(() => vi.restoreAllMocks());

function mockApi(routes: Record<string, unknown>) {
  return vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = String(input);
    const key = Object.keys(routes).find((k) => url.startsWith(k));
    return new Response(JSON.stringify(key ? routes[key] : {}), { status: key ? 200 : 404 });
  });
}

describe("pages render API data", () => {
  it("workflow library lists workflows with status and last execution", async () => {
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
    expect(table.getByText("VALID")).toBeInTheDocument();
    expect(table.getByText("COMPLETED")).toBeInTheDocument();
    expect(table.getByText("8")).toBeInTheDocument();
  });

  it("worker monitor shows health from heartbeats", async () => {
    mockApi({
      "/api/v1/workers": [
        { id: "worker-01", hostname: "h", pid: 1, status: "ONLINE", healthy: true, concurrency: 1, active_tasks: 1,
          completed_tasks: 10, failed_tasks: 0, attempts_total: 10, started_at: "2026-11-29T10:00:00Z",
          last_heartbeat: "2026-11-29T10:00:00Z", seconds_since_heartbeat: 1.2 },
        { id: "worker-02", hostname: "h", pid: 2, status: "OFFLINE", healthy: false, concurrency: 1, active_tasks: 0,
          completed_tasks: 3, failed_tasks: 1, attempts_total: 4, started_at: "2026-11-29T10:00:00Z",
          last_heartbeat: "2026-11-29T09:00:00Z", seconds_since_heartbeat: 3600 },
      ],
    });
    render(<MemoryRouter><WorkerMonitorPage /></MemoryRouter>);
    expect(await screen.findByText("worker-01")).toBeInTheDocument();
    expect(screen.getByText("OFFLINE")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText("Online workers").nextSibling).toHaveTextContent("1"));
  });
});
