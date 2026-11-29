// FlowForge icon set: 16px grid, 1.5 stroke, round joins, currentColor. Hand-drawn to share one
// geometry with the canvas (nodes are circles, dependencies are orthogonal pipes).
import type { SVGProps } from "react";

type P = SVGProps<SVGSVGElement> & { size?: number };

function Svg({ size = 16, children, ...rest }: P) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.5}
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false" {...rest}>
      {children}
    </svg>
  );
}

export const I = {
  overview: (p: P) => <Svg {...p}><path d="M2.5 13.5h11" /><path d="M4 11V8" /><path d="M7 11V4.5" /><path d="M10 11V6.5" /><path d="M13 11V3" /></Svg>,
  workflows: (p: P) => <Svg {...p}><circle cx="3.5" cy="8" r="1.75" /><circle cx="12.5" cy="3.5" r="1.75" /><circle cx="12.5" cy="12.5" r="1.75" /><path d="M5.25 8H8v-4.5h2.75M8 8v4.5h2.75" /></Svg>,
  executions: (p: P) => <Svg {...p}><path d="M2.5 4h4" /><path d="M5 8h6" /><path d="M8 12h5.5" /><path d="M2.5 2v12" strokeOpacity=".45" /></Svg>,
  workers: (p: P) => <Svg {...p}><rect x="2.5" y="2.5" width="11" height="4.5" rx="1.25" /><rect x="2.5" y="9" width="11" height="4.5" rx="1.25" /><path d="M5 4.75h.01M5 11.25h.01" strokeWidth={2} /></Svg>,
  evidence: (p: P) => <Svg {...p}><path d="M3 13.5V2.5h7l3 3v8z" /><path d="M10 2.5v3h3" /><path d="m5.5 9.5 1.75 1.75L10.5 8" /></Svg>,
  plus: (p: P) => <Svg {...p}><path d="M8 3v10M3 8h10" /></Svg>,
  search: (p: P) => <Svg {...p}><circle cx="7" cy="7" r="4.25" /><path d="m10.25 10.25 3.25 3.25" /></Svg>,
  upload: (p: P) => <Svg {...p}><path d="M8 10.5V2.75M5 5.5l3-3 3 3" /><path d="M2.75 10.5v2.75h10.5V10.5" /></Svg>,
  download: (p: P) => <Svg {...p}><path d="M8 2.75v7.75M5 7.5l3 3 3-3" /><path d="M2.75 10.5v2.75h10.5V10.5" /></Svg>,
  copy: (p: P) => <Svg {...p}><rect x="5.5" y="5.5" width="8" height="8" rx="1.5" /><path d="M10.5 5.5V3.75c0-.7-.55-1.25-1.25-1.25h-5.5c-.7 0-1.25.55-1.25 1.25v5.5c0 .7.55 1.25 1.25 1.25H5.5" /></Svg>,
  trash: (p: P) => <Svg {...p}><path d="M2.75 4.25h10.5M6.25 4.25V2.75h3.5v1.5M4 4.25l.6 9h6.8l.6-9" /></Svg>,
  edit: (p: P) => <Svg {...p}><path d="M10.5 2.75 13.25 5.5 6 12.75H3.25V10z" /></Svg>,
  more: (p: P) => <Svg {...p}><path d="M3.5 8h.01M8 8h.01M12.5 8h.01" strokeWidth={2.4} /></Svg>,
  play: (p: P) => <Svg {...p}><path d="M4.5 3v10l8-5z" fill="currentColor" stroke="none" /></Svg>,
  check: (p: P) => <Svg {...p}><path d="m3.25 8.5 3 3 6.5-7" /></Svg>,
  x: (p: P) => <Svg {...p}><path d="m4 4 8 8M12 4l-8 8" /></Svg>,
  refresh: (p: P) => <Svg {...p}><path d="M13 5.5A5.25 5.25 0 0 0 3.2 6M3 10.5A5.25 5.25 0 0 0 12.8 10" /><path d="M13.25 2.5v3h-3M2.75 13.5v-3h3" /></Svg>,
  layout: (p: P) => <Svg {...p}><rect x="2" y="2.5" width="4" height="3" rx=".75" /><rect x="10" y="2.5" width="4" height="3" rx=".75" /><rect x="10" y="10.5" width="4" height="3" rx=".75" /><path d="M6 4h4M8 4v8h2" /></Svg>,
  fit: (p: P) => <Svg {...p}><path d="M2.5 6V2.5H6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10" /></Svg>,
  save: (p: P) => <Svg {...p}><path d="M3 2.5h8l2.5 2.5v8.5H3z" /><path d="M5.5 2.5v3h4.5v-3M5.5 13.5V9.5h5v4" /></Svg>,
  validate: (p: P) => <Svg {...p}><path d="M8 2 13 4v4c0 3-2.2 5-5 6-2.8-1-5-3-5-6V4z" /><path d="m5.75 8 1.6 1.6L10.5 6.5" /></Svg>,
  sun: (p: P) => <Svg {...p}><circle cx="8" cy="8" r="2.75" /><path d="M8 1.5v1.25M8 13.25v1.25M1.5 8h1.25M13.25 8h1.25M3.4 3.4l.9.9M11.7 11.7l.9.9M3.4 12.6l.9-.9M11.7 4.3l.9-.9" /></Svg>,
  moon: (p: P) => <Svg {...p}><path d="M13.25 9.5A5.5 5.5 0 0 1 6.5 2.75a5.5 5.5 0 1 0 6.75 6.75z" /></Svg>,
  system: (p: P) => <Svg {...p}><rect x="2" y="3" width="12" height="8" rx="1.25" /><path d="M5.5 13.5h5M8 11v2.5" /></Svg>,
  chevronRight: (p: P) => <Svg {...p}><path d="m6 3.5 4.5 4.5L6 12.5" /></Svg>,
  chevronDown: (p: P) => <Svg {...p}><path d="M3.5 6 8 10.5 12.5 6" /></Svg>,
  arrowRight: (p: P) => <Svg {...p}><path d="M2.75 8h10.5M9.25 4l4 4-4 4" /></Svg>,
  external: (p: P) => <Svg {...p}><path d="M9.5 2.75h3.75V6.5M13.25 2.75 7.5 8.5" /><path d="M11.5 9.5v3.75h-8.75V4.5H6.5" /></Svg>,
  keyboard: (p: P) => <Svg {...p}><rect x="1.75" y="4" width="12.5" height="8" rx="1.5" /><path d="M4.5 6.75h.01M7 6.75h.01M9.5 6.75h.01M12 6.75h.01M5 9.5h6" /></Svg>,
  menu: (p: P) => <Svg {...p}><path d="M2.5 4.5h11M2.5 8h11M2.5 11.5h11" /></Svg>,
  alert: (p: P) => <Svg {...p}><path d="M8 2.25 14.25 13.5H1.75z" /><path d="M8 6.5v3M8 11.6h.01" /></Svg>,
  clock: (p: P) => <Svg {...p}><circle cx="8" cy="8" r="5.75" /><path d="M8 4.75V8l2.25 1.5" /></Svg>,
  plug: (p: P) => <Svg {...p}><path d="M6 2.5v3M10 2.5v3M4.5 5.5h7v2.25a3.5 3.5 0 0 1-7 0zM8 11.25v2.25" /></Svg>,
  pulse: (p: P) => <Svg {...p}><path d="M1.75 8.5h2.75l1.5-4 2.5 7.5 1.75-5 1 1.5h3" /></Svg>,
  layers: (p: P) => <Svg {...p}><path d="M8 2.25 14 5.5 8 8.75 2 5.5z" /><path d="m2 8.5 6 3.25 6-3.25" /><path d="m2 11.25 6 2.5 6-2.5" strokeOpacity=".55" /></Svg>,
  link: (p: P) => <Svg {...p}><path d="M6.75 9.25a2.75 2.75 0 0 0 3.9 0l2-2a2.75 2.75 0 0 0-3.9-3.9l-.5.5" /><path d="M9.25 6.75a2.75 2.75 0 0 0-3.9 0l-2 2a2.75 2.75 0 0 0 3.9 3.9l.5-.5" /></Svg>,
  unlink: (p: P) => <Svg {...p}><path d="m9.4 5.1 1.1-1.1a2.6 2.6 0 0 1 3.6 3.6l-1.1 1.1M6.6 10.9l-1.1 1.1a2.6 2.6 0 0 1-3.6-3.6L3 7.3" /><path d="M2.5 2.5l11 11" /></Svg>,
  stop: (p: P) => <Svg {...p}><rect x="4" y="4" width="8" height="8" rx="1.5" fill="currentColor" stroke="none" /></Svg>,
  sidebar: (p: P) => <Svg {...p}><rect x="2" y="2.75" width="12" height="10.5" rx="1.5" /><path d="M6 2.75v10.5" /></Svg>,
  // task-type glyphs
  read: (p: P) => <Svg {...p}><path d="M4 2.5h5.5L12 5v8.5H4z" /><path d="M6 8.5h4M6 11h4" /></Svg>,
  shield: (p: P) => <Svg {...p}><path d="M8 2 13 4v4c0 3-2.2 5-5 6-2.8-1-5-3-5-6V4z" /><path d="m5.75 8 1.6 1.6L10.5 6.5" /></Svg>,
  transform: (p: P) => <Svg {...p}><path d="M2.5 5h8.5M8.5 2.5 11 5 8.5 7.5" /><path d="M13.5 11H5M7.5 8.5 5 11l2.5 2.5" /></Svg>,
  dedupe: (p: P) => <Svg {...p}><rect x="2.5" y="2.5" width="7" height="7" rx="1.25" /><rect x="6.5" y="6.5" width="7" height="7" rx="1.25" strokeDasharray="2 2" /></Svg>,
  exportFile: (p: P) => <Svg {...p}><path d="M9.5 2.5H4v11h8V5z" /><path d="M8 7v4.5M6 9.5l2 2 2-2" /></Svg>,
  globe: (p: P) => <Svg {...p}><circle cx="8" cy="8" r="5.75" /><path d="M2.25 8h11.5M8 2.25c1.6 1.7 2.4 3.6 2.4 5.75S9.6 12.05 8 13.75C6.4 12.05 5.6 10.15 5.6 8S6.4 3.95 8 2.25" /></Svg>,
  hourglass: (p: P) => <Svg {...p}><path d="M4 2.5h8M4 13.5h8M5 2.5c0 3 6 3 6 5.5s-6 2.5-6 5.5M11 2.5c0 3-6 3-6 5.5s6 2.5 6 5.5" /></Svg>,
  fn: (p: P) => <Svg {...p}><path d="M5.5 2.75c-1.4 0-2 .6-2 2v1.5c0 .9-.4 1.5-1.25 1.75.85.25 1.25.85 1.25 1.75v1.5c0 1.4.6 2 2 2M10.5 2.75c1.4 0 2 .6 2 2v1.5c0 .9.4 1.5 1.25 1.75-.85.25-1.25.85-1.25 1.75v1.5c0 1.4-.6 2-2 2" /><path d="M6.5 8h3" /></Svg>,
};

/** The FlowForge mark: one ember source forking into two dependents. */
export function BrandMark({ size = 22 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
      <rect width="32" height="32" rx="8" fill="var(--ink)" />
      <path d="M10 16 L21 9.5 M10 16 L21 22.5" stroke="var(--surface)" strokeWidth="2.2" strokeLinecap="round" />
      <circle cx="10" cy="16" r="4" fill="var(--ember)" />
      <circle cx="22" cy="9.5" r="3" fill="var(--ink)" stroke="var(--surface)" strokeWidth="2" />
      <circle cx="22" cy="22.5" r="3" fill="var(--ink)" stroke="var(--surface)" strokeWidth="2" />
    </svg>
  );
}
