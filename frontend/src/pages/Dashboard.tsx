import { Link } from "react-router-dom";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { EmptyState, ErrorBanner, Loading, PageHeader, Panel, ProgressBar, StatCard, StatusBadge } from "../components/ui";
import { axisProps, CHART, legendProps, MODE_COLOR, tooltipStyle } from "../features/charts/theme";
import { usePolling } from "../hooks/usePolling";
import { formatDuration, relativeTime, shortId } from "../lib/format";
import { api } from "../services/api";

const hourLabel = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

export function DashboardPage() {
  const { data: m, error } = usePolling(() => api.metricsSummary(24), 5000, []);
  if (!m) return <div className="p-6">{error ? <ErrorBanner error={error} /> : <Loading />}</div>;

  const finished = m.successful_executions + m.failed_executions + m.cancelled_executions;
  const successRate = finished ? (m.successful_executions / finished) * 100 : null;
  const distribution = [
    { status: "COMPLETED", count: m.successful_executions },
    { status: "FAILED", count: m.failed_executions },
    { status: "CANCELLED", count: m.cancelled_executions },
  ];
  const durations = m.execution_durations.map((d, i) => ({ ...d, i: i + 1, seconds: d.duration_ms / 1000 }));

  return (
    <div className="space-y-5 p-6">
      <PageHeader title="Dashboard" subtitle={`Live from the FlowForge API · updated ${relativeTime(m.generated_at)}`} />
      <ErrorBanner error={error} />
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <StatCard label="Workflows" value={m.total_workflows} />
        <StatCard label="Executions" value={m.total_executions} hint={`${m.running_executions} running now`} />
        <StatCard label="Successful" value={m.successful_executions}
          hint={successRate === null ? "no finished executions" : `${successRate.toFixed(1)}% of finished`} />
        <StatCard label="Failed" value={m.failed_executions} hint={`${m.cancelled_executions} cancelled`} />
        <StatCard label="Running" value={m.running_executions} />
        <StatCard label="Avg execution time" value={formatDuration(m.average_execution_ms === null ? null : Math.round(m.average_execution_ms))}
          hint="completed executions" />
        <StatCard label="Task throughput" value={`${m.tasks_completed_last_minute}/min`} hint="tasks completed in the last minute" />
        <StatCard label="Active workers" value={m.active_workers} hint="recent heartbeat" />
      </div>

      {m.total_executions === 0 ? (
        <EmptyState title="No executions yet">Run a workflow to populate the charts.</EmptyState>
      ) : (
        <div className="grid gap-4 xl:grid-cols-2">
          <Panel title="Executions per hour (last 24 h)">
            <ResponsiveContainer width="100%" height={220}>
              <BarChart data={m.execution_trend} barCategoryGap={2}>
                <CartesianGrid vertical={false} stroke={CHART.grid} />
                <XAxis dataKey="hour" tickFormatter={hourLabel} {...axisProps} minTickGap={24} />
                <YAxis allowDecimals={false} {...axisProps} axisLine={false} width={32} />
                <Tooltip labelFormatter={(v) => hourLabel(String(v))} {...tooltipStyle} cursor={{ fill: "#f1f5f9" }} />
                <Legend {...legendProps} />
                {(["COMPLETED", "FAILED", "CANCELLED"] as const).map((s, idx, all) => (
                  <Bar key={s} dataKey={s} name={s.toLowerCase()} stackId="a" fill={CHART.status[s]} stroke={CHART.surface}
                    strokeWidth={2} radius={idx === all.length - 1 ? [4, 4, 0, 0] : 0} />
                ))}
              </BarChart>
            </ResponsiveContainer>
          </Panel>

          <Panel title="Outcome distribution (all finished executions)">
            <ResponsiveContainer width="100%" height={220}>
              <BarChart data={distribution} layout="vertical" margin={{ left: 10, right: 30 }}>
                <CartesianGrid horizontal={false} stroke={CHART.grid} />
                <XAxis type="number" allowDecimals={false} {...axisProps} />
                <YAxis type="category" dataKey="status" {...axisProps} width={90} />
                <Tooltip {...tooltipStyle} cursor={{ fill: "#f1f5f9" }} />
                <Bar dataKey="count" name="executions" radius={[0, 4, 4, 0]} barSize={22}
                  label={{ position: "right", fill: CHART.ink2, fontSize: 12 }}>
                  {distribution.map((d) => <Cell key={d.status} fill={CHART.status[d.status]} />)}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </Panel>

          <Panel title="Task throughput (tasks completed per minute, last 60 min)">
            <ResponsiveContainer width="100%" height={220}>
              <LineChart data={m.task_throughput}>
                <CartesianGrid vertical={false} stroke={CHART.grid} />
                <XAxis dataKey="minute" tickFormatter={hourLabel} {...axisProps} minTickGap={32} />
                <YAxis allowDecimals={false} {...axisProps} axisLine={false} width={36} />
                <Tooltip labelFormatter={(v) => hourLabel(String(v))} {...tooltipStyle} />
                <Line type="monotone" dataKey="completed" name="tasks completed" stroke={CHART.series[0]} strokeWidth={2}
                  dot={false} activeDot={{ r: 4, stroke: CHART.surface, strokeWidth: 2 }} isAnimationActive={false} />
              </LineChart>
            </ResponsiveContainer>
          </Panel>

          <Panel title="Execution duration (last 50 finished executions)">
            <ResponsiveContainer width="100%" height={220}>
              <BarChart data={durations} barCategoryGap={2}>
                <CartesianGrid vertical={false} stroke={CHART.grid} />
                <XAxis dataKey="i" {...axisProps} tick={false} label={{ value: "older → newer", fill: CHART.ink2, fontSize: 11 }} height={24} />
                <YAxis {...axisProps} axisLine={false} width={40} unit=" s" />
                <Tooltip {...tooltipStyle} cursor={{ fill: "#f1f5f9" }}
                  labelFormatter={(_, p) => { const d = p?.[0]?.payload; return d ? `${shortId(d.id)} · ${d.mode} · ${d.total_tasks} tasks` : ""; }}
                  formatter={(v) => [`${Number(v).toFixed(2)} s`, "duration"]} />
                <Bar dataKey="seconds" radius={[4, 4, 0, 0]}>
                  {durations.map((d) => <Cell key={d.id} fill={MODE_COLOR[d.mode]} />)}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
            <div className="mt-1 flex gap-4 text-xs text-slate-600">
              {Object.entries(MODE_COLOR).map(([mode, c]) => (
                <span key={mode} className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm" style={{ background: c }} />{mode.toLowerCase()}</span>
              ))}
            </div>
          </Panel>
        </div>
      )}

      <Panel title="Recent executions">
        <div className="-m-4 overflow-x-auto">
          <table className="table">
            <thead><tr><th>Execution</th><th>Workflow</th><th>Mode</th><th>Status</th><th className="w-40">Progress</th><th>Duration</th><th>Created</th></tr></thead>
            <tbody>
              {m.recent_executions.map((e) => (
                <tr key={e.id}>
                  <td><Link className="font-mono text-xs text-indigo-700 hover:underline" to={`/executions/${e.id}`}>{shortId(e.id)}</Link></td>
                  <td>{e.workflow_name}</td>
                  <td className="text-xs">{e.execution_mode}</td>
                  <td><StatusBadge status={e.status} /></td>
                  <td><ProgressBar percent={e.progress_percent} status={e.status} /></td>
                  <td className="tabular-nums">{formatDuration(e.duration_ms)}</td>
                  <td className="text-xs text-slate-500">{relativeTime(e.created_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Panel>
    </div>
  );
}
