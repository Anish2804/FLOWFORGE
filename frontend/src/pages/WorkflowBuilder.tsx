import {
  addEdge,
  Background,
  BackgroundVariant,
  Controls,
  MarkerType,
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
import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent, type DragEvent, type MouseEvent as ReactMouseEvent } from "react";
import { Link, useBlocker, useNavigate, useParams } from "react-router-dom";
import { I } from "../components/icons";
import {
  Dialog, ErrorBanner, Kbd, LedgerLegend, Loading, MenuList, Segmented, StatusChip, StatusLedger, toast, type MenuItem,
} from "../components/ui";
import { ConfigPanel } from "../features/builder/ConfigPanel";
import {
  autoLayout,
  connectionProblem,
  DEFAULT_CONFIG,
  edgeState,
  NODE_W,
  toDefinition,
  toFlow,
  TYPE_LABEL,
  uniqueName,
  type TaskNode,
  type TaskNodeData,
} from "../features/builder/graph";
import { DRAG_MIME, NodeLibrary } from "../features/builder/NodeLibrary";
import { TaskNodeView } from "../features/builder/TaskNodeView";
import { MOD, useHotkeys } from "../hooks/useHotkeys";
import { usePolling } from "../hooks/usePolling";
import { useResolvedTheme } from "../hooks/useTheme";
import { shortId } from "../lib/format";
import { api } from "../services/api";
import type {
  Execution,
  ExecutionMode,
  TaskExecution,
  TaskType,
  TaskTypeInfo,
  ValidationResult,
  WorkflowDefinition,
  WorkflowDetail,
} from "../types/api";

const nodeTypes = { task: TaskNodeView };
const ACTIVE = new Set(["QUEUED", "RUNNING"]);
const FIT = { padding: 0.18, maxZoom: 1 } as const;

type Menu = { x: number; y: number } & ({ kind: "node"; id: string } | { kind: "edge"; id: string } | { kind: "pane"; flow: { x: number; y: number } });

