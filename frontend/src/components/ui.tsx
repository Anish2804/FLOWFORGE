import type { ReactNode } from "react";
import { ApiError } from "../services/api";

const STATUS_STYLES: Record<string, string> = {
  DRAFT: "bg-slate-100 text-slate-700 ring-slate-300",
  VALID: "bg-teal-50 text-teal-700 ring-teal-200",
  INVALID: "bg-orange-50 text-orange-700 ring-orange-200",
  PENDING: "bg-slate-100 text-slate-600 ring-slate-300",
  READY: "bg-sky-50 text-sky-700 ring-sky-200",
  QUEUED: "bg-sky-50 text-sky-700 ring-sky-200",
  RUNNING: "bg-indigo-50 text-indigo-700 ring-indigo-200",
  RETRYING: "bg-amber-50 text-amber-700 ring-amber-200",
  COMPLETED: "bg-emerald-50 text-emerald-700 ring-emerald-200",
  SUCCEEDED: "bg-emerald-50 text-emerald-700 ring-emerald-200",
  FAILED: "bg-red-50 text-red-700 ring-red-200",
  TIMEOUT: "bg-orange-50 text-orange-700 ring-orange-200",
  LOST: "bg-fuchsia-50 text-fuchsia-700 ring-fuchsia-200",
  SKIPPED: "bg-zinc-100 text-zinc-600 ring-zinc-300",
  CANCELLED: "bg-zinc-100 text-zinc-600 ring-zinc-300",
  ONLINE: "bg-emerald-50 text-emerald-700 ring-emerald-200",
  OFFLINE: "bg-red-50 text-red-700 ring-red-200",
  STOPPED: "bg-zinc-100 text-zinc-600 ring-zinc-300",
};

export const STATUS_COLORS: Record<string, string> = {
  PENDING: "#94a3b8", READY: "#0ea5e9", QUEUED: "#0ea5e9", RUNNING: "#6366f1", RETRYING: "#f59e0b",
  COMPLETED: "#10b981", FAILED: "#ef4444", SKIPPED: "#a1a1aa", CANCELLED: "#71717a",
};

export function StatusBadge({ status }: { status: string }) {
  const cls = STATUS_STYLES[status] ?? "bg-slate-100 text-slate-700 ring-slate-300";
  return (
    <span className={`inline-flex items-center rounded px-1.5 py-0.5 text-[11px] font-semibold tracking-wide ring-1 ring-inset ${cls}`}>
      {status}
    </span>
  );
}

export function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 className="text-xl font-semibold text-slate-900">{title}</h1>
        {subtitle && <div className="mt-0.5 text-sm text-slate-500">{subtitle}</div>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

export function StatCard({ label, value, hint }: { label: string; value: ReactNode; hint?: ReactNode }) {
  return (
    <div className="card px-4 py-3">
      <div className="text-xs font-medium tracking-wide text-slate-500 uppercase">{label}</div>
      <div className="mt-1 text-2xl font-semibold text-slate-900 tabular-nums">{value}</div>
      {hint && <div className="mt-0.5 text-xs text-slate-500">{hint}</div>}
    </div>
  );
}

export function Panel({ title, actions, children, className = "" }: {
  title?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string;
}) {
  return (
    <section className={`card ${className}`}>
      {(title || actions) && (
        <div className="flex items-center justify-between border-b border-slate-200 px-4 py-2.5">
          <h2 className="text-sm font-semibold text-slate-800">{title}</h2>
          <div className="flex items-center gap-2">{actions}</div>
        </div>
      )}
      <div className="p-4">{children}</div>
    </section>
  );
}

export function ErrorBanner({ error }: { error: unknown }) {
  if (!error) return null;
  const message = error instanceof Error ? error.message : String(error);
  const details = error instanceof ApiError ? error.details : undefined;
  return (
    <div role="alert" className="mb-4 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">
      <div className="font-medium">{message}</div>
      {details !== undefined && details !== null && (
        <pre className="mt-1 max-h-40 overflow-auto text-xs whitespace-pre-wrap">{JSON.stringify(details, null, 2)}</pre>
      )}
    </div>
  );
}

export function EmptyState({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="rounded-lg border border-dashed border-slate-300 px-6 py-10 text-center">
      <div className="text-sm font-medium text-slate-700">{title}</div>
      {children && <div className="mt-1 text-sm text-slate-500">{children}</div>}
    </div>
  );
}

export function ProgressBar({ percent, status }: { percent: number; status?: string }) {
  const color = status === "FAILED" ? "bg-red-500" : status === "COMPLETED" ? "bg-emerald-500"
    : status === "CANCELLED" ? "bg-zinc-400" : "bg-indigo-500";
  return (
    <div className="h-2 w-full overflow-hidden rounded bg-slate-200" role="progressbar" aria-valuenow={percent}
      aria-valuemin={0} aria-valuemax={100}>
      <div className={`h-full ${color} transition-[width] duration-500`} style={{ width: `${Math.min(100, percent)}%` }} />
    </div>
  );
}

export function Loading() {
  return <div className="py-10 text-center text-sm text-slate-500">Loading…</div>;
}
