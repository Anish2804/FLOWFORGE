import { Fragment, memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { I } from "../components/icons";
import { VirtualList } from "../components/VirtualList";
import {
  Dialog, EmptyState, ErrorBanner, Figure, LedgerLegend, Page, Segmented, Skeleton, StatusChip, StatusGlyph, StatusLedger, Tabs, toast,
} from "../components/ui";
import { usePolling } from "../hooks/usePolling";
import { useDebounced } from "../hooks/useDebounced";
import { formatClock, formatDateTime, formatDuration, formatTime, shortId } from "../lib/format";
import { api } from "../services/api";
import type { Execution, ExecutionLog, TaskExecution } from "../types/api";

const ACTIVE = new Set(["QUEUED", "RUNNING"]);
type Tab = "timeline" | "tasks" | "logs";

export function ExecutionDetailsPage() {
  const { id } = useParams() as { id: string };
  const [params, setParams] = useSearchParams();
  const tab = (params.get("tab") as Tab | null) ?? "timeline";
  const setTab = (t: Tab) => setParams((p) => { p.set("tab", t); return p; }, { replace: true });

  // One poll; it stops itself once the execution is terminal (the effect re-runs once for a final read).
  const [active, setActive] = useState(true);
  const exLive = usePolling(async () => {
    const value = await api.getExecution(id);
    setActive(ACTIVE.has(value.status));
    return value;
  }, 1000, [id, active], active);
  const ex = exLive;
  const e = exLive.data;
  const tasks = usePolling(() => api.getExecutionTasks(id), 1000, [id, active], active);
  const [openTask, setOpenTask] = useState<string | null>(null);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [cancelError, setCancelError] = useState<unknown>();

  const list = useMemo(() => tasks.data ?? [], [tasks.data]);
  const byId = useMemo(() => new Map(list.map((t) => [t.id, t])), [list]);
  const stats = useMemo(() => {
    const workers = new Set(list.flatMap((t) => t.attempts.map((a) => a.worker_id)));
    return {
      workers: workers.size,
      retries: list.reduce((n, t) => n + t.retry_count, 0),
      attempts: list.reduce((n, t) => n + t.attempts.length, 0),
      failed: list.filter((t) => t.status === "FAILED"),
    };
  }, [list]);

  if (!e) {
    return (
      <Page wide>
        {ex.error ? <ErrorBanner error={ex.error} title="This execution could not be loaded" /> : (
          <div aria-busy="true"><Skeleton className="mb-3 h-3 w-48" /><Skeleton className="mb-6 h-10 w-96" /><Skeleton className="h-40 rounded-xl" /></div>
        )}
      </Page>
    );
  }

  const cancel = async () => {
    setConfirmCancel(false);
    setCancelError(undefined);
    try {
      await api.cancelExecution(id);
      await exLive.refresh();
      toast("Cancellation requested — running tasks finish their current attempt", "info");
    } catch (err) {
      setCancelError(err);
    }
  };

  const outcomeTone = e.status === "COMPLETED" ? "COMPLETED" : e.status === "FAILED" ? "FAILED" : e.status === "CANCELLED" ? "CANCELLED" : "RUNNING";

  return (
    <Page wide>
      <nav className="eyebrow mb-1.5 flex items-center gap-1.5" aria-label="Breadcrumb">
        <Link to="/executions" className="hover:text-ink">Executions</Link><I.chevronRight size={11} />
        <span className="text-ink-2">{shortId(e.id)}</span>
      </nav>
      <header className="mb-5 flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <h1 className="display flex flex-wrap items-center gap-x-3 text-[34px] text-ink sm:text-[40px]">
            <Link to={`/workflows/${e.workflow_id}`} className="hover:underline decoration-line-strong underline-offset-4">{e.workflow_name}</Link>
          </h1>
          <div className="num mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-ink-3">
            <StatusChip status={e.status} />
            <span>version {e.workflow_version}</span>
            <span>{e.execution_mode === "PARALLEL" ? `parallel, limit ${e.concurrency_limit}` : "sequential, one task at a time"}</span>
            <span className="hidden sm:inline">{e.id}</span>
          </div>
        </div>
        {ACTIVE.has(e.status) && (
          <button type="button" className="btn btn-danger" onClick={() => setConfirmCancel(true)} disabled={e.cancel_requested}>
            <I.stop /> {e.cancel_requested ? "Cancelling…" : "Cancel execution"}
          </button>
        )}
      </header>
      <ErrorBanner error={cancelError ?? exLive.error} />

      {/* progress ledger + figures */}
      <section className="panel mb-5 p-5">
        <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
          <div className="flex items-baseline gap-2">
            <span className="display text-[40px] leading-none text-ink">{e.progress_percent}</span>
            <span className="text-[13px] text-ink-3">% of <span className="num text-ink-2">{e.total_tasks}</span> tasks finished</span>
          </div>
          <LedgerLegend counts={e.task_status_counts} />
        </div>
        <StatusLedger counts={e.task_status_counts} total={e.total_tasks} height={10} />
        <div className="mt-5 grid grid-cols-2 gap-x-6 gap-y-4 sm:grid-cols-3 lg:grid-cols-6">
          <Figure label="Duration" value={ACTIVE.has(e.status) && e.started_at ? <Elapsed since={e.started_at} /> : formatDuration(e.duration_ms)}
            note={ACTIVE.has(e.status) ? "elapsed, live" : "wall time"} tone={ACTIVE.has(e.status) ? undefined : outcomeTone} />
          <Figure label="Started" value={formatTime(e.started_at)} note={formatDateTime(e.started_at)} />
          <Figure label="Completed" value={formatTime(e.completed_at)} note={e.completed_at ? formatDateTime(e.completed_at) : "—"} />
          <Figure label="Workers used" value={stats.workers} note="distinct worker processes" />
          <Figure label="Attempts" value={stats.attempts} note={`${stats.retries} retr${stats.retries === 1 ? "y" : "ies"}`} />
          <Figure label="Failed tasks" value={stats.failed.length} tone={stats.failed.length ? "FAILED" : undefined} note={stats.failed.length ? "see Tasks" : "none"} />
        </div>
      </section>

      {e.error_message && (
        <div role="alert" data-s={e.status === "CANCELLED" ? "CANCELLED" : "FAILED"} className="mb-5 flex gap-3 rounded-[10px] border px-4 py-3 text-[13px]"
          style={{ borderColor: "color-mix(in oklab, var(--s) 35%, transparent)", background: "color-mix(in oklab, var(--s) 7%, var(--surface))" }}>
          <span style={{ color: "var(--s)" }}><StatusGlyph status={e.status} size={14} /></span>
          <div><div className="font-medium text-ink">{e.status === "CANCELLED" ? "Execution cancelled" : "Execution failed"}</div>
            <div className="text-ink-2">{e.error_message}</div></div>
        </div>
      )}

      <Tabs<Tab> label="Execution views" value={tab} onChange={setTab} tabs={[
        { value: "timeline", label: "Timeline" },
        { value: "tasks", label: "Tasks", count: list.length },
        { value: "logs", label: "Logs" },
      ]} />
      <div className="pt-4">
        {tab === "timeline" && (tasks.data ? <Timeline execution={e} tasks={list} onOpen={setOpenTask} /> : <Skeleton className="h-64 rounded-xl" />)}
        {tab === "tasks" && <TaskTable tasks={list} loading={!tasks.data} onOpen={setOpenTask} />}
        {tab === "logs" && <LogConsole executionId={id} live={active} tasks={byId} onOpen={setOpenTask} />}
      </div>

      {openTask && byId.get(openTask) && <TaskDrawer task={byId.get(openTask)!} byId={byId} onClose={() => setOpenTask(null)} />}
      <Dialog open={confirmCancel} onClose={() => setConfirmCancel(false)} title="Cancel this execution?"
        description="Queued and pending tasks are cancelled immediately. Tasks already running finish their current attempt; their results are kept."
        footer={<><button type="button" className="btn" onClick={() => setConfirmCancel(false)}>Keep running</button>
          <button type="button" className="btn btn-danger-solid" onClick={cancel}><I.stop /> Cancel execution</button></>} />
    </Page>
  );
}

/** Re-renders only itself once per second while an execution is live. */
function Elapsed({ since }: { since: string }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  return <>{formatDuration(Math.max(0, now - new Date(since).getTime()))}</>;
}

/* ------------------------------------------------------------------ timeline: one lane per worker */

const ATTEMPT_STATE: Record<string, string> = { SUCCEEDED: "COMPLETED", FAILED: "FAILED", TIMEOUT: "TIMEOUT", LOST: "LOST", CANCELLED: "CANCELLED", RUNNING: "RUNNING" };

const Timeline = memo(function Timeline({ execution, tasks, onOpen }: { execution: Execution; tasks: TaskExecution[]; onOpen: (id: string) => void }) {
  const live = ACTIVE.has(execution.status);
  const model = useMemo(() => {
    const bars = tasks.flatMap((t) => t.attempts.map((a) => ({
      task: t, a, start: new Date(a.started_at).getTime(), end: a.completed_at ? new Date(a.completed_at).getTime() : null,
    })));
    if (!bars.length) return null;
    const now = Date.now();
    const t0 = Math.min(...bars.map((b) => b.start), execution.started_at ? new Date(execution.started_at).getTime() : Infinity);
    const t1 = Math.max(t0 + 1, ...bars.map((b) => b.end ?? now), execution.completed_at ? new Date(execution.completed_at).getTime() : 0);
    const lanes = [...new Set(bars.map((b) => b.a.worker_id))].sort();
    // concurrency curve from attempt intervals
    const events = bars.flatMap((b) => [[b.start, 1], [b.end ?? t1, -1]] as Array<[number, number]>).sort((x, y) => x[0] - y[0] || x[1] - y[1]);
    let c = 0; let peak = 0;
    const steps: Array<[number, number]> = [[t0, 0]];
    for (const [t, d] of events) { c += d; peak = Math.max(peak, c); steps.push([t, c]); }
    return { bars, t0, t1, lanes, steps, peak };
  }, [tasks, execution.started_at, execution.completed_at]);

  if (!model) {
    return (
      <EmptyState title={live ? "Waiting for the first task to start" : "No task attempts were recorded"} art="workers">
        {live ? "Bars appear here as workers claim tasks." : "This execution finished before any task was claimed by a worker."}
      </EmptyState>
    );
  }
  const { bars, t0, t1, lanes, steps, peak } = model;
  const span = t1 - t0;
  const x = (t: number) => ((t - t0) / span) * 100;
  const ticks = Array.from({ length: 6 }, (_, i) => t0 + (span * i) / 5);
  const H = 44;
  const path = steps.map(([t, v], i) => `${i ? "H" : "M"}${(x(t) * 10).toFixed(1)} ${i ? `V${(H - (v / Math.max(1, peak)) * (H - 4)).toFixed(1)}` : H}`).join(" ");

  return (
    <section className="panel p-5" aria-label="Execution timeline">
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <h2 className="text-[14px] font-semibold text-ink">Attempts by worker</h2>
          <p className="text-xs text-ink-3">Each bar is one persisted attempt (claim → finish). Click a bar for the task's attempts, result and error.</p>
        </div>
        <div className="num flex gap-4 text-xs text-ink-3">
          <span><span className="text-ink">{lanes.length}</span> worker lanes</span>
          <span>peak concurrency <span className="text-ink">{peak}</span></span>
          <span><span className="text-ink">{bars.length}</span> attempts</span>
        </div>
      </div>
      <div className="grid grid-cols-[minmax(84px,max-content)_1fr] gap-x-3">
        <div className="eyebrow flex items-end pb-1 text-[9.5px]">Concurrency</div>
        <svg viewBox={`0 0 1000 ${H}`} preserveAspectRatio="none" className="h-11 w-full" role="img" aria-label={`Concurrent attempts over time, peak ${peak}`}>
          <path d={`${path} H1000 V${H} H0 Z`} fill="color-mix(in oklab, var(--st-running) 14%, transparent)" />
          <path d={path} fill="none" stroke="var(--st-running)" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
        </svg>
        {lanes.map((w) => (
          <LaneRow key={w} worker={w} bars={bars.filter((b) => b.a.worker_id === w)} x={x} t1={t1} onOpen={onOpen} />
        ))}
        <div />
        <div className="relative mt-1 h-5 border-t border-line">
          {ticks.map((t, i) => (
            <span key={t} className="num absolute top-1 text-[10.5px] whitespace-nowrap text-ink-3"
              style={{ left: `${x(t)}%`, transform: i === 0 ? "none" : i === ticks.length - 1 ? "translateX(-100%)" : "translateX(-50%)" }}>
              +{formatDuration(Math.round(t - t0))}
            </span>
          ))}
        </div>
      </div>
      <ul className="mt-4 flex flex-wrap gap-x-4 gap-y-1 border-t border-line pt-3 text-xs text-ink-2">
        {["COMPLETED", "RUNNING", "FAILED", "TIMEOUT", "LOST", "CANCELLED"].map((s) => (
          <li key={s} className="flex items-center gap-1.5" data-s={s}><span className="h-2.5 w-4 rounded-sm" style={{ background: "var(--s)" }} />
            {s === "COMPLETED" ? "succeeded" : s === "LOST" ? "lost (lease expired)" : s.toLowerCase()}</li>
        ))}
      </ul>
    </section>
  );
});

function LaneRow({ worker, bars, x, t1, onOpen }: {
  worker: string; bars: Array<{ task: TaskExecution; a: TaskExecution["attempts"][number]; start: number; end: number | null }>;
  x: (t: number) => number; t1: number; onOpen: (id: string) => void;
}) {
  return (
    <>
      <div className="num flex h-7 items-center truncate text-[11.5px] text-ink-2" title={worker}>{worker}</div>
      <div className="relative h-7 border-b border-dashed border-line">
        {bars.map(({ task, a, start, end }) => {
          const s = ATTEMPT_STATE[a.status] ?? "PENDING";
          const left = x(start);
          const width = Math.max(0.35, x(end ?? t1) - left);
          return (
            <button key={`${task.id}-${a.attempt_number}`} type="button" data-s={s} onClick={() => onOpen(task.id)}
              title={`${task.task_name} · attempt ${a.attempt_number} · ${a.status.toLowerCase()} · ${formatDuration(a.duration_ms ?? (end ?? Date.now()) - start)}${a.error_message ? ` · ${a.error_message}` : ""}`}
              aria-label={`${task.task_name} attempt ${a.attempt_number} on ${worker}: ${a.status.toLowerCase()}`}
              className={`absolute top-1.5 h-4 rounded-[3px] outline-offset-1 transition-[filter] hover:brightness-110 ${s === "RUNNING" ? "ff-pulse" : ""}`}
              style={{ left: `${left}%`, width: `${width}%`, background: "var(--s)", boxShadow: "0 0 0 1px var(--surface)" }} />
          );
        })}
      </div>
    </>
  );
}

/* ------------------------------------------------------------------ tasks (virtualised) */

const TASK_FILTERS = ["all", "active", "failed", "retried"] as const;
type TaskFilter = (typeof TASK_FILTERS)[number];
const COLS = "grid grid-cols-[minmax(180px,2fr)_120px_minmax(110px,1fr)_80px_90px_90px_minmax(160px,2fr)] items-center gap-3 px-4";

function TaskTable({ tasks, loading, onOpen }: { tasks: TaskExecution[]; loading: boolean; onOpen: (id: string) => void }) {
  const [filter, setFilter] = useState<TaskFilter>("all");
  const [query, setQuery] = useState("");
  const q = useDebounced(query.trim().toLowerCase(), 150);
  const rows = useMemo(() => tasks.filter((t) => {
    if (q && !t.task_name.toLowerCase().includes(q) && !(t.worker_id ?? "").toLowerCase().includes(q)) return false;
    if (filter === "active") return ["RUNNING", "QUEUED", "READY", "RETRYING"].includes(t.status);
    if (filter === "failed") return t.status === "FAILED";
    if (filter === "retried") return t.retry_count > 0;
    return true;
  }), [tasks, q, filter]);

  return (
    <section className="panel overflow-hidden">
      <div className="flex flex-col gap-3 border-b border-line p-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="relative sm:w-72">
          <span className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-ink-3"><I.search /></span>
          <input data-search className="input pl-9" placeholder="Filter by task or worker" aria-label="Filter tasks" value={query} onChange={(e) => setQuery(e.target.value)} />
        </div>
        <Segmented<TaskFilter> label="Task filter" size="sm" value={filter} onChange={setFilter} options={[
          { value: "all", label: "All", count: tasks.length },
          { value: "active", label: "Active", count: tasks.filter((t) => ["RUNNING", "QUEUED", "READY", "RETRYING"].includes(t.status)).length },
          { value: "failed", label: "Failed", count: tasks.filter((t) => t.status === "FAILED").length },
          { value: "retried", label: "Retried", count: tasks.filter((t) => t.retry_count > 0).length },
        ]} />
      </div>
      {loading ? <div className="p-5"><Skeleton className="h-48" /></div> : (
        <div className="overflow-x-auto">
          <div className="min-w-[960px]">
            <div className={`${COLS} eyebrow h-9 border-b border-line text-[10px]`} role="row">
              <span>Task</span><span>Status</span><span>Worker</span><span>Attempt</span><span>Started</span><span>Duration</span><span>Error</span>
            </div>
            {rows.length === 0 ? <div className="p-8 text-center text-[13px] text-ink-3">No tasks match this filter.</div> : (
              <VirtualList items={rows} rowHeight={48} height={Math.min(560, rows.length * 48 + 2)} getKey={(t) => t.id} ariaLabel="Tasks"
                renderRow={(t) => (
                  <button type="button" onClick={() => onOpen(t.id)} className={`${COLS} h-full w-full border-b border-line text-left text-[13px] hover:bg-sunken/60`}>
                    <span className="min-w-0"><span className="block truncate font-medium text-ink">{t.task_name}</span><span className="num block text-[11px] text-ink-3">{t.task_type}</span></span>
                    <span><StatusChip status={t.status} /></span>
                    <span className="num truncate text-[12px] text-ink-2">{t.worker_id ?? "—"}</span>
                    <span className="num text-[12px]">{t.attempt_number}/{t.max_retries + 1}{t.retry_count > 0 && <span className="ml-1 text-st-retrying">↻{t.retry_count}</span>}</span>
                    <span className="num text-[12px] text-ink-2">{formatTime(t.started_at)}</span>
                    <span className="num text-[12px]">{formatDuration(t.duration_ms)}</span>
                    <span className="truncate text-[12px] text-st-failed" title={t.error_message ?? undefined}>{t.error_message ?? ""}</span>
                  </button>
                )} />
            )}
          </div>
        </div>
      )}
    </section>
  );
}

/* ------------------------------------------------------------------ task drawer */

function TaskDrawer({ task, byId, onClose }: { task: TaskExecution; byId: Map<string, TaskExecution>; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);
  const upstream = task.upstream_ids.map((u) => byId.get(u)?.task_name ?? shortId(u));
  const rows: Array<[string, React.ReactNode]> = [
    ["Worker", <span className="num">{task.worker_id ?? "—"}</span>],
    ["Attempt", <span className="num">{task.attempt_number} of {task.max_retries + 1} allowed</span>],
    ["Timeout", <span className="num">{task.timeout_seconds} s per attempt</span>],
    ["Queued", <span className="num">{formatTime(task.queued_at)}</span>],
    ["Started", <span className="num">{formatTime(task.started_at)}</span>],
    ["Completed", <span className="num">{formatTime(task.completed_at)}</span>],
    ["Duration", <span className="num">{formatDuration(task.duration_ms)}</span>],
    ["Last heartbeat", <span className="num">{formatTime(task.heartbeat_at)}</span>],
    ["Lease expires", <span className="num">{formatTime(task.lease_expires_at)}</span>],
  ];
  return (
    <div className="fixed inset-0 z-40" role="dialog" aria-modal="true" aria-label={`Task ${task.task_name}`}>
      <button type="button" aria-label="Close task details" className="absolute inset-0 bg-[var(--scrim)]" onClick={onClose} />
      <div ref={ref} tabIndex={-1} className="ff-rise absolute inset-y-0 right-0 flex w-full max-w-[520px] flex-col border-l border-line bg-surface shadow-2 focus:outline-none">
        <div className="flex items-start justify-between gap-3 border-b border-line px-6 py-5">
          <div className="min-w-0">
            <div className="eyebrow">{task.task_type}</div>
            <h2 className="display mt-1 truncate text-[28px]">{task.task_name}</h2>
            <div className="mt-2"><StatusChip status={task.status} /></div>
          </div>
          <button type="button" className="btn btn-sm btn-ghost btn-icon" onClick={onClose} aria-label="Close"><I.x /></button>
        </div>
        <div className="flex-1 space-y-6 overflow-y-auto px-6 py-5">
          {task.error_message && (
            <div data-s="FAILED" className="rounded-lg border px-3.5 py-3 text-[13px]" style={{ borderColor: "color-mix(in oklab, var(--s) 35%, transparent)", background: "color-mix(in oklab, var(--s) 6%, var(--surface))" }}>
              <div className="num text-[11px] text-st-failed">{task.error_type ?? "error"}</div>
              <div className="mt-0.5 text-ink">{task.error_message}</div>
            </div>
          )}
          <dl className="grid grid-cols-[130px_1fr] gap-y-2 text-[13px]">
            {rows.map(([k, v]) => <Fragment key={k}><dt className="text-ink-3">{k}</dt><dd className="text-ink">{v}</dd></Fragment>)}
            <dt className="text-ink-3">Depends on</dt>
            <dd className="text-ink">{upstream.length ? <span className="flex flex-wrap gap-1">{upstream.map((u) => <span key={u} className="num rounded bg-sunken px-1.5 py-0.5 text-[11.5px]">{u}</span>)}</span> : <span className="text-ink-4">no upstream tasks</span>}</dd>
          </dl>
          <div>
            <h3 className="eyebrow mb-2">Attempts ({task.attempts.length})</h3>
            {task.attempts.length === 0 ? <div className="text-[13px] text-ink-4">No attempts yet.</div> : (
              <ol className="space-y-2">
                {task.attempts.map((a) => (
                  <li key={a.attempt_number} className="rounded-lg border border-line px-3 py-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="num text-[12px] text-ink">#{a.attempt_number} · {a.worker_id}</span>
                      <StatusChip status={a.status} />
                    </div>
                    <div className="num mt-1 text-[11.5px] text-ink-3">{formatTime(a.started_at)} → {formatTime(a.completed_at)} · {formatDuration(a.duration_ms)}</div>
                    {a.error_message && <div className="mt-1 text-[12px] text-st-failed">{a.error_type ? `${a.error_type}: ` : ""}{a.error_message}</div>}
                  </li>
                ))}
              </ol>
            )}
          </div>
          <div>
            <h3 className="eyebrow mb-2">Result</h3>
            <pre className="num max-h-80 overflow-auto rounded-lg border border-line bg-sunken/60 p-3 text-[11.5px] leading-relaxed text-ink-2">
              {task.result ? JSON.stringify(task.result, null, 2) : "—"}
            </pre>
          </div>
        </div>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ logs: incremental fetch + virtualised console */

const LEVELS = ["", "INFO", "WARNING", "ERROR", "DEBUG"] as const;
type Level = (typeof LEVELS)[number];
const LOG_PAGE = 500;

function LogConsole({ executionId, live, tasks, onOpen }: { executionId: string; live: boolean; tasks: Map<string, TaskExecution>; onOpen: (id: string) => void }) {
  const [level, setLevel] = useState<Level>("");
  const [logs, setLogs] = useState<ExecutionLog[]>([]);
  const [total, setTotal] = useState<number | null>(null);
  const [error, setError] = useState<unknown>();
  const [follow, setFollow] = useState(true);
  const [query, setQuery] = useState("");
  const q = useDebounced(query.trim().toLowerCase(), 150);
  const loaded = useRef(0);
  const busy = useRef(false);
  const gen = useRef(0);

  // logs are append-only and ordered by (created_at, id): fetch only rows after the ones we have
  const pull = useCallback(async (reset: boolean) => {
    if (reset) { loaded.current = 0; gen.current += 1; busy.current = false; }
    if (busy.current) return;
    busy.current = true;
    const mine = gen.current;
    try {
      let more = true;
      while (more) {
        const page = await api.getExecutionLogs(executionId, { level, limit: LOG_PAGE, offset: loaded.current });
        if (mine !== gen.current) return; // level changed meanwhile
        loaded.current += page.items.length;
        setTotal(page.total);
        if (page.items.length) setLogs((prev) => (reset && loaded.current === page.items.length ? page.items : [...prev, ...page.items]));
        else if (reset) setLogs([]);
        reset = false;
        more = page.items.length === LOG_PAGE && loaded.current < 20_000;
      }
      setError(undefined);
    } catch (e) {
      if (mine === gen.current) setError(e);
    } finally {
      if (mine === gen.current) busy.current = false;
    }
  }, [executionId, level]);

  useEffect(() => {
    setLogs([]);
    setTotal(null);
    void pull(true);
    if (!live) return;
    const t = setInterval(() => { if (document.visibilityState !== "hidden") void pull(false); }, 2000);
    return () => clearInterval(t);
  }, [pull, live]);

  const rows = useMemo(() => (q ? logs.filter((l) => `${l.message} ${l.event} ${l.task_name ?? ""} ${l.worker_id ?? ""}`.toLowerCase().includes(q)) : logs), [logs, q]);

  return (
    <section className="panel overflow-hidden">
      <div className="flex flex-col gap-3 border-b border-line p-3 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
          <div className="relative sm:w-72">
            <span className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-ink-3"><I.search /></span>
            <input data-search className="input pl-9" placeholder="Search messages, events, workers" aria-label="Search logs" value={query} onChange={(e) => setQuery(e.target.value)} />
          </div>
          <Segmented<Level> label="Log level" size="sm" value={level} onChange={setLevel}
            options={LEVELS.map((l) => ({ value: l, label: l ? l.charAt(0) + l.slice(1).toLowerCase() : "All levels" }))} />
        </div>
        <div className="flex items-center gap-3 text-xs text-ink-3">
          <span className="num">{total === null ? "loading…" : `${rows.length.toLocaleString()} of ${total.toLocaleString()} lines`}</span>
          {live && (
            <label className="flex cursor-pointer items-center gap-1.5">
              <input type="checkbox" checked={follow} onChange={(e) => setFollow(e.target.checked)} className="accent-[var(--ember)]" /> Follow
            </label>
          )}
        </div>
      </div>
      <ErrorBanner error={error} />
      {total === 0 ? <div className="p-8 text-center text-[13px] text-ink-3">No log lines{level ? ` at ${level.toLowerCase()} level` : ""} yet.</div> : (
        <VirtualList items={rows} rowHeight={28} height={520} follow={follow && live} getKey={(l) => l.id} ariaLabel="Execution log" className="num text-[12px]"
          renderRow={(l) => (
            <div className="flex h-full items-center gap-3 border-b border-line/60 px-4 hover:bg-sunken/50" title={l.message}>
              <span className="w-[92px] shrink-0 whitespace-nowrap text-ink-4">{formatClock(l.created_at)}</span>
              <span className="w-[54px] shrink-0" data-s={l.level === "ERROR" ? "FAILED" : l.level === "WARNING" ? "RETRYING" : "PENDING"} style={{ color: "var(--s)" }}>{l.level}</span>
              <span className="hidden w-[150px] shrink-0 truncate text-ink-3 md:block">{l.event}</span>
              {l.task_execution_id && tasks.has(l.task_execution_id) ? (
                <button type="button" className="hidden w-[130px] shrink-0 truncate text-left text-ink-2 hover:text-ember sm:block" onClick={() => onOpen(l.task_execution_id!)}>{l.task_name}</button>
              ) : <span className="hidden w-[130px] shrink-0 truncate text-ink-4 sm:block">{l.task_name ?? "execution"}</span>}
              <span className="min-w-0 flex-1 truncate text-ink">{l.message}</span>
            </div>
          )} />
      )}
    </section>
  );
}
