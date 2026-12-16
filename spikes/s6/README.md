# Spike S6 — a 50,000-row Songs table

Decides ADR-010 (see `ADR.md`).

**Verdict.** React Aria Components `Table` + `Virtualizer` misses three testing.md §8 budgets at 50,000 rows: scrolling, memory and responsiveness. Sorts take seconds, and every key or click takes 60–150 ms.

The fallback combines three parts:
- `@tanstack/react-virtual` for windowing;
- hand-built grid semantics and selection;
- React Aria's `useDrag` and `DropZone` for drag-and-drop.

It is 10–100× cheaper across the board.

With two rules (px-only column tracks, and no React Aria hook per row), it meets 60 Hz in every scroll test: one frame over 16.7 ms in four flings. At 144 Hz, 0.5% of slow-scroll frames and 6% of fling frames still exceed 6.9 ms.

## Environment

- **Software:** Electron 45.7.0 (Chromium 156), React 19.3.1, react-aria-components 1.23.0 (react-aria 3.54.0), `@tanstack/react-virtual` 3.15.0 (virtual-core 3.21.0), Playwright 1.66.0.
- **Machine:** CachyOS, Hyprland on Wayland, i7-9700K (8 cores), 62 GB RAM, 2560×1440 at 240 Hz.
- **Window:** 2540×1356 unless a table says otherwise. Hyprland tiles the window, so its size depends on what else is open; every result JSON records `window`.
- **Concurrency:** other agents were running Electron on the same machine.
- **Data:** generated and deterministic (`src/data.ts`, seed 6). About 25 tracks per album, diacritics in titles, and 4% CJK titles. Sort keys are precomputed the way architecture.md §11 describes.
- **Production conditions:** the page is served from a privileged `s6://` scheme with the UI window's production CSP (`style-src 'self'`) and the ADR-026 `<meta id="react-aria-pressable-style">`. No run logged a CSP violation. React sets row styles (`transform`, the `--cols` template) through the CSSOM, which `style-src 'self'` allows.

## Files

| File | What it is |
|---|---|
| `src/main.tsx` | React Aria variant: `Table` in a `Virtualizer` with `TableLayout`, `ResizableTableContainer` and `ColumnResizer`, sortable columns, `selectionMode="multiple"`, `useDragAndDrop`. It also holds the workarounds (see "React Aria problems"). Renders the fallback when `impl=tv`. |
| `src/fallback.tsx` | Fallback variant (`impl=tv`): `useVirtualizer`, a hand-built ARIA grid, the selection model and keys, a CSS-grid column template, pointer and keyboard resize, and `useDrag` per row. |
| `src/shared.tsx` | Shared by both: data, column definitions, drag payload, the Queue `DropZone`, commit and paint marks. |
| `src/data.ts` | Data generator and sort. |
| `src/metrics.ts` | In-page instruments on `window.__s6`: frame recorder, scroll drivers, input→paint latency, DOM stats, announcer reader. |
| `electron-main.mjs` | Harness main process: sandboxed window, `s6://` protocol, CSP header, `--expose-gc`. |
| `run.ts` | The full Playwright `_electron` suite; writes `out/results-<label>.json`. |
| `startup.ts` | First render and memory (PSS per process type) for each configuration. |
| `profile.ts` | CPU profile (CDP) of the load or a sort, printing the top self-time functions. |
| `package.json` | Installs the fallback dependency in `spikes/s6/node_modules` only. React and React Aria come from the root. |

### Page parameters

| Parameter | Values | Effect |
|---|---|---|
| `rows` | number (default 50000) | Row count |
| `cols` | `10` | Adds 5 columns |
| `impl` | `tv` | Fallback instead of React Aria |
| `layout` | `bounded` | React Aria with the windowing `TableLayout` subclass (workaround 3) |
| `payload` | `single` | One drag item that carries all ids, instead of one item per track |
| `fix` | `0` | Turns off React Aria workarounds 1 and 2 |
| `memo` | `0` | Rebuilds the Table's children on every render |
| `rowdrag` | `0` | Fallback without the per-row `useDrag` and drag button |
| `pxcols` | `1` | Fallback with px-only column tracks (no `fr`/`minmax`) |

