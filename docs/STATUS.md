# STATUS

_Last updated: 2026-12-15_

## Current position

- **Phase 0:** 0.1–0.5 done. In 0.6, spikes S1, S2, S4, S5 and S7 are merged into the spec; S3 (seek accuracy) and S6 (50k-row table) are still running. The Phase 0 **gate** (packaged builds on your machines) is open.
- **Phase 1:** 1.1 (scanner) is done and passed its phase review. 1.4 (engine and queue) is code-complete but failed its review; fixes are in progress on `m1.4-engine-queue`. 1.1 and 1.4 were pulled forward in parallel because they don't depend on each other.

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

- **0.2 Shell:** `nusic-app://` serves bundles with per-window CSP headers; dev adds only the Vite origin, its websocket and the ADR-019 nonce. `nusic-media://` with hand-rolled Range + CORS (unit-tested, incl. symlink escapes and a fast-check property on range parsing); until 1.1 it serves generated fixtures by ID when `NUSIC_FIXTURE_DIR` is set (non-release only). Navigation/new-window guards, deny-by-default permissions (now the ADR-011 allowlist from spike S7). Typed IPC contract → generated preload API, router with sender/origin/window/zod checks. `defineCommand` + dispatcher with origin allowlists and a deep-link rate limit; `defineSetting` with all four scopes (app/profile in atomic, versioned JSON files; library/device in memory until 0.3). Single-instance argv → CLI parser; a `nusic://` URL makes every other argument ignored. Engine window with the full graph skeleton and an element deck; engine ↔ UI MessagePort brokered by main. `--smoke-test`.
- E2E (unpackaged and packaged e2e flavor, 9 tests): webPreferences, per-window CSP, inline-script and UI→media blocking, navigation/new-window blocking, IPC validation, the engine hearing a generated tone through the Web Audio path, argv deep link, packaged build ignoring the dev origin. `npm run smoke` passes; `fuses:check` passes on both flavors.
- Looked at `npm run shot -- shell` (dark warm background, serif wordmark, window controls top right). Dev mode loads under its CSP with no console errors.

- **0.3 Persistence:** better-sqlite3 + Drizzle migrations (`src/main/db/migrations`, shipped as `resources/migrations`), the tables Phases 0–1 need plus FTS5 (contentless-delete word index, trigram index, names index), WAL, `quick_check` at startup with move-aside + restore of the newest good backup, daily backups through SQLite's online backup API (keep 7), `meta` with schema version, minimum app version and library UUID; a newer database is refused with a dialog. Library-scope settings live in `meta`, device-scope in `device_profiles` (device key `default` until 4.3). Secrets in one async-`safeStorage` file with key-rotation re-encryption; on bare compositors the libsecret switch is set before `ready` (ADR-024, verified on this Hyprland machine). Rotating log files (`userData/logs`, 5 MB × 3) behind the redacting logger, with a log-scan test. `#/diagnostics` shows versions, the secrets backend (warns on `basic_text`) and database facts, never paths. Failure handling: engine crash → recreated and re-brokered, second crash in 60 s → notice; UI crash → reload; uncaught exception → redacted log, native dialog, quit; database restore/reset → notice in the UI.
- E2E now runs with the Chromium sandbox on (12 tests, unpackaged and packaged e2e flavor): settings in all four scopes survive a restart, Diagnostics renders, engine and UI renderer kills recover. Looked at `npm run shot -- diagnostics`.

- **0.4 Design foundation:** bundled Instrument Sans, Fraunces (optical size) and JetBrains Mono via Fontsource (ADR-027), every stack ending in CJK/Arabic fallbacks; layout and grain tokens. App shell: sidebar (wordmark, app menu, library links, playlists section, Import), the content area as a raised sheet over a grained base, the right-panel slot (Up next, toggled by the new `view.toggleQueue` command), an idle now-playing bar, and the library empty state. React Aria Components wrapped with token styles in `src/renderer/ui/controls.tsx`: button (primary, quiet, icon, toggle), menu, dialog (the import sheet now uses it), slider, list; `#/gallery` shows them all. React Aria's inline style is pre-empted so the CSP stays strict (ADR-026). The title bar follows the `window.titlebar` setting. `docs/THEMING.md` lists tokens and `data-ui` selectors.
- Fixed: main marked the UI "not ready" on in-page hash navigation, which queued every UI command forever after the first route change (new E2E test).
- Looked at `npm run shot -- songs`, the open menu, the Up next panel with the import dialog, and `#/gallery`; no console errors.

- **0.5 Security baseline and packaging:** the shell items of security.md §2–§5 were already in place from 0.1–0.3. New: third-party license notices generated at build time (`scripts/licenses.ts`, a Vite plugin over every bundled module plus the production `dependencies` closure and Electron) into `resources/licenses/third-party.json`, shipped as an extra resource and shown on `#/about` (version, runtime, source link through `openExternalSafe`, per-package license text). Dropped the empty `resources/fonts` extra resource. Scrollbars follow the tokens. `npm audit --omit=dev` is clean; dev-tool findings triaged in ADR-028.
- Verified this session: unpackaged E2E 13 pass / 1 skip; packaged e2e flavor 14 pass; `fuses:check` on both flavors; `npm run smoke` on the release flavor; AppImage, pacman and deb build. Security checklist (§9) walked: new channels `diagnostics.get` and `about.licenses` go through the router's zod and origin checks and have E2E coverage; no new hosts, no child processes, no writes outside `userData`.
- CI: Ubuntu was green on 0.3 (check, E2E, packaging, fuses, smoke). Windows failed one Linux-only unit test, now limited to Linux.

