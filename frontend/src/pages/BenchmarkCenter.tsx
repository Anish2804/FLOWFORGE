import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { EmptyState, ErrorBanner, Loading, PageHeader, Panel } from "../components/ui";
import { axisProps, CHART, legendProps, tooltipStyle } from "../features/charts/theme";
import { usePolling } from "../hooks/usePolling";
import { formatDateTime } from "../lib/format";
import { api } from "../services/api";
import type { BenchmarkRun, Json } from "../types/api";

type Target = { key: string; label: string; target: string; measured: (r: Json) => string };

const TARGETS: Target[] = [
  { key: "workflow_size", label: "Workflow size", target: "100+ tasks in one workflow",
    measured: (r) => `${r.completed_tasks}/${r.tasks_defined} tasks completed` },
  { key: "workers", label: "Distributed workers", target: "10+ independent workers",
    measured: (r) => `${r.unique_workers_used} workers used · max concurrency ${r.max_observed_concurrency}` },
  { key: "sequential_parallel", label: "Parallel improvement", target: "≥ 30% lower median than sequential",
    measured: (r) => `${r.improvement_percent}% (median ${stat(r, "sequential", "median")?.toFixed(2)} s → ${stat(r, "parallel", "median")?.toFixed(2)} s)` },
  { key: "reliability", label: "Task reliability", target: "≥ 99% eligible tasks succeed",
    measured: (r) => `${r.reliability_percent}% (${r.successful_completions}/${r.eligible_task_executions})` },
  { key: "recovery", label: "Recovery", target: "Interrupted executions recover",
    measured: (r) => `${(r.worker_interruption as Json)?.lost_attempts_recovered ?? "?"} lost attempts recovered` },
];

const num = (v: unknown) => (typeof v === "number" ? v : undefined);
const stat = (r: Json, k: string, f: string) => num((r[k] as Json | undefined)?.[f]);

function PassFail({ ok }: { ok: unknown }) {
  return ok === true ? <span className="font-semibold text-emerald-700">✓ PASS</span>
    : ok === false ? <span className="font-semibold text-red-700">✗ FAIL</span> : <span className="text-slate-400">—</span>;
}

export function BenchmarkCenterPage() {
  const { data, error, loading } = usePolling(() => api.benchmarks(), 10000, []);
  const runs = data ?? [];
  const latest = (kind: string, pred: (r: BenchmarkRun) => boolean = () => true) =>
    runs.find((r) => r.kind === kind && pred(r));
  const seqpar = runs.filter((r) => r.kind === "sequential_parallel").slice(0, 8).reverse().map((r) => ({
    name: `${String(r.results.workload)} · ${formatDateTime(r.created_at)}`,
    sequential: stat(r.results, "sequential", "median"),
    parallel: stat(r.results, "parallel", "median"),
  }));

  return (
    <div className="space-y-5 p-6">
      <PageHeader title="Benchmark center" subtitle="Measured results recorded by backend/benchmarks/*.py. Targets are fixed and shown separately from measurements." />
      <ErrorBanner error={error} />
      {loading && !data ? <Loading /> : runs.length === 0 ? (
        <EmptyState title="No benchmark runs recorded">Run the scripts in backend/benchmarks (see its README).</EmptyState>
      ) : (
        <>
          <div className="card overflow-x-auto">
            <table className="table">
              <thead><tr><th>Metric</th><th>Target (fixed)</th><th>Latest measured result</th><th>Result</th><th>Runs</th><th>Recorded</th></tr></thead>
              <tbody>
                {TARGETS.flatMap((t) => {
                  // the parallel benchmark has two workloads; show the latest run of each
                  if (t.key !== "sequential_parallel") return [{ t, r: latest(t.key), label: t.label }];
                  const workloads = [...new Set(runs.filter((x) => x.kind === t.key).map((x) => String(x.results.workload)))];
                  return workloads.length === 0 ? [{ t, r: undefined, label: t.label }]
                    : workloads.map((w) => ({ t, r: latest(t.key, (x) => x.results.workload === w), label: `${t.label} (${w})` }));
                }).map(({ t, r, label }) => {
                  return (
                    <tr key={label}>
                      <td className="font-medium">{label}</td>
                      <td className="text-slate-600">{t.target}</td>
                      <td>{r ? t.measured(r.results) : <span className="text-slate-400">not measured</span>}</td>
                      <td><PassFail ok={r?.results.target_met} /></td>
                      <td className="tabular-nums">{runs.filter((x) => x.kind === t.key).length}</td>
                      <td className="text-xs text-slate-500">{r ? formatDateTime(r.created_at) : "—"}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {seqpar.length > 0 && (
            <Panel title="Sequential vs parallel — median execution time (measured, seconds)">
              <ResponsiveContainer width="100%" height={240}>
                <BarChart data={seqpar} barGap={2}>
                  <CartesianGrid vertical={false} stroke={CHART.grid} />
                  <XAxis dataKey="name" {...axisProps} interval={0} fontSize={10} />
                  <YAxis {...axisProps} axisLine={false} unit=" s" width={44} />
                  <Tooltip {...tooltipStyle} cursor={{ fill: "#f1f5f9" }} formatter={(v) => `${Number(v).toFixed(3)} s`} />
                  <Legend {...legendProps} />
                  <Bar dataKey="sequential" fill={CHART.series[1]} radius={[4, 4, 0, 0]} />
                  <Bar dataKey="parallel" fill={CHART.series[0]} radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </Panel>
          )}

          <Panel title={`Benchmark history (${runs.length} runs)`}>
            <div className="-m-4 overflow-x-auto">
              <table className="table">
                <thead><tr><th>Recorded</th><th>Benchmark</th><th>Workflow size</th><th>Workers</th><th>Seq. median</th><th>Par. median</th><th>Speed-up</th><th>Reliability</th><th>Result</th><th>Raw file</th></tr></thead>
                <tbody>
                  {runs.map((r) => {
                    const env = (r.environment ?? {}) as Json;
                    const res = r.results;
                    const size = res.workflow_tasks ?? res.total_tasks ?? res.tasks_defined ?? res.eligible_task_executions;
                    return (
                      <tr key={r.id}>
                        <td className="text-xs whitespace-nowrap text-slate-500">{formatDateTime(r.created_at)}</td>
                        <td>{r.name}</td>
                        <td className="tabular-nums">{size !== undefined ? String(size) : "—"}</td>
                        <td className="tabular-nums">{String(res.worker_count ?? res.unique_workers_used ?? env.online_workers ?? "—")}</td>
                        <td className="tabular-nums">{stat(res, "sequential", "median")?.toFixed(3) ?? "—"}</td>
                        <td className="tabular-nums">{stat(res, "parallel", "median")?.toFixed(3) ?? "—"}</td>
                        <td className="tabular-nums">{num(res.improvement_percent) !== undefined ? `${res.improvement_percent}%` : "—"}</td>
                        <td className="tabular-nums">{num(res.reliability_percent) !== undefined ? `${res.reliability_percent}%` : "—"}</td>
                        <td className="whitespace-nowrap"><PassFail ok={res.target_met} /></td>
                        <td className="font-mono text-[11px] text-slate-500">{String(res.raw_file ?? "")}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </Panel>
        </>
      )}
    </div>
  );
}