## How to rerun

Do not use `npm run build` or `npm run shot`; they rebuild the app's `out/`.

```sh
cd /home/lucian/Claude/nusic
(cd spikes/s6 && npm install --ignore-scripts)          # fallback dependency only
npx vite build --config spikes/s6/vite.config.ts        # -> spikes/s6/out/renderer (S6_MINIFY=0 for profiling)
npx tsx spikes/s6/startup.ts "rows=0" "rows=20000" "rows=20000&impl=tv" "rows=50000" "rows=50000&impl=tv"
npx tsx spikes/s6/run.ts 50000 per-row rac                               # React Aria, stock layout
S6_EXTRA="layout=bounded" npx tsx spikes/s6/run.ts 50000 per-row racb    # React Aria + workaround 3
S6_EXTRA="impl=tv" npx tsx spikes/s6/run.ts 50000 per-row tv             # fallback
S6_EXTRA="impl=tv" S6_ONLY="drag and drop" npx tsx spikes/s6/run.ts 50000 single tv-single
npx tsx spikes/s6/profile.ts sort "?rows=50000"
```

- **Sections:** `S6_ONLY` takes a comma list of section names: `vsync + idle`, `scroll`, `selection`, `drag and drop`, `column resize`, `sort`, `hide + reorder columns`, `accessibility`.
- **Run one at a time.** A stale harness window skews the next run. Kill leftovers with `for p in $(pgrep -f "dist/electron .*spikes/s6/electron""-main.mjs"); do kill $p; done`. Never use `pkill -f` with a literal pattern: it matches your own shell.
- **Temporary data:** every launch uses a temporary `userData` directory.

## Method

- **Frame recorder.**
  - A rAF loop timestamps every frame.
  - A MessageChannel task posted from rAF runs after paint. Its time minus the rAF timestamp is the frame's main-thread **work**: scroll handlers, React's synchronous render, style, layout and paint.
  - The scroll drivers set `scrollTop` in that post-paint task, so each step's scroll event, render and paint fall in the next frame.
  - The budget lines are **>6.9 ms** (misses 144 Hz) and **>16.7 ms** (misses 60 Hz).
  - "Dropped" in the JSON is relative to the measured 240 Hz vsync (4.17 ms). It is not a budget.
  - A probe checks each frame for viewport rows that are not rendered ("unfilled"); it never found any. Long tasks and long animation frames are counted too.
- **Scroll tests.**
  - `slow16px`: 1,500 frames at 16 px a frame.
  - `wholeList_800px`: a 25-row step per frame, 2,000 frames.
  - Four flings: exponential decay with a 325 ms time constant, starting at 30k, 60k, −60k and 120k px/s.
  - `jumps300`: 300 random jumps, like dragging the scrollbar thumb; every row is new each frame.
  - `wheel300x120`: 300 Playwright wheel events of 120 px.
- **Latency:** capture-phase `pointerdown`/`keydown` listeners, timed to the next after-paint task.
- **Memory:** PSS from `/proc/<pid>/smaps_rollup` for each process returned by `app.getAppMetrics()`, after a forced GC. RSS would double-count shared pages. The JS heap is `performance.memory.usedJSHeapSize`.
- **Drag-and-drop:** Playwright mouse drags, which Chromium intercepts. Drag start → drop includes Playwright passing the drag data with every event, so it grows with payload size and overstates real drags.
- **Accessibility:** DOM attributes, Playwright `ariaSnapshot`, and CDP `Accessibility.getFullAXTree`.

## Results (50,000 rows, 5 columns unless noted)

