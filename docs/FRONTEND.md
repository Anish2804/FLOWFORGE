# Frontend — design system, interaction model and performance

The FlowForge UI is React 19 + TypeScript + Vite + Tailwind CSS 4, with React Flow for the canvas and
Recharts for the dashboard charts. No other runtime dependency was added for the redesign: icons, the
virtual list, dialogs, menus, toasts and the timeline are small in-repo components.

## Design direction: "drafting table"

FlowForge is an engineering instrument. Its users reason about dependency graphs, concurrency and
evidence, so the visual language borrows from engineering drawings and lab ledgers rather than from
generic dark dashboards:

| Decision | Why |
|---|---|
| Warm paper surfaces (`#F3F0E8`) and charcoal ink; a warm graphite dark theme (`#141311`), never pure black | Long reading sessions; a calm field that lets state colours carry meaning. Both themes are first-class and follow the OS unless the user picks one. |
| One brand accent, **ember** (`#C8461B`) | "Forge". Used for the brand mark, primary actions, focus rings and the active-navigation tick only. |
| Instrument Serif for titles, IBM Plex Sans for UI, IBM Plex Mono for every measured number, ID and timestamp | Editorial hierarchy for headings; a ledger feel for figures, with tabular numerals so live values do not jitter. |
| Status vocabulary = colour **+ glyph + label** | Execution states are never encoded by colour alone (dashed ring = pending, ring+dot = ready, half-filled = queued, spinning arc = running, ↻ = retrying, ✓ = completed, ✕ = failed, dashed/minus = skipped, slash = cancelled). |
| Low-chroma task-type accents | Type colours (Read CSV, Transform …) are muted so they never compete with execution-state colours on the canvas. |
| Brand mark: one ember source forking into two dependents | A literal DAG fork; the same geometry (circles + orthogonal pipes) is used by the icons, the empty-state drawings and the canvas edges. |

Tokens live in `src/index.css` as CSS custom properties (`--bg`, `--surface`, `--ink-*`, `--ember`,
`--st-*` status colours, `--cat-*` chart series) and are exposed to Tailwind through `@theme inline`,
so components use `bg-surface`, `text-ink-3`, `border-line` rather than per-component colours.
Dark mode redefines the same tokens (system preference, plus an explicit Light/Dark/System switch
stored in `localStorage`, applied before first paint).

### Colour validation

Chart colours were checked with a palette validator (lightness band, chroma floor, colour-vision-
deficiency separation, normal-vision separation, contrast against the chart surface) in both modes:

| Pair | Light | Dark | Result |
|---|---|---|---|
| Parallel vs sequential series | `#C8461B` / `#2563A8` | `#E8703F` / `#5B97E6` | pass |
| Completed vs failed | `#1E9A7C` / `#B0243C` | `#38B39B` / `#E2475E` | pass (lightness-separated, so red/green CVD readers can still tell them apart) |

Legends and values use neutral ink; the coloured swatch carries identity.

## Screens

| Screen | What it is designed to communicate |
|---|---|
| **Overview** | The title is a sentence generated from live data ("2 executions in flight across 10 workers"). A single composed ledger strip (success rate as a large serif figure + four supporting figures), hourly outcomes, a **worker floor** (one cell per real worker: busy / idle / offline), task throughput, a task-state ledger, recent activity as a timeline, wall time by mode, and system health. |
| **Workflows** | Search (`/` focuses it), status filter chips, task count with relative size, status, last run, updated/version; open + an overflow menu (edit, duplicate, export, delete with an accessible confirmation dialog). Rows become cards on phones. |
| **Builder** | Drafting canvas (dot grid), task "tickets" with a type spine, orthogonal dependency "pipework" whose style encodes progress (satisfied = green, data flowing into a running task = animated blue dashes, blocked by a failure = red dotted, skipped = faded), grouped task library with a compact icon mode, inspector, context menus, keyboard shortcuts, minimap, fit view, auto-layout, validation with click-to-locate errors, save/load, import/export, mode + concurrency selection, unsaved-change guard. The app rail collapses to icons on this route to give the canvas room. |
| **Execution** | Progress ledger by task state, live elapsed time, workers used, attempts/retries, failures. **Timeline** = one lane per worker, one bar per persisted attempt (claim → finish), with a concurrency curve derived from the attempts; this is where parallel, distributed execution becomes visible. **Tasks** = virtualised table with filters and a drawer (attempts, result JSON, error, upstream tasks, lease/heartbeat). **Logs** = virtualised console with level/text filters and follow mode. |
| **Workers** | A "floor" of worker tiles: identity, host/PID, state, heartbeat freshness against the real offline threshold (`offline_after_seconds` from the API), completed/failed/attempts, share of work; fleet utilisation; table view. |
| **Benchmarks** | An evidence ledger of the five fixed targets. Each row shows **Required** (dashed outline) beside **Measured** (solid), a bullet chart with the target line, the verdict re-computed from the measurement and checked against the verdict the benchmark recorded (a mismatch is flagged), the full run history including failed runs, the evidence file and the measurement time. Raw timings of every sequential/parallel run are plotted, not just medians. |

