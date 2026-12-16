# Phase 1 — Local library and core playback

**Goal:** a usable, good-looking local player.

Read with: architecture.md (§7 engine, §8 queue, §11 text), data-model.md, keybindings.md.

## 1.1 Library roots and scanner

- Add and remove library folders. Modes: `watched` (existing folders Nusic indexes but never reorganizes) and `managed` (where downloads go and Nusic organizes files; default `~/Music/Nusic`).
- Roots may not overlap or nest. Compare by `realpath`. Follow symlinks inside a root only when the target stays inside it; detect loops.
- Scanner (utility process): walk → filter by extension and magic bytes → parse tags with music-metadata → batches of 500 to main. It skips `.nusic-tmp-*` files left by an interrupted tag write and deletes any older than one hour (ADR-009).
  - Pass 1 reads tags and technical info only (`skipCovers`, `duration: true`), so the library becomes browsable fast. `duration: true` makes music-metadata count frames for MP3 without a Xing/VBRI header and read the last page of Ogg/Opus; Nusic never stores a bitrate estimate (ADR-018).
  - Pass 2 extracts embedded cover bytes (1.2).
- Incremental rescans compare `(size, mtime_ms)` with a 2-second tolerance (some filesystems round timestamps).
- Populate `artists`, `albums`, `track_artists` per data-model.md (album identity, artist splitting, sort keys).
- Watcher (chokidar) on watched roots, debounced. On network mounts or when the OS watch limit is hit, fall back to a periodic rescan and say so in Diagnostics.
- Moves and renames: a vanished file and a new file with the same size and duration (and, when computed, `audio_hash`) are the same track; keep its stats and playlist membership.
- Missing files get `missing_since` and stay until the user confirms removal. Unplugging a drive must not wipe stats.
- Unsupported or corrupt files appear in a "Couldn't import" list with a reason. Nothing is dropped silently.

## 1.2 Covers and imaging

- Cover bytes from tags (or `cover.*`, `folder.*`, `front.*` next to the files) are stored untouched by content hash. Main and the scanner never decode them.
- The tasks window decodes each new cover once and produces 64, 256 and 1024 px WebP thumbnails, served as `nusic-media://art/<hash>/<size>`.
- Limits: 20 MB per image, 10,000 px per side. Over the limit or undecodable → placeholder.

## 1.3 Browse views and search

