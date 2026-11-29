import { useEffect, useId, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { ApiError } from "../services/api";
import { I } from "./icons";

/* ------------------------------------------------------------------ status vocabulary */

const ALIAS: Record<string, string> = {
  SUCCEEDED: "COMPLETED", VALID: "COMPLETED", ONLINE: "COMPLETED", PASS: "COMPLETED", ok: "COMPLETED",
  INVALID: "FAILED", OFFLINE: "FAILED", FAIL: "FAILED", unavailable: "FAILED",
  DRAFT: "PENDING", STOPPED: "CANCELLED",
};

const LABEL: Record<string, string> = {
  ok: "Healthy", unavailable: "Unavailable", PASS: "Pass", FAIL: "Fail", LOST: "Lost", TIMEOUT: "Timed out",
};

export const statusLabel = (s: string) => LABEL[s] ?? s.charAt(0) + s.slice(1).toLowerCase();

/** One glyph per state so status never depends on colour alone. */
export function StatusGlyph({ status, size = 12 }: { status: string; size?: number }) {
  const s = ALIAS[status] ?? status;
  const common = { width: size, height: size, viewBox: "0 0 12 12", "aria-hidden": true as const, fill: "none" };
  switch (s) {
    case "READY":
      return <svg {...common}><circle cx="6" cy="6" r="4.25" stroke="currentColor" strokeWidth="1.5" /><circle cx="6" cy="6" r="1.5" fill="currentColor" /></svg>;
    case "QUEUED":
      return <svg {...common}><circle cx="6" cy="6" r="4.25" stroke="currentColor" strokeWidth="1.5" /><path d="M6 1.75a4.25 4.25 0 0 0 0 8.5z" fill="currentColor" /></svg>;
    case "RUNNING":
      return (
        <svg {...common}>
          <circle cx="6" cy="6" r="4.25" stroke="currentColor" strokeOpacity=".25" strokeWidth="1.5" />
          <path className="ff-spin" d="M6 1.75A4.25 4.25 0 0 1 10.25 6" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" />
        </svg>
      );
    case "RETRYING":
      return <svg {...common}><path d="M9.9 4.4A4.25 4.25 0 1 0 10.25 7" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /><path d="M10.4 1.9v2.7H7.7" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" /></svg>;
    case "COMPLETED":
      return <svg {...common}><circle cx="6" cy="6" r="5" fill="currentColor" /><path d="m3.7 6.1 1.6 1.6 3-3.2" stroke="var(--surface)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" /></svg>;
    case "FAILED":
      return <svg {...common}><circle cx="6" cy="6" r="5" fill="currentColor" /><path d="m4.2 4.2 3.6 3.6M7.8 4.2 4.2 7.8" stroke="var(--surface)" strokeWidth="1.5" strokeLinecap="round" /></svg>;
    case "SKIPPED":
      return <svg {...common}><circle cx="6" cy="6" r="4.25" stroke="currentColor" strokeWidth="1.5" strokeDasharray="2 1.6" /><path d="M3.9 6h4.2" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /></svg>;
    case "CANCELLED":
      return <svg {...common}><circle cx="6" cy="6" r="4.25" stroke="currentColor" strokeWidth="1.5" /><path d="m3.2 8.8 5.6-5.6" stroke="currentColor" strokeWidth="1.5" /></svg>;
    case "TIMEOUT":
      return <svg {...common}><circle cx="6" cy="6" r="4.25" stroke="currentColor" strokeWidth="1.5" /><path d="M6 3.6V6l1.7 1.1" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /></svg>;
    case "LOST":
      return <svg {...common}><circle cx="6" cy="6" r="4.25" stroke="currentColor" strokeWidth="1.5" strokeDasharray="1.6 1.6" /><circle cx="6" cy="6" r="1.3" fill="currentColor" /></svg>;
    default: // PENDING / unknown
      return <svg {...common}><circle cx="6" cy="6" r="4.25" stroke="currentColor" strokeWidth="1.5" strokeDasharray="2.2 1.8" /></svg>;
  }
}

export function StatusChip({ status, label, plain = false }: { status: string; label?: string; plain?: boolean }) {
  return (
    <span className={`chip ${plain ? "chip-plain" : ""}`} data-s={status}>
      <StatusGlyph status={status} />
      {label ?? statusLabel(status)}
    </span>
  );
}
/** Back-compat name used across pages. */
export const StatusBadge = StatusChip;

export const TASK_STATES = ["COMPLETED", "RUNNING", "QUEUED", "READY", "RETRYING", "PENDING", "FAILED", "SKIPPED", "CANCELLED"] as const;

/** Proportional ledger of task states (2px surface gaps between segments). */
export function StatusLedger({ counts, total, className = "", height = 6 }: {
  counts: Partial<Record<string, number>>; total?: number; className?: string; height?: number;
}) {
  const sum = total ?? Object.values(counts).reduce<number>((a, b) => a + (b ?? 0), 0);
  const parts = TASK_STATES.filter((s) => (counts[s] ?? 0) > 0);
  const label = parts.map((s) => `${counts[s]} ${statusLabel(s).toLowerCase()}`).join(", ");
  return (
    <div className={`segbar ${className}`} style={{ height }} role="img" aria-label={sum ? label : "no tasks"}>
      {sum > 0 && parts.map((s) => (
        <span key={s} data-s={s} title={`${statusLabel(s)}: ${counts[s]}`}
          style={{ width: `${((counts[s] ?? 0) / sum) * 100}%`, background: "var(--s)", minWidth: 3,
            opacity: s === "PENDING" || s === "SKIPPED" ? 0.55 : 1, transition: "width 400ms ease" }} />
      ))}
    </div>
  );
}

export function LedgerLegend({ counts }: { counts: Partial<Record<string, number>> }) {
  const parts = TASK_STATES.filter((s) => (counts[s] ?? 0) > 0);
  if (!parts.length) return null;
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1">
      {parts.map((s) => (
        <li key={s} className="flex items-center gap-1.5 text-xs text-ink-2" data-s={s}>
          <span style={{ color: "var(--s)" }}><StatusGlyph status={s} /></span>
          {statusLabel(s)} <span className="num text-ink">{counts[s]}</span>
        </li>
      ))}
    </ul>
  );
}

