// Types mirroring the backend Pydantic schemas (backend/app/schemas).

export type WorkflowStatus =
  | "DRAFT" | "VALID" | "INVALID" | "QUEUED" | "RUNNING" | "COMPLETED" | "FAILED" | "CANCELLED";
export type ExecutionStatus = "QUEUED" | "RUNNING" | "COMPLETED" | "FAILED" | "CANCELLED";
export type TaskStatus =
  | "PENDING" | "READY" | "QUEUED" | "RUNNING" | "RETRYING" | "COMPLETED" | "FAILED" | "SKIPPED" | "CANCELLED";
export type AttemptStatus = "RUNNING" | "SUCCEEDED" | "FAILED" | "TIMEOUT" | "LOST" | "CANCELLED";
export type ExecutionMode = "SEQUENTIAL" | "PARALLEL";
export type TaskType =
  | "DATA_READ" | "DATA_VALIDATE" | "DATA_TRANSFORM" | "DATA_DEDUPLICATE" | "DATA_EXPORT"
  | "HTTP_REQUEST" | "DELAY" | "PYTHON_OPERATION";

export const TASK_TYPES: TaskType[] = [
  "DATA_READ", "DATA_VALIDATE", "DATA_TRANSFORM", "DATA_DEDUPLICATE", "DATA_EXPORT",
  "HTTP_REQUEST", "DELAY", "PYTHON_OPERATION",
];

export type Json = Record<string, unknown>;

export interface Page<T> {
  items: T[];
  total: number;
  limit: number;
  offset: number;
}

export interface LastExecution {
  id: string;
  status: ExecutionStatus;
  created_at: string;
}

export interface Workflow {
  id: string;
  name: string;
  description: string;
  status: WorkflowStatus;
  version: number;
  created_at: string;
  updated_at: string;
  task_count: number;
  last_execution: LastExecution | null;
}

export interface WorkflowTask {
  id: string;
  workflow_id: string;
  name: string;
  task_type: TaskType;
  configuration: Json;
  timeout_seconds: number;
  max_retries: number;
  position_x: number;
  position_y: number;
}

export interface Dependency {
  id: string;
  workflow_id: string;
  task_id: string;
  depends_on_task_id: string;
}

export interface WorkflowDetail extends Workflow {
  tasks: WorkflowTask[];
  dependencies: Dependency[];
}

export interface DefinitionTask {
  name: string;
  task_type: TaskType;
  configuration: Json;
  timeout_seconds: number;
  max_retries: number;
  position_x: number;
  position_y: number;
}

export interface DefinitionEdge {
  task: string;
  depends_on: string;
}

export interface WorkflowDefinition {
  format: "flowforge.workflow/v1";
  name: string;
  description: string;
  tasks: DefinitionTask[];
  dependencies: DefinitionEdge[];
}

export interface ValidationResult {
  workflow_id: string;
  version: number;
  valid: boolean;
  errors: string[];
  cycles: string[][];
  missing_references: string[];
  self_dependencies: string[];
  duplicate_dependencies: string[][];
  task_errors: Record<string, string>;
  topological_order: string[];
  levels: string[][];
}

export interface Execution {
  id: string;
  workflow_id: string;
  workflow_name: string | null;
  workflow_version: number;
  execution_mode: ExecutionMode;
  status: ExecutionStatus;
  concurrency_limit: number;
  total_tasks: number;
  cancel_requested: boolean;
  created_at: string;
  started_at: string | null;
  completed_at: string | null;
  duration_ms: number | null;
  error_message: string | null;
  task_status_counts: Partial<Record<TaskStatus, number>>;
  progress_percent: number;
}

export interface Attempt {
  attempt_number: number;
  worker_id: string;
  status: AttemptStatus;
  started_at: string;
  completed_at: string | null;
  duration_ms: number | null;
  error_message: string | null;
  error_type: string | null;
}

export interface TaskExecution {
  id: string;
  workflow_task_id: string | null;
  task_name: string;
  task_type: TaskType;
  status: TaskStatus;
  attempt_number: number;
  retry_count: number;
  max_retries: number;
  timeout_seconds: number;
  worker_id: string | null;
  upstream_ids: string[];
  topo_index: number;
  queued_at: string | null;
  started_at: string | null;
  completed_at: string | null;
  heartbeat_at: string | null;
  lease_expires_at: string | null;
  duration_ms: number | null;
  result: Json | null;
  error_message: string | null;
  error_type: string | null;
  attempts: Attempt[];
}

export interface ExecutionLog {
  id: string;
  task_execution_id: string | null;
  task_name: string | null;
  worker_id: string | null;
  attempt_number: number | null;
  level: "DEBUG" | "INFO" | "WARNING" | "ERROR";
  event: string;
  message: string;
  metadata: Json;
  created_at: string;
}

export interface WorkerInfo {
  id: string;
  hostname: string;
  pid: number;
  status: "ONLINE" | "OFFLINE" | "STOPPED";
  healthy: boolean;
  concurrency: number;
  active_tasks: number;
  completed_tasks: number;
  failed_tasks: number;
  attempts_total: number;
  started_at: string;
  last_heartbeat: string;
  seconds_since_heartbeat: number;
  offline_after_seconds?: number;
}

export interface TaskTypeInfo {
  task_type: TaskType;
  description: string;
  default_timeout_seconds: number;
  input_schema: Json;
  output_schema: Json;
  operations?: Record<string, { description: string; params_schema: Json }>;
}

export interface MetricsSummary {
  generated_at: string;
  total_workflows: number;
  total_executions: number;
  successful_executions: number;
  failed_executions: number;
  cancelled_executions: number;
  running_executions: number;
  average_execution_ms: number | null;
  tasks_by_status: Partial<Record<TaskStatus, number>>;
  tasks_completed_last_minute: number;
  active_workers: number;
  execution_trend: Array<{ hour: string } & Partial<Record<ExecutionStatus, number>>>;
  task_throughput: Array<{ minute: string; completed: number }>;
  execution_durations: Array<{ id: string; mode: ExecutionMode; duration_ms: number; completed_at: string; total_tasks: number }>;
  recent_executions: Execution[];
}

export interface BenchmarkRun {
  id: string;
  name: string;
  kind: "workers" | "sequential_parallel" | "reliability" | "workflow_size" | "recovery" | string;
  created_at: string;
  parameters: Json;
  results: Json;
  environment: Json | null;
}

export interface CoverageReport {
  available: boolean;
  source: string;
  target_percent: number;
  percent_covered?: number;
  percent_statements_covered?: number;
  percent_branches_covered?: number | null;
  num_statements?: number;
  covered_lines?: number;
  num_branches?: number;
  covered_branches?: number;
  branch_coverage?: boolean;
  measured_at?: string | null;
  tool_version?: string | null;
  target_met?: boolean;
}

export interface ApiErrorBody {
  error: { code: string; message: string; details?: unknown };
}