- **Phase 0 review** (fresh-eyes reviewer over 0.1–0.5, verdict *pass with findings*). Fixed:
  - the logger leaked Basic credentials, cookie headers and headers logged as objects;
  - the tasks window now exists (on demand, torn down after 60 s idle);
  - a failed window load no longer quits the app;
  - settings writes are serialized;
  - the NSIS and portable builds now have distinct names;
  - the `child_process` ban covers `require()` and `import()`;
  - Prettier runs in `npm run check`, and CI runs `fuses:check -- --all`;
  - E2E refuses a release build in `out/` (it ignores `NUSIC_USER_DATA` and would write to the real profile);
  - CSP scheme names come from constants.

  Deferred: font-size tokens; gating the engine debug hook and `#/gallery` to non-release builds; `{{app}}` interpolation in `en.json`.
- **0.6 spikes merged so far.** Each ADR replaced its placeholder in DECISIONS.md and applied its spec changes; harnesses are in `spikes/<id>/`.
  - S1 → ADR-007: OS media controls through Chromium's MediaSession.
  - S2 → ADR-008: gapless starts on the element, then hands off to decoded buffers.
  - S4 → ADR-012: plain YouTube search; Nusic manages the unpacked yt-dlp builds.
  - S5 → ADR-009: atomic tag writes in a utility process; taglib-wasm is *proposed*, pending your approval of the dependency.
  - S7 → ADR-011: the engine passes only the `speaker-selection` check, the UI only `local-fonts`, and `media` is never allowed. Applied in `guards.ts`, with an E2E test that no microphone labels are visible and `getUserMedia` fails.
  - OS media controls now dispatch only transport commands.
- **CI on Windows:**
  - `.gitattributes` forces LF, which fixed the Prettier check on Windows.
  - Playwright failures now show as GitHub annotations.
  - `argv.spec` could never launch on Windows. Electron refuses to start when a switch follows a URL argument (its CVE-2018-1000006 guard), so the test now covers both the realistic `-- <url>` form and that refusal.

- **1.1 Library roots and scanner** (ADR-030–037).
  - **Folders:** add and remove library folders, watched or managed. Roots may not overlap. Symlinks are followed only inside a root, with loop detection.
  - **Scanner:** a utility process; main validates every record with zod and writes them in batches. It restarts after crashes and isolates a file that crashes it twice. Rescans are incremental, with a 2 s mtime tolerance.
  - **Library data:** artists, albums, credits and the FTS indexes are filled in.
  - **Moves and missing files:** a moved file keeps its stats (matched by size and duration). Removing a root or unplugging a drive marks tracks missing and keeps their stats. Roots are soft-removed.
  - **Watching:** chokidar, with the periodic fallback shown in Diagnostics; drive reconnects trigger a rescan.
  - **Couldn't import:** the list uses a new `scan_issues` table.
  - **Playback:** `nusic-media://track/<id>`.
  - **UI:** the Library folders page and scan progress.
  - **Verified:** check, 133 unit tests; E2E, 17 pass and 1 skip; packaged e2e flavor, 18 pass, so the scanner starts from inside the asar; `npm audit --omit=dev` is clean. Phase review passed; its nine findings are fixed.

## In progress (exact next step)

- 0.6: S3 and S6 are still running. When each finishes, merge its ADR (ADR-018, ADR-010) and spec changes, then tighten the 1.4 seek test to S3's per-format bounds.
- 1.4: the agent is fixing the review findings on `m1.4-engine-queue`. The main one: the "give up after 3 unplayable tracks" guard never tripped. After that: merge main, re-run the review, merge.

## Next up

- 1.2 covers (uses the tasks window and the scanner's pass-2 hook), 1.3 views and search (after S6 / ADR-010), 1.5 now playing and OS controls (after 1.4, per ADR-007), 1.6 playlists.

## Awaiting maintainer (`[manual]` checks)

| Milestone | Check | How to verify |
|---|---|---|
| 0.1–0.5 | **gate** Packaged release builds launch on your Linux (Wayland) and Windows machines | `npm run package`, then run the AppImage / NSIS installer |
| 0.5 | Confirm the `APP_ID` owner (decision #1) | Edit `APP_OWNER` in `src/shared/constants.ts` if `guy5116` is wrong |
| 0.6 | Windows media overlay (SMTC) shows title, artist and art (S1) | Procedure in `spikes/s1/README.md` |
| 1.1 | Unplugging and reconnecting a library drive marks tracks missing, then restores them | Add a folder on a USB drive, unplug it, plug it back |

## Blockers and questions

- ADR-019: dev builds add a fixed style nonce to the CSP so Vite can inject styles. Please confirm this dev-only exception is acceptable.
- ADR-009: taglib-wasm (MIT, one dependency) is the proposed tag writer. It's a new runtime dependency, so it needs your approval (rule 8). It isn't installed; 2.4 is the first milestone that needs it.
- ADR-037: with `~/Music` watched, "Create the Nusic folder" is refused, because the default managed folder `~/Music/Nusic` would overlap a watched root. Should a managed folder be allowed inside a watched one?
- ADR-033: files that fail to import are listed only for audio extensions. Is that the scope you want?
- testing.md §8: click → audio is now measured to the first rendered frame, with `outputLatency` recorded separately. PipeWire reports 230–260 ms of device latency, so the old 150 ms end-to-end budget couldn't be met (S2, ADR-008).
- The spec repo layout lived in `nusic-spec/`; it now sits at the repository root as architecture.md §12 describes.

## Known issues

- Safe mode after three launch crashes (architecture.md §10) waits for 6.4, when there are themes, custom CSS and integrations to turn off. Restoring queue and position after an engine crash waits for the queue (1.4); today the engine is recreated empty.
- The database restore path does not yet rescan to reconcile (no scanner until 1.1).

## Measurements

- Performance budgets (docs/spec/testing.md §8): …
- Matcher golden set: precision …, coverage …
