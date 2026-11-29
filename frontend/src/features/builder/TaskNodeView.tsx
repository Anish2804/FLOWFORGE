import { Handle, Position, type NodeProps } from "@xyflow/react";
import { memo } from "react";
import { StatusBadge } from "../../components/ui";
import { formatDuration } from "../../lib/format";
import { TYPE_ACCENT, TYPE_LABEL, type TaskNode } from "./graph";

function TaskNodeViewImpl({ data, selected }: NodeProps<TaskNode>) {
  const run = data.run;
  const border = data.invalid ? "border-red-400" : selected ? "border-indigo-500" : "border-slate-300";
  return (
    <div
      className={`w-[220px] rounded-md border bg-white shadow-sm ${border} ${selected ? "ring-2 ring-indigo-200" : ""}`}
      title={data.invalid ?? undefined}
    >
      <Handle type="target" position={Position.Left} className="!h-2.5 !w-2.5 !bg-slate-400" />
      <div className="h-1 rounded-t-md" style={{ background: TYPE_ACCENT[data.task_type] }} />
      <div className="px-2.5 py-1.5">
        <div className="flex items-center justify-between gap-2">
          <div className="truncate text-[13px] font-semibold text-slate-800">{data.name}</div>
          {run && <StatusBadge status={run.status} />}
        </div>
        <div className="mt-0.5 flex items-center justify-between text-[11px] text-slate-500">
          <span>{TYPE_LABEL[data.task_type]}</span>
          {run ? (
            <span className="tabular-nums" title={run.worker_id ?? undefined}>
              {run.retry_count > 0 && <span className="mr-1.5 text-amber-600">↻{run.retry_count}</span>}
              {formatDuration(run.duration_ms)}
            </span>
          ) : (
            <span>retries ≤ {data.max_retries}</span>
          )}
        </div>
        {data.invalid && <div className="mt-0.5 truncate text-[11px] text-red-600">{data.invalid}</div>}
      </div>
      <Handle type="source" position={Position.Right} className="!h-2.5 !w-2.5 !bg-indigo-500" />
    </div>
  );
}

export const TaskNodeView = memo(TaskNodeViewImpl);
