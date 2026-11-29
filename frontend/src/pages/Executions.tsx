import { useState } from "react";
import { Link } from "react-router-dom";
import { I } from "../components/icons";
import { EmptyState, ErrorBanner, Page, PageHeader, Segmented, SkeletonRows, StatusChip, StatusLedger } from "../components/ui";
import { usePolling } from "../hooks/usePolling";
import { formatDateTime, formatDuration, relativeTime, shortId } from "../lib/format";
import { api } from "../services/api";

const PAGE = 25;
const STATUSES = ["", "RUNNING", "QUEUED", "COMPLETED", "FAILED", "CANCELLED"] as const;
type Filter = (typeof STATUSES)[number];

export function ExecutionsPage() {
  const [status, setStatus] = useState<Filter>("");
  const [offset, setOffset] = useState(0);
  const [fast, setFast] = useState(true);
  // poll quickly only while something on this page is still moving
  const { data, error, loading } = usePolling(async () => {
    const page = await api.listExecutions({ status, limit: PAGE, offset });
    setFast(page.items.some((e) => e.status === "RUNNING" || e.status === "QUEUED"));
    return page;
  }, fast ? 2000 : 10000, [status, offset, fast]);

  return (
    <Page>
      <PageHeader eyebrow="History" title="Executions"
        subtitle={data ? `${data.total.toLocaleString()} recorded run${data.total === 1 ? "" : "s"}. Progress bars are task-state ledgers read from PostgreSQL.` : undefined}
        actions={<Segmented<Filter> label="Filter by status" size="sm" value={status} onChange={(v) => { setStatus(v); setOffset(0); }}
          options={STATUSES.map((s) => ({ value: s, label: s ? s.charAt(0) + s.slice(1).toLowerCase() : "All" }))} />} />
      <ErrorBanner error={error} />
      <section className="panel overflow-hidden">
        {loading && !data ? <SkeletonRows rows={8} cols={6} /> : data && data.items.length === 0 ? (
          <div className="p-5">
            <EmptyState title={status ? `No ${status.toLowerCase()} executions` : "No executions yet"}
              action={<Link to="/workflows" className="btn btn-ember"><I.play /> Execute a workflow</Link>}>
              Every run is persisted with its task states, attempts and logs, and appears here.
            </EmptyState>
          </div>
        ) : data && (
          <>
            <div className="overflow-x-auto">
              <table className="table min-w-[860px]">
                <thead><tr><th>Execution</th><th>Workflow</th><th>Mode</th><th>Status</th><th className="w-56">Task ledger</th><th>Duration</th><th>Created</th></tr></thead>
                <tbody>
                  {data.items.map((e) => (
                    <tr key={e.id}>
                      <td><Link className="num text-[12.5px] text-ink hover:text-ember" to={`/executions/${e.id}`}>{shortId(e.id)}</Link></td>
                      <td className="max-w-[240px] truncate"><Link className="text-ink hover:underline" to={`/workflows/${e.workflow_id}`}>{e.workflow_name}</Link>
                        <span className="num ml-1.5 text-[11px] text-ink-4">v{e.workflow_version}</span></td>
                      <td className="num text-xs text-ink-2">{e.execution_mode === "PARALLEL" ? `parallel ·${e.concurrency_limit}` : "sequential"}</td>
                      <td><StatusChip status={e.status} /></td>
                      <td>
                        <StatusLedger counts={e.task_status_counts} total={e.total_tasks} />
                        <div className="num mt-1 text-[11px] text-ink-3">{e.progress_percent}% of {e.total_tasks}</div>
                      </td>
                      <td className="num text-[12.5px]">{formatDuration(e.duration_ms)}</td>
                      <td className="text-xs whitespace-nowrap text-ink-3" title={formatDateTime(e.created_at)}>{relativeTime(e.created_at)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="flex items-center justify-between border-t border-line px-4 py-2.5 text-xs text-ink-3">
              <span className="num">{offset + 1}–{Math.min(offset + PAGE, data.total)} of {data.total}</span>
              <div className="flex gap-1">
                <button type="button" className="btn btn-sm" disabled={offset === 0} onClick={() => setOffset(offset - PAGE)}>Previous</button>
                <button type="button" className="btn btn-sm" disabled={offset + PAGE >= data.total} onClick={() => setOffset(offset + PAGE)}>Next</button>
              </div>
            </div>
          </>
        )}
      </section>
    </Page>
  );
}
