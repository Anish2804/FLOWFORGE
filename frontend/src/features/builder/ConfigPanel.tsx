import { useEffect, useMemo, useState } from "react";
import { I } from "../../components/icons";
import type { Json, TaskTypeInfo } from "../../types/api";
import { DEFAULT_CONFIG, TYPE_ACCENT, TYPE_LABEL, type TaskNodeData } from "./graph";
import { TYPE_ICON } from "./TaskNodeView";

const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9 _\-.]{0,99}$/;

interface Props {
  data: TaskNodeData;
  catalog: TaskTypeInfo[] | undefined;
  existingNames: string[];
  readOnly: boolean;
  upstream: string[];
  downstream: string[];
  onApply: (patch: Partial<TaskNodeData>) => void;
  onDelete: () => void;
  onDuplicate: () => void;
  onSelectName: (name: string) => void;
}

type SchemaProp = { type?: string; description?: string; default?: unknown; anyOf?: unknown[]; enum?: unknown[] };

function schemaFields(info: TaskTypeInfo | undefined): Array<[string, string]> {
  const props = (info?.input_schema?.properties ?? {}) as Record<string, SchemaProp>;
  return Object.entries(props)
    .filter(([k]) => k !== "fault_injection")
    .map(([k, p]) => {
      const type = p.type ?? (p.anyOf ? "optional" : p.enum ? "enum" : "object");
      const def = p.default !== undefined ? ` = ${JSON.stringify(p.default)}` : "";
      return [k, `${type}${def}${p.description ? ` — ${p.description}` : ""}`];
    });
}

