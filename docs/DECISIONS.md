# Decisions

Short ADRs: context → decision → consequences. Add new ones at the bottom. When a decision changes a spec file, update that file in the same commit.

## ADR-001 — Audio lives in a hidden engine window

**Context.** Playback must survive UI reloads, close-to-tray and the mini player.
**Decision.** A hidden, sandboxed window owns the Web Audio graph. UI windows talk to it over a brokered MessagePort.
**Consequences.** Cross-window messaging and a second renderer's memory. `src/engine` has no UI dependencies, so it could be mounted inside the UI window if this proves painful.

## ADR-002 — External tools are managed, not bundled

**Context.** yt-dlp must update on YouTube's schedule, independent of app releases; ffmpeg builds carry license obligations; installers should stay small.
**Decision.** Nusic installs yt-dlp, ffmpeg and Deno on consent, verifies them, and can update or roll them back. System-provided copies are accepted under the ownership rule in security.md §3.
**Consequences.** A first-run install step; a tool manager to maintain.

## ADR-003 — Deno is the default JavaScript runtime for yt-dlp

**Context.** YouTube downloads need an external JavaScript runtime. Electron's own binary cannot serve as Node because the `RunAsNode` fuse is off.
**Decision.** Manage Deno (yt-dlp's default). A system Deno or Node may be selected instead.
**Consequences.** A large extra download, disclosed at consent.

## ADR-004 — Nusic owns final file paths

**Context.** Titles and tags are attacker-controlled input.
**Decision.** yt-dlp writes only ID-based names (main file, thumbnails and chapter files) into a per-job staging directory. Nusic tags, names and files the result.
**Consequences.** No metadata-derived path ever reaches an external tool. Chapter titles must come from resolve data.

## ADR-005 — Themes are data

**Decision.** JSON, images, and CSS without `@import`. Never JavaScript. Security prompts cannot be restyled.
**Consequences.** No scripted themes; a possible extension API is a separate, sandboxed matter (Phase 8).

## ADR-006 — The UI is served from `nusic-app://`, not `file://`

**Decision.** A custom standard scheme gives a real origin for CSP and CORS and avoids `file://` privileges.
**Consequences.** All origin checks go through `allowedOrigins()`, which also admits the Vite origin in development only.

## ADR-007 — OS media controls · _to be decided by spike S1_

Options: Chromium's MediaSession integration, or Nusic's own MPRIS service over D-Bus (and whether a silent media element is needed to hold the session during buffer playback).

## ADR-008 — Gapless strategy · _to be decided by spike S2_

Options: element start with crossfade handoff to a decoded buffer; decode first; WebCodecs + AudioWorklet streaming. Fixed constraints are in architecture.md §7.

## ADR-009 — Tag writer · _to be decided by spike S5_

Candidates: `node-taglib-sharp`, `taglib-wasm`; fallback of letting yt-dlp embed tags for downloads only. Must cover MP3, M4A, Opus, Ogg Vorbis and FLAC with cover art, preserve unknown frames, and write atomically. Also settles the default ID3 version.

## ADR-010 — Large-list component · _to be decided by spike S6_

Preferred: React Aria Components `Table` + `Virtualizer`. Fallback: `@tanstack/react-virtual` with hand-built semantics.

## ADR-011 — Permission allowlist · _to be decided by spike S7_

The smallest per-window set that allows listing output devices, `setSinkId`, and the installed-font picker.

## ADR-012 — Candidate search and yt-dlp binary flavor · _to be decided by spike S4_

How YouTube Music candidates are fetched, which fields are available without a per-candidate request, and whether Nusic manages the one-file or the unpacked yt-dlp build.

## ADR-013 — Per-window Content Security Policy

**Context.** One policy for all windows either blocks the engine from fetching audio for decoding or gives the UI more than it needs.
**Decision.** Each window type gets its own policy (security.md §2). Only the engine may `fetch` from `nusic-media:`; only the viz frame may use `'unsafe-eval'`.

## ADR-014 — Two build flavors

**Context.** Playwright attaches through the Node inspector, which the hardened release build disables.
**Decision.** A `release` flavor with full fuses and an `e2e` flavor that differs only in that fuse and is never published. Release builds get a smoke test instead.

## ADR-015 — Untrusted images are decoded only in sandboxed renderers

**Decision.** Cover art and remote thumbnails are stored and served as bytes by main and decoded by the tasks window or the UI. `nativeImage` is not used on untrusted input.

## ADR-016 — React Aria Components for UI primitives

**Context.** The Songs view needs a virtualized, keyboard-navigable, multi-select, drag-and-drop table with accessible semantics.
**Decision.** Use React Aria Components for primitives and collections, styled with tokens. Confirmed or replaced by spike S6.

## ADR-017 — Spec layout

**Decision.** CLAUDE.md stays short and points to `docs/spec/` files that are read on demand, not imported, so sessions load only what they need.

## ADR-018 — Media protocol and seek accuracy · _to be decided by spike S3_

Confirms manual Range handling and CORS for `nusic-media://` under Web Audio, and records the achievable seek accuracy per format (used by Phase 1's exit criteria).

## ADR-019 — Dev-only style nonce for Vite's injected styles

**Context.** In dev, Vite injects CSS as `<style>` elements, which the strict `style-src 'self'` blocks. security.md §2 allows dev builds to add only the Vite origin and its websocket.
**Decision.** Dev CSP also carries one fixed nonce (`electron.vite.config.ts` `DEV_STYLE_NONCE`) on `style-src`, set through Vite's `html.cspNonce`. Production builds extract CSS to files and never carry it; the packaged-CSP test asserts that.
**Consequences.** A dev-only relaxation of a dev-only policy. Flagged in STATUS.md for the maintainer.

## ADR-020 — No `@vitejs/plugin-react`; TypeScript pinned to 6.0

**Context.** The React plugin's Fast Refresh needs an inline preamble script, which `script-src 'self'` forbids. typescript-eslint supports TypeScript `<6.1`, while TypeScript 7 is current.
**Decision.** Vite compiles TSX natively (Oxc, automatic runtime); dev changes reload the page instead of hot-swapping components. TypeScript stays on 6.0.x until typescript-eslint supports 7.
**Consequences.** One fewer dependency and no CSP exception; slightly slower UI iteration in dev.

## ADR-021 — Unit tests run on Electron's Node

**Context.** better-sqlite3 is compiled for Electron's ABI; the system Node cannot load it, and keeping two builds is fragile.
**Decision.** `npm test` runs Vitest through `scripts/electron-node.mjs` (`ELECTRON_RUN_AS_NODE=1`). The npm `electron` binary is unfused; only packaged builds turn `RunAsNode` off.
**Consequences.** Tests exercise the exact runtime the app ships with.

## ADR-022 — npm lifecycle scripts are off everywhere

**Context.** security.md threat 7 asks CI to install with `--ignore-scripts`.
**Decision.** `.npmrc` sets `ignore-scripts=true` for local installs too. `npm run setup` performs the two installs scripts would have done (Electron's binary, the native rebuild).
**Consequences.** After `npm install`, run `npm run setup` once.

## ADR-023 — electron-builder config is `electron-builder.config.mjs`

**Context.** architecture.md §12 names `electron-builder.yml`, but artifact names, fuses and product names depend on the flavor and on `src/shared/constants.ts`, which YAML cannot import.
**Decision.** A JS config imports the constants through Node's type stripping and flips fuses in an inline `afterPack` using `@electron/fuses`. Flavor comes from `NUSIC_FLAVOR`.
**Consequences.** Names stay in one place. Node ≥ 22.18 is needed to package.

## ADR-024 — Keyring selection on bare compositors: a switch, not a relaunch

**Context.** platform-notes.md asks Nusic to relaunch with `--password-store=gnome-libsecret` when the desktop is unrecognized and a Secret Service provider exists *(verify)*. Verified on Hyprland with Electron 45.7: `app.commandLine.appendSwitch('password-store', …)` before `ready` selects `gnome_libsecret`, so no relaunch is needed. Electron 45 also deprecates the synchronous `safeStorage` calls.
**Decision.** Before `ready`, on Linux, if no `password-store` switch was given, the desktop is not one Chromium recognizes, and `org.freedesktop.secrets.service` is installed in an `XDG_DATA_DIRS` D-Bus services folder (that is, a provider can be activated on the session bus), append the switch (`src/main/secrets.ts`). An explicit switch always wins. `SecretStore` uses the async API and re-encrypts when `shouldReEncrypt` is set.
**Consequences.** One launch, no flicker. Playwright's Electron loader forces `--password-store=basic`, so E2E runs report `basic_text`; that matches the "explicit switch wins" rule.

## ADR-025 — App version baked in at build time

**Context.** `app.getVersion()` falls back to Electron's own idea of the version when the app runs unpackaged from `out/main`, which made the stored minimum-app version look newer than the running app and refuse the database on the second dev launch.
**Decision.** electron-vite defines `__NUSIC_VERSION__` from `package.json`; main uses `APP_VERSION` (`src/main/flavor.ts`) everywhere.
**Consequences.** Dev, e2e and release builds all report the same version.

## ADR-026 — React Aria's injected style is pre-empted, not allowed

**Context.** `usePress` in React Aria prepends an inline `<style>` (a `touch-action` rule) to `<head>`; `style-src 'self'` blocks it and logs a CSP violation. A nonce would weaken the production CSP (security.md §2). Its other injected style (`usePreventScroll`) only runs on iOS.
**Decision.** `src/renderer/index.html` carries `<meta id="react-aria-pressable-style">`; React Aria skips injection when an element with that id exists. `global.css` holds the same rule.
**Consequences.** No CSP change and no console errors. Re-check on React Aria upgrades (grep for `createElement('style')`); the shell E2E would surface new violations as console errors in `npm run shot`.

## ADR-027 — Fonts come from Fontsource packages

**Context.** architecture.md requires bundled fonts and no font CDNs.
**Decision.** `@fontsource-variable/{instrument-sans,fraunces,jetbrains-mono}` as devDependencies (justification: OFL variable WOFF2 files, bundled by Vite into the renderer and served from `nusic-app://` under `font-src 'self'`; no runtime code). Fraunces uses the optical-size axis. Atkinson Hyperlegible Next is added with the accessibility font option (6.6). License texts ship with the notices in 0.5.
**Consequences.** 280 KB of fonts (10 WOFF2 subsets) in the renderer bundle; tokens list the `… Variable` family first and the plain name second, so theme packs can use either.

## ADR-028 — npm audit triage (milestone 0.5)

**Context.** security.md §9 asks for `npm audit` clean or triaged. `npm audit --omit=dev` reports 0 vulnerabilities. The full audit reports 17 (16 moderate, 1 high), all in build tooling: electron-builder's chain (`tar` ≤ 8.0.1 via `app-builder-lib` and `node-gyp`; `glob`, `minimatch`, `semver`, `@electron/asar`) and drizzle-kit's `@esbuild-kit` loader (old `esbuild` dev-server CORS issue). `npm audit signatures`: 175 verified attestations, no failures.
**Decision.** Accept for now. None of these packages ship in the app. `tar` only extracts Electron headers and our own build output at package time; the esbuild issue needs its dev server, which drizzle-kit's `generate` never starts. The suggested "fixes" are downgrades (electron-builder 26.0.20, drizzle-kit 0.18.1) or a `tar` major electron-builder does not accept. `npm audit fix` applied the compatible updates.
**Consequences.** Re-run at every milestone gate; revisit when electron-builder moves to `tar` 8.

## ADR-040 — Queue in main, deck in the engine (milestone 1.4)

**Context.** architecture.md §8 says main owns the queue and mirrors it to the engine and UI; §4 wants engine ↔ UI state over the MessagePort, not IPC; §10 wants queue and position back after an engine crash. The spec does not say who owns play state, position and volume, or how stale engine events are told apart.
**Decision.** Main owns the queue (`src/main/player/queue.ts`, pure; `player.ts`, wiring). The engine owns the live deck: play/pause, position, volume, mute. Transport commands (`playback.toggle/play/pause/stop`, `player.seek/volume/toggleMute`) target the engine; navigation and queue commands (`queue.*`, `player.shuffle/repeat`, `playback.playTrack`, now main-target) target main. Main sends `player.load {seq, trackId, position, play}`; the engine echoes `seq` in `player.report` (engine-only IPC: on play, pause, seek, end, error, debounced volume, and every 5 s), and main ignores ended/error from an older `seq`. Main extrapolates position from the last report for "previous > 3 s" and crash recovery. The UI gets deck state over the port (discrete changes at once, position at most every 200 ms, zod-validated) and the queue as `player.changed` events plus a `player.snapshot` request. The session is two files under `userData/session/`: `queue.json` on every queue change and `deck.json` (track, position, volume, mute) on every report, written atomically with coalescing. Restore at launch (always paused) is pulled forward from 1.5 because it is the same path as crash recovery: on engine `did-finish-load` main sends output state and the current track, playing only after a single crash.
**Consequences.** Play/pause never waits on main; main stays the single writer of queue state. `device.volumeCap` clamps the volume value itself, so the slider shows what is heard. A track that fails to load raises a notice and is skipped only if it was meant to be playing (never on a paused restore), giving up after three in a row. `Player.dropTracks` is ready for 1.1's library removal but not yet called.

## ADR-041 — Queue model details the spec leaves open

**Context.** §8 does not define entry identity, previous across manual tracks, shuffle on activation, or what "clear" clears.
**Decision.** Up Next keys are `m<uid>` (manual entries) and `c<context index>` (the frozen context), so duplicates are addressable and removed context tracks stay removed when shuffle is turned off (off sorts the remaining indexes). History holds `{trackId, ci}`; activating a new context detaches old entries. Previous re-queues the track it leaves (manual front, or moves the context cursor back), so previous then next is a round trip. Activating a list with shuffle on plays the chosen track, then a shuffle of all the others; turning shuffle on mid-play shuffles only what follows the current track (the spec's literal reading). "Clear" empties all of Up Next (manual and upcoming context); the playing track stays. History is capped at 500. Up Next renders at most 100 rows per section with an "and N more" line, so no list exceeds 200 rows before ADR-010 picks the virtualized list. Reorder is drag-and-drop within a section only; React Aria's keyboard drag starts from the row's drag button (ArrowRight from the row).
**Consequences.** Every rule has a unit or property test in `queue.test.ts`. Revisit the 100-row cap with ADR-010.

## ADR-042 — Interim seek accuracy (until spike S3)

**Context.** Spike S3 (ADR-018) sets the per-format seek criterion; 1.4 needs a test now.
**Decision.** `tests/e2e/playback.spec.ts` seeks each `clicks-*` fixture and requires the reported position within 250 ms, then plays from 4.6 s and times the 5 s beep on the analyser. Measured on this machine: CBR and Xing VBR MP3 +47 ms, FLAC, M4A and Opus +27 ms (the analyser window accounts for most of it), VBR MP3 without a Xing header **+706 ms**: Chromium seeks it by bitrate estimate. That format is exempt from the audible check and recorded as a test annotation.
**Consequences.** S3 decides the remedy for header-less VBR MP3 (for example a seek index or a BufferDeck) and tightens the bound.
