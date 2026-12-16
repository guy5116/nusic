# STATUS

_Last updated: 2026-12-15_

## Current position

Phase 0 — Foundation, security baseline and spikes · milestones **0.1–0.5 code-complete**, next **0.6 Spikes S1–S7**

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

- **0.3 Persistence:** better-sqlite3 + Drizzle migrations (`src/main/db/migrations`, shipped as `resources/migrations`), the full data-model schema plus FTS5 (contentless-delete word index, trigram index, names index), WAL, `quick_check` at startup with move-aside + restore of the newest good backup, daily `VACUUM INTO` backups (keep 7), `meta` with schema version, minimum app version and library UUID; a newer database is refused with a dialog. Library-scope settings live in `meta`, device-scope in `device_profiles` (device key `default` until 4.3). Secrets in one async-`safeStorage` file with key-rotation re-encryption; on bare compositors the libsecret switch is set before `ready` (ADR-024, verified on this Hyprland machine). Rotating log files (`userData/logs`, 5 MB × 3) behind the redacting logger, with a log-scan test. `#/diagnostics` shows versions, the secrets backend (warns on `basic_text`) and database facts, never paths. Failure handling: engine crash → recreated and re-brokered, second crash in 60 s → notice; UI crash → reload; uncaught exception → redacted log, native dialog, quit; database restore/reset → notice in the UI.
- E2E now runs with the Chromium sandbox on (12 tests, unpackaged and packaged e2e flavor): settings in all four scopes survive a restart, Diagnostics renders, engine and UI renderer kills recover. Looked at `npm run shot -- diagnostics`.

- **0.4 Design foundation:** bundled Instrument Sans, Fraunces (optical size) and JetBrains Mono via Fontsource (ADR-027), every stack ending in CJK/Arabic fallbacks; layout and grain tokens. App shell: sidebar (wordmark, app menu, library links, playlists section, Import), the content area as a raised sheet over a grained base, the right-panel slot (Up next, toggled by the new `view.toggleQueue` command), an idle now-playing bar, and the library empty state. React Aria Components wrapped with token styles in `src/renderer/ui/controls.tsx`: button (primary, quiet, icon, toggle), menu, dialog (the import sheet now uses it), slider, list; `#/gallery` shows them all. React Aria's inline style is pre-empted so the CSP stays strict (ADR-026). The title bar follows the `window.titlebar` setting. `docs/THEMING.md` lists tokens and `data-ui` selectors.
- Fixed: main marked the UI "not ready" on in-page hash navigation, which queued every UI command forever after the first route change (new E2E test).
- Looked at `npm run shot -- songs`, the open menu, the Up next panel with the import dialog, and `#/gallery`; no console errors.

- **0.5 Security baseline and packaging:** the shell items of security.md §2–§5 were already in place from 0.1–0.3. New: third-party license notices generated at build time (`scripts/licenses.ts`, a Vite plugin over every bundled module plus the production `dependencies` closure and Electron) into `resources/licenses/third-party.json`, shipped as an extra resource and shown on `#/about` (version, runtime, source link through `openExternalSafe`, per-package license text). Dropped the empty `resources/fonts` extra resource. Scrollbars follow the tokens. `npm audit --omit=dev` is clean; dev-tool findings triaged in ADR-028.
- Verified this session: unpackaged E2E 13 pass / 1 skip; packaged e2e flavor 14 pass; `fuses:check` on both flavors; `npm run smoke` on the release flavor; AppImage, pacman and deb build. Security checklist (§9) walked: new channels `diagnostics.get` and `about.licenses` go through the router's zod and origin checks and have E2E coverage; no new hosts, no child processes, no writes outside `userData`.
- CI: Ubuntu was green on 0.3 (check, E2E, packaging, fuses, smoke). Windows failed one Linux-only unit test, now limited to Linux.

## In progress (exact next step)

- 0.6 Spikes S1–S7: run them in parallel, each ending in an ADR and the spec updates it implies.

## Next up

- The Phase 0 gate with the `phase-reviewer` subagent, then Phase 1 (1.1 scanner).

## Awaiting maintainer (`[manual]` checks)

| Milestone | Check | How to verify |
|---|---|---|
| 0.1–0.5 | **gate** Packaged release builds launch on your Linux (Wayland) and Windows machines | `npm run package`, then run the AppImage / NSIS installer |
| 0.5 | Confirm the `APP_ID` owner (decision #1) | Edit `APP_OWNER` in `src/shared/constants.ts` if `guy5116` is wrong |

## Blockers and questions

- ADR-019: dev builds add a fixed style nonce to the CSP so Vite can inject styles. Please confirm this dev-only exception is acceptable.
- The spec repo layout lived in `nusic-spec/`; it now sits at the repository root as architecture.md §12 describes.

## Known issues

- Safe mode after three launch crashes (architecture.md §10) waits for 6.4, when there are themes, custom CSS and integrations to turn off. Restoring queue and position after an engine crash waits for the queue (1.4); today the engine is recreated empty.
- The database restore path does not yet rescan to reconcile (no scanner until 1.1).

## Measurements

- Performance budgets (docs/spec/testing.md §8): …
- Matcher golden set: precision …, coverage …
