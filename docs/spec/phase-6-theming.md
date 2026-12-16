# Phase 6 — Design system, theming and customization

**Goal:** every pixel themeable, every layout and behavior adjustable, and still hard to make ugly.

Read with: security.md §7, architecture.md §6 and §11, `docs/THEMING.md`.

## 6.1 Theme engine and built-in themes

- Tokens (CSS custom properties) cover:
  - **Color:** surface levels, text levels, accent and its contrast color, success, warning, danger, focus ring, selection, scrollbar
  - **Typography:** families, size scale, weights, tracking, line height, tabular numerals
  - **Shape, space, depth:** radius scale, spacing scale with a density multiplier, elevation shadows, blur and translucency levels
  - **Motion and art:** durations, easing, art corner radius and shadow
- Colors are defined in OKLCH. A palette generator builds full ramps from one to three seed colors with perceptual lightness steps, plus "Harmonize" and "Randomize (tasteful)".
- Theme file: versioned JSON with `extends` inheritance, light and dark variants, optional assets (background image, grain texture) and optional `custom.css`. Validated with zod.
- Built-in themes:
  - **Nightshift** — the default warm dark
  - **Paper** — editorial light
  - **Terminal** — monospace, ANSI palette, TUI-style borders
  - **Vapor** — synthwave
  - **Oxide** — high contrast, AAA text
  - **Follow System** — light/dark automatically, with optional time-of-day switching

## 6.2 Theme editor

- Live preview of the whole app while editing.
- Token inspector: click any element to see which tokens style it.
- Contrast checker that flags unreadable combinations as you edit.
- Undo history; export and import `.nusictheme` (format and limits in security.md §7).

## 6.3 Dynamic color and desktop palette sync

- **Album-art accent:** the tasks window extracts a palette (k-means in OKLab on a downsampled image) and picks the most vibrant color that passes contrast against the current surfaces, adjusting lightness when needed. About 600 ms transition between tracks. Per-theme strength: off, accent only, accent plus tinted surfaces.
- **Desktop palette sync:** watch a palette file (pywal `colors.json`, matugen output, or any JSON/TOML through a mapping screen) and apply it live as a theme layer. Reading a user-chosen file is the only access involved.

## 6.4 Custom CSS and safe mode

- A user stylesheet with live reload, loaded as a constructable stylesheet (no `@import`; CSP blocks remote `url()`).
- Public selectors: `data-ui="sidebar|track-row|now-playing|…"` and `data-state`, documented in `docs/THEMING.md` and treated as a public API (renames need a changelog entry).
- Security prompts cannot be restyled (security.md §7).
- Safe mode: `--safe-mode`, holding Shift at startup, or offered after repeated crashes.

## 6.5 Layout, behavior and window chrome

- Sidebar: reorder or hide items, pin playlists, collapse to icons.
- Panels (queue, lyrics, info): right, bottom or floating; resizable; remembered per view.
- Now-playing bar presets (classic, centered, minimal, art-forward), top or bottom.
- Track list: columns, row density (compact, comfortable, spacious), zebra striping, per-row art, album-grouped mode.
- Album grid: size, captions, hover actions, art shape.
- **Window chrome:** custom titlebar, native, or none (for tiling compositors). Windows 11 Mica/Acrylic through `backgroundMaterial`; macOS vibrancy. On Linux, real transparency where the compositor supports it, otherwise in-app blur over art-derived backgrounds so the look is consistent.
- **Fonts:** bundled pairings, or any installed font. The picker lists installed families through `queryLocalFonts()` (the UI's `local-fonts` check, ADR-011; no user gesture needed), with a free-text fallback. Base size, UI scale, tabular-numerals toggle.
- Icons: Phosphor weight from thin to duotone.
- Motion: full, reduced, none (default follows the OS).

## 6.6 Profiles and settings UI

- **Profiles** bundle every `profile`-scope setting: theme, layout, EQ, playback behavior. Named ("Work", "Party", "Night"), switchable from the palette or tray, with an optional schedule. `app`, `library` and `device` settings are not part of a profile.
- Importing a profile or theme never changes `app`-scope settings such as integrations, tool paths or network options.
- **Settings UI** generated from the `defineSetting` registry: searchable, every setting shows "changed from default" with a reset, import and export.

## Exit criteria

- [ ] `[auto]` Stylelint finds no raw color literals outside token files.
- [ ] `[auto]` Visual snapshot tests for every built-in theme on the main views (Linux CI is the reference renderer).
- [ ] `[auto]` The contrast checker flags body text below 4.5:1; Oxide passes AAA on all token pairs.
- [ ] `[auto]` `.nusictheme` import rejects oversized packs, zip-slip paths, symlinks, disallowed file types, invalid schemas and any JavaScript.
- [ ] `[auto]` A hostile theme that tries to hide or restyle a security prompt has no effect on it.
- [ ] `[auto]` Safe mode recovers from deliberately broken custom CSS.
- [ ] `[auto]` Importing a profile leaves `app`-scope settings untouched.
- [ ] `[local]` A palette-file change applies in under a second; screenshots of each theme reviewed.
- [ ] `[manual]` The maintainer signs off on the look of the built-in themes and the theme editor.