export function ProgressBar({ percent, status }: { percent: number; status?: string }) {
  const s = status === "FAILED" ? "FAILED" : status === "COMPLETED" ? "COMPLETED" : status === "CANCELLED" ? "CANCELLED" : "RUNNING";
  return (
    <div className="h-1.5 w-full overflow-hidden rounded-full bg-sunken" role="progressbar" aria-valuenow={percent}
      aria-valuemin={0} aria-valuemax={100} aria-label="Progress">
      <div data-s={s} className="h-full rounded-full transition-[width] duration-500"
        style={{ width: `${Math.min(100, percent)}%`, background: "var(--s)" }} />
    </div>
  );
}

/* ------------------------------------------------------------------ page scaffolding */

export function PageHeader({ eyebrow, title, subtitle, actions }: {
  eyebrow?: ReactNode; title: ReactNode; subtitle?: ReactNode; actions?: ReactNode;
}) {
  return (
    <header className="mb-6 flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
      <div className="min-w-0">
        {eyebrow && <div className="eyebrow mb-1.5">{eyebrow}</div>}
        <h1 className="display text-[34px] text-ink sm:text-[40px]">{title}</h1>
        {subtitle && <div className="mt-1.5 max-w-2xl text-[13.5px] text-ink-3">{subtitle}</div>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </header>
  );
}

export function Page({ children, wide = false }: { children: ReactNode; wide?: boolean }) {
  return <div className={`mx-auto w-full px-4 py-6 sm:px-8 sm:py-8 ${wide ? "max-w-[1600px]" : "max-w-[1320px]"}`}>{children}</div>;
}

export function Panel({ title, eyebrow, actions, children, className = "", bodyClass = "p-5", id }: {
  title?: ReactNode; eyebrow?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string; bodyClass?: string; id?: string;
}) {
  return (
    <section className={`panel ${className}`} aria-labelledby={title ? id : undefined}>
      {(title || actions) && (
        <div className="flex items-start justify-between gap-3 px-5 pt-4">
          <div>
            {eyebrow && <div className="eyebrow mb-0.5">{eyebrow}</div>}
            {title && <h2 id={id} className="text-[14px] font-semibold text-ink">{title}</h2>}
          </div>
          {actions && <div className="flex items-center gap-2">{actions}</div>}
        </div>
      )}
      <div className={bodyClass}>{children}</div>
    </section>
  );
}

/** A measured figure: label above, mono number, optional note. */
export function Figure({ label, value, note, size = "md", tone }: {
  label: ReactNode; value: ReactNode; note?: ReactNode; size?: "sm" | "md" | "lg"; tone?: string;
}) {
  const cls = size === "lg" ? "text-[30px]" : size === "sm" ? "text-[17px]" : "text-[22px]";
  return (
    <div className="min-w-0">
      <div className="eyebrow">{label}</div>
      <div className={`num mt-1 ${cls} font-medium text-ink`} data-s={tone} style={tone ? { color: "var(--s)" } : undefined}>{value}</div>
      {note && <div className="mt-0.5 truncate text-xs text-ink-3">{note}</div>}
    </div>
  );
}

export function ErrorBanner({ error, title }: { error: unknown; title?: string }) {
  if (!error) return null;
  const message = error instanceof Error ? error.message : String(error);
  const details = error instanceof ApiError ? error.details : undefined;
  return (
    <div role="alert" className="ff-rise mb-4 flex gap-3 rounded-[10px] border px-4 py-3 text-[13px]" data-s="FAILED"
      style={{ borderColor: "color-mix(in oklab, var(--s) 35%, transparent)", background: "color-mix(in oklab, var(--s) 7%, var(--surface))" }}>
      <span className="mt-0.5 shrink-0" style={{ color: "var(--s)" }}><I.alert /></span>
      <div className="min-w-0">
        <div className="font-medium text-ink">{title ?? message}</div>
        {title && <div className="text-ink-2">{message}</div>}
        {details !== undefined && details !== null && (
          <pre className="num mt-1.5 max-h-40 overflow-auto text-xs whitespace-pre-wrap text-ink-2">{JSON.stringify(details, null, 2)}</pre>
        )}
      </div>
    </div>
  );
}

/** Empty states draw a small DAG so the page still explains what will appear here. */
export function EmptyState({ title, children, action, art = "dag" }: {
  title: string; children?: ReactNode; action?: ReactNode; art?: "dag" | "workers" | "evidence" | "none";
}) {
  return (
    <div className="flex flex-col items-center rounded-xl border border-dashed border-line-strong px-6 py-12 text-center">
      {art !== "none" && <EmptyArt kind={art} />}
      <div className="mt-4 text-[15px] font-medium text-ink">{title}</div>
      {children && <div className="mt-1 max-w-md text-[13px] text-ink-3">{children}</div>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

function EmptyArt({ kind }: { kind: "dag" | "workers" | "evidence" }) {
  const stroke = "var(--line-strong)";
  if (kind === "workers") {
    return (
      <svg width="132" height="56" viewBox="0 0 132 56" aria-hidden="true">
        {[0, 1, 2, 3, 4].map((i) => (
          <rect key={i} x={4 + i * 26} y="10" width="20" height="36" rx="4" fill="none" stroke={stroke} strokeDasharray="3 3" />
        ))}
        <circle cx="14" cy="20" r="2.5" fill="var(--ember)" />
      </svg>
    );
  }
  if (kind === "evidence") {
    return (
      <svg width="132" height="56" viewBox="0 0 132 56" aria-hidden="true">
        <path d="M8 40h116" stroke={stroke} />
        <path d="M78 14v34" stroke="var(--ember)" strokeDasharray="3 3" />
        <rect x="8" y="34" width="56" height="12" rx="3" fill="none" stroke={stroke} strokeDasharray="3 3" />
      </svg>
    );
  }
  return (
    <svg width="132" height="56" viewBox="0 0 132 56" aria-hidden="true">
      <path d="M22 28h22v-14h24M44 28v14h24M84 14h10v14h16M84 42h10V28" fill="none" stroke={stroke} strokeDasharray="3 3" />
      <circle cx="16" cy="28" r="6" fill="var(--ember)" />
      <rect x="68" y="8" width="16" height="12" rx="3" fill="var(--surface)" stroke={stroke} />
      <rect x="68" y="36" width="16" height="12" rx="3" fill="var(--surface)" stroke={stroke} />
      <circle cx="116" cy="28" r="6" fill="var(--surface)" stroke={stroke} />
    </svg>
  );
}

export function Skeleton({ className = "", style }: { className?: string; style?: React.CSSProperties }) {
  return <div className={`skeleton ${className}`} style={style} aria-hidden="true" />;
}

export function SkeletonRows({ rows = 6, cols = 5 }: { rows?: number; cols?: number }) {
  return (
    <div className="space-y-3 p-5" aria-busy="true" aria-label="Loading">
      {Array.from({ length: rows }, (_, r) => (
        <div key={r} className="flex gap-4">
          {Array.from({ length: cols }, (_, c) => <Skeleton key={c} className="h-4" style={{ flex: c === 0 ? 3 : 1 }} />)}
        </div>
      ))}
    </div>
  );
}

export function Loading({ label = "Loading" }: { label?: string }) {
  return (
    <div className="flex items-center justify-center gap-2 py-16 text-[13px] text-ink-3" role="status">
      <span data-s="RUNNING" style={{ color: "var(--s)" }}><StatusGlyph status="RUNNING" size={14} /></span>
      {label}…
    </div>
  );
}

export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="kbd">{children}</kbd>;
}

/* ------------------------------------------------------------------ segmented control & tabs */

export function Segmented<T extends string>({ value, options, onChange, label, size = "md" }: {
  value: T; options: Array<{ value: T; label: ReactNode; count?: number }>; onChange: (v: T) => void; label: string; size?: "sm" | "md";
}) {
  return (
    <div role="radiogroup" aria-label={label}
      className={`inline-flex max-w-full overflow-x-auto rounded-lg border border-line bg-sunken p-0.5 ${size === "sm" ? "text-[12px]" : "text-[13px]"}`}>
      {options.map((o) => {
        const on = o.value === value;
        return (
          <button key={o.value} type="button" role="radio" aria-checked={on} onClick={() => onChange(o.value)}
            className={`flex items-center gap-1.5 rounded-md whitespace-nowrap transition-colors ${size === "sm" ? "h-6 px-2" : "h-7 px-2.5"} ${
              on ? "bg-raised font-medium text-ink shadow-1" : "text-ink-3 hover:text-ink"}`}>
            {o.label}
            {o.count !== undefined && <span className="num text-[11px] text-ink-3">{o.count}</span>}
          </button>
        );
      })}
    </div>
  );
}

export function Tabs<T extends string>({ value, tabs, onChange, label }: {
  value: T; tabs: Array<{ value: T; label: ReactNode; count?: number }>; onChange: (v: T) => void; label: string;
}) {
  const refs = useRef<Array<HTMLButtonElement | null>>([]);
  const idx = tabs.findIndex((t) => t.value === value);
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
    const next = (idx + (e.key === "ArrowRight" ? 1 : tabs.length - 1)) % tabs.length;
    onChange(tabs[next].value);
    refs.current[next]?.focus();
  };
  return (
    <div role="tablist" aria-label={label} className="flex gap-5 overflow-x-auto border-b border-line" onKeyDown={onKey}>
      {tabs.map((t, i) => {
        const on = t.value === value;
        return (
          <button key={t.value} ref={(el) => { refs.current[i] = el; }} type="button" role="tab" aria-selected={on}
            tabIndex={on ? 0 : -1} onClick={() => onChange(t.value)}
            className={`-mb-px flex items-center gap-1.5 border-b-2 pb-2.5 text-[13.5px] whitespace-nowrap transition-colors ${
              on ? "border-ember font-medium text-ink" : "border-transparent text-ink-3 hover:text-ink"}`}>
            {t.label}
            {t.count !== undefined && <span className="num rounded bg-sunken px-1.5 text-[11px] text-ink-2">{t.count}</span>}
          </button>
        );
      })}
    </div>
  );
}

/* ------------------------------------------------------------------ dialog (native <dialog>: focus trap + Esc) */

export function Dialog({ open, onClose, title, description, children, footer, width = 440 }: {
  open: boolean; onClose: () => void; title: ReactNode; description?: ReactNode; children?: ReactNode; footer?: ReactNode; width?: number;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal?.();
    if (!open && d.open) d.close?.();
  }, [open]);
  if (!open) return null;
  return (
    <dialog ref={ref} aria-labelledby={`${id}-t`} onCancel={(e) => { e.preventDefault(); onClose(); }}
      onClick={(e) => { if (e.target === ref.current) onClose(); }}
      className="ff-rise m-auto w-[calc(100%-32px)] rounded-2xl border border-line bg-surface p-0 text-ink shadow-2 backdrop:bg-[var(--scrim)]"
      style={{ maxWidth: width }}>
      <div className="p-6">
        <h2 id={`${id}-t`} className="display text-[26px]">{title}</h2>
        {description && <div className="mt-1.5 text-[13.5px] text-ink-2">{description}</div>}
        {children && <div className="mt-4">{children}</div>}
      </div>
      {footer && <div className="flex justify-end gap-2 border-t border-line bg-bg/40 px-6 py-3.5">{footer}</div>}
    </dialog>
  );
}

/* ------------------------------------------------------------------ menu */

export interface MenuItem { label: string; icon?: ReactNode; onSelect: () => void; danger?: boolean; disabled?: boolean; shortcut?: string }

export function MenuList({ items, onClose, className = "" }: { items: MenuItem[]; onClose: () => void; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
    const onDown = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) onClose(); };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("mousedown", onDown); document.removeEventListener("keydown", onKey); };
  }, [onClose]);
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const all = [...(ref.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? [])];
    const i = all.indexOf(document.activeElement as HTMLButtonElement);
    all[(i + (e.key === "ArrowDown" ? 1 : all.length - 1)) % all.length]?.focus();
  };
  return (
    <div ref={ref} role="menu" onKeyDown={onKey}
      className={`ff-rise z-50 min-w-[190px] rounded-[10px] border border-line bg-raised p-1 shadow-2 ${className}`}>
      {items.map((it) => (
        <button key={it.label} type="button" role="menuitem" disabled={it.disabled}
          onClick={() => { onClose(); it.onSelect(); }}
          className={`flex w-full items-center gap-2.5 rounded-md px-2.5 py-1.5 text-left text-[13px] hover:bg-sunken focus:bg-sunken focus:outline-none disabled:opacity-40 ${
            it.danger ? "text-st-failed" : "text-ink"}`}>
          <span className="text-ink-3" style={it.danger ? { color: "inherit" } : undefined}>{it.icon}</span>
          <span className="flex-1">{it.label}</span>
          {it.shortcut && <span className="num text-[11px] text-ink-4">{it.shortcut}</span>}
        </button>
      ))}
    </div>
  );
}

