> Draft from the spike. The accepted text is ADR-010 in docs/DECISIONS.md, which supersedes this file.

## ADR-010 — Large-list component

**Context.** The Songs view (phase 1.3) needs a 50,000-row table with sortable, resizable, reorderable and hideable columns. It also needs Shift and Ctrl multi-select, dragging tracks to the queue or a playlist, and grid semantics that screen readers can use. testing.md §8 sets two budgets:
- no dropped frames while scrolling a 50,000-row list, at 60 Hz and at 144 Hz;
- under 450 MB for all processes with a 20,000-track library.

The placeholder preferred React Aria Components (RAC) `Table` + `Virtualizer` (ADR-016), with `@tanstack/react-virtual` as the fallback.

Spike S6 (`spikes/s6/`) built the table both ways and measured each one in Electron.
- **Software:** Electron 45.7.0 (Chromium 156), React 19.3.1, RAC 1.23.0, `@tanstack/react-virtual` 3.15.0.
- **Machine:** i7-9700K, Hyprland, a 240 Hz display.
- **Frame work:** time from a frame's rAF callback until after it paints. A frame misses 144 Hz above 6.9 ms and 60 Hz above 16.7 ms.

Evidence at 50,000 rows and 5 columns unless noted (RAC → fallback):
- **Startup:** first paint 1.25 s → 0.06 s; JS heap 343 MB → 15 MB.
- **Memory, 20,000 rows, all processes:** 446 MB (655 MB with 10 columns) → 307 MB, against 287 MB for an empty window.
  - RAC builds a hidden React fiber, a fake DOM node and a collection node for every row and every cell before the first paint.
  - After the scroll tests, RAC's renderer process alone (PSS) reached 2.1 GB; all processes for the fallback came to 0.46 GB.
- **Scrolling:** RAC fails the budget, and the fallback meets 60 Hz but not 144 Hz:
  - Slow scroll (16 px a frame): p95 20.9 ms with 520 of 1,500 frames over 16.7 ms → p95 6.8 ms with none over 16.7 ms.
  - The cause on the RAC side: `TableLayout` walks every row each time a new strip appears, from the top of the list. A windowing subclass brought RAC down to p95 8.3 ms. A sweep of 25 rows a frame still ran at p50 20 ms (fallback: 11 ms).
  - Two rules brought the fallback further: column tracks in px instead of `fr`/`minmax`, and no React Aria hook per row. With both, slow scroll is p99 5.9 ms with none over 16.7 ms, and four flings are p95 6.3–7.8 ms with 1 frame over 16.7 ms in 2,153.
- **Sort, columns and resize:**
  - Sort: 4.5–12 s → 31–66 ms.
  - Hiding or reordering columns: 1.3 s → 12 ms.
  - Frames during a column-resize drag: up to 575 ms → at most 14.6 ms.
- **Input latency:** a click or key takes 60–150 ms → 2–22 ms (input to paint).
  - RAC walks the whole collection on many interactions.
  - With drag-and-drop enabled, RAC's Ctrl+A is O(n²): 45 s at 2,000 rows, and a freeze at 50,000. The workaround is to store the selection as a `Set` of keys, never `'all'`.
- **What both got right:**
  - Selection counts held across virtualized rows: Shift-click 30,000, Ctrl+Shift+End 49,901, Ctrl+A 50,000.
  - Both exposed the same grid semantics: `grid` with `aria-rowcount=50001` and `aria-multiselectable`; a contiguous `aria-rowindex` on every row; `aria-selected`; a `rowheader` cell; `aria-sort`.
- **Drag-and-drop:** the drop of a 50,000-track selection reached the drop target in both. One item per track is 1.4 MB, and the drag took 12.9 s under Playwright. One item holding a JSON array of ids is 289 kB, built in 0.8 ms, and took 0.9 s.