- Songs: `VirtualTable` (ADR-010; windowing by `@tanstack/react-virtual`, pending the maintainer's approval of the dependency) with sortable, resizable, reorderable, hideable columns; state persisted (order, widths in px, hidden set, sort). Limits that every `VirtualTable` follows:
  - **Fixed row height.** One height per list, read from the density token when the list mounts and when the theme changes. Never measured per row. Cells are one line and clip with an ellipsis.
  - **Cheap rows.** A row is a memoized component that takes the track, its index, `selected` and `focused`. It holds no React Aria hooks and no per-row event handlers. Clicks, `dragstart` and context menus are delegated to the row group.
  - **Column widths in px.** Widths go into one `grid-template-columns` custom property on the table, and every track is in px. `fr` widths are resolved to px in JS from the table width (one `ResizeObserver`). Per-row `fr`/`minmax` tracks cost about 2 ms on every scroll frame.
  - **Selection** is a `Set` of track ids, plus an anchor id and a focused id. It survives sort and filter. Ctrl+A builds the full set (50,000 ids in under 5 ms).
  - **Focus.** The table is one tab stop with roving focus on rows. The focused row stays mounted while scrolled away (`rangeExtractor`). Keys: ↑/↓, PageUp/PageDown, Ctrl+Home/Ctrl+End (first/last row), each extended with Shift; Ctrl+Space toggles; Ctrl+A selects all; Escape clears; Enter plays; Shift+F10 or the Menu key opens the context menu; type-ahead jumps by the sort column.
  - **Headers** are focusable buttons that sort on Enter and click. Each resizer is a focusable `separator` that also resizes with ←/→. The column header's accessible name is the column name only.
- Albums (art grid with a size slider), Album detail, Artists, Artist detail (albums plus top tracks by local plays), Genres, Folders (tree), Recently Added.
- Search: instant, grouped into tracks, albums and artists; `artist:`, `album:`, `year:`, `genre:` filters. Uses both FTS indexes as described in architecture.md §11.
- Context menus everywhere, multi-select with Shift and Ctrl, drag tracks to the queue or a playlist. A drag carries one item, `application/x-nusic-track-ids` (a JSON array of ids) plus a `text/plain` summary; drop targets use React Aria's `DropZone`. Every drag action is also a command (Add to queue, Play next, Add to playlist…) in the context menu and the palette, which is the keyboard and screen-reader route.

## 1.4 Engine v1 and queue

- One MediaElementDeck through the full graph skeleton (architecture.md §7).
- Play, pause, stop, seek, previous, next; volume with the perceptual curve; mute.
- The deck reports the library's `duration_ms`, not the element's. Seek positions on VBR MP3 and Vorbis are approximate (ADR-018) and are not presented as exact.
- The queue model exactly as specified in architecture.md §8, including shuffle, repeat and the manual queue.
- Up Next panel: reorder, remove, clear, "save as playlist", and a label showing the context.
- Formats: what Chromium decodes (MP3, AAC/M4A, Opus, Vorbis, FLAC, WAV). Other formats list as unsupported until 4.4 adds a fallback.

## 1.5 Now playing, session restore, OS media controls

- Now-playing bar: art, clickable title and artist, progress with hover time, elapsed/remaining toggle, volume, queue and lyrics toggles.
- Session restore per architecture.md §8: always paused.
- OS media controls through Chromium's MediaSession (ADR-007): metadata, artwork (a `data:` URL of the cover thumbnail), play/pause/next/previous, seek and position on Linux (MPRIS) and Windows (SMTC). The engine keeps the session anchor (architecture.md §7) so controls survive pausing buffer-only playback. The engine page `<title>` is `APP_NAME`, because shells show it before the first metadata.
- A polite live region announces track changes.

## 1.6 Manual playlists

- Create, rename, delete, duplicate. Add by drag-and-drop or context menu. Reorder. The same track may appear more than once.
- Export M3U8 with paths relative to the playlist file.
- Snapshots on destructive edits so undo works.

## Exit criteria

- [ ] `[auto]` The 2,000-track CI fixture completes scan pass 1 within the testing.md budget; rescanning an unchanged library touches no rows.
- [ ] `[auto]` Search returns in ≤ 50 ms on the 50,000-track fixture, including a CJK substring query and a diacritic-insensitive query.
- [ ] `[auto]` Queue model tests cover: activate-in-list, play next versus add to queue, shuffle on and off restoring order, repeat-all reshuffle, previous at < 3 s and > 3 s, removal of a queued track.
- [ ] `[auto]` Seek accuracy on the MediaElementDeck (ADR-018). Use the seek fixtures (testing.md §5), with a fresh element per target and targets 0.5, 10.25, 30.75, 95.1 s and the duration − 1.2 s. Measure `currentTime` minus the audible position against the WAV reference:
  - ≤ 10 ms for WAV, FLAC, M4A and Opus
  - ≤ 35 ms for CBR MP3
  - ≤ 1% of the duration for VBR MP3 with a Xing header
  - ≤ 1 s for Ogg Vorbis
  - VBR MP3 without a Xing header: the deck's `duration` equals the library's within 50 ms, and seeking to every target plays without error
- [ ] `[auto]` Session restore never auto-plays.
- [ ] `[auto]` Removing a library root or marking files missing preserves play counts; a moved file keeps its stats.
- [ ] `[auto]` An oversized or corrupt cover yields a placeholder and never reaches main's decoders.
- [ ] `[auto]` `VirtualTable` selection unit tests: Shift and Ctrl ranges and anchors, kept by track id and stable across a sort (ADR-010).
- [ ] `[auto]` E2E on the Songs view: the grid's ARIA attributes (`aria-rowcount`, `aria-rowindex`, `aria-selected`, `aria-multiselectable`, `aria-sort`) and keyboard navigation (ADR-010).
- [ ] `[local]` `npm run gen:library -- --tracks 20000`: cold start and scroll budgets from testing.md are met; numbers recorded in STATUS.md.
- [ ] `[local]` The Songs view with 50,000 generated tracks meets the testing.md §8 scrolling budget, and the memory budget at its stated library size, measured the way `spikes/s6/run.ts` measures (frame work from rAF to after paint; PSS per process).
- [ ] `[local]` Screenshots of every view reviewed.
- [ ] `[local]` Linux: during buffer-only playback, pausing and then calling MPRIS `Play` over D-Bus resumes playback. `PlaybackStatus` reads `Paused` in between, and the metadata and art stay present.
- [ ] `[manual]` Linux: media keys and `playerctl` control playback and show correct metadata. Windows: the media overlay shows title, artist and art.
- [ ] `[manual]` Unplugging and reconnecting a library drive marks tracks missing, then restores them.
- [ ] `[manual]` A screen-reader pass over the Songs view with Orca on Linux and NVDA on Windows (ADR-010).
