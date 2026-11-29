import { useMemo, useState, type ReactNode } from "react";
import { I } from "../components/icons";
import { EmptyState, ErrorBanner, Page, PageHeader, Segmented, Skeleton, StatusChip, StatusGlyph } from "../components/ui";
import { usePolling } from "../hooks/usePolling";
import { formatDateTime } from "../lib/format";
import { api } from "../services/api";
import type { BenchmarkRun, CoverageReport, Json } from "../types/api";

/*
 * The five FlowForge targets are fixed here exactly as specified. Measured values come only from
 * recorded benchmark runs (benchmark_runs, written by backend/benchmarks/*.py) and the coverage.py
 * report. The verdict is re-computed from the raw measurement and checked against the verdict the
 * benchmark recorded; a mismatch is shown, never hidden.
 */
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const stat = (r: Json, k: string, f: string) => num((r[k] as Json | undefined)?.[f]);

interface Measurement {
  value: number;
  display: string;
  detail: ReactNode;
  recorded?: boolean;
  run?: BenchmarkRun;
  when?: string;
  evidence: string;
}

interface Target {
  n: string;
  key: string;
  title: string;
  definition: string;
  required: string;
  threshold: number;
  unit: string;
  domain: (v: number) => [number, number];
}

const TARGETS: Target[] = [
  { n: "01", key: "workflow_size", title: "Workflow size", required: "≥ 100 tasks", threshold: 100, unit: "tasks",
    definition: "Tasks of a single workflow that executed to completion with persisted results; DAG validated, history identical after an API restart.",
    domain: (v) => [0, Math.max(150, v * 1.15)] },
  { n: "02", key: "workers", title: "Independent workers", required: "≥ 10 workers", threshold: 10, unit: "workers",
    definition: "Distinct worker processes that each executed tasks of one run (Celery prefork, concurrency 1 per process).",
    domain: (v) => [0, Math.max(14, v + 3)] },
  { n: "03", key: "sequential_parallel", title: "Parallel speed-up", required: "≥ 30% lower median", threshold: 30, unit: "%",
    definition: "1 − median(parallel) / median(sequential) wall time for the same workflow, 10 runs per mode.",
    domain: () => [0, 100] },
  { n: "04", key: "reliability", title: "Task reliability", required: "≥ 99% succeed", threshold: 99, unit: "%",
    definition: "Eligible task executions that completed, with injected transient errors, timeouts, worker crashes, SIGKILLed workers and duplicate messages.",
    domain: (v) => [Math.min(95, Math.floor(v) - 1), 100] },
  { n: "05", key: "coverage", title: "Backend test coverage", required: "≥ 80% covered", threshold: 80, unit: "%",
    definition: "Line + branch coverage of backend/app from pytest-cov over the unit, integration, reliability and end-to-end suites.",
    domain: () => [0, 100] },
];

function measureRun(key: string, r: BenchmarkRun): Measurement | undefined {
  const x = r.results;
  const base = { run: r, recorded: typeof x.target_met === "boolean" ? (x.target_met as boolean) : undefined, when: r.created_at, evidence: String(x.raw_file ?? "benchmark_runs") };
  if (key === "workflow_size") {
    const v = num(x.completed_tasks);
    return v === undefined ? undefined : { ...base, value: v, display: `${v}`,
      detail: <>{v}/{String(x.tasks_defined)} tasks completed · {String(x.dependencies_persisted ?? x.dependencies_defined)} dependencies · {String(x.dag_levels)} levels · restart-safe: {x.history_identical_after_restart ? "yes" : "no"}</> };
  }
  if (key === "workers") {
    const v = num(x.unique_workers_used);
    return v === undefined ? undefined : { ...base, value: v, display: `${v}`,
      detail: <>{String(x.total_tasks)} tasks · peak concurrency {String(x.max_observed_concurrency)} · {String(x.online_workers)} online</> };
  }
  if (key === "sequential_parallel") {
    const v = num(x.improvement_percent);
    const s = stat(x, "sequential", "median");
    const p = stat(x, "parallel", "median");
    return v === undefined ? undefined : { ...base, value: v, display: v.toFixed(2),
      detail: <>{String(x.workload).toUpperCase()}-bound · median {s?.toFixed(3)} s → {p?.toFixed(3)} s · {String(x.speedup_x)}× · {String(x.workflow_tasks)} tasks, {String(x.worker_count)} workers</> };
  }
  if (key === "reliability") {
    const v = num(x.reliability_percent);
    return v === undefined ? undefined : { ...base, value: v, display: v.toFixed(2),
      detail: <>{String(x.successful_completions)}/{String(x.eligible_task_executions)} eligible · {String(x.retry_attempts)} retries · {String(x.duplicate_messages_injected)} duplicate messages injected</> };
  }
  return undefined;
}