export function ConfigPanel({ data, catalog, existingNames, readOnly, upstream, downstream, onApply, onDelete, onDuplicate, onSelectName }: Props) {
  const [name, setName] = useState(data.name);
  const [timeout, setTimeoutValue] = useState(String(data.timeout_seconds));
  const [retries, setRetries] = useState(String(data.max_retries));
  const [configText, setConfigText] = useState(JSON.stringify(data.configuration, null, 2));

  useEffect(() => {
    setName(data.name);
    setTimeoutValue(String(data.timeout_seconds));
    setRetries(String(data.max_retries));
    setConfigText(JSON.stringify(data.configuration, null, 2));
  }, [data.name, data.timeout_seconds, data.max_retries, data.configuration]);

  const info = catalog?.find((c) => c.task_type === data.task_type);
  const fields = useMemo(() => schemaFields(info), [info]);
  const Icon = TYPE_ICON[data.task_type];

  const problems: Record<string, string> = {};
  let parsed: Json | null = null;
  try {
    const value: unknown = JSON.parse(configText);
    if (value && typeof value === "object" && !Array.isArray(value)) parsed = value as Json;
    else problems.config = "Configuration must be a JSON object";
  } catch (e) {
    problems.config = `Invalid JSON: ${(e as Error).message}`;
  }
  if (!NAME_RE.test(name)) problems.name = "Letters, digits, space, _ - . (max 100); must start with a letter or digit";
  else if (name !== data.name && existingNames.includes(name)) problems.name = "Another task already uses this name";
  const t = Number(timeout);
  const r = Number(retries);
  if (!Number.isInteger(t) || t < 1 || t > 3600) problems.timeout = "1–3600 seconds";
  if (!Number.isInteger(r) || r < 0 || r > 10) problems.retries = "0–10";
  const invalid = Object.keys(problems).length > 0;

  const dirty = name !== data.name || t !== data.timeout_seconds || r !== data.max_retries
    || configText !== JSON.stringify(data.configuration, null, 2);

  const apply = () => parsed && !invalid && onApply({ name, timeout_seconds: t, max_retries: r, configuration: parsed });

  return (
    <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); apply(); }}
      onKeyDown={(e) => { if ((e.metaKey || e.ctrlKey) && e.key === "Enter") { e.preventDefault(); e.stopPropagation(); apply(); } }}>
      <div className="flex items-start gap-3">
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg"
          style={{ color: TYPE_ACCENT[data.task_type], background: `color-mix(in oklab, ${TYPE_ACCENT[data.task_type]} 14%, transparent)` }}>
          <Icon size={17} />
        </span>
        <div className="min-w-0">
          <div className="eyebrow text-[9.5px]">Selected task · {TYPE_LABEL[data.task_type]}</div>
          <p className="mt-0.5 text-[12px] leading-snug text-ink-3">{info?.description}</p>
        </div>
      </div>

      <div>
        <label className="label" htmlFor="task-name">Name</label>
        <input id="task-name" className="input" value={name} disabled={readOnly} aria-invalid={!!problems.name}
          aria-describedby={problems.name ? "task-name-err" : undefined} onChange={(e) => setName(e.target.value)} />
        {problems.name && <p id="task-name-err" className="mt-1 text-[11.5px] text-st-failed">{problems.name}</p>}
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className="label" htmlFor="task-timeout">Timeout <span className="font-normal text-ink-4">s</span></label>
          <input id="task-timeout" className="input num" type="number" inputMode="numeric" value={timeout} disabled={readOnly}
            aria-invalid={!!problems.timeout} onChange={(e) => setTimeoutValue(e.target.value)} />
          {problems.timeout && <p className="mt-1 text-[11.5px] text-st-failed">{problems.timeout}</p>}
        </div>
        <div>
          <label className="label" htmlFor="task-retries">Max retries</label>
          <input id="task-retries" className="input num" type="number" inputMode="numeric" value={retries} disabled={readOnly}
            aria-invalid={!!problems.retries} onChange={(e) => setRetries(e.target.value)} />
          {problems.retries && <p className="mt-1 text-[11.5px] text-st-failed">{problems.retries}</p>}
        </div>
      </div>
      <div>
        <div className="flex items-center justify-between">
          <label className="label" htmlFor="task-config">Configuration <span className="font-normal text-ink-4">JSON</span></label>
          {!readOnly && (
            <button type="button" className="mb-1 text-[11.5px] text-ink-3 underline decoration-line-strong underline-offset-2 hover:text-ink"
              onClick={() => setConfigText(JSON.stringify(DEFAULT_CONFIG[data.task_type], null, 2))}>
              Reset to example
            </button>
          )}
        </div>
        <textarea id="task-config" className="input num h-44 text-[12px]" spellCheck={false} value={configText}
          disabled={readOnly} aria-invalid={!!problems.config} onChange={(e) => setConfigText(e.target.value)} />
        {problems.config && <p className="mt-1 text-[11.5px] text-st-failed">{problems.config}</p>}
      </div>
      {fields.length > 0 && (
        <details className="group rounded-lg border border-line px-3 py-2 text-[12px] text-ink-2">
          <summary className="flex cursor-pointer list-none items-center justify-between text-ink-3 select-none">
            Input schema <I.chevronDown size={13} className="transition-transform group-open:rotate-180" />
          </summary>
          <ul className="mt-2 space-y-1">
            {fields.map(([k, v]) => (
              <li key={k}><code className="num text-ink">{k}</code> <span className="text-ink-3">{v}</span></li>
            ))}
          </ul>
          {info?.operations && (
            <div className="mt-2 border-t border-line pt-2">
              <div className="mb-1 font-medium text-ink-2">Registered operations (no arbitrary code)</div>
              <ul className="space-y-0.5">{Object.entries(info.operations).map(([op, o]) => (
                <li key={op}><code className="num text-ink">{op}</code> <span className="text-ink-3">— {o.description}</span></li>))}</ul>
            </div>
          )}
        </details>
      )}

      <div className="grid grid-cols-2 gap-3 text-[12px]">
        {([["Depends on", upstream], ["Required by", downstream]] as const).map(([label, names]) => (
          <div key={label}>
            <div className="eyebrow mb-1 text-[9.5px]">{label}</div>
            {names.length === 0 ? <span className="text-ink-4">—</span> : (
              <div className="flex flex-wrap gap-1">
                {names.map((n) => (
                  <button key={n} type="button" onClick={() => onSelectName(n)} className="num max-w-full truncate rounded bg-sunken px-1.5 py-0.5 text-[11px] text-ink-2 hover:text-ink">{n}</button>
                ))}
              </div>
            )}
          </div>
        ))}
      </div>

      {!readOnly && (
        <div className="flex flex-wrap gap-2 border-t border-line pt-4">
          <button type="submit" className="btn btn-primary btn-sm" disabled={!dirty || invalid}>
            <I.check size={14} /> Apply changes
          </button>
          <button type="button" className="btn btn-sm" onClick={onDuplicate}><I.copy size={14} /> Duplicate</button>
          <button type="button" className="btn btn-sm btn-ghost btn-danger ml-auto" onClick={onDelete}><I.trash size={14} /> Delete</button>
        </div>
      )}
      <p className="text-[11px] text-ink-4">The backend re-validates every configuration on save and again before execution.</p>
    </form>
  );
}