/** Canvas colours that React Flow paints as SVG attributes are read from the CSS tokens. */
function useCanvasTokens() {
  const mode = useResolvedTheme();
  return useMemo(() => {
    const css = getComputedStyle(document.documentElement);
    const v = (n: string) => css.getPropertyValue(n).trim();
    const status: Record<string, string> = {};
    for (const s of ["pending", "ready", "queued", "running", "retrying", "completed", "failed", "skipped", "cancelled"]) status[s.toUpperCase()] = v(`--st-${s}`);
    return { edge: v("--ink-4") || "#a59e8f", node: v("--line-strong") || "#cbc3b2", status };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode]);
}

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
  const { screenToFlowPosition, fitView, setCenter, getZoom } = useReactFlow();
  const tokens = useCanvasTokens();
  const [wf, setWf] = useState<WorkflowDetail>();
  const [nodes, setNodes, onNodesChangeBase] = useNodesState<TaskNode>([]);
  const [edges, setEdges, onEdgesChangeBase] = useEdgesState<Edge>([]);
  const nodesRef = useRef(nodes);
  nodesRef.current = nodes;
  const [dirty, setDirty] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [validation, setValidation] = useState<ValidationResult>();
  const [error, setError] = useState<unknown>();
  const [busy, setBusy] = useState<"" | "save" | "validate" | "execute">("");
  const [mode, setMode] = useState<ExecutionMode>("PARALLEL");
  const [concurrency, setConcurrency] = useState("");
  const [executionId, setExecutionId] = useState<string | null>(null);
  const [catalog, setCatalog] = useState<TaskTypeInfo[]>();
  const [menu, setMenu] = useState<Menu | null>(null);
  const [showLib, setShowLib] = useState(false);
  const [showInspector, setShowInspector] = useState(false);
  const [libCompact, setLibCompact] = useState(() => {
    try {
      const v = localStorage.getItem("ff-lib");
      return v ? v === "compact" : window.innerWidth < 1680;
    } catch {
      return window.innerWidth < 1680;
    }
  });
  const toggleLib = () => setLibCompact((c) => {
    try { localStorage.setItem("ff-lib", c ? "full" : "compact"); } catch { /* per-view preference only */ }
    return !c;
  });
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
        requestAnimationFrame(() => fitView(FIT));
      })
      .catch(setError);
  }, [id, applyWorkflow, fitView]);

  // ---- live execution overlay: persisted state only, polled while the execution is active
  const [execActive, setExecActive] = useState(true);
  const exec = usePolling<Execution | undefined>(async () => {
    if (!executionId) return undefined;
    const e = await api.getExecution(executionId);
    setExecActive(ACTIVE.has(e.status));
    return e;
  }, 1000, [executionId, execActive], !!executionId && execActive);
  const running = !!exec.data && ACTIVE.has(exec.data.status);
  const tasks = usePolling<TaskExecution[]>(
    () => (executionId ? api.getExecutionTasks(executionId) : Promise.resolve([])), 1000, [executionId, running], running,
  );
  useEffect(() => { // refresh the workflow status once an execution finishes
    if (exec.data && !running) api.getWorkflow(id).then((d) => setWf((w) => (w ? { ...w, status: d.status } : d))).catch(() => undefined);
  }, [exec.data, running, id]);

  // keep untouched node objects identical so memoised nodes do not re-render on every poll
  useEffect(() => {
    const byName = new Map((tasks.data ?? []).map((t) => [t.task_name, t]));
    setNodes((ns) => {
      let changed = false;
      const out = ns.map((n) => {
        const t = executionId ? byName.get(n.data.name) : undefined;
        const prev = n.data.run;
        if (!t) {
          if (!prev) return n;
          changed = true;
          return { ...n, data: { ...n.data, run: undefined } };
        }
        if (prev && prev.status === t.status && prev.attempt_number === t.attempt_number && prev.retry_count === t.retry_count
          && prev.duration_ms === t.duration_ms && prev.worker_id === t.worker_id) return n;
        changed = true;
        return { ...n, data: { ...n.data, run: { status: t.status, attempt_number: t.attempt_number, retry_count: t.retry_count, duration_ms: t.duration_ms, worker_id: t.worker_id } } };
      });
      return changed ? out : ns;
    });
  }, [tasks.data, executionId, setNodes]);

  const readOnly = running;

  // ---- derived edges: orthogonal "pipework" whose class encodes dependency progress
  const runKey = useMemo(() => nodes.map((n) => `${n.id}:${n.data.run?.status ?? ""}`).join("|"), [nodes]);
  const edgeCache = useRef(new Map<string, { src: Edge; cls: string; out: Edge }>());
  const displayEdges = useMemo(() => {
    const status = new Map(nodesRef.current.map((n) => [n.id, n.data.run?.status]));
    const cache = edgeCache.current;
    const next = new Map<string, { src: Edge; cls: string; out: Edge }>();
    const out = edges.map((e) => {
      const st = edgeState(status.get(e.source), status.get(e.target));
      const cls = st ? `e-${st}` : "";
      const hit = cache.get(e.id);
      if (hit && hit.src === e && hit.cls === cls) { next.set(e.id, hit); return hit.out; }
      const built: Edge = { ...e, type: "smoothstep", className: cls, pathOptions: { borderRadius: 10, offset: 18 },
        markerEnd: { type: MarkerType.ArrowClosed, width: 14, height: 14, color: tokens.edge } } as Edge;
      next.set(e.id, { src: e, cls, out: built });
      return built;
    });
    edgeCache.current = next;
    return out;
  // runKey captures every status change; nodesRef avoids recomputing on drag frames
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [edges, runKey, tokens.edge]);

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
    if (problem) { toast(problem, "error"); return; }
    setEdges((es) => addEdge({ ...c, id: crypto.randomUUID() }, es));
    setDirty(true);
  }, [edges, setEdges]);

  const isValidConnection = useCallback(
    (c: Connection | Edge) => connectionProblem(edges, c.source, c.target) === null, [edges]);

  const select = useCallback((nodeId: string | null) => {
    setSelectedId(nodeId);
    setNodes((ns) => ns.map((n) => (n.selected === (n.id === nodeId) ? n : { ...n, selected: n.id === nodeId })));
  }, [setNodes]);

  const addNode = useCallback((type: TaskType, position?: { x: number; y: number }) => {
    if (readOnly) return;
    const current = nodesRef.current;
    const name = uniqueName(type, current.map((n) => n.data.name));
    const pos = position ?? screenToFlowPosition({ x: window.innerWidth / 2 - NODE_W / 2 + (current.length % 6) * 14, y: window.innerHeight / 2 + (current.length % 6) * 14 });
    const node: TaskNode = {
      id: crypto.randomUUID(), type: "task", position: pos, selected: true,
      data: { name, task_type: type, configuration: DEFAULT_CONFIG[type],
        timeout_seconds: catalog?.find((c) => c.task_type === type)?.default_timeout_seconds ?? 60, max_retries: 3 },
    };
    setNodes((ns) => [...ns.map((n) => (n.selected ? { ...n, selected: false } : n)), node]);
    setSelectedId(node.id);
    setShowLib(false);
    setDirty(true);
  }, [catalog, setNodes, readOnly, screenToFlowPosition]);

  const onDrop = useCallback((e: DragEvent) => {
    e.preventDefault();
    const type = e.dataTransfer.getData(DRAG_MIME) as TaskType;
    if (!type || readOnly) return;
    const p = screenToFlowPosition({ x: e.clientX, y: e.clientY });
    addNode(type, { x: p.x - NODE_W / 2, y: p.y - 30 });
  }, [addNode, screenToFlowPosition, readOnly]);

  const duplicate = useCallback((nodeId: string) => {
    if (readOnly) return;
    const src = nodesRef.current.find((n) => n.id === nodeId);
    if (!src) return;
    const taken = new Set(nodesRef.current.map((n) => n.data.name));
    let name = `${src.data.name}_copy`.slice(0, 100);
    for (let i = 2; taken.has(name); i++) name = `${src.data.name}_copy${i}`.slice(0, 100);
    const node: TaskNode = { ...src, id: crypto.randomUUID(), selected: true, position: { x: src.position.x + 32, y: src.position.y + 96 },
      data: { ...src.data, name, run: undefined, invalid: undefined } };
    setNodes((ns) => [...ns.map((n) => (n.selected ? { ...n, selected: false } : n)), node]);
    setSelectedId(node.id);
    setDirty(true);
  }, [readOnly, setNodes]);

  const removeNode = useCallback((nodeId: string) => {
    if (readOnly) return;
    setNodes((ns) => ns.filter((n) => n.id !== nodeId));
    setEdges((es) => es.filter((e) => e.source !== nodeId && e.target !== nodeId));
    setSelectedId((s) => (s === nodeId ? null : s));
    setDirty(true);
  }, [readOnly, setEdges, setNodes]);

  const disconnect = useCallback((nodeId: string) => {
    if (readOnly) return;
    setEdges((es) => es.filter((e) => e.source !== nodeId && e.target !== nodeId));
    setDirty(true);
  }, [readOnly, setEdges]);

  const selected = nodes.find((n) => n.id === selectedId);
  const names = useMemo(() => nodes.map((n) => n.data.name), [nodes]);
  const neighbours = useMemo(() => {
    if (!selectedId) return { up: [], down: [] };
    const name = (nid: string) => nodesRef.current.find((n) => n.id === nid)?.data.name ?? "?";
    return {
      up: edges.filter((e) => e.target === selectedId).map((e) => name(e.source)),
      down: edges.filter((e) => e.source === selectedId).map((e) => name(e.target)),
    };
  }, [edges, selectedId]);

  const focusName = useCallback((name: string) => {
    const n = nodesRef.current.find((x) => x.data.name === name);
    if (!n) return;
    select(n.id);
    setCenter(n.position.x + NODE_W / 2, n.position.y + 36, { zoom: Math.max(getZoom(), 0.9), duration: 350 });
  }, [getZoom, select, setCenter]);

  const applyPatch = (patch: Partial<TaskNodeData>) => {
    setNodes((ns) => ns.map((n) => (n.id === selectedId ? { ...n, data: { ...n.data, ...patch, invalid: undefined } } : n)));
    setDirty(true);
    toast("Task updated — save to persist a new version");
  };

  // ---- server actions
  const run = async <T,>(kind: "save" | "validate" | "execute", fn: () => Promise<T>): Promise<T | undefined> => {
    setBusy(kind);
    setError(undefined);
    try {
      return await fn();
    } catch (e) {
      setError(e);
      return undefined;
    } finally {
      setBusy("");
    }
  };

  const save = async (): Promise<boolean> => {
    if (readOnly) return false;
    const def = toDefinition(nodes, edges);
    const saved = await run("save", () => api.saveDefinition(id, def.tasks, def.dependencies));
    if (!saved) return false;
    applyWorkflow(saved);
    setSelectedId(null);
    setValidation(undefined);
    toast(`Saved as version ${saved.version}`, "success");
    return true;
  };

  const validate = async () => {
    if (readOnly) return;
    if (dirty && !(await save())) return;
    const result = await run("validate", () => api.validateWorkflow(id));
    if (!result) return;
    setValidation(result);
    setShowInspector(true);
    const bad = new Map<string, string>(Object.entries(result.task_errors));
    for (const cycle of result.cycles) for (const n of cycle) if (!bad.has(n)) bad.set(n, "Part of a cycle");
    setNodes((ns) => ns.map((n) => ({ ...n, data: { ...n.data, invalid: bad.get(n.data.name) } })));
    setWf((w) => (w ? { ...w, status: result.valid ? "VALID" : "INVALID" } : w));
    toast(result.valid ? "Workflow is valid" : `Validation found ${result.errors.length} problem${result.errors.length === 1 ? "" : "s"}`, result.valid ? "success" : "error");
  };

  const execute = async () => {
    if (readOnly || nodes.length === 0) return;
    if (dirty && !(await save())) return;
    const limit = mode === "PARALLEL" && concurrency ? Number(concurrency) : undefined;
    const ex = await run("execute", () => api.executeWorkflow(id, mode, limit));
    if (!ex) return;
    setExecActive(true);
    setExecutionId(ex.id);
    setShowInspector(true);
    toast(`Execution ${shortId(ex.id)} started (${mode.toLowerCase()})`, "success");
  };

  const exportJson = async () => {
    const def = await run("save", () => api.exportWorkflow(id));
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
      setError(new Error(`${file.name} is not valid JSON`));
      return;
    }
    const created = await run("save", () => api.importWorkflow(def));
    if (created) navigate(`/workflows/${created.id}`);
  };

  const relayout = useCallback(() => {
    if (readOnly) return;
    const cur = nodesRef.current;
    const byId = new Map(cur.map((n) => [n.id, n.data.name]));
    const pos = autoLayout(cur.map((n) => n.data.name), edges.map((e) => [byId.get(e.source)!, byId.get(e.target)!]));
    setNodes((ns) => ns.map((n) => ({ ...n, position: pos[n.data.name] })));
    setDirty(true);
    requestAnimationFrame(() => fitView({ ...FIT, duration: 300 }));
  }, [edges, fitView, readOnly, setNodes]);

  // ---- unsaved-change guards
  const blocker = useBlocker(({ currentLocation, nextLocation }) => dirty && currentLocation.pathname !== nextLocation.pathname);
  useEffect(() => {
    if (!dirty) return;
    const onBefore = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", onBefore);
    return () => window.removeEventListener("beforeunload", onBefore);
  }, [dirty]);

  useHotkeys({
    "mod+s": () => void save(),
    "mod+enter": () => void execute(),
    v: () => void validate(),
    f: () => fitView({ ...FIT, duration: 300 }),
    l: () => relayout(),
    "mod+d": () => { if (selectedId) duplicate(selectedId); },
    escape: () => { setMenu(null); select(null); },
  }, !!wf);

  // ---- context menus
  const onNodeContextMenu = useCallback((e: ReactMouseEvent, node: TaskNode) => {
    e.preventDefault();
    select(node.id);
    setMenu({ kind: "node", id: node.id, x: e.clientX, y: e.clientY });
  }, [select]);
  const onEdgeContextMenu = useCallback((e: ReactMouseEvent, edge: Edge) => {
    e.preventDefault();
    setMenu({ kind: "edge", id: edge.id, x: e.clientX, y: e.clientY });
  }, []);
  const onPaneContextMenu = useCallback((e: ReactMouseEvent | MouseEvent) => {
    e.preventDefault();
    setMenu({ kind: "pane", x: e.clientX, y: e.clientY, flow: screenToFlowPosition({ x: e.clientX, y: e.clientY }) });
  }, [screenToFlowPosition]);

  const menuItems: MenuItem[] = !menu ? [] : menu.kind === "node" ? [
    { label: "Configure", icon: <I.edit />, onSelect: () => { select(menu.id); setShowInspector(true); } },
    { label: "Duplicate", icon: <I.copy />, shortcut: `${MOD}+D`, disabled: readOnly, onSelect: () => duplicate(menu.id) },
    { label: "Remove dependencies", icon: <I.unlink />, disabled: readOnly, onSelect: () => disconnect(menu.id) },
    { label: "Delete task", icon: <I.trash />, shortcut: "Del", danger: true, disabled: readOnly, onSelect: () => removeNode(menu.id) },
  ] : menu.kind === "edge" ? [
    { label: "Delete dependency", icon: <I.unlink />, danger: true, disabled: readOnly, onSelect: () => { setEdges((es) => es.filter((x) => x.id !== menu.id)); setDirty(true); } },
  ] : [
    ...(["DATA_READ", "DATA_TRANSFORM", "DATA_VALIDATE", "DATA_EXPORT", "HTTP_REQUEST", "PYTHON_OPERATION", "DELAY", "DATA_DEDUPLICATE"] as TaskType[]).map((t) => ({
      label: `Add ${TYPE_LABEL[t]}`, icon: <I.plus />, disabled: readOnly, onSelect: () => addNode(t, { x: menu.flow.x - NODE_W / 2, y: menu.flow.y - 30 }),
    })),
    { label: "Auto-layout", icon: <I.layout />, shortcut: "L", disabled: readOnly, onSelect: relayout },
    { label: "Fit view", icon: <I.fit />, shortcut: "F", onSelect: () => fitView({ ...FIT, duration: 300 }) },
  ];

  if (!wf) return <div className="p-6">{error ? <ErrorBanner error={error} title="This workflow could not be opened" /> : <Loading label="Opening workflow" />}</div>;

  const inspectorOpen = showInspector || !!selected || running;

  return (
    <div className="flex h-full flex-col">
      {/* toolbar */}
      <header className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-line bg-surface px-3 py-2 sm:px-4">
        <div className="flex min-w-0 items-center gap-2">
          <Link to="/workflows" className="eyebrow hidden hover:text-ink sm:inline">Workflows</Link>
          <I.chevronRight size={12} className="hidden text-ink-4 sm:block" />
          <h1 className="display max-w-[38vw] truncate text-[22px] leading-none text-ink">{wf.name}</h1>
          <StatusChip status={wf.status} />
          <span className="num hidden text-[11px] text-ink-3 xl:inline">v{wf.version} · {nodes.length} tasks · {edges.length} deps</span>
          {dirty && <span className="flex items-center gap-1 text-[11.5px] font-medium text-ember"><span className="h-1.5 w-1.5 rounded-full bg-ember" />Unsaved</span>}
        </div>
        <div className="ml-auto flex flex-wrap items-center gap-1.5">
          <button type="button" className="btn btn-sm lg:hidden" onClick={() => setShowLib((s) => !s)} aria-expanded={showLib} disabled={readOnly}>
            <I.plus size={14} /> Task
          </button>
          <div className="hidden items-center gap-0.5 md:flex">
            <button type="button" className="btn btn-sm btn-ghost btn-icon" onClick={relayout} disabled={readOnly} title="Auto-layout (L)" aria-label="Auto-layout"><I.layout /></button>
            <button type="button" className="btn btn-sm btn-ghost btn-icon" onClick={() => fitView({ ...FIT, duration: 300 })} title="Fit view (F)" aria-label="Fit view"><I.fit /></button>
            <button type="button" className="btn btn-sm btn-ghost btn-icon" onClick={() => importRef.current?.click()} title="Import JSON as a new workflow" aria-label="Import JSON"><I.upload /></button>
            <button type="button" className="btn btn-sm btn-ghost btn-icon" onClick={exportJson} title="Export JSON" aria-label="Export JSON"><I.download /></button>
          </div>
          <input ref={importRef} type="file" accept="application/json,.json" className="hidden" onChange={importJson} aria-label="Import workflow JSON" />
          <span className="mx-1 hidden h-5 w-px bg-line md:block" />
          <button type="button" className="btn btn-sm" onClick={save} disabled={!!busy || readOnly || !dirty} title={`Save (${MOD}+S)`}>
            <I.save size={14} /> {busy === "save" ? "Saving…" : "Save"}
          </button>
          <button type="button" className="btn btn-sm" onClick={validate} disabled={!!busy || readOnly} title="Validate (V)">
            <I.validate size={14} /> {busy === "validate" ? "Checking…" : "Validate"}
          </button>
          <span className="mx-1 hidden h-5 w-px bg-line md:block" />
          <Segmented<ExecutionMode> label="Execution mode" size="sm" value={mode} onChange={setMode}
            options={[{ value: "PARALLEL", label: "Parallel" }, { value: "SEQUENTIAL", label: "Sequential" }]} />
          {mode === "PARALLEL" && (
            <input aria-label="Concurrency limit" className="input num h-7 w-[88px] text-[12px]" type="number" min={1} max={1000}
              placeholder="limit" value={concurrency} onChange={(e) => setConcurrency(e.target.value)} title="Concurrency limit (default 50)" />
          )}
          <button type="button" className="btn btn-ember btn-sm" onClick={execute} disabled={!!busy || readOnly || nodes.length === 0} title={`Execute (${MOD}+Enter)`}>
            <I.play size={13} /> {busy === "execute" ? "Starting…" : running ? "Running" : "Execute"}
          </button>
          <button type="button" className={`btn btn-sm btn-icon ${inspectorOpen ? "" : "btn-ghost"}`} title="Inspector: task settings, validation and the last run"
            onClick={() => { if (inspectorOpen) { setShowInspector(false); select(null); } else setShowInspector(true); }} aria-label="Toggle inspector" aria-expanded={inspectorOpen}>
            <I.sidebar className="-scale-x-100" />
          </button>
        </div>
      </header>

      {error ? <div className="px-4 pt-3"><ErrorBanner error={error} /></div> : null}

      <div className="relative flex min-h-0 flex-1">
        {/* node library */}
        {libCompact && !showLib ? (
          <aside aria-label="Task library" className="hidden w-[60px] shrink-0 overflow-y-auto border-r border-line bg-surface py-3 lg:block">
            <button type="button" className="btn btn-sm btn-ghost btn-icon mx-auto mb-3 flex" onClick={toggleLib} aria-label="Expand task library" title="Expand task library">
              <I.sidebar />
            </button>
            <NodeLibrary catalog={catalog} onAdd={addNode} disabled={readOnly} compact />
          </aside>
        ) : (
          <aside aria-label="Task library"
            className={`${showLib ? "absolute inset-y-0 left-0 z-20 block shadow-2" : "hidden"} w-[256px] shrink-0 overflow-y-auto border-r border-line bg-surface p-4 lg:static lg:block lg:shadow-none`}>
            <div className="mb-4 flex items-center justify-between">
              <h2 className="text-[13px] font-semibold text-ink">Task library</h2>
              <button type="button" className="btn btn-sm btn-ghost btn-icon" onClick={() => (showLib ? setShowLib(false) : toggleLib())}
                aria-label="Collapse task library" title="Collapse task library"><I.sidebar /></button>
            </div>
            <NodeLibrary catalog={catalog} onAdd={addNode} disabled={readOnly} />
            <div className="mt-6 space-y-1.5 border-t border-line pt-4 text-[11.5px] leading-snug text-ink-3">
              <p>Drag from a task's right handle to another's left handle to make the second depend on the first.</p>
              <p>Right-click the canvas, a task or a dependency for actions.</p>
            </div>
          </aside>
        )}

        {/* canvas */}
        <div className="ff-canvas relative min-w-0 flex-1" onDragOver={(e) => { e.preventDefault(); e.dataTransfer.dropEffect = "move"; }} onDrop={onDrop}>
          <ReactFlow
            nodes={nodes}
            edges={displayEdges}
            nodeTypes={nodeTypes}
            onNodesChange={onNodesChange}
            onEdgesChange={onEdgesChange}
            onConnect={onConnect}
            isValidConnection={isValidConnection}
            onSelectionChange={({ nodes: sel }) => setSelectedId(sel.length === 1 ? sel[0].id : null)}
            onNodeContextMenu={onNodeContextMenu}
            onEdgeContextMenu={onEdgeContextMenu}
            onPaneContextMenu={onPaneContextMenu}
            onPaneClick={() => setMenu(null)}
            onMoveStart={() => setMenu(null)}
            nodesDraggable={!readOnly}
            nodesConnectable={!readOnly}
            deleteKeyCode={readOnly ? null : ["Delete", "Backspace"]}
            onlyRenderVisibleElements={nodes.length > 80}
            minZoom={0.05}
            maxZoom={2}
            fitView
            fitViewOptions={FIT}
            proOptions={{ hideAttribution: false }}
          >
            <Background variant={BackgroundVariant.Dots} gap={20} size={1.3} />
            <Controls showInteractive={false} position="bottom-left" />
            <MiniMap pannable zoomable position="bottom-right" ariaLabel="Workflow overview" style={{ width: 168, height: 112 }}
              nodeColor={(n) => tokens.status[(n.data as TaskNodeData).run?.status ?? ""] ?? tokens.node} nodeBorderRadius={6} />
          </ReactFlow>
          {nodes.length === 0 && (
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center p-6">
              <div className="max-w-sm text-center">
                <svg width="150" height="60" viewBox="0 0 150 60" className="mx-auto" aria-hidden="true">
                  <path d="M26 30h30v-16h30M56 30v16h30" fill="none" stroke="var(--line-strong)" strokeDasharray="3 3" />
                  <circle cx="20" cy="30" r="7" fill="var(--ember)" />
                  <rect x="86" y="6" width="44" height="16" rx="4" fill="var(--raised)" stroke="var(--line-strong)" />
                  <rect x="86" y="38" width="44" height="16" rx="4" fill="var(--raised)" stroke="var(--line-strong)" strokeDasharray="3 3" />
                </svg>
                <div className="display mt-3 text-[24px] text-ink">An empty drafting table</div>
                <p className="mt-1 text-[13px] text-ink-3">Drag a task from the library — or right-click the canvas — to start. Connect tasks to declare dependencies; independent branches run in parallel.</p>
              </div>
            </div>
          )}
          {menu && (
            <div style={{ position: "fixed", left: Math.min(menu.x, window.innerWidth - 220), top: Math.min(menu.y, window.innerHeight - (menu.kind === "pane" ? 360 : 180)), zIndex: 50 }}>
              <MenuList items={menuItems} onClose={() => setMenu(null)} />
            </div>
          )}
        </div>

        {/* inspector */}
        <aside aria-label="Inspector"
          className={`${inspectorOpen ? "absolute inset-y-0 right-0 z-20 block shadow-2 xl:static xl:shadow-none" : "hidden"} w-[min(340px,100%)] shrink-0 overflow-y-auto border-l border-line bg-surface`}>
          <div className="flex items-center justify-between border-b border-line px-4 py-2.5">
            <span className="text-[13px] font-semibold">Inspector</span>
            <button type="button" className="btn btn-sm btn-ghost btn-icon" aria-label="Close inspector" onClick={() => { setShowInspector(false); select(null); }}><I.x /></button>
          </div>
          <div className="space-y-5 p-4">
            {exec.data && <RunCard e={exec.data} locked={readOnly} onHide={() => { setExecutionId(null); }} />}
            {validation && <ValidationPanel result={validation} onLocate={focusName} />}
            {selected ? (
              <ConfigPanel data={selected.data} catalog={catalog} existingNames={names} readOnly={readOnly}
                upstream={neighbours.up} downstream={neighbours.down} onSelectName={focusName}
                onApply={applyPatch} onDelete={() => removeNode(selected.id)} onDuplicate={() => duplicate(selected.id)} />
            ) : (
              <Overview nodes={nodes} edgesCount={edges.length} />
            )}
          </div>
        </aside>
      </div>

      <Dialog open={blocker.state === "blocked"} onClose={() => blocker.reset?.()} title="Leave with unsaved changes?"
        description="Your edits to this workflow have not been saved as a new version."
        footer={<>
          <button type="button" className="btn" onClick={() => blocker.reset?.()}>Stay</button>
          <button type="button" className="btn btn-danger-solid" onClick={() => blocker.proceed?.()}>Discard changes</button>
        </>} />
    </div>
  );
}

