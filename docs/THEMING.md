# Theming

_Stub. Filled in during Phase 6; started in milestone 0.4._

This document is the public reference for theme authors. Treat everything listed here as a public API: renames need a changelog entry.

## Tokens

Defaults are the "Nightshift" theme in `src/renderer/theme/tokens.css`.

| Token | Purpose | Default |
|---|---|---|
| `--surface-0` | App background (the grained base layer) | `oklch(0.17 0.01 60)` |
| `--surface-1` | Raised panels: content sheet, right panel, dialogs | `oklch(0.21 0.012 60)` |
| `--surface-2` | Hover, selected sidebar item, menus | `oklch(0.26 0.014 60)` |
| `--surface-3` | Slider rails, switch tracks when off, focused menu item, disabled primary button | `oklch(0.31 0.016 60)` |
| `--text-0` / `--text-1` / `--text-2` | Primary, secondary, muted text | `oklch(0.96/0.80/0.62 0.01 80)` |
| `--accent` / `--accent-contrast` | The one accent and the text on it | amber / dark amber |
| `--art-placeholder-bg` / `--art-placeholder-fg` | Album art placeholder (no cover, not ready yet, or unreadable) and its note icon | `var(--surface-2)` / `var(--text-2)` |
| `--radius-1` / `-2` / `-3` / `--radius-art` | Controls, menus, panels, album art | `6px` / `10px` / `16px` / `8px` |
| `--space-unit`, `--density` | Spacing base and density multiplier | `4px`, `1` |
| `--titlebar-height`, `--sidebar-width`, `--panel-width`, `--bar-height`, `--bar-art-size` | Layout | `40px`, `232px`, `320px`, `84px`, `56px` |
| `--row-height`, `--queue-row-height`, `--tree-row-height`, `--sidebar-row-height` | Row height of track lists, Up Next, the folder tree and the sidebar playlists (lists are virtualized, so rows have one fixed height, read when the list mounts) | `36px`, `48px`, `32px`, `32px`, each times `--density` |
| `--grain-opacity` | Film grain on the base layer (`0` turns it off) | `0.05` |
| `--font-size-2xs` … `--font-size-5xl` | Type scale | `11px`, `12px`, `13px`, `14px` (body), `15px`, `20px`, `22px`, `28px`, `48px`, `64px` |
| `--font-size-hero`, `--font-size-display` | Album/artist page titles and the empty-library title; scale with the window | `clamp(32px, 4.5vw, 56px)`, `clamp(40px, 6vw, 72px)` |
| `--icon-size-sm`, `--icon-size-md` | Icon glyphs sized by font-size | `16px`, `18px` |
| `--font-ui`, `--font-display`, `--font-mono` | Instrument Sans, Fraunces, JetBrains Mono, each ending in CJK/Arabic fallbacks | |
| `--dur-fast`, `--dur-med`, `--ease-out` | Motion | `120ms`, `220ms`, `cubic-bezier(0.2, 0.8, 0.2, 1)` |

## Selectors

Structural elements carry `data-ui="<name>"` and, where useful, `data-state="<state>"`.

| `data-ui` | Element | `data-state` |
|---|---|---|
| `app` | The whole window | |
| `titlebar` | Custom title bar with window controls | |
| `sidebar` | Left navigation | |
| `sidebar-item` | A navigation link | `active`, `idle` |
| `sidebar-playlists` | The playlists list in the sidebar | |
| `sidebar-playlist` | A playlist in it; `data-drop` is `before`, `after` (a playlist dragged) or `into` (songs dragged) | `active`, `idle` |
| `content` | The raised content sheet | |
| `songs-view`, `recent-view`, `albums-view`, `album-view`, `artists-view`, `artist-view`, `genres-view`, `genre-view`, `folder-tree-view`, `search-view`, `playlist-view`, `missing-view` | A browse view (`missing-view`: a link to an album or artist that no longer exists) | |
| `empty-state` | The message shown when a view has nothing in it | |
| `search-field` | The library search box in the sidebar | |
| `track-table` | A track list (a grid) | |
| `track-column` | A column header | `idle`, `sorted`, `dragging` |
| `track-row` | A track in a list; `data-current` marks the playing track; in a playlist, `data-drop` is `before` or `after` while a drag hovers it and `data-missing` marks a song no longer in the library | `idle`, `selected` |
| `playlist-empty` | An empty playlist's message, also a drop target (`data-drop-target`) | |
| `album-tile`, `artist-tile`, `genre-tile` | A tile in a grid of albums, artists or genres | |
| `art` | Album art, wherever it is shown | `ready`, `placeholder` |
| `folder-tree` | The folder tree on the Folders view | |
| `folder-tree-item` | A folder in it | `idle`, `selected` |
| `context-menu` | A right-click or Shift+F10 menu | |
| `library-folders` | The Library folders page (`#/folders`) | |
| `library-root` | One library folder on that page | `idle`, `scanning`, `unavailable`, `failed` |
| `scan-issues` | The "Couldn't import" list | |
| `right-panel` | The right-panel slot; `data-drop-target` while tracks are dragged over it | `queue` |
| `queue-context` | "Playing from …" under the Up Next title | |
| `queue-section` | An Up Next section | `now`, `manual` (Next in queue), `context` (Next from …) |
| `queue-item` | A row in Up Next; `data-drop` is `before` or `after` while a drag hovers it | `playing` on the now-playing row, else `idle`, `selected` |
| `now-playing` | The now-playing bar | `idle`, `playing`, `paused` |
| `now-playing-art` | Art in the now-playing bar (holds an `art` element) | |
| `now-playing-title`, `now-playing-artist` | Track title (a link to its album) and artists (each a link to the artist) in the bar | |
| `now-playing-elapsed`, `now-playing-duration` | Time on either side of the seek bar; the right one is a toggle | elapsed: `exact`, `approximate` (after a seek in VBR MP3 or Vorbis, ADR-046); duration: `total`, `remaining` |
| `now-playing-seek` | The seek bar's area | |
| `now-playing-hover-time` | The time under the pointer, above the seek bar | |
| `now-playing-announcer` | The visually hidden live region that announces track changes | |
| `import-sheet` | The import dialog | |
| `import-url-field` | The link field in the import dialog | |
| `import-refused` | Why a link was refused before anything ran | |
| `import-format` | The "Save as" choice in the import dialog: MP3 V0, V2, 320 kbps or Original | |
| `download-job` | The download in the import dialog | `resolving`, `downloading`, `postprocessing`, `tagging`, `filing`, `indexing`, `done`, `failed`, `canceled` |
| `download-error` | Why a download failed | |
| `playlist-name-dialog` | The dialog that names a new, renamed or saved playlist | |
| `notice-undo` | The Undo button on the newest undoable notice | |
| `notices` | The notice stack | notices use `info`, `warning`, `error` |
| `diagnostics` | The Diagnostics page | |
| `tools` | The Download tools page (`#/tools`) | |
| `tool` | One tool on Download tools and in Diagnostics | `ready`, `missing`, `busy`, `problem` |
| `gallery` | The controls gallery (`#/gallery`) | |

React Aria state attributes (`data-hovered`, `data-pressed`, `data-selected`, `data-focus-visible`, `data-disabled`) are present on controls and may be used too.

## Theme files

Format, inheritance (`extends`), light and dark variants, assets, limits. See `docs/spec/security.md` §7 for what a theme may contain.

## What themes cannot do

Run code, load remote resources, or restyle security prompts.
