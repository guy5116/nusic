# Theming

_Started in milestone 0.4; tokens, theme files and the built-in themes are milestone 6.1, the theme editor and packs 6.2, dynamic color 6.3, custom CSS and safe mode 6.4._

This document is the public reference for theme authors. Treat everything listed here as a public API: renames need a changelog entry.

## Tokens

Defaults are the "Nightshift" theme in `src/renderer/theme/tokens.css`. A theme sets some of them (the **Theme** column); the rest keep these values. Colors are OKLCH.

| Token | Purpose | Default | Theme |
|---|---|---|---|
| `--surface-0` | App background (the grained base layer) | `oklch(0.17 0.01 60)` | yes |
| `--surface-1` | Raised panels: content sheet, right panel, dialogs | `oklch(0.21 0.012 60)` | yes |
| `--surface-2` | Hover, selected sidebar item, menus | `oklch(0.26 0.014 60)` | yes |
| `--surface-3` | Slider rails, switch tracks when off, focused menu item, disabled primary button | `oklch(0.31 0.016 60)` | yes |
| `--text-0` / `--text-1` / `--text-2` | Primary, secondary, muted text | `oklch(0.96/0.80/0.685 0.01 80)` | yes |
| `--accent` / `--accent-contrast` | The one accent and the text on it | amber / dark amber | yes |
| `--success`, `--warning`, `--danger` | States: problem boxes, notices, a tool's problem dot | green, `var(--accent)`, `var(--accent)` | yes |
| `--focus-ring` | Keyboard focus outlines | `var(--accent)` | yes |
| `--selection` | Selected rows and list items | `color-mix(in oklch, var(--accent) 16%, transparent)` | yes |
| `--scrollbar-thumb` | Scrollbars | `var(--surface-3)` | yes |
| `--hairline` | The 1px ring around menus, dialogs and album art | `--text-0` at 6% | yes |
| `--sheet-edge` | The content sheet's edge (a `box-shadow`) | a 1px top highlight | yes |
| `--shadow-1` / `-2` / `-3` | Elevation: notices, menus, dialogs (a `box-shadow` each; use `0 0 transparent` for none, since menus and dialogs add the hairline in front) | soft dark shadows | yes |
| `--surface-float` | Menus and popovers; give it an alpha (with `--blur-1`) for frosted menus, as Vapor does | `var(--surface-2)` | yes |
| `--scrim` | Behind dialogs | `--surface-0` at 70% | yes |
| `--blur-1` / `--blur-2` | `backdrop-filter` behind menus and dialogs | `none` | yes |
| `--art-placeholder-bg` / `--art-placeholder-fg` | Album art placeholder (no cover, not ready yet, or unreadable) and its note icon | `var(--surface-2)` / `var(--text-2)` | yes |
| `--radius-1` / `-2` / `-3` / `--radius-art` | Controls, menus, panels, album art | `6px` / `10px` / `16px` / `8px` | yes |
| `--art-shadow` | The shadow under the album and artist page art | a soft dark shadow | yes |
| `--space-unit`, `--density` | Spacing base and density multiplier | `4px`, `1` | `--space-unit` only; density is a layout setting (6.5) |
| `--titlebar-height`, `--sidebar-width`, `--panel-width`, `--bar-height`, `--bar-art-size` | Layout | `40px`, `232px`, `320px`, `84px`, `56px` | no (6.5) |
| `--row-height`, `--queue-row-height`, `--tree-row-height`, `--sidebar-row-height`, `--palette-row-height` | Row height of track lists, Up Next, the folder tree, the sidebar playlists and the command palette's results (lists are virtualized, so rows have one fixed height, read when the list mounts) | `36px`, `48px`, `32px`, `32px`, `40px`, each times `--density` | no (6.5) |
| `--grain-opacity` | Film grain on the base layer (`0` turns it off) | `0.05` | yes |
| `--font-size-2xs` … `--font-size-5xl` | Type scale | `11px`, `12px`, `13px`, `14px` (body), `15px`, `20px`, `22px`, `28px`, `48px`, `64px` | yes |
| `--font-size-hero`, `--font-size-display` | Album/artist page titles and the empty-library title; scale with the window | `clamp(32px, 4.5vw, 56px)`, `clamp(40px, 6vw, 72px)` | yes |
| `--icon-size-sm`, `--icon-size-md` | Icon glyphs sized by font-size | `16px`, `18px` | yes |
| `--font-ui`, `--font-display`, `--font-mono` | Instrument Sans, Fraunces, JetBrains Mono, each ending in CJK/Arabic fallbacks | | yes |
| `--font-weight-regular` / `-medium` / `-strong` | Weights | `400` / `500` / `600` | yes |
| `--tracking` | Multiplies every letter-spacing (`0` turns it off, as Terminal does) | `1` | yes |
| `--line-height` | Body text | `1.45` | yes |
| `--numerals` | `font-variant-numeric` for times and counts | `tabular-nums` | yes |
| `--dur-fast`, `--dur-med`, `--ease-out` | Motion | `120ms`, `220ms`, `cubic-bezier(0.2, 0.8, 0.2, 1)` | yes |
| `--dur-art` | Album-art color moving to the next track's (dynamic color, below) | `600ms` | yes |

