import { useEffect, useMemo, useState } from "react";
import type { Json, TaskTypeInfo } from "../../types/api";
import { DEFAULT_CONFIG, TYPE_LABEL, type TaskNodeData } from "./graph";

const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9 _\-.]{0,99}$/;

interface Props {
  data: TaskNodeData;
  catalog: TaskTypeInfo[] | undefined;
  existingNames: string[];
  readOnly: boolean;
  onApply: (patch: Partial<TaskNodeData>) => void;
  onDelete: () => void;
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

export function ConfigPanel({ data, catalog, existingNames, readOnly, onApply, onDelete }: Props) {
  const [name, setName] = useState(data.name);
  const [timeout, setTimeoutValue] = useState(String(data.timeout_seconds));
  const [retries, setRetries] = useState(String(data.max_retries));
  const [configText, setConfigText] = useState(JSON.stringify(data.configuration, null, 2));

  useEffect(() => {
    setName(data.name);
    setTimeoutValue(String(data.timeout_seconds));
    setRetries(String(data.max_retries));
    setConfigText(JSON.stringify(data.configuration, null, 2));
  }, [data]);

  const info = catalog?.find((c) => c.task_type === data.task_type);
  const fields = useMemo(() => schemaFields(info), [info]);

  const problems: string[] = [];
  let parsed: Json | null = null;
  try {
    const value: unknown = JSON.parse(configText);
    if (value && typeof value === "object" && !Array.isArray(value)) parsed = value as Json;
    else problems.push("Configuration must be a JSON object");
  } catch (e) {
    problems.push(`Invalid JSON: ${(e as Error).message}`);
  }
  if (!NAME_RE.test(name)) problems.push("Name: letters, digits, space, _ - . (max 100), must start alphanumeric");
  if (name !== data.name && existingNames.includes(name)) problems.push("Another task already uses this name");
  const t = Number(timeout);
  const r = Number(retries);
  if (!Number.isInteger(t) || t < 1 || t > 3600) problems.push("Timeout must be 1–3600 seconds");
  if (!Number.isInteger(r) || r < 0 || r > 10) problems.push("Max retries must be 0–10");

  const dirty = name !== data.name || t !== data.timeout_seconds || r !== data.max_retries
    || configText !== JSON.stringify(data.configuration, null, 2);

  return (
    <div className="space-y-3">
      <div>
        <div className="label">Selected task</div>
        <div className="text-sm font-medium text-slate-800">{TYPE_LABEL[data.task_type]}</div>
        <div className="text-xs text-slate-500">{info?.description}</div>
      </div>
      <div>
        <label className="label" htmlFor="task-name">Name</label>
        <input id="task-name" className="input" value={name} disabled={readOnly} onChange={(e) => setName(e.target.value)} />
      </div>
      <div className="grid grid-cols-2 gap-2">
        <div>
          <label className="label" htmlFor="task-timeout">Timeout (s)</label>
          <input id="task-timeout" className="input" type="number" value={timeout} disabled={readOnly}
            onChange={(e) => setTimeoutValue(e.target.value)} />
        </div>
        <div>
          <label className="label" htmlFor="task-retries">Max retries</label>
          <input id="task-retries" className="input" type="number" value={retries} disabled={readOnly}
            onChange={(e) => setRetries(e.target.value)} />
        </div>
      </div>
      <div>
        <div className="flex items-center justify-between">
          <label className="label" htmlFor="task-config">Configuration (JSON)</label>
          {!readOnly && (
            <button type="button" className="mb-1 text-[11px] text-indigo-600 hover:underline"
              onClick={() => setConfigText(JSON.stringify(DEFAULT_CONFIG[data.task_type], null, 2))}>
              reset to example
            </button>
          )}
        </div>
        <textarea id="task-config" className="input h-48 font-mono text-xs" spellCheck={false} value={configText}
          disabled={readOnly} onChange={(e) => setConfigText(e.target.value)} />
      </div>
      {fields.length > 0 && (
        <details className="text-xs text-slate-600">
          <summary className="cursor-pointer select-none text-slate-500">Input schema fields</summary>
          <ul className="mt-1 space-y-0.5">
            {fields.map(([k, v]) => (
              <li key={k}><code className="text-slate-800">{k}</code> <span className="text-slate-500">{v}</span></li>
            ))}
          </ul>
          {info?.operations && (
            <div className="mt-2">
              <div className="font-medium text-slate-600">Registered operations</div>
              <ul>{Object.entries(info.operations).map(([op, o]) => (
                <li key={op}><code className="text-slate-800">{op}</code> — {o.description}</li>))}</ul>
            </div>
          )}
        </details>
      )}
      {problems.length > 0 && (
        <ul className="space-y-0.5 text-xs text-red-600">{problems.map((p) => <li key={p}>{p}</li>)}</ul>
      )}
      {!readOnly && (
        <div className="flex gap-2">
          <button type="button" className="btn btn-primary btn-sm" disabled={!dirty || problems.length > 0 || !parsed}
            onClick={() => parsed && onApply({ name, timeout_seconds: t, max_retries: r, configuration: parsed })}>
            Apply
          </button>
          <button type="button" className="btn btn-danger btn-sm" onClick={onDelete}>Delete task</button>
        </div>
      )}
      <p className="text-[11px] text-slate-400">The backend re-validates every configuration on save and before execution.</p>
    </div>
  );
}
