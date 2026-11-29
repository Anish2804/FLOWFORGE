import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { EmptyState, ErrorBanner, Loading, PageHeader, StatusBadge } from "../components/ui";
import { usePolling } from "../hooks/usePolling";
import { formatDateTime, relativeTime } from "../lib/format";
import { api } from "../services/api";
import type { Workflow, WorkflowDefinition, WorkflowStatus } from "../types/api";

const STATUSES: WorkflowStatus[] = ["DRAFT", "VALID", "INVALID", "QUEUED", "RUNNING", "COMPLETED", "FAILED", "CANCELLED"];
const PAGE = 20;

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

export function WorkflowLibraryPage() {
  const navigate = useNavigate();
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState<WorkflowStatus | "">("");
  const [offset, setOffset] = useState(0);
  const [editing, setEditing] = useState<Workflow | "new" | null>(null);
  const [actionError, setActionError] = useState<unknown>();
  const importRef = useRef<HTMLInputElement>(null);
  const q = useDebounced(search, 300);
  useEffect(() => setOffset(0), [q, status]);

  const { data, error, loading, refresh } = usePolling(
    () => api.listWorkflows({ search: q, status, limit: PAGE, offset }), 5000, [q, status, offset]);

  const act = async (fn: () => Promise<unknown>) => {
    setActionError(undefined);
    try {
      await fn();
      await refresh();
    } catch (e) {
      setActionError(e);
    }
  };

  const onImport = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    await act(async () => {
      const def = JSON.parse(await file.text()) as WorkflowDefinition;
      const wf = await api.importWorkflow(def);
      navigate(`/workflows/${wf.id}`);
    });
  };

  return (
    <div className="p-6">
      <PageHeader
        title="Workflow library"
        subtitle={data ? `${data.total} workflow${data.total === 1 ? "" : "s"}` : undefined}
        actions={<>
          <button type="button" className="btn" onClick={() => importRef.current?.click()}>Import JSON</button>
          <input ref={importRef} type="file" accept=".json,application/json" className="hidden" onChange={onImport} />
          <button type="button" className="btn btn-primary" onClick={() => setEditing("new")}>New workflow</button>
        </>}
      />
      <ErrorBanner error={actionError ?? error} />
      <div className="mb-3 flex flex-wrap gap-2">
        <input className="input max-w-xs" placeholder="Search name or description" aria-label="Search workflows"
          value={search} onChange={(e) => setSearch(e.target.value)} />
        <select className="input w-44" aria-label="Filter by status" value={status}
          onChange={(e) => setStatus(e.target.value as WorkflowStatus | "")}>
          <option value="">All statuses</option>
          {STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
        </select>
      </div>

      {loading && !data ? <Loading /> : data && data.items.length === 0 ? (
        <EmptyState title="No workflows found">
          {q || status ? "Try a different search or filter." : "Create a workflow or import a JSON definition."}
        </EmptyState>
      ) : data && (
        <div className="card overflow-x-auto">
          <table className="table">
            <thead>
              <tr><th>Name</th><th>Tasks</th><th>Status</th><th>Last execution</th><th>Updated</th><th className="text-right">Actions</th></tr>
            </thead>
            <tbody>
              {data.items.map((w) => (
                <tr key={w.id} className="hover:bg-slate-50">
                  <td className="max-w-md">
                    <Link to={`/workflows/${w.id}`} className="font-medium text-indigo-700 hover:underline">{w.name}</Link>
                    <div className="truncate text-xs text-slate-500">{w.description || "—"}</div>
                  </td>
                  <td className="tabular-nums">{w.task_count}</td>
                  <td><StatusBadge status={w.status} /></td>
                  <td>
                    {w.last_execution ? (
                      <Link to={`/executions/${w.last_execution.id}`} className="flex items-center gap-2 hover:underline">
                        <StatusBadge status={w.last_execution.status} />
                        <span className="text-xs text-slate-500">{relativeTime(w.last_execution.created_at)}</span>
                      </Link>
                    ) : <span className="text-xs text-slate-400">never run</span>}
                  </td>
                  <td className="text-xs whitespace-nowrap text-slate-500" title={formatDateTime(w.created_at)}>
                    {formatDateTime(w.updated_at)}
                  </td>
                  <td className="text-right whitespace-nowrap">
                    <div className="inline-flex gap-1">
                      <Link to={`/workflows/${w.id}`} className="btn btn-sm">Open</Link>
                      <button type="button" className="btn btn-sm" onClick={() => setEditing(w)}>Edit</button>
                      <button type="button" className="btn btn-sm" onClick={() => act(() => api.duplicateWorkflow(w.id))}>Duplicate</button>
                      <button type="button" className="btn btn-sm btn-danger" onClick={() => {
                        if (window.confirm(`Delete "${w.name}" and its execution history?`)) void act(() => api.deleteWorkflow(w.id));
                      }}>Delete</button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="flex items-center justify-between px-3 py-2 text-xs text-slate-500">
            <span>{data.total === 0 ? 0 : offset + 1}–{Math.min(offset + PAGE, data.total)} of {data.total}</span>
            <div className="flex gap-1">
              <button type="button" className="btn btn-sm" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE))}>Previous</button>
              <button type="button" className="btn btn-sm" disabled={offset + PAGE >= data.total} onClick={() => setOffset(offset + PAGE)}>Next</button>
            </div>
          </div>
        </div>
      )}
      {editing && (
        <WorkflowForm
          initial={editing === "new" ? undefined : editing}
          onClose={() => setEditing(null)}
          onSaved={async (wf, created) => {
            setEditing(null);
            if (created) navigate(`/workflows/${wf.id}`);
            else await refresh();
          }}
        />
      )}
    </div>
  );
}

function WorkflowForm({ initial, onClose, onSaved }: {
  initial?: Workflow; onClose: () => void; onSaved: (wf: Workflow, created: boolean) => void;
}) {
  const [name, setName] = useState(initial?.name ?? "");
  const [description, setDescription] = useState(initial?.description ?? "");
  const [error, setError] = useState<unknown>();
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    try {
      const wf = initial ? await api.updateWorkflow(initial.id, { name, description })
        : await api.createWorkflow(name, description);
      onSaved(wf, !initial);
    } catch (err) {
      setError(err);
    }
  };
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4" role="dialog" aria-modal="true">
      <form onSubmit={submit} className="card w-full max-w-md space-y-3 p-5">
        <h2 className="text-base font-semibold">{initial ? "Edit workflow" : "New workflow"}</h2>
        <ErrorBanner error={error} />
        <div>
          <label className="label" htmlFor="wf-name">Name</label>
          <input id="wf-name" className="input" required maxLength={200} value={name} onChange={(e) => setName(e.target.value)} autoFocus />
        </div>
        <div>
          <label className="label" htmlFor="wf-desc">Description</label>
          <textarea id="wf-desc" className="input h-24" maxLength={5000} value={description} onChange={(e) => setDescription(e.target.value)} />
        </div>
        <div className="flex justify-end gap-2">
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn btn-primary" disabled={!name.trim()}>{initial ? "Save" : "Create"}</button>
        </div>
      </form>
    </div>
  );
}