function measureCoverage(c: CoverageReport | undefined): Measurement | undefined {
  if (!c?.available || c.percent_covered === undefined) return undefined;
  return {
    value: c.percent_covered, display: c.percent_covered.toFixed(2), recorded: c.target_met, when: c.measured_at ?? undefined, evidence: `backend/${c.source}`,
    detail: <>{c.covered_lines}/{c.num_statements} statements{c.branch_coverage ? ` · ${c.covered_branches}/${c.num_branches} branches` : ""} · coverage.py {c.tool_version}</>,
  };
}

export function BenchmarkCenterPage() {
  const runs = usePolling(() => api.benchmarks(), 30000, []);
  const cov = usePolling(() => api.coverage(), 60000, []);
  const all = useMemo(() => runs.data ?? [], [runs.data]);
  const env = (all.find((r) => r.environment)?.environment ?? null) as Json | null;

  const rows = useMemo(() => TARGETS.map((t) => {
    if (t.key === "coverage") {
      const m = measureCoverage(cov.data);
      return { t, latest: m ? [m] : [], history: m ? [m] : [] };
    }
    const ofKind = all.filter((r) => r.kind === t.key).map((r) => measureRun(t.key, r)).filter(Boolean) as Measurement[];
    const history = [...ofKind].reverse(); // oldest → newest
    if (t.key !== "sequential_parallel") return { t, latest: ofKind.slice(0, 1), history };
    const seen = new Set<string>();
    const latest = ofKind.filter((m) => { const w = String(m.run!.results.workload); if (seen.has(w)) return false; seen.add(w); return true; });
    return { t, latest, history };
  }), [all, cov.data]);

  const measured = rows.filter((r) => r.latest.length > 0);
  const passing = measured.filter((r) => r.latest.every((m) => m.value >= r.t.threshold)).length;

  return (
    <Page wide>
      <PageHeader eyebrow="Benchmark center" title="Engineering evidence"
        subtitle={<>Five fixed targets, each shown beside the measurement that tests it. Targets are requirements, not results; a result appears only when a recorded benchmark or coverage report exists.</>}
        actions={measured.length > 0 && (
          <div className="flex items-center gap-2 rounded-lg border border-line bg-surface px-3 py-2 text-[13px]">
            <span data-s={passing === TARGETS.length ? "PASS" : "FAIL"} style={{ color: "var(--s)" }}><StatusGlyph status={passing === TARGETS.length ? "PASS" : "FAIL"} size={14} /></span>
            <span><span className="num font-medium">{passing}</span> of <span className="num">{TARGETS.length}</span> targets met by their latest measurement</span>
          </div>
        )} />
      <ErrorBanner error={runs.error ?? cov.error} />

      {runs.loading && !runs.data ? (
        <div className="space-y-3">{TARGETS.map((t) => <Skeleton key={t.key} className="h-[148px] rounded-xl" />)}</div>
      ) : (
        <>
          <ol className="panel divide-y divide-line overflow-hidden" aria-label="Engineering targets">
            {rows.map(({ t, latest, history }) => <TargetRow key={t.key} t={t} latest={latest} history={history} />)}
          </ol>

          <p className="mt-3 text-xs text-ink-3">
            {env ? <>Measured on {String(env.cpu_model ?? "unknown CPU")}, {String(env.logical_cpus ?? "?")} logical CPUs, {String(env.memory_gb_visible ?? "?")} GB visible memory, {String(env.platform ?? "")}. </> : null}
            Single machine: absolute times differ on other hardware; the methodology is in <span className="num">docs/BENCHMARKS.md</span>.
          </p>

          <SpeedupEvidence runs={all.filter((r) => r.kind === "sequential_parallel")} />
          <RunHistory runs={all} />
        </>
      )}
    </Page>
  );
}

/* ------------------------------------------------------------------ one target */

