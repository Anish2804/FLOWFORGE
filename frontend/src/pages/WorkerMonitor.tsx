import { EmptyState, ErrorBanner, Loading, PageHeader, StatCard, StatusBadge } from "../components/ui";
import { usePolling } from "../hooks/usePolling";
import { formatDateTime } from "../lib/format";
import { api } from "../services/api";

export function WorkerMonitorPage() {
  const { data, error, loading } = usePolling(() => api.listWorkers(), 2000, []);
  const workers = data ?? [];
  const online = workers.filter((w) => w.healthy);
  const busy = online.filter((w) => w.active_tasks > 0).length;
  return (
    <div className="space-y-5 p-6">
      <PageHeader title="Worker monitor" subtitle="Independent Celery worker processes, from their heartbeats (refreshes every 2 s)" />
      <ErrorBanner error={error} />
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <StatCard label="Online workers" value={online.length} hint={`${workers.length} registered`} />
        <StatCard label="Busy now" value={busy} hint={`${online.length ? Math.round((busy / online.length) * 100) : 0}% utilisation`} />
        <StatCard label="Tasks completed" value={workers.reduce((n, w) => n + w.completed_tasks, 0)} />
        <StatCard label="Tasks failed" value={workers.reduce((n, w) => n + w.failed_tasks, 0)} hint="attempts that did not succeed" />
      </div>
      {loading && !data ? <Loading /> : workers.length === 0 ? (
        <EmptyState title="No workers have registered">Start workers with <code>scripts/stack.sh start 10</code> or Docker Compose.</EmptyState>
      ) : (
        <div className="card overflow-x-auto">
          <table className="table">
            <thead><tr><th>Worker</th><th>Host / PID</th><th>Health</th><th>Last heartbeat</th><th>Active</th><th>Completed</th><th>Failed</th><th>Attempts</th><th>Started</th></tr></thead>
            <tbody>
              {workers.map((w) => (
                <tr key={w.id}>
                  <td className="font-mono text-xs font-medium">{w.id}</td>
                  <td className="text-xs text-slate-500">{w.hostname} / {w.pid}</td>
                  <td><StatusBadge status={w.status} /></td>
                  <td className={`text-xs tabular-nums ${w.healthy ? "text-slate-600" : "text-red-600"}`}>{w.seconds_since_heartbeat.toFixed(1)} s ago</td>
                  <td>{w.active_tasks > 0 ? <span className="font-medium text-indigo-700">{w.active_tasks}</span> : <span className="text-slate-400">idle</span>}</td>
                  <td className="tabular-nums">{w.completed_tasks}</td>
                  <td className="tabular-nums">{w.failed_tasks}</td>
                  <td className="tabular-nums">{w.attempts_total}</td>
                  <td className="text-xs text-slate-500">{formatDateTime(w.started_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
