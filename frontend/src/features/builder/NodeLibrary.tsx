import type { DragEvent } from "react";
import { TASK_TYPES, type TaskType, type TaskTypeInfo } from "../../types/api";
import { TYPE_ACCENT, TYPE_LABEL } from "./graph";

export const DRAG_MIME = "application/x-flowforge-task-type";

export function NodeLibrary({ catalog, onAdd }: { catalog: TaskTypeInfo[] | undefined; onAdd: (t: TaskType) => void }) {
  const describe = (t: TaskType) => catalog?.find((c) => c.task_type === t)?.description ?? "";
  const onDragStart = (e: DragEvent, t: TaskType) => {
    e.dataTransfer.setData(DRAG_MIME, t);
    e.dataTransfer.effectAllowed = "move";
  };
  return (
    <div className="space-y-1.5">
      <div className="label">Node library</div>
      {TASK_TYPES.map((t) => (
        <button
          key={t}
          type="button"
          draggable
          onDragStart={(e) => onDragStart(e, t)}
          onClick={() => onAdd(t)}
          className="flex w-full cursor-grab items-start gap-2 rounded-md border border-slate-200 bg-white px-2 py-1.5 text-left hover:border-slate-300 hover:bg-slate-50 active:cursor-grabbing"
          title="Drag onto the canvas, or click to add"
        >
          <span className="mt-1 h-2.5 w-2.5 shrink-0 rounded-sm" style={{ background: TYPE_ACCENT[t] }} />
          <span>
            <span className="block text-[13px] font-medium text-slate-800">{TYPE_LABEL[t]}</span>
            <span className="block text-[11px] leading-snug text-slate-500">{describe(t)}</span>
          </span>
        </button>
      ))}
    </div>
  );
}
