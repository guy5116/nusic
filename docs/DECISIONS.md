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

## ADR-030 — Removing a library root keeps its tracks (missing)

**Context.** phase-1 §1.1: removing a root or unplugging a drive must not wipe play stats, and missing files stay until the user confirms removal (Doctor, 4.8). `tracks.root_id` is `NOT NULL`, so a root row cannot simply go.
**Decision.** `library_roots.removed_at` soft-removes a root: it leaves the folder list, the watcher and `nusic-media://` containment, and its tracks get `missing_since`. Adding the same folder again revives the row, and the rescan clears `missing_since` for every file still there. An unreachable root (unplugged drive, deleted folder) is scanned as "every known file vanished", the same path as files deleted one by one.
**Consequences.** Play counts, ratings and playlist membership survive both. Missing rows accumulate until the user removes them in 4.8.

## ADR-031 — The managed folder is created on request; every root is watched

**Context.** phase-1 §1.1: `managed` defaults to `~/Music/Nusic`, created only when the user picks managed. Choosing another managed location needs Phase 2's destination options.
**Decision.** `library.addFolder { mode: 'managed' }` creates `<Music>/Nusic` (Electron's `music` path) and adds it; `watched` opens the native folder picker. The "Create the Nusic folder" button shows only while no managed root exists. Both modes are watched for changes: the mode only governs whether Nusic may reorganize files.
**Consequences.** Picking a different managed folder waits for Phase 2.

## ADR-032 — Renderers get display-only paths and never send one

**Context.** architecture.md §1: renderers never receive a path they can open. The folder list and the "Couldn't import" list must still tell the user which folder or file is meant.
**Decision.** `library.roots` returns each root's path with the home directory shown as `~`, and `library.issues` returns paths relative to their root, for display only. No channel or command accepts a path from a renderer: folders come from main's native picker, roots are addressed by ID, audio by track ID through `nusic-media://`. Diagnostics shows folder names, never full paths.
**Consequences.** A compromised renderer learns folder names it could already see on screen and gains no new file access.

## ADR-033 — The "Couldn't import" list: `scan_issues` plus `tracks.scan_error`

**Context.** phase-1 §1.1: unsupported or corrupt files appear with a reason; nothing is dropped silently. The data model only has `tracks.scan_error`, and a file that never parsed has no track to hang it on.
**Decision.** Files that never became tracks go into a new `scan_issues` table (root, relative path, size, mtime, reason) so unchanged failures are not retried on every rescan. A track whose file later fails to parse keeps its row and stats and gets `scan_error`. The list shows both. Reasons: `unsupported` (audio extensions Chromium cannot decode: wma, aiff, ape, wv, mpc, dsf/dff, tta, ac3, amr, mka, webm/weba, spx, midi), `not_audio` (magic bytes, or no audio stream), `unreadable`, `folder_unreadable` (a subfolder the walk cannot open, so its files are not silently missing), `corrupt` (the parser threw), `timeout` (30 s), `crashed`. Files with other extensions (images, text, playlists) are not music and are not listed; dot-folders (trash, `.nusic`) and AppleDouble `._` files are skipped.
**Consequences.** Library queries in 1.3 must filter `missing_since IS NULL` (and may want `scan_error IS NULL`). `.webm` audio becomes supported when 4.4 or the download formats need it.

## ADR-034 — Artist credits: co-artists are primary, ID3v2.3 slashes are not separators

**Context.** data-model.md: split `feat.`, `ft.`, `&`, `,`, `;` with an exceptions list; "the first artist is primary". It does not say what role "B" gets in "A & B". music-metadata splits ID3v2.3 text on `/` by default ("AC/DC" → two artists).
**Decision.** Names before `feat.`/`ft.`/`featuring` are `primary` (position keeps their order, so the first is position 0); names after it are `featured`; the remixer tag adds `remixer` credits. Exceptions (`src/main/library/artist-exceptions.ts`) are matched as whole runs, longest first. The scanner passes `id3v23Separator: ''` so tags reach Nusic's splitter whole; explicit multi-value artist lists (Vorbis, ID3v2.4) are honored. A track with an album tag but no album artist uses its first primary artist (or "Various Artists" for compilations); one without an album tag has no album.
**Consequences.** An artist's page (1.3) can list tracks they co-headline. Unit tests cover "AC/DC" in a real ID3v2.3 frame.

## ADR-035 — Scanner process model and change detection

**Context.** architecture.md §10: a dying utility process restarts with backoff, and a file in flight during two crashes is marked and skipped. The watcher must not overwhelm main.
**Decision.** One scanner utility process per root scan; main queues scans one at a time and kills the process after `done`. The scanner walks first (stat only), reporting the number of folders read every 5 s, then reports vanished files and parses changed files eight at a time, announcing each file before parsing it. After a crash, or 60 s without progress (a walk stuck on a dead mount counts as no progress), main restarts the process (backoff 0.5 s doubling, at most 4 restarts); finished batches are already stored, so the scan resumes. Files in flight are retried one at a time first; a file that crashes the scanner while alone and already suspect is recorded as `crashed`. Watcher events (audio files only) trigger an incremental rescan of the whole root after 2 s of quiet (at most 30 s after the first event). Network mounts (`/proc/self/mounts` filesystem type on Linux, UNC paths on Windows) and roots that hit ENOSPC/EMFILE are rescanned every 15 minutes instead. Every 30 s main also stats each root; when its device and inode change (a drive unplugged, plugged back in or mounted over the folder), the root is watched afresh and rescanned. Removing a root cancels its running scan before its tracks are marked missing. Main stores a track only for a path the walk could return (playable extension, no dot-folder).
**Consequences.** An unchanged 20,000-track root rescans in about 0.4 s, so whole-root rescans are cheap enough; a per-directory rescan can come later if huge libraries need it. Mapped network drive letters on Windows are not detected (ponytail: needs `GetDriveType`).

## ADR-036 — Move detection: same size and duration, any missing track

**Context.** phase-1 §1.1: a vanished file and a new file with the same size and duration (and `audio_hash` when computed) are the same track.
**Decision.** For a new path, main looks for a missing track (in any root, removed roots included) with the same size and the same `duration_ms`, preferring the same file name, and moves that row (root, path, tags) instead of inserting. A file with unknown duration never matches. `audio_hash` is not computed yet (4.8), so it does not take part.
**Consequences.** Renames, moves between folders and moves between roots keep the track ID, stats and playlist membership. If the destination root is scanned before the source root notices the file is gone, the new file is added as a new track and the old one goes missing (the user can merge in 4.8).

## ADR-037 — The default managed folder may not sit inside a watched root

**Context.** phase-1 §1.1 sets the managed default to `~/Music/Nusic` and also says roots may not overlap or nest. The most common setup, `~/Music` added as a watched folder, makes the two collide. The spec does not say which wins.
**Decision.** Safer reading: the no-overlap rule wins. "Create the Nusic folder" is refused with the overlap message, and an empty folder it just created is removed again. Nothing about existing roots changes.
**Consequences.** A user who watches `~/Music` cannot add the default managed folder until Phase 2 lets them pick another location. Flagged for the maintainer: allowing a managed root inside a watched one (the watched root skipping that subtree) is a small change if wanted.

