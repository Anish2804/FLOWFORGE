import type { Edge, Node } from "@xyflow/react";
import type {
  DefinitionEdge,
  DefinitionTask,
  Json,
  TaskExecution,
  TaskType,
  WorkflowDetail,
} from "../../types/api";

export interface TaskNodeData extends Record<string, unknown> {
  name: string;
  task_type: TaskType;
  configuration: Json;
  timeout_seconds: number;
  max_retries: number;
  run?: Pick<TaskExecution, "status" | "attempt_number" | "retry_count" | "duration_ms" | "worker_id">;
  invalid?: string;
}

export type TaskNode = Node<TaskNodeData, "task">;

export const NODE_W = 220;
export const NODE_H = 78;

/** Longest-path layering for workflows without stored positions (e.g. imported benchmarks). */
export function autoLayout(names: string[], edges: Array<[string, string]>): Record<string, { x: number; y: number }> {
  const preds = new Map<string, string[]>(names.map((n) => [n, []]));
  for (const [pre, dep] of edges) preds.get(dep)?.push(pre);
  const depth = new Map<string, number>();
  const visiting = new Set<string>();
  const level = (n: string): number => {
    if (depth.has(n)) return depth.get(n)!;
    if (visiting.has(n)) return 0; // cycle: layout still terminates; validation reports it
    visiting.add(n);
    const d = Math.max(-1, ...(preds.get(n) ?? []).map(level)) + 1;
    visiting.delete(n);
    depth.set(n, d);
    return d;
  };
  names.forEach(level);
  const rows = new Map<number, number>();
  const out: Record<string, { x: number; y: number }> = {};
  for (const n of names) {
    const d = depth.get(n) ?? 0;
    const r = rows.get(d) ?? 0;
    rows.set(d, r + 1);
    out[n] = { x: d * (NODE_W + 80), y: r * (NODE_H + 30) };
  }
  return out;
}

export function toFlow(wf: WorkflowDetail): { nodes: TaskNode[]; edges: Edge[] } {
  const hasLayout = wf.tasks.some((t) => t.position_x !== 0 || t.position_y !== 0);
  const names = new Map(wf.tasks.map((t) => [t.id, t.name]));
  const layout = hasLayout
    ? {}
    : autoLayout(
        wf.tasks.map((t) => t.name),
        wf.dependencies.map((d) => [names.get(d.depends_on_task_id)!, names.get(d.task_id)!]),
      );
  const nodes: TaskNode[] = wf.tasks.map((t) => ({
    id: t.id,
    type: "task",
    position: hasLayout ? { x: t.position_x, y: t.position_y } : layout[t.name],
    data: {
      name: t.name,
      task_type: t.task_type,
      configuration: t.configuration,
      timeout_seconds: t.timeout_seconds,
      max_retries: t.max_retries,
    },
  }));
  const edges: Edge[] = wf.dependencies.map((d) => ({
    id: d.id,
    source: d.depends_on_task_id, // prerequisite
    target: d.task_id, // dependent
  }));
  return { nodes, edges };
}

export function toDefinition(nodes: TaskNode[], edges: Edge[]): { tasks: DefinitionTask[]; dependencies: DefinitionEdge[] } {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  return {
    tasks: nodes.map((n) => ({
      name: n.data.name,
      task_type: n.data.task_type,
      configuration: n.data.configuration,
      timeout_seconds: n.data.timeout_seconds,
      max_retries: n.data.max_retries,
      position_x: Math.round(n.position.x),
      position_y: Math.round(n.position.y),
    })),
    dependencies: edges
      .filter((e) => byId.has(e.source) && byId.has(e.target))
      .map((e) => ({ task: byId.get(e.target)!.data.name, depends_on: byId.get(e.source)!.data.name })),
  };
}