### First render and memory (`startup.ts`, PSS in MB after GC)

| Configuration | Render → paint | JS heap | Renderer process | All processes |
|---|---|---|---|---|
| empty (rows=0) | 50 ms | 4 MB | 73 | **287** |
| React Aria 20k × 5 | 680 ms | 145 MB | 289 | **446** |
| React Aria 20k × 10 | 1,022 ms | 245 MB | 438 | **655** |
| React Aria 50k × 5 | 1,248 ms (render→commit 702) | 343 MB | 525 | 718 |
| React Aria 50k × 10 | 2,257 ms | 575 MB | 781 | 995 |
| Fallback 20k × 5 | 66 ms | 9.5 MB | 91 | **307** |
| Fallback 20k × 10 | 74 ms | 9.7 MB | 92 | **308** |
| Fallback 50k × 5 | 61 ms | 15.5 MB | 103 | 297 |
| Fallback 50k × 10 | 69 ms | 15.7 MB | 110 | 325 |

- **Navigation → first paint at 50k:** React Aria 1,488 ms, fallback 343 ms. Both include about 100 ms of data generation.
- **Rows in the DOM:** 58 (React Aria) and 51 (fallback).
- **Budget:** under 450 MB for all processes at 20k. React Aria uses the whole budget on the table alone, before the engine window and the rest of the app exist.
- **Memory after the scroll tests (all processes):** React Aria 2,253 MB (stock) and 2,114 MB (bounded), with a JS heap of about 470 MB. Fallback 458 MB, heap 21 MB.

### Scrolling: work per frame in ms, p50 / p95 / p99, and frames over 6.9 ms and over 16.7 ms

| Test | React Aria (stock) | React Aria (bounded layout) | Fallback | Fallback, `rowdrag=0` | Fallback, 10 cols (1265 px wide) |
|---|---|---|---|---|---|
| slow16px (1,500 frames) | 14.7 / 20.9 / 29.3; 980, **520** | 5.5 / 8.3 / 15.0; 265, 3 | 5.3 / 6.8 / 8.8; 66, **0** | 4.8 / 6.7 / 8.8; 60, 0 | 6.7 / 9.2 / 11.2; 738, 2 |
| 25 rows/frame (2,000) | did not finish in 120 s | 19.9 / 37 / 44; 1999, 1964 | 11.4 / 15.5 / 19.4; 2000, 63 | 9.3 / 13.7 / 16.4; 1892, 16 | 14.1 / 19.5 / 21.6; 2000, 249 |
| 4 flings (all frames) | p95 8.6–34, p99 16–176; 258, **86** of 1,283 | p95 9.0–10.9, p99 15–54; 263, 38 of 1,694 | p95 9.4–10.9, p99 14–15; 542, **3** of 1,881 | p95 9.3–10.5; 531, 2 of 1,919 | p95 11–14; 634, 19 of 1,623 |
| 300 jumps | 37 / 191 / 274; 300, 300 | 50 / 59 / 63; 299, 299 | 19.1 / 26.6 / 31.3; 299, 269 | 11.7 / 16.7 / 19.3; 299, 16 | 23.7 / 32.2 / 36.9; 299, 299 |
| wheel ×300 | 21.4 / 31 / 34; 601, 601 | 6.5 / 8.7 / 16.2; 103, 1 | 6.0 / 6.6 / 9.6; 15, 0 | 0.4 / 6.3 / 7.4; 9, 0 | 3.8 / 8.4 / 11.9; 300, 0 |
| unfilled frames | 0 | 0 | 0 | 0 | 0 |

Fallback rules A/B: 5 columns, run back to back in one session, same window.

