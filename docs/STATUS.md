# STATUS

_Last updated: 2026-12-15_

## Current position

Phase 0 — Foundation, security baseline and spikes · milestones **0.1–0.2 code-complete**, next **0.3 Persistence and logging**

## Decisions for the maintainer

The spec assumes the default in each row until told otherwise. Items marked **blocking** must be answered before the milestone named.

| # | Decision | Default assumed | Blocking |
|---|---|---|---|
| 1 | `APP_ID` owner (`io.github.<owner>.nusic`) and repository URL (used in the User-Agent) | `guy5116`, taken from the git remote (`src/shared/constants.ts`). Please confirm | **0.5 packaging** |
| 2 | Scope: personal and non-commercial, possibly open-sourced later | Yes | — |
| 3 | Repository license | None yet; add before publishing | Before any public release |
| 4 | Default download format | MP3 V0 (Original available) | — |
| 5 | SponsorBlock trimming | Asked in onboarding, off until answered | — |
| 6 | Windows code signing | None (SmartScreen will warn) | Before distributing installers |
| 7 | Final tagline wording | "The new way to listen to music" | — |
| 8 | Who labels the matcher golden set (150+ items) | The maintainer, in milestone 3.2 | **3.2 gate** |
| 9 | Last.fm scrobbling with user-supplied key, or ListenBrainz only | Both offered | — |

## Done this session

- **0.1 Scaffold:** electron-vite (Vite 8) with strict TS 6.0, separate bundles for main, three sandboxed CJS preloads, and the UI / engine / tasks pages. ESLint (strict-type-checked, react-hooks, security bans), Stylelint (token-only colors), Prettier, Vitest (on Electron's Node, ADR-021), Playwright `_electron`. Every command in CLAUDE.md exists (`golden:*` are stubs until 3.2). `gen:fixtures` (ffmpeg audio set, gapless pair, seek clicks, hostile files) and `gen:library` (2,000 tracks in < 1 s) work. CI workflow for Ubuntu and Windows. Local `npm run package` builds AppImage, pacman and deb; `fuses:check` passes on the release flavor.

- **0.2 Shell:** `nusic-app://` serves bundles with per-window CSP headers; dev adds only the Vite origin, its websocket and the ADR-019 nonce. `nusic-media://` with hand-rolled Range + CORS (unit-tested, incl. symlink escapes and a fast-check property on range parsing); until 1.1 it serves generated fixtures by ID when `NUSIC_FIXTURE_DIR` is set (non-release only). Navigation/new-window guards, deny-by-default permissions with the expected S7 allowlist. Typed IPC contract → generated preload API, router with sender/origin/window/zod checks. `defineCommand` + dispatcher with origin allowlists and a deep-link rate limit; `defineSetting` with all four scopes (app/profile in atomic, versioned JSON files; library/device in memory until 0.3). Single-instance argv → CLI parser; a `nusic://` URL makes every other argument ignored. Engine window with the full graph skeleton and an element deck; engine ↔ UI MessagePort brokered by main. `--smoke-test`.
- E2E (unpackaged and packaged e2e flavor, 9 tests): webPreferences, per-window CSP, inline-script and UI→media blocking, navigation/new-window blocking, IPC validation, the engine hearing a generated tone through the Web Audio path, argv deep link, packaged build ignoring the dev origin. `npm run smoke` passes; `fuses:check` passes on both flavors.
- Looked at `npm run shot -- shell` (dark warm background, serif wordmark, window controls top right). Dev mode loads under its CSP with no console errors.

## In progress (exact next step)

- 0.3 Persistence: better-sqlite3 + Drizzle migrations, `meta`, `quick_check`, backups; library/device setting scopes on the database; secrets via `safeStorage`; log files with rotation; Diagnostics stub; failure handling.

## Next up

- …

## Awaiting maintainer (`[manual]` checks)

| Milestone | Check | How to verify |
|---|---|---|
| | | |

## Blockers and questions

- ADR-019: dev builds add a fixed style nonce to the CSP so Vite can inject styles. Please confirm this dev-only exception is acceptable.
- The spec repo layout lived in `nusic-spec/`; it now sits at the repository root as architecture.md §12 describes.

## Known issues

- …

## Measurements

- Performance budgets (docs/spec/testing.md §8): …
- Matcher golden set: precision …, coverage …
