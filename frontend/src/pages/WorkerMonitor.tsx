import { useMemo, useState } from "react";
import { EmptyState, ErrorBanner, Figure, Page, PageHeader, Segmented, Skeleton, StatusChip, StatusGlyph } from "../components/ui";
import { usePolling } from "../hooks/usePolling";
import { formatDateTime, relativeTime } from "../lib/format";
import { api, SNAPSHOT } from "../services/api";
import type { WorkerInfo } from "../types/api";

type View = "floor" | "table";
type Scope = "live" | "all";

/** Heartbeat freshness: share of the offline threshold still remaining. */
function freshness(w: WorkerInfo) {
  const limit = w.offline_after_seconds ?? 20;
  return { limit, left: Math.max(0, 1 - w.seconds_since_heartbeat / limit) };
}

export function WorkerMonitorPage() {
  const { data, error, loading } = usePolling(() => api.listWorkers(), 2000, []);
  const [view, setView] = useState<View>("floor");
  const [scope, setScope] = useState<Scope>("live");
  const all = useMemo(() => data ?? [], [data]);
  const workers = scope === "live" ? all.filter((w) => w.status !== "STOPPED") : all;
  const online = workers.filter((w) => w.healthy);
  const busy = online.filter((w) => w.active_tasks > 0).length;
  const maxAttempts = Math.max(1, ...workers.map((w) => w.attempts_total));
  const totals = {
    completed: workers.reduce((n, w) => n + w.completed_tasks, 0),
    failed: workers.reduce((n, w) => n + w.failed_tasks, 0),
  };
  const utilisation = online.length ? Math.round((busy / online.length) * 100) : 0;

  return (
    <Page wide>
      <PageHeader eyebrow="Distributed execution" title="Workers"
        subtitle={`Independent Celery processes with one execution slot each. Health is derived from heartbeats; ${SNAPSHOT ? "shown as recorded, with one worker killed on purpose" : "refreshed every 2 s"}.`}
        actions={<>
          <Segmented<Scope> label="Which workers" size="sm" value={scope} onChange={setScope}
            options={[{ value: "live", label: "Running" }, { value: "all", label: "Include stopped", count: all.length }]} />
          <Segmented<View> label="View" size="sm" value={view} onChange={setView} options={[{ value: "floor", label: "Floor" }, { value: "table", label: "Table" }]} />
        </>} />
      <ErrorBanner error={error} title="Showing the last worker state received" />

      <section className="panel mb-5 grid grid-cols-2 gap-x-6 gap-y-4 p-5 md:grid-cols-[1.4fr_1fr_1fr_1fr]" aria-label="Fleet summary">
        <div className="col-span-2 md:col-span-1">
          <div className="eyebrow">Utilisation now</div>
          <div className="mt-1 flex items-baseline gap-1.5">
            <span className="display text-[44px] leading-none">{utilisation}</span><span className="display text-[22px] text-ink-3">%</span>
            <span className="ml-2 text-[13px] text-ink-3"><span className="num text-ink-2">{busy}</span> of <span className="num text-ink-2">{online.length}</span> online workers busy</span>
          </div>
          <div className="segbar mt-3" role="img" aria-label={`${busy} busy, ${online.length - busy} idle`}>
            {online.map((w) => <span key={w.id} data-s={w.active_tasks > 0 ? "RUNNING" : "PENDING"} style={{ flex: 1, background: "var(--s)", opacity: w.active_tasks > 0 ? 1 : 0.35 }} />)}
          </div>
        </div>
        <Figure label="Online" value={online.length} note={`${workers.length - online.length} offline or stopped`} />
        <Figure label="Tasks completed" value={totals.completed.toLocaleString()} note="lifetime, these workers" />
        <Figure label="Attempts failed" value={totals.failed.toLocaleString()} note="retried or dead-lettered" tone={totals.failed ? "FAILED" : undefined} />
      </section>

      {loading && !data ? (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">{Array.from({ length: 8 }, (_, i) => <Skeleton key={i} className="h-[178px] rounded-xl" />)}</div>
      ) : workers.length === 0 ? (
        <EmptyState art="workers" title={all.length ? "No running workers" : "No workers have registered"}>
          Start ten independent workers with <code className="num text-ink-2">scripts/stack.sh start 10</code> or <code className="num text-ink-2">docker compose up</code>. They appear here on their first heartbeat.
        </EmptyState>
      ) : view === "floor" ? (
        <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4" aria-label="Workers">
          {workers.map((w) => <WorkerTile key={w.id} w={w} share={w.attempts_total / maxAttempts} />)}
        </ul>
      ) : (
        <section className="panel overflow-x-auto">
          <table className="table min-w-[900px]">
            <thead><tr><th>Worker</th><th>Host / PID</th><th>Health</th><th>Heartbeat</th><th>Now</th><th>Completed</th><th>Failed</th><th>Attempts</th><th>Started</th></tr></thead>
            <tbody>
              {workers.map((w) => (
                <tr key={w.id}>
                  <td className="num text-[12.5px] font-medium">{w.id}</td>
                  <td className="num text-xs text-ink-3">{w.hostname} · {w.pid}</td>
                  <td><StatusChip status={w.status} /></td>
                  <td className="num text-xs" style={{ color: w.healthy ? undefined : "var(--st-failed)" }}>{w.seconds_since_heartbeat.toFixed(1)} s ago</td>
                  <td>{w.active_tasks > 0 ? <StatusChip status="RUNNING" label={`${w.active_tasks} task`} /> : <span className="text-xs text-ink-4">idle</span>}</td>
                  <td className="num">{w.completed_tasks}</td>
                  <td className="num">{w.failed_tasks}</td>
                  <td className="num">{w.attempts_total}</td>
                  <td className="num text-xs text-ink-3">{formatDateTime(w.started_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
    </Page>
  );
}

function WorkerTile({ w, share }: { w: WorkerInfo; share: number }) {
  const { limit, left } = freshness(w);
  const state = w.status === "STOPPED" ? "STOPPED" : !w.healthy ? "OFFLINE" : w.active_tasks > 0 ? "RUNNING" : "IDLE";
  const beatTone = !w.healthy ? "FAILED" : left < 0.5 ? "RETRYING" : "COMPLETED";
  return (
    <li className="panel relative overflow-hidden p-4" data-s={state === "IDLE" ? "COMPLETED" : state}
      style={state === "RUNNING" ? { borderColor: "color-mix(in oklab, var(--s) 45%, var(--line))" } : undefined}>
      {state === "RUNNING" && <span className="absolute inset-x-0 top-0 h-[2px] overflow-hidden" aria-hidden="true">
        <span className="ff-travel block h-full w-1/3" style={{ background: "var(--s)" }} /></span>}
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="num truncate text-[13.5px] font-medium text-ink" title={w.id}>{w.id}</div>
          <div className="num truncate text-[11px] text-ink-3">{w.hostname} · pid {w.pid} · ×{w.concurrency}</div>
        </div>
        <span className="flex shrink-0 items-center gap-1.5 text-[12px]" style={{ color: "var(--s)" }}>
          <StatusGlyph status={state === "IDLE" ? "COMPLETED" : state} />
          <span className="text-ink-2">{state === "RUNNING" ? `running ${w.active_tasks}` : state.toLowerCase()}</span>
        </span>
      </div>

      <div className="mt-4">
        <div className="flex items-baseline justify-between text-[11px]">
          <span className="eyebrow text-[9.5px]">Heartbeat</span>
          <span className="num text-ink-3" title={`Marked offline after ${limit} s without a heartbeat`}>{w.seconds_since_heartbeat.toFixed(1)} s ago · limit {limit} s</span>
        </div>
        <div className="mt-1 h-1 overflow-hidden rounded-full bg-sunken" role="meter" aria-label="Heartbeat freshness" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(left * 100)}>
          <div data-s={beatTone} className="h-full rounded-full transition-[width] duration-700" style={{ width: `${left * 100}%`, background: "var(--s)" }} />
        </div>
      </div>

      <dl className="mt-4 grid grid-cols-3 gap-2">
        <div><dt className="text-[11px] text-ink-3">Completed</dt><dd className="num text-[17px] text-ink">{w.completed_tasks}</dd></div>
        <div><dt className="text-[11px] text-ink-3">Failed</dt><dd className="num text-[17px]" style={{ color: w.failed_tasks ? "var(--st-failed)" : undefined }}>{w.failed_tasks}</dd></div>
        <div><dt className="text-[11px] text-ink-3">Attempts</dt><dd className="num text-[17px] text-ink">{w.attempts_total}</dd></div>
      </dl>
      <div className="mt-3 flex items-center gap-2" title="Attempts handled, relative to the busiest worker shown">
        <span className="h-1 flex-1 overflow-hidden rounded-full bg-sunken"><span className="block h-full rounded-full bg-ink-4" style={{ width: `${share * 100}%` }} /></span>
        <span className="num text-[10.5px] text-ink-3">share of work</span>
      </div>
      <div className="num mt-2 text-[10.5px] text-ink-4">up since {relativeTime(w.started_at)}</div>
    </li>
  );
}