| Test | `fr`/`minmax` template (as built) | px-only template (`pxcols=1`) | px-only + no per-row drag (`pxcols=1&rowdrag=0`) |
|---|---|---|---|
| slow16px | 5.2 / 6.5 / 8.9; 65, 0 | 3.7 / 4.4 / 7.9; 23, 2 | **3.4 / 4.0 / 5.9; 8, 0** |
| 25 rows/frame | 11.2 / 15.0 / 19.3; 1999, 60 | 9.8 / 13.8 / 18.2; 1999, 44 | 7.7 / 10.8 / 14.4; 1359, 8 |
| 4 flings | p95 9.4–10.3; 527, 5 of 1,908 | p95 4.6–8.5; 102, 1 of 2,147 | p95 6.3–7.8, p99 8.6–9.8; 122, 1 of 2,153 |
| 300 jumps | 18.9 / 26.6 / 33.5; 299, 256 | 17.5 / 24.6 / 29.0; 299, 180 | 10.6 / 14.5 / 16.8; 299, 3 |
| wheel ×300 | 6.0 / 7.6 / 10.3; 20, 0 | 3.8 / 4.8 / 5.2; 2, 0 | 3.5 / 4.9 / 7.2; 8, 0 |

- **What the React Aria profile shows:**
  - With the stock layout, about 60% of scroll time is in `getVisibleLayoutInfos → layoutIfNeeded → buildCollection → buildRowGroup`.
  - Each newly revealed strip is unioned into `requestedRect` (which starts at the top), and `buildCollection()` walks every row. Cost therefore grows with distance from the top, and layout nodes pile up (the 2 GB above).
  - The bounded layout removes that walk. What remains is React rendering React Aria's row and cell components synchronously in the scroll handler (`flushSync`).
- **Fallback, steady cost:** every row is its own CSS grid. With `fr`/`minmax` tracks, the browser sizes the tracks for each row on every scroll frame. That is about 1.5–2 ms of each frame and most of the fling frames over 6.9 ms. Tracks in px remove it.
- **Fallback, frames that create many rows:** cost tracks the number of new cells. The per-row `useDrag` and React Aria `Button` make up about 40% of a frame that replaces every row (jumps p50 19 → 11 ms). Ten columns double the cells.
- **Tried with no gain:** `contain: strict` on rows (10-column slow-scroll p95 9.2 → 10.6 ms, on windows of different widths).

### Selection (input → paint in ms; counts checked against the expected value)

