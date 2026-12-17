import { memo, useMemo } from "react";
import { Link } from "react-router-dom";
import { Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { I } from "../components/icons";
import { useHealth } from "../components/Layout";
import {
  EmptyState, ErrorBanner, Figure, LedgerLegend, Page, PageHeader, Panel, Skeleton, StatusChip, StatusGlyph, StatusLedger,
} from "../components/ui";
import { axisProps, legendProps, modeColor, tooltipProps, useChartTheme } from "../features/charts/theme";
import { usePolling } from "../hooks/usePolling";
import { formatDuration, relativeTime, shortId } from "../lib/format";
import { api, SNAPSHOT } from "../services/api";
import type { MetricsSummary, WorkerInfo } from "../types/api";

const hourLabel = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
const n = (v: number) => v.toLocaleString();

function headline(m: MetricsSummary, online: number): string {
  const w = `${online} worker${online === 1 ? "" : "s"}`;
  if (m.running_executions > 0) return `${m.running_executions} execution${m.running_executions === 1 ? "" : "s"} in flight across ${w}.`;
  if (online === 0) return "No workers are online.";
  return `Quiet — ${w} standing by.`;
}

export function DashboardPage() {
  const summary = usePolling(() => api.metricsSummary(24), 4000, []);
  const busy = (summary.data?.running_executions ?? 0) > 0;
  // poll faster only while something is running: idle dashboards cost the backend almost nothing
  const workers = usePolling(() => api.listWorkers(), busy ? 3000 : 10000, [busy]);
  const m = summary.data;

  if (!m) {
    return (
      <Page>
        {summary.error ? <ErrorBanner error={summary.error} title="The overview could not be loaded" /> : <DashboardSkeleton />}
      </Page>
    );
  }

  const live = (workers.data ?? []).filter((w) => w.status !== "STOPPED");
  const online = live.filter((w) => w.healthy).length;
  const finished = m.successful_executions + m.failed_executions + m.cancelled_executions;
  const successRate = finished ? (m.successful_executions / finished) * 100 : null;

  return (
    <Page>
      <PageHeader
        eyebrow={<>Overview · updated {relativeTime(m.generated_at)}</>}
        title={headline(m, online)}
        subtitle="Totals are all-time; the hourly trend covers the last 24 hours and throughput the last 60 minutes. Every figure is read from PostgreSQL through the API."
        actions={<>
          <Link to="/benchmarks" className="btn"><I.evidence /> Evidence</Link>
          <Link to="/workflows" className="btn btn-primary"><I.workflows /> Workflows</Link>
        </>}
      />
      <ErrorBanner error={summary.error} title="Showing the last overview received" />

      {/* the ledger: one composed strip instead of a wall of identical cards */}
      <section className="panel mb-5 grid grid-cols-2 gap-px overflow-hidden bg-line md:grid-cols-[1.6fr_1fr_1fr_1fr_1fr]" aria-label="Key figures">
        <div className="col-span-2 bg-surface p-5 md:col-span-1">
          <div className="eyebrow">Execution success rate</div>
          <div className="mt-1 flex items-baseline gap-2">
            <span className="display text-[52px] leading-none text-ink">{successRate === null ? "—" : successRate.toFixed(1)}</span>
            {successRate !== null && <span className="display text-[26px] text-ink-3">%</span>}
          </div>
          <div className="mt-3">
            <StatusLedger counts={{ COMPLETED: m.successful_executions, FAILED: m.failed_executions, CANCELLED: m.cancelled_executions }} />
            <div className="mt-1.5 text-xs text-ink-3">
              {finished ? <><span className="num text-ink-2">{n(m.successful_executions)}</span> of <span className="num text-ink-2">{n(finished)}</span> finished executions completed · <span className="num">{m.failed_executions}</span> failed · <span className="num">{m.cancelled_executions}</span> cancelled</> : "No finished executions yet"}
            </div>
          </div>
        </div>
        <div className="bg-surface p-5"><Figure label="Workflows" value={n(m.total_workflows)} note="defined" /></div>
        <div className="bg-surface p-5"><Figure label="Executions" value={n(m.total_executions)} note={`${m.running_executions} running now`} /></div>
        <div className="bg-surface p-5">
          <Figure label="Avg completed run" value={formatDuration(m.average_execution_ms === null ? null : Math.round(m.average_execution_ms))} note="mean wall time" />
        </div>
        <div className="bg-surface p-5"><Figure label="Throughput" value={<>{m.tasks_completed_last_minute}<span className="text-[14px] text-ink-3">/min</span></>} note="tasks completed, last minute" /></div>
      </section>

      {m.total_executions === 0 ? (
        <EmptyState title="Nothing has run yet"
          action={<Link className="btn btn-ember" to="/workflows"><I.play /> Open a workflow and execute it</Link>}>
          Execution trends, throughput and recent activity appear here as soon as the first workflow runs.
        </EmptyState>
      ) : (
        <div className="grid gap-5 lg:grid-cols-3">
          <TrendPanel m={m} />
          <WorkerFloor workers={live} loading={!workers.data} />
          <ThroughputPanel m={m} />
          <RecentActivity m={m} />
          <DurationPanel m={m} />
          <HealthPanel activeWorkers={m.active_workers} />
        </div>
      )}
    </Page>
  );
}

function DashboardSkeleton() {
  return (
    <div aria-busy="true" aria-label="Loading overview">
      <Skeleton className="mb-2 h-3 w-40" />
      <Skeleton className="mb-8 h-10 w-[min(560px,90%)]" />
      <Skeleton className="mb-5 h-[132px] w-full rounded-xl" />
      <div className="grid gap-5 lg:grid-cols-3">
        <Skeleton className="h-[290px] rounded-xl lg:col-span-2" />
        <Skeleton className="h-[290px] rounded-xl" />
      </div>
    </div>
  );
}

const TrendPanel = memo(function TrendPanel({ m }: { m: MetricsSummary }) {
  const t = useChartTheme();
  return (
    <Panel className="lg:col-span-2" eyebrow="Last 24 hours" title="Executions per hour, by outcome">
      <ResponsiveContainer width="100%" height={230}>
        <BarChart data={m.execution_trend} barCategoryGap={3} margin={{ top: 8, right: 4, left: -8, bottom: 0 }}>
          <CartesianGrid vertical={false} stroke={t.grid} />
          <XAxis dataKey="hour" tickFormatter={hourLabel} {...axisProps(t)} minTickGap={28} />
          <YAxis allowDecimals={false} {...axisProps(t)} axisLine={false} width={36} />
          <Tooltip labelFormatter={(v) => hourLabel(String(v))} {...tooltipProps(t)} />
          <Legend {...legendProps(t)} />
          {(["COMPLETED", "FAILED", "CANCELLED"] as const).map((s, idx, all) => (
            <Bar key={s} dataKey={s} name={s.toLowerCase()} stackId="a" fill={t.status[s]} stroke={t.surface} strokeWidth={2}
              radius={idx === all.length - 1 ? [4, 4, 0, 0] : 0} isAnimationActive={false} />
          ))}
        </BarChart>
      </ResponsiveContainer>
    </Panel>
  );
});

function WorkerFloor({ workers, loading }: { workers: WorkerInfo[]; loading: boolean }) {
  const busy = workers.filter((w) => w.healthy && w.active_tasks > 0).length;
  const idle = workers.filter((w) => w.healthy && w.active_tasks === 0).length;
  const down = workers.filter((w) => !w.healthy).length;
  return (
    <Panel eyebrow="Distributed execution" title="Worker floor"
      actions={<Link to="/workers" className="btn btn-sm btn-ghost">Details <I.arrowRight size={13} /></Link>}>
      {loading ? <Skeleton className="h-24" /> : workers.length === 0 ? (
        <div className="py-6 text-center text-[13px] text-ink-3">No workers registered. Start them with <code className="num">scripts/stack.sh start 10</code>.</div>
      ) : (
        <>
          <ul className="grid grid-cols-[repeat(auto-fill,minmax(30px,1fr))] gap-1.5" aria-label="Workers">
            {workers.map((w) => {
              const s = !w.healthy ? "OFFLINE" : w.active_tasks > 0 ? "RUNNING" : "IDLE";
              return (
                <li key={w.id} title={`${w.id} — ${s === "IDLE" ? "idle" : s.toLowerCase()} · heartbeat ${w.seconds_since_heartbeat.toFixed(1)} s ago`}
                  aria-label={`${w.id}: ${s.toLowerCase()}`} data-s={s === "IDLE" ? "COMPLETED" : s}
                  className="relative aspect-square rounded-md"
                  style={s === "RUNNING" ? { background: "var(--s)" }
                    : s === "IDLE" ? { boxShadow: "inset 0 0 0 1.5px color-mix(in oklab, var(--s) 70%, transparent)" }
                    : { boxShadow: "inset 0 0 0 1.5px var(--s)", backgroundImage: "repeating-linear-gradient(135deg, transparent 0 4px, color-mix(in oklab, var(--s) 30%, transparent) 4px 5px)" }}>
                  {s === "RUNNING" && <span className="ff-pulse absolute inset-[30%] rounded-full bg-surface/80" />}
                </li>
              );
            })}
          </ul>
          <dl className="mt-4 grid grid-cols-3 gap-2 border-t border-line pt-3">
            {([["Busy", busy, "RUNNING"], ["Idle", idle, "COMPLETED"], ["Offline", down, "FAILED"]] as const).map(([k, v, s]) => (
              <div key={k}>
                <dt className="flex items-center gap-1.5 text-xs text-ink-3" data-s={s}><span style={{ color: "var(--s)" }}><StatusGlyph status={s} size={10} /></span>{k}</dt>
                <dd className="num text-[18px] text-ink">{v}</dd>
              </div>
            ))}
          </dl>
        </>
      )}
    </Panel>
  );
}

const ThroughputPanel = memo(function ThroughputPanel({ m }: { m: MetricsSummary }) {
  const t = useChartTheme();
  const peak = Math.max(0, ...m.task_throughput.map((p) => p.completed));
  return (
    <Panel className="lg:col-span-2" eyebrow="Last 60 minutes" title="Task throughput"
      actions={<span className="num text-xs text-ink-3">peak {peak}/min</span>}>
      <ResponsiveContainer width="100%" height={170}>
        <AreaChart data={m.task_throughput} margin={{ top: 8, right: 4, left: -8, bottom: 0 }}>
          <defs>
            <linearGradient id="tp" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor={t.parallel} stopOpacity={0.22} />
              <stop offset="1" stopColor={t.parallel} stopOpacity={0} />
            </linearGradient>
          </defs>
          <CartesianGrid vertical={false} stroke={t.grid} />
          <XAxis dataKey="minute" tickFormatter={hourLabel} {...axisProps(t)} minTickGap={36} />
          <YAxis allowDecimals={false} {...axisProps(t)} axisLine={false} width={36} />
          <Tooltip labelFormatter={(v) => hourLabel(String(v))} {...tooltipProps(t)} cursor={{ stroke: t.axis }} />
          <Area type="monotone" dataKey="completed" name="tasks completed" stroke={t.parallel} strokeWidth={2} fill="url(#tp)"
            dot={false} activeDot={{ r: 4, stroke: t.surface, strokeWidth: 2 }} isAnimationActive={false} />
        </AreaChart>
      </ResponsiveContainer>
      <div className="mt-4 border-t border-line pt-4">
        <div className="mb-2 flex items-baseline justify-between">
          <span className="eyebrow">Task states · all executions</span>
          <span className="num text-xs text-ink-3">{n(Object.values(m.tasks_by_status).reduce<number>((a, b) => a + (b ?? 0), 0))} tasks</span>
        </div>
        <StatusLedger counts={m.tasks_by_status} height={8} />
        <div className="mt-2.5"><LedgerLegend counts={m.tasks_by_status} /></div>
      </div>
    </Panel>
  );
});

function RecentActivity({ m }: { m: MetricsSummary }) {
  return (
    <Panel eyebrow="Latest 10" title="Recent activity" bodyClass="px-5 pt-3 pb-4"
      actions={<Link to="/executions" className="btn btn-sm btn-ghost">All <I.arrowRight size={13} /></Link>}>
      <ol className="relative">
        {m.recent_executions.map((e, i) => (
          <li key={e.id} className="relative flex gap-3 pb-3.5 last:pb-0">
            {i < m.recent_executions.length - 1 && <span className="absolute top-4 bottom-0 left-[5.5px] w-px bg-line" aria-hidden="true" />}
            <span className="relative mt-[3px] shrink-0 bg-surface" data-s={e.status} style={{ color: "var(--s)" }}><StatusGlyph status={e.status} /></span>
            <div className="min-w-0 flex-1">
              <div className="flex items-baseline justify-between gap-2">
                <Link to={`/executions/${e.id}`} className="truncate text-[13px] font-medium text-ink hover:underline">{e.workflow_name ?? "Workflow"}</Link>
                <span className="num shrink-0 text-[11px] text-ink-3">{relativeTime(e.created_at)}</span>
              </div>
              <div className="num mt-0.5 flex flex-wrap gap-x-2 text-[11px] text-ink-3">
                <span>{shortId(e.id)}</span><span>{e.execution_mode.toLowerCase()}</span><span>{e.total_tasks} tasks</span>
                <span>{e.status === "RUNNING" || e.status === "QUEUED" ? `${e.progress_percent}%` : formatDuration(e.duration_ms)}</span>
              </div>
            </div>
          </li>
        ))}
      </ol>
    </Panel>
  );
}

const DurationPanel = memo(function DurationPanel({ m }: { m: MetricsSummary }) {
  const t = useChartTheme();
  const data = useMemo(() => m.execution_durations.map((d, i) => ({ ...d, i: i + 1, seconds: d.duration_ms / 1000 })), [m.execution_durations]);
  return (
    <Panel className="lg:col-span-2" eyebrow="Last 50 finished" title="Execution wall time by mode">
      <ResponsiveContainer width="100%" height={200}>
        <BarChart data={data} barCategoryGap={2} margin={{ top: 8, right: 4, left: -8, bottom: 0 }}>
          <CartesianGrid vertical={false} stroke={t.grid} />
          <XAxis dataKey="i" {...axisProps(t)} tick={false} height={8} />
          <YAxis {...axisProps(t)} axisLine={false} width={44} unit=" s" />
          <Tooltip {...tooltipProps(t)}
            labelFormatter={(_, p) => { const d = p?.[0]?.payload; return d ? `${shortId(d.id)} · ${d.mode.toLowerCase()} · ${d.total_tasks} tasks` : ""; }}
            formatter={(v) => [`${Number(v).toFixed(2)} s`, "wall time"]} />
          <Bar dataKey="seconds" radius={[4, 4, 0, 0]} isAnimationActive={false}>
            {data.map((d) => <Cell key={d.id} fill={modeColor(t, d.mode)} />)}
          </Bar>
        </BarChart>
      </ResponsiveContainer>
      <div className="mt-1 flex items-center justify-between text-xs text-ink-2">
        <div className="flex gap-4">
          {(["PARALLEL", "SEQUENTIAL"] as const).map((mode) => (
            <span key={mode} className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm" style={{ background: modeColor(t, mode) }} />{mode.toLowerCase()}</span>
          ))}
        </div>
        <span className="num text-ink-3">older → newer</span>
      </div>
    </Panel>
  );
});

function HealthPanel({ activeWorkers }: { activeWorkers: number }) {
  const { health, error } = useHealth();
  const rows: Array<[string, string, string]> = [
    ["API", error ? "unavailable" : "ok", error ? "unreachable" : "responding"],
    ["PostgreSQL", health?.checks.database ?? "unavailable", "source of truth"],
    ["Redis", health?.checks.redis ?? "unavailable", "message broker"],
    ["Workers", activeWorkers > 0 ? "ok" : "unavailable", `${activeWorkers} with a recent heartbeat`],
  ];
  return (
    <Panel eyebrow={SNAPSHOT ? "At recording time" : "Checked every 15 s"} title="System health">
      <ul className="divide-y divide-line">
        {rows.map(([name, s, note]) => (
          <li key={name} className="flex items-center justify-between py-2.5 first:pt-0 last:pb-0">
            <div>
              <div className="text-[13px] font-medium text-ink">{name}</div>
              <div className="text-xs text-ink-3">{note}</div>
            </div>
            <StatusChip status={s} />
          </li>
        ))}
      </ul>
    </Panel>
  );
}
