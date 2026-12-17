import { createContext, useContext, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";
import { usePolling } from "../hooks/usePolling";
import { MOD, useHotkeys } from "../hooks/useHotkeys";
import { useThemePref, type ThemePref } from "../hooks/useTheme";
import { formatDateTime, formatTime } from "../lib/format";
import { api, SNAPSHOT } from "../services/api";
import { connection } from "../services/connection";
import { BrandMark, I } from "./icons";
import { Dialog, Kbd, Segmented, StatusGlyph, toast, Toaster } from "./ui";

const NAV = [
  { to: "/", label: "Overview", icon: I.overview, key: "o", end: true },
  { to: "/workflows", label: "Workflows", icon: I.workflows, key: "w" },
  { to: "/executions", label: "Executions", icon: I.executions, key: "e" },
  { to: "/workers", label: "Workers", icon: I.workers, key: "k" },
  { to: "/benchmarks", label: "Benchmarks", icon: I.evidence, key: "b" },
];

const REPO = "https://github.com/Anish2804/FLOWFORGE";

type Health = { status: string; checks: Record<string, string>; read_only?: boolean } | undefined;
const HealthContext = createContext<{ health: Health; error: Error | undefined }>({ health: undefined, error: undefined });
/** One shared /health poll for the whole app (the rail and the overview both read it). */
export const useHealth = () => useContext(HealthContext);

function SystemStatus() {
  const { health, error } = useHealth();
  const rows: Array<[string, string]> = [
    ["API", error ? "unavailable" : health ? "ok" : "PENDING"],
    ["PostgreSQL", health?.checks.database ?? (error ? "unavailable" : "PENDING")],
    ["Redis", health?.checks.redis ?? (error ? "unavailable" : "PENDING")],
  ];
  return (
    <div>
      <div className="eyebrow mb-2">{SNAPSHOT ? "Systems · recorded" : "Systems"}</div>
      <ul className="space-y-1.5">
        {rows.map(([name, s]) => (
          <li key={name} className="flex items-center justify-between text-[12.5px] text-ink-2">
            <span>{name}</span>
            <span className="flex items-center gap-1.5 text-[11.5px]" data-s={s} style={{ color: "var(--s)" }}>
              <StatusGlyph status={s} size={11} />
              <span className="text-ink-3">{s === "ok" ? "healthy" : s === "PENDING" ? "checking" : "down"}</span>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function ThemeSwitch() {
  const [pref, setPref] = useThemePref();
  return (
    <Segmented<ThemePref> label="Colour theme" size="sm" value={pref} onChange={setPref} options={[
      { value: "light", label: <span className="flex items-center gap-1"><I.sun size={13} /><span className="sr-only">Light</span></span> },
      { value: "dark", label: <span className="flex items-center gap-1"><I.moon size={13} /><span className="sr-only">Dark</span></span> },
      { value: "system", label: <span className="flex items-center gap-1"><I.system size={13} /><span className="sr-only">System</span></span> },
    ]} />
  );
}

function Rail({ onNavigate, onShortcuts }: { onNavigate?: () => void; onShortcuts: () => void }) {
  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center gap-2.5 px-5 pt-5 pb-6">
        <BrandMark size={26} />
        <div>
          <div className="display text-[23px] leading-none text-ink">FlowForge</div>
          <div className="eyebrow mt-1 text-[9.5px]">Orchestration engine</div>
        </div>
      </div>
      <nav aria-label="Primary" className="flex-1 space-y-0.5 px-3">
        {NAV.map((n) => (
          <NavLink key={n.to} to={n.to} end={n.end} onClick={onNavigate}
            className={({ isActive }) =>
              `group relative flex h-9 items-center gap-3 rounded-lg px-3 text-[13.5px] transition-colors ${
                isActive ? "bg-sunken font-medium text-ink" : "text-ink-2 hover:bg-sunken/60 hover:text-ink"}`}>
            {({ isActive }) => (
              <>
                {isActive && <span className="absolute top-2 bottom-2 left-0 w-[2px] rounded-full bg-ember" aria-hidden="true" />}
                <n.icon className={isActive ? "text-ember" : "text-ink-3 group-hover:text-ink-2"} />
                <span className="flex-1">{n.label}</span>
                <span className="hidden gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 lg:flex" aria-hidden="true">
                  <Kbd>g</Kbd><Kbd>{n.key}</Kbd>
                </span>
              </>
            )}
          </NavLink>
        ))}
      </nav>
      <div className="space-y-4 border-t border-line px-5 py-4">
        <SystemStatus />
        <div className="flex items-center justify-between gap-2">
          <ThemeSwitch />
          <button type="button" className="btn btn-sm btn-ghost btn-icon" onClick={onShortcuts} aria-label="Keyboard shortcuts" title="Keyboard shortcuts (?)">
            <I.keyboard />
          </button>
        </div>
        <a className="flex items-center gap-1.5 text-[12.5px] text-ink-3 hover:text-ink" href={SNAPSHOT ? `${REPO}/blob/main/docs/API.md` : "/api/v1/docs"} target="_blank" rel="noreferrer">
          API reference <I.external size={12} />
        </a>
      </div>
    </div>
  );
}

function ConnectionBanner() {
  const state = useSyncExternalStore(connection.subscribe, connection.get);
  const wasOffline = useRef(false);
  useEffect(() => {
    if (!state.online) wasOffline.current = true;
    else if (wasOffline.current) {
      wasOffline.current = false;
      toast("Reconnected to the FlowForge API", "success");
    }
  }, [state.online]);
  if (state.online) return null;
  return (
    <div role="status" data-s="RETRYING" className="sticky top-0 z-30 flex items-center gap-2.5 border-b px-4 py-2 text-[13px] sm:px-8"
      style={{ background: "color-mix(in oklab, var(--s) 12%, var(--surface))", borderColor: "color-mix(in oklab, var(--s) 30%, transparent)" }}>
      <span style={{ color: "var(--s)" }}><I.plug /></span>
      <span className="text-ink">
        Connection to the API was interrupted at <span className="num">{formatTime(new Date(state.since).toISOString())}</span>.
      </span>
      <span className="hidden text-ink-2 sm:inline">Retrying automatically with back-off — showing the last data received.</span>
    </div>
  );
}

const SHORTCUTS: Array<[string, Array<string>]> = [
  ["Go to Overview / Workflows / Executions / Workers / Benchmarks", ["g", "o · w · e · k · b"]],
  ["Focus search", ["/"]],
  ["Show shortcuts", ["?"]],
  ["Builder — save", [MOD, "S"]],
  ["Builder — execute", [MOD, "Enter"]],
  ["Builder — validate", ["V"]],
  ["Builder — fit view / auto-layout", ["F", "L"]],
  ["Builder — duplicate selected task", [MOD, "D"]],
  ["Builder — delete selection", ["Del"]],
  ["Builder — clear selection, close menus", ["Esc"]],
];

/** Says plainly that the static demo replays recorded runs and has no backend. */
function RecordedBanner() {
  const [captured, setCaptured] = useState<string>();
  useEffect(() => {
    void import("../services/snapshot").then((m) => m.snapshotMeta()).then((m) => setCaptured(m.captured_at)).catch(() => undefined);
  }, []);
  return (
    <div role="note" className="flex items-start gap-2 border-b border-line bg-ember-wash px-4 py-1.5 text-[12.5px] text-ink sm:px-8">
      <I.evidence size={14} className="mt-[3px] shrink-0 text-ember" />
      <span>
        <strong className="font-medium">Recorded demo, not a live server.</strong> Real runs captured from the 10-worker system
        {captured ? ` on ${formatDateTime(captured)}` : ""}; one run fails and one worker is killed mid-run on purpose, to show recovery. Creating, editing and running are disabled.{" "}
        <a className="link" href={REPO} target="_blank" rel="noreferrer">Source and setup on GitHub</a>
      </span>
    </div>
  );
}

/** Icon-only rail for the builder, where canvas width matters most. */
function CompactRail({ onShortcuts }: { onShortcuts: () => void }) {
  const { health, error } = useHealth();
  const ok = !error && health?.status === "ok";
  const [pref, setPref] = useThemePref();
  const next: Record<ThemePref, ThemePref> = { system: "light", light: "dark", dark: "system" };
  const ThemeIcon = pref === "light" ? I.sun : pref === "dark" ? I.moon : I.system;
  return (
    <div className="flex h-full flex-col items-center py-4">
      <NavLink to="/" aria-label="FlowForge overview" className="mb-5"><BrandMark size={28} /></NavLink>
      <nav aria-label="Primary" className="flex flex-1 flex-col items-center gap-1">
        {NAV.map((n) => (
          <NavLink key={n.to} to={n.to} end={n.end} title={n.label} aria-label={n.label}
            className={({ isActive }) => `relative flex h-9 w-9 items-center justify-center rounded-lg transition-colors ${
              isActive ? "bg-sunken text-ember" : "text-ink-3 hover:bg-sunken/60 hover:text-ink"}`}>
            <n.icon />
          </NavLink>
        ))}
      </nav>
      <div className="flex flex-col items-center gap-2">
        <span data-s={ok ? "ok" : error ? "unavailable" : "PENDING"} style={{ color: "var(--s)" }} title={ok ? "API, PostgreSQL and Redis healthy" : "A system is unavailable"}>
          <StatusGlyph status={ok ? "ok" : error ? "unavailable" : "PENDING"} />
        </span>
        <button type="button" className="btn btn-sm btn-ghost btn-icon" onClick={() => setPref(next[pref])} aria-label={`Theme: ${pref}. Switch to ${next[pref]}`} title={`Theme: ${pref}`}>
          <ThemeIcon />
        </button>
        <button type="button" className="btn btn-sm btn-ghost btn-icon" onClick={onShortcuts} aria-label="Keyboard shortcuts" title="Keyboard shortcuts (?)"><I.keyboard /></button>
      </div>
    </div>
  );
}

export function Layout() {
  const navigate = useNavigate();
  const location = useLocation();
  const [drawer, setDrawer] = useState(false);
  const [help, setHelp] = useState(false);
  const { data: health, error } = usePolling(() => api.health(), 15000, []);

  useEffect(() => setDrawer(false), [location.pathname]);

  useHotkeys({
    "g o": () => navigate("/"),
    "g w": () => navigate("/workflows"),
    "g e": () => navigate("/executions"),
    "g k": () => navigate("/workers"),
    "g b": () => navigate("/benchmarks"),
    "?": () => setHelp(true),
    "/": () => document.querySelector<HTMLInputElement>("[data-search]")?.focus(),
  });

  const builder = location.pathname.startsWith("/workflows/");

  return (
    <HealthContext.Provider value={{ health, error }}>
      <div className="flex h-full">
        <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:top-2 focus:left-2 focus:z-50 focus:rounded focus:bg-raised focus:px-3 focus:py-2">
          Skip to content
        </a>
        <aside className={`hidden shrink-0 border-r border-line bg-surface lg:block ${builder ? "w-[60px]" : "w-[228px]"}`}>
          {builder ? <CompactRail onShortcuts={() => setHelp(true)} /> : <Rail onShortcuts={() => setHelp(true)} />}
        </aside>

        {drawer && (
          <div className="fixed inset-0 z-40 lg:hidden" role="dialog" aria-modal="true" aria-label="Navigation">
            <button type="button" className="absolute inset-0 bg-[var(--scrim)]" aria-label="Close navigation" onClick={() => setDrawer(false)} />
            <aside className="ff-rise absolute inset-y-0 left-0 w-[264px] border-r border-line bg-surface shadow-2">
              <Rail onNavigate={() => setDrawer(false)} onShortcuts={() => setHelp(true)} />
            </aside>
          </div>
        )}

        <div className="flex min-w-0 flex-1 flex-col">
          <header className="flex h-12 shrink-0 items-center gap-3 border-b border-line bg-surface px-4 lg:hidden">
            <button type="button" className="btn btn-sm btn-ghost btn-icon" aria-label="Open navigation" onClick={() => setDrawer(true)}>
              <I.menu />
            </button>
            <BrandMark size={22} />
            <span className="display text-[20px]">FlowForge</span>
            <span className="ml-auto" data-s={error ? "unavailable" : "ok"} style={{ color: "var(--s)" }} title={error ? "API unreachable" : "API healthy"}>
              <StatusGlyph status={error ? "unavailable" : "ok"} />
            </span>
          </header>
          <main id="main" className={`relative min-h-0 flex-1 ${builder ? "overflow-hidden" : "overflow-auto"}`}>
            <ConnectionBanner />
            {SNAPSHOT && <RecordedBanner />}
            {!SNAPSHOT && health?.read_only && (
              <div role="note" className="flex items-center gap-2 border-b border-line bg-ember-wash px-4 py-1.5 text-[12.5px] text-ink sm:px-8">
                <I.evidence size={14} className="shrink-0 text-ember" />
                <span><strong className="font-medium">Read-only public demo.</strong> Browse workflows, live executions, workers and the benchmark evidence; creating, editing and running are disabled.</span>
              </div>
            )}
            <Outlet />
          </main>
        </div>
      </div>
      <Dialog open={help} onClose={() => setHelp(false)} title="Keyboard shortcuts" width={520}
        footer={<button type="button" className="btn" onClick={() => setHelp(false)}>Close</button>}>
        <ul className="divide-y divide-line">
          {SHORTCUTS.map(([label, keys]) => (
            <li key={label} className="flex items-center justify-between gap-4 py-2 text-[13px]">
              <span className="text-ink-2">{label}</span>
              <span className="flex shrink-0 items-center gap-1">{keys.map((k) => <Kbd key={k}>{k}</Kbd>)}</span>
            </li>
          ))}
        </ul>
      </Dialog>
      <Toaster />
    </HealthContext.Provider>
  );
}
