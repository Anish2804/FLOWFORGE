import {
  addEdge,
  Background,
  Controls,
  MiniMap,
  ReactFlow,
  ReactFlowProvider,
  useEdgesState,
  useNodesState,
  useReactFlow,
  type Connection,
  type Edge,
  type EdgeChange,
  type NodeChange,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent, type DragEvent } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { ErrorBanner, Loading, ProgressBar, StatusBadge, STATUS_COLORS } from "../components/ui";
import { ConfigPanel } from "../features/builder/ConfigPanel";
import {
  autoLayout,
  connectionProblem,
  DEFAULT_CONFIG,
  toDefinition,
  toFlow,
  uniqueName,
  type TaskNode,
  type TaskNodeData,
} from "../features/builder/graph";
import { DRAG_MIME, NodeLibrary } from "../features/builder/NodeLibrary";
import { TaskNodeView } from "../features/builder/TaskNodeView";
import { usePolling } from "../hooks/usePolling";
import { shortId } from "../lib/format";
import { api } from "../services/api";
import type {
  Execution,
  ExecutionMode,
  TaskType,
  TaskTypeInfo,
  ValidationResult,
  WorkflowDefinition,
  WorkflowDetail,
} from "../types/api";

const nodeTypes = { task: TaskNodeView };
const ACTIVE = new Set(["QUEUED", "RUNNING"]);

export function WorkflowBuilderPage() {
  const { id } = useParams();
  return (
    <ReactFlowProvider>
      <Builder key={id} id={id!} />
    </ReactFlowProvider>
  );
}