Every number on every screen comes from the API (PostgreSQL); nothing is simulated. When data is
missing the UI says so ("Not measured yet", designed empty states with a small DAG drawing).

## States

Skeletons for first loads; designed empty states (empty library, no executions, no workers, no
benchmark runs, nothing selected); inline errors with API error details; a **connection banner**
when two consecutive requests cannot reach the API ("Retrying automatically with back-off — showing
the last data received"), and a toast when it reconnects; validation errors per field; failed and
cancelled executions get an explanatory alert; success is confirmed by toasts.

## Accessibility

Semantic landmarks, a skip link, visible focus rings (ember), native `<dialog>` for modals (focus
trap + Esc), menus and tabs with arrow-key navigation, `aria-*` on progress bars, meters and status
ledgers, labels on every control, status never conveyed by colour alone, `prefers-reduced-motion`
honoured, keyboard shortcuts listed in a dialog (`?`).

## Performance engineering

| Concern | What the code does |
|---|---|
| Bundle | Every route is a lazy chunk; React Flow and Recharts load only on the pages that use them. No icon or UI library added. |
| Re-renders | `usePolling` keeps the previous object when a response is byte-identical, so unchanged polls cause no React update. Task nodes are memoised and the builder keeps node objects identical unless that task's persisted state changed; edge objects are cached and rebuilt only when their state class changes (not on every drag frame). The live elapsed clock re-renders only itself. |
| Canvas | `onlyRenderVisibleElements` above 80 nodes; CSS-only animations (dash offset on flowing edges, a small travelling bar on running nodes); SVG-attribute colours read once per theme. |
| Lists | Logs and task tables use a dependency-free fixed-row virtual list; only visible rows are in the DOM. |
| Network | No overlapping requests; polling pauses in hidden tabs and refreshes on return; exponential back-off (to 30 s) on failure; polling stops when an execution is terminal; the overview and executions list poll fast only while something is running; logs are fetched incrementally (only rows after those already loaded); one shared `/health` poll for the whole app. |
| Memory | All intervals, listeners and observers are cleaned up on unmount. |

### Measured (headless Chromium on the development laptop, Vite dev build)

Probe: `requestAnimationFrame` frame intervals while Playwright drives the interaction on the
**150-task / 263-dependency** benchmark workflow (all 150 nodes rendered at fit view).

| Interaction | Frames | Median frame | p95 | Frames > 50 ms |
|---|---|---|---|---|
| Pan (drag canvas) | 60 | 16.7 ms | 16.7 ms | 0 |
| Zoom (40 wheel steps) | 262 | 16.7 ms | 16.8 ms | 0 |
| Drag one node | 50 | 16.7 ms | 16.7 ms | 0 |
| Select node + open inspector | 48 | 16.7 ms | 16.8 ms | 0 |
| Live execution of all 150 tasks, overlay polling (4 s) | 237 | 16.7 ms | 16.7 ms | 0 |

During that 8.8 s execution the page issued 10 execution and 6 task-list requests (polling stops
the moment the execution is terminal: 0 execution requests in the following 5 s). JS heap after the
run: 32 MB. These are single-machine, headless measurements; they show the canvas stays at the display
frame rate at the 100+ task target, not a universal guarantee.

Production build sizes are listed in [PROJECT_STATUS.md](../PROJECT_STATUS.md).