**Decision.**
- **Large lists:** every list that can exceed 200 rows uses `@tanstack/react-virtual` for windowing, inside one shared Nusic component (`VirtualTable`).
  - This covers Songs, album, playlist and folder track lists, the queue and search results.
  - `VirtualTable` implements the ARIA grid pattern, the selection model and keyboard navigation itself.
  - Art grids virtualize rows of tiles with the same library.
  - RAC collection components (`Table`, `GridList`, `ListBox`, `Tree`) are used only for collections that stay small, about 1,000 items at most. Their cost grows linearly with the item count even when virtualized.
- **Everything else stays React Aria:** controls, menus, dialogs, focus rings, and drop targets (`DropZone`, `useDrop`).
- **Drag sources in a large list** are plain HTML5 drags on the rows. They are delegated: one `dragstart` handler on the row group, not a React Aria hook per row.
  - The payload is one item: `application/x-nusic-track-ids` (a JSON array of ids) plus a `text/plain` summary.
  - React Aria's `DropZone` reads it as one text item with those two types, the same types RAC's `useDrag` writes for a single item (it adds only its own JSON copy).
- **Row height** is fixed per list, taken from a token.
- **Keyboard and screen-reader route for drags:** every drag action is also a command (Add to queue, Play next, Add to playlist…), reachable from the context menu and the palette.
- **Dependency:** proposed, pending the maintainer's approval of the dependency: `@tanstack/react-virtual`, pinned to an exact version (MIT; its only dependency is `@tanstack/virtual-core`). One-line justification: *React Aria's `Virtualizer` misses the scroll, memory and latency budgets at 50,000 rows; this is the headless windowing library phase 0 named as the fallback, and it adds no UI or styles.*

**Consequences.**
- **Nusic now owns large-list behavior:** grid semantics, the selection model, roving focus and keys for those lists. Each needs tests:
  - unit tests for selection ranges and anchors;
  - E2E checks for the ARIA attributes and keys;
  - a `[manual]` screen-reader pass with Orca on Linux and NVDA on Windows over the Songs view.
- **Phase 1.3 must still build** what the spike's fallback skipped (README, "Fallback gaps"):
  - focusable, keyboard-sortable column headers;
  - a keyboard path for column resize;
  - focus and anchor kept as track ids, not row indexes, so they survive a sort;
  - Ctrl+Space toggle and type-ahead;
  - context menus;
  - the sort state in the grid's `aria-describedby` (as React Aria does).
- **The fallback meets 60 Hz but not every 144 Hz frame**, even with both rules applied:
  - Frames over 6.9 ms are 0.5% of slow scroll, 1.5% of wheel and 6% of fling frames.
  - Scrollbar drags, where every row is new, take p50 11 ms.
  - Without the rules, the as-built fallback had 28% of fling frames over 6.9 ms.
  - Cost scales with the cells rendered: 10 columns is about 1.4× the frame work of 5. 1.3 applies the rules in the spec changes below and measures the real Songs view against §8.
  - If the strict 144 Hz reading still fails after that, relaxing it to a p99 target is the maintainer's call. This ADR does not relax it.
- **Anyone using RAC collections elsewhere** must follow four rules found in the spike:
  - Never let the selection become `'all'` while drag-and-drop is on.
  - Memoize the collection's children.
  - A `Table` drag needs a `<Button slot="drag">` in a cell for keyboard drags.
  - End and Shift+End move within a row; Ctrl+Shift+End goes to the last row.
- **One more runtime dependency.** The core is 74 kB unminified (16 kB gzipped).

### Spec changes

**`docs/DECISIONS.md`, ADR-010:** replace the placeholder with this ADR.

**`docs/DECISIONS.md`, ADR-016 — React Aria Components for UI primitives:** after the **Decision.** line, add:
> Spike S6 confirmed this except for collections that can exceed 200 rows; those use `VirtualTable` on `@tanstack/react-virtual` (ADR-010).

**`CLAUDE.md`, Tech stack table, row "UI":** change the choice to:
> React 19; React Aria Components for accessible primitives and drag-and-drop; `@tanstack/react-virtual` inside Nusic's `VirtualTable` for lists that can exceed 200 rows (ADR-010)

