# STATUS

_Last updated: 2026-12-19_

## Current position

- **Phase 0:** 0.1–0.6 done. All seven spikes are merged into the spec (ADR-007–012, 018), and the 0.6 review passed; its findings are fixed. The Phase 0 **gate** (packaged builds launching on your machines) is still open.
- **Phase 1:**
  - 1.1–1.6 are built and passed their milestone reviews.
  - **Phase 1 is not closed.** The whole-phase review found every `[auto]` criterion tested, but two §8 budgets are open for your decision (scroll at 144 Hz, memory; see Blockers) and the `[manual]` checks are waiting.
  - Milestones ran in parallel where they don't depend on each other.
  - The memory budget is met at steady state and missed in the first ~30 s at 20k tracks (ADR-051, see Blockers).
- **Phase 2:**
  - Foundations: the net client, import-URL screening and the tool-integrity core (ADR-080–087), pulled forward under rule 2.
  - 2.1 (tool manager) is done (ADR-090–099), and on main.
  - 2.2 (one URL to a playable file) is done (ADR-100–109), and on main.
  - 2.3 (job system and rate budget) is done (ADR-110–116), and on main.
  - 2.4 (post-processing) is done, with its taglib-wasm tagger (ADR-120–129), and on main. Tags are written by the taglib-wasm tagger utility, and the tag round-trip criterion passes.
  - 2.5 (import UX) is done (ADR-130–139), and on main.
  - 2.6 (Find music) is done (ADR-140–144), and on main.
  - 2.7 (error UX and diagnostics) is built (ADR-145–149). Phase 2's milestones are all built.