function RunCard({ e, locked, onHide }: { e: Execution; locked: boolean; onHide: () => void }) {
  return (
    <section className="rounded-xl border border-line bg-raised p-3.5" aria-label="Execution overlay" data-s={e.status}
      style={ACTIVE.has(e.status) ? { borderColor: "color-mix(in oklab, var(--s) 45%, var(--line))" } : undefined}>
      <div className="flex items-start justify-between gap-2">
        <div>
          <div className="eyebrow text-[9.5px]">{ACTIVE.has(e.status) ? "Live execution" : "Last execution"}</div>
          <Link to={`/executions/${e.id}`} className="num text-[13px] font-medium text-ink hover:text-ember">{shortId(e.id)} · {e.execution_mode.toLowerCase()}</Link>
        </div>
        <StatusChip status={e.status} />
      </div>
      <div className="mt-3 flex items-baseline justify-between">
        <span className="display text-[28px] leading-none">{e.progress_percent}<span className="text-[16px] text-ink-3">%</span></span>
        <span className="num text-[11px] text-ink-3">{e.total_tasks} tasks</span>
      </div>
      <StatusLedger counts={e.task_status_counts} total={e.total_tasks} className="mt-2" height={7} />
      <div className="mt-2.5"><LedgerLegend counts={e.task_status_counts} /></div>
      {locked && <p className="mt-3 text-[11.5px] text-ink-3">Editing is locked while this execution runs; the canvas shows each task's persisted state.</p>}
      <div className="mt-3 flex gap-2">
        <Link to={`/executions/${e.id}`} className="btn btn-sm flex-1">Open monitor <I.arrowRight size={13} /></Link>
        {!locked && <button type="button" className="btn btn-sm btn-ghost" onClick={onHide}>Hide overlay</button>}
      </div>
    </section>
  );
}

function ValidationPanel({ result, onLocate }: { result: ValidationResult; onLocate: (name: string) => void }) {
  const width = result.levels.length ? Math.max(...result.levels.map((l) => l.length)) : 0;
  const taskErrors = Object.entries(result.task_errors);
  return (
    <section aria-label="Validation result" data-s={result.valid ? "COMPLETED" : "FAILED"} className="rounded-xl border p-3.5"
      style={{ borderColor: "color-mix(in oklab, var(--s) 35%, var(--line))", background: "color-mix(in oklab, var(--s) 5%, var(--surface))" }}>
      <div className="flex items-center gap-2">
        <StatusChip status={result.valid ? "VALID" : "INVALID"} label={result.valid ? "Valid DAG" : `${result.errors.length} problem${result.errors.length === 1 ? "" : "s"}`} />
        <span className="num text-[11px] text-ink-3">version {result.version}</span>
      </div>
      {result.valid ? (
        <dl className="mt-3 grid grid-cols-3 gap-2 text-[12px]">
          <div><dt className="text-ink-3">Levels</dt><dd className="num text-[17px] text-ink">{result.levels.length}</dd></div>
          <div><dt className="text-ink-3">Max width</dt><dd className="num text-[17px] text-ink">{width}</dd></div>
          <div><dt className="text-ink-3">Tasks</dt><dd className="num text-[17px] text-ink">{result.topological_order.length}</dd></div>
          <p className="col-span-3 text-[11.5px] text-ink-3">Up to {width} task{width === 1 ? "" : "s"} can run at once in parallel mode.</p>
        </dl>
      ) : (
        <ul className="mt-2.5 space-y-1.5 text-[12px]">
          {taskErrors.map(([name, msg]) => (
            <li key={name}><button type="button" className="num font-medium text-ink underline decoration-line-strong underline-offset-2 hover:text-ember" onClick={() => onLocate(name)}>{name}</button>
              <span className="text-ink-2"> — {msg}</span></li>
          ))}
          {result.cycles.map((c) => (
            <li key={c.join(">")} className="text-ink-2">Cycle: {c.map((n, i) => (
              <span key={n}>{i > 0 && " → "}<button type="button" className="num text-ink underline decoration-line-strong underline-offset-2 hover:text-ember" onClick={() => onLocate(n)}>{n}</button></span>
            ))}</li>
          ))}
          {result.errors.filter((er) => !taskErrors.some(([n]) => er.includes(n)) && !er.toLowerCase().includes("cycle")).map((er) => <li key={er} className="text-ink-2">{er}</li>)}
        </ul>
      )}
    </section>
  );
}

function Overview({ nodes, edgesCount }: { nodes: TaskNode[]; edgesCount: number }) {
  const byType = useMemo(() => {
    const m = new Map<TaskType, number>();
    for (const n of nodes) m.set(n.data.task_type, (m.get(n.data.task_type) ?? 0) + 1);
    return [...m.entries()].sort((a, b) => b[1] - a[1]);
  }, [nodes]);
  return (
    <section aria-label="Workflow overview" className="space-y-4">
      <div>
        <div className="eyebrow text-[9.5px]">Nothing selected</div>
        <p className="mt-1 text-[12.5px] text-ink-3">Select a task to configure it. Validation and live runs appear here too.</p>
      </div>
      <dl className="grid grid-cols-2 gap-3">
        <div className="rounded-lg bg-sunken px-3 py-2.5"><dt className="text-[11px] text-ink-3">Tasks</dt><dd className="num text-[20px]">{nodes.length}</dd></div>
        <div className="rounded-lg bg-sunken px-3 py-2.5"><dt className="text-[11px] text-ink-3">Dependencies</dt><dd className="num text-[20px]">{edgesCount}</dd></div>
      </dl>
      {byType.length > 0 && (
        <ul className="space-y-1.5">
          {byType.map(([t, c]) => (
            <li key={t} className="flex items-center gap-2 text-[12px]">
              <span className="w-28 truncate text-ink-2">{TYPE_LABEL[t]}</span>
              <span className="h-1 flex-1 overflow-hidden rounded-full bg-sunken"><span className="block h-full rounded-full bg-ink-4" style={{ width: `${(c / nodes.length) * 100}%` }} /></span>
              <span className="num w-6 text-right text-ink">{c}</span>
            </li>
          ))}
        </ul>
      )}
      <div className="border-t border-line pt-4">
        <div className="eyebrow mb-2 text-[9.5px]">Shortcuts</div>
        <ul className="space-y-1.5 text-[12px] text-ink-2">
          {([["Save", [MOD, "S"]], ["Execute", [MOD, "↵"]], ["Validate", ["V"]], ["Fit view", ["F"]], ["Auto-layout", ["L"]], ["Duplicate task", [MOD, "D"]], ["All shortcuts", ["?"]]] as const).map(([l, ks]) => (
            <li key={l} className="flex items-center justify-between">{l}<span className="flex gap-1">{ks.map((k) => <Kbd key={k}>{k}</Kbd>)}</span></li>
          ))}
        </ul>
      </div>
    </section>
  );
}