**`CLAUDE.md`, Conventions:** replace "Virtualize any list that can exceed 200 rows." with:
> Any list that can exceed 200 rows uses `VirtualTable` (ADR-010), never a React Aria collection component.

**`docs/spec/phase-1-library-playback.md`, §1.3 Browse views and search:** replace the Songs bullet and the context-menu bullet with:
> - Songs: `VirtualTable` (ADR-010) with sortable, resizable, reorderable, hideable columns; state persisted (order, widths in px, hidden set, sort). Limits that every `VirtualTable` follows:
>   - **Fixed row height.** One height per list, read from the density token when the list mounts and when the theme changes. Never measured per row. Cells are one line and clip with an ellipsis.
>   - **Cheap rows.** A row is a memoized component that takes the track, its index, `selected` and `focused`. It holds no React Aria hooks and no per-row event handlers. Clicks, `dragstart` and context menus are delegated to the row group.
>   - **Column widths in px.** Widths go into one `grid-template-columns` custom property on the table, and every track is in px. `fr` widths are resolved to px in JS from the table width (one `ResizeObserver`). Per-row `fr`/`minmax` tracks cost about 2 ms on every scroll frame.
>   - **Selection** is a `Set` of track ids, plus an anchor id and a focused id. It survives sort and filter. Ctrl+A builds the full set (50,000 ids in under 5 ms).
>   - **Focus.** The table is one tab stop with roving focus on rows. The focused row stays mounted while scrolled away (`rangeExtractor`). Keys: ↑/↓, PageUp/PageDown, Ctrl+Home/Ctrl+End (first/last row), each extended with Shift; Ctrl+Space toggles; Ctrl+A selects all; Escape clears; Enter plays; Shift+F10 or the Menu key opens the context menu; type-ahead jumps by the sort column.
>   - **Headers** are focusable buttons that sort on Enter and click. Each resizer is a focusable `separator` that also resizes with ←/→. The column header's accessible name is the column name only.
> - Context menus everywhere, multi-select with Shift and Ctrl, drag tracks to the queue or a playlist. A drag carries one item, `application/x-nusic-track-ids` (a JSON array of ids) plus a `text/plain` summary; drop targets use React Aria's `DropZone`. Every drag action is also a command (Add to queue, Play next, Add to playlist…) in the context menu and the palette, which is the keyboard and screen-reader route.
> - Exit check `[local]`: the Songs view with 50,000 generated tracks meets the testing.md §8 scrolling and memory budgets, measured the way `spikes/s6/run.ts` measures (frame work from rAF to after paint; PSS per process).

**`docs/spec/architecture.md`, §11 Text, languages and accessibility, "Accessibility baseline (all phases)":** replace "React Aria Components supply ARIA semantics; virtualized collections expose row counts and indexes." with:
> React Aria Components supply ARIA semantics for controls. `VirtualTable` (ADR-010) implements the grid pattern itself:
> - `grid` with `aria-rowcount` (rows + 1 header row), `aria-colcount` and `aria-multiselectable`;
> - rows with `aria-rowindex` (the header row is 1) and `aria-selected`;
> - a `rowheader` cell for the title;
> - `aria-sort` on the sorted column header;
> - announcements in the polite live region for the selection count ("N items selected") and sort changes.

**`docs/spec/testing.md`, §8 Performance budgets, row "Scrolling a 50,000-row list":** keep the budget and add how it is measured:
> No dropped frames at 60 Hz and at 144 Hz. Measured as main-thread work per frame (rAF to after paint) during scripted wheel, fling and keyboard scrolling of the Songs view (method: `spikes/s6/README.md`): no frame above 16.7 ms, and no frame above 6.9 ms. Scrollbar drags, which replace every row each frame, are reported separately.

**`docs/spec/keybindings.md`, §2 Defaults:** add a row:
> | Move / extend / select all / clear in a track list | ↑ ↓ PageUp PageDown Ctrl+Home Ctrl+End (Shift extends) / Ctrl+A / Escape | `listFocus` |
