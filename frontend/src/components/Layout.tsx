import { NavLink, Outlet } from "react-router-dom";
import { usePolling } from "../hooks/usePolling";
import { api } from "../services/api";

const NAV = [
  { to: "/", label: "Dashboard", end: true },
  { to: "/workflows", label: "Workflows" },
  { to: "/executions", label: "Executions" },
  { to: "/workers", label: "Workers" },
  { to: "/benchmarks", label: "Benchmarks" },
];

function ApiStatus() {
  const { data, error } = usePolling(() => api.health(), 15000, []);
  const ok = data?.status === "ok" && !error;
  return (
    <div className="flex items-center gap-2 text-xs text-slate-400" title={error ? error.message : JSON.stringify(data?.checks)}>
      <span className={`h-2 w-2 rounded-full ${ok ? "bg-emerald-400" : "bg-red-400"}`} />
      API {ok ? "healthy" : error ? "unreachable" : "degraded"}
    </div>
  );
}

export function Layout() {
  return (
    <div className="flex h-full">
      <aside className="flex w-52 shrink-0 flex-col bg-slate-900 text-slate-300">
        <div className="px-4 py-4">
          <div className="text-base font-semibold tracking-tight text-white">FlowForge</div>
          <div className="text-[11px] text-slate-400">Workflow execution engine</div>
        </div>
        <nav className="flex-1 space-y-0.5 px-2">
          {NAV.map((n) => (
            <NavLink
              key={n.to}
              to={n.to}
              end={n.end}
              className={({ isActive }) =>
                `block rounded-md px-3 py-1.5 text-sm ${isActive ? "bg-slate-800 font-medium text-white" : "hover:bg-slate-800/60 hover:text-white"}`
              }
            >
              {n.label}
            </NavLink>
          ))}
        </nav>
        <div className="space-y-1 border-t border-slate-800 px-4 py-3">
          <ApiStatus />
          <a className="block text-xs text-slate-400 hover:text-white" href="/api/v1/docs" target="_blank" rel="noreferrer">
            API docs ↗
          </a>
        </div>
      </aside>
      <main className="min-w-0 flex-1 overflow-auto">
        <Outlet />
      </main>
    </div>
  );
}
