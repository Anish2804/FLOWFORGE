import { reportConnection } from "./connection";
import type {
  ApiErrorBody,
  CoverageReport,
  BenchmarkRun,
  DefinitionEdge,
  DefinitionTask,
  Execution,
  ExecutionLog,
  ExecutionMode,
  MetricsSummary,
  Page,
  TaskExecution,
  TaskTypeInfo,
  ValidationResult,
  WorkerInfo,
  Workflow,
  WorkflowDefinition,
  WorkflowDetail,
  WorkflowStatus,
} from "../types/api";

/** True only in the static GitHub Pages build, which serves recorded API responses. */
export const SNAPSHOT = import.meta.env.VITE_SNAPSHOT === "1";

export const API_BASE = (import.meta.env.VITE_API_BASE as string | undefined) ?? "/api/v1";

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  if (SNAPSHOT) return (await import("./snapshot")).snapshotRequest(method, path) as Promise<T>;
  let resp: Response;
  try {
    resp = await fetch(`${API_BASE}${path}`, {
      method,
      headers: body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    reportConnection(false);
    throw new ApiError(0, "network_error", "Cannot reach the FlowForge API");
  }
  // 502/504 come from a proxy that cannot reach the API process
  reportConnection(resp.status !== 502 && resp.status !== 504);
  if (resp.status === 204) return undefined as T;
  const text = await resp.text();
  const data: unknown = text ? JSON.parse(text) : undefined;
  if (!resp.ok) {
    const err = (data as ApiErrorBody | undefined)?.error;
    throw new ApiError(resp.status, err?.code ?? "http_error", err?.message ?? resp.statusText, err?.details);
  }
  return data as T;
}

function qs(params: Record<string, string | number | boolean | undefined | null>): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== "") p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : "";
}

export const api = {
  health: () => request<{ status: string; checks: Record<string, string>; read_only?: boolean }>("GET", "/health"),

  listWorkflows: (p: { search?: string; status?: WorkflowStatus | ""; limit?: number; offset?: number }) =>
    request<Page<Workflow>>("GET", `/workflows${qs(p)}`),
  getWorkflow: (id: string) => request<WorkflowDetail>("GET", `/workflows/${id}`),
  createWorkflow: (name: string, description: string) =>
    request<Workflow>("POST", "/workflows", { name, description }),
  updateWorkflow: (id: string, body: { name?: string; description?: string }) =>
    request<Workflow>("PUT", `/workflows/${id}`, body),
  deleteWorkflow: (id: string) => request<void>("DELETE", `/workflows/${id}`),
  duplicateWorkflow: (id: string) => request<Workflow>("POST", `/workflows/${id}/duplicate`),
  exportWorkflow: (id: string) => request<WorkflowDefinition>("GET", `/workflows/${id}/export`),
  importWorkflow: (def: WorkflowDefinition) => request<Workflow>("POST", "/workflows/import", def),
  saveDefinition: (id: string, tasks: DefinitionTask[], dependencies: DefinitionEdge[]) =>
    request<WorkflowDetail>("PUT", `/workflows/${id}/definition`, { tasks, dependencies }),
  validateWorkflow: (id: string) => request<ValidationResult>("POST", `/workflows/${id}/validate`),
  executeWorkflow: (id: string, mode: ExecutionMode, concurrency_limit?: number) =>
    request<Execution>("POST", `/workflows/${id}/execute`, { mode, concurrency_limit }),

  listExecutions: (p: { workflow_id?: string; status?: string; limit?: number; offset?: number }) =>
    request<Page<Execution>>("GET", `/executions${qs(p)}`),
  getExecution: (id: string) => request<Execution>("GET", `/executions/${id}`),
  getExecutionTasks: (id: string) => request<TaskExecution[]>("GET", `/executions/${id}/tasks`),
  getExecutionLogs: (id: string, p: { level?: string; limit?: number; offset?: number }) =>
    request<Page<ExecutionLog>>("GET", `/executions/${id}/logs${qs(p)}`),
  cancelExecution: (id: string) => request<Execution>("POST", `/executions/${id}/cancel`),

  listWorkers: () => request<WorkerInfo[]>("GET", "/workers"),
  taskTypes: () => request<TaskTypeInfo[]>("GET", "/task-types"),
  metricsSummary: (hours = 24) => request<MetricsSummary>("GET", `/metrics/summary${qs({ hours })}`),
  benchmarks: () => request<BenchmarkRun[]>("GET", "/metrics/benchmarks"),
  coverage: () => request<CoverageReport>("GET", "/metrics/coverage"),
};