function TargetRow({ t, latest, history }: { t: Target; latest: Measurement[]; history: Measurement[] }) {
  const met = latest.length ? latest.every((m) => m.value >= t.threshold) : undefined;
  const mismatch = latest.some((m) => m.recorded !== undefined && m.recorded !== m.value >= t.threshold);
  return (
    <li className="grid gap-x-8 gap-y-5 p-5 lg:grid-cols-[minmax(220px,0.9fr)_minmax(0,2fr)_minmax(200px,0.8fr)] lg:p-6">
      <div>
        <div className="num text-[11px] text-ink-4">{t.n}</div>
        <h2 className="display mt-0.5 text-[26px] text-ink">{t.title}</h2>
        <p className="mt-1.5 text-[12.5px] leading-relaxed text-ink-3">{t.definition}</p>
      </div>

      <div className="min-w-0 space-y-4">
        <div className="grid grid-cols-[auto_1fr] gap-3 sm:grid-cols-[150px_1fr]">
          <div className="rounded-lg border border-dashed border-line-strong px-3 py-2.5">
            <div className="eyebrow text-[9.5px]">Required</div>
            <div className="num mt-0.5 text-[15px] text-ink-2">{t.required}</div>
          </div>
          <div className="min-w-0 space-y-2">
            {latest.length === 0 ? (
              <div className="rounded-lg bg-sunken px-3 py-2.5">
                <div className="eyebrow text-[9.5px]">Measured</div>
                <div className="mt-0.5 text-[14px] text-ink-3">Not measured yet</div>
              </div>
            ) : latest.map((m) => (
              <div key={m.evidence} className="rounded-lg bg-sunken px-3 py-2.5">
                <div className="flex items-baseline justify-between gap-2">
                  <span className="eyebrow text-[9.5px]">Measured{t.key === "sequential_parallel" ? ` · ${String(m.run!.results.workload)}-bound` : ""}</span>
                  <span className="num text-[10.5px] text-ink-4">{m.when ? formatDateTime(m.when) : ""}</span>
                </div>
                <div className="num mt-0.5 text-[24px] leading-tight font-medium text-ink">{m.display}<span className="ml-1 text-[13px] text-ink-3">{t.unit}</span></div>
                <div className="mt-0.5 text-[12px] text-ink-3">{m.detail}</div>
              </div>
            ))}
          </div>
        </div>
        {latest.map((m) => <Bullet key={m.evidence} t={t} m={m} />)}
      </div>

      <div className="flex flex-col gap-3">
        <div>
          {met === undefined ? <StatusChip status="PENDING" label="Not measured" /> : <StatusChip status={met ? "PASS" : "FAIL"} label={met ? "Target met" : "Target missed"} />}
          {mismatch && <div className="mt-1.5 text-xs text-st-failed">Recorded verdict disagrees with the threshold — investigate.</div>}
          {met !== undefined && !mismatch && <div className="mt-1.5 text-[11.5px] text-ink-3">Verdict re-computed from the measurement; matches the recorded result.</div>}
        </div>
        <div>
          <div className="eyebrow mb-1 text-[9.5px]">History · {history.length} run{history.length === 1 ? "" : "s"}</div>
          <History t={t} history={history} />
        </div>
        <div className="min-w-0">
          <div className="eyebrow mb-0.5 text-[9.5px]">Evidence</div>
          {latest.length ? latest.map((m) => <div key={m.evidence} className="num truncate text-[11.5px] text-ink-2" title={m.evidence}>{m.evidence}</div>)
            : <div className="text-[11.5px] text-ink-4">—</div>}
        </div>
      </div>
    </li>
  );
}

/** Bullet chart: the target is a line; the measurement is the bar. */
function Bullet({ t, m }: { t: Target; m: Measurement }) {
  const [lo, hi] = t.domain(m.value);
  const pos = (v: number) => `${Math.max(0, Math.min(100, ((v - lo) / (hi - lo)) * 100))}%`;
  const ok = m.value >= t.threshold;
  return (
    <div aria-hidden="true">
      <div className="relative h-3 rounded-full bg-sunken">
        <div className="absolute inset-y-0 rounded-full" style={{ left: pos(t.threshold), right: 0, background: "color-mix(in oklab, var(--st-completed) 12%, transparent)" }} />
        <div data-s={ok ? "PASS" : "FAIL"} className="absolute top-[3px] bottom-[3px] left-0 rounded-full" style={{ width: pos(m.value), background: "var(--s)" }} />
        <div className="absolute -top-1 -bottom-1 w-[2px] rounded bg-ink" style={{ left: pos(t.threshold) }} />
      </div>
      <div className="num relative mt-1 h-4 text-[10px] text-ink-3">
        <span className="absolute left-0">{lo}</span>
        <span className="absolute -translate-x-1/2 text-ink" style={{ left: pos(t.threshold) }}>target {t.threshold}</span>
        <span className="absolute right-0">{Math.round(hi)}</span>
      </div>
    </div>
  );
}