function Builder({ id }: { id: string }) {
  const navigate = useNavigate();
  const { screenToFlowPosition, fitView } = useReactFlow();
  const [wf, setWf] = useState<WorkflowDetail>();
  const [nodes, setNodes, onNodesChangeBase] = useNodesState<TaskNode>([]);
  const [edges, setEdges, onEdgesChangeBase] = useEdgesState<Edge>([]);
  const [dirty, setDirty] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [validation, setValidation] = useState<ValidationResult>();
  const [error, setError] = useState<unknown>();
  const [notice, setNotice] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [mode, setMode] = useState<ExecutionMode>("PARALLEL");
  const [concurrency, setConcurrency] = useState("");
  const [executionId, setExecutionId] = useState<string | null>(null);
  const [catalog, setCatalog] = useState<TaskTypeInfo[]>();
  const importRef = useRef<HTMLInputElement>(null);

  const applyWorkflow = useCallback((detail: WorkflowDetail) => {
    setWf(detail);
    const flow = toFlow(detail);
    setNodes(flow.nodes);
    setEdges(flow.edges);
    setDirty(false);
  }, [setEdges, setNodes]);

  useEffect(() => {
    api.taskTypes().then(setCatalog).catch(setError);
    api.getWorkflow(id)
      .then((detail) => {
        applyWorkflow(detail);
        if (detail.last_execution) setExecutionId(detail.last_execution.id);
        setTimeout(() => fitView({ padding: 0.15, maxZoom: 1 }), 50);
      })
      .catch(setError);
  }, [id, applyWorkflow, fitView]);

  // ---- live execution overlay (persisted state, polled)
  const exec = usePolling<Execution | undefined>(
    () => (executionId ? api.getExecution(executionId) : Promise.resolve(undefined)), 1000, [executionId], !!executionId,
  );
  const running = !!exec.data && ACTIVE.has(exec.data.status);
  const tasks = usePolling(
    () => (executionId ? api.getExecutionTasks(executionId) : Promise.resolve([])), 1000, [executionId], running,
  );
  useEffect(() => {
    if (exec.data && !running) void tasks.refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [exec.data?.status]);
  useEffect(() => {
    const byName = new Map((tasks.data ?? []).map((t) => [t.task_name, t]));
    setNodes((ns) => ns.map((n) => {
      const t = byName.get(n.data.name);
      const run = t ? { status: t.status, attempt_number: t.attempt_number, retry_count: t.retry_count,
        duration_ms: t.duration_ms, worker_id: t.worker_id } : undefined;
      return run === n.data.run ? n : { ...n, data: { ...n.data, run } };
    }));
  }, [tasks.data, setNodes]);
  useEffect(() => { // workflow status changes when an execution finishes
    if (exec.data && !running) api.getWorkflow(id).then((d) => setWf((w) => (w ? { ...w, status: d.status } : d)));
  }, [exec.data, running, id]);

  const readOnly = running;

  // ---- editing
  const onNodesChange = useCallback((changes: NodeChange<TaskNode>[]) => {
    if (readOnly && changes.some((c) => c.type === "remove")) return;
    onNodesChangeBase(changes);
    if (changes.some((c) => c.type === "remove" || (c.type === "position" && c.dragging === false))) setDirty(true);
  }, [onNodesChangeBase, readOnly]);

  const onEdgesChange = useCallback((changes: EdgeChange[]) => {
    if (readOnly && changes.some((c) => c.type === "remove")) return;
    onEdgesChangeBase(changes);
    if (changes.some((c) => c.type === "remove")) setDirty(true);
  }, [onEdgesChangeBase, readOnly]);

  const onConnect = useCallback((c: Connection) => {
    const problem = connectionProblem(edges, c.source, c.target);
    if (problem) { setNotice(problem); return; }
    setEdges((es) => addEdge({ ...c, id: crypto.randomUUID() }, es));
    setDirty(true);
  }, [edges, setEdges]);

  const isValidConnection = useCallback(
    (c: Connection | Edge) => connectionProblem(edges, c.source, c.target) === null, [edges]);

  const addNode = useCallback((type: TaskType, position?: { x: number; y: number }) => {
    const name = uniqueName(type, nodes.map((n) => n.data.name));
    const pos = position ?? { x: 40 + (nodes.length % 5) * 60, y: 40 + (nodes.length % 8) * 50 };
    const node: TaskNode = {
      id: crypto.randomUUID(), type: "task", position: pos, selected: true,
      data: { name, task_type: type, configuration: DEFAULT_CONFIG[type],
        timeout_seconds: catalog?.find((c) => c.task_type === type)?.default_timeout_seconds ?? 60, max_retries: 3 },
    };
    setNodes((ns) => [...ns.map((n) => ({ ...n, selected: false })), node]);
    setSelectedId(node.id);
    setDirty(true);
  }, [nodes, catalog, setNodes]);

  const onDrop = useCallback((e: DragEvent) => {
    e.preventDefault();
    const type = e.dataTransfer.getData(DRAG_MIME) as TaskType;
    if (!type || readOnly) return;
    addNode(type, screenToFlowPosition({ x: e.clientX, y: e.clientY }));
  }, [addNode, screenToFlowPosition, readOnly]);

  const selected = nodes.find((n) => n.id === selectedId);

  const applyPatch = (patch: Partial<TaskNodeData>) => {
    setNodes((ns) => ns.map((n) => (n.id === selectedId ? { ...n, data: { ...n.data, ...patch, invalid: undefined } } : n)));
    setDirty(true);
  };
  const deleteSelected = () => {
    setNodes((ns) => ns.filter((n) => n.id !== selectedId));
    setEdges((es) => es.filter((e) => e.source !== selectedId && e.target !== selectedId));
    setSelectedId(null);
    setDirty(true);
  };

  // ---- server actions
  const run = async <T,>(fn: () => Promise<T>): Promise<T | undefined> => {
    setBusy(true);
    setError(undefined);
    try {
      return await fn();
    } catch (e) {
      setError(e);
      return undefined;
    } finally {
      setBusy(false);
    }
  };

  const save = async (): Promise<boolean> => {
    const def = toDefinition(nodes, edges);
    const saved = await run(() => api.saveDefinition(id, def.tasks, def.dependencies));
    if (!saved) return false;
    applyWorkflow(saved);
    setSelectedId(null);
    setValidation(undefined);
    setNotice(`Saved as version ${saved.version}`);
    return true;
  };

  const validate = async () => {
    if (dirty && !(await save())) return;
    const result = await run(() => api.validateWorkflow(id));
    if (!result) return;
    setValidation(result);
    const bad = new Map<string, string>(Object.entries(result.task_errors));
    for (const cycle of result.cycles) for (const n of cycle) if (!bad.has(n)) bad.set(n, "Part of a cycle");
    setNodes((ns) => ns.map((n) => ({ ...n, data: { ...n.data, invalid: bad.get(n.data.name) } })));
    setWf((w) => (w ? { ...w, status: result.valid ? "VALID" : "INVALID" } : w));
  };

  const execute = async () => {
    if (dirty && !(await save())) return;
    const limit = concurrency ? Number(concurrency) : undefined;
    const ex = await run(() => api.executeWorkflow(id, mode, limit));
    if (!ex) return;
    setExecutionId(ex.id);
    setNotice(`Execution ${shortId(ex.id)} started`);
  };

  const exportJson = async () => {
    const def = await run(() => api.exportWorkflow(id));
    if (!def) return;
    const url = URL.createObjectURL(new Blob([JSON.stringify(def, null, 2)], { type: "application/json" }));
    const a = Object.assign(document.createElement("a"), { href: url, download: `${def.name.replace(/[^\w-]+/g, "_")}.json` });
    a.click();
    URL.revokeObjectURL(url);
  };

  const importJson = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    let def: WorkflowDefinition;
    try {
      def = JSON.parse(await file.text()) as WorkflowDefinition;
    } catch {
      setError(new Error("The selected file is not valid JSON"));
      return;
    }
    const created = await run(() => api.importWorkflow(def));
    if (created) navigate(`/workflows/${created.id}`);
  };

  const relayout = () => {
    const names = new Map(nodes.map((n) => [n.id, n.data.name]));
    const pos = autoLayout(nodes.map((n) => n.data.name), edges.map((e) => [names.get(e.source)!, names.get(e.target)!]));
    setNodes((ns) => ns.map((n) => ({ ...n, position: pos[n.data.name] })));
    setDirty(true);
    setTimeout(() => fitView({ padding: 0.15, maxZoom: 1 }), 50);
  };

  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(undefined), 4000);
    return () => clearTimeout(t);
  }, [notice]);

  const names = useMemo(() => nodes.map((n) => n.data.name), [nodes]);

  if (!wf) return <div className="p-6">{error ? <ErrorBanner error={error} /> : <Loading />}</div>;

  return (
    <div className="flex h-full flex-col">
      <header className="flex flex-wrap items-center gap-2 border-b border-slate-200 bg-white px-4 py-2">
        <Link to="/workflows" className="text-sm text-slate-500 hover:text-slate-800">Workflows /</Link>
        <h1 className="text-base font-semibold text-slate-900">{wf.name}</h1>
        <StatusBadge status={wf.status} />
        <span className="text-xs text-slate-500">v{wf.version} · {nodes.length} tasks · {edges.length} dependencies</span>
        {dirty && <span className="text-xs font-medium text-amber-600">unsaved changes</span>}
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <button type="button" className="btn btn-sm" onClick={relayout} disabled={readOnly}>Auto-layout</button>
          <button type="button" className="btn btn-sm" onClick={exportJson}>Export JSON</button>
          <button type="button" className="btn btn-sm" onClick={() => importRef.current?.click()}>Import JSON</button>
          <input ref={importRef} type="file" accept="application/json,.json" className="hidden" onChange={importJson} />
          <span className="mx-1 h-5 w-px bg-slate-200" />
          <button type="button" className="btn btn-sm" onClick={save} disabled={busy || readOnly || !dirty}>Save</button>
          <button type="button" className="btn btn-sm" onClick={validate} disabled={busy || readOnly}>Validate</button>
          <select aria-label="Execution mode" className="input w-auto py-1 text-xs" value={mode}
            onChange={(e) => setMode(e.target.value as ExecutionMode)}>
            <option value="PARALLEL">Parallel</option>
            <option value="SEQUENTIAL">Sequential</option>
          </select>
          {mode === "PARALLEL" && (
            <input aria-label="Concurrency limit" className="input w-32 py-1 text-xs" type="number" min={1} max={1000}
              placeholder="limit (default 50)" value={concurrency} onChange={(e) => setConcurrency(e.target.value)} />
          )}
          <button type="button" className="btn btn-primary btn-sm" onClick={execute} disabled={busy || readOnly || nodes.length === 0}>
            Execute
          </button>
        </div>
      </header>

      {(error || notice) && (
        <div className="px-4 pt-3">
          <ErrorBanner error={error} />
          {notice && <div className="mb-2 rounded-md bg-slate-800 px-3 py-1.5 text-sm text-white">{notice}</div>}
        </div>
      )}

      <div className="flex min-h-0 flex-1">
        <aside className="w-56 shrink-0 overflow-y-auto border-r border-slate-200 bg-slate-50 p-3">
          <NodeLibrary catalog={catalog} onAdd={(t) => !readOnly && addNode(t)} />
          <p className="mt-3 text-[11px] leading-snug text-slate-500">
            Drag from a node&apos;s right handle to another node&apos;s left handle to add a dependency.
            Select a node or edge and press Delete to remove it.
          </p>
        </aside>

        <div className="relative min-w-0 flex-1" onDragOver={(e) => { e.preventDefault(); e.dataTransfer.dropEffect = "move"; }}
          onDrop={onDrop}>
          <ReactFlow
            nodes={nodes}
            edges={edges}
            nodeTypes={nodeTypes}
            onNodesChange={onNodesChange}
            onEdgesChange={onEdgesChange}
            onConnect={onConnect}
            isValidConnection={isValidConnection}
            onSelectionChange={({ nodes: sel }) => setSelectedId(sel.length === 1 ? sel[0].id : null)}
            nodesDraggable={!readOnly}
            nodesConnectable={!readOnly}
            deleteKeyCode={readOnly ? null : ["Delete", "Backspace"]}
            onlyRenderVisibleElements={nodes.length > 80}
            minZoom={0.05}
            defaultEdgeOptions={{ style: { strokeWidth: 1.5 } }}
            fitView
            fitViewOptions={{ padding: 0.15, maxZoom: 1 }}
          >
            <Background gap={16} color="#e2e8f0" />
            <Controls showInteractive={false} />
            <MiniMap pannable zoomable nodeColor={(n) => STATUS_COLORS[(n.data as TaskNodeData).run?.status ?? ""] ?? "#cbd5e1"} />
          </ReactFlow>
          {nodes.length === 0 && (
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center text-sm text-slate-400">
              Drag a task type from the library to start building
            </div>
          )}
        </div>

        <aside className="w-80 shrink-0 space-y-4 overflow-y-auto border-l border-slate-200 bg-white p-4">
          {exec.data && (
            <div className="space-y-1.5 rounded-md border border-slate-200 p-3">
              <div className="flex items-center justify-between">
                <Link to={`/executions/${exec.data.id}`} className="text-sm font-medium text-indigo-700 hover:underline">
                  Execution {shortId(exec.data.id)}
                </Link>
                <StatusBadge status={exec.data.status} />
              </div>
              <ProgressBar percent={exec.data.progress_percent} status={exec.data.status} />
              <div className="text-xs text-slate-500">
                {exec.data.execution_mode} · {exec.data.progress_percent}% ·{" "}
                {Object.entries(exec.data.task_status_counts).map(([k, v]) => `${k.toLowerCase()} ${v}`).join(", ")}
              </div>
              {readOnly && <div className="text-xs text-amber-700">Editing is locked while this execution runs.</div>}
            </div>
          )}
          {selected ? (
            <ConfigPanel data={selected.data} catalog={catalog} existingNames={names} readOnly={readOnly}
              onApply={applyPatch} onDelete={deleteSelected} />
          ) : (
            <div className="text-sm text-slate-500">Select a task to configure it.</div>
          )}
          {validation && <ValidationPanel result={validation} />}
        </aside>
      </div>
    </div>
  );
}

function ValidationPanel({ result }: { result: ValidationResult }) {
  return (
    <div className={`rounded-md border p-3 text-sm ${result.valid ? "border-emerald-200 bg-emerald-50" : "border-red-200 bg-red-50"}`}>
      <div className="font-medium">{result.valid ? "Workflow is valid" : `Validation failed (${result.errors.length})`}</div>
      {!result.valid && (
        <ul className="mt-1 list-disc space-y-0.5 pl-4 text-xs text-red-800">{result.errors.map((e) => <li key={e}>{e}</li>)}</ul>
      )}
      {result.valid && (
        <div className="mt-1 text-xs text-emerald-800">
          {result.levels.length} levels; up to {Math.max(...result.levels.map((l) => l.length))} task(s) can run in parallel.
          <div className="mt-1 text-slate-600">Order: {result.topological_order.join(" → ")}</div>
        </div>
      )}
    </div>
  );
}
