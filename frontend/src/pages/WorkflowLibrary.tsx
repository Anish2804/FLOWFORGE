import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { I } from "../components/icons";
import {
  Dialog, EmptyState, ErrorBanner, Kbd, MenuButton, Page, PageHeader, Segmented, SkeletonRows, StatusChip, StatusGlyph, toast,
} from "../components/ui";
import { useDebounced } from "../hooks/useDebounced";
import { usePolling } from "../hooks/usePolling";
import { formatDateTime, relativeTime } from "../lib/format";
import { api } from "../services/api";
import type { Workflow, WorkflowDefinition, WorkflowStatus } from "../types/api";

const FILTERS: Array<WorkflowStatus | ""> = ["", "DRAFT", "VALID", "INVALID", "RUNNING", "COMPLETED", "FAILED", "CANCELLED"];
const PAGE = 20;

function download(name: string, data: unknown) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }));
  const a = Object.assign(document.createElement("a"), { href: url, download: `${name.replace(/[^\w-]+/g, "_")}.json` });
  a.click();
  URL.revokeObjectURL(url);
}

export function WorkflowLibraryPage() {
  const navigate = useNavigate();
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState<WorkflowStatus | "">("");
  const [offset, setOffset] = useState(0);
  const [editing, setEditing] = useState<Workflow | "new" | null>(null);
  const [deleting, setDeleting] = useState<Workflow | null>(null);
  const [actionError, setActionError] = useState<unknown>();
  const importRef = useRef<HTMLInputElement>(null);
  const q = useDebounced(search.trim(), 250);
  useEffect(() => setOffset(0), [q, status]);

  const { data, error, loading, refresh } = usePolling(
    () => api.listWorkflows({ search: q, status, limit: PAGE, offset }), 8000, [q, status, offset]);
  const maxTasks = Math.max(1, ...(data?.items ?? []).map((w) => w.task_count));

  const act = async (fn: () => Promise<unknown>, done?: string) => {
    setActionError(undefined);
    try {
      await fn();
      await refresh();
      if (done) toast(done, "success");
    } catch (e) {
      setActionError(e);
    }
  };

  const onImport = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    await act(async () => {
      let def: WorkflowDefinition;
      try {
        def = JSON.parse(await file.text()) as WorkflowDefinition;
      } catch {
        throw new Error(`${file.name} is not valid JSON`);
      }
      const wf = await api.importWorkflow(def);
      navigate(`/workflows/${wf.id}`);
    });
  };

  return (
    <Page>
      <PageHeader
        eyebrow="Library"
        title="Workflows"
        subtitle={data ? `${data.total} workflow${data.total === 1 ? "" : "s"} — each one a versioned DAG of typed tasks.` : "Versioned DAGs of typed tasks."}
        actions={<>
          <button type="button" className="btn" onClick={() => importRef.current?.click()}><I.upload /> Import JSON</button>
          <input ref={importRef} type="file" accept=".json,application/json" className="hidden" onChange={onImport} aria-label="Import workflow JSON" />
          <button type="button" className="btn btn-ember" onClick={() => setEditing("new")}><I.plus /> New workflow</button>
        </>}
      />
      <ErrorBanner error={actionError ?? error} />

      <div className="mb-4 flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
        <div className="relative w-full md:max-w-sm">
          <span className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-ink-3"><I.search /></span>
          <input data-search className="input pr-9 pl-9" placeholder="Search name or description" aria-label="Search workflows"
            value={search} onChange={(e) => setSearch(e.target.value)} />
          <span className="pointer-events-none absolute top-1/2 right-2.5 -translate-y-1/2"><Kbd>/</Kbd></span>
        </div>
        <Segmented<WorkflowStatus | ""> label="Filter by status" size="sm" value={status} onChange={setStatus}
          options={FILTERS.map((s) => ({ value: s, label: s ? s.charAt(0) + s.slice(1).toLowerCase() : "All" }))} />
      </div>

      <section className="panel overflow-hidden">
        {loading && !data ? <SkeletonRows rows={7} cols={5} /> : data && data.items.length === 0 ? (
          <div className="p-5">
            <EmptyState title={q || status ? "No workflows match" : "Your library is empty"}
              action={q || status ? <button type="button" className="btn" onClick={() => { setSearch(""); setStatus(""); }}>Clear filters</button>
                : <button type="button" className="btn btn-ember" onClick={() => setEditing("new")}><I.plus /> Create your first workflow</button>}>
              {q || status ? "Try a different search term or status." : "Create a workflow, or import a flowforge.workflow/v1 JSON definition."}
            </EmptyState>
          </div>
        ) : data && (
          <>
            <table className="table">
              <thead className="hidden md:table-header-group">
                <tr><th>Workflow</th><th className="w-40">Tasks</th><th>Status</th><th>Last execution</th><th>Updated</th><th className="w-28 text-right"><span className="sr-only">Actions</span></th></tr>
              </thead>
              <tbody>
                {data.items.map((w) => (
                  <tr key={w.id} className="grid grid-cols-[1fr_auto] gap-x-3 gap-y-1.5 border-b border-line px-4 py-3.5 md:table-row md:p-0 [&>td]:border-0 md:[&>td]:border-b [&>td]:p-0 md:[&>td]:px-[14px] md:[&>td]:py-3">
                    <td className="col-span-1 max-w-md min-w-0">
                      <Link to={`/workflows/${w.id}`} className="font-medium text-ink hover:underline">{w.name}</Link>
                      <div className="truncate text-xs text-ink-3">{w.description || <span className="text-ink-4">No description</span>}</div>
                    </td>
                    <td className="order-3 self-center md:order-none">
                      <div className="flex items-center gap-2.5">
                        <span className="num text-[13px] text-ink md:w-8">{w.task_count}</span>
                        <span className="hidden h-1 flex-1 overflow-hidden rounded-full bg-sunken md:block" aria-hidden="true" title="Relative to the largest workflow on this page">
                          <span className="block h-full rounded-full bg-ink-4" style={{ width: `${(w.task_count / maxTasks) * 100}%` }} />
                        </span>
                        <span className="-ml-1.5 text-xs text-ink-3 md:hidden">tasks · v{w.version}</span>
                      </div>
                    </td>
                    <td className="order-4 justify-self-end md:order-none"><StatusChip status={w.status} /></td>
                    <td className="order-5 col-span-2 md:order-none">
                      {w.last_execution ? (
                        <Link to={`/executions/${w.last_execution.id}`} className="group inline-flex items-center gap-2 text-[13px]">
                          <span data-s={w.last_execution.status} style={{ color: "var(--s)" }}><StatusGlyph status={w.last_execution.status} /></span>
                          <span className="text-ink-2 group-hover:underline">{w.last_execution.status.toLowerCase()}</span>
                          <span className="num text-xs text-ink-3">{relativeTime(w.last_execution.created_at)}</span>
                        </Link>
                      ) : <span className="text-xs text-ink-4">Never run</span>}
                    </td>
                    <td className="num order-6 hidden text-xs whitespace-nowrap text-ink-3 md:table-cell" title={`Created ${formatDateTime(w.created_at)}`}>
                      {formatDateTime(w.updated_at)}<div className="text-ink-4">v{w.version}</div>
                    </td>
                    <td className="order-2 row-span-1 text-right whitespace-nowrap md:order-none">
                      <div className="inline-flex items-center gap-1">
                        <Link to={`/workflows/${w.id}`} className="btn btn-sm">Open</Link>
                        <MenuButton label={`Actions for ${w.name}`} items={[
                          { label: "Edit details", icon: <I.edit />, onSelect: () => setEditing(w) },
                          { label: "Duplicate", icon: <I.copy />, onSelect: () => void act(() => api.duplicateWorkflow(w.id), `Duplicated “${w.name}”`) },
                          { label: "Export JSON", icon: <I.download />, onSelect: () => void act(async () => download(w.name, await api.exportWorkflow(w.id))) },
                          { label: "Delete", icon: <I.trash />, danger: true, onSelect: () => setDeleting(w) },
                        ]} />
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="flex items-center justify-between border-t border-line px-4 py-2.5 text-xs text-ink-3">
              <span className="num">{data.total === 0 ? 0 : offset + 1}–{Math.min(offset + PAGE, data.total)} of {data.total}</span>
              <div className="flex gap-1">
                <button type="button" className="btn btn-sm" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE))}>Previous</button>
                <button type="button" className="btn btn-sm" disabled={offset + PAGE >= data.total} onClick={() => setOffset(offset + PAGE)}>Next</button>
              </div>
            </div>
          </>
        )}
      </section>

      <WorkflowForm
        open={editing !== null}
        initial={editing && editing !== "new" ? editing : undefined}
        onClose={() => setEditing(null)}
        onSaved={async (wf, created) => {
          setEditing(null);
          if (created) navigate(`/workflows/${wf.id}`);
          else { await refresh(); toast("Workflow details saved", "success"); }
        }}
      />
      <Dialog open={deleting !== null} onClose={() => setDeleting(null)} title="Delete this workflow?"
        description={<>“{deleting?.name}” and its entire execution history will be permanently removed. The API refuses while an execution is active.</>}
        footer={<>
          <button type="button" className="btn" onClick={() => setDeleting(null)}>Keep it</button>
          <button type="button" className="btn btn-danger-solid" onClick={() => {
            const w = deleting!;
            setDeleting(null);
            void act(() => api.deleteWorkflow(w.id), `Deleted “${w.name}”`);
          }}><I.trash /> Delete workflow</button>
        </>} />
    </Page>
  );
}

