import { useMemo } from "react";
import { useResolvedTheme } from "../../hooks/useTheme";

// Recharts draws SVG with literal colours, so chart tokens are read from the CSS custom properties
// and re-read whenever the resolved theme changes. Categorical/status pairs were validated
// (lightness band, chroma floor, CVD separation, contrast) in both modes.
const read = (name: string, fallback: string) => {
  if (typeof window === "undefined") return fallback;
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
};

export interface ChartTheme {
  grid: string;
  axis: string;
  ink: string;
  ink2: string;
  ink3: string;
  surface: string;
  sunken: string;
  parallel: string;
  sequential: string;
  status: Record<string, string>;
}

export function useChartTheme(): ChartTheme {
  const mode = useResolvedTheme();
  return useMemo(() => ({
    grid: read("--line", "#e0dacd"),
    axis: read("--line-strong", "#cbc3b2"),
    ink: read("--ink", "#1d1b17"),
    ink2: read("--ink-2", "#4d483f"),
    ink3: read("--ink-3", "#736c5f"),
    surface: read("--surface", "#fbf9f4"),
    sunken: read("--sunken", "#ebe7dd"),
    parallel: read("--cat-1", "#c8461b"),
    sequential: read("--cat-2", "#2563a8"),
    status: {
      COMPLETED: read("--st-completed", "#1e9a7c"),
      FAILED: read("--st-failed", "#b0243c"),
      CANCELLED: read("--st-cancelled", "#6b6558"),
      RUNNING: read("--st-running", "#2459d0"),
    },
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [mode]);
}

export const modeColor = (t: ChartTheme, mode: string) => (mode === "PARALLEL" ? t.parallel : t.sequential);

export const axisProps = (t: ChartTheme) => ({
  stroke: t.axis,
  tick: { fill: t.ink3, fontSize: 11, fontFamily: "IBM Plex Mono, monospace" },
  tickLine: false,
}) as const;

export const tooltipProps = (t: ChartTheme) => ({
  contentStyle: {
    fontSize: 12, borderRadius: 8, border: `1px solid ${t.grid}`, background: t.surface, color: t.ink,
    boxShadow: "0 8px 24px -12px rgba(0,0,0,.3)",
  },
  labelStyle: { color: t.ink, fontWeight: 600, marginBottom: 2 },
  itemStyle: { color: t.ink2 },
  cursor: { fill: t.sunken, opacity: 0.6 },
}) as const;

/** Legend text stays in the neutral ink; the swatch carries series identity. */
export const legendProps = (t: ChartTheme) => ({
  iconType: "square",
  iconSize: 9,
  wrapperStyle: { fontSize: 12 },
  formatter: (value: string) => <span style={{ color: t.ink2 }}>{value}</span>,
}) as const;