| Action | Expected | React Aria | Fallback |
|---|---|---|---|
| Click the first row | 1 | ✓ 135 | ✓ 5.0 |
| Shift-click row 30,000 (across virtualized rows) | 30,000 | ✓ 149 | ✓ 8.6 |
| Ctrl-click to add / remove | 30,001 / 30,000 | ✓ 138 | ✓ 2.3 |
| Shift+↓ ×60 | 61 | ✓ 65 per key | ✓ 7.3 |
| Shift+PageDown | +1 page | ✓ 103 (88) | ✓ 101 (16.4) |
| Shift+End | grid: within the row | selection becomes 1 (focus moves to the row's last cell) | no-op |
| Ctrl+Shift+End from row 100 | 49,901 | ✓ 88 | ✓ 22.4 |
| Ctrl+A | 50,000; rendered rows `aria-selected` | ✓ 71; announces "50,000 items selected." | ✓ 3.5; announces "50,000 items selected." |
| Escape | 0 | ✓ | ✓ |

- **React Aria without workarounds:**
  - With `fix=0`, Ctrl+A takes 10.7 s at 1,000 rows and 45 s at 2,000, and freezes at 50,000 (O(n²); problem 3).
  - With `memo=0`, each key takes 248–328 ms at 50,000 rows (problem 6).

### Drag-and-drop to an external `DropZone`

| Case | React Aria, one item per track | Fallback, one item per track | Fallback, one item (`payload=single`) |
|---|---|---|---|
| 5 rows | 141 B; drag start → drop 376 ms | 141 B; 323 ms | 19 B; 328 ms |
| 30,000 rows (Shift-click range across virtualized rows) | 857 kB; `getItems` 7.4 ms, read 12.5 ms; 6.7 s | 857 kB; 8.7 ms, 28 ms; 6.7 s | 169 kB; 0.5 ms, 1.6 ms; 0.65 s |
| 50,000 rows (Ctrl+A) | 1.44 MB; 6.6 ms, 28 ms; 12.9 s | 1.44 MB; 8.8 ms, 37 ms; 13.1 s | 289 kB; 0.8 ms, 2.9 ms; 0.89 s |
| Keyboard | ✓ | ✓ | ✓ |

- **Keyboard drag (React Aria):** focus moves with Ctrl+← to the drag button ("Drag 3 selected items"), then Enter, then Tab to Queue, then Enter. Announced: "Started dragging. Press Tab to navigate to a drop target, then press Enter to drop, or press Escape to cancel." … "Drop complete."
- **What the drop target receives:**
  - **One item per track:** N text items, each with types `application/x-nusic-track-id` and `text/plain`. React Aria carries them as JSON in `application/vnd.react-aria.items+json`. The native `text/plain` holds every title joined with newlines.
  - **Single payload:** one text item with types `application/x-nusic-track-ids` (a JSON array) and `text/plain` ("N tracks").
- **A native source works too:** for one item, React Aria's `writeToDataTransfer` calls `dataTransfer.items.add(data, type)` once per type and adds its own JSON copy. A native `dragstart` that calls `setData` with the same two types therefore reaches `DropZone` as the same text item. That is the basis of the ADR's delegated drag source; the spike did not build that variant.

### Column resize, sort, hide and reorder

| | React Aria (stock, fresh start) | Fallback |
|---|---|---|
| Resize drag of Artist, +240 px | 159 frames over 17.4 s: work p50 5.0, p95 322, max 575 ms; 60 long tasks | 117 frames over 0.6 s: p50 2.4, p95 11.9, max 14.6 ms; none over 16.7 |
| Widths after the drag | Artist 650 → 890; Title turns from `2fr` into 868 px | Artist 651 → 891 |
| After scrolling far | cells keep the new width | cells keep the new width |
| Keyboard resize | resizer is a visually hidden `input[type=range]` ("890 pixels"); ArrowRight changed nothing in this test | `separator` ±10 px per ←/→ (891 → 941) |
| Sort Artist ↑, Artist ↓, Title ↑ (input → paint) | 4,457 / 9,756 / 11,927 ms | 31 / 34 / 66 ms |
| Sorting the data itself | 14–50 ms | 15–49 ms |
| Selection after a sort | kept by id (3) | kept by id (3) |
| Hide 1 column and reorder | 1,271 ms | 11.6 ms |

React Aria's `useTable` announces "sorted by column X in ascending order" (assertive, after 500 ms) and also puts it in the grid's `aria-describedby`. The probe missed the announcement because the live region had cleared by the time the 4–12 s sorts painted.

### Accessibility (DOM, ariaSnapshot, Chromium AX tree)

| | React Aria | Fallback |
|---|---|---|
| Grid | `grid` "Songs", `aria-rowcount=50001`, `aria-colcount=5`, `aria-multiselectable` | same |
| Rows | `aria-rowindex` contiguous (1 = header), `aria-selected`, AX `focusable` and `selected` | same |
| Cells | `rowheader` (Title) and `gridcell`; with `aria-colindex` | same |
| Column headers | `aria-sort`; `aria-describedby` "sortable column"; resizer is a `slider` "Resizer" | `aria-sort`; header name includes "Resize Title" (gap) |
| Row name | "Drag An An": the drag button's label is in the name | "⠿An Ra Déne …": the drag glyph is in the name (gap) |
| Selection announcement | "N items selected." | "N items selected." (own polite region) |

## React Aria problems found (1.23.0)

1. **Eager collection:** every `Row` and `Cell` becomes a hidden fiber, a fake DOM node and a collection node before the first paint. Memory and first render are O(rows × columns). No workaround.
2. **Table children are re-walked:** a new `TableBody` element makes React Aria walk all N rows again and clone its key map (300k entries). Fix: memoize the header and body elements (`memo=0` shows the cost).
3. **`'all'` with drag-and-drop is O(n²):**
   - With `selectedKeys === 'all'`, `SelectionManager.selectedKeys` builds a Set of every key on each access, and `useDraggableCollectionState.getKeys` reads it once per selected key.
   - Workaround 1: turn `'all'` into a Set in `onSelectionChange`.
4. **Drag keys per row are O(selection):**
   - `useDraggableItem` calls `getKeysForDrag(key).size` for every rendered row on every render.
   - Workaround 2: wrap `useDraggableCollectionState` so it returns the stored Set.
5. **Header select-all walk:** `useTableSelectAllCheckbox` calls `isSelectAll`, an O(n) walk, whenever the selection is not empty. No workaround.
6. **Layout walks from the top:**
   - `ListLayout.layoutIfNeeded` unions every new rect into `requestedRect` and rebuilds by walking all rows, starting from the top.
   - Workaround 3 (`layout=bounded`) subclasses `TableLayout` to lay out ±2 viewports. It relies on protected members.
7. **Sizing:** virtualized rows sit inside absolutely positioned wrappers, so rows and cells need `height: 100%`. Without it they are 0 px tall and Playwright reports them as not visible.
8. **Keyboard drags need a drag button:** a `Table` with drag-and-drop needs `<Button slot="drag">` in a cell for keyboard and screen-reader drags. Without it, the only sign is a development-mode console warning.
9. **Grid keys:** End and Shift+End stay within the row; Ctrl+Shift+End extends to the last row. Clicking a row focuses a cell. Ctrl+Arrow moves focus without selecting.

## Fallback gaps (what `src/fallback.tsx` does not do, and 1.3 must)

- **Headers:** they sort on click only. They must be focusable buttons. Give each header an `aria-label` with the column name only, so the resizer's label stays out of it.
- **Focus and anchor:** stored as row indexes, so after a sort the anchor points at a different track. Store track ids.
- **Keyboard model:** focus moves by row only, with no cell navigation. The drag button is unreachable by keyboard; the test focused it from script. The ADR's answer is commands rather than a keyboard drag button.
- **Missing keys and menus:** no Ctrl+Space, Shift+Home, type-ahead, context menu or Delete.
- **Announcements:** the sort announcement goes to its own live region, and no grid `aria-describedby` carries the sort.
- **Drag source:** `useDrag` and a React Aria `Button` in every row. Replace them with one delegated native `dragstart` (ADR-010).
- **Data:** the whole list is held as in-memory objects. 1.3 may page rows from SQLite by index instead; the virtualizer needs only `count` and the rows in view.

## Caveats

- The final full React Aria stock-layout run failed: Hyprland tiled the window at half width and clicks timed out. Its numbers above come from earlier runs on the same build (`out/results-scroll1.json` and `out/results-dnd.json`, same window size) and from a fresh run of the resize, sort and column sections (`out/results-rac-sort-50k.json`).
- In the bounded React Aria run, mouse drags did not start after the scroll tests (renderer PSS was 2.1 GB at the time). The React Aria drag numbers above come from `results-dnd.json`.
- The scroll drivers are synthetic, one step per frame. Real wheel and touchpad input arrives in bursts of events.
- Raw results are in `spikes/s6/out/` (gitignored): `results-tv-50k.json`, `results-tv-fr.json`, `results-tv-px.json`, `results-tv-px-nodrag.json`, `results-racb-50k.json`, `results-tv-nodrag-50k.json`, `results-tv-c10-A.json`, `results-tv-single-50k.json`, `results-rac-sort-50k.json`, `results-scroll1.json`, `results-dnd.json`, `log-startup.txt`.
