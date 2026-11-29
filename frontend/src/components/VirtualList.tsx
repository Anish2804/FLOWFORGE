import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";

/**
 * Fixed-row-height windowed list (no dependency). Only the visible rows (+ overscan) are in the DOM,
 * so a 1,000-line log or a 500-task execution costs the same to render as 30 rows.
 */
export function VirtualList<T>({ items, rowHeight, height, renderRow, overscan = 8, follow = false, className = "", ariaLabel, role = "list", getKey }: {
  items: T[];
  rowHeight: number;
  height: number | string;
  renderRow: (item: T, index: number) => ReactNode;
  overscan?: number;
  /** keep the view pinned to the newest row while the user is at the bottom */
  follow?: boolean;
  className?: string;
  ariaLabel?: string;
  role?: string;
  getKey: (item: T, index: number) => string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewport, setViewport] = useState(400);
  const pinned = useRef(true);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setViewport(el.clientHeight));
    ro.observe(el);
    setViewport(el.clientHeight);
    return () => ro.disconnect();
  }, []);

  const onScroll = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    setScrollTop(el.scrollTop);
    pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < rowHeight * 2;
  }, [rowHeight]);

  useEffect(() => {
    const el = ref.current;
    if (follow && el && pinned.current) el.scrollTop = el.scrollHeight;
  }, [items.length, follow]);

  const total = items.length * rowHeight;
  const start = Math.max(0, Math.floor(scrollTop / rowHeight) - overscan);
  const end = Math.min(items.length, Math.ceil((scrollTop + viewport) / rowHeight) + overscan);
  const rows: ReactNode[] = [];
  for (let i = start; i < end; i++) {
    rows.push(
      <div key={getKey(items[i], i)} role={role === "list" ? "listitem" : undefined}
        style={{ position: "absolute", top: i * rowHeight, left: 0, right: 0, height: rowHeight }}>
        {renderRow(items[i], i)}
      </div>,
    );
  }
  return (
    <div ref={ref} onScroll={onScroll} className={`relative overflow-auto ${className}`} style={{ height }}
      role={role} aria-label={ariaLabel} tabIndex={0}>
      <div style={{ height: total, position: "relative", minWidth: "100%" }}>{rows}</div>
    </div>
  );
}