/** True if adding source->target would create a cycle (target can already reach source). */
export function wouldCreateCycle(edges: Pick<Edge, "source" | "target">[], source: string, target: string): boolean {
  if (source === target) return true;
  const succ = new Map<string, string[]>();
  for (const e of edges) succ.set(e.source, [...(succ.get(e.source) ?? []), e.target]);
  const stack = [target];
  const seen = new Set<string>();
  while (stack.length) {
    const n = stack.pop()!;
    if (n === source) return true;
    if (seen.has(n)) continue;
    seen.add(n);
    stack.push(...(succ.get(n) ?? []));
  }
  return false;
}

export function connectionProblem(edges: Pick<Edge, "source" | "target">[], source: string, target: string): string | null {
  if (source === target) return "A task cannot depend on itself";
  if (edges.some((e) => e.source === source && e.target === target)) return "This dependency already exists";
  if (wouldCreateCycle(edges, source, target)) return "This dependency would create a cycle";
  return null;
}

export function uniqueName(base: string, existing: Iterable<string>): string {
  const taken = new Set(existing);
  const root = base.toLowerCase();
  for (let i = 1; ; i++) {
    const candidate = `${root}_${i}`;
    if (!taken.has(candidate)) return candidate;
  }
}

export const DEFAULT_CONFIG: Record<TaskType, Json> = {
  DATA_READ: { path: "customers.csv" },
  DATA_VALIDATE: { required_columns: [] },
  DATA_TRANSFORM: { operations: [{ op: "sort", by: ["customer_id"] }] },
  DATA_DEDUPLICATE: { key_columns: [] },
  DATA_EXPORT: { filename_prefix: "export" },
  HTTP_REQUEST: { method: "GET", url: "https://example.com/" },
  DELAY: { seconds: 1 },
  PYTHON_OPERATION: { operation: "fibonacci", params: { n: 20 } },
};

export const TYPE_LABEL: Record<TaskType, string> = {
  DATA_READ: "Read CSV",
  DATA_VALIDATE: "Validate",
  DATA_TRANSFORM: "Transform",
  DATA_DEDUPLICATE: "Deduplicate",
  DATA_EXPORT: "Export CSV",
  HTTP_REQUEST: "HTTP request",
  DELAY: "Delay",
  PYTHON_OPERATION: "Python operation",
};

/** Task-type accents are deliberately low-chroma so they never compete with execution-state colours. */
export const TYPE_ACCENT: Record<TaskType, string> = {
  DATA_READ: "#5b7a99",
  DATA_VALIDATE: "#7a6a9e",
  DATA_TRANSFORM: "#3e8a84",
  DATA_DEDUPLICATE: "#956a8a",
  DATA_EXPORT: "#6e8b4e",
  HTTP_REQUEST: "#b0703a",
  DELAY: "#8a8476",
  PYTHON_OPERATION: "#55707f",
};

export const TYPE_GROUPS: Array<{ label: string; types: TaskType[] }> = [
  { label: "Data", types: ["DATA_READ", "DATA_VALIDATE", "DATA_TRANSFORM", "DATA_DEDUPLICATE", "DATA_EXPORT"] },
  { label: "Integration", types: ["HTTP_REQUEST"] },
  { label: "Compute & control", types: ["PYTHON_OPERATION", "DELAY"] },
];

const ACTIVE_TASK = new Set(["QUEUED", "RUNNING", "RETRYING"]);

/**
 * Visual state of a dependency edge (prerequisite -> dependent) during an execution:
 *  flow    — prerequisite done, dependent is executing (data is moving)
 *  done    — prerequisite completed (dependency satisfied)
 *  blocked — prerequisite failed or was cancelled
 *  muted   — dependent was skipped
 */
export function edgeState(source?: string, target?: string): "" | "flow" | "done" | "blocked" | "muted" {
  if (!source && !target) return "";
  if (target === "SKIPPED") return source === "FAILED" ? "blocked" : "muted";
  if (source === "FAILED" || source === "CANCELLED") return "blocked";
  if (source === "COMPLETED") return target && ACTIVE_TASK.has(target) ? "flow" : "done";
  return "";
}