function WorkflowForm({ open, initial, onClose, onSaved }: {
  open: boolean; initial?: Workflow; onClose: () => void; onSaved: (wf: Workflow, created: boolean) => void;
}) {
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [error, setError] = useState<unknown>();
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!open) return;
    setName(initial?.name ?? "");
    setDescription(initial?.description ?? "");
    setError(undefined);
  }, [open, initial]);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const wf = initial ? await api.updateWorkflow(initial.id, { name: name.trim(), description })
        : await api.createWorkflow(name.trim(), description);
      onSaved(wf, !initial);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };
  const tooLong = name.length > 200;
  return (
    <Dialog open={open} onClose={onClose} title={initial ? "Edit workflow" : "New workflow"}
      description={initial ? undefined : "Name it now; you will add tasks and dependencies in the builder."}>
      <form id="wf-form" onSubmit={submit} className="space-y-4">
        <ErrorBanner error={error} />
        <div>
          <label className="label" htmlFor="wf-name">Name</label>
          <input id="wf-name" className="input" required maxLength={200} value={name} aria-invalid={tooLong}
            onChange={(e) => setName(e.target.value)} autoFocus placeholder="Customer data preparation" />
        </div>
        <div>
          <label className="label" htmlFor="wf-desc">Description <span className="font-normal text-ink-4">optional</span></label>
          <textarea id="wf-desc" className="input h-24" maxLength={5000} value={description} onChange={(e) => setDescription(e.target.value)} />
        </div>
        <div className="flex justify-end gap-2 pt-1">
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn btn-primary" disabled={!name.trim() || busy}>{initial ? "Save changes" : "Create and open builder"}</button>
        </div>
      </form>
    </Dialog>
  );
}
