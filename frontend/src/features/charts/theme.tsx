// Chart tokens (reference data-viz palette, light surface).
export const CHART = {
  grid: "#e7e7e7",
  axis: "#c2c2c2",
  ink2: "#666666",
  surface: "#ffffff",
  series: ["#257de0", "#f47230"], // categorical slots 1-2, fixed order
  status: { COMPLETED: "#0aac23", FAILED: "#dc3c3d", CANCELLED: "#9ca3af", RUNNING: "#257de0" } as Record<string, string>,
};

export const MODE_COLOR: Record<string, string> = { PARALLEL: CHART.series[0], SEQUENTIAL: CHART.series[1] };

export const axisProps = {
  stroke: CHART.axis,
  tick: { fill: CHART.ink2, fontSize: 11 },
  tickLine: false,
} as const;

/** Legend text stays in the neutral ink; the swatch carries series identity. */
export const legendProps = {
  iconType: "square",
  wrapperStyle: { fontSize: 12 },
  formatter: (value: string) => <span style={{ color: CHART.ink2 }}>{value}</span>,
} as const;

export const tooltipStyle = {
  contentStyle: { fontSize: 12, borderRadius: 6, borderColor: "#e2e8f0" },
  labelStyle: { color: "#334155", fontWeight: 600 },
} as const;
