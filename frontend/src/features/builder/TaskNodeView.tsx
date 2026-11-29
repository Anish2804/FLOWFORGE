import { Handle, Position, type NodeProps } from "@xyflow/react";
import { memo } from "react";
import { I } from "../../components/icons";
import { StatusGlyph, statusLabel } from "../../components/ui";
import { formatDuration } from "../../lib/format";
import type { TaskType } from "../../types/api";
import { TYPE_ACCENT, TYPE_LABEL, type TaskNode } from "./graph";

export const TYPE_ICON: Record<TaskType, (p: { size?: number }) => React.ReactElement> = {
  DATA_READ: I.read,
  DATA_VALIDATE: I.shield,
  DATA_TRANSFORM: I.transform,
  DATA_DEDUPLICATE: I.dedupe,
  DATA_EXPORT: I.exportFile,
  HTTP_REQUEST: I.globe,
  DELAY: I.hourglass,
  PYTHON_OPERATION: I.fn,
};

/**
 * A task as a drafted "ticket": type spine on the left, name, and — during an execution —
 * the persisted state (glyph + label), worker, retries and duration. Memoised: React Flow only
 * re-renders a node when its data object changes, and the builder keeps unchanged nodes stable.
 */
function TaskNodeViewImpl({ data, selected }: NodeProps<TaskNode>) {
  const run = data.run;
  const Icon = TYPE_ICON[data.task_type];
  const s = run?.status;
  return (
    <div className="ff-node" data-s={s} data-selected={selected || undefined} data-invalid={data.invalid ? true : undefined}
      title={data.invalid ?? undefined}>
      <Handle type="target" position={Position.Left} />
      <span className="ff-node-spine" style={{ background: TYPE_ACCENT[data.task_type] }} />
      <div className="flex items-center gap-2">
        <span className="shrink-0" style={{ color: TYPE_ACCENT[data.task_type] }}><Icon size={14} /></span>
        <span className="ff-node-name min-w-0 flex-1 truncate text-[13px] font-semibold text-ink">{data.name}</span>
        {s && <span className="shrink-0" style={{ color: "var(--s)" }} aria-label={statusLabel(s)}><StatusGlyph status={s} size={13} /></span>}
      </div>
      <div className="num mt-1 flex items-center justify-between gap-2 text-[10.5px] text-ink-3">
        {run ? (
          <>
            <span className="truncate" style={{ color: "color-mix(in oklab, var(--s) 80%, var(--ink))" }}>{statusLabel(run.status)}{run.worker_id ? ` · ${run.worker_id}` : ""}</span>
            <span className="shrink-0">
              {run.retry_count > 0 && <span className="mr-1.5 text-st-retrying">↻{run.retry_count}</span>}
              {formatDuration(run.duration_ms)}
            </span>
          </>
        ) : (
          <>
            <span className="truncate">{TYPE_LABEL[data.task_type]}</span>
            <span className="shrink-0">{data.timeout_seconds}s · ↻{data.max_retries}</span>
          </>
        )}
      </div>
      {data.invalid && <div className="mt-1 truncate text-[10.5px] text-st-failed">{data.invalid}</div>}
      {s === "RUNNING" && <span className="ff-node-progress" aria-hidden="true"><span className="ff-travel" /></span>}
      <Handle type="source" position={Position.Right} />
    </div>
  );
}

export const TaskNodeView = memo(TaskNodeViewImpl);
