import { Fragment, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { ErrorBanner, Loading, PageHeader, Panel, ProgressBar, StatCard, StatusBadge } from "../components/ui";
import { usePolling } from "../hooks/usePolling";
import { formatDateTime, formatDuration, formatTime, shortId } from "../lib/format";
import { api } from "../services/api";
import type { TaskExecution } from "../types/api";

const ACTIVE = new Set(["QUEUED", "RUNNING"]);

export function ExecutionDetailsPage() {
  const { id } = useParams() as { id: string };
  const ex = usePolling(() => api.getExecution(id), 1000, [id]);
  const active = !ex.data || ACTIVE.has(ex.data.status);
  const tasks = usePolling(() => api.getExecutionTasks(id), 1000, [id, active], active);
  const [level, setLevel] = useState("");
  const logs = usePolling(() => api.getExecutionLogs(id, { level, limit: 1000 }), 2000, [id, level, active], active);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [cancelError, setCancelError] = useState<unknown>();

  if (!ex.data) return <div className="p-6">{ex.error ? <ErrorBanner error={ex.error} /> : <Loading />}</div>;
  const e = ex.data;
  const workers = new Set((tasks.data ?? []).flatMap((t) => t.attempts.map((a) => a.worker_id)));
  const retries = (tasks.data ?? []).reduce((n, t) => n + t.retry_count, 0);

  const cancel = async () => {
    setCancelError(undefined);
    try {
      await api.cancelExecution(id);
      await ex.refresh();
    } catch (err) {
      setCancelError(err);
    }
  };

  return (
    <div className="space-y-5 p-6">
      <PageHeader
        title={`Execution ${shortId(e.id)}`}
        subtitle={<>
          <Link className="text-indigo-700 hover:underline" to={`/workflows/${e.workflow_id}`}>{e.workflow_name}</Link>
          {" "}· v{e.workflow_version} · <span className="font-mono text-xs">{e.id}</span>
        </>}
        actions={<>
          <StatusBadge status={e.status} />
          {ACTIVE.has(e.status) && (
            <button type="button" className="btn btn-danger" onClick={cancel} disabled={e.cancel_requested}>
              {e.cancel_requested ? "Cancelling…" : "Cancel execution"}
            </button>
          )}
        </>}
      />
      <ErrorBanner error={cancelError ?? ex.error} />
      <div>
        <ProgressBar percent={e.progress_percent} status={e.status} />
        <div className="mt-1 flex justify-between text-xs text-slate-500">
          <span>{e.progress_percent}% of {e.total_tasks} tasks finished</span>
          <span>{Object.entries(e.task_status_counts).map(([k, v]) => `${k.toLowerCase()} ${v}`).join(" · ")}</span>
        </div>
      </div>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        <StatCard label="Mode" value={e.execution_mode === "PARALLEL" ? "Parallel" : "Sequential"}
          hint={e.execution_mode === "PARALLEL" ? `limit ${e.concurrency_limit}` : "one task at a time"} />
        <StatCard label="Started" value={formatTime(e.started_at)} hint={formatDateTime(e.started_at)} />
        <StatCard label="Completed" value={formatTime(e.completed_at)} hint={formatDateTime(e.completed_at)} />
        <StatCard label="Duration" value={formatDuration(e.duration_ms)} />
        <StatCard label="Workers used" value={workers.size} />
        <StatCard label="Retries" value={retries} />
      </div>
      {e.error_message && <div className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">{e.error_message}</div>}

      <Panel title={`Tasks (${tasks.data?.length ?? 0})`}>
        <div className="-m-4 overflow-x-auto">
          <table className="table">
            <thead>
              <tr><th>Task</th><th>Status</th><th>Worker</th><th>Attempt</th><th>Started</th><th>Completed</th><th>Duration</th><th>Error</th></tr>
            </thead>
            <tbody>
              {(tasks.data ?? []).map((t) => (
                <Fragment key={t.id}>
                  <tr className="cursor-pointer hover:bg-slate-50" onClick={() => setExpanded(expanded === t.id ? null : t.id)}>
                    <td><div className="font-medium">{t.task_name}</div><div className="text-xs text-slate-500">{t.task_type}</div></td>
                    <td><StatusBadge status={t.status} /></td>
                    <td className="font-mono text-xs">{t.worker_id ?? "—"}</td>
                    <td className="tabular-nums">{t.attempt_number}/{t.max_retries + 1}{t.retry_count > 0 && <span className="ml-1 text-xs text-amber-600">({t.retry_count} retr.)</span>}</td>
                    <td className="text-xs tabular-nums">{formatTime(t.started_at)}</td>
                    <td className="text-xs tabular-nums">{formatTime(t.completed_at)}</td>
                    <td className="tabular-nums">{formatDuration(t.duration_ms)}</td>
                    <td className="max-w-xs truncate text-xs text-red-700" title={t.error_message ?? undefined}>{t.error_message ?? ""}</td>
                  </tr>
                  {expanded === t.id && <TaskDetailRow task={t} />}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      </Panel>

      <Panel title={`Execution log (${logs.data?.total ?? 0})`} actions={
        <select className="input w-32 py-1 text-xs" aria-label="Log level" value={level} onChange={(ev) => setLevel(ev.target.value)}>
          <option value="">All levels</option>
          <option value="INFO">Info</option>
          <option value="WARNING">Warning</option>
          <option value="ERROR">Error</option>
          <option value="DEBUG">Debug</option>
        </select>
      }>
        <div className="-m-4 max-h-96 overflow-auto font-mono text-xs">
          {(logs.data?.items ?? []).map((l) => (
            <div key={l.id} className="flex gap-3 border-b border-slate-100 px-4 py-1">
              <span className="shrink-0 text-slate-400">{formatTime(l.created_at)}</span>
              <span className={`w-14 shrink-0 ${l.level === "ERROR" ? "text-red-600" : l.level === "WARNING" ? "text-amber-600" : "text-slate-500"}`}>{l.level}</span>
              <span className="w-40 shrink-0 truncate text-slate-500">{l.event}</span>
              <span className="text-slate-800">{l.message}</span>
            </div>
          ))}
        </div>
      </Panel>
    </div>
  );
}

function TaskDetailRow({ task }: { task: TaskExecution }) {
  return (
    <tr className="bg-slate-50">
      <td colSpan={8}>
        <div className="grid gap-4 py-1 lg:grid-cols-2">
          <div>
            <div className="label">Attempts</div>
            <table className="w-full text-xs">
              <thead><tr className="text-left text-slate-500"><th className="py-0.5">#</th><th>Worker</th><th>Outcome</th><th>Duration</th><th>Error</th></tr></thead>
              <tbody>
                {task.attempts.map((a) => (
                  <tr key={a.attempt_number}>
                    <td className="py-0.5">{a.attempt_number}</td>
                    <td className="font-mono">{a.worker_id}</td>
                    <td><StatusBadge status={a.status} /></td>
                    <td>{formatDuration(a.duration_ms)}</td>
                    <td className="text-red-700">{a.error_message}</td>
                  </tr>
                ))}
                {task.attempts.length === 0 && <tr><td colSpan={5} className="text-slate-400">No attempts yet</td></tr>}
              </tbody>
            </table>
          </div>
          <div>
            <div className="label">Result</div>
            <pre className="max-h-64 overflow-auto rounded bg-white p-2 text-xs ring-1 ring-slate-200">
              {task.result ? JSON.stringify(task.result, null, 2) : "—"}
            </pre>
          </div>
        </div>
      </td>
    </tr>
  );
}