- **Phase 3:** 3.1–3.7 are built (ADR-150–217, 450–457). **Phase 3 is not closed:** its whole-phase review (2026-12-18) failed only on the matcher's golden set, which needs your sample playlists (Blockers). Every other `[auto]` criterion has a test.
- **Phase 4:** 4.1–4.9 are built (ADR-220–306). The whole-phase review passed with findings, all fixed; analysis now runs from a utility process (ADR-535) and meets the CPU budget per process, though not summed across processes (ADR-537, decision #17).
- **Phase 5:** 5.1–5.7 are built (ADR-310–379). Whole-phase review (2026-12-19): failed narrowly; every finding fixed (ADR-540–547), and the keyboard `[local]` criterion now passes.
- **Phase 6:** 6.1–6.6 are built (ADR-380–436). Whole-phase review (2026-12-19): failed; every finding fixed (ADR-540, 545, 548, 550, 551, 554) except the theme snapshot baselines, which need your CI run (Blockers).
- **Phase 7:** 7.1–7.6 are built: Stage view, visualizers (Milkdrop is built but not offered: no preset has clear licence terms, ADR-556), the waveform seek bar, now-playing skins with classic Winamp skins, the motion pass, and onboarding, Rewind and branding. Whole-phase review (2026-12-19): pass with findings, all fixed (ADR-550–554); the preset trim (decision #15) is in progress, and the two scope cuts (#16) are deferred to later.
- **Parallel tracks:** the maintainer allowed anything that speeds things up. Phase 4's review fixes are being made; each merges only on green CI.

## Decisions for the maintainer

The spec assumes the default in each row until told otherwise. Items marked **blocking** must be answered before the milestone named.

| #   | Decision                                                                                                                                                              | Default assumed                                                                                                                                                                                             | Blocking                           |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------- |
| 1   | `APP_ID` owner (`io.github.<owner>.nusic`) and repository URL (used in the User-Agent)                                                                                | **Answered 2026-12-19:** `guy5116`, the maintainer and owner (`io.github.guy5116.nusic`; LICENSE names the same handle)                                                                                     | —                                  |
| 2   | Scope: personal and non-commercial, possibly open-sourced later                                                                                                       | Yes                                                                                                                                                                                                         | —                                  |
| 3   | Repository license                                                                                                                                                    | **Answered 2026-12-19: MIT** (`LICENSE`, ADR-555)                                                                                                                                                           |                                    |
| 4   | Default download format                                                                                                                                               | MP3 V0 (Original available)                                                                                                                                                                                 | —                                  |
| 5   | SponsorBlock trimming                                                                                                                                                 | Asked in onboarding, off until answered (ADR-512)                                                                                                                                                           | Done                               |
| 6   | Windows code signing                                                                                                                                                  | **Answered 2026-12-19: held off.** Unsigned for now (SmartScreen will warn)                                                                                                                                 | Before distributing installers     |
| 7   | Final tagline wording                                                                                                                                                 | "The new way to listen to music"                                                                                                                                                                            | —                                  |
| 8   | Who labels the matcher golden set (150+ items)                                                                                                                        | The maintainer, in milestone 3.2                                                                                                                                                                            | **3.2 gate**                       |
| 9   | Last.fm scrobbling with user-supplied key, or ListenBrainz only                                                                                                       | Both offered                                                                                                                                                                                                | —                                  |
| 10  | Should F11 also make the window full screen, besides opening Stage view (ADR-440)?                                                                                    | No: Stage fills the window; the window manager's own full screen still works                                                                                                                                | —                                  |
| 11  | App updates: add `electron-updater`                                                                                                                                   | **Answered 2026-12-18: yes** (ADR-520); auto-install built (ADR-521–526)                                                                                                                                    |
| 12  | Update check on by default (§5.7) or off until onboarding discloses it (security.md §9)                                                                               | **Answered 2026-12-19: optional.** Off until onboarding asks (ADR-375, ADR-512); a switch in Settings                                                                                                       | —                                  |
| 13  | Add `butterchurn` and a Milkdrop preset pack                                                                                                                          | **Answered 2026-12-18: yes** (ADR-520); built (ADR-477–479)                                                                                                                                                 |
| 14  | Add Webamp for classic `.wsz` skins                                                                                                                                   | **Answered 2026-12-18: yes** (ADR-520); built (ADR-494–499)                                                                                                                                                 |
| 15  | Milkdrop presets: butterchurn-presets is MIT (its packager's), but its 100 presets are community works with no licence of their own ("Geiss", "Flexi", "$$$ Royal"…)  | **Answered 2026-12-19:** keep only presets with clear terms. None qualify (docs/milkdrop-presets.md, ADR-556), so **Milkdrop stays off** until presets with clear licences turn up (maintainer, 2026-12-19)                                                         | —                                  |
| 16  | Spec features cut and logged, not asked: §7.2's preset browser, favourites and beat-triggered transitions (ADR-479); §7.6's "empty states with personality" (ADR-510) | **Answered 2026-12-19: build later.** Not built yet                                                                                                                                                         | —                                  |
| 17  | The idle-CPU budget (testing.md §8, < 2% of one core): per process or summed?                                                                                         | **Answered 2026-12-19:** users get switches for the costly features: a Performance section in Settings (ADR-560–564). With the engine allowed to sleep when paused, paused playback drops from 1.8% to 0.5% of one core summed. Every process passes alone; summed idle playback measured 3.1% shown (ADR-537) | —                                  |

## Done this session

- **Performance switches (decision #17, ADR-560–564).** Settings ends with a Performance section listing the 15 settings that cost CPU, GPU, memory, disk or battery, each saying what turning it off saves (a `performanceKey` in the registry shows the existing control again; "Go to Performance" in the palette). New switches, all defaulting to today's behaviour: Stage's moving background (`stage.drift`), background analysis (`analysis.background`; off analyzes only the playing and next song), folder watching (`library.watch`: watch, every 15 min, or at start and on Rescan), and keeping the engine awake while paused (`playback.keepEngineAwake`; off suspends it after 5 s). Each has a test that the work stops. Measured: paused engine, all processes 1.8% → 0.5% of one core; play after sleep 8–23 ms; Stage background still at 240 Hz ≈ 12 points less GPU and 10 less CPU; memory just after start at 20k songs with 15-min rescans 477 → 416 MB, under the 450 MB budget. Choices to confirm: ADR-560–564.
- **Stability and security audit (2026-12-19), all findings fixed.** Five auditors (Electron boundary, network and processes, untrusted files, main-process stability, renderer and engine stability) plus a dependency and CI check found 24 problems: 1 critical, 2 high, 10 medium, 11 low. Fixed on m-fix-files (ADR-570–576), m-fix-errors (ADR-580–586) and m-fix-engine (ADR-590–595), merged as m-audit-fixes.
  - **Critical/high:** a restored backup or portable library is now checked row by row before use (`src/main/db/foreign.ts`), so a crafted job ID or cover hash can no longer delete or read files outside Nusic's folders; uses re-check containment. Nusic refuses to start without the Chromium sandbox (the AppImage's AppRun drops it silently on some hosts).
  - **Mediums:** failed log, settings and secret writes return Results instead of quitting; an undecryptable secrets file is kept, never overwritten; a locked library is not treated as corrupt; reads work on network-share portable libraries; restores are capped by size and free space; the gapless decode budget uses what actually decodes; error boundaries at the root and per view; the handoff no longer burns CPU after seeks.
  - **Lows:** engine crash backoff that skips the crashing track and stops at five; commands wait for a restarting engine; failed link opens show a notice; Windows session end quits cleanly; portable covers, prober batches, cross-drive filing leftovers, the normalization gain on reload, remote covers, the output device vanishing; COM¹–³/LPT¹–³ device names; electron-updater's semver overridden to ^7.8.6 (dev-only tar advisories accepted, ADR-580).
  - Clean: protocol containment, CSP, navigation and permissions, WebRTC lockdown, IPC sender checks, command origins, deep links and CLI, release-build hooks, net allowlist, URL screening, yt-dlp arguments, tool checksums, the update installer, LAN remote auth, OAuth, log redaction, CI permissions.
- **Credits (decision #15, ADR-556–558):** no Milkdrop preset has clear terms, so none ship and Milkdrop is hidden with an explanation; Webamp's and butterchurn's notices are complete.
- **0.1 Scaffold:** electron-vite (Vite 8) with strict TS 6.0, separate bundles for main, three sandboxed CJS preloads, and the UI / engine / tasks pages. ESLint (strict-type-checked, react-hooks, security bans), Stylelint (token-only colors), Prettier, Vitest (on Electron's Node, ADR-021), Playwright `_electron`. Every command in CLAUDE.md exists (`golden:*` are stubs until 3.2). `gen:fixtures` (ffmpeg audio set, gapless pair, hostile files; the 180 s seek set and covers came later) and `gen:library` (2,000 tracks in < 1 s) work. CI workflow for Ubuntu and Windows. Local `npm run package` builds AppImage, pacman and deb; `fuses:check` passes on the release flavor.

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

- **Phase 0 review** (fresh-eyes reviewer over 0.1–0.5, verdict _pass with findings_). Fixed:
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
  - S5 → ADR-009: atomic tag writes in a utility process; taglib-wasm is _proposed_, pending your approval of the dependency.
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

- **0.6 spikes, final two:**
  - **S3 → ADR-018:** seek accuracy depends on the format.
    - WAV, FLAC, M4A and Opus are exact; CBR MP3 is within 26 ms.
    - VBR MP3 can be up to 1.4 s off; Vorbis up to 0.5 s.
    - MP3 without a Xing header gives no usable element duration (the element reported 1,004 s for a 180 s file).
    - So the library's frame-counted duration always wins. ADR-008's gapless handoff window widens after a seek, or the handoff is skipped.
  - **S6 → ADR-010:** React Aria's Table misses the budgets at 50k rows, so the tables use `@tanstack/react-virtual` inside a hand-built grid. This is **pending your approval of the dependency**. The strict 144 Hz fling budget is still missed on about 6% of frames.
- **1.2 Covers** (ADR-055–058).
  - **Storage:** cover bytes from tags or `cover`/`folder`/`front` images are stored untouched by SHA-256 in `userData/covers`.
  - **Thumbnails:** the sandboxed tasks window checks dimensions from the header and writes 64/256/1024 px WebP thumbnails, served as `nusic-media://art/<hash>/<size>`. Main validates them with zod.
  - **Limits:** over 20 MB, over 10,000 px or undecodable → placeholder. A tasks-window crash or timeout marks the cover failed, and it is not retried.
  - **UI:** a "Recently added" strip, and cover states in Diagnostics.
  - **Verified:** 171 unit tests; E2E 20 + 1 skipped; packaged e2e flavor 21/21; CI green on Ubuntu and Windows.
- **1.4 Engine and queue** (ADR-040–046).
  - **Queue:** main owns the queue: activate, play next, add, shuffle, repeat, history, and Up Next with reorder, remove and clear. Session files are saved on every change and flushed on quit. Session restore was pulled forward from 1.5; it always starts paused.
  - **Engine:** the engine owns the MediaElementDeck: transport, perceptual volume with ramps, the device volume cap, and position over the MessagePort.
  - **Failures:** a failed track is reloaded under a fresh URL when selected again. Playback gives up paused after three unplayable tracks in a row, with one notice.
  - **Seeking:** positions after a seek in MP3 or Vorbis show "≈" (ADR-046). The seek E2E uses S3's per-format bounds.
  - **Deferred:** "Save as playlist" to 1.6 (ADR-043); the §7 `Deck` interface to 4.1 (ADR-044).
  - **Verified:** check, 217 unit tests; E2E 30 + 1 skipped; packaged e2e flavor 31/31.
  - **CI:** the seek test passes on Windows. A flaky keyboard-reorder test on Ubuntu now waits for React Aria's drop targets.

- **1.3 Browse views and search** (ADR-060–066).
  - **Songs:** a virtualized table on S6's rules. Columns are sortable, resizable, reorderable and hideable, saved as settings.
  - **Views:** Albums (tile size slider), Album, Artists, Artist (Most played lists only played tracks), Genres, Folders tree and Recently added, all drawing art with 1.2's `Art`. The "Recently added" strip is gone (ADR-064).
  - **Search:** instant and grouped. It supports `artist:`, `album:`, `year:` and `genre:`, matches word prefixes first, and ignores diacritics (ADR-061).
  - **Interaction:**
    - context menus;
    - Shift/Ctrl multi-select by track ID;
    - type-ahead;
    - drag to Up Next.
  - **Up Next:** windowed and virtualized with no 100-row cap, and reorderable from the keyboard (ADR-063).
  - **Verified:** 238 unit tests; E2E 37 + 1 skipped.
- **1.5 Now playing and OS controls** (ADR-070–074).
  - **Bar:**
    - art;
    - title link to the album and artist links to the artist pages;
    - hover time on the seek bar;
    - length/time-left toggle (setting `layout.showRemainingTime`, command `view.toggleRemainingTime`);
    - volume and queue;
    - a lyrics toggle, disabled until 4.7 (ADR-070).
  - **Announcements:** a polite live region says "Now playing" once per track.
  - **OS media controls:** MediaSession from the engine, with metadata, `data:` artwork, position from the library duration, 8 actions that main dispatches as `mpris` or `smtc`, and a never-muted silent session anchor.
  - **Local MPRIS check, buffer-only playback emulated** (ADR-073): pause for 120 s, then Play over D-Bus resumes; metadata and art stay. With the anchor muted, the player drops to Stopped.
  - **Verified:** merged with 1.3, 242 unit tests; E2E 39 + 2 skipped. 1.5 alone is green on Ubuntu and Windows CI.
- **1.6 Playlists** (ADR-075–079).
  - **Data:** migration 0005 adds `playlists.position` and `undo_log`. Every add, remove and move snapshots the playlist first, and a deleted playlist is kept whole, so all of them can be undone.
  - **Commands:** `playlist.*` and `edit.undo` (Ctrl+Z). "Save as playlist" in Up Next now works (ADR-043).
  - **UI:**
    - a virtualized sidebar list, reorderable by drag and keyboard;
    - a playlist page reusing `TrackTable` and `Art`;
    - a name dialog;
    - an "Add to playlist" submenu (the 25 most recently changed);
    - Undo on notices.
  - **Delete** asks in a native dialog and can be undone. No audio file is ever touched.
  - **M3U8 export:** writes only to the file the user picks, with paths relative to it. It refuses other extensions and asks before overwriting.
  - **Verified:** 267 unit tests; E2E 45 + 2 skipped. 1.6 review: no blockers; should-fix items fixed.
- **Phase 0 leftover F13:** the engine's test hook and `#/gallery` are compiled out of release builds, and `fuses:check` asserts it on each `app.asar`.
- **Phase 0 leftovers F10 and F11:**
  - Strings name the app as `{{app}}`, filled from `APP_NAME`; a test refuses the literal name.
  - Font sizes come from a type scale in tokens.css. Stylelint refuses raw sizes. No size changed.
- **M3U8 export fix:** paths are relative to the save folder's real path. Through a symlink, junction or 8.3 name they used to detour through ancestor folders.
- **2.1 Tool manager** (ADR-090–099), on the Phase 2 foundations.
  - **Installs:**
    - yt-dlp: the unpacked build, stable or nightly;
    - Deno;
    - on Windows, ffmpeg: yt-dlp's FFmpeg-Builds, or gyan.dev as the option.
    - Linux uses the distro's ffmpeg.
  - **Download path:** downloads stream through the net client with a size cap, and the SHA-256 is checked before unpacking.
  - **Zip reader:** written on the standard library, so no new dependency. It refuses traversal, symlinks, zip64 and encryption, and enforces size, count and CRC limits (ADR-091).
  - **Switching:** an atomic version switch, keeping the previous version for rollback.
  - **Updates:** a daily check that notifies only; auto-update is opt-in; offline mode blocks everything.
  - **Consent:** a native dialog before any install. Plus a Download tools page (`#/tools`) and a Tools section in Diagnostics.
  - **Integrity:** checksums only, no signatures; adding an OpenPGP library needs approval (ADR-097).
  - **GitHub assets** now download from `release-assets.githubusercontent.com`. services.md and the registry list it.
  - **`npm run test:net` (real installs, this machine):** 4/4 pass.
    - yt-dlp 2026.12.12 installs in 2.0 s, Deno 2.9.9 in 1.6 s.
    - Tree verify takes 285 ms. Running yt-dlp leaves its tree unchanged, so ADR-029 holds on Linux (ADR-098).
  - **Verified:** 478 unit tests; E2E 49 + 2 skipped. Phase review: one blocker, fixed. A failed Verify could be masked by an earlier pass cached in the session.
- **2.2 One URL to a playable file** (ADR-100–109).
  - **The import sheet takes a link.** It accepts YouTube, YouTube Music, SoundCloud, Bandcamp and Internet Archive; anything else is refused until 2.5 (ADR-105). Then, in order:
    1. the link is screened;
    2. offline mode is checked;
    3. a link from outside the app (deep link, command line) is confirmed in a native dialog (ADR-107);
    4. the one-time legal notice is shown (ADR-104);
    5. a missing tool sends the user to Download tools.
  - **The download:** yt-dlp resolves the link and downloads into staging. ffmpeg tags title and artist with a stream copy (2.4's TagWriter replaces it, ADR-103).
  - **Filing:** the track is filed atomically as `{artist}/Singles/{title}.mp3` without overwriting anything, then indexed and playable.
  - **Cancel and offline:** cancel kills the whole process tree. Each yt-dlp run is logged in Network Activity, and turning offline mode on stops a running download (ADR-109).
  - **Job:** one at a time, in memory; 2.3 replaces it (ADR-102).
  - **CI never contacts a site.** A Node fake replays output captured from yt-dlp 2026.12.12 (ADR-100). On Windows a C# launcher runs it, built by the `csc.exe` that Windows ships. Tagging uses real ffmpeg.
  - **The spec's match filter is corrected:** it silently skipped Internet Archive items (`live_status!=?is_upcoming`, ADR-101).
  - **`npm run test:net`:**
    - it downloads, tags and files a CC0 Internet Archive recording;
    - it resolves one YouTube video with the managed Deno, metadata only (ADR-108).
  - **Verified:** 532 unit tests; E2E 55 passed, 2 skipped. The phase review's three blockers are fixed or answered:
    - a sanitizer bug that could produce a bare `CON` name;
    - yt-dlp runs missing from Network Activity;
    - no evidence for the YouTube path (ADR-108).
  - **Not verified:** anything on Windows. The import sheet screenshot was read.
- **2.3 Job system and rate budget** (ADR-110–116; supersedes ADR-102 and the offline part of ADR-109).
  - **Persistent queue:** jobs live in `download_jobs` (migration 0007, with `excluded_sources`) and survive a restart.
    - Jobs caught filing or indexing end `failed INTERRUPTED`, not restarted; their file may already be in the library (ADR-114).
  - **Commands:** pause, resume, cancel, retry, retry all failed, and move (drag or "Move to top").
  - **Concurrency:** 2 jobs per site and 4 overall by default. Starts against one site are 5–10 s apart.
  - **Rate budget:** a token bucket per site, built so no 60-minute window exceeds the hourly limit (240 by default, YouTube and YouTube Music shared). It is replayed from `net_log` at launch, so quitting never refills it (ADR-111).
    - A bot check or HTTP 429 backs that site off (ADR-112).
  - **Guards** (ADR-113), each with "Download anyway":
    - a song already in the library;
    - an excluded source;
    - a lookalike, with "remember my choice";
    - a long or large item;
    - a link already queued;
    - a free-space floor.
  - **Downloads view:** active, queue and history with a failed filter, per-job log and source, an ETA and a line explaining the pacing (ADR-115). The full import UX is 2.5 (ADR-116).
  - **Quit fix:** the database closed before downloads stopped. An aborted job then wrote to a closed database, and the fatal-error box blocked quitting. This may explain the one Windows CI hang in 2.2.
  - **Tests:**
    - 500 queued YouTube jobs on a simulated clock never exceed 240 in any hour, with a fast-check property over gaps and restarts;
    - 569 unit tests; E2E 59 passed, 2 skipped;
    - the phase review passed, with findings fixed or recorded in ADRs.
  - **Not verified:**
    - Windows: kill at quit, and the speed display;
    - real bot-check and 429 output;
    - the size guard, which uses resolve's default-format size.
- **2.4 Post-processing** (ADR-120–126).
  - **Formats:** MP3 V0 (default), V2 or 320 kbps, or Original. The choice is "Save as" in the import sheet; each job keeps the format it was queued with (ADR-121).
  - **Tags:** taken from yt-dlp's fields, or else from the cleaned title (noise brackets, featured artists, "- Topic" channels; ADR-124).
  - **Cover:** the thumbnail, squared to 500–1400 px by the tasks window; main never decodes it (ADR-123). Loudness waits for 4.2's analyzer.
  - **Naming:** a template parser shared with the UI, with album and singles templates as settings. The album default makes the track number optional; naming.md is updated (ADR-122).
  - **Fix:** yt-dlp converts the thumbnail before the download starts, and that skipped the download stage (ADR-126, ytdlp-runner.md updated).
  - **`TagWriter`** is taglib-wasm 2.7.2, approved, in the `tagger` utility process (ADR-009, ADR-127). It replaced 2.4's interim ffmpeg writer (ADR-120), which is deleted.
    - **Writes:** an atomic copy, fsync and rename. Main and the tagger both check that the path is inside a library root or a job's staging folder, with symlink escapes tested.
    - **Criterion:** the 9 "pending taglib-wasm" tests pass, so tag round-trips pass on MP3, M4A, Opus, Ogg Vorbis and FLAC: multi-value artists and genres, NUSIC_SOURCE on M4A, unknown frames kept, covers.
    - **Scanner:** it no longer splits genres on ";" (ADR-128), and it skips `.nusic-tmp-*` files.
    - **Packaging:** the `.wasm` loads from inside app.asar, with no `asarUnpack` (ADR-129). CI's packaged run checks this with a tag write. The licence bundle ships taglib-wasm's LGPL text.
    - **Left for 4.6:** keeping an existing ID3 version (downloads get `tags.id3v2Version`, and MP3s lose ID3v1), undo snapshots, returning size and mtime, and deleting stale `.nusic-tmp-*` files.
    - **Windows:** CI's packaged E2E on Windows passes, including a download that writes tags with the `.wasm` inside app.asar. Not verified: the fsync and rename retry, and the buffer-mode fallback for UNC paths (only simulated).
  - **Moved to 2.5:** MusicBrainz, Cover Art Archive and chapter splitting (ADR-125).
  - **Verified:** 613 unit tests (10 skipped: 9 pending taglib-wasm, 1 as before); E2E 60 passed, 2 skipped. Phase review: no blockers; findings fixed or in ADRs. The import sheet screenshot was read.
  - **Not verified:**
    - Windows: the rename retry, and the ffmpeg flags on Chocolatey's build;
    - a real thumbnail: `test:net`'s CC0 file has none.
- **2.5 Import UX** (ADR-130–139).
  - **Opening:** Ctrl+I opens the import sheet. It takes many links at once, and links or text dropped on the window.
  - **Look-up:** typed links are looked up on Look up. Links from a deep link or a drop wait on their card, and looking one up asks natively first.
  - **Cards:** title, site, uploader, length, item or chapter count, and a thumbnail through `nusic-media://thumb`. Badges mark "Already in library" and "Other (experimental)".
  - **Playlists:** a virtualized checklist, with songs already in the library unticked.
  - **Options:** format, destination root, naming template with the live path, split by chapters, MusicBrainz, SponsorBlock, add to a playlist.
  - **Refused before anything runs:** Spotify, Apple Music, Tidal and Deezer links.
  - **Services:** MusicBrainz and Cover Art Archive are off by default and switched on per import with a disclosure, through the net client, at ≤ 1 request/s.
    - SponsorBlock is off by default and shown in Network Activity.
    - Each is a switch with its disclosure (ADR-135), and onboarding asks them too (ADR-512).
    - archive.org's data nodes are allowed for covers and thumbnails only (ADR-130).
  - **Privacy:** Nusic never reads the clipboard on its own (ADR-138).
  - **Choices:**
    - each download runs yt-dlp once more after the look-up (ADR-139);
    - SponsorBlock is skipped when a video is split by chapters (ADR-137);
    - a new playlist leaves out songs already in the library (ADR-136).
  - **Verified:** 655 unit tests; E2E 66 passed. `test:net`: MusicBrainz search and the Cover Art Archive redirects, live.
  - **Known limits:**
    - bidi marks in uploader names show as text, as for tags (sanitize.ts);
    - MusicBrainz's release lock is in memory, so a restart partway through a playlist can lose it.
  - **Not verified:** Windows; a real thumbnail in a card; YouTube Music albums against the real site (the `[local]` criterion).
- **5.2, palette and keybindings** (ADR-320–329). Built ahead of order with the maintainer's leave.
  - **Keymap (ADR-320–324):** shared code for key notation, `when` contexts, chords and conflicts. Your changes are zod-checked JSON in the `keys.bindings` setting. Every key in the app now runs through it, including 2.5's Ctrl+I and 2.6's Ctrl+Shift+F. The old per-list keys became `list.*` commands. ADR-066 and ADR-075's key handling is superseded.
  - **Palette (ADR-325, ADR-326):** Ctrl+K, virtualized, reading the command registry live. It offers commands, views, settings, songs, albums, artists and playlists. Per-item entries cover downloads, library folders, the current playlist and each theme. The fuzzy matcher uses no library.
  - **Settings and Keyboard shortcuts pages (ADR-327):** the Settings page is generated from `defineSetting` until 6.6. The shortcuts page has a recorder, conflict warnings, a JSON editor and a Vim switch.
  - **Orphan test (ADR-328):** a command with no palette entry, key or route fails `registry.test.ts`.
  - **Security:** `network.allowLocalSources` is `hidden`, so main refuses it over IPC, until 5.7 can ask in a native dialog.
  - **Fixed on the way:** type-to-find swallowed a Space pressed within 800 ms of a letter; it now ends at any other key or a click.
  - **Verified:** check passes (792 tests after the rebase), and the full E2E passes (82, 3 skipped), including the `[local]` keyboard walkthrough in `tests/e2e/keys.spec.ts`.
  - **Not verified:** Windows key handling (Meta counted as Ctrl, AltGr).
- **Analysis and idle CPU** (ADR-469, 535–539), on `perf-cpu`.
  - **Analyzer utility (ADR-535, supersedes ADR-230's choice):** ffmpeg and ffprobe start from a utility process through the downloads runner, so main no longer forks per track. The file vet (threat 5), the protocol whitelist and forced demuxer, `toolScratch`, lowest priority, timeouts and ADR-449's hold are unchanged; the `child_process` lint rule is untouched; main checks each answer with zod and stays the only writer. A crashed utility restarts with backoff, one job at a time; a file is blamed only after crashing it twice while alone; five crashes in a row stop analysis for the session; a watchdog catches a stuck job.
  - **Pacing (ADR-536):** at most 5 tracks a second, so the 20k fixture takes about 67 minutes instead of 5. Main during analysis: 22.5% → 0.86% of one core.
  - **Idle playback (ADR-537):** engine messages parsed by type; position-only updates held while the page is hidden; a window started in the tray no longer paints (UI 0.6 → 0.15%, GPU 0.3 → 0 in the tray).
  - **Measuring (ADR-538):** `perf-browse idle` measures shown and tray runs without DevTools attached. All of Stage, visualizers, skins and the waveform re-measured (ADR-539).
  - **Verified:** 1,757 unit tests and the full E2E suite (234 passed, 3 skipped, none failed) on top of 7.6. Phase review: failed first on crash handling; every finding fixed, not re-reviewed.
  - **Not verified:** Windows (the utility starting ffmpeg, `taskkill` for a dead utility's tools, the inherited idle priority); a 60 Hz display; an idle machine.
- **Phase 5, 6 and 7 whole-phase reviews** (2026-12-19, at b486a46):
  - **Phase 5: fail, narrowly.** All seven `[auto]` criteria have tests; the `[local]` keyboard walkthrough covers 13 of 24 views. Findings: safe mode left Discord, notifications, the now-playing file and scrobbling on (ADR-412); the Privacy page showed only 3 local integrations (ADR-377's deferral was never picked up); electron-updater's NSIS install falls back to `elevate.exe` or `shell.openPath` if the installer can't start, neither allowed nor documented; backups leave out classic skins; untested prompts and IPC channels.
  - **Phase 6: fail.** The theme snapshot criterion has never run (no baselines: yours to record, below). Importing a settings file (5.7) skipped `importedProfileSettings()`, so a shared file could keep key bindings that pass arguments to main commands, or raise hearing limits (security.md §7). Themes could speed `--dur-drift` and `--dur-pulse` past 3 Hz. The contrast checker missed Stage's scrim and the waveform.
  - **Phase 7: pass with findings.** Milkdrop's CPU figure was in the old unit; Stage's large art swaps with no rate limit when skipping fast; the classic-skin flash test could pass by sampling too slowly; the skin frame's test hook isn't in the release check; the preset licences were never analysed (decision #15); two scope cuts were not asked (decision #16).
  - **Fixed** (ADR-540–548, 550–554), on `p567-fixes-visual` and `p567-fixes-security`:
    - Settings files and backups set profile values through `importedProfileSettings()`, as a profile import does (ADR-540). Safe mode turns off every integration, scrobbler, the update check and background tool updates (ADR-541). The NSIS install runs the downloaded installer and nothing else; a failure to start it is reported (ADR-542). A classic skin whose copy is missing is cleared at startup (ADR-543).
    - The Privacy dashboard lists every network service: what it sends, whether it's on and when it was last used (ADR-544). The remote pairing code and onboarding's privacy step are drawn with no theme or user stylesheet (ADR-545). The local-sources, restore and stale-lock prompts are tested under a hostile theme (ADR-546). Every request the UI may make is filed as a read or a write with a reason (ADR-547). A pack's SVG may refer to nothing outside itself (ADR-548).
    - Floors under `--dur-drift` (20 s) and `--dur-pulse` (0.6 s) (ADR-550). Nothing in a theme pack moves: its CSS may not animate or inline `data:` images, and its images must be still; checked by `readPack`, so restored packs too (ADR-551). Stage's art and visualizer change at most every 600 ms from any source, never showing a placeholder between covers (ADR-552). The classic skin's flash test runs on a fixed clock and catches a 10 Hz strobe (ADR-553). The contrast check covers Stage's scrim over the worst covers and the waveform; Paper, Vapor and Oxide thicken their scrim (ADR-554).
    - **Verified:** 1,792 unit tests and the full E2E suite (239 passed, 3 skipped, none failed) with both fix branches on top of `perf-cpu`.
    - The keyboard walkthrough walks all 24 views: **Phase 5's `[local]` criterion passes now**. The skin frame's test hook is in the release check. The theme snapshot test covers an album page, Settings and Stage too; its baselines still need your CI run (Blockers).
- **7.6, onboarding, Rewind and branding** (ADR-510–519). **The last planned milestone.**
  - **Onboarding:** welcome (the tagline), folders, tools (2.1's consent and install, reused), privacy, look (theme with live preview, including desktop-palette sync), downloads (the one-time legal notice, asked once) and ready. Skip or Escape at any step; it resumes after a restart; skipping before the legal step still asks the notice first. Existing users are not sent through it; `onboarding.open` and Settings' "Run setup again" offer it.
  - **Privacy step (ADR-512):** seven switches, each saying what it sends and to which host, all off until answered: MusicBrainz, LRCLIB, SponsorBlock, looking for imported songs on YouTube (`import.search`), ListenBrainz, Last.fm and **the update check**. Decision #5 and decision #12 are closed by it.
  - **Rewind (ADR-514, 515):** a local year-in-review as story cards (top artists, hours, discoveries, late-night favorites) from local plays and imported history, read on the read-only worker. The tasks window draws them as PNGs (its CSP gains `font-src 'self'` for the bundled faces); main checks each is a PNG under its size cap and writes them to a folder the user picks, never over an existing file. No network; reduced motion respected.
  - **Branding (ADR-516, 517):** `npm run icons` builds every icon from `resources/brand/nusic.svg` (Linux PNGs and a symbolic icon, a Windows `.ico`, tray marks for light and dark panels), with no new dependency. About shows the icon, and its third-party notices list electron-updater, butterchurn, butterchurn-presets and webamp (ADR-518).
  - **Phase review:** passed with findings, fixed except: empty states not reworked (ADR-510, deferred); Rewind's card colors are the brand's on purpose (ADR-515).
  - **Verified:** 1,745 unit tests and the **full E2E suite (234 passed, 3 skipped, none failed)** on top of Webamp. Every onboarding step read.
  - **Not verified:** Windows (the `.ico`, the installer, the tray); installing the symbolic icon from the deb and pacman packages; screen readers.
- **7.4 stretch, classic Winamp skins** (ADR-494–499), with Webamp 2.3.1 (ADR-520).
  - **Nusic's engine stays the only player (ADR-494):** Webamp's media layer plays nothing; its buttons, sliders and seek become Nusic's transport commands, and position and track info come from Nusic. In Stage view the skin is interactive (keys keep working after a click); in the bar it is a picture (ADR-499). Shuffle, repeat and EQ inside the skin do nothing.
  - **Isolated (ADR-495):** a `.wsz` is untrusted, so Webamp runs in its own frame at `nusic-viz://skin`: its own origin and process, no preload or `window.nusic`, and its own policy, stricter than Milkdrop's (no `'unsafe-eval'`, images only as `data:` and `blob:`, fetch only its own origin). Webamp's `<style>` tags are refused and applied through the CSSOM. The E2E proves another origin and process, no bridge, no eval and no network.
  - **Import (ADR-496):** `skin.import` picks the file in main, caps it at 16 MiB, lists the zip with the hardened reader theme packs use (nothing is unpacked or decoded in main), and keeps one copy in `userData/skins`, named by its SHA-256; the original is never read again. Served to the frame by ID only. "Classic" is a choice in `appearance.skin`; `appearance.classicSkin` names the skin.
  - **No bundled skin (ADR-497):** Webamp's copy of Winamp's base-skin art is stripped at build time. **Motion (ADR-498):** Webamp's visualizer is off; reduced motion holds the skin still.
  - **Phase review** found the mouse wheel raised the volume when scrolling down, and that the skin's close and exit stopped playback; both fixed.
  - **Verified:** 1,730 unit tests on top of Milkdrop; E2E for the classic skin, Milkdrop, visualizers, skins, Stage, security, themes and keys (49); before the rebase, 229 of 233 (the one failure passes alone). Stage view with a generated skin read.
  - **Not verified:** Windows (fetching from the custom scheme, focus after a click); the packaged build; real skins.
  - **Known gaps:** backups don't include `userData/skins` (ADR-496); third-party notices lack Webamp's copyright line and the packages it bundles (ADR-497, a release blocker).
- **7.2, Milkdrop** (ADR-477–479, 530, 531), with butterchurn (ADR-520). 7.2 is built, except the preset browser, favourites and beat-triggered transitions (ADR-479, decision #16).
  - **The frame (ADR-477):** `nusic-viz://viz` serves only an allowlist of bundled files under its own CSP: `'unsafe-eval'` there and nowhere else, `connect-src 'none'`, only the UI may embed it. A sandboxed, out-of-process iframe; only audio levels, the preset number and the cycle time go in, only `ready` or `failed` come out, each side checking the origin and validating with zod. The `[auto]` exit criterion (other origin, no `window.nusic`, no network) has its E2E.
  - **WebRTC (ADR-531):** the review found CSP doesn't cover WebRTC, so a frame could still reach the network. Every window now has UDP off, and the windows' session a proxy that refuses every connection, loopback included; real traffic uses the net client's own partition, so nothing legitimate changes (the LAN remote and updates E2E pass). Each half alone still leaks; the E2E tries WebRTC too.
  - **Photosensitivity (ADR-478):** a per-pixel luminance limiter keeps changes under 3 Hz. Without it 30 of 100 presets fail the flash test; with it, none.
  - **Product:** Milkdrop is a visualizer kind, with preset and cycle settings and next/previous preset on `]` and `[`; reduced motion turns it off; it stops when hidden and falls back to bars without WebGL2. Not built: a preset browser, favorites, beat-triggered transitions (ADR-479).
  - **Verified:** 1,708 unit tests on top of the Phase 4 fixes; E2E for Milkdrop, visualizers, security, Stage, remote and updates (30); before the rebase, 212 E2E. Stage with Milkdrop read.
  - **Not verified:** Windows; a 60 Hz display; WebGL2 on CI (CI may only prove the bars fallback); the fuses check on packaged builds.
- **Phase 4 whole-phase review** (2026-12-18, pass with findings) **and its fixes** (ADR-462–468):
  - Saving lyrics writes a temp file, trashes the old `.lrc`, then renames; a failure keeps the old file and says so (ADR-463). `.lrc` writing is off by default (ADR-462).
  - ffmpeg and ffprobe never run in a library folder: jobs use their staging folder, everything else `userData/toolhome/tmp` (ADR-464, security.md §3).
  - Stats and smart-playlist text rules run on a read-only worker (ADR-465).
  - Undo is saved before a file changes: the tagger commits in two phases and the Doctor's remux dry-runs first (ADR-466); the one gap left is a crash right after a rename, which loses the old name but never the file or its tags.
  - `plays.output_device` records the device's label (ADR-467). A key-less AcoustID contract test is in `tests/net`.
  - **The analysis CPU budget** was fixed afterwards (ADR-535, below).
  - **Verified:** 1,687 unit tests on top of 7.5; E2E for lyrics, stats, smart playlists, Doctor, tags, analysis, playlists and history (24); before the rebase, 204 E2E.
  - **Not verified:** Windows (trash and rename failures, the worker, a busy-file rename).
- **7.5, motion pass** (ADR-500–509), ahead of order (ADR-509).
  - **Tokens:** every duration and easing is a token (new `--dur-pulse`, `--dur-beat`, `--ease-in-out`, `--ease-linear`); Stylelint rejects raw times, keyword easings and easing functions.
  - **Motions:** opening an album from the grid grows its cover into the page (a view transition; artist and genre tiles open without one, ADR-501); Up Next rows slide using the virtualizer's own positions; notices rise in, fade off to the side, and the rest close up; pressed controls scale a few percent; still skeletons fade in after 220 ms. Transform and opacity only; reduced motion turns them off.
  - **Beat glow (ADR-504–506):** `appearance.beatGlow`, off by default: a glow behind the play button in the bar and Stage, following low-frequency energy at most every 333 ms, subscribed to the engine only while on, playing and visible. Its flash test counts changes from 0.004 (WCAG's threshold is 0.1) and fails with the pace removed.
  - **Review blocker fixed:** a theme easing or duration that passed the schema but not the browser made the slides throw and blanked the UI; now it falls back, with a test.
  - **Verified:** 1,676 unit tests on top of the auto-update tip; E2E for motion, visualizers, queue, notices, themes, Stage and skins (25), motion 18/18 after a fix to its notices test (its log was cleared before a late entrance under load); before the rebase, 209 E2E. The album morph caught halfway (`npm run shot -- albums --motion album --at 0.5`) read.
  - **Not verified:** Windows; light and high-contrast themes; the 50k-row scroll budget on an idle machine (an A/B under load showed no regression against the base, but neither met the budget at that load); Stage at 1440p with the glow.
- **5.7 follow-up, update auto-install** (ADR-521–526), with `electron-updater` (ADR-520).
  - **What it does:** with update checks on (still off until onboarding, decision #12), AppImage and NSIS builds download an update in the background, check its SHA-512 against the release's `latest*.yml`, and offer Restart to update (`app.installUpdate`); About shows progress. pacman and deb never check; portable and macOS link to the release page. `updates.installOnQuit` and `updates.prerelease` default off; never an older version.
  - **Network (ADR-521):** every update request goes through `src/main/net` (electron-updater's request executor is replaced; it fails closed if that ever changes), so it shows in Network Activity and stops when offline mode turns on, even mid-download. No new host. The disk-space floor applies.
  - **Integrity (ADR-522):** builds are unsigned (decision #6), so what is checked is the SHA-512 from the release's metadata over HTTPS: it catches a corrupted or swapped download, not a compromised release. Signing would add that.
  - **Security exception (ADR-523):** electron-updater, in main, runs the checked installer (NSIS, by absolute path) or replaces the running AppImage (`mv` with `PATH` pinned to `/usr/bin:/bin`), only on the user's action. security.md threat 20 and §3 now say so.
  - **Release (ADR-525):** release builds write the update metadata; `package.mjs` passes `--publish never`, and the release process must upload `latest*.yml`.
  - **Verified:** 1,672 unit tests on top of 7.4; E2E for updates, About, security and playlists (15); before the rebase, 203 E2E. The phase review's blocker (a quit during a second download could delete the AppImage) is fixed, with a test.
  - **Not verified:** a real Windows install, a real AppImage replace and relaunch, electron-builder's actual output files.
- **7.4, now-playing skins** (ADR-490–493), ahead of order (ADR-493).
  - **Skins:** Cover (default), Vinyl (the cover is the label and turns; the tonearm's angle is progress), Cassette (the cover is the label; reels turn, the tape moves from reel to reel, a counter shows seconds played), CD (the cover printed on a turning disc) and Minimal (the cover ringed by progress, ADR-490). CSS only, colors from tokens; new themeable `--skin-vinyl`, `--skin-shine`, `--dur-spin`.
  - **Where:** Stage view and the now-playing bar, with art from `nusic-media://`. Setting `appearance.skin` (profile scope; the default in safe mode) and `view.setSkin`, one palette entry per skin.
  - **Motion (ADR-491):** turns only while playing and shown; not in the bar while Stage is open; nothing turns with reduced motion. One turn takes at least 1.8–3 s whatever a theme sets, and sheens never move; a frame-difference test finds no flash.
  - **Webamp (ADR-492):** classic `.wsz` skins were deferred until Webamp was approved; since built (ADR-494–499, below).
  - **Verified:** 1,650 unit tests on top of 7.3; E2E for skins, Stage, now-playing, layout, visualizers and waveform (30); before the rebase, 201 E2E. Vinyl and Cassette in Stage read here; every skin in dark and Paper, without a cover, in the bar and with reduced motion read by the agent.
  - **Not verified:** Windows; real minimize, tray-hide and occlusion (the test fakes visibility; Linux reports no occlusion, so a covered window keeps turning); a 60 Hz display.
- **7.3, waveform seek bar** (ADR-480–487), ahead of order (ADR-487).
  - **Peaks:** 4.2's stored peaks over `waveform.get`; `waveform.changed` when the playing song's analysis is saved or its chapters are read. The slider stays the same control (1 s steps, value text, keys); it goes bare over an SVG waveform once peaks arrive, a plain bar until then. Setting `layout.waveform`, on by default (ADR-485). Stage shows it too.
  - **Chapters (ADR-481–483):** read on demand with the managed ffprobe after the threat-5 check, with the protocol whitelist and a forced demuxer; ffprobe has no `-nostdin`, so it runs with stdin closed (security.md threat 5 reworded, ADR-482). Each chapter is a gap in the bar, and hovering shows its title. Downloads now pass `--embed-chapters` unless split or a preview clip, and the tagger keeps chapters in MP3, M4A and Opus.
  - **Cost (ADR-486):** about 1 ms of main-thread work a second more while drawing; frame times unchanged.
  - **Verified:** 1,650 unit tests on top of 7.2; E2E for waveform, Stage, visualizers and downloads (35); before the rebase, 195 E2E. Stage with the waveform and a chapter's hover read. Also fixed: Stage's Up Next showed its label over an empty title while the song loaded.
  - **Not verified:** Windows (`ffprobe.exe`); a 60 Hz display; real yt-dlp chapter embedding, with SponsorBlock too.
- **7.2, visualizers** (ADR-470–476), ahead of order. The Milkdrop presets were built afterwards (ADR-477–479, below).
  - **Kinds:** bars, mirrored, radial, oscilloscope, Lissajous, spectrogram (WebGL2, falling back to Canvas2D) and particles, behind Stage view (over the art, under the scrim) and in the now-playing bar. Colors from the new `--viz-low`, `--viz-high` and `--viz-peak` tokens.
  - **Frames (ADR-471):** the engine sends up to 60 a second only while a visualizer subscribes over its port, and none while paused and silent. Drawing stops when hidden, covered or off screen.
  - **Photosensitivity (ADR-472, 473):** an E2E test records every kind, in both places, under four worst-case signals and measures luminance changes in linear light over 25 overlapping areas; it fails with the guards removed. Reduced motion turns visualizers off, and they are **off by default**.
  - **Settings and keys:** `visualizer.stage`, `visualizer.bar`, `visualizer.maxFps` (display rate up to 144); `view.nextVisualizer` on `V` in Stage.
  - **Verified:** 1,628 unit tests on top of 5.5; E2E for visualizers, Stage, remote, desktop and security (30); before the rebase, 195 E2E. Stage with the radial visualizer screenshot read.
  - **Not verified:** Windows; 60 Hz displays; light themes in the flash test; whether CI has WebGL2 (the test records which backend ran).
- **5.5, LAN remote and party mode** (ADR-350–359, ADR-461), ahead of order (ADR-359).
  - **Off by default:** off at every launch. Turning it on and pairing each ask natively, defaulting to Cancel, with the plain-HTTP and firewall warning shown every time (public networks aren't detected, ADR-355). It binds one IPv4 address, never a wildcard, and turns itself off after 8 h (checked each minute, so a sleep can't skip it).
  - **Server (ADR-350, 351):** in `src/main/net`. Every request's `Host` must be the bound address and port (DNS rebinding); `/api/` needs a bearer token; no cookies, no CORS; per-device and per-address rate limits; caps on the URL, headers, body, connections and event streams. Answers carry song details and cover thumbnails only, never a path or audio. Refusals log status and route only.
  - **Pairing (ADR-352):** 128-bit tokens in the link's `#t=` fragment, shown once as a QR code (our own encoder, ADR-359); only their SHA-256 is kept, in the secret store. No `remote_devices` table. Reloading the phone page forgets the pairing.
  - **Commands (ADR-353):** run through the dispatcher. A phone may use playback and Up Next commands; a guest only `party.request`, and the server names the guest.
  - **Party mode (ADR-356):** requests with a per-guest hourly limit, optional auto-approve and voting; approve or decline on the Remote page.
  - **Secret writes (ADR-461):** found in the review: two services saving secrets at once could drop each other's value. Changes now go one at a time.
  - **Verified:** 1,573 unit tests on top of 3.7; E2E for remote, security, desktop, backups and linked playlists (21); before the rebase, 192 E2E. Remote page and phone page (390×844) screenshots read.
  - **Not verified:** the Windows firewall prompt; a real phone on a real network.
- **3.7, listening-history import** (ADR-450–457), ahead of order (ADR-457).
  - **Sources (ADR-451, 454):** Spotify's extended and basic streaming history and ListenBrainz's export, picked as a folder or files and read in the parser utility (zod-checked in main; files over 32 MiB get their own warning); Last.fm scrobbles through 4.9's client, `user.getRecentTracks`, 200 at a time at the sources' pace (ADR-194), each account from its own last import on.
  - **Matching:** 3.1's library check (ISRC, MusicBrainz ID, then title and artist). Plays that match nothing keep a snapshot and attach when the song arrives later. A play within ±60 s of one already in the history is left out.
  - **Imported plays (ADR-450):** `import:*` plays under a `history_imports` row (migration 0024). Never scrobbled; they don't change any song's play count, skips or last played. Undo takes the newest import away; Remove on the Stats page asks first (ADR-455). A crash or failed save leaves nothing behind.
  - **Verified:** 1,538 unit tests on top of 5.7; E2E for history, stats, backups, persistence, sources and scrobbling (11); before the rebase, 189 E2E. Stats screenshot with two imports read; its Last.fm line said "200 a second" and now says "200 at a time, a second apart".
  - **Not verified:** real export files (field names, ADR-451); Last.fm live; Windows.
- **5.7, backups, updates and privacy** (ADR-370–379, ADR-460), ahead of order (ADR-379).
  - **Settings file:** every visible setting by scope; hidden settings and secrets never leave. Reading one back sets profile and library settings only; app settings (integrations, tools, network) change only through a full restore. A profile travels as 6.6's `.nusicprofile`.
  - **Full backup (`.nusicbackup`, ADR-371, 372):** settings, the library database, every profile and the user's theme packs. A restore is checked whole first (zip allowlist and caps, schemas, the database's integrity and version, each pack and profile), asks natively, and swaps in at the next start; what it replaced is kept in `restore-previous`, and a restore that fails part-way puts it back. Refused while a portable library is open (ADR-373).
  - **Databases from elsewhere (ADR-460):** every open sets `trusted_schema = OFF`, and a backup whose database holds a trigger or view is refused (Nusic's has none).
  - **Playlists (ADR-374):** JSPF besides M3U8, one or every playlist into a folder, never overwriting.
  - **Updates (ADR-375, 376):** a check of GitHub Releases through the net client, at most daily, never offline, with a release-page link; pacman and deb installs never check. **Off by default** until onboarding discloses it (security.md §9). Auto-install waits for electron-updater's approval.
  - **Privacy page (ADR-377):** each integration, what it sends and when it was last used; the local-sources switch; live Network Activity, now with Discord's local connection.
  - **Diagnostics (ADR-378):** recent warnings and errors and a redacted "Copy debug report".
  - **Verified:** 1,523 unit tests on top of 3.6; E2E for backups, profiles, linked playlists, playlists, about, security and settings (23). Privacy and Backups screenshots read.
  - **Not verified:** a restore on Windows with a file held open; install-kind detection in packaged builds; a real GitHub response.
- **3.6, linked playlists, followed uploads and where a song came from** (ADR-210–217).
  - **Linking:** a playlist from Spotify, YouTube Music, YouTube or SoundCloud stays in step with its source. Re-checks run only while Nusic runs: daily by default, never under 6 hours, ±10% jitter, one at a time, none offline. Each goes through the Spotify client or one yt-dlp resolve under that site's rate budget, so it shows in Network Activity. Deezer, ListenBrainz and Last.fm can't be linked (ADR-211).
  - **Sync (ADR-212):** songs added, removed and moved upstream land as one playlist edit with Undo. No file is ever touched. Only songs new upstream are added, and a source the user excluded comes back as an `excluded` ghost, never queued.
  - **Follow (ADR-214):** a YouTube channel's or SoundCloud artist's newest 50 uploads (`-I :50`), with a length filter to skip what isn't music. Downloading new songs by themselves is off by default.
  - **Where it came from (ADR-216):** source, import, match score, tool version and date, with Open source (`openExternalSafe`), Find a better source and Download again (a second copy; replacing the file in place is left out).
  - **No `subscriptions` table (ADR-210):** a link or a follow lives in the playlist's `link_json`; data-model.md is updated. No migration.
  - **Verified:** 1,498 unit tests after the rebase onto 6.6; E2E for linked playlists, playlists, profiles, settings and the palette; before the rebase, 185 E2E. The linked playlist, the follow notices and the source dialog screenshots read.
  - **Not verified:** Windows; real sites (`[local]` below). The palette offers Link on every playlist (main refuses a smart one with a notice). No page lists excluded sources yet.
- **6.6, profiles and the Settings page** (ADR-430–436), ahead of order (ADR-436).
  - **Profiles:** named sets of every profile-scope setting (theme, layout, balance and mono, playback behavior, key bindings), switched from Settings, the palette or the tray's Profile submenu, with an optional daily schedule. App, library and device settings are never in a profile.
  - **Files (ADR-430):** one `.nusicprofile` format, `ProfileFileSchema` in `src/shared/profile.ts`, shared with 5.7's backups: at most 1 MiB, read with a cap and checked by zod. A profile's name is its file's name and must pass the path sanitizer unchanged. An import is added to the list, not switched to; it can't bind a key to a main-process command with its own arguments, and hearing settings stay at their defaults.
  - **EQ (ADR-433):** not in a profile; it stays per output device (ADR-240).
  - **Settings page (ADR-434):** search, "Changed from default" with Reset on each setting, and import and export.
  - **Safe mode (ADR-435):** shows defaults and leaves saved profiles alone.
  - **Also fixed:** the sidebar playlist drag test sometimes released before the native drag had started (on main too, under load).
  - **Verified:** 1,482 unit tests; E2E for profiles, settings, custom CSS, themes, layout, desktop, keys, palette and playlists; the playlists spec 8 of 8 after the drag fix. Settings screenshot read.
  - **Not verified:** Windows (the tray's radio submenu, profile names that differ only in case, the native time field), a real tray host, the schedule over real time. No rename yet.
- **7.1, Stage view** (ADR-440–448), ahead of order (ADR-447).
  - **Stage:** F11, the palette or a double-click on the bar's art covers the window with the playing song: large art over its blurred, drifting cover (an accent glow without one), synced lyrics beside it (word by word with enhanced LRC), the bar's transport and an Up Next peek. Escape, F11 or the close button leaves. Controls and pointer hide after `stage.idleSeconds` (default 3).
  - **Access:** the rest of the app is inert while Stage is open; Stage has its own announcer, keyboard access to lyric lines, and focus goes back where it was. Reduced motion stops the drift.
  - **Word times (ADR-442):** kept as optional `words` on each stored lyric line; no migration.
  - **No default menu (ADR-448):** Electron's default menu bound F11 to full screen (so F11 did both), Ctrl+R to reload, Ctrl+Shift+I to developer tools and Ctrl+plus/minus to zoom, all outside the keymap; the system title bar also showed it. Gone on Windows and Linux; macOS keeps only its app and Edit menus.
  - **Analysis lets go of files (ADR-449):** found through a Windows CI failure. Loudness analysis's ffmpeg held a just-changed MP3 open, and Windows can't replace a file held like that, so Undo right after a Doctor fix failed. Tag writes, the Doctor's splice and the trash now pause analysis first.
  - **Verified:** 1,466 unit tests after the rebase; E2E for Stage, layout, lyrics, keys, browse, custom CSS, themes, security, Doctor, integrations, tags and removal (58). Stage screenshot with synced lyrics read after the rebase. The phase reviewer's one blocker (fast skips cut the backdrop) and nine other findings were fixed; its re-check passed.
  - **Not verified:** Windows, a 60 Hz display, the system title bar. Lyrics drawn word every 20 ms fell to 60 Hz in one of two runs at 1440×900 on a loaded machine; 7.2 re-measures with real lyrics and a visualizer.
- **6.5, layout, behavior and window chrome** (ADR-420–427).
  - **Sidebar:** reorder (by keyboard and menu, not drag), hide, collapse to icons, pin playlists (up to 20).
  - **Panels:** Up Next and the lyrics at the right, bottom or floating; resizable by mouse or keyboard; remembered per view. There is no "info" panel yet (nothing owns it).
  - **Now-playing bar:** classic, centered, minimal or art-forward, at the top or bottom.
  - **Song lists:** density, zebra stripes, art per row, grouped by album (≤16 ms per redraw at 50,000 songs). **Album grid:** captions, art shape, play on hover.
  - **Window (ADR-423–425):** custom, system or no title bar (for tiling compositors). Backdrops: solid, blurred album art, Mica or Acrylic on Windows 11, vibrancy on macOS, see-through on Wayland; a backdrop the system lacks falls back to the blurred art. A change that needs a restart says so, with **Restart now**. Window options never touch `webPreferences` (a test checks it).
  - **Fonts and look (ADR-426):** bundled pairings, any installed font (`queryLocalFonts`, behind the existing permission check) or a typed name. Names are allowlisted characters and always quoted, never raw CSS. Text size, interface scale, tabular numbers, icon weight, motion (follows the system by default).
  - **Safe mode (ADR-420):** resets layout, the title bar included; keeps columns and sort, art size, the time toggle and pins.
  - **Verified:** 1,447 unit tests after the rebase; E2E for layout, custom CSS, themes, the theme editor, settings, browse, integrations, desktop and security (46). The agent read screenshots of every preset, density, panel position and chrome mode; an art-forward compact shot read after the rebase.
  - **Not verified:** Windows and macOS as a whole.
- **3.5, other sources** (ADR-190–197).
  - **Apple Music and iTunes (ADR-195):** the library XML, read in the parser utility; only Apple's exact plist DOCTYPE is let through, and any other DOCTYPE or ENTITY still refuses the file. The user's own playlists are kept, not the built-in ones. The text export was already read by 3.1's CSV adapter. 32 MiB cap (about 15,000–20,000 songs).
  - **Deezer (ADR-191):** a public playlist by its link, no account; sends only the playlist's number to `api.deezer.com`. Checked live 2026-12-17 (its docs need a login). Short links are refused.
  - **Last.fm loved tracks and ListenBrainz playlists (ADR-192, 193):** through the accounts connected on the Scrobbling page (4.9's stored credentials and clients). ListenBrainz's docs were read and the API checked live on 2026-12-17; Last.fm's docs answered 402, so `user.getLovedTracks` at 1,000 a page is unverified.
  - **Pacing (ADR-194):** one read at a time across the three, a second apart, with a cap on pages per read; no response cache.
  - **YouTube Music:** its card opens the existing import sheet (yt-dlp, no matching).
  - **Scrobbling change (ADR-197):** connecting a Last.fm or ListenBrainz account now only signs in; scrobbling starts with its switch. Before, connecting turned it on (ADR-300), so connecting to import would have started sending every song played.
  - **Verified:** 1,431 unit tests after the rebase; E2E for sources, stats, Spotify, import, integrations and security (16); the opt-in `tests/net/sources.net.test.ts` ran live (4 pass, 2 skip without credentials). Sources screenshot read after the rebase.
  - **Left:** 3.1's 100,000-song cap per file drops playlists past it without naming them (ADR-150, ADR-195).
- **5.6, integrations** (ADR-360–367).
  - **Discord Rich Presence (ADR-360, 361):** an in-house client for Discord's local IPC (`src/main/net/discord.ts`; frames capped at 64 KB and checked by zod, the socket's owner checked). It sends the title and artist only, and drops a title that is just the file name. `DISCORD_APP_ID` is empty until you create the Discord app, so the switch is disabled with a note and nothing connects.
  - **Track notifications (ADR-363):** opt-in; through the session bus on Linux and a toast on Windows (text escaped for XML), never through `nativeImage`, so the system's do-not-disturb applies. None while a Nusic window has focus.
  - **Now-playing file (ADR-364):** opt-in `now-playing.json` (zod schema, no paths) and `cover.jpg` in a chosen folder, for OBS overlays and status bars. Written atomically and contained in that folder; a folder inside the library is refused. `writeFileAtomic` now opens its temp file exclusively and retries the rename on Windows (ADR-365).
  - **Privacy list (ADR-362):** `INTEGRATIONS` in `src/shared/integrations.ts`, for 5.7's privacy dashboard.
  - **Also fixed:** jumping to a setting from the palette scrolled the whole window away.
  - **Verified:** 1,410 unit tests after the rebase; E2E for integrations, settings, desktop, security, playback, custom CSS, Spotify and folders (29); the real session bus accepted the Notify message. Discord settings screenshot read after the rebase.
  - **Left:** the chosen folder isn't shown in Settings (that setting never reaches the window); Discord connections aren't in Network Activity yet (matters once the ID is set, or in 5.7); switching folders leaves the old file at its last state.
- **3.4, Spotify** (ADR-180–189).
  - **Sign-in (ADR-181, 182):** the user's own Client ID (32 hex digits, checked in the UI and in main), PKCE, no secret. The authorize page opens in the system browser; the answer comes back to a one-shot listener on `127.0.0.1`, random port, path `/callback`, at most 5 minutes. It takes one GET with the exact `Host` and a matching `state` (constant-time), answers a static page under `default-src 'none'`, then closes; anything else gets a 404. Spotify's redirect-URI page, read 2026-12-17, confirms a PKCE request may use any loopback port once one `127.0.0.1` URI with that path is registered.
  - **Secrets:** the Client ID and refresh token live only in the secret store; the access token stays in memory. All three, and the auth code, are registered with `redactValue`.
  - **Scopes:** the two §3.4 asks for; `user-library-read` only through **Allow Liked Songs**.
  - **Errors (ADR-184, 186):** a refused refresh asks once to connect again and never loops. `Retry-After` is honored, the token endpoint's included; a wait past 30 s pauses every Spotify request. Playlists Spotify made (Discover Weekly and the like) are greyed out with the workaround, and a 403/404 while reading is treated the same way.
  - **Import (ADR-183):** picked playlists become a normal import draft (`spotify-api`, `source_ref` the Spotify URI), so matching and review work as for a file. The Spotify card on Import playlists shows the Premium and five-user notice first. The picker is virtualized.
  - **Verified:** 1,376 unit tests after the rebase (loopback 6, service 25); E2E for Spotify (a full round trip against a fake Web API), import, security, desktop, custom CSS and folders (19). Connected-card screenshot read after the rebase.
  - **Not verified:** Windows; the live API (the opt-in `tests/net` test made one call with a made-up Client ID and got the expected 400). Spotify's page on the Client ID format returned 404, so the 32-hex check is inferred.
  - **No browser (ADR-189):** if none opens (a bare Niri or Hyprland session with no URL handler), **Copy sign-in link** puts the link on the clipboard from main.
  - **Left:** a wrong but well-formed Client ID only shows Spotify's error page; the waiting text says to check it.
- **5.4, folders and portability** (ADR-340–349).
  - **Watch folders (ADR-340, 341):** new songs in a watched folder are offered; a per-folder switch imports them at once. Each file is realpath-checked inside its folder, checked by magic bytes, copied (never moved) to staging, read by the scanner utility and filed like a download.
  - **Portable library (ADR-342–345):** database and covers in the folder's `.nusic/`, its path reset on every open, its own queue and resume points. A lock file names the host and PID with a 30-second heartbeat; a stale lock is taken over only after a native prompt. A newer schema is refused. A network share gets a rollback journal with exclusive locking, and a notice. A read-only library opens from a copy in the profile, so edits are dropped; the notice says so.
  - **Device sync (ADR-346, 347):** `/sync` copies chosen playlists to a folder, each with a relative M3U8. Incremental; MP3 transcode or remux with ID3v2.3 on request, ffmpeg locked down as in 4.4. Each folder is made one level at a time and realpath-checked inside the destination; a destination inside or around a library folder is refused; a file Nusic didn't write is never replaced.
  - **Manifest (ADR-348):** a zod-checked JSON (64 MiB cap) of each downloaded song's source, tags and playlists, with no paths and no audio. Rebuild previews, then makes the playlists with placeholder rows and queues downloads per site under the rate budget; each finished download fills its row.
  - **Not built (ADR-349):** importing loose files dropped on the window, deleting from the device what left its playlists, watching subfolders.
  - **Verified:** 1,343 unit tests after the rebase; E2E for folders, sync, the library, desktop, security, downloads, import and custom CSS (41). Sync screenshot read after the rebase.
  - **Not verified:** Windows as a whole; syncing to a phone over MTP. Mapped drive letters on Windows aren't detected as network shares (ADR-343).
- **6.4, custom CSS and safe mode** (ADR-410–417).
  - **Stylesheets (ADR-410, 411):** the user's stylesheet (one chosen file, live reload) and a theme pack's `custom.css`. Main reads and checks the file; windows get only its text, never its path, and check it again at the IPC boundary. Refused: over 256 KB, any backslash (so escapes can't respell anything), `@import`, old engines' script features, string-URL functions such as `image-set("…")`, and any `url()` but `nusic-media:` or `data:`. A refused file keeps the last good text and shows a notice. The CSP is unchanged and stays the last word. Four sheets are adopted on `document`, the user's last.
  - **Security prompts (ADR-415):** every one is a native dialog, so no stylesheet can hide or disguise it; shadow roots were not enough (a page-level overlay can still cover one). `tests/e2e/custom-css.spec.ts` triggers each prompt with a hostile theme pack and a hostile stylesheet live. This closes the criterion 6.2 deferred.
  - **Safe mode (ADR-412–414):** `--safe-mode`, Shift pressed as the window appears (asked, not assumed; on Linux it is pressed rather than held), or an offer after three unfinished launches in a row. It uses the default theme, no stylesheets and no integrations; settings changed in it are kept. A bar says it is on, with **Restart normally**.
  - **Public selectors (ADR-416):** every `data-ui` name is documented in THEMING.md, and a test fails both ways: a name in the UI that isn't documented, or a documented one the UI no longer has. A `prefix-*` name in code matches the names it builds.
  - **Verified:** 1,287 unit tests after the rebase; E2E for custom CSS, desktop, security, themes, the theme editor, dynamic color, the Doctor, stats and keys (47), and browse three times over (21).
  - **Not verified:** the native crash-offer dialog itself (E2E answers it through `NUSIC_TEST_SAFE_OFFER`, read only by non-release builds); live reload in the mini player; holding Shift on Windows and macOS.
  - **Left:** `app.leaveSafeMode` is listed in the palette outside safe mode, where it does nothing. The tool-download consent still has Install as its default button. The Shift test allows a 3-second window, which may be tight on slow CI.
- **4.8, Library Doctor** (ADR-290–299).
  - **Checks (ADR-290, 292, 297, 298):** a Doctor view (`#/doctor`) with nine: missing files, exact duplicates (audio hash), likely duplicates (normalized tags and duration; no fingerprint), missing or small covers, split albums, suspicious bitrate (an ffmpeg spectrogram drawn on request), clipping, untagged songs, and MP3s without a seek header. They run on a worker thread over a read-only connection (about 0.5 s at 50k tracks); main stays the only writer.
  - **Reading files (ADR-291):** a new `prober` utility process reads audio hashes and MP3 seek headers; the analyzer adds clipping and the band above 19.5 kHz. Migration 0022 (built as 0020; renumbered after 4.9's 0021 with a later timestamp, so a database that already has 0021 still gets it).
  - **Fixes:** every fix shows a preview first, then removes, trashes, edits tags or remuxes, and can be undone. Trashing always asks in a native dialog, and so does changing files in a watched folder. The seek-header fix splices one frame in, written like a tag (sibling temp file, fsync, rename), and undo cuts it out byte for byte (ADR-293). The cover fix uses covers already stored; nothing is fetched (ADR-294). Undo of a trash puts the rows back as missing songs; the files stay in the OS trash (ADR-295). Clipped files and suspected transcodes can only be trashed or set aside.
  - **Verified:** 1,274 unit tests after the rebase; E2E for the Doctor, tags, library, browse, stats, keys, desktop, security and dynamic color (42), and playlists four times over (24). The agent read screenshots of each check, a preview and a spectrogram.
  - **Not verified:** Windows (the rename retry, `shell.trashItem`, splicing a file another program holds open, the spectrogram); the ffmpeg log format beyond the pinned test build.
  - **Left:** the spectrogram cache is never pruned. The Doctor's removals now go through the library's single removal path (ADR-201).
- **4.9, stats and scrobbling** (ADR-300–309, ADR-200–203). Done; ADR-307 is closed by the removal work below.
  - **Remove from library and Delete file… (ADR-200–203):** one removal path (`src/main/library/removal.ts`), which the Doctor now uses too. In the song menu, the palette (on a selection) and a menu on the Stats page's top songs; both work on a selection.
    - **Remove from library** leaves the file and keeps it out of scans and the watcher (`removed_files`, migration 0023), missing songs too. It comes back through Undo, **Bring back N removed songs** per folder in Library folders, `library.addBackRemoved`, or when Nusic files something at that exact path itself. Removing several songs asks first.
    - **Delete file…** moves the files to the OS trash after a native confirmation that lists them (only files really inside their folder), then offers Undo. **Don't download again** writes `excluded_sources` and leaves `excluded` ghost rows.
    - Playlists never shrink: removed songs become ghost rows. The scanner and watcher now skip `$RECYCLE.BIN`.
    - **Verified:** 1,460 unit tests after the rebase; E2E for removal (3 tests: remove, rescan and undo; delete, ghost row and undo; a selection and Bring back), browse, stats, the Doctor, library, playlists and layout (35). Song-menu screenshot read after the rebase.
    - **Not verified:** Windows (`shell.trashItem`, the dialog's checkbox, the recycle-bin skip); whether a song removed while playing finishes (the media protocol may refuse its later range requests). "Pre-ticked for a linked playlist" reads the real linked state since 3.6; no test goes through `playlist.link` yet.
  - **Scrobbling (ADR-300–303):** ListenBrainz (the user's token) and Last.fm (the user's own key and secret; sign-in opens last.fm in the user's browser, ADR-301). Both are off until connected on the new Scrobbling page, which says every field each one sends. Credentials live only in the secret store; the logger removes registered credential values in any form, plus token, `sk` and `api_sig` patterns. A scrobble is queued in `scrobble_queue` (migration 0021) in the transaction that records the play, sent in batches through `src/main/net` (ListenBrainz ≤ 1 request/s, batches of 100), and deleted only once the service took it. A crash between acceptance and the delete can resend one batch once (ADR-302). No "now playing" updates are sent.
  - **Stats (ADR-306):** plays, listening time, streaks, an hour-by-weekday heatmap drawn from tokens, and top songs, artists and albums for 7 days, 30 days, 12 months or all time, from local plays only; imported plays are included and labelled.
  - **Performance:** stats were computed on main (all time ≈ 431 ms at 100,000 plays, 2,247 ms at 500,000). Since the Phase 4 review they run on the read-only worker `src/main/db/reader.ts` (ADR-465), as do smart-playlist text rules (were 109–120 ms); main now stalls at most 1–2 ms.
  - **Verified:** 1,254 unit tests after the rebase (14 scrobbler tests against fake servers, including no loss or duplicates across restarts and a log scan for credentials); E2E for stats, desktop, security, keys, now-playing, playlists and gapless (45). `test:net` 2 passed, 2 skipped (they need real credentials). Screenshots of Stats (Nightshift, Paper) and Scrobbling; Stats again after the rebase.
  - **Not verified:** Windows; a real sign-in and scrobble with either service. Last.fm's documentation pages refused automated reads, so its API was checked against unauthenticated calls (ADR-301).
- **6.3, dynamic color** (ADR-400–406).
  - **Album-art color (ADR-400–402, 405):** the tasks window clusters the cover's 64 px thumbnail in OKLab. Main only reads its bytes. The accent's lightness moves until every contrast pair passes (AA; AAA on Oxide), and the art layer never makes a theme less readable. It is set per theme (Off, Accent, or Accent and surfaces), off by default, and changes over 600 ms (`--dur-art`), at once with reduced motion.
  - **Desktop palette sync (ADR-404):** one chosen JSON or TOML file (at most 256 KB, read from an open handle), watched with chokidar. A dialog maps three of its colors to background, text and accent, with guesses for pywal, matugen, Alacritty and base16. The colors go through the palette generator, so AA holds whatever the file says. The file path stays in main.
  - **Where:** the app menu, the palette, four commands and three settings. The editor previews without the dynamic layer (ADR-403).
  - **Verified:** 1,223 unit tests after the rebase (fast-check over random palettes on every built-in theme); E2E for dynamic color, desktop, the theme editor, themes, security, lyrics, the mini player and the CLI (36). `[local]` a palette-file change applies in 70–90 ms (under 1 s). The agent read screenshots of blue and orange covers on Nightshift and Paper, Oxide, a gruvbox JSON and a Latte TOML.
  - **Not verified:** Windows (file watching, the dialog's filter); deleting and recreating the palette file; how the 600 ms transition looks.
  - **Nits left:** the `256 KB` limit is literal text in en.json; a file unreadable when chosen isn't re-guessed later; the engine's dynamic logic has no unit test (E2E covers it).
- **5.3, CLI and deep links** (ADR-330–339).
  - **CLI:** `--toggle`, `--next`, `--prev`, `--add <url>`, `--import <file>`, `--play <query>`, `--status`, through single-instance forwarding. A second launch sends its own argv as the lock's data, because Chromium reorders the forwarded copy (ADR-330). `--status` reads `status.json` (removed at quit), never starts Nusic or raises its window, and takes about 220 ms (ADR-332). `--play` plays what the library search finds (ADR-338).
  - **Deep links (ADR-331):** if any argument is a `nusic:` URL, it is the only thing read, under the `deeplink` origin, and every flag is ignored. A strict zod parser handles it; a refused link does nothing at all. Linux `.desktop` and the Windows NSIS installer both register `"…" -- "%1"`; the app no longer registers itself at runtime (ADR-335). The portable build registers nothing.
  - **Drops (ADR-334):** files and folders become paths in the preload (the page never holds one), are refused if UNC or carrying control or bidi characters before any `stat`, and are confirmed in a native dialog. Dropping songs adds their folder as watched.
  - **Clipboard check (ADR-336):** opt-in, only when the window gains focus, never polls or logs, and offers the link through `import.openSheet` under its own `clipboard` origin. A stale link is offered once per launch.
  - **Spec edit to confirm:** architecture.md's origin table gains `import.chooseFile` for `cli` (the only origin that may name a file, ADR-333) and a `clipboard` origin limited to `import.openSheet`. Both are features phase-5 §5.3 asks for (`--import <file>`, the clipboard check); the table had not listed them.
  - **Deferred:** no control socket (ADR-337); no macOS `open-url` handler.
  - **Verified:** 1,197 unit tests after the rebase; E2E for cli, desktop, keys, browse, security, downloads, import and the theme editor (64).
  - **Not verified:** anything on Windows (NSIS registration and removal, `--status` output, E2E).
- **4.4, extras** (ADR-250–257).
  - **More formats (ADR-255–257):** ALAC, WMA, APE, WavPack and AIFF are indexed as tracks. On first play, ffmpeg transcodes them into a cache (`userData/cache/fallback`, 2 GB cap, least recently used first, at most two transcodes at once, refused if the disk would drop below its floor). Lossless becomes FLAC, WMA becomes Opus 160k. ffmpeg runs through the shared runner with `-protocol_whitelist file,pipe`, the demuxer the file's magic bytes named, and the audio stream only (cover art isn't decoded). Without ffmpeg the songs are still listed, and playing one says why it can't.
  - **Playback extras:** speed 0.5–2× with pitch kept (the element deck; gapless pauses until 1×, ADR-250), A–B loop (ADR-251), sleep timer (minutes or after this track, with a fade, ADR-252), resume positions (a session file, ADR-254), hearing protection (volume capped at 0.5 after an output device change; break reminder, off by default, ADR-253).
  - **Verified:** 1,179 unit tests after the rebase; E2E for fallback, gapless (the `[auto]` "speed ≠ 1× switches to the element deck and back without losing position"), now-playing, library and lyrics (25), and keys four times over (36).
  - **Not verified:** Windows (evicting an open cache file; the no-ffmpeg E2E only empties PATH on POSIX); WMA Lossless and APE (no fixture); WavPack hybrid; the speed shown in MPRIS/SMTC; an ffmpeg without libopus.
  - **Known limits:** a transcode already running for a skipped song still finishes, so a newly chosen one can wait behind two (ADR-255). Two evictions at once can delete a few extra cache files (nothing is lost). A song larger than the cache cap empties the cache.
- **4.7, lyrics** (ADR-280–285).
  - **Sources:** the scanner (a utility process) reads lyrics from tags (USLT and SYLT, and the other formats' equivalents) and from a `.lrc` beside the song, with size and line limits. Migration 0016 adds `track_lyrics` (one row per source), `tracks.lrc_sig` and `lyrics_fts`. The watcher wakes for `.lrc` changes too. Which lyrics show: your own first, then synced before unsynced, then tag, `.lrc`, LRCLIB.
  - **LRCLIB (ADR-283):** off by default (`lyrics.online`). The lyrics panel's switch says what is sent; onboarding asks it too (ADR-512). Only `/api/get`, only for the song the panel shows, through `src/main/net`, one request at a time 500 ms apart, honoring Retry-After. A miss is asked again after 30 days.
  - **Panel:** the bar's lyrics button opens a lyrics panel in Up Next's place (the old notice is gone). Synced lines follow playback, can be clicked to seek and are reachable with ↑/↓. Lyrics render as text only. The theme editor, Up Next and the lyrics share the right panel: opening one closes the others.
  - **Editor:** tap-to-sync (`lyrics.edit`, `lyrics.save`); main cleans what it saves. Search has a `lyrics:` filter and a Lyrics group.
  - **`.lrc` writing (ADR-284):** `lyrics.writeLrc` is never (**the default since ADR-462**, security.md §8), managed (only in the Nusic folder, never your watched folders) or all. An existing `.lrc` is never overwritten, except by the editor's Save, which moves the old one to the trash first.
  - **Verified:** 1,157 unit tests after the rebase; E2E for lyrics, the theme editor, now-playing, keys, library and review (29). The LRCLIB contract test passed once against the real site (`test:net`, not in CI). The agent read screenshots of the panel (synced and unsynced), the editor and search.
  - **Not verified:** Windows (`shell.trashItem`, `.lrc` checks on a case-insensitive filesystem); embedded lyrics in FLAC, Vorbis and MP4 (only ID3 is tested); migration 0016's backfill has no test. The `.lrc` name is matched to the song case-sensitively (only the extension's case is ignored).
- **6.2, theme editor** (ADR-390–396).
  - **User themes:** each in its own folder under `userData/themes/<id>`, loaded by the UI and the mini player. Theme commands: edit, save, import, export, delete (asks first and moves the folder to the OS trash), undo and redo.
  - **Editor:** a panel with a live preview across the whole app. Every value passes through `ThemeFileSchema`. It has OKLCH sliders, contrast warnings as you edit, a token inspector (click or Enter), undo and redo, and Generate, Harmonize and Randomize. A `themeEditor` key context gives Ctrl+Z to the editor.
  - **Packs (ADR-391):** `.nusictheme` import and export, checked in main by the existing zip reader against every security.md §7 limit (46 hostile cases). A pack is flat: `theme.json`, `custom.css` and named images only. SVG and CSS are checked as text, strictly (character references and CSS escapes are refused). Images only have their size fields read in main; they're decoded in the sandboxed renderers as always. Pack images are served as `nusic-media://theme/<id>/<slot>`, contained to the theme's folder.
  - **Deferred:** the mini player has no editor preview (ADR-393). A pack's `custom.css` is applied since 6.4, under the same check as the user's stylesheet.
  - **Verified:** 1,124 unit tests after the rebase; E2E for the theme editor, themes, keys, review, security and desktop (34 of 35; the keys flake below passed 5 of 5 alone). The agent read screenshots on Nightshift, Paper, Vapor and Follow System (light).
  - **Not verified:** Windows (renaming folders, `shell.trashItem`, dialogs).
- **3.3, review queue** (ADR-170–176).
  - **The queue:** a review view (`#/review`, or one import's songs from the "N to review" link on its card). A virtualized song list sits beside the playlist entry and up to five candidates, each with its score and plain reasons ("Length +8 s", "Art track ✓", "Bracket says live ✗").
  - **Keys:** 1–5 pick, Enter accepts, S skips, N goes to the next song, and P previews 15 s through the existing preview path. On this screen S skips instead of shuffling (ADR-170).
  - **Bulk actions:** search again in your own words, accept every song scoring at least a chosen threshold, and skip every song not found. Accepting updates channel trust, and every decision can be undone (the `review` undo kind, ADR-174). Thumbnails come only through the image cache. No migration.
  - **Verified:** 1,075 unit tests after the rebase; E2E for review, imports, keys, find and playlists (23). I read the review screenshot.
  - **Known limits:** bulk counts come from the listed rows, so they run low past 10,000 songs; a bulk undo over 100,000 items is dropped. Undoing an accept doesn't cancel a download already running.
- **4.3, EQ and output** (ADR-240–247).
  - **Equalizer:** a 10-band graphic EQ with six built-in presets, and a parametric mode with up to 32 filters. Editing a built-in saves a copy as a user preset. AutoEQ `ParametricEQ.txt` files are parsed in the sandboxed UI and checked with zod in main.
  - **Graph:** auto-preamp, the filters, mono, balance, the safety limiter, then a `WaveShaper` ceiling that keeps every sample under 0.99 where the limiter overshoots. The preamp comes from the EQ's whole response, not its largest band, because the spec's formula can't meet the clip criterion when bands overlap (ADR-245).
  - **Output device:** a picker on the new Sound page (`#/sound`). The engine starts on the chosen device (`new AudioContext({ sinkId })`) and calls `setSinkId` only for a real change (ADR-011). Each device keeps its own EQ preset and volume cap and is found again by label if its id changes. On Linux the system default can't be identified, so it's one profile, and the Sound page says so.
  - **Scope (ADR-240):** the EQ is per device and balance and mono are per profile, where the spec files disagreed; architecture.md §6–7 now match.
  - **Verified:** 1,062 unit tests after the rebase; E2E for output (8), gapless (10) and security (6). A +12 dB EQ on full-scale noise doesn't clip.
  - **Not verified:** Windows (the default device's real identity); real devices: switching back and forth, and unplugging while playing.
- **4.5, smart playlists, ratings and history** (ADR-260–265).
  - **Rules:** text, number, Loved and date fields, AND/OR groups nested up to four deep, sort and limit. Main checks them with zod and compiles them to SQL. Column expressions come only from fixed tables, and every value is bound as a parameter (an injection test proves it).
  - **Rule editor:** a dialog with a live count of matching songs. Five built-in smart playlists are created once per library (ADR-262).
  - **Ratings and Loved:** `track.rate` and `track.love` (Ctrl+L), a Rating column, menu entries and a heart in the now-playing bar. Ratings stay in the database and aren't written to file tags (ADR-263). Loved moved here from 4.9 (ADR-323 had placed it there).
  - **History:** plays and skips are counted, and every listen goes into `plays`. Stop followed by another song counts as a skip, and a crash loses the listen in progress (ADR-260).
  - **Migration 0011:** two indexes for the Rating and Loved sorts. After the rebase it follows 3.2's 0010, and drizzle-kit finds the snapshot chain matches the schema.
  - **Verified:** 1,040 unit tests after the rebase. A smart playlist updates after a play (a unit test and an E2E test).
  - **Not verified:** Windows, and waking from sleep in the real app (a unit test covers it). Anyone with a saved column layout will see the Loved column, which is meant to be hidden by default.
- **5.1, tray and mini player** (ADR-310–319).
  - **Tray:** the playing track and transport controls. Close to tray, start minimized and launch at login are settings. On Linux the tray host (StatusNotifierItem) is found over the local session bus (Unix socket only, no child process). Without one, close to tray is off and a notice says why.
  - **Mini player:** a sandboxed window titled exactly `Nusic Mini` (for compositor rules), with its own preload, the UI's CSP and three layouts. Its commands carry a `mini` origin that allows only transport and window commands (ADR-314).
  - **Launch at login (ADR-313):** on Linux, an autostart entry marked `X-Nusic-Managed=true`. It's written only while the setting is on, removed only when you turn it off, and a hand-made file under that name is never touched. On Windows, the login item.
  - **Windows:** thumbnail buttons, taskbar progress and a jump list. **Linux packages:** Play/Pause and Next launcher actions.
  - **Global shortcuts:** opt-in, never media keys. On Hyprland, `register` reports success either way (ADR-316).
  - **Docs:** docs/DESKTOP.md has the Hyprland rule (checked on 0.57.2) and the niri rule (from niri 26.04's documentation; not installed here).
  - **Verified:** 1,020 unit tests after the rebase. The agent's E2E passed (104); close to tray is turned off with no tray host (`[auto]`, desktop.spec.ts). I checked that your real `~/.config/autostart` is untouched.
- **3.2, the matcher** (ADR-160–168).
  - **One normalization** for the library check, Find music and the matcher. The matcher builds queries, scores candidates and classifies them as auto, review or not found. It's tested against every trap in matching.md §7, plus fast-check properties.
  - **Import search:** after the library pass, each missing song is looked for on YouTube, one at a time under the rate budget, through the 30-day `match_cache` (shared with Find music, ADR-161). It resumes after a quit, stops with a notice when yt-dlp is missing or the app is offline, and gives up on an item after three failures.
  - **Off by default (ADR-160):** `import.search` stays off until onboarding discloses it (the security checklist). The import draft has a per-import "Look on YouTube" checkbox.
  - **Downloads:** "Download matched songs" (also in the palette) downloads the matches and fills the playlist's ghost rows. Nothing downloads until you press it.
  - **Settings:** the auto and review thresholds.
  - **Golden set:** `golden:record` and `golden:eval` are written and unit-tested against the fake yt-dlp; neither has run against the real yt-dlp yet. Recordings hold search metadata only (video IDs, titles, channels, lengths), no audio and no paths. The golden `[auto]` test is skipped until 150 items are labeled.
  - **Verified:** 1,003 unit tests after the rebase, including the 200-track CSV end to end through the fake yt-dlp (ADR-165: synthetic candidates). E2E: 98 pass; the seek test failed once under load (load average 9) and passed alone.
  - **Not verified:** Windows, where the 200-track test runs about 400 fake yt-dlp processes; MusicBrainz aliases for titles in other scripts are deferred (ADR-168).
- **4.6, tag editor and auto-tag** (ADR-270–275).
  - Edit one song or many, with a preview before anything is written; a case fixer, tags from file names, and renaming files to their tags. Files in watched folders need a native confirmation that names them.
  - Undo restores tags and old paths exactly; snapshots are saved file by file, so a crash mid-batch keeps undo.
  - The scanner deletes the tagger's own crash leftovers (`.nusic-tmp-<uuid>-<name>`, over an hour old) and nothing else.
  - Auto-tag (MusicBrainz) is a setting, off by default. AcoustID is unavailable: no key, and Arch's ffmpeg has no chromaprint.
  - **Verified:** 956 unit tests; full E2E (92: 88 + the 10 gapless after regenerating fixtures).
  - **Not verified:** Windows (rename retries, busy files during undo); APEv2 tags in MP3s.
- **2.7, error UX and diagnostics** (ADR-145–149).
  - **Error table:** every row of ytdlp-runner.md §6 has a code, a message, its fixes and a fake yt-dlp scenario. Six were captured from yt-dlp 2026.12.06 and nine transcribed from yt-dlp's source. Downloads run with `--no-quiet`, so the size-cap and live-stream skips can be recognized (ADR-146).
  - **Fix buttons:** failed rows and failed import cards offer Retry, "Raise the limit and retry", "Update yt-dlp" (ADR-145: for every site), or open Download tools, Diagnostics or Library folders. "Wait" and "Skip" are hints: main waits out a paused site itself, and "Retry all failed" leaves out skipped and size-capped jobs.
  - **Details and Copy debug report (ADR-148):** Details shows the redacted log as text. Copy debug report has main build a redacted report (versions, the commands run, the last log lines) and put it on the clipboard. The renderer never sees it, nothing is sent anywhere, and it's English only. It's also in the palette for each failed download.
  - **Redaction:** tokens, cookies, cookie files, auth headers, private URL queries, the home folder and your username in paths, tested with a hostile log. The phase review found it quadratic on long lines; it's linear now and timed in a test.
  - **No cookies (ADR-147):** `--cookies-from-browser` isn't offered.
  - **Verified:** 919 unit tests after the rebase; E2E downloads, tools and imports pass (26), and the full suite passed before the rebase (76). I read the screenshots of failed rows with fixes and of Details.
  - **Not verified:** Windows redaction (case-insensitive home paths, other drives, 8.3 short names); the nine transcribed YouTube messages against live output.
- **3.1, import sessions and file adapters** (ADR-150–153).
  - **Adapters:** CSV (column detection, plus a column screen), Spotify's account data export (`Playlist1.json`, `YourLibrary.json`; ADR-153), M3U/M3U8, XSPF, JSPF and "Artist - Title" text, pasted or from a file.
  - **Parser utility (ADR-150):** a new utility process reads each file, then exits. It has the same sandbox as the tagger and never gets Electron APIs. It caps size and rows; reads UTF-8, UTF-16 and Latin-1; refuses XML with a DTD or entities; and keeps formula cells as text. Files arrive only through the native open dialog.
  - **Threat 19:** entries are matched against the library only. Tests show that no process starts and a local server gets no hits.
  - **Sessions (ADR-151):** migration 0009 adds the import tables and a `playlist_id` link. Matching runs in batches of 200 per transaction, and a crash resumes exactly where it stopped. A file's playlists are saved all together or not at all. Drafts live in memory and are lost on restart.
  - **Matching (ADR-152):** 3.2 replaced the seam with the shared matcher. matching.md's normalization, with the ±3 s length check only when both lengths are known.
  - **Ghost rows:** unmatched entries stay in the playlist, greyed and italic, and the header says how many aren't in the library. I read the screenshots of the column screen and of a playlist with ghost rows.
  - **Palette:** Imports is a "Go to" view; pasting a list and starting an import are reached through it.
  - **Measured:** saving an import blocks main for about 95 ms per 10,000 entries, so about 0.8 s at the 100,000-entry cap. It's one transaction, for atomicity.
  - **Known limits (ADR-150, ADR-151):** a TuneMyMusic CSV that lists several playlists becomes one playlist; playlists past the per-file cap are dropped without a count; undoing a playlist edit while its import is still matching can drop rows matched since.
  - **Verified:** 889 unit tests after the rebase; E2E imports, playlists and keys pass, and the full suite passed before the rebase (75).
  - **Not verified:** Windows (the parser process, open-dialog filters, Windows paths inside playlists, Apple Music's UTF-16 export).
  - **3.2's fixture:** `tests/fixtures/playlists.ts` generates every format, including the 200-track CSV.
- **4.1, engine v2: gapless and crossfade** (ADR-220–228). Built ahead of order with the maintainer's leave.
  - **Joins (ADR-220):** main decides each one (gapless, crossfade or cut, plus the skip-silence offsets) and sends it with `player.load` and `player.next`. The engine joins on its own and reports `advanced`.
  - **Transport (ADR-221, ADR-225):** two element decks and up to two `BufferDeck`s. The element-to-buffer handoff is aligned by cross-correlation on a worklet tap. There are buffer-to-buffer joins, equal-power crossfades, a 0.3 s fallback crossfade (ADR-223), a memory cap and skip silence (ADR-224, reading 4.2's offsets). A pause, seek or new track during a fade ends it (ADR-227).
  - **Settings (ADR-226):** `playback.gapless` (`album` or `always`), `playback.skipSilence` and `playback.bufferCapMb`.
  - **Measured here:** 0-frame gaps in all six formats at both sample rates, offline and live. The handoff lands on the element's exact frame. Click → audio is 1–23 ms. Crossfade curve error is about 0.002.
  - **Review fixes:** an OS Play while a buffer played restarted the track over the next one; a cut join left the outgoing element playing; buffer restarts were inexact; it decoded while paused; and there was a race on `seq`. Each has a test that fails without the fix.
  - **Logged, not fixed (ADR-223):** a canceled decode still allocates its buffer before dropping it.
  - **Seek test (ADR-045, amended):** a single burst is never accepted, and the last target moves to 177.6 s so that two bursts fit. Recording waits for the element's clock. The bound isn't loosened.
  - **Verified:** 818 unit tests and the full E2E (92 passed, 3 skipped) after the rebase onto 4.2 and 5.2, including a test that fails if a crossfade applies the wrong track's gain. The `[local]` MPRIS test passes on a real BufferDeck.
  - **Not verified:** Windows (the seek fix, click → audio under 150 ms on CI, and the worklet tap's idle CPU).
- **4.2, analysis and normalization** (ADR-230–238). Built ahead of order with the maintainer's leave.
  - **Analyzer:** one ffmpeg run per track, at the lowest CPU priority, measures loudness (EBU R128 integrated), true peak, silence at the ends and waveform peaks. Main runs the managed ffmpeg and reads only its text output; there is no utility process yet (ADR-230). The magic-byte check runs before ffmpeg starts. Tags can't pose as ffmpeg's lines.
  - **Queue (ADR-233, ADR-234):** the playing track and Up Next go first, then the newest added. It has its own workers, not the scheduler: half the cores by default. It pauses on battery and picks up after a restart. Downloads join through the library's change event. Progress shows in Diagnostics.
  - **Normalization (ADR-236, ADR-238):** off, track, album or auto (the default). The target is −14 LUFS, peaks are held to −1 dBTP, and the boost is at most +12 dB. There's no settings page until 6.6.
  - **Engine (ADR-237, amended in 4.1):** each track's gain travels with it (`PlayItem.gainDb`, in `player.load` and each queued item) and sits on its own deck's gain stage, so a crossfade keeps each track at its own level. The playing track's gain is pinned at load and at each track change, so an analysis that lands mid-track never moves the volume; a normalization setting change ramps it.
  - **Database:** migration 0008 adds `analyzed_mtime`, `analysis_error` and a partial index for the backlog.
  - **Measured (`[local]`):** 20,000 tracks in 357 s (56 tracks/s, 4 workers, a track playing), while other work ran on the machine. CPU during the run, as first reported: main 3.4%, engine 0.2%, UI 0.2%; **those figures were 8× too low** (Electron's `percentCPUUsage` is a share of all 8 cores; `perf-browse` now converts). Re-measured 2026-12-19 after the Phase 4 fixes: **main 22.5% of one core at load 2–9 (17.0% at load 14–23), against a budget under 2%: fails.** About two thirds is forking main to start each ffmpeg; the fix is to start ffmpeg from a utility process (ADR-468, being built). Fixture tracks are a few seconds long; real 4-minute MP3s run at 1.3 tracks/s.
  - **Outside 4.2:** a library scan now counts only its own writes, because analysis writes broke the no-op-rescan E2E.
  - **Verified:** 768 unit tests after the rebase; E2E 61 passed before it.
  - **ffmpeg versions:** Ubuntu CI's ffmpeg 8.0.1 logs silencedetect as `[silencedetect @ …]` instead of 9.1's `[Parsed_silencedetect_1 @ …]`, so leading and trailing silence went unfound. The parser now takes both, and a test feeds it the older lines.
  - **Not verified:** Windows (idle priority; the symlink test is skipped there).
- **2.6, Find music** (ADR-140–144).
  - **The view:** Find music in the sidebar, Ctrl+Shift+F or `find.open`. It searches only when you press Search or Enter.
  - **Search:** one yt-dlp process runs a query hinted toward YouTube's art tracks plus the plain query. That costs two YouTube tokens and two Network Activity rows (ADR-140).
  - **Ranking (ADR-141):** art tracks come first and each video appears once. Versions the query didn't ask for (live, remix and so on, from matching.md §2's markers) rank lower and show "Other version". Cards also show Song or Video, and "In library".
  - **Cache:** searches are cached in `match_cache` for 30 days, shared with the importer (ADR-161, replacing ADR-142's session cache).
  - **Preview (ADR-143):** 15 seconds, from 0:30, played on the preview deck, which ducks the mix. It needs the download notice and a YouTube token. Main fetches only a video ID that a search in this session offered and that matches YouTube's ID pattern. It is downloaded by yt-dlp into `cache/previews`, which is emptied at launch, and served as `nusic-media://preview/<random token>`. The CSP is unchanged.
  - **Download** sends the link through 2.5's import sheet and the 2.3 queue.
  - **Verified:** 739 unit tests; E2E 69 passed before the rebase. I read screenshots of results in Nightshift and Paper.
  - **Five live queries** (yt-dlp 2026.12.12, about 1.4 s each):
    - "bohemian rhapsody": Queen twice, then covers.
    - "radiohead": eight Radiohead songs.
    - "kind of blue miles davis": the album's tracks.
    - "YOASOBI アイドル": アイドル and Idol first, then other YOASOBI songs; a live version eighth.
    - "daft punk get lucky live": only videos that day, official audio first, then live performances.
  - **Known limits:**
    - The variant markers are matching.md's list, so "Drumless Edition" isn't marked as another version.
    - A search waiting for rate tokens can't be canceled.
  - **Not verified:** yt-dlp search on Windows; whether a preview changes what the OS media controls show.
- **6.1, theme engine** (ADR-380–388). Built ahead of order with the maintainer's leave (ADR-388).
  - **Tokens:** new ones for states, focus, selection, depth (shadows, two translucency levels), weights, tracking and numerals. Layout tokens are left for 6.5 (ADR-383).
  - **Theme files:** versioned JSON checked by `ThemeFileSchema`, with `extends`, light and dark variants and assets. Colors are OKLCH only, and values come from an allowlist with no `url()`, escapes or declaration breaks. They are applied one property at a time through the CSSOM (ADR-382, security.md §7). Assets and `custom.css` are validated but not applied until 6.2 and 6.4.
  - **Color tools:** OKLCH math, a WCAG contrast checker and a palette generator from 1–3 seeds (Harmonize, Randomize), with no library.
  - **Built-in themes:** Nightshift, Paper, Terminal, Vapor, Oxide (AAA, tested) and Follow System, with an optional time-of-day switch. They live in `src/shared/theme/builtin/`, not `resources/themes/`.
  - **Contrast:** every built-in theme passes AA on its text pairs, including selected rows and menus. Nightshift's muted text was raised from L 0.62 to 0.685 to get there (ADR-384).
  - **Switching:** the `appearance.theme` setting, the `view.setTheme` command and a Theme submenu in the app menu switch the theme live, with no reload.
  - **Screenshots:** `npm run shot -- <view> --theme <id> --scheme light|dark`. I read Songs in Paper, Terminal, Vapor and Oxide: all render cleanly.
  - **Snapshot baselines aren't recorded yet:** run CI by hand with `snapshots=true`, then commit the uploaded PNGs to `tests/e2e/themes.spec.ts-snapshots/`. Until then the snapshot test skips. A partly recorded set fails.
  - **Not verified:** Windows; Follow System against a real OS dark-mode switch (only emulated).
- **Screenshot review (rule 5):** I read these at 1440×900: Albums, Songs, the playlist page with a track playing, album, folders, about, Download tools and Diagnostics.
  - art, placeholders, the virtualized tables, the sidebar playlists and the now-playing bar render correctly;
  - non-Latin titles render;
  - untagged tracks sort first under Artist (ADR-060, below).

## In progress (exact next step)

- On main (d51d99b, green on Ubuntu and Windows): everything through 7.4 and 5.7's auto-install. Next: `m7.5-motion` → `p4-review-fixes` → `m7.2-milkdrop` → `m7.4-webamp` → `m7.6-onboarding` → `perf-cpu` → `p567-fixes-visual` → `p567-fixes-security`; main fast-forwards to the newest green tip (3.6's own run failed at GitHub's checkout step).

## Next up

- After CI on the review fixes: the decisions and `[manual]` checks waiting on you. Every planned milestone is built and every phase review's findings are fixed.
- Phase 3 closes once the golden set is recorded and labeled (Blockers).
- Phase 1's open items are your decisions, not gates (rule 3).

## Awaiting maintainer (`[manual]` checks)

| Milestone     | Check                                                                                                                                                                                                                                                                                                                        | How to verify                                                                                                                                        |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0.1–0.5       | **gate** Packaged release builds launch on your Linux (Wayland) and Windows machines                                                                                                                                                                                                                                         | `npm run package`, then run the AppImage / NSIS installer                                                                                            |
| 0.5           | Confirm the `APP_ID` owner (decision #1)                                                                                                                                                                                                                                                                                     | Edit `APP_OWNER` in `src/shared/constants.ts` if `guy5116` is wrong                                                                                  |
| 0.6           | Windows media overlay (SMTC) shows title, artist and art (S1)                                                                                                                                                                                                                                                                | Procedure in `spikes/s1/README.md`                                                                                                                   |
| 0.6           | A physical media-key press on Hyprland controls playback (ADR-007)                                                                                                                                                                                                                                                           | Press play/pause and next on the keyboard                                                                                                            |
| 0.6           | On Windows, the permission spike shows labeled outputs, working `setSinkId` and no microphone access (ADR-011)                                                                                                                                                                                                               | `node_modules/.bin/electron spikes/s7/main.cjs`, see `spikes/s7/README.md`                                                                           |
| 2.1           | The first-run consent and install flow reads clearly                                                                                                                                                                                                                                                                         | Open Download tools, read each card, install yt-dlp                                                                                                  |
| 3.1           | Import your own Spotify account data export once, to confirm its field names (ADR-153)                                                                                                                                                                                                                                       | Request it from Spotify's privacy page, unzip it, then choose `Playlist1.json` in Import playlists                                                   |
| 4.1           | By ear: no gap on a real gapless album (a live album or a DJ mix), and crossfades sound even                                                                                                                                                                                                                                 | Play one with `playback.gapless`, then set a crossfade                                                                                               |
| 4.2           | Normalization by ear: a quiet and a loud track play at about the same level, with no clipping, in track and album mode                                                                                                                                                                                                       | Play two tracks of different loudness; switch the normalization setting                                                                              |
| 2.6           | `[local]` Are the five live queries' results sensible? (listed under 2.6 above)                                                                                                                                                                                                                                              | Search them in Find music                                                                                                                            |
| 3.7           | Import a real Spotify extended history, basic history and ListenBrainz export, to confirm their field names (ADR-451); `[local]` the Last.fm net test with your credentials; `[local]` time the Stats page with 500,000 imported plays (ADR-450)                                                                             | Stats › Imported listening history                                                                                                                   |
| 6.1–6.6       | **Record the theme snapshot baselines** (Blockers): Phase 6's snapshot criterion stays unproven until then                                                                                                                                                                                                                   | GitHub › Actions › CI › Run workflow with `snapshots`; commit the `theme-snapshots` artifact to `tests/e2e/themes.spec.ts-snapshots/`                |
| 4.2 (ADR-537) | Start Nusic in the tray (launch at login, or close-to-tray then restart), then open it from the tray: the window should appear at once, fully drawn                                                                                                                                                                          | Turn on Start minimized (and Tray icon) in Settings, quit and start Nusic, then open it from the tray                                                |
| 7.2           | Sign off on how Milkdrop looks behind its flash limiter (ADR-478); confirm sending the preset and cycle into the frame (ADR-477)                                                                                                                                                                                             | Set `visualizer.stage` to Milkdrop in Settings, play a song, press F11; `]` and `[` change the preset                                                |
| 7.4 Webamp    | Try two or three real classic skins in Stage view, one with animated cursors (ADR-498). Confirm that shuffle, repeat and EQ in the skin do nothing (ADR-494) and that no base skin ships (ADR-497)                                                                                                                           | Ctrl+K, run “Import a classic Winamp skin (.wsz)…” (`skin.import`) and pick a `.wsz`; set `appearance.skin` to Classic; play a song, press F11       |
| 7.6           | Sign off on onboarding, in a dark and a light theme, and on Rewind's cards (ADR-515). Do an Orca (Linux) or NVDA (Windows) pass through onboarding. Confirm ADR-510–519                                                                                                                                                      | Settings › Run setup again (`onboarding.open`); Rewind from the sidebar, then Export; switch light and dark from the app menu's Theme submenu        |
| 7.5           | Sign off on the motion: the album morph, Up Next slides, notices, skeletons, press effects, and how subtle the beat glow is in the bar and Stage. `[local]`: the 50k-row scroll budget and Stage at 1440p with the glow, on an idle machine. Confirm ADR-501, 504, 506                                                       | Open an album from Albums; add songs to Up Next; turn on `appearance.beatGlow`; play a song in the bar and in Stage (F11)                            |
| 5.7           | An NSIS update between two real releases on Windows; an AppImage update by Restart and by quit; confirm ADR-522 (SHA-512 instead of a signature while unsigned) and ADR-523 (the updater's exception in security.md §3)                                                                                                      |
| 5.7           | `[local]` The first release package contains `app-update.yml`, `latest.yml` and `latest-linux.yml`                                                                                                                                                                                                                           |
| 7.4           | Sign off on the skins: each in a dark and a light theme, in Stage (F11) and the bar (classic and large art), with and without a cover, with reduced motion (Ctrl+K, "skin"). Confirm ADR-490 and 491                                                                                                                         | Ctrl+K, type “skin”; switch themes from the app menu's Theme submenu; reduced motion from the OS                                                     |
| 7.3           | The waveform seek bar's look in the bar and Stage, with and without chapters; confirm ADR-482 (ffprobe's stdin), 484 (scrubbing snaps to 1 s), 485 (on by default) and 486 (its cost)                                                                                                                                        | `layout.waveform` is on by default; play a song with chapters and one without, in the bar and in Stage (F11)                                         |
| 7.2           | The look of each visualizer, in Stage and the now-playing bar; confirm they stay off by default and that reduced motion stands in for security.md's calm-visuals option (ADR-473)                                                                                                                                            | Set `visualizer.stage` and `visualizer.bar`; play a song; F11 for Stage                                                                              |
| 5.5           | Pair a phone and run party mode with a guest on your home network; on Windows, the firewall prompt when the remote turns on (ADR-355)                                                                                                                                                                                        |
| 3.6           | `[local]` With real sites: SoundCloud entry IDs match `track_sources`; `-I :50` stops YouTube paging early; a YouTube Music artist channel follows; Spotify Liked Songs re-reads on the Personal tier                                                                                                                        | Link or follow one of each, then Check now                                                                                                           |
| 6.6           | The look of the Settings page and its profile bar; `[local]` the tray's Profile submenu on a StatusNotifierItem host                                                                                                                                                                                                         | Open Settings; right-click the tray icon                                                                                                             |
| 7.1           | Stage view in dark and light themes, with and without a cover, with lyrics, idle, and with reduced motion                                                                                                                                                                                                                    | Play a song, press F11                                                                                                                               |
| 6.1           | The look of the built-in themes (Nightshift, Paper, Terminal, Vapor, Oxide, Follow System); Nightshift's muted text changed (ADR-384)                                                                                                                                                                                        | Pick each from the app menu's Theme submenu                                                                                                          |
| 2.4           | Tags written on Windows, in the packaged build: download one song, then check its tags and cover in another player (ADR-127, ADR-129)                                                                                                                                                                                        | Download from Import; open the file in Explorer's properties or another player                                                                       |
| 2.2           | A real YouTube download: a pasted link becomes a tagged, playable MP3 (ADR-108). Not run here: CI and `test:net` use a CC0 Internet Archive track and a metadata-only YouTube resolve                                                                                                                                        | Paste a link you may download; play the result                                                                                                       |
| 2.1           | `[local]` on Windows: the unpacked yt-dlp starts; record `--version` time; its tree stays unchanged after a run (ADR-098)                                                                                                                                                                                                    | Install from Download tools, then Verify in Diagnostics                                                                                              |
| 1.3           | Screen-reader pass over the Songs view with Orca (Linux) and NVDA (Windows) (ADR-010)                                                                                                                                                                                                                                        | Arrow through rows, sort a column, select with Shift                                                                                                 |
| 1.1           | Unplugging and reconnecting a library drive marks tracks missing, then restores them                                                                                                                                                                                                                                         | Add a folder on a USB drive, unplug it, plug it back                                                                                                 |
| 6.5           | `[manual]` 6.5: Mica and Acrylic on a frameless Windows 11 window; macOS vibrancy; see-through on a real compositor (Niri, Hyprland); installed fonts listed by `queryLocalFonts`; your sign-off on the look of the presets.                                                                                                 | Settings › Backdrop, on each OS and compositor                                                                                                       |
| 3.2           | **gate** Label the matcher's golden set: in each `tests/fixtures/golden/<playlist>.json`, set every item's `label` to the right video ID (or `"none"`) and `"labeledBy": "human"`, for 150+ items; then `npm run golden:eval` (ADR-166). Needs the recording first (Blockers)                                                |
| 3.5           | `[manual]` 3.5: import a real YouTube Music playlist and album; import a real Apple Music library export, from the Windows app too.                                                                                                                                                                                          |
| 3.5           | `[local]` 3.5: `npm run test:net` with `NUSIC_TEST_LISTENBRAINZ_TOKEN` and `NUSIC_TEST_LASTFM_KEY`, `_SECRET`, `_SESSION`, `_USER`.                                                                                                                                                                                          |
| 5.6           | `[manual]` 5.6: create the Discord app, put its ID in `DISCORD_APP_ID` (`src/shared/constants.ts`), and check a real profile.                                                                                                                                                                                                |
| 5.6           | `[manual]` 5.6: notifications stay silent under do-not-disturb on GNOME, KDE and Niri, and under Windows Focus Assist.                                                                                                                                                                                                       |
| 5.6           | `[manual]` 5.6: on Windows, toasts with art, Discord over its named pipe, and the now-playing file while an overlay holds it open.                                                                                                                                                                                           |
| 3.4           | `[manual]` 3.4: connect with your own Client ID, import a private playlist, then remove the token and connect again. Register `http://127.0.0.1:8000/callback` in Spotify's dashboard first (any loopback port works with PKCE).                                                                                             |
| 3.4           | `[local]` 3.4: `NUSIC_TEST_SPOTIFY_CLIENT_ID=… npm run test:net`.                                                                                                                                                                                                                                                            |
| 5.4           | `[manual]` 5.4: a portable library on a hibernated NTFS drive, on a Windows drive letter, and on a network share.                                                                                                                                                                                                            |
| 6.4           | `[manual]` 6.4: holding Shift from launch on Windows and macOS.                                                                                                                                                                                                                                                              | Hold Shift while launching Nusic; it should open in safe mode                                                                                        |
| 6.4           | `[local]` 6.4: restarting into and out of safe mode from the AppImage, pacman, NSIS and portable builds (E2E stands in for the relaunch).                                                                                                                                                                                    | From each package: Ctrl+K “Restart in safe mode”, then “Restart normally”                                                                            |
| 4.8           | `[manual]` 4.8: sign off on the Doctor's look.                                                                                                                                                                                                                                                                               |
| 4.8           | `[local]` 4.8: measure 4.2's analysis throughput at 20k tracks again (it now also measures clipping and the high band), and the checks' time at 50k tracks.                                                                                                                                                                  |
| 4.9           | `[manual]` 4.9: connect Last.fm and ListenBrainz for real and scrobble; run `npm run test:net` with the credentials in the environment; the no-keyring warning on Linux; sign off on the Stats and Scrobbling look.                                                                                                          |
| 6.3           | `[manual]` 6.3: sign off on how album-art color and a synced desktop palette look.                                                                                                                                                                                                                                           | Turn on Album-art color in Settings; play songs with different covers; set the Desktop palette file and change that palette (for example with pywal) |
| 5.3           | `[manual]` 5.3: the Windows installer adds and removes `nusic://` and a browser link opens Nusic; the same deep link from the pacman and deb packages; `--status` piped on Windows.                                                                                                                                          |
| 5.3           | `[local]` 5.3: the clipboard check on Wayland focus.                                                                                                                                                                                                                                                                         |
| 4.7           | `[local]` 4.7: tap-to-sync accuracy by feel (positions arrive every 200 ms and are smoothed).                                                                                                                                                                                                                                |
| 6.2           | `[manual]` 6.2: sign off on the theme editor's look.                                                                                                                                                                                                                                                                         | Settings › Appearance › Edit theme                                                                                                                   |
| 3.3           | `[manual]` 3.3: the keyboard flow and preview audio on Windows and on Wayland, and real YouTube thumbnails in the review screen.                                                                                                                                                                                             |
| 4.3           | `[manual]` 4.3: listen while switching devices to check the right EQ applies. On Windows, check that the picker names the devices and switching moves playback. `[local]` 4.3: on real devices, switch back and forth (including default → device) and unplug and replug while playing.                                      |
| 5.1           | `[manual]` 5.1: on your compositor and on Windows, check the tray, the mini player, launch at login and media keys. On Windows also check the thumbnail buttons, progress, jump list and login item. Check global keys on Wayland and Windows, and the launcher actions in installed packages. `[local]` 5.1: the niri rule. |
| 3.2           | `[local]` 3.2: record the golden set with the real yt-dlp (`npm run golden:record`). `[manual]` **3.2 gate:** label 150+ items.                                                                                                                                                                                              |
| 4.6           | `[manual]` 4.6: register an AcoustID key. `[local]` 4.6: auto-tag against real MusicBrainz.                                                                                                                                                                                                                                  |
| Audit (ADR-585) | On Windows, with close-to-tray on and a song playing, sign out; after signing back in, the listen shows in Stats and the queue and position come back                                                                                                                                                                        |
| Audit (ADR-594) | Unplug the output device in use while playing: playback moves to the system default                                                                                                                                                                                                                                          |
| Audit (ADR-583) | On a host that blocks user namespaces, the AppImage shows the sandbox error and exits; the deb/pacman package runs                                                                                                                                                                                                           |

## Blockers and questions

- **Theme snapshot baselines (Phase 6's `[auto]` snapshot criterion can't pass until they exist).** Linux CI is the reference renderer (ADR-387), so recording them needs a run you start: GitHub › Actions › CI › Run workflow, tick `snapshots`, run on the branch to record; download the `theme-snapshots` artifact; commit its PNGs to `tests/e2e/themes.spec.ts-snapshots/`. Do it after the visual review fixes land, since they add views to the test.
- **Milkdrop presets** (decision #15): no preset has clear terms, so none ship and Milkdrop is not offered (ADR-556). No longer a release blocker. The maintainer chose to keep it off until presets with clear licences turn up (2026-12-19); to add one, follow "Adding a preset later" in docs/milkdrop-presets.md.
- **Webamp's notices: fixed** (ADR-557). Webamp's copyright, the 41 packages and adapted code inside its bundle, and MilkDrop's BSD notice for butterchurn's FFT are in the third-party notices; butterchurn's one photograph with unclear rights is left out of the build (ADR-558).
- **CPU budget (decision #17, answered 2026-12-19: per-feature off switches for users, being built).** testing.md §8 says "< 2% of one core" for idle playback. Measured after ADR-535–537 (load average 0.7–4.2): every process is under 2%, but summed they are not. Idle playback, window shown: engine 1.5, UI 0.9, audio 0.3, main 0.2, GPU 0.2, **sum 3.1**; in the tray, sum 2.1. Analysis of the 20k fixture: main 0.86, analyzer 1.09, engine 1.46, UI 0.80. The safer (summed) reading is recorded as failing (ADR-537) until you choose.
- **Golden set (3.2, Phase 3's last open criteria):** `golden:record` needs your sample playlists (CSV, M3U or a Spotify export, 150+ songs in all), and records about 2.5 hours of YouTube searches at the default rate. Send them or say where they are, and I'll record the drafts for you to label.
- ADR-010 / testing.md §8, scrolling at 144 Hz. In the real Songs view at 50k rows, wheel, fling and slow scroll stay under 6.9 ms at the 99th percentile, with a few isolated 20–32 ms frames. Scrollbar jumps (median 9.4 ms) and 25-rows-per-frame sweeps (median 7.3 ms) miss. The budget is unchanged; relaxing it to a 99th-percentile target is your call.
- testing.md §8, memory (ADR-050, ADR-051): all processes, 20k tracks, playing.
  - Steady (60 s): 359 MB PSS. Settled (~10 s): 478–482 MB, against 450 MB.
  - The early excess is transient garbage from chokidar's first per-file walk, which V8 frees after about 30 s.
  - ADR-050 (applied) bundles drizzle-orm into main. That cut the empty library from about 450 to 338 MB settled.
  - Your call (ADR-051): read the budget at steady state, switch the watcher to per-directory watches (est. ~420 MB settled), or raise the budget. Mini player plus tasks window open adds about 75 MB, so ~500 MB is realistic for every window.
  - Bare Electron 45 with one window measures 223 MB.
- 1.3 choices to confirm:
  - **ADR-060:** untagged tracks sort first under Artist. Most players sort them last.
  - **ADR-066:** in a focused list, type-ahead takes letter keys before the global S, R and M bindings, until 5.2's keymap.
  - **ADR-063:** Up Next is its own virtualized grid rather than the Songs table.
- 1.6 choices to confirm:
  - **ADR-076:** undo keeps a whole copy of a playlist per edit. A 20,000-song playlist edited 500 times keeps about 175 MB. Options: cap the undo log by size, or store diffs.
  - Notices say "Ctrl+Z", which is wrong on macOS and after remapping. They should come from the keymap (5.2).
- 1.5 choices to confirm (ADR-074):
  - Chromium writes the MPRIS cover to `/tmp/.org.chromium.Chromium.*` (0600, deleted at quit). Its single-instance socket already lives in `/tmp` too. I suggest reading security.md §9 as covering Nusic's own writes. Pointing `TMPDIR` into userData risks the 108-byte socket-path limit for long userData paths.
  - After a paused session restore there is no MPRIS player until the first Play, so media keys can't start playback from a fresh launch.
  - Elapsed time always shows; the right-hand time switches between length and time left (ADR-072).
- Decision #4 (MP3 V0 default): VBR MP3 seeks are approximate (ADR-018). Opus or M4A seek exactly, if that matters to you.
- ADR-029: the whole yt-dlp tree (148 files) is verified against its manifest before the first spawn in each session. It takes about 285 ms on this machine (ADR-083, ADR-098).
- Phase 5–7 review fixes, choices to confirm: ADR-540 (backup restores are filtered like profile imports), ADR-541 (what safe mode turns off; the daily tool check still notifies), ADR-542 (never elevate: a per-user install that can't start fails and says so), ADR-545 (prompts drawn with no theme), ADR-548 (no `data:` and no outside references in a pack's SVG), ADR-551 (packs refuse `data:` images, animated images, and any `animation` or `keyframes`, even in comments), ADR-554 (Paper's Stage scrim is near-opaque, 94%).
- 5.5 choices to confirm: ADR-352 (pairing tokens in the URL fragment, hashed, kept in the secret store), ADR-355 (the remote is off at every launch; no public-network detection, a deviation from security.md §6), ADR-359 (the QR code is drawn by Nusic; the review fixes are making its dialog immune to theme CSS).
- 5.7 choices to confirm: ADR-370 (settings files by scope; app scope never imported), ADR-371 and 372 (what the backup archive holds; restore checks everything, asks natively and swaps at the next start), ADR-373 (no restore while a portable library is open), ADR-377 (the Privacy page; being widened to every network service), ADR-379 (5.7 built ahead of earlier milestones), ADR-521–526 (auto-update; 522 and 523 also in the 5.7 row above).
- 5.2 choices to confirm:
  - **ADR-322:** in a focused list, M, S and R jump to matching rows instead of mute, shuffle and repeat.
  - **Vim `d d`** can delete a sidebar playlist (after a confirm).
  - **ADR-327:** a generated Settings page until 6.6.
  - **ADR-329:** the lyrics key says lyrics are coming, until 4.7.
- 4.9 removal choices to confirm: removed songs come back per folder, not one by one (ADR-200); removing one song asks nothing, and neither action has a default key (ADR-201); "Don't download again" is pre-ticked for linked-playlist songs, with no page yet to undo an exclusion (ADR-202).
- 6.5 choices to confirm: safe mode resets the title bar too (ADR-420), the choices in ADR-421–426, built ahead of order (ADR-427).
- 3.5 choices to confirm: no Deezer response cache though services.md said "caching" (ADR-194); Deezer short links refused; connecting a scrobbling account no longer turns scrobbling on (ADR-197, reversing part of ADR-300).
- 5.6 choices to confirm: an empty Discord ID until you create the app (ADR-360), notifications through the OS service only (ADR-363), the `writeFileAtomic` change (ADR-365), built ahead of order (ADR-367).
- 3.4 choices to confirm: any 400 or 401 on refresh means connect again (ADR-184); no response cache yet, against services.md's "caching" (ADR-183); the Spotify card stands in for an onboarding step; connecting again drops the Liked Songs scope until it is allowed again.
- 5.4 choices to confirm: watch folders offer by default (ADR-340), a read-only library opens from a copy (ADR-344), what was left out (ADR-349).
- 6.4 choices to confirm: the settings safe mode turns off (ADR-412), Shift pressed rather than held (ADR-414), built ahead of order (ADR-417).
- 4.8 choices to confirm: the suspicious-bitrate bar, 256 or 320 kbps (ADR-292, 294); which copy of a duplicate is kept (ADR-297); undoing a trash brings back rows only (ADR-295); built ahead of order (ADR-299).
- 4.9 choices to confirm: ADR-301 (Last.fm checked against its live API, not its docs), ADR-302 (one batch may be resent once after a crash), ADR-306 (stats on main; superseded by ADR-465, now on the read-only worker).
- 6.3 choices to confirm: ADR-402 (album-art color off by default), ADR-404 (a TOML subset; a synced palette over Oxide holds only AA), ADR-406 (built ahead of order).
- 5.3 choices to confirm: the architecture.md origin-table edit above, ADR-336 (a stale clipboard link offered once per launch), ADR-334 (dropping songs adds their folder as watched), ADR-339 (built ahead of order).
- 4.4 choices to confirm: volume capped at 0.5 after an output device change and the break reminder off by default (ADR-253), WMA to Opus 160k (ADR-255), resume from a session file (ADR-254), how the A–B loop behaves (ADR-251), the 2 GB transcode cache (ADR-256), and speed and sleep as fixed lists.
- 4.7 choices to confirm: ADR-280 (lyrics live in the library database, not the app cache that phase-4 §4.7 and security.md §8 name), ADR-284 (`.lrc` default; now never, ADR-462, to confirm), ADR-283 (the panel's LRCLIB switch; onboarding asks it too since 7.6).
- 6.2 choices to confirm: ADR-391 (packs unpacked and image size fields read in main, not a utility process; images are still decoded only in sandboxed renderers), ADR-392 (the `themeEditor` key context), ADR-396 (built ahead of order).
- 3.3 choices to confirm: ADR-170 (S skips on the review screen instead of shuffling), ADR-171 (not-found songs from imports that didn't search YouTube are in the queue too), ADR-173 (rejecting means passing over the matcher's pick; skipping doesn't change channel trust).
- 4.3 choices to confirm: ADR-240 (EQ per device; balance and mono per profile), ADR-245 (preamp from the whole response, plus the ceiling), ADR-247 (capped restore volume on a device change left to 4.4; presets can't be renamed, and a delete can't be undone).
- 4.5 choices to confirm: ADR-262 (the five built-in smart playlists are created automatically; in a short window the sidebar's playlist list then scrolls), ADR-260 (stop then another song counts as a skip), ADR-263 (ratings stay out of file tags), and no absolute-date rules or History view yet.
- `[local]` 4.5 measurement: on 50,000 tracks each built-in takes 4–19 ms, but a text rule on artist and genre takes about 130 ms, run synchronously in main on every read. Caching or moving it off the main thread is the next step if it shows.
- 5.1 choices to confirm: ADR-313 (the autostart file is a write outside userData, which security.md's checklist forbids unless you chose the path; turning the setting on is read as that choice), ADR-312 (start minimized applies to every launch), ADR-316 (no GlobalShortcuts portal check).
- 3.2 choices to confirm: ADR-160 (YouTube search for imports off by default), ADR-162 (scoring where matching.md leaves room), ADR-165 (synthetic candidates for the 200-track test), ADR-166 (the golden set's format), ADR-168 (aliases deferred).
- 4.6 choices to confirm: ADR-271 (a track number alone keeps its total), ADR-272 (editor values from the library; the confirmation lists 10 files), ADR-273 (stale rows become ghosts), ADR-274 (lookups capped at 100 songs), ADR-275 (fpcalc, and the AcoustID key).
- 2.7 choices to confirm:
  - **ADR-147:** no cookies option. Should it come later, and in which milestone? security.md allows it off by default with a warning.
  - **ADR-145:** "Update yt-dlp" is offered for every site's errors, not only YouTube's.
  - **ADR-148:** the debug report is English and copy-only (no save to file).
- 3.1 choices to confirm:
  - **ADR-152:** the ±3 s length check applies only when both lengths are known.
  - **ADR-151:** import drafts live in memory and are lost on restart.
  - **ADR-153:** you unzip Spotify's export and pick the JSON file.
- 4.1 choices to confirm:
  - **ADR-226:** `playback.gapless` defaults to `album`; outside an album, a crossfade still wins.
  - **ADR-237:** in auto mode, toggling shuffle changes the next track's gain at once, but the playing track's only at the next track change.
- 4.2 choices to confirm:
  - **ADR-230:** no analyzer utility process. Main runs ffmpeg and reads its text; ffmpeg itself does the decoding.
  - **ADR-233:** analysis has its own worker pool instead of the scheduler.
  - **ADR-238:** normalization defaults to `auto`.
  - **ADR-236:** a hand-queued track gets its own album's gain under auto.
- 2.6 choices to confirm:
  - **ADR-140:** a search costs two requests. Downloading a result costs a search, a look-up and a resolve.
  - **ADR-143:** the preview joins after the mix, so the duck doesn't lower it.
- 6.1 choices to confirm:
  - **ADR-382:** theme files hold tokens only and live in `src/shared/theme/builtin/`.
  - **ADR-383:** layout tokens can't be themed until 6.5.
  - **ADR-384:** Nightshift's muted text is brighter, for AA (L 0.62 → 0.685).
  - **ADR-388:** 6.1 was built before 2.5–5.7.
- 2.5 choices to confirm:
  - **ADR-135:** SponsorBlock and MusicBrainz are switches in the import sheet, each with its disclosure; since 7.6 onboarding asks them too (ADR-512).
  - **ADR-139:** a download costs one more yt-dlp run after the look-up.
- 2.4 choices to confirm:
  - **ADR-127:** the tagger may write inside library roots before 4.6's safeguards (preview, undo) exist. Today only downloads call it, in staging. A tagger crash fails that write; the job is not requeued (architecture.md §10 says requeue). A new cover replaces every picture in the file.
  - **ADR-129:** the `.wasm` stays inside app.asar.
  - **ADR-125:** MusicBrainz, Cover Art Archive and chapters move from 2.4 to 2.5.
- 2.3 choices to confirm:
  - **ADR-111, throughput:** each song costs two requests, resolve and download. The default 240 an hour therefore allows about 110 songs an hour per site. §2.3's own example ("about 50 minutes for 200 tracks") assumes one request a song. Nusic takes the stricter reading; raising the default (the setting allows up to 300) is your call.
  - **ADR-114:** a job interrupted while filing or indexing fails instead of restarting.
- 2.2 choices to confirm:
  - **ADR-104:** the legal notice shows at the first download, or in onboarding if that comes first (ADR-513).
  - **ADR-105:** sites other than the five named are refused until 2.5.
  - **ADR-107:** a link from outside the app is confirmed in a native dialog.
- 2.1 choices to confirm:
  - **ADR-091:** tool archives are unpacked in main. The bytes must match the publisher's checksum and are the program Nusic then runs, so a utility process would add no protection.
  - **ADR-093:** consent is a native dialog asked whenever a tool is missing. The first-run page opens from 2.5's import flow.
  - **ADR-096:** macOS has no usable ffmpeg, because Homebrew's install is user-owned and the ownership rule refuses it.
  - **ADR-097:** checksums only. Signature checks would need an OpenPGP library (your approval).
- ADR-018: on MP3 libraries without Xing headers, `duration: true` counts every frame (about 8 ms per 4.5 MB), which may miss the ≥ 300 files/s pass-1 budget. The perf runs will measure it.
- ADR-019: dev builds add a fixed style nonce to the CSP so Vite can inject styles. Please confirm this dev-only exception is acceptable.
- ADR-037: with `~/Music` watched, "Create the Nusic folder" is refused, because the default managed folder `~/Music/Nusic` would overlap a watched root. Should a managed folder be allowed inside a watched one?
- ADR-033: files that fail to import are listed only for audio extensions. Is that the scope you want?
- testing.md §8: click → audio is now measured to the first rendered frame, with `outputLatency` recorded separately. PipeWire reports 230–260 ms of device latency, so the old 150 ms end-to-end budget couldn't be met (S2, ADR-008).
- The spec repo layout lived in `nusic-spec/`; it now sits at the repository root as architecture.md §12 describes.

## Known issues

- **Local E2E on a tiling compositor:** Hyprland tiles Playwright's window (to 780×540 here), so layout-sensitive E2E tests fail locally on main too (playlists sidebar drag, waveform hover, a few others). CI runs under xvfb and is unaffected. Run local E2E with the window floating or under `xvfb-run`.
- **AppImage on hosts that block user namespaces** (Ubuntu 23.10+, hardened kernels): Nusic now refuses to start without the sandbox (ADR-583); those users need the deb/pacman package or an AppArmor profile (platform-notes.md).
- **Audit follow-ups:** `channels` on PlayItem from `tracks.channels`, so a 5.1 file over the decode cap is refused before decoding rather than after (ADR-590); error boundaries for the sidebar, bar, panels and mini player (ADR-592); a portable root path is only checked to be absolute (ADR-570).
- **Pack CSS can still change with fast app state** (ADR-551): a pack's `custom.css` may not animate, but it can style elements whose state changes quickly (the current lyric word, say). A strobe that way needs app state flipping faster than 3 Hz; none is known.
- **Ubuntu packaged CI, once:** `app.close()` hung for 30 s after downloads.spec "several pasted links become cards, then downloads" (3.3's run). Next occurrence: compare the processes still running.
- The database restore path does not yet trigger a rescan to reconcile.
- 1.2: a corrupt embedded cover still wins over a good folder image (F6).
- Up Next: after a keyboard reorder, a click within about 150 ms leaves focus on the dropped row.

## Measurements

- Milkdrop (7.2, ADR-530, re-measured in one core's terms, 1440p, 240 Hz, load 1.1–1.5): Stage holds 238 fps; the frame draws at its 144 cap. Milkdrop: frame process ≈ 47%, GPU ≈ 23%, UI 11%, main 6%. Bars: UI ≈ 13%, GPU ≈ 13%. A lower `visualizer.maxFps` would cut Milkdrop's cost (your call).
- Skins (7.4, re-measured in ADR-539, 240 Hz, UI / GPU % of one core, load 3.4–4.2): cover 3.8 / 0.7 in the bar and 7.8 / 14.6 in Stage; vinyl 9.2 / 14.1 and 13.1 / 22.8; cassette 10.1 / 15.2 and 12.4 / 22.4; paused, about 0. A turning skin costs roughly 25% of one core at 240 Hz.
- Stage and visualizers (ADR-539): every visualizer holds 238 fps at 1440p (ADR-476's `[local]` criterion holds); in Stage, UI 13–20% and GPU 13–19% with a visualizer, 9.6 / 2.5 with none. Stage open with fast lyrics: UI 28%, GPU 19%.
- Idle playback and analysis (ADR-537, 469): see decision #17 above.
- Waveform seek bar (ADR-539): no measurable cost.
- Waveform seek bar (7.3, ADR-486): perf-browse medians of main-thread `busy`, off → on: bar 41.1 → 42.9 ms/s, Stage 41.6 → 41.8 ms/s, on a loaded machine. A separate Chromium trace (5 s each) showed about 1 ms/s more. `[local]`: re-run `perf-browse waveform` on an idle machine.
- Visualizers at 1440p (7.2, ADR-476, `[local]`): 238 fps median on the 240 Hz display with every visualizer, each drawing 144 a second; 99th-percentile work ≤ 2.7 ms.
- Performance budgets (docs/spec/testing.md §8):
  - Scan pass 1, 2,000 tracks: 0.65 s, or 0.94 s with the cover pass (budget 10 s).
  - 20,000 tracks: 3.9 s; unchanged rescan 0.42 s.
- Seek error by format (ADR-018, measured on the seek set):
  - WAV/FLAC/M4A/Opus ≤ 0.2 ms;
  - CBR MP3 +23/−1 ms;
  - VBR MP3 with Xing up to +1,368 ms;
  - Vorbis up to +491 ms;
  - MP3 without Xing −43 s to +16 s, before the library duration fix.
- 1.3 (`scripts/perf-browse.ts`, this machine):
  - search at 50k tracks 1.1–19 ms per query set, slowest single query 9.6 ms (budget 16 ms);
  - cold start at 20k tracks, median 1,049 ms (budget 1.5 s);
  - keypress to paint at most 7.6 ms;
  - memory at 20k: 359 MB steady, 478–482 MB settled (budget 450 MB; ADR-051). Empty library: 321–334 MB steady, 338 MB settled.
- S6, Songs table at 50k rows: first paint 0.06 s; sort 31–66 ms; input 2–22 ms; memory at 20k tracks 307 MB (budget 450 MB).
- Matcher golden set: precision …, coverage …
