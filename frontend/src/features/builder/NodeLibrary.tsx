import { memo, type DragEvent } from "react";
import type { TaskType, TaskTypeInfo } from "../../types/api";
import { TYPE_ACCENT, TYPE_GROUPS, TYPE_LABEL } from "./graph";
import { TYPE_ICON } from "./TaskNodeView";

export const DRAG_MIME = "application/x-flowforge-task-type";

function onDragStart(e: DragEvent, t: TaskType) {
  e.dataTransfer.setData(DRAG_MIME, t);
  e.dataTransfer.effectAllowed = "move";
}

export const NodeLibrary = memo(function NodeLibrary({ catalog, onAdd, disabled, compact = false }: {
  catalog: TaskTypeInfo[] | undefined; onAdd: (t: TaskType) => void; disabled?: boolean; compact?: boolean;
}) {
  const describe = (t: TaskType) => catalog?.find((c) => c.task_type === t)?.description ?? "";
  if (compact) {
    return (
      <ul className="flex flex-col items-center gap-1.5">
        {TYPE_GROUPS.flatMap((g, gi) => [
          ...(gi > 0 ? [<li key={`sep-${g.label}`} className="my-1 h-px w-6 bg-line" aria-hidden="true" />] : []),
          ...g.types.map((t) => {
            const Icon = TYPE_ICON[t];
            return (
              <li key={t}>
                <button type="button" draggable={!disabled} disabled={disabled} onDragStart={(e) => onDragStart(e, t)} onClick={() => onAdd(t)}
                  title={`${TYPE_LABEL[t]} — ${describe(t)}`} aria-label={`Add ${TYPE_LABEL[t]}`}
                  className="flex h-9 w-9 cursor-grab items-center justify-center rounded-lg transition-colors hover:bg-raised active:cursor-grabbing disabled:opacity-40"
                  style={{ color: TYPE_ACCENT[t], background: `color-mix(in oklab, ${TYPE_ACCENT[t]} 12%, transparent)` }}>
                  <Icon size={16} />
                </button>
              </li>
            );
          }),
        ])}
      </ul>
    );
  }
  return (
    <div className="space-y-5">
      {TYPE_GROUPS.map((g) => (
        <section key={g.label} aria-label={g.label}>
          <div className="eyebrow mb-2 text-[9.5px]">{g.label}</div>
          <ul className="space-y-1">
            {g.types.map((t) => {
              const Icon = TYPE_ICON[t];
              return (
                <li key={t}>
                  <button type="button" draggable={!disabled} disabled={disabled}
                    onDragStart={(e) => onDragStart(e, t)} onClick={() => onAdd(t)}
                    title="Drag onto the canvas, or click to add"
                    className="group flex w-full cursor-grab items-start gap-2.5 rounded-lg border border-transparent px-2 py-2 text-left transition-colors hover:border-line hover:bg-raised active:cursor-grabbing disabled:cursor-not-allowed disabled:opacity-40">
                    <span className="mt-px flex h-6 w-6 shrink-0 items-center justify-center rounded-md"
                      style={{ color: TYPE_ACCENT[t], background: `color-mix(in oklab, ${TYPE_ACCENT[t]} 13%, transparent)` }}>
                      <Icon size={14} />
                    </span>
                    <span className="min-w-0">
                      <span className="block text-[13px] font-medium text-ink">{TYPE_LABEL[t]}</span>
                      <span className="line-clamp-2 block text-[11.5px] leading-snug text-ink-3">{describe(t)}</span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </div>
  );
});