function History({ t, history }: { t: Target; history: Measurement[] }) {
  if (!history.length) return <div className="text-[11.5px] text-ink-4">No runs recorded</div>;
  const failed = history.filter((m) => m.value < t.threshold).length;
  return (
    <div>
      <ol className="flex flex-wrap items-end gap-1">
        {history.map((m, i) => {
          const ok = m.value >= t.threshold;
          return (
            <li key={`${m.evidence}-${i}`} data-s={ok ? "PASS" : "FAIL"} title={`${m.display} ${t.unit} · ${m.when ? formatDateTime(m.when) : ""} · ${m.evidence}`}
              className="flex h-6 min-w-6 items-center justify-center rounded px-1 text-[10px]"
              style={{ background: "color-mix(in oklab, var(--s) 13%, var(--surface))", color: "color-mix(in oklab, var(--s) 80%, var(--ink))" }}>
              <span className="num">{t.unit === "%" ? (Number.isInteger(m.value) ? m.value : m.value.toFixed(1)) : Math.round(m.value)}</span>
            </li>
          );
        })}
      </ol>
      {failed > 0 && <div className="mt-1 text-[11px] text-ink-3"><span className="num text-st-failed">{failed}</span> run{failed === 1 ? "" : "s"} below target — kept on record.</div>}
    </div>
  );
}

/* ------------------------------------------------------------------ every timing, not just the median */

function SpeedupEvidence({ runs }: { runs: BenchmarkRun[] }) {
  const latest = useMemo(() => {
    const seen = new Set<string>();
    return runs.filter((r) => { const w = String(r.results.workload); if (seen.has(w)) return false; seen.add(w); return true; });
  }, [runs]);
  if (!latest.length) return null;
  return (
    <section className="panel mt-6 p-5 lg:p-6" aria-labelledby="speedup-h">
      <div className="mb-4 flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <div className="eyebrow">Target 03 · raw timings</div>
          <h2 id="speedup-h" className="display text-[26px]">Every run, sequential against parallel</h2>
        </div>
        <ul className="flex gap-4 text-xs text-ink-2">
          <li className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-full" style={{ background: "var(--cat-2)" }} />sequential baseline</li>
          <li className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-full" style={{ background: "var(--cat-1)" }} />parallel</li>
          <li className="flex items-center gap-1.5"><span className="h-3 w-[2px] bg-ink" />median</li>
        </ul>
      </div>
      <div className="space-y-6">
        {latest.map((r) => <DotStrip key={r.id} r={r} />)}
      </div>
    </section>
  );
}

function DotStrip({ r }: { r: BenchmarkRun }) {
  const seq = ((r.results.sequential_runs_s as number[] | undefined) ?? []).filter((v) => typeof v === "number");
  const par = ((r.results.parallel_runs_s as number[] | undefined) ?? []).filter((v) => typeof v === "number");
  const max = Math.max(0.001, ...seq, ...par) * 1.08;
  const X = (v: number) => (v / max) * 1000;
  const sm = stat(r.results, "sequential", "median");
  const pm = stat(r.results, "parallel", "median");
  const ticks = Array.from({ length: 5 }, (_, i) => (max * i) / 4);
  const row = (vals: number[], median: number | undefined, color: string, y: number, label: string) => (
    <g>
      <text x={0} y={y + 4} className="num" fontSize="11" fill="var(--ink-3)">{label}</text>
      <g transform="translate(96 0)">
        <line x1={0} x2={1000} y1={y} y2={y} stroke="var(--line)" />
        {vals.map((v, i) => <circle key={i} cx={X(v)} cy={y} r={5} fill={color} fillOpacity={0.55} stroke="var(--surface)" strokeWidth={1.5}><title>{`${label}: ${v.toFixed(3)} s`}</title></circle>)}
        {median !== undefined && <line x1={X(median)} x2={X(median)} y1={y - 11} y2={y + 11} stroke="var(--ink)" strokeWidth={2} />}
        {median !== undefined && <text x={X(median) + 6} y={y - 9} fontSize="11" className="num" fill="var(--ink)">{median.toFixed(2)} s</text>}
      </g>
    </g>
  );
  return (
    <div>
      <div className="mb-1 flex flex-wrap items-baseline justify-between gap-2 text-[13px]">
        <span className="font-medium text-ink">{String(r.results.workload).toUpperCase()}-bound workload <span className="font-normal text-ink-3">· {String(r.results.workflow_tasks)} tasks, {String(r.results.dependency_structure)}</span></span>
        <span className="num text-[12px] text-ink-2">{String(r.results.improvement_percent)}% lower median · {String(r.results.speedup_x)}× faster</span>
      </div>
      <svg viewBox="0 0 1110 96" className="w-full" role="img" aria-label={`${seq.length} sequential runs, median ${sm} s; ${par.length} parallel runs, median ${pm} s`}>
        {row(seq, sm, "var(--cat-2)", 22, "sequential")}
        {row(par, pm, "var(--cat-1)", 58, "parallel")}
        <g transform="translate(96 0)">
          {ticks.map((v) => <text key={v} x={X(v)} y={90} fontSize="10" textAnchor="middle" className="num" fill="var(--ink-4)">{v.toFixed(1)} s</text>)}
        </g>
      </svg>
    </div>
  );
}

