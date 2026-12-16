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

## ADR-009 — Tag writer

**Context.** Nusic writes tags after a download (phase-2 §2.4) and in the metadata editor (phase-4 §4.6), on MP3, M4A, Opus, Ogg Vorbis and FLAC. A write must keep the cover and every frame Nusic doesn't understand, leave the audio untouched, and be atomic. Because writing means parsing untrusted bytes, it can't run in main (security.md §1 #4). Spike S5 (`spikes/s5/`; method and full tables in its README) tested `taglib-wasm` 2.7.2 (TagLib 2.3.2 compiled to WebAssembly) and `node-taglib-sharp` 6.0.3 (a TypeScript port of TagLib#). Each was run on Node 26 and on Electron 45's Node 24.23, and results were read back with music-metadata 13.6 and ffprobe. Findings:
- **Both candidates** wrote the title, two artists, album, album artist, track 3/12, disc 1/2, year, two genres, `NUSIC_SOURCE`, and a byte-identical front cover (a 463 KB JPEG and a PNG). Both kept data that ffmpeg, metaflac and byte splices had planted earlier: TXXX, PRIV, an experimental `XNUS` ID3 frame, an iTunes freeform atom, a FLAC APPLICATION block and a custom Vorbis comment. Audio packets and decoded PCM stayed bit-identical (ffmpeg MD5), and every file decoded cleanly. That includes M4A with `moov` before `mdat`, fragmented M4A, and an ID3v2.3 input. Results were the same under Electron.
- **node-taglib-sharp** has these problems:
  - It joins MP4 multi-values into one `"A; B"` string, even though its own docs say otherwise.
  - When forced from ID3v2.4 to v2.3 it drops the year: TDRC is not converted.
  - It takes 17–62 ms per small file, where taglib-wasm takes 4–11 ms (atomic write included).
  - It pulls in `uuid@8`, which has a moderate `npm audit` advisory, and `os-locale`, which it never calls but whose code spawns `locale` and `wmic`.
  - It is LGPL, has 17 open issues, and its last release before April 2026 was in December 2024.
- **taglib-wasm**:
  - The wrapper is MIT; TagLib inside the `.wasm` is LGPL-2.1-or-later or MPL-1.1.
  - It has no native code and no install scripts, and its release carries an npm provenance attestation.
  - It is 3.7 MB installed with its one dependency.
  - It is very active: 2.7.2 shipped on 2026-12-12, 1.0 came in March 2026 and 2.0 in August, and it has 0 open issues.
  - It needs Node ≥ 24.23, which is exactly what Electron 45 ships.
- **Atomic writes are required whichever library is used.** Killing the writer during an in-place rewrite of a 9.6 MB MP3 corrupted the audio in 22–23 of 25 trials (taglib-wasm; Node and Electron). With a temp copy plus rename, all 25 files stayed intact for every candidate; the only debris was the temp file.
- **Fallback (ffmpeg or yt-dlp embedding), rejected:** an ffmpeg remux drops unknown ID3 frames, freeform atoms and FLAC APPLICATION blocks. It can't put a cover in Ogg or Opus, writes multiple artists as one string, rewrites the whole file, and offers nothing to the editor.

**Decision.** Proposed, pending the maintainer's approval of the dependency: `taglib-wasm`, pinned to an exact version, implements `TagWriter`. One-line justification: *the only maintained JavaScript tag writer that round-trips all five formats, unknown frames included, with no native build.*
- **Process.** It runs in a `tagger` utility process, never in main. The process starts on demand and closes after 60 s idle; init costs about 45 ms. Main resolves each track's path, then sends the path and the new values. The tagger returns the new size and mtime.
- **Atomic write.**
  1. Resolve symlinks.
  2. Refuse a file the user can't write.
  3. Copy the file to `.nusic-tmp-<uuid>-<name>` in the same folder with `COPYFILE_FICLONE`: a reflink on btrfs, XFS or APFS, a plain copy elsewhere. The file mode is kept.
  4. Edit the copy in place through taglib-wasm's path (WASI) mode.
  5. fsync the copy, rename it over the original, then fsync the folder (POSIX).

  On Windows, a rename that fails with EPERM or EBUSY is retried for up to 2 s.

  If a path is outside taglib-wasm's WASI preopens (Windows UNC paths, or drives mounted after the tagger started; read from the loader source, not tested on Windows), the tagger uses buffer mode for files up to 128 MB and refuses larger ones. Buffer mode means read, edit in memory, write the temp file, fsync, rename. The cap exists because buffer mode peaked at about 8× the file size in RAM (1.2–1.3 GB for a 144 MB FLAC), against a nearly flat footprint in path mode.
- **ID3.**
  - On files the user already has, an existing ID3v2 tag keeps its version. Forcing v2.3 drops v2.4-only frames, and forcing v2.4 can break an older device that only reads v2.3.
  - Files Nusic creates (downloads) and files with no ID3v2 tag get the version in the `tags.id3v2Version` setting (library scope; default **2.4**). v2.4 gives UTF-8, real multi-value frames and full dates. Choose 2.3 only for legacy hardware.
  - Nusic never adds ID3v1 and updates an ID3v1 tag that already exists.
- **Representation.** The tagger writes these values in each format's native way:

  | Field | MP3, ID3v2.4 | MP3, ID3v2.3 | MP4 | Vorbis comments (FLAC, Ogg, Opus) |
  |---|---|---|---|---|
  | Artists, genres | null-separated values in one frame, UTF-8 | null-separated values, UTF-16 (what TagLib writes) | one `data` atom per value | one field per value |
  | Track, disc | `TRCK`/`TPOS` `n/N` | `TRCK`/`TPOS` `n/N` | `trkn`/`disk` | `TRACKNUMBER`+`TRACKTOTAL`, `DISCNUMBER`+`DISCTOTAL` |
  | Year | `TDRC` | `TYER` | `©day` | `DATE` |
  | Front cover | `APIC` type 3 | `APIC` type 3 | `covr` | `PICTURE` block (FLAC), `METADATA_BLOCK_PICTURE` (Ogg, Opus) |
  | Custom field | `TXXX:NAME` | `TXXX:NAME` | `----:com.apple.iTunes:NAME` | `NAME` |
- **Undo.** Nusic only ever changes property-map keys and pictures. Before a write, the tagger snapshots those two things; undo writes the snapshot back. In the spike probe, every value and picture came back exactly, frames Nusic never touched were untouched, and the audio was unchanged. The file bytes were not identical: padding changed, and text encodings changed (Latin-1 frames came back as UTF-16 in v2.3, and an empty APIC description changed encoding). Restoring raw ID3v2 frames instead fails on v2.3 tags: TagLib models frames as v2.4 in memory, so a raw TDRC is dropped from a v2.3 save.

**Consequences.**
- **Dependency.** One more runtime dependency, about 3.7 MB, of which 1.5 MB is `.wasm`.
  - `scripts/licenses.ts` must also ship taglib-wasm's `legal/COPYING.LGPL`. The script picks up only top-level license files, and the package's `license` field says only MIT.
  - Shipping the unmodified npm file satisfies LGPL relinking, and TagLib's MPL-1.1 option also applies.
  - Upstream moves fast, so pin it exactly. The round-trip suite is the contract test (CLAUDE.md rule 9); read the changelog on every bump. Electron can't drop below Node 24.23.
  - Loading the `.wasm` from inside `app.asar` was not tested. A packaged E2E check is needed when the tagger lands.
- **Rename side effects.** Replacing the file gives it a new inode:
  - Hard links split, and extended attributes, ACLs and NTFS alternate data streams are lost.
  - The mtime changes. Main updates `size` and `mtime_ms` itself and ignores the watcher event caused by its own write.
- **Leftover temp files.** A crash can leave a `.nusic-tmp-*` file (seen after SIGKILL). The scanner skips these and deletes any older than one hour.
- **Format limits:**
  - MP4 `covr` has no picture type or description.
  - Apple's apps reportedly show only the first of several `©ART` atoms (not checked here).
  - ffmpeg/ffprobe show only the first value of an ID3v2.4 multi-value frame.
  - ID3v2.3 can't hold v2.4-only frames such as TMOO, TDRL, TSST and TIPL.
  - Ogg and Opus store the cover as base64, which adds 33%. A bigger comment header renumbers every audio page, so the page bytes change while the packets don't.
  - A tag that outgrows its padding rewrites the whole file: 6–31 ms for files of 3–27 MB (atomic, reflink).
- **Reader issues found along the way (scanner, 1.1).** music-metadata splits ID3v2.3 `TPE1` on `/`, so "AC/DC" becomes two artists. It also leaves `artists` undefined when a v2.4 tag has a single value.

Evidence: spikes/s5/README.md.

## ADR-010 — Large-list component · _to be decided by spike S6_

Preferred: React Aria Components `Table` + `Virtualizer`. Fallback: `@tanstack/react-virtual` with hand-built semantics.

## ADR-011 — Permission allowlist · _to be decided by spike S7_

The smallest per-window set that allows listing output devices, `setSinkId`, and the installed-font picker.

## ADR-012 — Candidate search and yt-dlp binary flavor

**Context.** The matcher and Find music need each candidate's title, artist, duration and source type without a request per candidate. A full resolve costs 3–6 requests and 1.4–3.1 s, against a YouTube budget of 240 requests/hour. The spec planned YouTube Music search (`…/search?q=…#songs`, `--flat-playlist -J`) and left open whether Nusic manages yt-dlp's one-file or unpacked build. Spike S4 tested this with yt-dlp 2026.12.12 and Deno 2.9.9 on Linux, using 8 queries (`spikes/s4/README.md`).

**Decision.**
1. Candidates come from plain YouTube search through yt-dlp: `ytsearch10:<query>` with `--flat-playlist -J --extractor-args youtubetab:skip=webpage`. That is one process and one HTTP request per search. The YouTube Music `#songs` search URL is not used for candidates.
2. **Art tracks** are YouTube's auto-generated "Provided to YouTube by" uploads, the songs YouTube Music lists. A search entry whose `description` starts with `Provided to YouTube by` is treated as one. The matcher's first query appends `"provided to youtube by"` to steer results toward them.
3. Nusic manages the official **unpacked** yt-dlp builds (`yt-dlp_linux.zip`, `yt-dlp_win.zip` and their siblings), not the one-file executables.
4. Deno stays a managed tool for resolve and download. Candidate search does not need it.

**Consequences.**
- **YTM search entries are bare.** Flat `#songs` entries carry only `id`, `title` and `url` (70/70). yt-dlp reads only the first column of each result row and drops the artist, album and duration that YouTube sent. Their IDs barely overlap plain search results (2/70), so pairing the two searches does not help.
- **Plain search entries are rich enough.** `ytsearch` entries carry `duration`, `channel`, `thumbnails` (`i.ytimg.com`, 16:9) and `view_count` (80/80). `channel_id` is present 78/80 and a `description` snippet 71/80. `channel_is_verified` appears only when true (31/80) and includes lyric and karaoke channels. They never carry `album` or `artists`.
- **Album drops out of matching.** It is missing from search entries, and the art-track snippet is cut off after about 120 characters, so scoring renormalizes it away. Duration (within 1 s of the resolved value) is the corroborating signal. Find music shows no album.
- **The hint is promising but tested once.** Plain search surfaced art tracks in only 4 of 7 queries, 1–3 per 10. With the hint, "Daft Punk Get Lucky" returned 9/10 art tracks, and the top two were YouTube Music's own top two songs, with durations. `golden:eval` in 3.2 must compare Q1 with and without the hint. If the hint loses, amend this ADR. If it stops working, results fall back to ordinary videos that are scored normally.
- **One request per search.** `skip=webpage` skips the client-config page and halves requests per search (2 → 1) with identical results. If YouTube starts rejecting it, drop it first.
- **The unpacked build is faster.** Median `--version` was 334 ms warm and 406 ms cold, against 544 and 560 ms for the one-file build. Identical searches took 943 against 1143 ms (n=3).
- **The one-file build leaks disk.** It extracts 85 MiB (147 files) into `TMPDIR` on every start, and leaves that directory behind when its process tree is killed on cancel or timeout.
- **Cost of the unpacked build.** It takes about 96 MB per version on Linux, against 41 MB. The tool manager must extract a zip tree, which it already does for Deno's zip. Builds marked "no auto-update" suit hash pinning, and Nusic never runs `-U`.
- **Windows is not measured.** The README describes `yt-dlp.exe` as a "standalone x64 binary (recommended for Windows)" and `yt-dlp_win.zip` as an "Unpackaged … executable (no auto-update)". Both are PyInstaller bundles. Windows startup is a `[local]` check for 2.1.
- **Search runs without Deno.** It ran with no JS runtime and printed no warning. yt-dlp starts Deno only to solve challenges, and it ignores a missing `deno:<path>`. Search therefore works before the user consents to installing Deno.
- **Resolving without Deno is deprecated.** yt-dlp warns "YouTube extraction without a JS runtime has been deprecated, and some formats may be missing". With Deno it runs the bundled yt-dlp-ejs 0.9.0 under `deno run … --no-remote --no-npm --cached-only -`, with no permissions granted.
- **The old flag is gone.** `--playlist-end`, used by the previous search command, is missing from 2026.12.12's `--help` (README: redundant, use `-I :N`).
- **Rejected alternatives.**
  - Resolving each candidate: 3–6 requests apiece.
  - Calling YouTube Music's private search API from `src/main/net`: a second YouTube client to maintain, which "Update yt-dlp" cannot fix.
  - Running both searches: twice the requests for title-only extras.
  - Revisit if yt-dlp starts returning duration for YTM search entries.

Evidence: spikes/s4/README.md.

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
