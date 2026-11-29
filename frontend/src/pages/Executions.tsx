import { useState } from "react";
import { Link } from "react-router-dom";
import { EmptyState, ErrorBanner, Loading, PageHeader, ProgressBar, StatusBadge } from "../components/ui";
import { usePolling } from "../hooks/usePolling";
import { formatDateTime, formatDuration, shortId } from "../lib/format";
import { api } from "../services/api";

const PAGE = 25;

export function ExecutionsPage() {
  const [status, setStatus] = useState("");
  const [offset, setOffset] = useState(0);
  const { data, error, loading } = usePolling(() => api.listExecutions({ status, limit: PAGE, offset }), 3000, [status, offset]);
  return (
    <div className="p-6">
      <PageHeader title="Executions" subtitle={data ? `${data.total} total` : undefined} actions={
        <select className="input w-44" aria-label="Filter by status" value={status}
          onChange={(e) => { setStatus(e.target.value); setOffset(0); }}>
          <option value="">All statuses</option>
          {["QUEUED", "RUNNING", "COMPLETED", "FAILED", "CANCELLED"].map((s) => <option key={s}>{s}</option>)}
        </select>
      } />
      <ErrorBanner error={error} />
      {loading && !data ? <Loading /> : data && data.items.length === 0 ? (
        <EmptyState title="No executions yet">Open a workflow and press Execute.</EmptyState>
      ) : data && (
        <div className="card overflow-x-auto">
          <table className="table">
            <thead><tr><th>Execution</th><th>Workflow</th><th>Mode</th><th>Status</th><th className="w-48">Progress</th><th>Tasks</th><th>Created</th><th>Duration</th></tr></thead>
            <tbody>
              {data.items.map((e) => (
                <tr key={e.id} className="hover:bg-slate-50">
                  <td><Link className="font-mono text-xs text-indigo-700 hover:underline" to={`/executions/${e.id}`}>{shortId(e.id)}</Link></td>
                  <td><Link className="hover:underline" to={`/workflows/${e.workflow_id}`}>{e.workflow_name}</Link></td>
                  <td className="text-xs">{e.execution_mode}</td>
                  <td><StatusBadge status={e.status} /></td>
                  <td><ProgressBar percent={e.progress_percent} status={e.status} /></td>
                  <td className="tabular-nums">{e.total_tasks}</td>
                  <td className="text-xs whitespace-nowrap text-slate-500">{formatDateTime(e.created_at)}</td>
                  <td className="tabular-nums">{formatDuration(e.duration_ms)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="flex justify-end gap-1 px-3 py-2">
            <button type="button" className="btn btn-sm" disabled={offset === 0} onClick={() => setOffset(offset - PAGE)}>Previous</button>
            <button type="button" className="btn btn-sm" disabled={offset + PAGE >= data.total} onClick={() => setOffset(offset + PAGE)}>Next</button>
          </div>
        </div>
      )}
    </div>
  );
}