/* ------------------------------------------------------------------ ledger of all runs */

const KINDS = ["", "workflow_size", "workers", "sequential_parallel", "reliability", "recovery"] as const;
type Kind = (typeof KINDS)[number];
const KIND_LABEL: Record<string, string> = { "": "All", workflow_size: "Size", workers: "Workers", sequential_parallel: "Speed-up", reliability: "Reliability", recovery: "Recovery" };

function RunHistory({ runs }: { runs: BenchmarkRun[] }) {
  const [kind, setKind] = useState<Kind>("");
  const shown = kind ? runs.filter((r) => r.kind === kind) : runs;
  return (
    <section className="panel mt-6 overflow-hidden" aria-labelledby="hist-h">
      <div className="flex flex-col gap-3 p-5 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <div className="eyebrow">All recorded runs</div>
          <h2 id="hist-h" className="display text-[26px]">Benchmark ledger</h2>
        </div>
        <Segmented<Kind> label="Benchmark kind" size="sm" value={kind} onChange={setKind}
          options={KINDS.map((k) => ({ value: k, label: KIND_LABEL[k], count: k ? runs.filter((r) => r.kind === k).length : runs.length }))} />
      </div>
      {shown.length === 0 ? (
        <div className="px-5 pb-5">
          <EmptyState art="evidence" title="No benchmark runs recorded">
            Run <code className="num">scripts/run_all_benchmarks.sh</code>, or load the committed results with <code className="num">python -m app.cli import-benchmarks</code>.
          </EmptyState>
        </div>
      ) : (
        <div className="overflow-x-auto border-t border-line">
          <table className="table min-w-[880px]">
            <thead><tr><th>Recorded</th><th>Benchmark</th><th>Key measurement</th><th>Result</th><th>Raw file</th></tr></thead>
            <tbody>
              {shown.map((r) => {
                const x = r.results;
                const key = r.kind === "sequential_parallel" ? `${String(x.workload)}: ${String(x.improvement_percent)}% lower median`
                  : r.kind === "reliability" ? `${String(x.reliability_percent)}% (${String(x.successful_completions)}/${String(x.eligible_task_executions)})`
                  : r.kind === "workers" ? `${String(x.unique_workers_used)} workers, peak ${String(x.max_observed_concurrency)}`
                  : r.kind === "workflow_size" ? `${String(x.completed_tasks)}/${String(x.tasks_defined)} tasks`
                  : r.kind === "recovery" ? `${String((x.worker_interruption as Json | undefined)?.lost_attempts_recovered ?? "?")} lost attempts recovered`
                  : "—";
                return (
                  <tr key={r.id}>
                    <td className="num text-xs whitespace-nowrap text-ink-3">{formatDateTime(r.created_at)}</td>
                    <td className="text-ink">{r.name}</td>
                    <td className="num text-[12.5px] text-ink-2">{key}</td>
                    <td>{typeof x.target_met === "boolean" ? <StatusChip status={x.target_met ? "PASS" : "FAIL"} /> : <span className="text-ink-4">—</span>}</td>
                    <td className="num text-[11px] text-ink-3"><span className="inline-flex items-center gap-1"><I.evidence size={12} />{String(x.raw_file ?? "")}</span></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