export function MenuButton({ items, label = "More actions", icon = <I.more /> }: { items: MenuItem[]; label?: string; icon?: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="relative inline-block">
      <button type="button" className="btn btn-sm btn-ghost btn-icon" aria-haspopup="menu" aria-expanded={open} aria-label={label}
        onClick={() => setOpen((o) => !o)}>
        {icon}
      </button>
      {open && <MenuList items={items} onClose={() => setOpen(false)} className="absolute top-full right-0 mt-1" />}
    </div>
  );
}

/* ------------------------------------------------------------------ toasts (tiny external store) */

type Toast = { id: number; message: string; tone: "info" | "success" | "error" };
let toasts: Toast[] = [];
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export function toast(message: string, tone: Toast["tone"] = "info") {
  const id = Date.now() + Math.random();
  toasts = [...toasts.slice(-3), { id, message, tone }];
  emit();
  setTimeout(() => { toasts = toasts.filter((t) => t.id !== id); emit(); }, 4200);
}

export function Toaster() {
  const list = useSyncExternalStore((cb) => { listeners.add(cb); return () => listeners.delete(cb); }, () => toasts);
  return (
    <div className="pointer-events-none fixed right-4 bottom-4 z-[60] flex flex-col items-end gap-2" aria-live="polite">
      {list.map((t) => (
        <div key={t.id} className="ff-rise pointer-events-auto flex max-w-sm items-center gap-2.5 rounded-[10px] bg-ink px-3.5 py-2.5 text-[13px] text-surface shadow-2"
          data-s={t.tone === "success" ? "COMPLETED" : t.tone === "error" ? "FAILED" : "RUNNING"}>
          {t.tone !== "info" && <span style={{ color: "var(--s)", filter: "brightness(1.4)" }}><StatusGlyph status={t.tone === "success" ? "COMPLETED" : "FAILED"} /></span>}
          {t.message}
        </div>
      ))}
    </div>
  );
}