## Selectors

Structural elements carry `data-ui="<name>"` and, where useful, `data-state="<state>"`.

| `data-ui` | Element | `data-state` |
|---|---|---|
| `app` | The whole window | |
| `titlebar` | Custom title bar with window controls | |
| `sidebar` | Left navigation | |
| `sidebar-item` | A navigation link | `active`, `idle` |
| `sidebar-playlists` | The playlists list in the sidebar | |
| `sidebar-playlist` | A playlist in it; `data-kind` is `manual`, `smart` or `linked`; `data-drop` is `before`, `after` (a playlist dragged) or `into` (songs dragged) | `active`, `idle` |
| `content` | The raised content sheet | |
| `songs-view`, `recent-view`, `albums-view`, `album-view`, `artists-view`, `artist-view`, `genres-view`, `genre-view`, `folder-tree-view`, `search-view`, `playlist-view`, `missing-view` | A browse view (`missing-view`: a link to an album or artist that no longer exists) | |
| `empty-state` | The message shown when a view has nothing in it | |
| `search-field` | The library search box in the sidebar | |
| `track-table` | A track list (a grid) | |
| `track-column` | A column header | `idle`, `sorted`, `dragging` |
| `track-row` | A track in a list; `data-current` marks the playing track; in a playlist, `data-drop` is `before` or `after` while a drag hovers it and `data-missing` marks a song no longer in the library | `idle`, `selected` |
| `playlist-empty` | An empty playlist's message, also a drop target (`data-drop-target`) unless the playlist is smart | |
| `smart-editor` | The smart-playlist rule editor (a dialog) | |
| `smart-group` | A group of rules in it, the outermost included | |
| `smart-rule` | One rule: field, condition, value | |
| `smart-options` | Limit, sort and order under the rules | |
| `smart-count` | How many songs the rules match right now | |
| `album-tile`, `artist-tile`, `genre-tile` | A tile in a grid of albums, artists or genres | |
| `art` | Album art, wherever it is shown | `ready`, `placeholder` |
| `folder-tree` | The folder tree on the Folders view | |
| `folder-tree-item` | A folder in it | `idle`, `selected` |
| `context-menu` | A right-click or Shift+F10 menu | |
| `library-folders` | The Library folders page (`#/folders`) | |
| `library-root` | One library folder on that page | `idle`, `scanning`, `unavailable`, `failed` |
| `scan-issues` | The "Couldn't import" list | |
| `right-panel` | The right-panel slot; `data-drop-target` while tracks are dragged over it | `queue`, `lyrics` |
| `lyrics` | The lyrics panel | `synced`, `plain`, `none` |
| `lyrics-source` | Where the lyrics come from, under the panel's title | |
| `lyrics-line` | A synced line (`aria-current` on the one playing); its button plays from it | `past`, `active`, `next` |
| `lyrics-text` | Unsynced lyrics | |
| `lyrics-online` | The switch that turns LRCLIB on, with what it sends | |
| `lyrics-editor` | The tap-to-sync dialog | |
| `lyrics-tap-line` | A line in it | `timed`, `next`, `waiting` |
| `lyrics-tap` | Its Tap button | |
| `lyrics-hit` | A song in Search's Lyrics group | |
| `stats` | The Stats page (`#/stats`) | |
| `stats-period` | Its period choice | |
| `stats-summary` | The tiles: `stats-plays`, `stats-time`, `stats-current`, `stats-longest` (each a `dt` label and a `dd` value) | |
| `stats-imported-note` | "Includes N plays from imported history" | |
| `stats-heatmap` | The weekday × hour table; each cell has `data-level` 0 (no plays) to 4 (the busiest hour) | |
| `stats-tracks`, `stats-artists`, `stats-albums` | A top list | |
| `stats-imported` | A top row's count of imported plays | |
| `scrobbling` | The Scrobbling page (`#/scrobbling`) | |
| `scrobble-listenbrainz`, `scrobble-lastfm` | A service's card | `off`, `waiting` (Last.fm sign-in open in the browser), `connected`, `rejected` |
| `scrobble-pending` | What waits to be sent, and why the last send failed | |
| `queue-context` | "Playing from …" under the Up Next title | |
| `queue-section` | An Up Next section | `now`, `manual` (Next in queue), `context` (Next from …) |
| `queue-item` | A row in Up Next; `data-drop` is `before` or `after` while a drag hovers it | `playing` on the now-playing row, else `idle`, `selected` |
| `now-playing` | The now-playing bar | `idle`, `playing`, `paused` |
| `now-playing-art` | Art in the now-playing bar (holds an `art` element) | |
| `now-playing-love` | The Loved toggle in the bar (`aria-pressed`) | |
| `now-playing-lyrics` | The lyrics toggle in the bar (`aria-pressed`) | |
| `now-playing-speed` | Wraps the playback speed menu button; shows the speed when not 1× | `off` (1×), `on` |
| `now-playing-ab-loop` | The A–B loop toggle | `off`, `a` (A set), `on` |
| `now-playing-sleep` | Wraps the sleep timer menu button; shows the time left | `off`, `track` (after this track), `timer` |
| `now-playing-title`, `now-playing-artist` | Track title (a link to its album) and artists (each a link to the artist) in the bar | |
| `now-playing-elapsed`, `now-playing-duration` | Time on either side of the seek bar; the right one is a toggle | elapsed: `exact`, `approximate` (after a seek in VBR MP3 or Vorbis, ADR-046); duration: `total`, `remaining` |
| `now-playing-seek` | The seek bar's area | |
| `now-playing-hover-time` | The time under the pointer, above the seek bar | |
| `now-playing-announcer` | The visually hidden live region that announces track changes | |
| `import-sheet` | The import dialog | |
| `import-url-field` | The link field in the import dialog | |
| `import-refused` | Why a link was refused before anything ran | |
| `import-format` | The "Save as" choice in the import dialog: MP3 V0, V2, 320 kbps or Original | |
| `import-cards` / `import-card` | The links in the import dialog / one of them; `data-state` is the link's | `waiting` (not looked up yet), `looking`, `ready`, `failed` |
| `import-badge` | A label on a link or on one of its playlist's entries | `in-library`, `experimental` (a site that isn't a known source) |
| `import-fixes` | The buttons under a link that failed: retry, wait, skip | |
| `import-entries` / `import-entry-list` / `import-entry` | A playlist link's entries: the section, its scrolling list, one entry | entry: `in-library`, `new` |
| `import-options` | The import's options: format, destination, naming, playlist | |
| `import-destination` | The managed folder the import files into | |
| `import-template` / `import-naming-preview` | The naming template field / the path it makes for an example song | |
| `import-playlist` | Whether a playlist link's songs also go into a playlist | |
| `download-job` | The download in the import dialog | `resolving`, `downloading`, `postprocessing`, `tagging`, `filing`, `indexing`, `done`, `failed`, `canceled` |
| `download-error` | Why a download failed | |
| `downloads` | The Downloads page (`#/downloads`) | |
| `download-row` | A download on it; `data-drop` is `before` or `after` while a queued one is dragged over it | the download's status, as `download-job`, or `queued` |
| `download-pacing` | The line saying when the next download may start | |
| `download-log` | The Details dialog: a download's or look-up's tool log | |
| `fix-hint` | What to do about a failure | `wait` (a site asked to slow down), `skip` |
| `imports-view` | The Import playlists page (`#/imports`) | `idle`, `draft` (a file or a paste is read, not imported yet) |
| `import-paste` | Its field for a pasted list | |
| `import-draft` | What was read, before it is imported | |
| `import-columns` / `import-column-*` | A CSV's column pickers / one of them; `*` is the field: `title`, `artist`, `album`, `duration`, `isrc` | |
| `import-search` | The "Look on YouTube" choice for songs the library lacks | |
| `import-session` | An import, listed on that page | `matching`, `searching`, `done`, `canceled` |
| `import-review` | Its link to the review queue | |
| `import-download` | Its button that downloads the matched songs | |
| `review-view` | The review queue (`#/review`) | |
| `review-bulk` | Its bar for many songs at once | |
| `review-accept-above` / `review-skip-missing` | Accept every match above a score / skip every song not found | |
| `review-empty`, `review-error` | Nothing to review / why a review action failed | |
| `review-songs` / `review-song` | The songs waiting / one of them | `current`, `review`, `not_found` |
| `review-item` | The song being reviewed | `review`, `not_found` |
| `review-source-title` | The song as the import listed it | |
| `review-candidates` / `review-candidate` | The matches found for it / one of them | candidate: `picked`, `idle` |
| `review-score` / `review-why` | A match's score / why it scored that | |
| `review-preview` | A match's preview button | `idle`, `loading`, `playing` |
| `review-search` | The field to search again in your own words | |
| `review-accept`, `review-skip`, `review-next` | Accept the picked match, skip the song, go to the next | |
| `tag-editor` | The tag editor (a dialog) | |
| `tag-summary` | Which songs it edits | |
| `tag-fields` | Its fields | |
| `tag-status` | What the last action did | |
| `tag-tools` | Case fixes, find and replace, auto-tag | |
| `tag-autotag` | Whether auto-tag can identify songs by their sound | `off`, `ready`, `no-key`, `no-ffmpeg`, `no-chromaprint` |
| `tag-preview` / `tag-preview-summary` / `tag-preview-row` | The preview before files change / its summary / one line of it | row: `file`, `change` |
| `find-view` | The Find music page (`#/find`) | `idle`, `searching`, `done`, `failed` |
| `find-field` | Its search field | |
| `find-error` | Why a search or preview failed | |
| `find-results` | The list of results | |
| `find-card` | A result | `song` (an art track), `video` |
| `find-badge` | A label on a result | `song`, `video`, `variant` (Other version), `in-library` |
| `find-preview` | A result's preview button | `idle`, `loading`, `playing` |
| `find-download` | A result's Download button | |
| `playlist-name-dialog` | The dialog that names a new, renamed or saved playlist | |
| `notice-undo` | The Undo button on the newest undoable notice | |
| `notices` | The notice stack | notices use `info`, `warning`, `error` |
| `diagnostics` | The Diagnostics page | |
| `tools` | The Download tools page (`#/tools`) | |
| `tool` | One tool on Download tools and in Diagnostics | `ready`, `missing`, `busy`, `problem` |
| `gallery` | The controls gallery (`#/gallery`) | |
| `gallery-dialog` | The gallery's sample dialog | |
| `about` | The About page (`#/about`) | |
| `license-text` | The dialog showing one package's license | |
| `safe-mode` | The bar saying safe mode is on, with Restart normally (never styled: safe mode loads no stylesheet) | |
| `palette` | The command palette (Ctrl+K) | |
| `palette-input` | Its search field | |
| `palette-option` | A result; `data-kind` is `command`, `view`, `setting`, `playlist`, `download`, `album`, `artist` or `song`; matched letters are `<mark>` | `active`, `idle` |
| `settings-view` | The Settings page (`#/settings`) | |
| `setting` | One setting on it; `data-setting` is its ID | `target` (the one the palette jumped to), `idle` |
| `shortcuts-view` | The Keyboard shortcuts page (`#/shortcuts`) | |
| `shortcut` | One action on it; `data-command` is the command and its args | `default`, `changed` (by the user), `recording` |
| `shortcut-recorder` | The box that records new keys | |
| `shortcut-conflict` | The warning about keys already bound in an overlapping context | |
| `shortcuts-json` | The JSON editor for the user's key changes | |
| `mini` | The mini player window's root; `data-layout` is `strip`, `art` or `text` | `idle`, `playing`, `paused` |
| `mini-art` | The mini player's cover (holds an `art` element; not in the text layout) | |
| `mini-info` / `mini-title` / `mini-artist` | The mini player's track text | |
| `mini-transport` / `mini-toggle` | The mini player's previous, play/pause and next buttons / its play/pause button | |
| `mini-window` | The mini player's layout, expand and close buttons | |
| `mini-progress` | The mini player's progress line (`role=progressbar`) | |
| `sound-view` | The Sound page (`#/sound`): output device, equalizer, balance | |
| `sound-device` | The output device section | `ok`, `missing` (the chosen device isn't connected) |
| `output-device` | The output device picker | |
| `eq` | The equalizer section | |
| `eq-preset`, `eq-mode` | The preset picker and the graphic/parametric switch | |
| `eq-bands` / `eq-band` | The graphic EQ and one of its ten bands | |
| `eq-filter` | One filter of a parametric EQ | |
| `eq-import-file` | The hidden file input behind "Import an AutoEQ preset…" | |
| `theme-editor` | The theme editor, in the right-panel slot | `changed` (unsaved edits), `saved` |
| `theme-token` | One token in it; `data-token` is the token's name | `idle`, `changed` (the theme sets it), `warning` (in a pair that is hard to read) |
| `theme-contrast` | The contrast check's summary | `pass`, `fail` |
| `theme-inspected` | The tokens of the element the inspector picked | |
| `theme-inspect-box` | The box that follows the pointer while inspecting | |
| `desktop-palette` | The desktop palette dialog | |
| `desktop-palette-file` | The line naming the synced file | `off`, `synced`, `problem` (the last read failed; its last colors stay) |
| `desktop-palette-role` | One role's row; `data-role` is `background`, `text` or `accent` | |

React Aria state attributes (`data-hovered`, `data-pressed`, `data-selected`, `data-focus-visible`, `data-disabled`) are present on controls and may be used too.

The document element (`<html>`) carries `data-theme`, the showing theme's ID, and `data-scheme`, `light` or `dark`: the variant showing, or the synced desktop palette's when it maps a background (below).

## Theme files

A theme is JSON, validated against `ThemeFileSchema` in `src/shared/theme/theme.ts` (format 1, ADR-382). The built-in themes in `src/shared/theme/builtin/` are examples.

```json
{
  "format": 1,
  "name": "Dusk",
  "extends": "nightshift",
  "tokens": { "--radius-art": "4px" },
  "dark": { "tokens": { "--accent": "oklch(0.78 0.12 250)" } },
  "light": { "extends": "paper", "tokens": { "--accent": "oklch(0.5 0.15 250)" } },
  "assets": { "background": "background.webp", "grain": "grain.png" },
  "css": "custom.css"
}
```

- **`format`** is `1`. **`name`** is shown in menus (1–64 characters).
- **`tokens`** apply to every variant; a variant's own `tokens` win over them. Only the tokens marked "yes" above may be set.
- **Variants.** `dark` and `light`, at least one in the theme or its parent. A theme with both follows the system's light or dark setting, or the time-of-day switch (setting `appearance.timeOfDay`). One with only one always shows it.
- **`extends`** names a theme to start from, at the top level or per variant (a variant's wins). Its tokens come first, then this file's. A theme that names no variants takes its parent's.
- **Values.** Colors are `oklch(L C H)` or `oklch(L C H / A)`, `transparent`, `var(--token)` or `color-mix(in oklch, …)`; hex, `rgb()` and color names are refused. Other values may use `var()`, `calc()`, `clamp()`, `min()`, `max()`, `oklch()`, `color-mix()`, `cubic-bezier()`, `steps()` and `blur()`, and quoted font names. Nothing else: no `url()`, escapes, `;`, braces, `!important` or `@`. A value is at most 400 characters; a theme sets at most 200 tokens.
- **`assets`** (a background image, a grain texture) and **`css`** belong to theme packs (below). The background covers the base layer, behind the raised panels; the grain replaces the built-in noise. `custom.css` loads while the theme shows, under the same check as a custom stylesheet (below).

### Theme packs

A `.nusictheme` file is a zip of `theme.json`, an optional `custom.css` and the images `assets` names, all at the top level (no folders). Import one from the editor's menu, the palette (**Import theme…**) or `theme.import`; export any theme with **Export theme…** (a built-in one exports as its `theme.json`). An import is refused, with a notice saying why, when the pack:

- is over 20 MB, holds over 200 files, or over 60 MB unpacked;
- has a path that is absolute or uses `..`, a link or a special file;
- holds a folder or any file but `theme.json`, `custom.css` and `png`, `jpg`, `webp` or `svg` images named like `bg.png` (lower case);
- has a `theme.json` that `ThemeFileSchema` refuses, or that names a file the pack lacks;
- has script: script elements, event handlers, `javascript:`, `<foreignObject>`, XHTML, character references (`&#…;`) or entities in an SVG; CSS the stylesheet check (below) refuses;
- has an image that is unreadable, isn't the type its name says, or is over 8192 pixels a side.

User themes are saved in `themes/<id>/` in the app's data folder, one folder each. Deleting one moves its folder to the trash.

### The theme editor

**Theme editor…** in the app menu (or `theme.edit`) opens it beside the app, on the theme showing; the whole app shows the draft while it is open. A built-in theme is saved as a new theme that extends it; a user theme is saved over. Every value goes through `ThemeFileSchema` before the page sees it; one it refuses stays in its field, marked, and changes nothing. Colors have lightness, chroma, hue and opacity sliders, and **Generate**, **Harmonize** and **Randomize** run the palette generator. The contrast check runs after every change. **Inspect** names the tokens that style the next element clicked (or the focused one, with Enter). Undo and redo are `theme.undo` and `theme.redo`: Ctrl+Z and Ctrl+Shift+Z while focus is in the editor (outside its text fields), or the buttons at its top.

Built-in themes: **Nightshift** (the default; it sets no tokens, so it is exactly `tokens.css`), **Paper** (light), **Terminal**, **Vapor**, **Oxide** (high contrast, AAA) and **Follow System** (Paper when the system is light, Nightshift when dark). Pick one, built-in or your own, from the app menu (**Theme**), the palette, the `view.setTheme` command or the `appearance.theme` setting; the window restyles without reloading.

### Dynamic color

Two layers can go over the theme's tokens, in a stylesheet after the theme's. Neither shows while the theme editor previews a draft.

- **Album-art color** (app menu, **Album-art color**; `view.setArtColor`; setting `appearance.artColor`, kept per theme, off by default). **Accent** takes the most vibrant color of the playing album's cover as `--accent` (and so every token the theme derives from it), picks dark or light `--accent-contrast` for it, and moves its lightness until every pair under Contrast passes (AAA for a theme that passes AAA); `--selection` mixes in less of it if a selected row's muted text would fail. **Accent and surfaces** also tints `--surface-0` to `--surface-3` with the cover's main hue, at the same luminance. A grey cover, or none, keeps the theme's accent. The colors move to the next track's over `--dur-art`, at once with reduced motion. The tasks window reads the cover's 64 px thumbnail (k-means in OKLab); main and the page never decode it.
- **Desktop palette** (app menu, **Desktop palette…**; `theme.chooseDesktopPalette`, `theme.stopDesktopPalette`). A JSON or TOML file your desktop writes, such as pywal's `colors.json`, matugen's JSON or an Alacritty theme, is watched and applied within a second of each change. Its colors are listed by dotted key (`special.background`); the dialog maps three of them to the background, the text and the accent (setting `appearance.desktopPaletteMap`, guessed for the common formats). The palette generator builds the theme's colors from them, anchored to the file's background and text, so contrast holds whatever the file says; the background's lightness picks the scheme. A file over 256 KB, or one that can't be read or parsed, keeps the last colors and says why. Only strings that are colors (hex or `oklch()`) are read; nothing else in the file is used.

### Contrast

`checkContrast` (in `theme.ts`) checks the pairs the UI draws: primary and secondary text on every surface; muted and accent-colored text on the base, panels and hover; text on the accent; every text color on a selected row, and primary and muted text in a menu, each over the base and over a panel (translucent colors are blended onto what is under them); the focus ring and state colors as UI marks. AA asks 4.5:1 of text and 3:1 of marks; AAA asks 7:1 of both. Every built-in theme passes AA except Nightshift's muted text on hover, menus and selected rows (recorded gaps, ADR-384), and Oxide passes AAA. The palette generator (`palette.ts`) builds a passing set from one to three seed colors.

## Custom CSS

**Custom stylesheet…** in the app menu (or `theme.chooseCustomCss`) picks a `.css` file; **Stop using …** (`theme.stopCustomCss`) forgets it. The file is watched: a save applies within a second, in the main window and the mini player. Style the selectors above and the tokens; a rule here wins over the theme's at the same specificity.

Order, last wins: the theme's tokens, dynamic color, the theme's `custom.css`, your stylesheet. Each is a constructable stylesheet adopted on the document.

A stylesheet is refused, with a notice saying why, and the last good one stays, when it:

- is over 256 KB;
- has a backslash escape (write characters as themselves);
- has `@import` (put the rules in the file);
- has script from old engines: `javascript:`, `expression()`, `-moz-binding`, `behavior:`;
- names an image any way but `url()`, or has a `url()` that isn't a `nusic-media:` URL the app made or inline `data:`. Fonts load only from the app (`font-src 'self'`): use installed fonts by name.

The check reads comments too. A file that can't be read keeps the last good version.

## Safe mode

Safe mode starts with the default theme (Nightshift), no theme or custom stylesheet, no album-art color or desktop palette, and integrations off (auto-tag, online lyrics, MusicBrainz, SponsorBlock, clipboard watching, search, global shortcuts). Settings you change are kept and take effect after a normal start. A bar at the top of the window says safe mode is on; **Restart normally** (`app.leaveSafeMode`) leaves it. Choosing a stylesheet or a desktop palette waits for a normal start. Stopping a stylesheet works (**Stop using …** stays in the menu), so one that breaks the window can be turned off.

Start in safe mode with:

- `--safe-mode` on the command line;
- Shift as the window appears: a question asks whether to restart in safe mode. Windows repeats a held Shift, so holding it from launch works there. On Linux a key held before the window has focus isn't reported, so press Shift once the window shows;
- the offer after three launches in a row that didn't finish starting.

## What themes cannot do

Run code, load remote resources, or restyle security prompts. A theme's tokens go through the CSSOM, one value at a time, in a stylesheet of its own. Its `custom.css` and your stylesheet can style any element in the window, so nothing that asks for consent lives there: every security prompt (tool downloads, the download notice, links from outside the app, unknown sites, dropped files, file changes, deletes, safe mode) is a native dialog that no stylesheet reaches (security.md §7). A pack's images are drawn only as CSS images, through URLs the app builds (`--theme-background` and `--theme-grain`, which themes cannot set).
