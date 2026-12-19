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

## ADR-007 — OS media controls

**Context.** Phase 1.5 needs OS media controls: metadata, artwork, play/pause/next/previous, seek and position, over Linux MPRIS and Windows SMTC. They must keep working while audio comes from an `AudioBufferSourceNode` (gapless, ADR-008). The options were Chromium's MediaSession integration, or Nusic's own MPRIS service over D-Bus in main. Spike S1 (`spikes/s1/`) ran a standalone harness that mirrors the engine window: hidden, sandboxed, the engine CSP, `app.setName('Nusic')`. It used Electron 45.7.0 / Chromium 156 on Hyprland, drove the session bus with `busctl`, and covered eight playback scenarios. On this machine the media keys go through the Noctalia shell, which is an MPRIS client, so a D-Bus call is the media-key path. Evidence:
- **Works hidden** (same as shown). Bus name `org.mpris.MediaPlayer2.chromium.instance<pid>`, `Identity` `Nusic`. Title, artist, album, `mpris:length`, `Position` (from `setPositionState`), `PlaybackStatus` and every `Can*` property are correct.
- **D-Bus calls reach the page:**
  - `Play`, `Pause`, `PlayPause`, `Stop`, `Next` and `Previous` → the matching action handler.
  - `SetPosition` → `seekto {seekTime}`.
  - `Seek(±offset)` → `seekforward`/`seekbackward` **without** `seekOffset`.
- **Artwork** shows only for a `data:` URL. Chromium writes it to a temp file for `mpris:artUrl` and removes it on exit. `blob:` and `nusic-media://` URLs are dropped, and the protocol handler is never asked.
- **Not exposed:**
  - `Shuffle` and `LoopStatus` are absent.
  - `Volume` is a constant 1.0 and `Rate` is fixed at 1. `Set` on any of them returns no error and does nothing.
  - `DesktopEntry` is absent, even with `app.setDesktopName`.
  - Introspection returns an empty node. `Get`/`GetAll`/`Set` still work.
- **Buffer-only playback** registers while audible. After a pause, though, the session falls to `Stopped` with empty metadata, and every later call (Play included) reaches nothing. A `muted` `<audio>` element doesn't help. A **silent `<audio>` element**, unmuted, looping digital silence and played/paused with the transport, keeps the session `Paused` and fully controllable. It held for 120 s, and it works even when routed into the Web Audio graph, so it opens no second OS stream. With nothing playing there is no MPRIS player at all.
- `--disable-features=MediaSessionService` **or** `HardwareMediaKeyHandling` removes Chromium's MPRIS player entirely.
- An own service would need a new D-Bus dependency (npm registry, 2026-12-15): `dbus-next` 0.10.2 with no release since 2022 (fork `@particle/dbus-next` 0.11.x), `dbus-native`, or `mpris-service` 2.1.2 (wraps `dbus-next`, 2022). Windows would still need MediaSession for SMTC, so that would mean two code paths.

**Decision.** Use Chromium's MediaSession integration on every platform. Nusic does not run its own MPRIS service, and no D-Bus dependency is added.
- **Metadata.** The engine owns `navigator.mediaSession`. It sets `metadata` (title, artists joined for display, album, and artwork as a `data:` URL of the cached cover thumbnail) before playback starts and on every track change. It keeps `playbackState` and `setPositionState` current on play, pause, seek and track change.
- **Handlers.** The engine registers `play`, `pause`, `stop`, `previoustrack`, `nexttrack`, `seekto`, `seekforward` and `seekbackward`. Each handler only reports the action to main. Main maps it to a command and dispatches it with origin `mpris` on Linux and `smtc` on Windows and macOS. The engine never names an origin. `seekforward`/`seekbackward` arrive without an offset and use the Seek −/+ keybinding step (5 s, keybindings.md).
- **Session anchor.** The engine keeps one *session anchor*: an `<audio>` element looping a short silent WAV from a `blob:` URL, never `muted`, and routed into the graph through `createMediaElementSource`. The anchor plays whenever the transport is playing and pauses when it pauses, whichever deck makes the sound.
- **Flags.** Nusic never disables `MediaSessionService` or `HardwareMediaKeyHandling`.

**Consequences.**
- **Commands.** Over MPRIS, shells and `playerctl` get transport, seek, metadata and art, but not shuffle, repeat or volume. Those stay in Nusic's own UI, keybindings and CLI (5.3). The `mpris`/`smtc` origin allowlist shrinks to what can arrive.
- **Bus name.** The name is the generic `chromium.instance<pid>`, so `playerctl -p chromium` may also hit a Chromium browser. The CLI is the documented way to script Nusic specifically.
- **Anchor cost.** The anchor costs one idle media element and no OS stream.
- **Artwork.** Artwork bytes are Nusic's own cover thumbnails. Chromium decodes them in the sandboxed engine renderer, so main never decodes untrusted image bytes. A small thumbnail (≤ 512 px) keeps the `data:` URL cheap.
- **Startup.** Until metadata is first set, shells show the engine page `<title>`. The real 0.2 build shows `engine`, so the engine page title becomes `APP_NAME`.
- **Flags.** Phase 5 must not disable `HardwareMediaKeyHandling` to make `globalShortcut` media keys work, because doing so also removes MPRIS and SMTC.
- **Revisit.** Revisit with an own MPRIS service (and disable Chromium's with `--disable-features=MediaSessionService`) only if MPRIS shuffle, loop or volume, or a stable bus name, become a real user need.
- `[manual]` Windows SMTC was not testable here. The maintainer runs the procedure in `spikes/s1/README.md`: does the overlay show title, artist and art; do overlay buttons and hardware media keys reach the handlers; does the anchor hold through a pause; does the packaged build show "Nusic" with its icon (AUMID).
- `[manual]` A physical media-key press on the maintainer's Hyprland setup (`HOLD` mode of the harness).

Evidence: spikes/s1/README.md.

## ADR-008 — Gapless strategy

**Context.** A gapless boundary needs both tracks on BufferDecks scheduled on the audio clock (architecture.md §7). The question was how the first track of a run gets onto a BufferDeck without a slow start, and whether Nusic must trim encoder delay and padding itself.

Spike S2 measured three approaches on Electron 45.7.0 (Chrome 156) on Linux, using PipeWire's Pulse server at 48 kHz, under the engine's CSP:
- (a) start on the element, then hand off to a decoded buffer
- (b) decode the whole file first
- (c) WebCodecs `AudioDecoder` plus a streaming AudioWorklet

The joins were measured on rendered and captured samples, by fitting the phase of a 441 Hz sine split at sample 132300 on both sides of the seam (`spikes/s2/README.md`). Findings:
- **Chromium already trims.** `decodeAudioData` trims priming and padding from MP3 (Xing/Info + LAME tag, VBR and CBR), AAC in MP4 (edit list), Ogg Vorbis and Opus (pre-skip). Every file decoded to exactly 132300 frames, with the signal at frame 0, in 44.1 kHz and 48 kHz contexts. FLAC and WAV are exact too.
- **Without metadata nothing is trimmed, by anyone.** An MP3 with no Xing/LAME tag decodes with lead 1105 and trail 227 (a 30.2 ms gap). An M4A with no edit list decodes with lead 1024 (23.2 ms). WebCodecs `AudioDecoder` never trims: lead 1105 and trail 227 even with a LAME tag present.
- **(b) is gapless but slow to start.** Buffer to buffer with `next.start(prevStart + prev.duration)` gave **0 samples** gap for all seven metadata-bearing formats, at both rates, offline and live, with no click. Resampling each file separately leaves no seam. But a click must wait for the whole file to decode: 0.695–1.111 s per 5-minute track (270–430× realtime), so 1.0–1.6 s until audible. That fails the ≤ 700 ms target and grows with track length.
- **(a) starts fast but needs alignment.** The element starts within one render burst. Its clock does not map onto the audio clock:
  - With `el.currentTime`, a mid-track handoff was 0.9–3.3 ms off.
  - Scheduling the next buffer at the element's predicted end overlapped by 2.0 ms and clicked.
  - Locating the element by cross-correlating 2048 frames of its output (worklet tap) against the decoded buffer gave a **0-frame** handoff in 3/3 runs, at correlation 1.000. The element path and the `decodeAudioData` path produce identical samples.
- **(c) works but costs a lot.** It runs under the CSP (worklet from `'self'`; a `blob:` worklet is blocked) and starts as fast as the element. It joins at 0 samples only after Nusic trims from the LAME tag itself. It would also need Nusic's own demuxers for MP4, Ogg and FLAC, an in-worklet resampler, seeking per format, and PCM transfer without `SharedArrayBuffer`.

**Decision.**
1. **Element first, decode behind.** A play command always starts the track on the MediaElementDeck. When the track starts a gapless run and fits the cap, the engine decodes the current track and then the next one in the background with `decodeAudioData`. A run is the next queue item being the following track of the same album.
2. **Aligned handoff.** Once the current track's buffer is ready, the engine hands off from element to BufferDeck mid-track:
   - Capture 2048 frames of the element deck's output through an AudioWorklet tap that reports `currentFrame`.
   - Find the matching offset in the decoded buffer by normalized cross-correlation, within ±20 ms of the `el.currentTime` estimate.
   - Start the BufferDeck at a scheduled time T at that offset, and ramp the element out and the buffer in over 10 ms at T.
   - If the peak correlation is below 0.9 (silence, or a seek during capture), retry on a later window.
   - If no handoff succeeds by 2 s before the end, the boundary uses the crossfade fallback.
3. **Buffer to buffer after that.** Every boundary from then on is buffer to buffer, `next.start(prevStart + prev.duration)`.
4. **Nusic does not trim encoder delay or padding.** `decodeAudioData` does. Files without the metadata play with their codec priming, and Nusic does not guess.
5. **Memory.** The engine holds at most two decoded tracks, the current one and the next.
   - Before decoding, it budgets each track as `duration × ctx.sampleRate × channels × 4` bytes. That is 23.0 MB per stereo minute at 48 kHz and 21.2 MB at 44.1 kHz; the file's own rate does not matter, because decoding resamples to the context rate.
   - The cap stays **300 MB** (a setting): about 13 minutes of 48 kHz stereo, so two tracks of up to ~6.5 min each.
   - When current + next exceed the cap, there is no handoff, and the boundary falls back to a short crossfade.
   - A buffer is released when its track ends.
6. **WebCodecs + AudioWorklet streaming is not adopted.** It stays a Phase 8 Lab item; its only win is constant memory for very long tracks.

**Consequences.**
- **Fast start.** Click → audio at the start of a gapless run equals the element deck's: no decode on the click path, render-domain ≤ one render burst.
- **Every boundary after the first is sample-exact**, at 0 measured samples.
- **The engine needs an AudioWorklet tap with frame timestamps** on the element deck's output. An AnalyserNode cannot tell which frames it holds. The worklet module ships as a bundled file served from `nusic-app://`, because the engine CSP blocks `blob:` worklets. The correlation is about 4 M multiply-adds (2048 × ±20 ms at 48 kHz) on the engine's main thread, once per run.
- **Repetitive content.** On strictly periodic material, the correlation may lock one period off. That is inaudible, because the content is identical, and moves the position by under 20 ms.
- **Download metadata matters.** Gapless depends on the files' gapless metadata, so the download pipeline must keep it: ffmpeg's default Xing/LAME header for MP3, and edit lists for M4A. An MP3 without a LAME/Xing header, or an M4A without an edit list, plays with a 23–30 ms gap. Library Doctor may later flag such files (not specified here).
- **Unverified:** M4A files carrying only `iTunSMPB` and no edit list, and Windows. FFmpeg's demuxer is the same on every platform, so Windows trimming should match, but its output latency will differ.
- **Device latency dominates "audible" start time on Linux.** PipeWire's Pulse server reports 230–260 ms output latency for the `playback`, `balanced` and `interactive` hints, and 350 ms for a numeric hint of 0.05 (`interactive` saves about 40 ms over `playback`). No approach can beat that floor, so click → audio budgets are measured to the first frame rendered by the graph, with `outputLatency` recorded separately (testing.md §8).
- **Seeking.** A seek on a BufferDeck restarts the source at the new offset. A seek on the element before the handoff simply delays the handoff. Speed ≠ 1× still forces the element and disables gapless.
- **Amended by ADR-018 (2026-12-15).** The ±20 ms window holds only for Exact-class tracks (WAV, FLAC, M4A, Opus) and for any track before its first seek. After a seek, `el.currentTime` can be off from the audio by up to 26 ms (CBR MP3), 0.5 s (Ogg Vorbis), about 1% of the duration (VBR MP3 with a Xing header; +1.37 s measured on one fixture, and more on files with quiet passages) or tens of seconds (MP3 without a Xing/VBRI header). After a seek on a Frame or Approximate track, the search window is widened by the class bound. After a seek on an Unbounded track, the handoff is skipped for that track and its boundary uses the crossfade fallback. Capture does not start right at a seek, because the first MP3 frame after one decodes to silence. A wider window costs proportionally more: about 0.6 G multiply-adds for ±3 s at 48 kHz, against 4 M for ±20 ms.

Evidence: spikes/s2/README.md. `spikes/s2/page/analysis.mjs` is the seam-measurement method for the 4.1 tests.

## ADR-009 — Tag writer

**Context.** Nusic writes tags after a download (phase-2 §2.4) and in the metadata editor (phase-4 §4.6), on MP3, M4A, Opus, Ogg Vorbis and FLAC. A write must keep the cover and every frame Nusic doesn't understand, leave the audio untouched, and be atomic. Because writing means parsing untrusted bytes, it can't run in main (security.md §1 #4). Spike S5 (`spikes/s5/`; method and full tables in its README) tested `taglib-wasm` 2.7.2 (TagLib 2.3.2 compiled to WebAssembly) and `node-taglib-sharp` 6.0.3 (a TypeScript port of TagLib#). Each was run on Node 26 and on Electron 45's Node 24.23, and results were read back with music-metadata 13.6 and ffprobe. Findings:
- **Both candidates** wrote the title, two artists, album, album artist, track 3/12, disc 1/2, year, two genres, `NUSIC_SOURCE`, and a byte-identical front cover (a 463 KB JPEG and a PNG). Both kept data that ffmpeg, metaflac and byte splices had planted earlier: TXXX, PRIV, an experimental `XNUS` ID3 frame, an iTunes freeform atom, a FLAC APPLICATION block and a custom Vorbis comment. Audio packets and decoded PCM stayed bit-identical (ffmpeg MD5), and every file decoded cleanly. That includes M4A with `moov` before `mdat`, fragmented M4A, and an ID3v2.3 input. Results were the same under Electron.
- **node-taglib-sharp** has these problems:
  - It joins MP4 multi-values into one `"A; B"` string, even though its own docs say otherwise.
  - When forced from ID3v2.4 to v2.3 it drops the year: TDRC is not converted.
  - It takes 20.4–62.1 ms per small file, where taglib-wasm takes 4–11 ms (atomic write included).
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

**Decision.** Approved by the maintainer on 2026-12-16 and pinned at 2.7.2, the version spike S5 tested: `taglib-wasm` implements `TagWriter`. One-line justification: *the only maintained JavaScript tag writer that round-trips all five formats, unknown frames included, with no native build.*
- **Process.** It runs in a `tagger` utility process, never in main. The process starts on demand and closes after 60 s idle; init costs about 45 ms. Main resolves each track's path, then sends the path and the new values. The tagger returns the new size and mtime.
- **Atomic write.**
  1. Resolve symlinks.
  2. Re-assert that the real path is inside a registered library root (or, for a download, its job's staging directory); refuse otherwise (security.md §1, threat 3).
  3. Refuse a file the user can't write.
  4. Copy the file to `.nusic-tmp-<uuid>-<name>` in the same folder with `COPYFILE_FICLONE`: a reflink on btrfs, XFS or APFS, a plain copy elsewhere. The file mode is kept.
  5. Edit the copy in place through taglib-wasm's path (WASI) mode.
  6. fsync the copy, rename it over the original, then fsync the folder (POSIX).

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

## ADR-010 — Large-list component

**Context.** The Songs view (phase 1.3) needs a 50,000-row table with sortable, resizable, reorderable and hideable columns. It also needs Shift and Ctrl multi-select, dragging tracks to the queue or a playlist, and grid semantics that screen readers can use. testing.md §8 sets two budgets:
- no dropped frames while scrolling a 50,000-row list, at 60 Hz and at 144 Hz;
- under 450 MB for all processes with a 20,000-track library.

The placeholder preferred React Aria Components (RAC) `Table` + `Virtualizer` (ADR-016), with `@tanstack/react-virtual` as the fallback.

Spike S6 (`spikes/s6/`) built the table both ways and measured each one in Electron.
- **Software:** Electron 45.7.0 (Chromium 156), React 19.3.1, RAC 1.23.0, `@tanstack/react-virtual` 3.15.0.
- **Machine:** i7-9700K, Hyprland, a 240 Hz display.
- **Frame work:** time from a frame's rAF callback until after it paints. A frame misses 144 Hz above 6.9 ms and 60 Hz above 16.7 ms.

Evidence at 50,000 rows and 5 columns unless noted (RAC → fallback):
- **Startup:** first paint 1.25 s → 0.06 s; JS heap 343 MB → 15 MB.
- **Memory, 20,000 rows, all processes:** 446 MB (655 MB with 10 columns) → 307 MB, against 287 MB for an empty window.
  - RAC builds a hidden React fiber, a fake DOM node and a collection node for every row and every cell before the first paint.
  - After the scroll tests, RAC's renderer process alone (PSS) reached 2.1 GB; all processes for the fallback came to 0.46 GB.
- **Scrolling:** RAC fails the budget. The fallback misses 144 Hz, and misses 60 Hz in a few fling, sweep and scrollbar-drag frames:
  - Slow scroll (16 px a frame): p95 20.9 ms with 520 of 1,500 frames over 16.7 ms → p95 6.8 ms with none over 16.7 ms.
  - The cause on the RAC side: `TableLayout` walks every row each time a new strip appears, from the top of the list. A windowing subclass brought RAC down to p95 8.3 ms. A sweep of 25 rows a frame still ran at p50 20 ms (fallback: 11 ms).
  - Two rules brought the fallback further: column tracks in px instead of `fr`/`minmax`, and no React Aria hook per row. With both, slow scroll is p99 5.9 ms with none over 16.7 ms, and four flings are p95 6.3–7.8 ms with 1 frame over 16.7 ms in 2,153.
- **Sort, columns and resize:**
  - Sort: 4.5–12 s → 31–66 ms.
  - Hiding or reordering columns: 1.3 s → 12 ms.
  - Frames during a column-resize drag: up to 575 ms → at most 14.6 ms.
- **Input latency:** a click or key takes 60–150 ms → 2–22 ms (input to paint).
  - RAC walks the whole collection on many interactions.
  - With drag-and-drop enabled, RAC's Ctrl+A is O(n²): 45 s at 2,000 rows, and a freeze at 50,000. The workaround is to store the selection as a `Set` of keys, never `'all'`.
- **What both got right:**
  - Selection counts held across virtualized rows: Shift-click 30,000, Ctrl+Shift+End 49,901, Ctrl+A 50,000.
  - Both exposed the same grid semantics: `grid` with `aria-rowcount=50001` and `aria-multiselectable`; a contiguous `aria-rowindex` on every row; `aria-selected`; a `rowheader` cell; `aria-sort`.
- **Drag-and-drop:** the drop of a 50,000-track selection reached the drop target in both. One item per track is 1.4 MB, and the drag took 12.9 s under Playwright. One item holding a JSON array of ids is 289 kB, built in 0.8 ms, and took 0.9 s.

**Decision.**
- **Large lists:** every list that can exceed 200 rows uses `@tanstack/react-virtual` for windowing, inside one shared Nusic component (`VirtualTable`).
  - This covers Songs, album, playlist and folder track lists, the queue and search results.
  - `VirtualTable` implements the ARIA grid pattern, the selection model and keyboard navigation itself.
  - Art grids virtualize rows of tiles with the same library.
  - RAC collection components (`Table`, `GridList`, `ListBox`, `Tree`) are used only for collections that stay small, about 1,000 items at most. Their cost grows linearly with the item count even when virtualized.
- **Everything else stays React Aria:** controls, menus, dialogs, focus rings, and drop targets (`DropZone`, `useDrop`).
- **Drag sources in a large list** are plain HTML5 drags on the rows. They are delegated: one `dragstart` handler on the row group, not a React Aria hook per row.
  - The payload is one item: `application/x-nusic-track-ids` (a JSON array of ids) plus a `text/plain` summary.
  - React Aria's `DropZone` reads it as one text item with those two types, the same types RAC's `useDrag` writes for a single item (it adds only its own JSON copy).
- **Row height** is fixed per list, taken from a token.
- **Keyboard and screen-reader route for drags:** every drag action is also a command (Add to queue, Play next, Add to playlist…), reachable from the context menu and the palette.
- **Dependency:** approved by the maintainer on 2026-12-16: `@tanstack/react-virtual`, pinned to an exact version (MIT; its only dependency is `@tanstack/virtual-core`). One-line justification: *React Aria's `Virtualizer` misses the scroll, memory and latency budgets at 50,000 rows; this is the headless windowing library phase 0 named as the fallback, and it adds no UI or styles.*

**Consequences.**
- **Nusic now owns large-list behavior:** grid semantics, the selection model, roving focus and keys for those lists. Each needs tests:
  - unit tests for selection ranges and anchors;
  - E2E checks for the ARIA attributes and keys;
  - a `[manual]` screen-reader pass with Orca on Linux and NVDA on Windows over the Songs view.
- **Phase 1.3 must still build** what the spike's fallback skipped (README, "Fallback gaps"):
  - focusable, keyboard-sortable column headers;
  - a keyboard path for column resize;
  - focus and anchor kept as track ids, not row indexes, so they survive a sort;
  - Ctrl+Space toggle and type-ahead;
  - context menus;
  - the sort state in the grid's `aria-describedby` (as React Aria does).
- **The fallback does not meet the strict budget**, even with both rules applied:
  - Over 16.7 ms (60 Hz): 1 of 2,153 fling frames, 8 of 2,000 frames of the 25-rows-a-frame sweep, and 3 of 299 scrollbar-drag frames. Slow scroll and wheel had none.
  - Over 6.9 ms (144 Hz): 0.5% of slow-scroll, 1.5% of wheel, 6% of fling and 68% of sweep frames, and **every** scrollbar-drag frame (299 of 299; p50 10.6 ms), because each one renders all-new rows.
  - Scrollbar drags count against the budget like every other mode (testing.md §8).
  - Without the rules, the as-built fallback had 28% of fling frames over 6.9 ms.
  - Cost scales with the cells rendered: 10 columns is about 1.2–1.35× the frame work of 5. 1.3 applies the rules in the spec changes below and measures the real Songs view against §8.
  - If the strict 144 Hz reading still fails after that, relaxing it to a p99 target is the maintainer's call. This ADR does not relax it.
- **Anyone using RAC collections elsewhere** must follow four rules found in the spike:
  - Never let the selection become `'all'` while drag-and-drop is on.
  - Memoize the collection's children.
  - A `Table` drag needs a `<Button slot="drag">` in a cell for keyboard drags.
  - End and Shift+End move within a row; Ctrl+Shift+End goes to the last row.
- **One more runtime dependency.** The core is 74 kB unminified (16 kB gzipped).

Evidence: spikes/s6/README.md.

## ADR-011 — Permission allowlist

**Context.** security.md §2 denies every permission by default and leaves the per-window allowlist to spike S7. The engine must list output devices with labels and call `setSinkId` for the output picker (phase 4.3). The UI must list installed fonts for the font picker (phase 6). The placeholder in `src/main/security/guards.ts` allowed the engine `media` + `speaker-selection` checks and a `speaker-selection` request, and allowed the UI `local-fonts` as both a check and a request. Spike S7 (`spikes/s7/`; Electron 45.7.0 / Chromium 156; Hyprland, PipeWire; 2 real outputs, 2 microphones) logged every permission event under different allowlists. Evidence:
- With nothing allowed, the engine sees one unlabeled output with an empty id. `setSinkId` on any real id fails with `SecurityError`.
- An engine **check** of `speaker-selection` alone lists all outputs with labels. `HTMLMediaElement.setSinkId` and `AudioContext.setSinkId` then succeed, and the signal really moves to the chosen sink (peaks measured per PipeWire stream, back and forth). Microphones stay hidden, and `permissions.query('microphone')` stays `denied`.
- A `media` (or `media:audio`) check also works, but it exposes microphone labels and ids and reports the microphone as `granted`. Plain `media` also passes `video` checks.
- A **request** for `speaker-selection` or `local-fonts` was never made by any API tested. Granting it alone changes nothing.
- A UI **check** of `local-fonts` makes `queryLocalFonts()` return all 925 installed faces. It needs no user activation and works with the window hidden. Without the check it resolves to `[]` and does not throw.
- `getUserMedia` reaches only the request handler (`media`), so it stays `NotAllowedError` under every allowlist. No prompt ever appears.

**Decision.** Allow exactly this; everything else is denied.

| Window | Request handler | Check handler |
|---|---|---|
| engine | nothing | `speaker-selection` |
| ui | nothing | `local-fonts` |
| mini, tasks | nothing | nothing |

The handlers still require the requesting origin to be in `allowedOrigins()` and the window kind to be known, as they do now. `setDevicePermissionHandler` keeps returning `false`. `media` is never allowed, in either handler, for any window.

**Consequences.**
- `guards.ts` loses three entries: engine `request: ['speaker-selection']`, engine check `media`, and UI `request: ['local-fonts']`. Its tests change to match. A new unit test asserts that `media` is denied for every window in both modes.
- An `[auto]` E2E check (phase 4.3) asserts that, in the engine, `enumerateDevices()` returns labeled `audiooutput` entries and no labeled `audioinput`, and that `getUserMedia({ audio: true })` rejects with `NotAllowedError`.
- The output picker can run with the UI window closed, because device listing lives in the engine.
- Device ids are salted per profile. They were stable across restarts with the same `userData` and change when the profile is reset. Device profiles therefore key on the id and fall back to the label.
- The engine has an ordering rule. On a fresh `AudioContext`, `setSinkId('')` followed by `setSinkId(id)` reported the new id but produced silence (4 of 4 runs). The engine therefore creates contexts with `new AudioContext({ sinkId })` and never issues a no-op `setSinkId` before a real one.
- `[manual]` On the maintainer's Windows machine, run `spikes/s7/main.cjs` with the decided allowlist. Confirm that outputs are labeled, `setSinkId` succeeds on a non-default device, fonts are listed and `getUserMedia` is denied.

Evidence: spikes/s7/README.md.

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
Spike S6 confirmed this except for collections that can exceed 200 rows; those use `VirtualTable` on `@tanstack/react-virtual` (ADR-010; the dependency awaits the maintainer's approval).

## ADR-017 — Spec layout

**Decision.** CLAUDE.md stays short and points to `docs/spec/` files that are read on demand, not imported, so sessions load only what they need.

## ADR-018 — Media protocol and seek accuracy

**Context.** All audio plays in the engine from `nusic-media://track/<id>`, served by a hand-rolled Range handler with a CORS echo, so that the `MediaElementAudioSourceNode` hears real samples (architecture.md §3). Phase 1 needs a seek-accuracy criterion per format.

Spike S3 (`spikes/s3/`) drove the built app (Electron 45.7.0, Chromium 156, Linux, PipeWire) with generated 180 s fixtures. Each fixture has a tone burst at every whole second, and the burst's frequency identifies which second it is. Over the bursts runs a noise bed whose level changes, so VBR bitrates vary as they do in music. In the engine window, an `<audio crossOrigin>` element fed a Web Audio tap. The tap recorded the samples after each seek together with `currentTime`, and the spike compared them with the WAV master; the method's noise is ≤ 0.2 ms. It ran about 1,000 seeks: nine far targets per format, on one element and on fresh elements, plus sweeps in 2 s steps. Evidence:

- **Requests.** Chromium's media loader only sends `GET` with an open-ended `Range: bytes=N-`. It never sends HEAD, closed ranges or multi-range requests.
  - Small files (the 10 s fixtures, up to 160 KB) are fetched with one request.
  - A larger file gets `bytes=0-`, then usually one request near the end (FFmpeg reads the MP4 `moov`, the last Ogg page, or trailing tags), then one per seek outside the buffered data. Each aborts the previous one.
  - All were answered 206 with a correct `Content-Range`. After about 300 requests, half of them aborted, main held no open descriptors on the files.
- **Edge cases, by `fetch` from the engine origin.** HEAD gets 200 with headers only. `bytes=0-99` gets 206 with 100 bytes. A suffix range gets the tail, and a range past the end is clamped. `bytes=<size>-` gets 416 with `Content-Range: bytes */<size>`. A multi-range request gets 200 with the full body, and an unknown ID gets 404. The page could read `Content-Range`, so the origin echo and the exposed headers work.
- **`net.fetch('file://…')`** with `Range: bytes=100-199` returns the right 100 bytes, but as **200 with no `Content-Range` and no `Content-Length`**. An unsatisfiable range throws. A media element would take the slice for the whole file.
- **CORS.** Without `crossOrigin`, the analyser peak is 0 and Chromium logs "MediaElementAudioSource outputs zeroes due to CORS access restrictions". With it, the peak is 0.400, the fixture's amplitude.
- **Seek accuracy of the element deck.** `currentTime` reports the requested time exactly. The table shows how far it runs ahead of the audible position afterwards; the offset stays until the next seek:

| Format | After a seek | From 0 | `duration` |
|---|---|---|---|
| WAV, FLAC, M4A (AAC), Opus | ≤ 0.2 ms | ≤ 0.1 ms (Opus −6.4 ms: pre-skip) | exact |
| CBR MP3 | +23.0 ms (encoder delay) or −1.0 ms (delay − 1 frame) | ≤ 0.1 ms | exact |
| VBR MP3, Xing/LAME header | +23 ms where the demuxer has already read the audio. **−149 ms … +1368 ms** on the first jump into unread audio (Xing TOC) | ≤ 0.1 ms | exact |
| Ogg Vorbis | **depends on history:** −21.3 ms on far jumps; +356 → +64 ms over a run of short forward seeks; +491 ms near the end | ≤ 0.1 ms | exact |
| VBR MP3, no Xing header | **−20 s … +44 s** | +23 ms (priming not trimmed) | **1003.7 s for a 180 s file** |

- **MP3.** Chromium sets FFmpeg's fast-seek flag for MP3. A seek then jumps to a byte estimate and labels the frame it finds there with the requested time:
  - With a Xing header, the estimate comes from its 100-entry table of contents, each entry quantized to 1/256 of the file. Without one, the estimate scales the byte offset by a duration guessed from the first frame's bitrate.
  - The label ignores the encoder delay.
  - Frames FFmpeg has already demuxed are indexed exactly and take priority. A region first reached by a TOC jump keeps that jump's error.

  `spikes/s3/toc.ts` rebuilds the estimate from the file. It predicts every measured TOC error within 0.5 ms, once a constant one frame is added for interior entries. The web platform has no switch for fast seek.
- **Render-quantum slips.** Under machine load, the element's clock moved one 128-frame quantum (2.7 ms) ahead of its audio and stayed there. This happened three times in about 1,000 segments, on FLAC and CBR MP3.
- **Duration.** music-metadata with `duration: true` returns 180.024 s for the no-Xing file, by counting frames in 8 ms for 4.5 MB. Without `duration: true` it returns no duration for that file or for Ogg and Opus. A stream-copy remux (`ffmpeg -i in.mp3 -c:a copy out.mp3`) writes a Xing header with a TOC.

**Decision.**
1. **The protocol stays as built.** Range is parsed by hand: a single range gets 206 with `Content-Range`, `Content-Length` and `Accept-Ranges: bytes`. An unsatisfiable range gets 416 with `Content-Range: bytes */<size>`. A multi-range request gets 200 with the full body. HEAD gets the headers only. Allowed origins are echoed, with `Vary: Origin` and the range headers exposed, and the engine's media elements set `crossOrigin = 'anonymous'`. `net.fetch('file://…')` is never used to serve media.
2. **Accuracy classes on the MediaElementDeck:**
   - **Exact:** WAV, FLAC, M4A/AAC, Opus. Within 0.2 ms, plus rare 2.7 ms slips.
   - **Frame:** CBR MP3. Within the encoder delay plus one frame (≤ 26 ms).
   - **Approximate:** VBR MP3 with a Xing header, bounded by its TOC at about 1% of the duration. The 1% is extrapolated from one fixture: TOC entries are 1/256 of the file's bytes, so the error scales with the average and local bitrate and can exceed 1% on files with quiet passages. `spikes/s3/toc.ts` can compute a per-file bound. Also Ogg Vorbis, measured up to 0.5 s and dependent on history.
   - **Unbounded:** MP3 without a Xing/VBRI header. Neither `duration` nor the position after a seek can be trusted.
3. **Library duration wins.** The scanner parses with `duration: true`. The deck's `duration`, the progress bar and MediaSession `setPositionState` use the library's `duration_ms` whenever it is known, never the element's estimate.
4. **Precise positions for Approximate and Unbounded tracks come from decoded audio.** Once a track is on a BufferDeck (ADR-008), seeks and position come from the buffer, which is sample-exact. Until then, the position is approximate within the class bound. ADR-008 hands off only within gapless runs, so outside them (single tracks, shuffle, mixed queues) an Approximate or Unbounded track stays on the element for the whole track. Nusic does not try to correct Chromium's estimate: the error depends on FFmpeg internals and on seek history.
5. **Phase 1 tests the classes** (spec changes below), with a frequency-coded 180 s seek fixture instead of the 10 s identical clicks.

**Consequences.**
- No handler change is required. Two nits do not affect Chromium, which never sends these ranges:
  - An invalid range (`bytes=500-100`) or an unknown unit should be ignored and answered 200 (RFC 9110 §14.2), but the handler sends 416.
  - The range unit is case-insensitive, but the handler treats `Bytes=` as invalid (416).
- **ADR-008's handoff window does not hold after a seek.** The ±20 ms window around `el.currentTime` misses CBR MP3 (+23 ms), Vorbis (up to 0.5 s) and VBR MP3 (up to 1.4 s, or tens of seconds without Xing). After a seek on those tracks, the search must cover the class bound, or the handoff must be skipped until the next track. At the handoff, the shown position jumps to the true one. Also, the first MP3 frame after a seek decodes to silence (bit reservoir), so capture should not start right at a seek. If a widened window still misses (for example an MP3 whose TOC error exceeds 1%), the handoff fails and the boundary uses the crossfade fallback, which is the safe outcome.
- **Features that rely on position inherit the error until the handoff, and outside gapless runs for the whole track:** after a seek, synced lyrics (4.7), A–B loops, resume and MPRIS position can be off by up to the class bound. Downloads default to MP3 V0 (STATUS decision #4), which is VBR with Xing, so most downloaded tracks fall in the Approximate class, and in shuffle or mixed queues they never leave the element. Flagged for the maintainer.
- **Scan cost of `duration: true`.** For an MP3 without a Xing/VBRI header, music-metadata counts every frame (about 8 ms per 4.5 MB). A library of old non-LAME rips may miss testing.md's ≥ 300 files/s pass-1 budget. This is a known risk, to be measured in the scanner perf runs.
- **Doctor (4.8) gains a check:** "MP3 without a seek header", fixed by an explicit, previewed lossless remux.
- **A Chromium update can change MP3 and Vorbis seeking.** The Phase 1 test pins the classes and will notice.
- **The 10 s identical-click fixtures cannot show errors of 0.5 s or more** (they alias), and they are too short to expose TOC error. They are replaced.

Evidence: spikes/s3/README.md.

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

## ADR-029 — Managed tool trees are verified in full before use

**Context.** ADR-012 makes the yt-dlp install a tree of about 150 files (96 MB) instead of one binary. A single hash pins one file, and the tree's manifest was re-checked only by Diagnostics' "verify", so a changed or added file inside the tree (a Python module, a shared library) would run with the next search or download.
**Decision.** At install, the tool manager writes a manifest of every file in the tree: relative path, size and SHA-256. Before the tool's first spawn in each app session it verifies the whole tree against the manifest, off the main thread: every listed file is present with the same size and hash, and no unlisted file exists. On a mismatch Nusic refuses to run the tool, says why, and offers a reinstall. Diagnostics' "verify" runs the same check (security.md §3, ytdlp-runner.md §7).
**Consequences.** The first search or download of a session waits for hashing about 96 MB (not yet measured). A file changed later in the same session is caught at the next session, like single binaries checked at launch. 2.1 must confirm that running the build writes nothing into its own tree (for example Python bytecode caches); if it does, set `PYTHONDONTWRITEBYTECODE=1` in `toolEnv()` or install the tree read-only, and never loosen the no-extra-files rule.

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

## ADR-040 — Queue in main, deck in the engine (milestone 1.4)

**Context.** architecture.md §8 says main owns the queue and mirrors it to the engine and UI; §4 wants engine ↔ UI state over the MessagePort, not IPC; §10 wants queue and position back after an engine crash. The spec does not say who owns play state, position and volume, or how stale engine events are told apart.
**Decision.** Main owns the queue (`src/main/player/queue.ts`, pure; `player.ts`, wiring). The engine owns the live deck: play/pause, position, volume, mute. Transport commands (`playback.toggle/play/pause/stop`, `player.seek/volume/toggleMute`) target the engine; navigation and queue commands (`queue.*`, `player.shuffle/repeat`, `playback.playTrack`, now main-target) target main. Main sends `player.load {seq, trackId, position, play, durationMs, approximateSeek}` once the engine is up (earlier loads wait, keeping the play intent); the engine echoes `seq` in `player.report` (engine-only IPC: on play, pause, seek, audio actually flowing (`started`), end, error, debounced volume, and every 5 s), and main ignores ended/error from an older `seq`. Main extrapolates position from the last report for "previous > 3 s" and crash recovery. The UI gets deck state over the port (discrete changes at once, position at most every 200 ms, zod-validated) and the queue as `player.changed` events plus a `player.snapshot` request. The session is two files under `userData/session/`: `queue.json` on every queue change and `deck.json` (track, position, volume, mute) on every report, written atomically with coalescing. Restore at launch (always paused) is pulled forward from 1.5 because it is the same path as crash recovery: on engine `did-finish-load` main sends output state and the current track, playing only after a single crash.
**Consequences.** Play/pause never waits on main; main stays the single writer of queue state. `device.volumeCap` clamps the volume value itself, so the slider shows what is heard. A track that fails to load is skipped only if it was meant to be playing (never on a paused restore). One notice covers a run of failures, and playback gives up, paused, after three in a row in any repeat mode. Only a `started` report (the element's `playing` event, not `play`, which fires before a load fails) or a user command resets the count. A failed track loads again, under a fresh URL, when it is selected or played again. `Player.dropTracks` is ready for 1.1's library removal but not yet called.

## ADR-041 — Queue model details the spec leaves open

**Status.** The 100-row cap and the per-row drag button are superseded by ADR-063 (virtualized Up Next).

**Context.** §8 does not define entry identity, previous across manual tracks, shuffle on activation, or what "clear" clears.
**Decision.** Up Next keys are `m<uid>` (manual entries) and `c<context index>` (the frozen context), so duplicates are addressable and removed context tracks stay removed when shuffle is turned off (off sorts the remaining indexes). History holds `{trackId, ci}`; activating a new context detaches old entries. Previous re-queues the track it leaves (manual front, or moves the context cursor back), so previous then next is a round trip, except that tracks already queued by hand still play first. The track it returns to keeps its context position only if it sits right before the cursor; one from an earlier repeat-all cycle (reshuffled since) or moved since plays detached, like a manual track, so the round trip also holds across the reshuffle. Activating a list with shuffle on plays the chosen track, then a shuffle of all the others; turning shuffle on mid-play shuffles only what follows the current track (the spec's literal reading). "Clear" empties all of Up Next (manual and upcoming context); the playing track stays. History is capped at 500. Up Next renders at most 100 rows per section with an "and N more" line, so no list exceeds 200 rows before ADR-010 picks the virtualized list. Reorder is drag-and-drop within a section only; React Aria's keyboard drag starts from the row's drag button (ArrowRight from the row).
**Consequences.** Every rule has a unit or property test in `queue.test.ts`. Revisit the 100-row cap with ADR-010.

## ADR-042 — Interim seek accuracy (until spike S3)

**Status.** Superseded by ADR-018 (spike S3). The seek test now uses the 180 s frequency-coded seek set and the per-class bounds of ADR-018, and the deck reports the library's duration; the 10 s clicks fixtures are gone.

**Context.** Spike S3 (ADR-018) sets the per-format seek criterion; 1.4 needs a test now.
**Decision.** `tests/e2e/playback.spec.ts` seeks each `clicks-*` fixture and requires the reported position within 250 ms, then plays from 4.6 s and times the 5 s beep on the analyser. Measured on this machine: CBR and Xing VBR MP3 +47 ms, FLAC, M4A and Opus +27 ms (the analyser window accounts for most of it), VBR MP3 without a Xing header **+706 ms**: Chromium seeks it by bitrate estimate. That format is exempt from the audible check and recorded as a test annotation.
**Consequences.** S3 decides the remedy for header-less VBR MP3 (for example a seek index or a BufferDeck) and tightens the bound.

## ADR-043 — "Save queue as playlist" waits for playlists (1.6)

**Context.** Phase 1 lists "save as playlist" in the 1.4 Up Next panel, but playlists (tables, naming, snapshots for undo) arrive in 1.6.
**Decision.** 1.4 registers `queue.saveAsPlaylist` without a handler (dispatch answers `CMD_NO_HANDLER`) and shows the panel button disabled, labelled and titled "Save as playlist (arrives with playlists)" (`queue.saveAsPlaylistLater`). 1.6 adds the handler, enables the button and restores the plain label.
**Consequences.** No throwaway playlist storage in 1.4. The 1.4 "save as playlist" item stays open until 1.6.

## ADR-044 — MediaElementDeck departs from the §7 Deck interface until 4.1

**Context.** architecture.md §7 defines `Deck` with an async `load()` and `play(when?)` on the AudioContext clock, for two implementations. 1.4 has one deck, and an `<audio>` element can neither be scheduled on the audio clock nor usefully awaited (load errors arrive as `error` events).
**Decision.** `src/engine/deck.ts` exports the concrete `MediaElementDeck` with a synchronous `load()`, `play()` without `when`, and an `unload()` the interface lacks; there is no `Deck` interface yet (one implementation). Failures reach main as `error` reports and audio flowing as `started` reports.
**Consequences.** 4.1 (gapless and crossfade) introduces `BufferDeck`, extracts the `Deck` interface, and reconciles it with §7 (async load, `when`) or amends §7. Done in ADR-225.

## ADR-045 — How the E2E measures seek accuracy (an injected tap)

**Context.** testing.md §4 measures seeks with "the engine's AudioWorklet tap". That tap arrives with the BufferDeck handoff (ADR-008, 4.1). An AudioWorklet module must be a `'self'` file under the engine CSP, so test code injected into the engine cannot provide one, and adding a test-only module to the engine bundle would ship it. CI on Windows also failed once with `seek.opus at 178.8 s`: +1.997 s against a 10 ms bound.
**Decision.**
- `tests/e2e/playback.spec.ts` injects a `ScriptProcessorNode` on the deck's output, as spike S3 did. It is deprecated, but it needs no module file. `nusicEngineDebug.tap()` exposes only the deck's output node. The `no-deprecated` lint rule is disabled for that one function.
- A burst names its second only if its frequency wins over every candidate at least 80 Hz away by a power ratio of 10 or more. Clean bursts measure about 240.
- A target is measured again, after another file has been loaded, if its bursts disagree by more than 1 ms, if any burst is ambiguous, or if it has fewer than two bursts. Every target needs two (amended in 4.1, below).
- "A fresh element per target" (phase-1 criterion): the deck owns one `<audio>` element (ADR-044), so each target first loads a different file into it and then the file under test. A new `src` runs the media element load algorithm, which discards the old player and its decoder state, so no seek state carries over between targets. A retry records 3.3 s instead of 2.3 s, so one dropped recorder buffer on a slow runner still leaves two clean bursts.
- The failure message gives the seconds played after the seek next to the WAV reference's. Near the end of the file, audio that really starts early plays longer: Vorbis at 178.8 s plays 1.69 s against 1.2 s, matching its +490 ms. A wrong second changes nothing there.
**Windows.** +1.997 s is exactly two seconds minus one 128-frame render quantum (the 2.7 ms tap slip S3 recorded). That is what a burst assigned to the wrong second plus one slip looks like, since 179 and 177 are only 80 Hz apart in the code. On Linux, a sweep of Opus from 174.6 to 179.1 s, with fresh loads and 178.8 s three times, measured 0 to −2.6 ms every time. The bound is not loosened. If Windows fails there again with the new message, a "played" about 2 s longer than the WAV's means a real Ogg/Opus difference near the end of the file. That then gets its own ADR and a Windows-only bound for that case.
**Consequences.** This departs from testing.md §4 (the engine's AudioWorklet tap) and from the criterion's wording (a fresh element) until 4.1. When 4.1 adds the engine's worklet tap, the test switches to it and the lint exception goes.
**Amended in 4.1.**
- Windows CI failed twice more: `seek.flac` at 178.8 s off by 2.0 s with 1.18 s played (the WAV's length, so not a real early start) and one burst; `seek.opus` at 10.25 s with one burst after the retry. A lone burst has no spread, so the 2 s misassignment above passed the retry check. A single burst is now never accepted: the last target moves to 177.6 s (`SEEK_SECONDS − 2.4`), so bursts 178 and 179 remain, and every target needs two. A misassigned burst then disagrees with its neighbour by about 2 s and triggers the retry.
- The recorder stopped after 2.3 s of unpaused blocks. Those count from `play()`, so a media pipeline that is slow to start (likely on a loaded Windows runner) left less audio than that, and the second burst could fall outside. Recording now also waits until the element's clock has moved 2.3 s past the target. No engine cause was found: the seek test plays one track with nothing queued, so 4.1's transport never decodes it and the element plays as before. Unverified on Windows.
- The test keeps its `ScriptProcessorNode`. Its callback reads the element's `currentTime` in the same block it records, which is what pairs the two clocks to a fraction of a quantum. The engine's tap (ADR-221) captures frames on the audio thread and posts them, so the element clock could only be sampled from the main thread, with the jitter of the audio callback size. Switching would risk the 10 ms bounds for no gain, so the lint exception stays. 4.1's gapless tests use the engine's tap.

## ADR-046 — Approximate positions are marked, by codec

**Context.** ADR-018 classes VBR MP3 (approximate), MP3 without a Xing header (unbounded) and Ogg Vorbis (approximate) as seeking inexactly on the element deck. Phase 1 §1.4 says such positions are "not presented as exact". The library stores `codec` and `container` but not the codec profile, so it cannot tell CBR from VBR MP3 or find a missing Xing header.
**Decision.** Main sends `approximateSeek` with each `player.load`: true when the library codec names MP3 (`Layer 3`) or Vorbis. The deck reports `approximate` while the position follows a seek, or a load that starts past 0 (restore, crash recovery). Playing from the start, or seeking back to 0, is exact again. The now-playing bar's elapsed time then reads "≈1:12" (`player.approximateTime`) with an explanatory title, and carries `data-state="approximate"` for themes. A track the library does not know is shown as exact.
**Consequences.** CBR MP3, accurate to 26 ms, is marked too, until the scanner stores the codec profile (a schema change, left for when it is needed). A track moves to the exact path once it is on a BufferDeck (4.1, ADR-018 point 4), which should clear the flag.

## ADR-050 — Main bundles drizzle-orm

**Context.** testing.md §8's memory budget was missed, and with an empty library main alone was 209–218 MB PSS against 96 MB for a bare Electron 45 window. 61 MB of that was V8's young generation, holding 11 MB of live heap. Node's ESM loader looks up the package scope of every module file it loads. drizzle-orm's `package.json` is 179 KB, an exports map of several hundred subpaths, and main loaded about 126 of its files. The inspector's sampling heap profiler attributed 66 MB, allocated in the first 300 ms, to `getPackageScopeConfig`. That garbage survived enough scavenges for V8 to double the young generation to its cap (64 MB measured). V8 hands it back only when its memory reducer runs, 20–40 s after main goes idle.
**Decision.** electron-vite bundles drizzle-orm into `out/main/index.js` (`externalizeDeps: { exclude: ['drizzle-orm'] }`). The other externals stay external: better-sqlite3 is native, and zod, i18next and chokidar have small `package.json` files.
**Consequences.**
- Empty library, settled reading (`perf-browse.ts memory`, about 10 s after launch): total 437–461 → 338 MB, main 209–218 → 110 MB.
- Steady readings and the 20k settled reading barely move. At 20k, chokidar's first walk grows main's young generation again (ADR-051).
- Cold start at 20k tracks: median 1,075 → 1,025 ms.
- `out/main/index.js` grows from 177 to 315 KB. drizzle-orm stays in `dependencies`, so it is still in the asar, still audited by `npm audit --omit=dev`, and listed in the license notices.

## ADR-051 — Memory budget: what is measured, where it goes, what meeting it would take

**Status.** Proposed; the maintainer decides which reading the budget uses.
**Context.** testing.md §8 sets < 450 MB PSS over all processes, 20,000 tracks, element playback, and does not say when to read it. `perf-browse.ts memory` (20k, playing, after a forced GC in every process, after ADR-050) reads 478–482 MB about 10 s after launch (*settled*) and 359 MB at 60 s (*steady*).
- **Steady, 20k:** main 119, UI 88, engine 52, GPU 52, network service 24, audio service 23.
- **Settled adds:** main +88 MB, mostly a 64 MB V8 young generation. chokidar's first walk of a 20k-file root allocates about 200 MB of path strings in half a second and keeps about 4 MB, so V8 grows the young generation to its cap. The UI adds +28 MB, mostly its own young generation after the scroll. V8 shrinks both only when its memory reducer runs; `--trace-gc` shows a `reduce_memory` mark-compact about 30 s after launch.
- **Floor:** a bare Electron 45 window (sandboxed, `about:blank`) reads 223 MB: main 96, GPU 51, network 27, tab 50. Nusic's GPU process is the same size, so the hidden windows add nothing there. The engine is a second near-bare renderer, and playback starts the audio service.
- **Ruled out:** source maps (off in main), large structures (main's live heap is 10 MB empty and 15 MB at 20k), the tasks window (on demand, closed when the reading is taken), and SQLite mmap (`mmap_size` is 0).
- **Caveat:** file-backed PSS is shared with any other process that maps the same Electron binary. A second Electron app halves it (one 20k steady run read 273 MB), so the script also reports total anon PSS and should be run alone.
**Decision.** The script reports both readings. Under rule 7 the settled one, the stricter, stays the budget's reading until the maintainer decides. Not done, with reasons:
- **Capping main's young generation.** `v8.setFlagsFromString('--semi-space-growth-factor=1')` keeps it at 2 MB through chokidar's walk (`--max-semi-space-size` has no effect once main has started). But Node warns that changing flags after start can crash or lose data, and main is the only database writer. `--js-flags` reaches main only from the real command line, which a desktop launch does not set.
- **Capping renderer young generations** (`app.commandLine.appendSwitch('js-flags', …)`). It would save up to 25 MB in the UI, in the settled reading only. The cost is more scavenges while scrolling, where the 144 Hz budget is already missed.
- **SQLite `cache_size` of 2 MB** instead of better-sqlite3's 16 MB default. It saves 5 MB of main anon at 20k, which is not worth risking the 16 ms query budget at 50k.
- **Network or audio service in the browser process.** About 20 MB each, but it removes their process isolation, against security.md's sandboxing.
- **One renderer for the UI and the engine, or a renderer process limit.** A UI crash or a long task would stop playback (architecture.md §1, §10).
- **Creating the engine on demand.** The budget is read while playing, so this saves nothing.
- **Disabling hardware acceleration.** The GPU process stays, and scrolling gets slower.
**Consequences.** Meeting the budget takes one of two things:
- **Read at steady state.** If testing.md §8 says "60 s after launch, after a forced GC", the budget is met: 359 MB at 20k, 321–334 MB empty.
- **Watch without walking every file.** For the settled reading to pass, main's watcher must stop walking every file. Any watch event already rescans the whole root (watch.ts), so per-file tracking buys nothing. One `fs.watch` per directory, listed by the scanner's walk and refreshed after each scan, would give about 420 MB at 20k (482 minus about 58). This replaces chokidar in the approved stack. It must keep ADR-035's rules: wake only for audio and cover names, fall back to periodic rescans on ENOSPC and on network mounts, follow no symlinks, skip dot-folders.

Four renderers do not fit. Main, GPU, network and audio plus four bare renderers come to about 395 MB before any library data. With today's data, and with the tasks window busy and a mini player (Phase 5) open, the total would be about 470 MB at steady state (estimated; the mini player does not exist yet). 450 MB fits the scenario the budget names, UI and engine while playing, at steady state. If it must also hold with the mini player open, it needs about 500 MB.

## ADR-055 — Scan pass 2: where a cover comes from, and when it is read again

**Context.** phase-1 §1.2 takes cover bytes from tags or `cover.*`, `folder.*`, `front.*` next to the files. It does not say which wins, what counts as usable, or how a rescan notices a new folder image: pass 1 only re-reads audio files that changed, and the watcher only woke on audio files (ADR-035).
**Decision.** Pass 2 runs in the scanner right after pass 1. A track's cover is its embedded front cover (else its first picture), else the first usable folder image in the order `cover`, `folder`, `front`, then by name (extensions jpg, jpeg, png, webp, gif, any case). Usable means JPEG, PNG, GIF or WebP by magic bytes and at most 20 MB; an unusable candidate falls through to the next, and none leaves the placeholder. `tracks.art_sig` records the source: `tag`, `dir:<hash of the folder images' names, sizes and mtimes>`, or `crashed`. A scan reads covers only for tracks it just parsed, tracks with no `art_sig` (new, or from a 1.1 database), and tracks whose folder signature changed. Each new image's bytes go to main once per scan; main passes the hashes it already stores. The watcher now also wakes on cover-named images. A file that crashes the scanner twice while its cover is read gets `art_sig = 'crashed'` and no cover, and stays a normal track rather than a "Couldn't import" entry. An album shows the cover of its first track (disc, then track number) that has one.
**Consequences.** An unchanged rescan reads no covers and writes no rows. The first scan after upgrading from 1.1 reads every file once more. The 2,000-track E2E scan now includes pass 2: 0.94 s against 0.64 s before, inside the 10 s budget.

## ADR-056 — The cover store: originals and thumbnails in `userData/covers`

**Context.** data-model.md stores originals by content hash on disk; architecture.md §3 serves `art/<hash>/<size>` from "the app cache". Neither says where, what happens to covers that fail, or when files are deleted.
**Decision.** `userData/covers/<sha256>` holds the original bytes untouched. Main checks the size, the magic bytes and that the bytes match their hash, and never decodes them. Thumbnails sit next to it as `<sha256>.<64|256|1024>.webp`. A thumbnail fits inside the N×N box, keeps the aspect ratio and is never upscaled (a 600 px original's "1024" is 600 px); the UI crops with `object-fit: cover`. `covers.state` goes `pending` → `ready` or `failed`; `failed` is final, so a cover that crashes or stalls the tasks window is never tried again. `nusic-media://art/<hash>/<size>` resolves only that file name pattern inside `userData/covers` and 404s until the thumbnail exists. After a scan that changed rows, covers no track or album points at are deleted with their files. Images over 20 MB are never stored; images over 10,000 px a side are stored and then fail. They are not in the cache folder because the originals can only be rebuilt by rescanning.
**Consequences.** A cover that fails stays a placeholder until its file changes (new hash). A "retry failed covers" action would belong in Doctor (4.8). Portable libraries (5.4) must decide whether covers travel with the library.

## ADR-057 — The tasks window makes thumbnails one cover at a time, on the page

**Context.** architecture.md §1 has the tasks window decode with `createImageBitmap` and `OffscreenCanvas` "in a Worker"; §10 says the image in flight when it dies is marked failed. The tasks window handles untrusted bytes, so whatever it returns is untrusted too.
**Decision.** Main sends one original at a time in a `covers.decode` event (tasks window only). The page reads the dimensions from the header and refuses anything over 10,000 px a side before decoding. It decodes once, scales down step by step (1024, then 256 from that, then 64) and encodes WebP at quality 0.85, then answers with `covers.done`, the only channel the tasks window may call. The router validates the answer with zod: the hash format, sides of at most 10,000 px, exactly one thumbnail per size, WebP magic bytes and at most 4 MB each. Main accepts only the answer for the cover it is waiting on. If the window closes (a renderer crash destroys it) or 30 s pass (main destroys it), the cover is marked failed and the next one gets a new window. If the window cannot load, the cover stays pending. The decode runs on the page, not in a Worker: a Worker shares the renderer process, so it adds no isolation, and a hidden page has no interface to keep responsive. Also fixed in `tasksWindow()`: a crashed window's late `closed` event no longer clears its replacement, and a window that fails to load is destroyed so the next request starts afresh.
**Consequences.** A decompression bomb costs at most one renderer crash, and that cover fails for good. Thumbnails are made one at a time. If palette extraction (6.3) needs the page to stay responsive, move `thumbnails()` in `src/tasks/main.ts` into a Worker. architecture.md §1 was updated to match.

## ADR-058 — Covers in the UI before 1.3: a "Recently added" strip

**Status.** The strip is replaced by the 1.3 browse views (ADR-064).

**Context.** Covers should be visible in 1.2, but the browse views arrive in 1.3, and the UI did not list any tracks or albums.
**Decision.** A new UI-only request, `library.recentAlbums`, returns the newest albums. Each carries its cover hash once the thumbnails are ready, otherwise null. The library views show them as a strip above the track count. A shared `Art` component renders `nusic-media://art/<hash>/<size>`, or a token-styled placeholder (`--art-placeholder-bg`, `--art-placeholder-fg`, `data-ui="art"`, `data-state="ready|placeholder"`) when there is no cover, it is not ready, or the image fails to load. Diagnostics reports covers by state, which the E2E tests use.
**Consequences.** 1.3 replaces the strip with the real views and reuses `Art`. The now-playing bar and MediaSession artwork (1.5) can use the same thumbnails.

## ADR-060 — Browse lists are ID arrays plus rows by ID, over covering sort indexes (milestone 1.3)

**Context.** phase-1 §1.3 wants a virtualized Songs table over 50,000 tracks with any column sort, and a "windowed data API". ADR-010 keys selection, anchor and focus by track ID. An offset/limit window per scroll position would re-run the sort for every window and needs a second query to turn a Shift-range into IDs for play, queue and drag.
**Decision.** Two channels. `library.list({source})` returns every present track ID of a list in order (`all` with a sort, `album`, `artist`, `genre`, `folder`); `library.rows({ids})` returns display rows for at most 500 IDs. The UI keeps a row cache by ID, batches the rows of the visible window into one request per microtask, and drops the cache on `library.changed`. Sorting happens in SQL: migration `0004_browse` denormalizes `artist_sort` and `album_sort` onto `tracks`, adds `albums.sort_key` and a virtual `dir` column, and replaces the old sort indexes with partial covering indexes (`WHERE missing_since IS NULL`), one per sortable column, so every Songs sort is an index-only scan. Missing tracks are left out of every browse list. Albums, artists and genres come whole (4,417 albums in the 50,000-track plan); the folder tree comes as folder paths with counts. Recently Added is the Songs list sorted by date added, descending.
**Consequences.** On the 50,000-track plan a list query takes 0.1–7.5 ms and its ID array is about 300 KB of IPC. Play, queue and drag use the IDs the UI already has. A tag change that alters a sort key must update the denormalized columns (the repository does it in `applyBatch`). Tracks without an artist tag sort first under Artist (empty sort key); moving them last is a one-line change if the maintainer prefers.

## ADR-061 — Search: word prefixes first, diacritic-insensitive substrings second (milestone 1.3)

**Context.** architecture.md §11 names both FTS indexes and when to fall back to trigram. It does not say how filters combine with text, how results rank, how many come back, or how to match CJK terms shorter than a trigram. The `[auto]` criterion is ≤ 50 ms on 50,000 tracks including CJK and diacritics.
**Decision.** `parseQuery` splits free text from `artist:`, `album:`, `genre:` (quoted or bare, prefix-matched as FTS column filters on the word index) and `year:` (a year or `from-to`, on the table). Free text matches word prefixes in `tracks_fts`; it switches to `tracks_tri` when the query has CJK, or when the prefixes find nothing and a term has three or more characters. The trigram index is rebuilt with `remove_diacritics 1`, so "cafe societe" finds "Café Société" both ways. CJK terms of one or two characters are below trigram length: they are matched with `instr` over FTS5's stored copy of the trigram text (`tracks_tri_content`, half the cost of reading through the virtual table: 9 ms instead of 17 ms at 50,000 tracks). Tracks rank by bm25 of the index that matched, capped at 1,000 IDs (`SEARCH_TRACKS`, the UI says "showing the first 1,000 of N"); above 5,000 matches they come in ID order instead, since ranking costs per match. Albums and artists show 12 each, matched by the same text and filters.
**Consequences.** Measured on the 50,000-track plan (`search.test.ts`, median of five): 1.1–19 ms per search, including "の夜" and filters; the slowest single statement is under 10 ms, and the test asserts both budgets (50 ms a search, 16 ms a statement). A one-letter search runs about four statements, so main is busy for up to 19 ms in total; searches are not debounced. Typo tolerance is not attempted.

## ADR-062 — Large-library tests feed the generator's plan straight to SQLite

**Context.** testing.md §8 asks for search and list budgets on 50,000 tracks in CI. Writing 50,000 MP3s and scanning them takes minutes and gigabytes per run.
**Decision.** `scripts/lib/library-plan.ts` holds the deterministic plan (albums, tracks, tags) that `gen:library` writes as files. Unit tests pass `planRecords(planLibrary(n))` to `LibraryRepo.applyBatch`, the same path the scanner's records take. The `[local]` start-up and scroll budgets still scan real generated files (`gen:library --out <scratch>`).
**Consequences.** The 50,000-track search test builds its database in about 4 s. Parser behavior is covered by the scanner's own tests, not by the budget tests.

## ADR-063 — Up Next is windowed and virtualized; reordering also has keys (supersedes part of ADR-041)

**Context.** ADR-041 capped each Up Next section at 100 rows until ADR-010 picked a virtualized list. A context can hold 100,000 tracks (`CONTEXT_MAX`), and ADR-010 (S6) requires every drag action to have a keyboard route.
**Decision.** The queue snapshot keeps its first 100 entries per section. `player.upNext({section, offset, limit ≤ 500})` returns any other window; the panel fetches blocks of 100 as they scroll in and refetches on `player.changed`. Each section is a hand-built ARIA grid (fixed row height from `--queue-row-height`, `aria-rowcount` the full section, focused row kept mounted). Rows are React-keyed by position so focus survives a block arriving. Alt+↑/↓ and the row menu (Move up, Move down) move the selection one place within its section through `queue.move`; Delete removes the selection. The whole panel is one React Aria drop target: queue rows dropped on a row go before or after it (by pointer half), and tracks dragged from any list (`application/x-nusic-track-ids`) are added to the queue.
Up Next is its own grid component rather than the track table: its rows are queue entries keyed `m…`/`c…` (a track can be queued twice), fetched in blocks from main, and split into two sections. It follows the track table's rules (fixed height, delegated events, roving focus kept mounted, focus and range anchor kept by entry key) and keys (arrows, Page Up/Down, Home/End, Shift to extend, Ctrl+Space, Escape, Delete, Alt+↑/↓, Shift+F10). Ctrl+A is left out, since most of a long section is not loaded in the window; Enter does nothing until a "play this entry" command exists.
**Consequences.** No section is capped. Drag reorder stays within a section, as before. React Aria's per-row drag button from ADR-041 is gone (ADR-010: no React Aria hooks in rows). Selection logic in Up Next has E2E coverage only.

## ADR-064 — The browse views draw art with 1.2's `Art`, and replace the "Recently added" strip

**Context.** 1.3's grids need art; covers (1.2) were built in parallel and showed them in a stopgap strip (ADR-058).
**Decision.** Every browse view draws art with 1.2's `ui/Art.tsx` at thumbnail size 256, sized by CSS. `AlbumRow.art` (Albums, album and artist pages, search) is the album's cover hash once its thumbnails are ready (`covers.state = 'ready'`), else `null`, the same rule as ADR-058. The strip, its `library.recentAlbums` request and the "N songs in your library" summary are gone: the Recently added view replaces them.
**Consequences.** The covers E2E reads `library.albums` and checks tiles on the Albums view. Track rows show no art; a per-row thumbnail can come with the Stage and density work if wanted.

## ADR-065 — Routes for the new views

**Context.** The spec names the views but not their routes. `#/folders` is already the Library folders page (1.1).
**Decision.** `#/songs`, `#/albums`, `#/album/:id`, `#/artists`, `#/artist/:id`, `#/genres`, `#/genre/:name`, `#/folder-tree`, `#/recent`, `#/search`. Genre names travel as base64url UTF-8, since a genre may contain `/`, `?` or `#`. Detail pages are keyed by their ID, so going from one album to another starts fresh (scroll, selection). A link to an album or artist that no longer exists shows a "missing" view. Only the Songs view sorts by header; the other lists keep their natural order (album: disc and track; artist: by album; genre: by artist then album; folder: by path).
**Consequences.** The sidebar's "Folders" item opens `#/folder-tree`; the library-roots page stays reachable from the app menu and the empty-library view.

## ADR-066 — Interim list keys until the keymap (5.2)

**Status.** Superseded by ADR-322 and ADR-324 (milestone 5.2): the keys run through the keymap, and its reading of S, R and M against type-ahead stands.

**Context.** keybindings.md defines Ctrl+F and `/`, Q, Shift+Q and Delete with `when` contexts, but the remappable keymap arrives in 5.2. 1.3 needs the keys now.
**Decision.** Each list handles its own keys while it has focus: arrows, Page Up/Down, Home/End (Ctrl+Home/End too), Shift to extend, Ctrl+Space to toggle, Ctrl+A, Escape, Enter to play, Shift+F10 or the Menu key for the row menu, Q and Shift+Q on the selection (Songs and other track lists), Delete on the selection (Up Next). A track list is one tab stop: ↑ from the first row reaches the column headers, ←/→ and Home/End move between them, Shift+←/→ resizes, ↓ returns. Ctrl+F and `/` (outside text fields) are one window listener dispatching `nav.search`, which focuses the sidebar search field. Every key that acts dispatches a registered command with origin `keybinding`.
Type-ahead: other printable keys add to a buffer that resets after 800 ms (the chord timeout) and jump to the first row, in list order, whose sort column starts with it (`library.find`: title, artist or album sort key, so "the" and accents are ignored as in the sort; lists without a text sort column match titles). Space, `/` and Q keep their bindings unless typing is under way; repeating a letter does not cycle through matches.
**Consequences.** 5.2 moves these into the keymap with the spec's `when` contexts and removes the listeners. keybindings.md gives S, R, M and Space global single-letter bindings under `!textInput && !modalOpen`, which overlap type-ahead while a list has focus; 5.2 must decide which wins in `listFocus` (this ADR's reading: type-ahead, except Q, Space and `/`).

## ADR-070 — The lyrics toggle waits for lyrics (4.7)

**Context.** phase-1 §1.5 puts a lyrics toggle in the now-playing bar; lyrics and their panel arrive in 4.7. keybindings.md already binds "Toggle lyrics panel".
**Decision.** 1.5 registers `view.toggleLyrics` (target `ui`, like `view.toggleQueue`) with no UI handler, and the bar shows the toggle disabled, labelled "Lyrics (arrive with lyrics support)" (`player.lyricsLater`). Nothing can dispatch it before 4.7: the button is disabled, and the palette and keybindings come in 5.2.
**Consequences.** 4.7 adds the handler and the panel (the right-panel slot's `lyrics` state), enables the toggle and restores the plain label. A dispatch before then is forwarded to the UI and waits there for a handler, as any early UI command does. Done in 4.7 (ADR-285).

## ADR-071 — MediaSession wiring in the engine (milestone 1.5)

**Context.** ADR-007 fixes the approach (Chromium's MediaSession from the engine, `data:` artwork, the session anchor, actions reported to main). It leaves open where the engine gets metadata and artwork bytes without a file path, which thumbnail it uses, how the anchor follows the transport, and how a test can see the origin main chose.
**Decision.**
- **Metadata.** `player.load` carries `meta` (title, joined artists, album, cover hash) from the library, so the engine sets `navigator.mediaSession.metadata` before it starts playing. A track the library does not know gets `null` (the OS shows the page title, `APP_NAME`).
- **Artwork.** The engine fetches its own `nusic-media://art/<hash>/256` (its CSP already allows `connect-src nusic-media:`; the protocol echoes its origin) and hands MediaSession a `data:image/webp` URL from `FileReader`. Metadata goes out at once without artwork, then again with it; the last data URL is reused while the cover stays the same (an album). The track's own cover wins over its album's, and either counts only once its thumbnails exist.
- **State.** `playbackState` is `none` with no track, else `playing`/`paused` from the deck. `setPositionState` gets the deck's duration (the library's, ADR-018), the clamped position and the element's rate, after every load and on `play`, `pause`, `seeked` and `durationchange`; with no known duration the state is cleared.
- **Anchor.** A one-second 8 kHz mono silent WAV built in the page, from a `blob:` URL, looping, never muted, through `createMediaElementSource` into the graph's mix. It plays and pauses at the same points, from the deck's play state.
- **Actions.** Handlers send `player.mediaAction` (engine-only channel, zod: the eight actions, `seekto` with `seekTime` 0–86,400). Main maps them in `mediaCommand` (seek ± by `SEEK_STEP_SECONDS` = 5), picks `mpris` on Linux and `smtc` elsewhere, logs `os media action <action> <command> <origin>` at info, and dispatches. The engine never names an origin.
**Consequences.**
- MPRIS and SMTC show the cover from the first track of a session.
- A cover whose thumbnails finish while its track plays reaches the OS only at the next load. The bar picks it up sooner: the UI refetches cached track summaries on `library.changed`.
- The E2E reads MediaSession back by recording `setActionHandler` and `setPositionState` in an init script, and the origin from the log line. No test-only hook ships in the engine.

## ADR-072 — Now-playing bar details (milestone 1.5)

**Context.** phase-1 §1.5 lists the bar's parts but not where the links go, what the time toggle stores, or when a track change is announced.
**Decision.**
- **Links.** The title links to its album (`#/album/<id>`) and each credited artist (primary and featured, in order) to `#/artist/<id>`, the routes 1.3 defines. Without an album the title is plain text. The separator is the i18n key `player.artistSeparator`.
- **Art.** The 256 px thumbnail, so it stays sharp at 2× scaling; `Art`'s placeholder otherwise.
- **Hover time.** Pointer position over the seek bar × the deck's duration, shown above the bar (`data-ui="now-playing-hover-time"`, `aria-hidden`: the slider already gives keyboard and screen-reader users the position).
- **Length or time left.** The time right of the seek bar is a toggle button for the setting `layout.showRemainingTime` (profile scope, default off). Pressing it runs the command `view.toggleRemainingTime` (main flips the setting), so the palette and keybindings can reach it too (ADR-074). Time left carries the "≈" mark when the elapsed time does (ADR-046).
- **Announcements.** The bar has its own polite live region (`data-ui="now-playing-announcer"`, visually hidden). It says "Now playing: <title> by <artists>" once per track the engine starts playing. A paused session restore stays quiet until Play, and pausing and resuming never repeats it.
**Consequences.** The links open 1.3's album and artist pages (ADR-065).

## ADR-073 — The `[local]` MPRIS check emulates buffer-only playback

**Context.** phase-1's `[local]` criterion checks the anchor during buffer-only playback, which only exists from 4.1 (BufferDeck, ADR-008).
**Decision.** `tests/e2e/now-playing.spec.ts` has an opt-in test (`NUSIC_LOCAL_MPRIS=1`, Linux, `busctl`). It reloads the engine with its deck element muted from creation, so Chromium leaves the deck out of the session (spike S1), and plays a −60 dBFS `AudioBufferSourceNode` in the engine's context, stopped and restarted with the transport. It finds the MPRIS name whose owner PID is the app's and calls only that one, reads `GetAll`, calls `Pause`, waits `NUSIC_MPRIS_PAUSE_MS` (10 s by default), reads it again, then calls `Play`. `NUSIC_MPRIS_CONTROL=1` also mutes the anchor and expects the session to be lost.
**Result (2026-12-16, this machine: Electron 45.7.0, CachyOS, Hyprland, PipeWire).**
- With a 120 s pause, PlaybackStatus went Playing → Paused → Playing. Title "First Light", artist `["Ann"]` and an `mpris:artUrl` `file:///…` stayed present throughout. Play resumed the engine, and main logged `pause` and `play` as `mpris`.
- Control with the anchor muted (5 s pause): the session dropped to `Stopped` with empty metadata, and `Play` never reached the engine.
**Consequences.** The criterion holds on the anchor path with an emulated buffer. 4.1 reruns this test with a real BufferDeck and removes the emulation.
**Amended in 4.1.**
- The emulation is gone. The test plays First Light with Second Wind next (an album run) and waits for the handoff to a BufferDeck, after which the element is unloaded.
- Result (2026-12-16, same machine, 10 s pause): Playing → Paused → Playing, with title, artist and art present throughout. Play resumed on the BufferDeck.
- Control with the anchor muted: once the element has handed over, MPRIS `Pause` never reaches the engine.
- The MediaSession E2E also runs its actions on the BufferDeck.

## ADR-074 — Milestone 1.5 gate follow-ups: the time toggle, MPRIS artwork file, paused restore

**Context.** The 1.5 phase review raised three points the spec does not settle: what "elapsed/remaining toggle" toggles, a file Chromium writes outside the allowed roots, and what OS controls show after a paused restore.
**Decision.**
- **Elapsed/remaining.** Read as: the elapsed time always shows left of the seek bar, and the time on the right toggles between the length and the time left. This never hides the elapsed time. The toggle runs the command `view.toggleRemainingTime` (target main, which flips `layout.showRemainingTime`), so it is reachable from the palette and keybindings like every action. Its accessible name starts with the visible time ("3:00, show time remaining", WCAG 2.5.3). The seek slider's value text is in seconds through `Intl` ("72 seconds").
- **Chromium's MPRIS artwork file (Linux).** MPRIS clients read art from a URL, so Chromium writes the `data:` artwork to `/tmp/.org.chromium.Chromium.XXXXXX` (mode 0600) and publishes it as `mpris:artUrl`; it deletes the file at quit (seen 2026-12-16, Electron 45.7.0). This conflicts with security.md §9's "no filesystem writes outside library roots, `userData`, or a path the user chose". Nusic code writes nothing there; the browser process does, and the file holds only the 256 px thumbnail already handed to the OS. It is kept as an exception pending the maintainer, since the alternative is no MPRIS artwork, which the spec requires. A possible remedy is setting `TMPDIR` to a folder under `userData` at startup. That affects every child process, so it is not done here.
- **Paused restore.** After a restart the engine sets metadata and `playbackState = paused`, but no element has played, so Chromium registers no MPRIS player. busctl showed none 1, 5 and 10 s after launch; the player appeared, Playing with metadata and art, at the first Play from the app. Media keys and OS controls therefore cannot resume a restored session until Nusic is played once from the window, tray or CLI. Restore stays silent rather than briefly playing the anchor to create a session: "restore paused" is a hearing-safety rule (security.md §8), and a momentary "Playing" would show in SMTC and MPRIS.
- **Font sizes.** The hover time uses a raw `11px` like the bar's other text. Font-size tokens are a known phase-0 leftover (STATUS.md).
**Consequences.** The `[local]` MPRIS criterion is unaffected, because it starts from playback. If media keys must resume a restored session, 5.1 (tray) or 5.6 (integrations) can revisit the anchor at restore. The maintainer decides whether to accept the `/tmp` artwork file or redirect `TMPDIR`.

## ADR-075 — Playlists in the sidebar (milestone 1.6)

**Status.** The **Keys** item is superseded by ADR-322 and ADR-324 (milestone 5.2): F2, Delete and Alt+↑/↓ are keymap bindings running `list.*` commands. The rest stands.

**Context.** phase-1 §1.6 asks for create, rename, delete, duplicate and reorder in the sidebar but says nothing of sidebar order, how many playlists to expect, or the keys.
**Decision.**
- **Order.** A new column `playlists.position` (REAL, migration `0005_playlists`) holds sidebar order. New playlists go last; a duplicate goes right after its original. Reordering renumbers every playlist 1…n in one transaction (`playlist.reorder {id, target: {id, position}}`), which is cheap at sidebar sizes.
- **List.** A virtualized listbox (`data-ui="sidebar-playlists"`, rows `sidebar-playlist`, token `--sidebar-row-height`) with one tab stop, since a library may hold more than 200 playlists (CLAUDE.md). Click or Enter opens `#/playlist/<id>`; ↑/↓/Home/End move focus; Alt+↑/↓ reorders; F2 renames; Delete deletes (after the native confirmation); Shift+F10 or the Menu key opens the playlist menu. A playlist row drags with its own type (`application/x-nusic-playlist`) to reorder, with a drop line; songs dropped on a row are added to that playlist (`data-drop="into"`).
- **Names.** 1–200 characters, trimmed, no control characters (`PlaylistNameSchema`). Duplicate names are allowed; unnamed creates get "New playlist", "New playlist 2"…, copies "<name> (copy)".
- **Keys.** Like ADR-066, the list handles its own keys until the 5.2 keymap, and each key dispatches a registered command. Ctrl+Z (`edit.undo`, `!textInput`) is a window listener.
**Consequences.** 5.2 moves F2, Delete and Alt+↑/↓ into the keymap. The playlist menu (`playlistMenu`) is shared by the sidebar row and the playlist page.

## ADR-076 — Playlist undo: snapshots per edit, the delete kept whole (milestone 1.6)

**Context.** phase-1 §1.6 says "snapshots on destructive edits so undo works"; data-model.md has `playlist_snapshots` and an `undo_log` entry kind `playlist_edit` but no kind for a deleted playlist, whose snapshots cascade away with it.
**Decision.**
- Every edit of a playlist's items (add, remove, move) snapshots its items first and logs a `playlist_edit {snapshotId}` entry, in the same transaction as the edit. An edit that changes nothing is rolled back and leaves neither. Adding is snapshotted too: undo goes one step at a time, and a step that can't be undone would break the chain.
- Deleting a playlist logs a new kind, `playlist_delete`, whose payload is the whole playlist (row and items as `[track_id, ghost_json, ghost_reason]`). Undo reinserts it with its old ID when that ID is still free, else a new one, at its old sidebar position.
- Rename, duplicate, sidebar reorder and create are not destructive and are not logged.
- `edit.undo` takes the newest live entry (30 days / 500 entries; a pruned entry's snapshot is deleted with it). An edit whose playlist was deleted since reports "can't be undone any more". Ctrl+Z steps back one entry at a time.
- A notice (Added, Removed, Deleted) carries its entry's ID and shows Undo only on the newest such notice; `edit.undo {entry}` runs only while that entry is still the newest, else says newer changes came after it. An undo removes the Undo buttons of older notices.
- Deleting asks first in a native `dialog.showMessageBox` (security.md §7); the dialog and the notice both say the music files are untouched.
**Consequences.** data-model.md's Undo table gains `playlist_delete`. `undo_log.blob_ref` stays unused. When tag edits and file moves join the log, `edit.undo` dispatches by kind in one place. Whole-playlist snapshots cost about 17 bytes per item per entry: a 20,000-song playlist edited 500 times keeps about 175 MB, and each edit takes about 10 ms. Logging only the changed rows is the upgrade if playlists that large become usual. Undoing an edit restores an item whose track was deleted since as a ghost without `ghost_json`; that cannot happen until tracks are deleted (`LibraryRepo.removeTrack`, which writes `ghost_json` first).

## ADR-077 — Save Up Next as a playlist (milestone 1.6)

**Context.** ADR-043 registered `queue.saveAsPlaylist` with a disabled button. Which tracks it saves and how it is named are unspecified.
**Decision.** It saves what Up Next shows, in order: the current track, then the manual queue, then the upcoming context (`Player.upNextTracks`). The panel button opens the name dialog prefilled with "Up Next, <medium date>"; the command takes an optional `name` and uses that default when it is absent (CLI and palette). An empty Up Next is an error (`QUEUE_EMPTY`). The result is a notice; the view does not change, so playback is undisturbed.
**Consequences.** The button is enabled whenever something is loaded or queued.

## ADR-078 — M3U8 export (milestone 1.6)

**Context.** phase-1 §1.6 asks for M3U8 "with paths relative to the playlist file"; naming.md covers library paths, not playlist files.
**Decision.** `playlist.export` asks for the file in a native save dialog (default `<Music>/<sanitized name>.m3u8`, overwrite confirmation on, which Linux leaves off by default), the only place it writes (security.md §9: a path the user chose). A chosen name not ending in `.m3u8` or `.m3u` is refused with an error notice, so a mistyped name can never replace a song. Content: UTF-8 without BOM, LF, `#EXTM3U`, `#PLAYLIST:<name>`, then per song `#EXTINF:<seconds or -1>,<artists - title>` and its path relative to the file with `/` separators; a path on another Windows drive is absolute (with `/`). Control characters in names and tags become spaces, so metadata can't start a line; a path starting with `#` gets `./`; a file name containing a line break, and items whose track is gone, are skipped and counted in the notice. Written atomically, mode 0644 (meant for other players). The suggested file name replaces `/\:*?"<>|`, trims trailing dots and spaces, avoids Windows reserved names and is at most 120 characters.
**Consequences.** M3U8 import is Phase 3 (3.1 file adapters).

## ADR-079 — The playlist view reuses the track table (milestone 1.6)

**Context.** A playlist can hold a track twice, but 1.3's `TrackTable` keys rows, selection and focus by track ID (ADR-010). The milestone reuses it rather than forking it.
**Decision.**
- `TrackTable` takes optional `keys` (row identities: a playlist's item IDs) beside `ids` (the track of each row). Selection, focus and React keys use `keys`; commands get the tracks of the selected rows. Without `keys` nothing changes.
- An optional `edit` makes the table a playlist's: rows drag within it with a drop line (`data-drop` on `track-row`) and an item-ID type, songs dropped from elsewhere are inserted at the line (or appended), Alt+↑/↓ move the selection past the neighbour, Delete removes, and the row menu adds Move up, Move down and Remove from playlist. Each is a `playlist.*` command. A playlist is not sortable: its order is the user's.
- An item whose track left the library (track ID null, ADR-076) or whose file is missing is row track 0, shown as "Song not in your library right now" (`data-missing`), and is never played, fetched or matched by type-ahead; its menu has only the playlist's entries. A missing file's song comes back when the file does.
- Playing a playlist as a context (its menu, Browse `{kind: 'playlist'}`) leaves out tracks that are gone or missing, like every other list.
- Dialogs (create, rename, save Up Next) are UI state (`PlaylistNameDialog`); what they do are commands. "Add to playlist" is a submenu of song and collection menus: "New playlist…", then the 25 most recently changed playlists, since a menu is not virtualized (CLAUDE.md). Any playlist takes songs dropped on it in the sidebar; a searchable picker can join with the palette (5.2).
- Alt+↑/↓ and Move up/down move the selection past the row above its first row or below its last. Removing moves focus to the row that takes the removed rows' place.
**Consequences.** The playlist page and Songs share selection, type-ahead, columns and drag code. Smart and linked playlists (4.5, 3.6) can render through the same table without `edit`.

## ADR-080 — The net client runs on Electron's `net.request`

**Context.** security.md §4 makes `src/main/net` the only HTTP client in main and asks for every redirect hop to be checked. Electron 45.7.0 offers `net.fetch`, `net.request` (`ClientRequest`) and Node 24.23's global `fetch` (undici). Checked against the pinned binary with a local server: `net.fetch(url, { redirect: 'manual' })` rejects with "Redirect was cancelled", so the client never sees the `Location`; `redirect: 'error'` rejects too. `net.request` with `redirect: 'manual'` emits `redirect` with the status and absolute target, and `abort()` then ends it cleanly. Node's fetch returns the 3xx with `redirect: 'manual'`, but it ignores system proxy settings (PAC, GNOME/KDE, WinINet), and the `NODE_OPTIONS` fuse is off, so `NODE_USE_ENV_PROXY` cannot be set. It also trusts only Node's bundled CAs unless code loads the system store; that alone would be fixable, the proxy gap is not.
**Decision.** The production transport is `net.request` on Chromium's network stack, in its own in-memory session (`nusic-net`, no `persist:`), with `credentials: 'omit'`, `cache: 'no-store'` and `redirect: 'manual'`. On `redirect` it aborts and returns the 3xx with its target; the client re-checks the target and issues the next hop itself. The transport is an injected function (`Transport`), so unit tests use a scripted one and never touch the network. The lint rule covers main, utility and shared code outside `src/main/net`. It bans `node:http`, `https`, `http2`, `net`, `tls`, `dgram`, `dns` and `undici` (as imports, `require()` and `import()`), the globals `fetch`, `WebSocket` and `EventSource`, any member named `fetch`, `net`, `downloadURL` or `resolveHost`, destructuring `net`, and the evasions `createRequire` and computed `import()`/`require()`.
**Consequences.**
- System proxies and corporate CAs work without settings. No cookies are sent, and a `Set-Cookie` is not kept (checked: a second request carried no cookie). The session shares nothing with the windows' session.
- Chromium adds `Accept-Language`, `Accept-Encoding` and `Sec-Fetch-*` headers and decodes compressed bodies, so `bytes_in` and the size caps count decoded bytes. That bounds compression bombs.
- For sniffable types (no `Content-Type`, or `application/octet-stream`) Chromium holds the response until it has enough bytes to sniff. The per-attempt timeout covers headers and body, so this only matters for streams that trickle.
- The real transport was exercised once against a local server (redirect, UA, cookies, POST body, abort before headers and mid-body, refused connection) from a scratch harness, not in CI: the net client is not wired into the running app until 2.1 needs it.
- The 127.0.0.1 OAuth listener (3.4) and the LAN remote (5.5) will need a narrow exemption from the lint ban for `node:http`, with their own ADR.

## ADR-081 — Tool versions switch through a pointer file

**Context.** phase-2 §2.1 asks for `userData/tools/<name>/<version>/` with an atomically switched `current` pointer and the previous version kept for rollback. A symlink needs a privilege or Developer Mode on Windows, and a junction cannot be replaced atomically (renaming over a directory fails).
**Decision.** Each install (`yt-dlp`, `ffmpeg`, `deno`; ffprobe lives in the ffmpeg install) has `<version>/` with its files, `<version>.pin.json` beside it (not inside, so the tree holds only the tool's files), and `current.json` = `{ current, previous }`, written to a temp file, fsynced and renamed over the old one. Version names match `^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$` and may not end in `.json` or `.tmp`, so a pointer can never leave the install folder. The pin is zod-checked: relative `/` paths without `.`, `..`, empty segments, backslashes or drive letters, unique paths, 64-hex hashes, and every executable listed in `files`. Activating a version keeps the one it replaced as `previous` and deletes every other version and pin; rollback swaps the two.
**Consequences.** One rename switches versions on every OS. A torn or edited pointer or pin reads as "not installed" or "damaged", never as a path. Two versions of yt-dlp take about 190 MB. Download, extraction and consent are 2.1's job; this layer only records and switches what is already on disk.

## ADR-082 — Import URL screening details

**Context.** security.md §4 refuses import URLs that resolve to loopback, private (RFC 1918, ULA), link-local, CGNAT or multicast addresses unless local sources are allowed. It does not say what "allowed" covers, how literal addresses in unusual spellings are handled, or what happens to credentials in the URL.
**Decision.**
- Parsing is the WHATWG URL parser, which turns decimal, octal and hex IPv4 forms (`2130706433`, `0177.0.0.1`, `0x7f.1`) into dotted quads and IDN into punycode. The screened, normalized `href` is what the tool receives, never the raw string.
- Refused unless `network.allowLocalSources` is on: 127/8, 10/8, 172.16/12, 192.168/16, 100.64/10, 169.254/16, `::/96` (`::1` and the deprecated IPv4-compatible form), `fc00::/7`, `fe80::/10` and the deprecated `fec0::/10`.
- Refused always, even with local sources: `0.0.0.0/8` and `::` (unspecified), `224/4` and `ff00::/8` (multicast) and `240/4` (reserved and broadcast). None is a valid HTTP destination. This is stricter than §4, which lets the setting lift multicast too.
- Every IPv4 range also applies in its IPv4-mapped (`::ffff:a.b.c.d`, via `net.BlockList`), IPv4-translated (`::ffff:0:a.b.c.d`), NAT64 (`64:ff9b::/96`) and 6to4 (`2002::/16`) forms. The local-use NAT64 prefix `64:ff9b:1::/48` (RFC 8215) is local as a whole.
- A name is resolved with the system resolver (`getaddrinfo`, as yt-dlp's Python will), and every returned address must pass. A name that does not resolve within 5 s is refused; `getaddrinfo` cannot be cancelled, so the lookup is abandoned, and it holds a libuv thread until the OS gives up. Offline mode refuses to resolve.
- URLs with a user name or password are refused outright. `https://youtube.com@127.0.0.1/` would otherwise read as YouTube.
- Known extractors match a domain or its true subdomains (`*.bandcamp.com`); lookalikes, trailing-dot hosts and IDN homoglyphs are "Other (experimental)".

**Consequences.** Two residual gaps for the maintainer, both outside what Nusic controls before yt-dlp runs: screening happens at confirmation time and yt-dlp resolves the name again, so DNS rebinding between the two is not prevented; and only the first URL is screened, while yt-dlp's generic extractor follows HTTP redirects, so an "Other" URL on a public host can redirect to a local address. yt-dlp has no option to pin or restrict destination addresses. Security.md threat 9 does not mention either; "Other (experimental)" URLs already need a per-URL confirmation. Bandcamp custom domains count as "Other".

## ADR-083 — Tool trees are verified on a worker thread

**Context.** ADR-029 requires verifying the whole yt-dlp tree (about 150 files, 96 MB) off the main thread before the first spawn in each session, and asks for the cost to be measured.
**Decision.** `src/main/tools/tree.ts` holds manifest creation and verification and is also the worker entry, built as `out/main/tool-verify.js`; it imports only `node:` modules, so tests run the same file as a worker through Node's type stripping. It walks the tree with `lstat`, fails on any symlink, special file, unlisted file, missing file or size mismatch before hashing anything, then hashes every file (opened with `O_NOFOLLOW` where the OS has it). `verifyTreeOffThread` starts a `worker_threads` Worker, validates its reply with zod, and fails closed on a crash, an exit without a reply or a 120 s timeout. `ensureVerified` remembers a pass per install and version for the session and never caches a failure. A worker thread, not a utility process: the work reads files and hashes bytes, it parses nothing untrusted, and a worker needs no extra process or IPC channel. Single-binary installs (Deno, an ffmpeg build) are one-entry trees and use the same check; 2.1 should run it at launch for them, as security.md §3 says, and before the first spawn for yt-dlp.
**Consequences.** Measured on an i7-9700K (no SHA extensions) with NVMe/btrfs, 150 files, 96.8 MB (one 40 MB, two 15 MB, ten 2 MB, 137 × 50 KB): creating the manifest takes 226–236 ms; verifying through the worker, start-up included, takes 286–288 ms warm and 302–312 ms with each file dropped from the page cache first (`dd iflag=nocache`). Hashing runs on one thread at about 420 MB/s, so CPUs with SHA extensions will be faster. Windows is not measured. Reproduce with `NUSIC_PERF=1 TMPDIR=<a disk folder> npm test -- src/main/tools/tree.test.ts --silent=false` (`NUSIC_PERF_COLD=1` for the cache drop).

## ADR-084 — The ownership rule: root-owned all the way up, Program Files on Windows

**Context.** security.md §3 accepts a binary Nusic did not install only if "the file and its directory" are not writable by the current user. A user who can write any folder higher up can rename the binary's folder and put another in its place, and a binary reached through a symlink is only as safe as its target.
**Decision.** "System-provided" is read as "only the system can change it". On POSIX the binary is resolved with `realpath`, and the resolved file and every folder up to `/` must each be owned by root, not world-writable (sticky folders such as `/tmp` included), not group-writable unless the group is root's, and not writable by us per `access(W_OK)` (ACLs). So a file in another account's `~/bin` is refused too, since that account could replace it. Running as root refuses everything. The resolved path is what gets spawned, so swapping the symlink later changes nothing. On Windows, ACLs are not inspected: Node's `access` only sees the read-only attribute, parsing `icacls` output is locale-dependent, and a write probe would write outside userData. Instead a binary is accepted only inside Program Files: `%ProgramFiles%`, `%ProgramFiles(x86)%` or `%ProgramW6432%`, each counted only if it has the shape `X:\Program Files` or `X:\Program Files (x86)`, so an environment override cannot point it elsewhere, and never inside the user's profile. The Windows folder is not trusted: standard users can write some of its subfolders (`Temp`, `Tasks`, `tracing`, `System32\spool\drivers\color`), and no tool Nusic needs lives there.
**Consequences.** Stricter than the spec's wording. Homebrew and Linuxbrew binaries (owned by the user), Debian's group-`staff` `/usr/local`, and on Windows winget, Scoop and Chocolatey installs, are refused with a reason Diagnostics can show, so those users get the managed tools. An installer that loosened ACLs under Program Files is trusted; checking ACLs through Win32 APIs would need a native module, which is a dependency question for the maintainer.

## ADR-085 — Three additions to the tool environment

**Context.** ytdlp-runner.md §2 builds the tool environment from scratch. On Windows a process started without `SystemRoot` cannot initialize Winsock or the system crypto provider, so Python (yt-dlp) and Deno fail in confusing ways. ADR-029 asks 2.1 to make sure the yt-dlp tree never changes under itself, for example through Python bytecode caches. A system yt-dlp is a Python script, and with `HOME` set to `userData/toolhome` Python would add the user site-packages under it to `sys.path` and run any `.pth` file there, code nobody verifies.
**Decision.** `toolEnv()` adds `SystemRoot` (the system's own value) on Windows, and `PYTHONDONTWRITEBYTECODE=1` and `PYTHONNOUSERSITE=1` everywhere. None is a secret or a user setting. The minimal system `PATH` is `/usr/local/bin:/usr/bin:/bin`, or `System32` and the Windows folder. ytdlp-runner.md §2 lists the additions.
**Consequences.** 2.1 must still confirm that a real run of the unpacked build leaves its tree unchanged (ADR-029); the bytecode switch only removes the most likely cause.

## ADR-086 — Discovery rules the spec leaves open

**Context.** phase-2 §2.1 orders discovery as managed, user-configured path, then `PATH`, and asks for the version. It does not say whether a managed binary is run to read its version, whether the ownership rule applies to a configured path, or how `PATH` entries are treated.
**Decision.**
- A managed binary's version is the installed version from `current.json`, and discovery does not run it. A managed tool runs only after `ensureVerified` passes (ADR-083).
- A configured path must be absolute, and like a `PATH` hit it must pass the ownership rule (ADR-084). Neither is hash-pinned, so the safer reading treats both alike. The alternative, pinning a configured binary's hash when the user picks it, is the maintainer's call.
- Relative and empty `PATH` entries are skipped, since they resolve against the working directory. On Windows only `<name>.exe` is considered: `.bat` and `.cmd` would need a shell.
- The first acceptable candidate wins; refused ones are returned with a reason for Diagnostics.
- The version flag is `--version` for yt-dlp and Deno, and `-version` for ffmpeg and ffprobe, which reject `--version` (banner on stderr, exit 8 for ffmpeg and 1 for ffprobe; checked with n9.1). It runs with an argument array, `shell: false`, `windowsHide`, the scrubbed environment and `userData/toolhome/tmp` as its working directory. On a 10 s timeout or past 256 KB of output the whole process tree is killed: on POSIX the probe leads its own process group and gets `SIGKILL` on `-pid`; on Windows `taskkill /T /F` (`src/main/tools/kill.ts`, which the downloads runner can reuse). The Windows path is untested.

**Consequences.** A user's custom ffmpeg build in their home folder is refused until it is installed somewhere they cannot write. The tool-path settings, consent and Diagnostics arrive with 2.1; discovery takes the configured path as an argument.

## ADR-087 — Net client behavior

**Context.** security.md §4 asks for timeouts, jittered backoff, response-size caps and Network Activity, without numbers.
**Decision.**
- Hosts match the registry exactly (no subdomains), per declared purpose, HTTPS on the default port only, with no credentials in the URL. The fragment is dropped.
- The registry holds the hosts the net client contacts. services.md's opening line says every host Nusic or its tools contact is in "the net client's allowlist", but the yt-dlp rows (YouTube, SoundCloud, Bandcamp, Internet Archive, SponsorBlock) are child-process traffic, which security.md §4 keeps outside the client and logs per invocation. Allowlisting them in the client would let main fetch YouTube directly, which ADR-012 rejected. So they are left out, and the known extractors live in a separate list for import screening. `services.test.ts` checks the registry against every services.md row that is not yt-dlp traffic.
- Redirects are followed only for GET and HEAD, at most 5 hops, each re-checked as above. `Authorization`, `Cookie` and `Proxy-Authorization` are dropped when a hop changes origin.
- Defaults: 30 s per attempt (headers and body), a 5 MB body cap (callers raise it for tool downloads), and 3 retries.
- A 429 is retried for any method. A 5xx, a timeout or a network error is retried only for methods other than POST.
- The wait is `step/2 + random·step/2` with `step = min(30 s, 1 s·2ⁿ)`, and never less than `Retry-After`. A `Retry-After` beyond 30 s ends the request with `NET_RATE_LIMITED` and `retryAfterMs`, so the caller's rate budget can pause the source instead of holding a request open.
- Offline mode is checked before every attempt, so it also stops retries.
- The User-Agent is `Nusic/<version> (+<REPO_URL>)` from `constants.ts`, and callers cannot override it.
- `net_log` gets one row per exchange, each retry and each redirect hop included: time, host, purpose, request body bytes, decoded response bytes and status (null when none arrived). Requests refused before sending leave no row, since nothing left the device; they are logged as warnings with host and purpose. The table keeps the newest 5,000 rows.

**Consequences.** Network Activity shows every hop and retry honestly. Per-service politeness (MusicBrainz at 1 request/s, AcoustID at 3/s) belongs to each integration. The GitHub row in services.md lists `objects.githubusercontent.com`; 2.1 must confirm where release downloads redirect today (possibly `release-assets.githubusercontent.com`) and add any new host to services.md and the registry together, which `services.test.ts` enforces.

## ADR-088 — Timing budgets in CI allow twice the reference time

**Context.** testing.md §8 sets budgets on a 6–8-core reference desktop. GitHub's shared runners time the short-CJK substring scan at 17–21 ms; the dev machine times it at 9 ms against a 16 ms budget. CI failed on hardware, not code.
**Decision.** `search.test.ts` asserts each budget times 2 when `CI` is set, and the plain budget everywhere else. Budgets are still met and recorded on the dev machine (STATUS.md). Statements are judged by their median.
**Consequences.** CI catches a regression of 2× or more; smaller ones show up in local runs. If a query stops meeting its budget locally, architecture.md §1 moves it to a read-only connection in a worker thread.

## ADR-090 — GitHub release downloads redirect to release-assets.githubusercontent.com

**Context.** ADR-087 asked 2.1 to confirm where GitHub release downloads redirect. services.md listed `objects.githubusercontent.com`. phase-2 §2.1 also names gyan.dev as the Windows ffmpeg alternative, which had no exact host.
**Decision.** Checked in December 2026: `github.com/<repo>/releases/download/<tag>/<asset>` answers 302 to `release-assets.githubusercontent.com` for yt-dlp, yt-dlp-nightly-builds, FFmpeg-Builds and Deno; `objects.githubusercontent.com` no longer appears. The registry and services.md list `github.com`, `api.github.com` (latest-release lookups) and `release-assets.githubusercontent.com`, with purposes `tool-download` and `update-check`. gyan.dev is `www.gyan.dev` only, for the same two purposes, and its services.md row replaces the generic "ffmpeg builds" row.
**Consequences.** If GitHub moves assets again, installs fail with a refused redirect (visible in Network Activity) until the registry and services.md change together; `services.test.ts` keeps them in step.

## ADR-091 — A zip reader on the standard library

**Context.** yt-dlp, Deno and the Windows ffmpeg builds ship as zip archives. Node has no zip reader, rule 8 asks before adding a dependency, and security.md demands safe extraction.
**Decision.** `src/main/tools/zip.ts` reads the central directory and inflates entries with `node:zlib`. It refuses multi-disk and zip64 archives, trailing data, encryption, methods other than stored and deflate, symlinks and other special entries, names that are not printable ASCII, absolute paths, `..`, backslashes, drive letters, NTFS streams, Windows reserved names, case-insensitive duplicates, a local header that disagrees with the central directory, and a wrong CRC or size. Limits: 2,000 entries, 1 GiB in all, 512 MiB per file. Only entries the source maps to a target are written, each with `wx` so nothing is overwritten. Executable bits come from the Unix mode only.
**Where it runs.** In main: the central directory is parsed in JS and entries are inflated by `node:zlib` streams on libuv's thread pool, so main is not blocked. architecture.md §1 keeps untrusted bytes out of main; these bytes are the publisher's, accepted only after their SHA-256 matches the published checksum, and are the program Nusic then runs, so a utility process would add no protection against a malicious archive. Flagged for the maintainer.
**Consequences.** No new dependency. Archives with non-ASCII names or zip64 are refused; none of today's sources use them. A source that starts to needs this reader extended.

## ADR-092 — Tool sources, assets and sizes

**Context.** phase-2 §2.1 names the projects but not assets, checksum formats or how "latest" is found.
**Decision.**
- The newest release comes from `api.github.com/repos/<repo>/releases/latest`; for FFmpeg-Builds, the newest of the last ten releases tagged `autobuild-*`, never the rolling `latest`. The tag must match `^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$`, and the download is the versioned `releases/download/<tag>/<asset>` URL.
- yt-dlp: the platform's unpacked build (ytdlp-runner.md §7), checked against `SHA2-256SUMS`; stable from `yt-dlp/yt-dlp`, nightly from `yt-dlp/yt-dlp-nightly-builds`. Executable names were read from each archive's central directory.
- Deno: `deno-<triple>.zip`, checked against its `.sha256sum`.
- ffmpeg on Windows: yt-dlp's FFmpeg-Builds `win64`/`winarm64` **gpl-shared** build (about 92 MB against 206 MB static), checked against `checksums.sha256`. Only `bin/*.exe` and `bin/*.dll` are kept, minus `ffplay.exe`. The gyan.dev alternative is the essentials release build, its version from `/ffmpeg/builds/release-version`, checked against its `.sha256`, x64 only.
- The checksum file is fetched first (256 KB cap). The archive's size cap is the source's known maximum. Displayed sizes are constants measured from the December 2026 releases.
- "Deno is the largest download; say so": the page and the consent dialog name whichever managed tool is largest on this platform. On Linux that is Deno; on Windows it is ffmpeg.

**Consequences.** Sizes drift as releases grow, so they read "about". The Windows sources are untested on Windows.

## ADR-093 — Consent: a native dialog, and the Tools page as 2.1's first-run flow

**Context.** phase-2 §2.1 asks the first run to explain each tool and install only on confirmation. security.md §7 wants consent screens no theme can restyle. Onboarding arrives in 7.6 and the import sheet is a placeholder until 2.5.
**Decision.** Download tools (`#/tools`, in the app menu) explains each tool's purpose, source, license and size, and names the largest download. Installing asks in a native `dialog.showMessageBox` with the same facts and the checksum-only note. Consent is asked whenever no managed install exists, whatever the command (install, update or reinstall). Updating or reinstalling a tool already agreed to does not ask again, nor does opt-in auto-update. Offline mode refuses before the dialog. `tools.*` commands come from the palette, keybindings, menus and tray only, never from the CLI, deep links or the remote.
**Consequences.** 2.5 should open Download tools when an import needs a missing tool, and 7.6's onboarding can link to it. The `[manual]` exit criterion reviews this page and the dialog.

## ADR-094 — Install, update and rollback rules

**Context.** The spec asks for install, update, verify and rollback with a daily notify-only check, without details.
**Decision.**
- Install: download into `tools/.staging/<uuid>` (wiped at startup), check the SHA-256 before unpacking, unpack, write the manifest, run each executable's version command, verify the tree again afterwards (ADR-029), then move it into `tools/<name>/<version>/`, pin it and switch `current.json`. Any failure leaves the active version untouched.
- Reinstall installs the newest release. Reinstalling the active version sets its folder aside, moves the new one in, and puts the old one back if that move fails.
- Rollback switches to the previous version and holds back the version rolled away from, so the check does not offer it again. A newer release clears the hold.
- The update check runs a minute after launch and then hourly, acting at most once per 24 h (the page can force it). It looks only at managed installs, notifies once per new version and, with auto-update on, installs it. A failed auto-update notifies and keeps the current version.
- Managed Deno and ffmpeg are verified at launch; yt-dlp's tree before each session's first spawn.

**Consequences.** Two versions per tool stay on disk. An install in progress blocks a second one for the same tool (`TOOL_BUSY`). Switching yt-dlp from nightly to stable offers stable's newest release as an update even though its version is older; that is the channel change the user asked for. "Every YouTube-related error offers Update yt-dlp" needs the runner's errors, so it lands with 2.2 and 2.7 on top of the `tools.update` command.

## ADR-095 — A chosen tool file is a hidden setting, set only through main's file dialog

**Context.** Discovery takes a user-configured path (ADR-086). ADR-032 keeps file paths out of renderers, and the setting registry sends every value to the UI.
**Decision.** `defineSetting` gains `hidden`. `tools.paths` is hidden: `settings.getAll` and `settings.changed` leave it out, and `settings.set` and `settings.reset` refuse it over IPC. Only `tools.choosePath` sets it, through main's native open dialog, after the file passes the ownership rule and reports a version. `tools.clearPath` removes it. The UI sees display paths from `tools.status` only.
**Consequences.** Amends ADR-032: Download tools and Diagnostics show each tool's full display path (home as `~`), as phase-2 §2.1 asks; they are still display-only. A theme or a compromised renderer cannot point Nusic at a binary. A user whose ffmpeg sits in a folder they own (a build in their home folder, Homebrew on Apple Silicon) is refused, as ADR-086 already accepted.

## ADR-096 — ffmpeg on Linux and macOS is the system's

**Context.** phase-2 §2.1 recommends the distro package on Linux and says nothing about macOS, which is best-effort.
**Decision.** Nusic does not install ffmpeg on Linux or macOS. On Linux the page reads `/etc/os-release` (`ID`, `ID_LIKE`) and shows the matching command: `pacman -S ffmpeg`, `apt install ffmpeg`, `dnf install ffmpeg-free` or `zypper install ffmpeg`, or a generic line.
**Consequences.** On macOS, Homebrew's ffmpeg under `/opt/homebrew` is user-owned and refused by the ownership rule, so macOS has no usable ffmpeg yet. A managed macOS build or a Homebrew exception is the maintainer's call.

## ADR-097 — Checksums only, no signatures

**Context.** yt-dlp publishes `SHA2-256SUMS.sig`; checking it needs an OpenPGP library, which needs approval (phase-2 §2.1).
**Decision.** No OpenPGP library. Every download is checked against the SHA-256 its project publishes in the same release, fetched over TLS from the same host. Download tools and Diagnostics both say "Signatures are not checked."
**Consequences.** This catches corrupt or swapped downloads, not a compromised release. Signature checks for yt-dlp are the maintainer's decision.

## ADR-098 — ADR-029 holds on Linux: running the unpacked yt-dlp leaves its tree intact

**Context.** ADR-029 and ADR-085 asked 2.1 to confirm that a real run of the unpacked build does not change its own tree.
**Decision.** `npm run test:net` installs yt-dlp 2026.12.12 (148 files) and Deno 2.9.9 into a temp userData, runs `--version` and `--help`, and verifies the tree again: unchanged. Measured on the dev machine (Linux x64): install yt-dlp 2.0 s, Deno 1.6 s; first tree verification 285 ms, again after running 280 ms; `yt-dlp --version` median 340 ms.
**Consequences.** Windows is unconfirmed (the `[local]` criterion). If its build writes `__pycache__` or similar, the tree check will refuse it there.

## ADR-099 — The yt-dlp flag contract test

**Context.** Rule 9 and phase-2 want the runner's arguments checked against the pinned binary's `--help`, in CI without network.
**Decision.** `src/main/tools/ytdlp-flags.ts` lists every flag ytdlp-runner.md uses. CI checks the list against `tests/fixtures/ytdlp-help.txt`, recorded from yt-dlp 2026.12.12. `npm run test:net` checks the live binary it just installed, and `NUSIC_RECORD_HELP=1` re-records the fixture. test:net drives the real tool manager and net client through a Node `fetch` transport with a generic User-Agent, since Electron's `net` is not available under Vitest; the host registry and redirect checks still apply.
**Consequences.** The 2.2 runner must build its arguments from `YTDLP_FLAGS` so the contract covers them. Re-record the fixture when the pinned version moves.

## ADR-100 — How CI tests yt-dlp: a fake that replays captured output

**Context.** CI must never contact YouTube or any other site, and testing.md §5 prescribes fake tools in `tests/fixtures/fake-tools/` that replay captured output. CI runs on Linux and Windows, and Windows is first-class.
**Decision.** One replayer, `yt-dlp.mjs` (Node built-ins only), picks a scenario from `nusic-<name>` in the URL and replays `out`, `err`, `audio`, `sleep` and `exit` lines; `sleep` runs in a child process so a cancel must kill a real tree. Its launchers run it on the Node.js whose path `install.ts` writes to `yt-dlp.node`, since the tool env drops the user's PATH: a 3-line sh script on POSIX, and on Windows `launcher.cs`, compiled once per test process by the `csc.exe` of the .NET Framework 4 that ships with Windows 10 and 11 (Node will not spawn a `.cmd` without a shell, so a real `.exe` is needed). The scenarios come from yt-dlp 2026.12.12 resolving and downloading one CC0 recording, "Prelude Op. 28 no. 14" from the Internet Archive item `musopen-chopin` (Musopen, CC0 1.0), plus a captured 404; `stall`, `slow-pp`, `live` and `playlist` are edited from those captures. E2E installs the fake as a real managed yt-dlp (pin, manifest, tree verification); ffmpeg is real: the system one on Linux, and on Windows Chocolatey's build copied in as a managed install, since it sits outside Program Files. `npm run test:net` runs the same runner code against the installed yt-dlp on that recording (resolve, download, tag, file, a 404) and `NUSIC_RECORD_YTDLP=1` re-records `ok.resolve` and `ok.download`. The committed `ok.resolve` keeps a hand-picked list of fields from the raw `-J` output; the recorder writes only the fields `ResolveSchema` parses, so a re-recorded file is smaller. Neither keeps the raw output, which carries the site's session cookies. The audio stays in a temp folder. ESLint now lets `tests/**/*.mjs` spawn, as `tests/**/*.ts` already could.
**Consequences.** The Windows launcher was checked under Wine (argument quoting, exit code, environment), not on Windows itself; the first Windows CI run is its real test. Re-record when the pinned yt-dlp moves.

## ADR-101 — Runner arguments: where 2.2 departs from ytdlp-runner.md §1

**Context.** Running the spec's download arguments against yt-dlp 2026.12.12 showed one bug, and the slice needs less than the full list.
**Decision.** (1) The match filter is `!is_live & live_status!=?is_upcoming`: without `?`, an item with no `live_status` (the Internet Archive, most non-YouTube sites) is skipped and yt-dlp still exits 0. ytdlp-runner.md is corrected. (2) Resolve adds `--no-playlist`, so a watch link that also names a playlist resolves to its video. (3) No `--write-thumbnail` until 2.4 uses thumbnails. (4) Without Deno, `--no-js-runtimes`, so yt-dlp never picks up an unvetted `deno` from PATH; Deno is required only for YouTube and YouTube Music links. (5) MP3 V0 always (no options until 2.5), `--max-filesize 1G`, `--socket-timeout 30` on every call. (6) `NUSIC_PP` lines arrive on stderr and the others on stdout; both are parsed. Paths yt-dlp prints are ignored: the pipeline enumerates staging.
**Consequences.** Everything else matches §1, and every flag is in `YTDLP_FLAGS` (ADR-099).

## ADR-102 — The 2.2 download job is in memory, one at a time; 2.3 replaces it

**Context.** 2.3's job system and rate budget do not exist yet, and the brief forbids pulling them forward.
**Decision.** `src/main/downloads/service.ts` runs one job at a time (`DOWNLOAD_BUSY` otherwise), keeps it in memory, and emits `downloads.changed`. Stages: resolving, downloading, postprocessing, tagging, filing, indexing, then done, failed or canceled. Staging is `userData/staging/<job id>/` with `.tmp` inside, removed when the job ends; the whole staging folder is cleared at launch, and a running job is killed at quit. Cancel applies until filing starts. No retries, no persistence, no queue UI.
**Consequences.** 2.3 replaces the service with persisted jobs, the queue and the rate budget, and keeps the runner, filing and stage names.
**Status.** Superseded by ADR-114 (milestone 2.3).

## ADR-103 — 2.2 tags with an ffmpeg stream copy; 2.4's TagWriter replaces it

**Context.** §2.2 needs title and artist; the TagWriter is 2.4 (ADR-009).
**Decision.** After a check that the staged file starts like an MP3, ffmpeg copies the audio stream (`-c copy -map_metadata -1`) and writes title and artist as ID3v2.4 with no ID3v1. The Xing/LAME header and gapless values survive (checked). Title and artist come from structured fields first (`track`, `artists`), then `title`, the channel without " - Topic", and the uploader; no title parsing yet. The file is named `{artist}/Singles/{title}.mp3` (naming.md, singles row) and a `track_sources` row records its source.
**Consequences.** No album, cover, MusicBrainz or naming template until 2.4. The uploader stands in for the artist on sites without structured fields (the test track files under `aaron@musopen.org`).
**Status.** Superseded by ADR-120 (milestone 2.4).

## ADR-104 — The legal notice shows at the first download until onboarding exists

**Context.** CLAUDE.md asks for a one-time notice at first run; the notice is part of 7.6's onboarding.
**Decision.** Until 7.6, the first `downloads.start` shows the notice in a native dialog: downloading may conflict with site terms or copyright law, which sources permit downloads, and that Nusic never circumvents DRM or downloads from streaming services. Declining starts nothing. Accepting sets the hidden setting `downloads.noticeAccepted`, which only main can set (ADR-095).
**Consequences.** 7.6 moves the notice into onboarding and sets the same setting.
**Status.** Done in ADR-513: onboarding asks the same notice through `downloads.notice`; the first download still asks if it was never accepted.

## ADR-105 — What the 2.2 slice accepts, and where it sends the user

**Context.** §2.5 adds "Other (experimental)" sites with a per-URL confirmation, playlists and options; the slice is one item.
**Decision.** Only YouTube, YouTube Music, SoundCloud, Bandcamp and the Internet Archive are accepted; any other host (streaming services included) is refused before anything runs. Playlists and live items are refused after resolve. Checks run in this order: URL screen, offline, the native confirmation for a link from outside (ADR-107), legal notice, tools, managed folder, DNS screen; no process starts before all pass. A missing tool returns `TOOL_MISSING`, shows a notice and opens Download tools, where installing asks for consent (2.1). With no managed folder, Library folders opens.
**Consequences.** 2.5 adds the Other confirmation, playlists and per-import options.

## ADR-106 — Sanitizer and filing details naming.md leaves open

**Context.** naming.md §2 lists the steps but not their order or some edge cases.
**Decision.** Control and bidi characters are removed before NFC; a leading dot becomes `_` (the scanner skips dot-folders); a device name is reserved with trailing spaces before its extension (`LPT9 .flac`); truncation is by grapheme to 200 bytes, keeping room for a ` (n)` suffix. Filing reuses an existing folder that differs only in case, checks that every created folder's real path stays inside the root, and claims the final name with a hard link so an existing file is never replaced (a rename after a check where links are unsupported; a copy then link across devices).
**Consequences.** Names are the same on every OS, and a library moved between them stays valid.

## ADR-107 — A link from outside is confirmed in a native dialog before it downloads

**Context.** security.md §4 makes the import sheet the confirmation for a URL that arrives by deep link; §7 says deep-link confirmations must be native or in a closed shadow root, because a theme can restyle the sheet.
**Decision.** Main remembers every URL that arrives by deep link or command line. When `downloads.start` gets one of them, unchanged, main asks "Download this link?" in a native dialog showing the URL (Cancel is the default) before anything else runs. Declining starts nothing and asks again next time; a link the user typed or edited asks nothing extra.
**Consequences.** Both rules hold. 2.5 keeps this for deep links, the clipboard and drops when it builds preview cards.

## ADR-108 — What proves the YouTube path of the 2.2 slice

**Context.** §2.2 names one YouTube URL. The brief allows real-site downloads only of public-domain or CC0 recordings. There is no YouTube video known to be CC0, so no YouTube audio is downloaded.
**Decision.** CI proves the whole slice with the fake yt-dlp (ADR-100). `npm run test:net` downloads, tags and files the Internet Archive CC0 recording, and resolves one YouTube video (`jNQXAC9IVRw`, metadata only) with the managed Deno under the scrubbed tool env, through the same `resolveArgs` and runner: run on 2026-12-16 (Linux), it returned the video and its formats. A YouTube error captured during that run ("This video is unavailable") is now mapped to `UNAVAILABLE`.
**Consequences.** A YouTube audio download through the app is a `[local]` check for the maintainer: paste a YouTube link the maintainer may download, and confirm the MP3 lands under `{artist}/Singles/` with title and artist.

## ADR-109 — yt-dlp runs in Network Activity; offline mode stops a running download

**Context.** security.md §4 asks for each child-process run to be logged with its tool and host, and for offline mode to stop all egress, including running downloads.
**Decision.** Each yt-dlp run (resolve, then download) writes one `net_log` row: the link's host, purpose `yt-dlp`, zero bytes and no status, since the traffic bypasses the HTTP client. Turning offline mode on aborts a job that is resolving or downloading; it ends as failed with `NET_OFFLINE`. Post-processing, tagging and filing are local and finish.
**Consequences.** Byte counts for yt-dlp traffic are not known; Network Activity shows runs, not volumes.
**Status.** Offline mode now sends a running job back to the queue instead of failing it (ADR-114).

## ADR-110 — The download_jobs table: what data-model.md leaves open

**Context.** data-model.md lists the job columns but not queue order, the names shown before a job is done, its log, or how long the history lasts.
**Decision.** Migration 0007 adds `position` (REAL: a move halves the gap, and the queue is renumbered when a gap falls under 1e-6), `title`, `artist`, `error_key` and `log_tail` (the last 20 redacted lines as JSON) to the listed columns, and creates `excluded_sources`. IDs are ULIDs. `stage` mirrors the working status; `options_json` holds `{confirmed}` (ADR-113); `result_track_ids_json[0]` is the track. A status the code doesn't know reads as `failed`. Each state change is one write; progress, speed and ETA are only published to the UI, never written. At launch the history is pruned to the newest 1,000 finished jobs.
**Consequences.** data-model.md shows the columns. `parent_id` stays unused until Phase 3 sessions.

## ADR-111 — The rate budget: a token bucket whose burst counts against the hour

**Context.** services.md gives YouTube a shared 240 requests an hour and every other site its own budget. A token bucket of capacity C refilling at hourly/3600 per second allows C + hourly requests in one hour.
**Decision.** Each bucket holds C = max(1, ⌊hourly/12⌋) tokens and refills at (hourly − C) per hour, so no 60-minute window can exceed hourly (C + rate × 1 h = hourly). Each yt-dlp run (resolve, download) takes one token. YouTube and YouTube Music share a bucket; every other site has its own, all with `downloads.hourlyLimit` (12–300, default 240). At launch each bucket is replayed from the last hour of `net_log` rows with purpose `yt-dlp`, starting empty an hour ago, so quitting never refills it. Job starts against one site are 5–10 s apart with uniform jitter; then `downloads.concurrency` (1–4, default 2) caps each site, and at most 4 jobs run across all sites. A fast-check property (any gaps, any restart) and a simulated 500-job YouTube queue test the bound.
**Consequences.** The replay depends on `net_log` holding an hour of yt-dlp rows; its 5,000-row ring buffer does unless other traffic exceeds about 4,000 rows in an hour. A song costs two requests, so the default allows about 110 songs an hour per site. §2.3 counts resolves and downloads in the budget, but its own example ("about 50 minutes for 200 tracks") assumes one request a song. Nusic takes the stricter, budget reading; raising the default is the maintainer's call (to flag in STATUS.md).

## ADR-112 — When a site asks to slow down, and which failures retry by themselves

**Context.** §2.3 asks for exponential backoff with jitter on a bot check or HTTP 429; ytdlp-runner.md §3 retries after a timeout "if attempts remain" without saying how many.
**Decision.** `YT_BOT_CHECK` and `RATE_LIMITED` pause the site's bucket for step/2 plus a random part of step/2, where step is 5 min × 2^strikes, capped at 2 h. A successful download resets the strikes. The job goes back to its place in the queue with its attempts unchanged, and its error stays as its last message; the site's other jobs still resolving or downloading go back to their places too, rather than hold a slot waiting for a token. `TIMEOUT` and `OFFLINE` are retried up to 3 attempts in all, waiting 30 s × 2^attempt with the same jitter, without holding up the jobs behind them. Every other failure, and anything after filing, ends the job as failed; the user retries.
**Consequences.** A bot check that never clears keeps those jobs queued and tried every 2 h or so; the Downloads view says when. Strikes are kept in memory, so a restart forgets them, though the replayed bucket still applies.

## ADR-113 — The guards before a download, and "Download anyway"

**Context.** §2.3 lists the guards but not their order, the size cap, what "confirm" means for a queued job, or how much free space is enough.
**Decision.** After resolve, in this order:
1. In `excluded_sources` → `skipped_duplicate` (`EXCLUDED`).
2. A known `(kind, source_id)` in `track_sources` → `skipped_duplicate` (`DUPLICATE`). YouTube Music IDs count as YouTube.
3. Over 4 h → `needs_review` (`LONG_ITEM`).
4. Reported size over 1 GiB → `needs_review` (`LARGE_ITEM`). An unknown size asks nothing, and yt-dlp's `--max-filesize` still stops it. The size is what resolve reports, which describes yt-dlp's default format rather than the audio format downloaded; on YouTube it is often absent, so the duration estimate below applies.
5. A lookalike, `downloads.lookalikes` decides: ask → `needs_review`, skip → `skipped_duplicate`, download → go on. A lookalike is a present track with the same normalized title and primary artist and a duration within 3 s.

Retrying a `needs_review` or `skipped_duplicate` job is "Download anyway". It marks the job confirmed, which skips every guard and raises `--max-filesize` to half the free space. "Remember my choice" sets `downloads.lookalikes`. Disk preflight: after `downloads.diskFloorMb` (default 1 GiB) is set aside, the staging and library disks must each hold twice the item. The item's size is its reported size, or its duration × 40 kB/s. If they can't, or anything hits ENOSPC, the job fails `DISK_FULL` and the queue pauses with a notice.
A link that is already queued or downloading is refused at once (`DOWNLOAD_PENDING`): the guards above only see the library.
**Consequences.** A skipped item still costs one resolve token. 2.2's E2E pasted the same link twice and expected two files. It now expects `skipped_duplicate`, then "Download anyway" files "… (2).mp3".

## ADR-114 — Pause, offline mode, quit and recovery

**Context.** ADR-102 kept 2.2's job in memory; ADR-109 failed a running job when offline mode came on. §2.3 asks for jobs that survive a restart and for a global pause.
**Decision.**
- **Pause** is the hidden setting `downloads.paused`, so it outlasts a restart; `downloads.pause` and `downloads.resume` set it.
- **Pause or offline mode** kills jobs that are resolving or downloading, wipes their staging, and puts them back in their place in the queue. Later stages are local and finish. Offline mode no longer fails a job (this supersedes that part of ADR-109).
- **Quit** kills running jobs and leaves their rows as they were. The database closes earlier in the same `will-quit`, so after `stop()` the service writes and publishes nothing; an error there would raise the fatal dialog and block the quit. At launch, staging is wiped. A job caught before filing goes back to the queue and starts over in a fresh folder. A job caught filing or indexing ends `failed` (`INTERRUPTED`), because its file may already be in the library and a second download would duplicate it.
- **Test builds** read `NUSIC_TEST_SPACING_MS` to shorten the start spacing. Release builds ignore it.

**Consequences.** ADR-102 is superseded. An interrupted job's resolve runs again and costs a token. A job caught filing or indexing does not restart, which narrows §2.3's "jobs caught mid-flight restart" (to flag in STATUS.md). Its file may be in the library without a `track_sources` row, so retrying it is not caught as a duplicate.

## ADR-115 — How the Downloads view estimates time

**Context.** §2.3 asks for an honest ETA ("about 50 minutes for 200 tracks").
**Decision.** For each site, the slowest of three limits:
- the budget: 2 × queued + running − tokens left, over the refill rate;
- the spacing: queued × the mean spacing;
- the work: (queued + running) × 30 s ÷ concurrency.

Then two adjustments:
- add the time until a backoff ends;
- never less than the last retry delay plus 30 s.

Sites download side by side, so the view shows the largest, rounded up to whole minutes. While the queue is paused or offline it shows why instead of a time. Below it, one line explains the pacing, and a site that asked to slow down says when it resumes.
**Consequences.** 30 s a song is a guess for a typical song, so long items make the estimate optimistic.

## ADR-116 — What the 2.3 Downloads view covers, and where 2.5 starts

**Context.** §2.3 asks for active, queued and history views. §2.5 builds the import UX.
**Decision.**
- **List:** one list virtualized against the content sheet, in three sections:
  - active: stage, progress, speed, time left;
  - queued: reordered by dragging, or with "Move to top" from the keyboard;
  - history: a failed-only switch, "Open source" through the window-open handler, and "Log" with the last 20 redacted lines.
- **Rows:** carry `data-ui="download-row"` and `data-state=<status>`.
- **Import sheet:** shows the newest job and links to the view.

Not built:
- preview cards, several links at once, per-import options (2.5);
- reordering from the keyboard beyond "Move to top";
- a settings page for the four new settings (6.6). They exist, are validated, and can be set from IPC.

**Consequences.** 2.5 builds on `JobRow` and the downloads store.

## ADR-120 — The TagWriter is the managed ffmpeg until taglib-wasm is approved

**Status.** Superseded by ADR-127 (milestone 2.4): the ffmpeg writer and its tests are gone.

**Context.** §2.4 writes tags through `TagWriter`, and ADR-009 proposes taglib-wasm in a `tagger` utility process. That dependency is not approved (CLAUDE.md rule 8), and 2.2's MP3-only stream copy (ADR-103) can't carry albums, numbers or covers.
**Decision.** `TagWriter` (`src/main/tags/tag-writer.ts`) has one implementation, `createFfmpegTagWriter`, built by one line in `src/main/index.ts`; taglib-wasm replaces that line. Each write resolves symlinks, checks the real path is inside the job's staging folder and writable, checks the first bytes match the extension (MP3, M4A, FLAC, Ogg, Opus) and forces that demuxer with `-protocol_whitelist file`, reads the current tags with ffprobe (JSON, zod), drops the fields Nusic owns and adds the new ones, then stream-copies into `.nusic-tmp-<uuid>-<name>` beside the file with the tags in an ffmetadata file (no tag text on a command line, no length limit), fsyncs, renames over the original and fsyncs the folder. A new cover replaces the pictures; with none, MP3, M4A and FLAC keep theirs. Flags were checked against ffmpeg 9.1's `-h full` (`-id3v2_version`, `-write_id3v1`, `-map_metadata`, `-disposition`, `-protocol_whitelist`; `-write_xing` is left at its default) and are all older than Ubuntu 24.04's 6.1. What the remux does, by format, tested with music-metadata and ffmpeg's packet MD5 in `ffmpeg-tag-writer.test.ts`:
- **Written:** title, album, album artist, track and disc with totals, year, genre, front cover and NUSIC_SOURCE on MP3 (ID3v2.4 TDRC or v2.3 TYER, TRCK/TPOS `n/N`, APIC type 3, TXXX, no ID3v1), FLAC and Ogg/Opus (Vorbis TRACKNUMBER + TRACKTOTAL and so on, a PICTURE block in FLAC, a `METADATA_BLOCK_PICTURE` comment in Ogg and Opus); M4A gets everything but NUSIC_SOURCE. The audio packets are unchanged in all five; MP3 keeps its Xing/LAME header.
- **Can't do, and what Nusic does meanwhile** (each has a test skipped as "pending taglib-wasm"):
  1. *Separate values.* ID3v2.4's null-separated TPE1/TCON, one MP4 `data` atom or one Vorbis field per value: ffmpeg's options hold one value per key. Artists and genres are joined with `; ` in one field; Nusic's scanner splits both on `;` (genres since this milestone), so its library still shows each one, while other players show one string. Test: "stores each artist and genre as its own value" (five formats).
  2. *MP4 custom field* `----:com.apple.iTunes:NUSIC_SOURCE`: the MP4 muxer writes no freeform atoms, and `-movflags use_metadata_tags` would move every tag into QuickTime `mdta` keys. M4A gets no NUSIC_SOURCE; the source stays in `track_sources`. Test: "M4A keeps NUSIC_SOURCE and a freeform atom it did not write".
  3. *Fields ffmpeg doesn't map:* ID3 frames other than text and TXXX, MP4 freeform atoms and FLAC APPLICATION blocks are dropped; TXXX frames and Vorbis comments survive (tested). Downloads come straight from yt-dlp with none of these. Test: "an unknown ID3 frame and a FLAC APPLICATION block survive".
  4. *Ogg Vorbis end trim:* the packets are unchanged, but the Ogg muxer recomputes the last granule position, so the decoded track gains up to one block of padding at the end (372 samples, 8 ms, on the fixture). Opus, MP3, M4A and FLAC decode bit-identical. Only Original downloads from a site that serves Vorbis are affected. Test: "Ogg Vorbis decodes to the same samples".
  5. *A picture already in an Ogg file* is lost when no new cover is given (ffmpeg turns it into a picture stream the Ogg muxer can't write). A download always gives one or has none.
  6. *ReplayGain tags* are not written; §2.4 doesn't ask for them (ADR-124).
- **Not a utility process: a deviation from the spec's text, for the maintainer to acknowledge.** security.md §1 #4 and §8 and architecture.md §1 and §12 put tag writing in a `tagger` utility process. Here ffmpeg and ffprobe parse the file in their own processes, like yt-dlp, and main reads only the first bytes (magic) and ffprobe's JSON (zod); it never parses tags or audio, which is what the rule protects. Spawning stays in the downloads runner's `runTool` (security.md §3), which the writer imports. security.md and architecture.md are left as they are: the `tagger` utility arrives with taglib-wasm and the text is true again.

**Consequences.** The exit criterion "Tag round-trips pass on MP3, M4A, Opus, Ogg Vorbis and FLAC" stays unticked: items 1–4 fail it. Approving taglib-wasm means: add it pinned, write `src/main/tags/taglib-tag-writer.ts` and the tagger utility (ADR-009), change the line in `index.ts`, and un-skip the pending tests. The `; ` joins then become separate values. 2.2's `tagMp3` is gone (ADR-103 is superseded). **Scope (orchestrator review):** the ffmpeg writer only ever edits a file inside its job's staging folder (the `within` check, and downloads are its only caller), where ffmpeg has already parsed the same bytes for yt-dlp's audio extraction, so running it outside a utility process adds no exposure. Editing files in the library is a different case: 4.6's tag editor and any other writer outside staging wait for the `tagger` utility, which needs taglib-wasm approved. They are blocked until then.

## ADR-121 — Download formats, and when the choice is made

**Context.** §2.4 offers MP3 V0 (default) or Original, with V2 and 320 kbps as alternatives, and asks the UI to explain the cost of converting. Per-import options are 2.5.
**Decision.** Two settings: `downloads.format` (`mp3`, `original`) and `downloads.mp3Quality` (`v0`, `v2`, `320` → yt-dlp's `--audio-quality 0`, `2`, `320K`). Original passes no `--audio-format`, so yt-dlp's ExtractAudio keeps the codec (Opus → `.opus`, AAC → `.m4a`); with MP3, a source already in MP3 is copied, not re-encoded (ExtractAudio does this when the codecs match). Each job stores its format in `options_json` when it is queued, so changing the setting never changes queued jobs; jobs from 2.3 read as MP3 V0. The import sheet shows the choice as "Save as" with the explanation; it sets the two settings, and 2.5 turns it into a per-import option. A WAV that Original keeps is filed untagged, since no writer handles WAV. Every download now also passes `--write-thumbnail --convert-thumbnails jpg` (ytdlp-runner.md §1; ADR-101's item 3 is done).
**Consequences.** ytdlp-runner.md §1 shows the quality only with MP3. A queued job keeps a format the user later switched away from, which is what a queue should do.

## ADR-122 — Naming templates: the parser, and a default that tolerates a missing track number

**Context.** naming.md §1 defines the syntax and two defaults. The album default puts `{track:02} - ` outside any optional segment, so an album track with no number (common for YouTube Music songs and for every album item before 2.5) would be named `- Title.mp3`. naming.md is silent on invalid templates, on multi-value fields and on how `{discprefix}` learns the disc count, which yt-dlp doesn't report.
**Decision.**
- The album default is now `{albumartist|artist}/{album}/{discprefix}[{track:02} - ]{title}.{ext}`: the same name when there is a number, `Title.ext` when there isn't. naming.md is updated.
- A singles template, `library.singlesTemplate`, holds the second default. The album template applies when the item has an album.
- `src/shared/naming.ts` parses and renders, so 2.5's live preview matches filing. A template must parse (known fields, balanced braces and brackets, no empty folder, `[` not nested) and end in `.{ext}`, or the setting refuses it. The template is split on `/` before values go in, so a value never adds a folder; each component then goes through 2.2's sanitizer and filing (ADR-106).
- Values: `artist` is the primary artist, `artists` all of them joined with `, `, `albumartist` the album artists joined the same way, `genre` the first genre. `{discprefix}` renders when the disc total is over 1 or the disc number is (yt-dlp gives no totals).
**Consequences.** A user template may still name every file the same; filing then adds ` (2)`. Without a disc total, which no source gives until 2.5's playlist import, a two-disc album files disc 1 as `01 - X` and disc 2 as `2-01 - X`: sorted apart, but named two ways. A fast-check property shows that hostile values render into components the sanitizer makes safe.

## ADR-123 — A download's cover: the thumbnail, squared by the tasks window

**Context.** §2.4 step 4: the Cover Art Archive when a release is matched (needs MusicBrainz, ADR-125); otherwise the thumbnail, center-cropped to a square by the tasks window, "minimum 500 px, maximum 1400 px". Main never decodes images.
**Decision.** yt-dlp writes the thumbnail under the item's ID and converts it to JPEG. Main reads it only if it is at most 20 MB and its magic bytes are an image, then sends it to the tasks window (`art.square`), which checks the header against the 10,000 px limit, decodes it, takes the centered square of the shorter side and draws it at that side clamped to 500–1400 px, as a JPEG at quality 0.9. "Minimum 500 px" is read as the output size, so a smaller thumbnail is scaled up rather than dropped: YouTube videos without a high-resolution thumbnail would otherwise have no art. The answer (`art.done`) is validated by the router: JPEG magic, at most 4 MB, a side of 500–1400. Several can be in flight, one per running download. Any failure, a crash or a 30 s timeout means no cover, never a failed download. The cover reaches the library when the scanner reads it from the file (1.2).
**Consequences.** A 1280×720 YouTube thumbnail becomes a 720 px square of its middle; letterboxed thumbnails keep their bars. Covers and art share the one tasks window, so a crop destroyed for hanging fails a library cover decoding at that moment (marked failed, ADR-057); both inputs pass the header check first, and art gets its own window if that is ever seen.

## ADR-124 — Tags from yt-dlp's fields and from titles; loudness waits for the analyzer

**Context.** §2.4 step 2 lists the rules without their edge cases; step 5 says "queue loudness analysis", but the analyzer is milestone 4.2.
**Decision.**
- NUSIC_DONE now prints `album_artist(s)`, `track_number`, `disc_number`, `genre(s)` and `release_date` too (ytdlp-runner.md §1 is updated).
- With `track`, the title is taken as it is and the artists are `artists`, else `artist` split like the scanner splits tags, else a Topic channel's name, the channel or the uploader.
- Without `track`, the title is cleaned: bracketed noise (official video, audio, lyrics, lyric video, visualizer, HD, HQ, 4K, MV and similar, with or without "official") goes; `(feat. X)`, `[ft. X]` and `(featuring X)` become featured artists; a bare HD, HQ, 4K or MV at the end goes. Then `Artist - Title` (hyphen, en or em dash, with spaces) is split at the first separator, except on a Topic channel, whose titles are song titles.
- Every NUSIC_DONE field but `id` only enriches, so one that doesn't fit its schema (a fractional track number, too many genres) is dropped instead of failing a finished download.
- The year comes from `release_year` or `release_date`, never from the upload date, which is often years off for music. Track and disc numbers come without totals; a playlist import (2.5) can add them.
- No loudness work is queued: the 4.2 analyzer will take every track whose `lufs` is empty, newest first (architecture.md §9), which includes every download. No ReplayGain tags are written.

**Consequences.** Titles whose real name contains a dash and that come from a channel that is not a Topic channel get split wrongly; the tag editor (4.6) and MusicBrainz (ADR-125) are the fixes.

## ADR-125 — What 2.4 leaves for 2.5: MusicBrainz, Cover Art Archive and chapters

**Context.** §2.4 steps 1, 3 and 4 include chapter splitting, MusicBrainz enrichment and Cover Art Archive art. Each is off unless the user turns it on: MusicBrainz is "asked in onboarding" (services.md) and both are per-import options in §2.5, which 2.4 doesn't build.
**Decision.** Deferred to 2.5, where their options appear:
- **MusicBrainz enrichment and Cover Art Archive art.** Without the option nothing could turn them on, and their tests need the recording search, the similarity rule and a fake MusicBrainz. The hosts are already in the registry.
- **Chapter splitting.** yt-dlp's `--split-chapters` is not passed. Splitting also needs a source ID per chapter: `track_sources` is unique on `(kind, source_id)`, and the duplicate guard looks up the video's ID.

**Consequences.** This narrows 2.4 against the spec. The `[local]` exit criterion with a YouTube Music album URL also needs 2.5's playlist expansion, so it stays open. To flag in STATUS.md.

## ADR-126 — The thumbnail is converted before the download starts

**Context.** ADR-121 adds `--write-thumbnail --convert-thumbnails jpg`. Running `test:net` against yt-dlp 2026.12.12 showed that `ThumbnailsConvertor` runs as a `before_dl` post-processor: its two `NUSIC_PP` lines come before the first `NUSIC_PROGRESS` line. The runner took any `NUSIC_PP` line as the start of post-processing, so the job skipped the download stage and ignored every progress line after it.
**Decision.** The runner still arms the post-processor timer for `ThumbnailsConvertor` (a large image may take a while), but doesn't enter the post-processing stage for it. The fake yt-dlp's scenarios print the two lines first, as the real one does, and `thumb-first.download` keeps the download alive past the stall allowance with progress after them. ytdlp-runner.md §3 says so.
**Consequences.** Should another `before_dl` post-processor be added, it needs the same exception; the stage test fails if it is missed. The CC0 file `test:net` downloads has no thumbnail (yt-dlp: "There are no video thumbnails to download"), so `ok.download` no longer claims one and that job gets no cover; a real site's thumbnail reaching the staging folder under its ID-based name is verified only through the fake yt-dlp until a CC0 source with thumbnails is found.

## ADR-127 — The tagger utility: taglib-wasm behind `TagWriter`

**Context.** The maintainer approved taglib-wasm 2.7.2 (ADR-009), so the ffmpeg stand-in (ADR-120) goes and §2.4's round-trip criterion can pass. security.md §1 #4, §8 and threat 3 and architecture.md §1 describe the `tagger` utility: started on demand, closed after 60 s idle, no Electron APIs, writes confined to a library root or the job's staging folder.
**Decision.**
- **Process.** `src/utility/tagger.ts` (the entry) and `tag-core.ts` (the write) build to `out/main/tagger.js`. taglib-wasm stays an external dependency that only the tagger imports; main never loads it. It is initialized with `forceWasmType: 'wasi'`, so a WASI failure is an error rather than a silent switch to the Emscripten build, which has no path mode. The tagger runs one write at a time.
- **Client** (`src/main/tags/taglib-tag-writer.ts`, one line in `index.ts`). It forks the tagger on the first write and closes it after 60 s idle. Each reply is checked with zod (id and error code); a malformed one is ignored. A crash fails the writes the tagger had in hand (`TAGS_FAILED`), and the next write starts a new one. This departs from architecture.md §10's "restart with backoff and requeue", which fits the scanner's batches: a tag write is one step of a job that the job system already retries, and writing the same file again straight after it crashed the tagger is the wrong default. A write that outlives its timeout kills the tagger (`TIMEOUT`). A write canceled before it starts never reaches it; once started it runs to the end (milliseconds), and the caller checks its signal afterwards, as downloads already do.
- **The `within` check, twice.** Main accepts a `within` folder only if, by realpath, it is an active library root or inside one, or a job's folder inside `userData/staging` (not staging itself), and refuses anything else before the tagger starts. It sends the real path on. The tagger then realpaths the file and refuses one outside that folder. Tests cover a folder outside every root, the staging folder itself, a symlinked file, a symlinked folder and `..`.
- **The write** follows ADR-009's steps. When taglib-wasm refuses a path because it is outside its WASI preopens (a `FileOperationError`), the copy is edited in memory, up to 128 MB; a larger file gets `TAGS_TOO_LARGE`, a new message. The test makes taglib-wasm refuse every path, because the real triggers (a UNC path, a drive mounted later) exist only on Windows.
- **What a write sets.** The TagLib keys TITLE, ARTIST, ALBUM, ALBUMARTIST, TRACKNUMBER and TRACKTOTAL, DISCNUMBER and DISCTOTAL, DATE, GENRE, and each custom key. An empty value removes the field. Every other property, frame, atom and block stays.
  - A cover replaces all of the file's pictures, as ADR-120's did. ffmpeg marks embedded art "Other", so keeping pictures that are not front covers would leave the old art next to the new.
  - MP3 gets the requested ID3v2 version and loses any ID3v1 tag: files Nusic creates get no ID3v1 (§2.4).
- **Removed** because nothing calls them: the ffmpeg writer and its tests, `Picture.width` and `height`, and `WriteOptions.onLog`.
- **Deferred to 4.6**, the first caller that edits files the user already has (done there: ADR-270, ADR-271, ADR-273):
  - ADR-009's "preserve" policy (keep an existing ID3v2 version and update an existing ID3v1);
  - undo snapshots;
  - returning the new size and mtime, so main can ignore its own watcher event;
  - deleting `.nusic-tmp-*` files older than an hour (phase-1 §1.1). The scanner now skips them (`TEMP_FILE_PREFIX`, `isSkippedFileName`), so a crash during a write in a library root leaves a hidden file behind but never a track. Downloads write only in staging, which is removed after every job and at launch.

**Consequences.** All nine tests that were pending taglib-wasm pass: artists, album artists and genres as separate values in all five formats, NUSIC_SOURCE and another tool's freeform atom on M4A, an unknown ID3 frame (`XNUS`, spliced in) and a FLAC APPLICATION block, and Ogg Vorbis decoding to the same samples. Planted fields come from ffmpeg and byte splices; only the M4A freeform atom is written by TagLib, in an earlier write. The E2E post-processing test runs the real utility process; CI's packaged run makes it the asar check (ADR-129). Each tagger start costs about 45 ms. The temp copy is flushed through a writable handle (`fsyncFile` in `util/atomic.ts`, shared with filing), because Windows' FlushFileBuffers refuses a read-only one. A crash mid-write leaves a temp file in staging, which is cleaned.

## ADR-128 — The scanner no longer splits genres on ";"

**Context.** The ffmpeg writer joined several values with `; ` (ADR-120), so 2.4 made the scanner split genres on `;`, as it already split artists. ADR-009's representation stores each value on its own, in the format's native way.
**Decision.** The genre split is removed: genres are what music-metadata reads (separate fields or atoms, ID3v2.3 and v2.4 null separators). Artists keep their split on `&`, `,`, `;` and `feat.`. data-model.md §Artists asks for it for single-string credits from any tagger (ADR-034), not only Nusic's.
**Consequences.**
- A genre another tagger wrote as "Rock; Pop" in one field shows as one genre.
- Files the ffmpeg writer tagged during 2.4's development keep a joined genre until they are retagged. No release shipped that writer.
- A file with several album artists reads as its first one (music-metadata's `albumArtist`), so the album's identity follows the first album artist. File names still join them all with ", " (ADR-122).

## ADR-129 — taglib-wasm's .wasm stays inside app.asar

**Context.** ADR-009 left loading the `.wasm` from inside `app.asar` untested. electron-builder packs production dependencies into the asar, and `asarUnpack` lists only `**/*.node`.
**Decision.** Nothing is unpacked. taglib-wasm reads `dist/taglib-wasi.wasm` with `fs.promises.readFile`, at a path it derives from `import.meta.url`, and Electron's asar support serves that in utility processes.
- **Checked on this machine** (Electron 45.7, Linux): an app packed with `@electron/asar`, with taglib-wasm 2.7.2 and `@msgpack/msgpack` in its `node_modules`, forked a utility process that loaded the WASI build from inside the archive and wrote a FLAC's tags.
- **Integrity.** Inside the archive, the file is covered by the asar integrity fuse on Windows and macOS. Unpacked, it would not be.
- **CI.** The packaged E2E run (Ubuntu and Windows) includes the post-processing test. Its files must carry separate artist and genre values, which only taglib-wasm writes.
- **License.** `scripts/licenses.ts` now also reads a package's `legal/` folder, so taglib-wasm's notice ships the LGPL-2.1 text alongside its MIT license and NOTICE (ADR-009's consequences).

**Consequences.** The Windows packaged load is unverified until CI runs. If it fails there, adding `**/taglib-wasm/dist/*.wasm` to `asarUnpack` is the fix: Electron redirects reads of unpacked files on its own.

## ADR-130 — archive.org data nodes for covers and thumbnails; streaming links refused at the screen

**Context.** Cover Art Archive's `front-1200` answers 307 to `archive.org`, which answers 302 to a numbered data node (`dn710004.ca.archive.org`, `ia801600.us.archive.org`); Internet Archive thumbnails do the same. The net client matches hosts exactly, so every cover failed at the last hop. Separately, the hard rules say streaming services are metadata sources only, but a Spotify or Apple Music link fell through to the generic "unsupported" message, and with "Other (experimental)" (§2.5) it would have been offered to yt-dlp.
**Decision.**
- `cover-art` and `thumbnail` purposes also accept hosts matching `^(?:ia|dn)\d{1,8}\.(?:us|ca)\.archive\.org$`. No other purpose does, and no wildcard is added.
- The URL screen refuses `spotify.com`, `spotify.link`, `music.apple.com`, `itunes.apple.com`, `tidal.com`, `tidal.link`, `deezer.com` and Deezer's short links (and their subdomains) with `IMPORT_URL_STREAMING`, before any dialog, DNS lookup or spawn.

**Consequences.** services.md lists the data nodes for both rows. A new archive.org node naming scheme fails closed (no cover). Phase 3's Spotify import uses the API, not the screen, so it is unaffected.

## ADR-131 — Links are looked up into cards; outside, dropped and "Other" links are confirmed natively

**Context.** §2.5 resolves each URL into a preview card, and "URLs that arrive by deep link, clipboard or drop are shown first; resolving waits for the user's confirmation". The sheet is themable, so (as in ADR-107) a confirmation drawn in it could be restyled into a trap. "Other (experimental)" needs "a per-URL confirmation".
**Decision.**
- A new main command, `import.lookUp {url, dropped?}`, screens the link, then asks in a native dialog when the link came from outside (deep link, command line) or was dropped, and when its site is not a known extractor ("Try this site?"). A "no" is `DECLINED`, and the card goes back to waiting. Only then are tools found, the host's DNS screened, a token taken and yt-dlp run with `-J`. The answer comes back as an `import.previewed` event (dispatch returns `{}` only).
- In the sheet, typed or pasted links are looked up when the user presses Look up (that is the confirmation). Links from `import.openSheet` and drops get a waiting card with their own Look up button.
- A confirmed outside link isn't asked about again when it downloads. A confirmed "Other" link is remembered for the session, and a playlist's entries on the same host are accepted with it; entries on other hosts are left out and counted.

**Consequences.** Each look-up is one yt-dlp run; the download resolves again (ADR-139). The renderer still never decides what is safe: `downloads.start` screens again and asks again for outside links it hasn't seen confirmed.

## ADR-132 — Internet Archive playlist entries link the item page for their file

**Context.** yt-dlp lists an Internet Archive item's files as entries whose `url` is the direct `/download/` link and whose `id` is `<item>/<file>`. A single-file link the user pastes is `/details/<item>/<file>`, and its source ID is the same `<item>/<file>`.
**Decision.** An Internet Archive entry whose ID contains `/` is downloaded as `https://archive.org/details/<item>/<file>` (each part percent-encoded). Other entries use `url`, else `webpage_url`.
**Consequences.** Entries and single links share source IDs, so the "already in library" badge and the duplicate guard agree whichever way a file was imported. The direct `/download/` URL is never handed to yt-dlp.

## ADR-133 — The destination is a managed folder, by ID

**Context.** §2.5 lists "destination root" among the per-import options. Watched folders are the user's own files (CLAUDE.md: Nusic never changes a file without an explicit action), and removing a folder deletes its row.
**Decision.** `downloads.destination` holds a managed root's ID or null. Null, or an ID that is no longer a managed root, means the first managed root. The sheet shows the choice only when there are two or more managed folders. Jobs keep the ID they were queued with and fall back the same way when they run.
**Consequences.** Downloading into a watched folder isn't possible; add it as managed instead. A folder removed while jobs wait for it sends them to the first managed folder rather than failing them.

## ADR-134 — MusicBrainz and Cover Art Archive: opt-in per import, one clear song, a locked release

**Context.** services.md says MusicBrainz is "asked in onboarding", which is 7.6. §2.4 steps 3–4 give the rule: similarity ≥ 0.9 and duration within 3 s, one result clearly leading, official Album first, earliest first, the source's album kept, and an album import locked to one release.
**Decision.**
- `downloads.musicbrainz` (default off) and a switch in the sheet with its disclosure: which host, what is sent (title, artist, length). Onboarding will ask the same setting.
- One recording search per track (`recording:"t" AND artist:"a"`, 25 results), through the net client with the declared User-Agent, spaced a second apart in one queue. Similarity is Jaro–Winkler over sorted, normalized tokens. A recording fits when its title, one of its artists and its length (±3 s) fit; a track without a length is never enriched. When the fitting recordings name more than one song, nothing is taken.
- Release: when the source gave an album, only releases with a similar title are used (else the title and artists are still taken, with no release and no cover). Otherwise official before others, Album, then Single, then EP, then the rest (by secondary types), then the earliest date. The first release chosen for a group (a playlist link, or a video's chapters) is reused for the group's other tracks that appear on it.
- Track and disc numbers come from the medium the recording is on (`track-offset` + 1, `track-count`, `position`, the release's medium count), and only fill what the source left empty.
- Cover: `front-1200` for the chosen release, cached for good under `cache/caa/<mbid>.img`, only if its bytes are an image; otherwise the thumbnail (ADR-123).
- Any failure means no enrichment, never a failed download.

**Consequences.** The release lock lives in memory: a restart in the middle of a playlist may put its later tracks on another release (a `ponytail:` note says where to persist it). `test:net` checks the search shape and the redirect chain without downloading any cover.

## ADR-135 — SponsorBlock until onboarding asks: off, a switch with its disclosure, YouTube only

**Context.** §2.5: SponsorBlock "is asked about once in onboarding … Default off until answered". Onboarding is 7.6.
**Decision.** Safer reading: nothing asks before 7.6. `downloads.sponsorblock` is off; the sheet shows a switch with what it contacts and sends (sponsor.ajay.app, a hash prefix of the video ID). When on, only YouTube and YouTube Music downloads get `--sponsorblock-remove music_offtopic`; every other download passes `--no-sponsorblock`. Because yt-dlp makes the request, main records a Network Activity row for `sponsor.ajay.app` when it starts such a download.
**Consequences.** Until 7.6 the user finds it in the sheet rather than being asked. Onboarding will set the same setting. The row has no byte counts.
**Status.** Onboarding now asks too (ADR-512); the import sheet keeps its switches.

## ADR-136 — Per-import options, and which become defaults

**Context.** §2.5: "Per-import options with defaults in settings". The settings view is 6.6, so the sheet is the only place to change them for now.
**Decision.**
- Format, MP3 quality, destination, split by chapters, MusicBrainz and SponsorBlock are settings; changing one in the sheet changes the setting, so it is also the next import's default. Each job keeps the values it was queued with.
- The naming template applies to this import only: empty means the library's two templates (ADR-122). The sheet shows the path the first card's file would get, live, and refuses a template that doesn't parse.
- "Add to a playlist": none, an existing playlist, or a new one per playlist link, named after it. `downloads.addToPlaylist` preselects the new one. Tracks are appended as their jobs finish, so the playlist's order is the finishing order.
- `downloads.start` takes the chosen entries (at most 5,000) and these options; main validates both with zod and re-screens every entry.

- Choosing None or "a new playlist" in the sheet sets `downloads.addToPlaylist`; choosing a particular playlist applies to this import only.
- Only tracks this import adds go into the playlist: entries already in the library start unpicked and aren't added.

**Consequences.** Finishing order is usually queue order but not always (two run at once); sorting the new playlist by track number is the fix if that annoys. A template typed for one import is lost when the sheet closes. A new playlist for a link whose songs are partly in the library is missing those songs; adding them is the fix if users expect a copy of the source playlist.

## ADR-137 — Chapters become numbered album tracks with their own source IDs

**Context.** ADR-125 deferred chapter splitting: `track_sources` is unique on `(kind, source_id)`, and yt-dlp keeps the unsplit file beside the chapter files.
**Decision.** With `downloads.splitChapters` on and more than one chapter, `--split-chapters` is passed. Chapter files (`<id>.NNN.<ext>`) are taken in order and the unsplit file is discarded. Each chapter is a track: its title from the resolve data, the video's album or else its cleaned title as the album, the first artist as album artist, track `n` of `total`. Its source ID is `<id>#<n>`; the duplicate guard and the "already in library" badge look for `<id>#1` too. The preview's naming line shows the first chapter's path when splitting is on.
SponsorBlock is not applied to a video split by chapters: yt-dlp cuts the segments before it splits, which drops or shortens chapters, and the files would no longer pair with the chapter list. An exclusion of the video's own ID also stops its split download. If filing chapter k fails, the chapters filed before it are indexed with their sources before the job fails, so a retry sees them as duplicates.
**Consequences.** Splitting the same video twice is a duplicate; downloading it whole after splitting it is not (different source IDs). A split album keeps its talk sections; the user can turn splitting off to have them cut.

## ADR-138 — No clipboard watching; preview thumbnails are kept for the session only

**Context.** §2.5 lists the clipboard among the ways a link arrives that must wait. Reading the clipboard unasked is a privacy cost, and nothing in the spec says when Nusic would read it. Preview thumbnails are remote images that must reach the renderer only through `nusic-media://thumb/…`.
**Decision.** Nusic doesn't read the clipboard by itself in 2.5. A link pasted into the sheet is looked up only when the user presses Look up, which is the confirmation. Preview thumbnails are fetched through the net client (`thumbnail` purpose, 5 MB, image magic checked), saved as `<sha256>.<ext>` under `cache/thumbs`, served by hash, and the folder is emptied at launch.
**Consequences.** A clipboard prompt, if ever wanted, belongs with the tray and palette work in Phase 5 and must wait the same way. Preview cards re-fetch their thumbnails after a restart.

## ADR-139 — Look-ups run one at a time; a download resolves again

**Context.** A look-up is a yt-dlp run against the site, like a job's resolve. Passing the look-up's resolve data to the job would save one run, but the data would come from the renderer or need a cache keyed by link with its own lifetime.
**Decision.** Look-ups run one at a time in main, each taking one token from the site's budget and writing a Network Activity row. Jobs resolve again as they always did. Stopping the app aborts look-ups in flight.
A look-up that meets a bot check or HTTP 429 pauses the site's bucket and sends its running jobs back to the queue, as a job's would; while a site is paused, look-ups for it fail at once with "Too many requests for now" instead of waiting in line. Look-ups and downloads alike compare outside links in their screened form, so a deep link spelled differently is still asked about. A playlist's duplicate entries are listed and queued once.
**Consequences.** One extra yt-dlp run per downloaded link (the E2E tests count it). With 240 YouTube requests an hour, looking up 50 links costs 50 of them; a cache is the fix if that is ever felt.

## ADR-140 — Find music is a view; Download goes through the import sheet; a search costs two requests

**Context.** §2.6 asks for a search box with Download on each result, reusing 2.5's preview card and options and 2.3's queue. ytdlp-runner.md §1 says a candidate search is one request, but Find music's process runs two targets (hinted and plain), and each is a page fetched from YouTube. Searching as the user types would spend the rate budget on keystrokes.
**Decision.**
- Find music is a view (`#/find`, sidebar, `find.open`, Ctrl+Shift+F per keybindings.md). `find.open` may fill the field but never searches; a search runs on Search or Enter only (`find.search`).
- Download adds the result's watch URL to the import sheet as a typed link, opens the sheet and looks it up there (pressing Download is the confirmation; a card already looked up is not looked up again). The sheet's options and Download queue it as any link. No second download path.
- `find.search` takes two YouTube tokens and writes two Network Activity rows (`www.youtube.com`, purpose `yt-dlp`). It needs yt-dlp only: no Deno, no ffmpeg. It shares the look-ups' one-at-a-time chain (ADR-139), and a bot check or 429 pauses YouTube as a look-up's does.
**Consequences.** Downloading a result costs a look-up and a resolve on top of the search (three requests for one song); the look-up is what shows the album and options before anything is queued. Passing the search's data to the card would save one; not worth a second card source now.

## ADR-141 — Ranking and labels for Find music results

**Context.** §2.6: art tracks first, de-duplicated by ID; matching.md §2 defines variant markers and hard rejects for the matcher, which ranks against a known track. Find music has only the typed words.
**Decision.** Results are art tracks (description starts "Provided to YouTube by") from the hinted page then the plain one, then videos from the plain page then the hinted one, each ID once, at most 20. Within that order a stable sort pushes down, in this weight: a hard-reject marker (cover, karaoke, nightcore, 8D, sped up, slowed) the query doesn't contain; being a video; the query naming neither an artist nor the channel; a variant marker (live, remix, edit, acoustic, …) the query doesn't contain. Markers count only inside brackets or after a dash, as in matching.md §2. Each card is labelled Song (art track) or Video, "Other version" for an unasked marker, and "In library" when `track_sources` already holds its YouTube ID. An art track's artists come from its description's credit line, or its channel without " - Topic"; a video's artist is its channel.
**Consequences.** The heuristic is the matcher's vocabulary without its scoring; 3.2 may replace it with the matcher's when that lands. "Other version" is shown, not hidden: someone searching "get lucky" may want the radio edit.

## ADR-142 — Find music caches results for the session until 3.2's match cache exists

**Context.** §2.6: "results are cached like matcher queries". The matcher's cache (`match_cache`, data-model.md) is owned by 3.2, and a migration now would collide with 4.2's `0008`.
**Decision.** Results are cached in main's memory, keyed by the normalized query (NFC, case and spacing folded), newest 100 kept, for the session. A cache hit costs no request; "in library" is computed again on every answer. Thumbnails follow ADR-138.
**Consequences.** A restart searches again. When 3.2 adds `match_cache`, Find music should use it with the matcher's lifetime; flagged for STATUS.md. Superseded by ADR-161.

## ADR-143 — Preview clips: 15 seconds, offered IDs only, a deck that ducks the mix

**Context.** §2.6 asks for a 15-second preview on the preview deck (architecture.md §7). A preview is a download from YouTube: it needs the legal notice, the budget and the tool checks, and the renderer must not name an arbitrary video for main to fetch.
**Decision.** `find.preview` accepts only an ID a search in this session offered. It asks the download notice first (ADR-104), takes one YouTube token, and runs a download with `--download-sections '*30-45'` (`'*0-15'` under 45 s), the video's own codec and no thumbnail, into `userData/cache/previews` (emptied at launch). The clip is served as `nusic-media://preview/<random token>` and sent to the engine with `preview.load`; the newest preview cancels the one in flight; `find.stopPreview` stops it. The engine's preview deck joins the graph after the mix and its normalization, before EQ, and ramps the mix to 20 % while it plays, back to 100 % when it stops. Its engine code lives in `src/engine/preview.ts`.
**Consequences.** The diagram's "preview → mix" is drawn after the mix instead, so the duck doesn't duck the preview; the EQ, limiter and analysers still see it. A clip whose 30–45 s window falls in silence sounds empty; choosing a section by loudness is 4.2's analysis, if ever wanted.

## ADR-144 — Find music fixtures and the live contract test

**Context.** Rule 9 and ADR-100: CI replays captured yt-dlp output; a live test checks the integration.
**Decision.** `ok.search` was captured from yt-dlp 2026.12.12 for "daft punk get lucky" (both targets) by `tests/net/find.net.test.ts` with `NUSIC_RECORD_YTDLP=1`, keeping only the fields Nusic parses (id, title, description, duration, channel, verification, live status, thumbnail URLs and widths). `botcheck.search` replays the bot-check error. The fake yt-dlp chooses search mode when a target starts `ytsearch`. The net test checks the shape of two live pages and that the top result is an art track, and prints the top eight for five queries (the `[local]` criterion).
**Consequences.** The fixture ages; re-record it when the pinned yt-dlp changes the search output.

## ADR-145 — One fix table; main applies "wait" and "skip" itself

**Context.** §2.7 asks for a fix button per error code, each running a registered command. ytdlp-runner.md §6's fix column mixes buttons ("Update yt-dlp", "Install via Tools") with things main already does (2.3 pauses a site on a bot check or 429 and requeues the job) and with "Skip", which isn't a command. The renderer must know the fixes without main's patterns.
**Decision.**
- `fixesFor(code)` in `src/shared/downloads.ts` lists each code's fixes, the main one first. Buttons: Retry and "Raise the limit and retry" (`downloads.retry`; for `TOO_LARGE` it counts as confirmed, so the retry lifts the size cap as "Download anyway" does, ADR-113), "Update yt-dlp" (`tools.update`, for any site now, not only YouTube), "Open Download tools", "Open Diagnostics" and "Open Library folders" (`nav.go`). "Open Storage settings" opens Library folders until 6.6.
- "Wait" is a hint with the site's resume time: on a row, that main retries by itself; on an import card, when to look up again. Main keeps listing a paused site in the queue state with nothing queued, so a card can say so, and publishes the queue when a site pauses.
- "Skip" (unavailable, geo-blocked, age-gated, members-only, live) leaves the job out of "Retry all failed" with a hint saying so. Retry on the row still works. A job over the size cap is left out too: it would fail the same way until the user raises its limit.
- A paused site with nothing queued doesn't count toward the queue's ETA. A row waiting out a pause or a retry shows "Details" like a failed one.
- Every row also offers a plain Retry when the table has none, as before. A card's Retry is "Look up again". The sites list (`EXTRACTORS`, `sourceOf`) moved to `src/shared/import.ts` so the card can name its site; `src/main/net/services.ts` re-exports it.
**Consequences.** The table is code, tested per row against a fake scenario (`runner.test.ts`). A new code needs a row there or it gets no button beyond Retry.

## ADR-146 — Downloads run with `--no-quiet`

**Context.** `--print` implies `--quiet`, which hides yt-dlp's "File is larger than max-filesize" and the match filter's "does not pass filter" lines. A run skipped for either exits 0 with nothing printed, so `TOO_LARGE` and `LIVE` could never be mapped. Checked in the source of yt-dlp 2026.12.06 (the binary at hand; the pinned one is 2026.12.12, whose `--help` lists the flag) and against a local server: `--no-quiet` after `--print` keeps the `NUSIC_*` templates and the `--print` line, and prints yt-dlp's `[download]` and `[info]` lines to stdout.
**Decision.** Download runs pass `--no-quiet` after `--print`. The extra stdout lines are logged as any other line. The flag is checked against the pinned binary's `--help` like the rest (`ytdlp-flags.ts`).
**Consequences.** Job logs are longer (a few lines per run), still capped at 200. `NUSIC_PP` now arrives on stdout; the runner never relied on its pipe.

## ADR-147 — No cookies in 2.7

**Context.** ytdlp-runner.md §6 offers "optional cookies with warning" for `YT_BOT_CHECK` and `AGE_GATE`, and §4 describes per-job `--cookies-from-browser`. Building it means a per-job opt-in, a warning, browser-profile discovery and passing the keyring's environment, all security-relevant, for a fix §2.7 lists only by example.
**Decision.** Not built in 2.7. Age-gated items are skipped; a bot check waits and offers "Update yt-dlp". The debug report and logs still treat any cookie text as secret.
**Consequences.** For the maintainer: decide whether cookies come later (and in which milestone). Until then, age-restricted items can't be downloaded.

## ADR-148 — The debug report: built by main, on the clipboard, never sent

**Context.** §2.7: "Copy debug report" produces a redacted bundle with app and tool versions, the job's sanitized arguments and the last 200 log lines. The job log kept 200 lines; arguments weren't kept. A failed look-up has no job.
**Decision.**
- Each job keeps its latest run's last 200 redacted lines and its yt-dlp command lines (the resolve and the download, at most 10), redacted, in `download_jobs.log_tail` as `{lines, commands}`. Logs written before (a plain array) still read. No migration.
- A failed look-up's lines and command are kept in main's memory by link (the 100 newest), dropped when the link is looked up again and works.
- `downloads.copyReport` takes a job ID or a card's link. Main builds the report (`src/main/downloads/report.ts`), runs it through `redact()` once more as a whole, and writes it to the clipboard itself; the renderer never receives the text. A notice says it was copied and asks the user to read it before sharing it. Nothing is sent anywhere. Saving to a file is left out: the clipboard covers pasting into an issue.
- The report is English, not translated: it is for a bug report.
- "Details" (was "Log") shows the job's or the look-up's redacted lines as text in a `<pre>`, with "Copy debug report" under them.
**Consequences.** A retried job's report shows its latest run only. Look-up traces are lost on restart, as the cards are.

## ADR-149 — What redaction strips, and how the fixtures were made

**Context.** §2.7 and security.md: home paths become `~`; cookies, tokens, auth headers and cookie-file paths go; non-public URLs lose their query; the user's name goes from paths.
**Decision.**
- `redact()` (`src/main/util/logger.ts`, used by the log file, job logs and the report) also strips: auth-like `X-…` headers (`X-Goog-Visitor-Id`, `X-Youtube-Identity-Token`, …) and dashed headers ending in `-Key`, `-Token`, `-Secret` or `-Auth` (`Api-Key`, `Ocp-Apim-Subscription-Key`), Google's cookie names written bare (`SAPISID=…`, `__Secure-3PSID=…`), Netscape cookie-file lines, `visitor_data` and `data_sync_id`, a `--cookies` value that is a path, any path containing "cookie", userinfo in URLs, the query of a bare path (`/a.mp3?Signature=…`), and the query and fragment of any URL, wherever it sits in the line. A link to one of the import sites keeps only `v`, `list` and `index` (what names the item); a PO token or signature in it goes. The home folder is matched with either separator and, on Windows, any case; the user name is replaced as a path segment anywhere (another drive, `/run/media/<user>`, an 8.3 short name).
- Tool lines are site-controlled, so every repeat before a fixed text in these patterns is bounded and `redact()` stays linear: a 64 KB hostile line takes milliseconds (tested), where unbounded patterns took seconds on main.
- Tested with a hostile log fixture (`tests/fixtures/hostile.ts`) through `redact()` and through the whole report.
- The fake yt-dlp's scenarios say in their header whether they were captured from yt-dlp 2026.12.06 (the binary at hand, not the pinned 2026.12.12) against a local server (429, 403, offline, disk full, missing ffmpeg, size cap) or transcribed from yt-dlp's source where only YouTube produces the message (bot check, session limit, JS runtime, PO token, no format, geo, age, members-only, upcoming stream).
**Consequences.** A user name that is also a common word ("music") disappears from paths in logs; that costs readability, not safety. Transcribed messages may drift from what YouTube shows; `test:net` doesn't cover them, because triggering them on purpose is not acceptable.

## ADR-150 — Playlist files are read in a parser utility process, one per file

**Context.** §3.1 imports files from other apps and from the web: CSV, JSON, XML and text, any of which may be hostile (security.md threats 17 and 19). CLAUDE.md says untrusted bytes are never decoded in main; the spec doesn't say whether text counts. No XML or CSV library is approved (rule 8).
**Decision.** Take the safer reading: a `parser` utility process (`src/utility/parser.ts`, no Electron APIs) reads, decodes and parses each file or pasted list, then exits. It is forked per job and killed after it answers, after 30 s, or when it crashes; main validates its answer with zod. Main checks first that the chosen path is a regular file of at most 32 MiB, so a FIFO or a device can't hang the reader, and never reads the bytes itself.
- Encodings: a BOM picks UTF-8, UTF-16 LE or BE; otherwise strict UTF-8, falling back to Windows-1252 (Latin-1 exports).
- XML: a small reader of our own (`src/main/import/xml.ts`) that refuses any DOCTYPE or ENTITY declaration and any entity besides the five predefined and numeric references, so nothing is expanded or fetched. Depth is capped at 256.
- CSV: an RFC 4180 reader with the delimiter sniffed from the header line (`, ; tab |`). The first row is the header. Cells keep 1,000 characters, rows 64 columns. A CSV is one playlist: rows without a title are left out, and a TuneMyMusic file listing several playlists in a "Playlist name" column becomes one (split it there if anyone asks).
- Caps: 32 MiB a file, 10,000 entries a playlist (the rest are counted as left out), 1,000 playlists and 100,000 entries a file, 1 MB of pasted text. Playlists past the file caps are dropped without a count; no real export comes near them.
- Formula-looking cells (`=`, `+`, `-`, `@`) are kept as the text they are: nothing evaluates them, React renders them as text, and M3U8 export leaves ghosts out. A future CSV export must neutralize them.
- `src/main/import` falls under the lint rules that ban `node:child_process` and every network module there, so threat 19 is also checked statically.
**Consequences.** One process start per file (tens of ms). The XML reader covers what XSPF needs, not XML in general.

## ADR-151 — Import sessions: drafts in memory, one session per playlist, resumable batches

**Context.** §3.1: sessions and items persist and an interrupted import resumes where it stopped; imported playlists keep their order with ghost rows. data-model.md lists `import_sessions` and `import_items` but not how a session finds its playlist.
**Decision.**
- Reading a file makes a draft that lives in main's memory only, named by a random token: its playlists and counts, or for a CSV the header, five sample rows and the guessed columns. Nothing is saved until `import.start`; a draft is lost on restart. There is one draft at a time.
- `import.start` makes, for each chosen playlist, a local playlist, an `import_sessions` row (status `matching`, `playlist_id`) and its items at positions 1…n, all in one transaction: an import is saved whole or not at all, and the draft is kept if saving fails. A Spotify export with several playlists makes several sessions.
- Matching runs in main in batches of 200 items, one transaction each: every item becomes `owned` (with its `track_id`) or `not_found`, and its playlist row is inserted at the item's position, a ghost (`ghost_reason 'unmatched'`) when nothing matched. A crash rolls back the batch in hand; the next launch continues from the first `pending` item. `ghost_json` carries the item's ID, so 3.2 can turn the row into its track once it is downloaded.
- Relative paths in M3U and XSPF are resolved as text against the playlist file's real folder when the session is made; nothing is opened.
- `import_sessions.playlist_id` (migration 0009) is SET NULL when the playlist is deleted; a session without a playlist stops as `canceled`. Statuses are `matching`, `done`, `canceled`.
- The import view (`#/imports`, linked from the import sheet) lists the newest 100 sessions with their counts.
**Consequences.** In 3.1 a song the library lacks is `not_found`; 3.2's matcher moves those items on to `auto` or `review`. Saving runs on main in one transaction: about 95 ms per 10,000 entries on the dev machine, so 0.8 s at the 100,000-entry cap, half of it normalizing titles (if that is ever felt, normalize in the parser utility). Editing a playlist while its import is still matching is allowed: a song added by hand can share a position with an imported row (the order between the two is then by row ID), and undoing an edit restores a snapshot without the rows matched since, which stay out of the playlist.

## ADR-152 — The local-match seam that 3.2 replaces

**Context.** §3.1 matches against the library only; matching.md belongs to 3.2. The seam must not guess.
**Decision.** `matchLocal(index, item)` in `src/main/import/match.ts`, against an index of present tracks read in chunks of 1,000:
1. the entry's own file, when its path or `file:` URL is a library file;
2. ISRC, then MusicBrainz recording ID;
3. the normalized title (matching.md §2: NFKC, case and diacritics folded, apostrophes dropped; noise brackets such as "Official Video" or "2011 Remaster" removed; featured artists moved to the artists) plus at least one shared normalized artist, and the lengths within 3 s when both are known. The closest length wins, then the lowest ID.
Variant markers (Live, Acoustic, Part 2…) stay in the title, so a live version never matches the studio track. An entry without artists matches only by path, ISRC or MBID.
**Consequences.** Conservative: a remaster more than 3 s longer, a romanized title, or an artist spelled differently stays a ghost until 3.2 or the review queue (3.3) handles it. Reading matching.md §1's ±3 s gate as "only when both lengths are known" should be confirmed.

## ADR-153 — Spotify's account data export is read from the JSON files the user picks

**Context.** The export arrives as a zip. No zip library is approved, and its field names are documented but couldn't be checked against a real export here.
**Decision.** The user unzips it and picks `Playlist1.json` (every playlist: `playlists[].name`, `items[].track.{trackName, artistName, albumName}`, `localTrack.uri`) or `YourLibrary.json` (saved songs, `tracks[].{track, artist, album}`, made into a "Liked Songs" playlist). Podcast episodes and audiobooks are counted as left out. The schemas are lenient (unknown fields pass), and a file that matches neither is refused as malformed.
**Consequences.** `[manual]`: import the maintainer's own export once and confirm the field names.

## ADR-160 — Import matching: the library pass, then a search loop, chosen per import

**Context.** matching.md §1 runs library check, search and scoring per item. 3.1's sessions already match against the library in batches (ADR-151, ADR-152), and searches are slow: a few a minute under the rate budget.
**Decision.**
- Two passes. The library pass stays as 3.1 built it (ADR-152's `matchLocal`, now sharing the matcher's title normalization), so every ghost row shows at once. Songs it doesn't own wait as item status `search`; the session is `searching` until none is left. A second loop then searches one item at a time, oldest session first, and saves each verdict with up to five scored candidates (`match_candidates`, with the explain JSON) in one transaction. An `auto` pick whose video is in the library already makes the item `owned`.
- Whether to search is the user's choice per import: a checkbox on the draft, with what it sends disclosed under it, starting from the `import.search` setting. That setting is **off**: the security checklist asks that a feature sending data off-device default off or be disclosed in onboarding, and onboarding (7.6) doesn't exist yet. `import.start` without `search` searches nothing. An entry without an artist isn't searched (`not_found`).
- A missing or broken yt-dlp or offline mode stops the loop with one notice; it starts again when yt-dlp is installed, offline mode is turned off, or the next import or launch. A bot check or 429 pauses the site (2.3's backoff) and the loop retries after a minute. Any other failure is retried after a minute; an item that fails three times in a row is `not_found`, so it can't hold up the rest. A quit mid-item loses at most that item's unfinished search.
**Consequences.** New statuses in data-model.md (`search`, `searching`) and the `import_sessions.search` column (migration 0010). The list shows owned, downloaded, found, to-review and not-found counts. The review UI is 3.3's; review items are classified and stored. For the maintainer: turn `import.search` on by default once onboarding discloses it.
**Status.** Onboarding now asks about `import.search` (ADR-512); it stays off until answered.

## ADR-161 — `match_cache` is shared by the matcher and Find music (supersedes ADR-142)

**Context.** ADR-142 kept Find music's results in memory until 3.2's cache existed; matching.md §1 caches searches for 30 days.
**Decision.** One search path in the downloads service: each query is looked up in `match_cache` by normalized query (fetched in the last 30 days); the rest go to yt-dlp in one run, one budget token and one Network Activity row per target, and each page that came back with results is cached as the parsed candidates (zod-checked on read); an empty page isn't, since it may be a passing hiccup. Pages are told apart by their `id`, the query (`pagesByQuery`). Rows older than 30 days are deleted at launch. Offline mode refuses only when something must be fetched. Searches run one at a time across Find music and imports (matching.md §1).
**Consequences.** A repeated Find music query or a re-imported playlist costs no request, across restarts, except for queries that found nothing. Thumbnails are still fetched per answer (ADR-138). A cached page can be up to 30 days stale. A Find music search can wait behind an import's search.

## ADR-162 — Scoring where matching.md leaves room

**Context.** matching.md §2–§5 leave some readings open.
**Decision.**
- Every dash part after the first is a suffix segment, not only the last; "radio edit" counts as the marker `edit`; a trailing ` ft. X` outside brackets moves X into the artists.
- A video title's `Artist - ` prefix is stripped only when it names a source artist; an art track's title is never stripped. Anything else after a dash is a segment as usual.
- Artist similarity is the better of token-set Jaro–Winkler and Jaro–Winkler with spaces removed, so `LittleMixVEVO` (cleaned to `LittleMix`) matches "Little Mix". The art track's last credit is compared by whole-word prefix.
- Source type 0.7 needs a verified channel whose cleaned name scores ≥ 0.9 against a source artist.
- The soft penalty is 0.25 once, however many markers differ. A hard reject scores 0 and records why.
- Other qualifiers left in brackets or dash parts ("Part 2", "Reprise", "Re-Recorded", "BBC Session") count as soft markers when only one side has them: §2 compares base titles, and the library check already treats them as different songs, so a different recording or part waits for review instead of being accepted.
- A candidate whose artist can't be read (no credits, no channel) is never `auto`: renormalizing it away would let "the same title by another artist" (§7) through on title and length.
- Different scripts: each title's scripts are detected by Unicode script; when both have letters and share no script, the title is left out and only a length within 5 s corroborates `auto` (an ISRC-led hit or album does not).
- Candidates are ranked by the class they would get, then score, so a corroborated 0.96 beats an uncorroborated 1.0. Q2 and Q3 run only while nothing reaches review; Q0 and Q1 always run until something reaches auto.
- Each component stores what it compared (title, artist name, length difference, source kind, album) for 3.3's review screen.
**Consequences.** Recorded here for the golden set to confirm or tune; each has a unit test.

## ADR-163 — Channel trust: 0.05 per net rejection after the first, at most 0.15

**Context.** matching.md §4 subtracts "up to 0.15 for channels the user has repeatedly rejected" without a formula; the counts come from 3.3's review screen.
**Decision.** `distrust = min(0.15, 0.05 × max(0, rejected − accepted − 1))`, by channel ID, read once per search loop. 3.2 creates `channel_trust` and reads it; 3.3 writes it.
**Consequences.** One rejection costs nothing; four net rejections cost the full 0.15. Trust never raises a score.

## ADR-164 — Matched songs download only when the user asks, and fill their ghost rows

**Context.** 3.2 must let `auto` items be queued through 2.3's queue. Downloading on its own would start network transfers and file writes the user didn't ask for ("own your files"), and the legal notice (ADR-104) must come first.
**Decision.** `import.download` (a button on the session, and a palette entry per session with matches) queues the session's `auto` picks in playlist order, each its own song (no playlist group), through the normal start path: screening, notice, tools, managed folder, the queue's own de-duplication. When a YouTube job finishes, or the duplicate guard finds the video in the library, the downloads service reports `(videoId, trackId)`; every `auto` item whose chosen candidate is that video becomes `done`, its ghost row becomes the track, and the first one's ID and score go on `track_sources`. `match_candidates.url` is indexed for this.
**Consequences.** Nothing downloads without a press. A pick downloaded from Find music or a link also fills the item. Items still `auto` after a cancel can be queued again.

## ADR-165 — Synthetic candidates for the 200-track criterion

**Context.** The `[auto]` criterion imports `playlists.ts`'s 200-track CSV against recorded candidates, but its songs are made up: nothing on YouTube could be recorded for them.
**Decision.** `tests/fixtures/candidates.ts` generates the pages, in the shape yt-dlp 2026.12.12 prints with only the fields `parseSearch` reads, keyed by the exact queries the matcher asks. Each song gets a planned outcome in a fixed cycle (owned; found by ISRC, by Q1 next to a live upload and a cover, or by Q2; review for a length 8 s off or a fan upload; not found with only karaoke and nightcore versions, or nothing). The fake yt-dlp answers any search from `$HOME/searches.json` when it exists. Real recorded candidates live only in the golden set.
**Consequences.** The test proves the plumbing and the rules on known shapes, not accuracy on real data; that is the golden set's job.

## ADR-166 — The golden set's format and scripts

**Context.** testing.md §6 describes the workflow but not the file or the metrics' edge cases.
**Decision.**
- `tests/fixtures/golden/<playlist>.json`: the yt-dlp version, and per item the import item without its file path or link, every query's page (all four queries and Q1 without its hint), a `label` (video ID, `"none"`, or null) and `labeledBy`. A candidate keeps the matcher's fields only: ID, title, channel and its ID, length, art-track flag, credits, verified flag, and the first 80 characters of the last credit; no other description text.
- `golden:record -- <playlist> --ytdlp <path>` reads any format the import view does, paces itself with the app's rate budget (240/h by default), saves after each item, resumes, and stops at a bot check, a 429 or a query that got no answer (never recorded as "no results"). Drafts are the matcher's own pick, or `"none"`.
- `golden:eval` replays offline. Precision is right auto picks over all auto picks, where an auto pick for a `"none"` item is wrong. Coverage is items whose labeled video is among the kept candidates of an auto or review verdict, over items with a video. Only human labels count. It also reports Q1 without the hint, and exits 1 below the bar.
- The `[auto]` test (`scripts/lib/golden.test.ts`) is skipped until 150 items are human-labeled.
**Consequences.** Each item asks three to five queries, so a 150-item set takes about two and a half hours at the default rate. The maintainer labels by editing the JSON; a labeling screen is not built.

## ADR-167 — Match thresholds are settings

**Context.** matching.md §5: "Thresholds are settings and are tuned on the golden set."
**Decision.** `matching.autoThreshold` (0.86, 0.5–1) and `matching.reviewThreshold` (0.62, 0.3–1), read for each item searched. Review is clamped to at most auto.
**Consequences.** Tuning changes later searches only; stored verdicts stay.

## ADR-168 — MusicBrainz aliases for different scripts are deferred

**Context.** matching.md §6: "Where an ISRC or MusicBrainz ID is known, use MusicBrainz aliases as extra title variants."
**Decision.** Not built in 3.2. It costs a MusicBrainz request per such item on top of the YouTube searches, and §6 already requires the length to corroborate, so aliases could only move items from review to auto. The safer reading keeps them in review.
**Consequences.** Romanized imports against native-script uploads land in review unless their lengths agree. For the maintainer: confirm, or schedule it once the golden set shows how many items it would move.

## ADR-170 — The review queue's keys: a `review` context, and S skips there instead of shuffling

**Context.** phase-3 §3.3 gives the queue 1–5, S, N, Enter and P. S is already Shuffle and Enter belongs to whatever control has focus (ADR-322), and keybindings.md §4 forbids two bindings for one key in one scope.
**Decision.**
- A `review` context key is true while the review view is on screen. The queue's keys use `review && !textInput && !modalOpen`, and Shuffle's S adds `!review`.
- The keys run UI commands (`review.pick`, `review.accept`, `review.skip`, `review.next`, `review.preview`, plus `review.searchAgain`, `review.acceptAbove`, `review.skipNotFound`) that act on what is on screen. Those call main commands with explicit IDs (`matches.accept`, `matches.skip`, `matches.search`, `matches.preview`, `matches.acceptAbove`, `matches.skipNotFound`), so the palette, CLI and remote get a stable API.
- The view takes focus when it opens. The candidate, Accept, Skip, Next and Preview buttons don't take focus when pressed, so Enter keeps accepting after a click. The search field is a text field: typing there never runs a queue key.
**Consequences.** S doesn't shuffle on the review screen. Remapping works per context as for every binding.

## ADR-171 — What the queue holds, and in what order

**Context.** matching.md says what goes to review; it doesn't say whether "not found" items belong to the queue, or the order.
**Decision.** The queue holds every `review` and `not_found` item of every session whose playlist still exists, oldest session first, each in playlist order. `/review/<session>` shows one session; the import card's "N to review" link opens it. Not-found items include imports that didn't look on YouTube, so the user can search for them by hand. The list stops at 10,000 rows (`REVIEW_LISTED`) and says so; the bulk actions still reach every row.
**Consequences.** Skipped items leave the queue and stay ghost rows. For the maintainer: confirm that not-found items from imports without searching belong here.

## ADR-172 — Candidate thumbnails: the URL stays in main, the UI gets the image cache's

**Context.** The review screen shows a thumbnail per candidate. The UI may load only `nusic-media://` URLs (security.md), and `match_candidates` has no thumbnail column.
**Decision.** The matcher stores the candidate's thumbnail URL in `explain_json` with the channel ID. `review.item` strips both before the item reaches the UI. `review.thumbs(item)` fetches each through the downloads service's thumbnail cache (the network client, purpose `thumbnail`, its host allowlist) and returns cache URLs, or null for a placeholder. Main keeps the last 500 answers in memory. No migration.
**Consequences.** Candidates stored before 3.3 have no thumbnail and show the placeholder.

## ADR-173 — Accepting a candidate, and when channel trust moves

**Context.** §3.3: "accept and reject decisions update `channel_trust`". The screen has no "reject" button; ADR-163 reads the counts.
**Decision.**
- Accept marks the item `auto` with the chosen candidate, to download with the session's matched songs (ADR-164). If the video is already in the library, the item is `owned` at once and its ghost row becomes the track.
- Accept adds one to the chosen candidate's channel's `accepted`. When the item was in review and the user picked a candidate other than the matcher's top one, from a different channel, that top candidate's channel gets one `rejected`. That is the only rejection: skipping says nothing about any channel, and a not-found item has no pick to reject.
- Bulk accept counts each item the same way, with the top candidate.
**Consequences.** Trust needs real choices to move. A user who picks the matcher's top candidate every time never debits anyone.

## ADR-174 — Every review decision can be undone

**Context.** "Batch operations show a preview and can be undone."
**Decision.** Accept, skip and both bulk actions write one `review` undo entry each: the new status and, per item, the old status, the chosen candidate and the channels credited and debited. Ctrl+Z, or the notice's Undo, puts back items still in the state the decision left them and reverses their trust. An accept that made an item `owned` (its ghost row already filled) isn't undoable. The bulk buttons show how many songs they will change.
**Consequences.** Once an accepted song has downloaded (`done`), undo leaves it alone and says nothing could be undone. Undo doesn't cancel a download already queued: when it finishes, the song is in the library and the item is back in review, where accepting that video makes it `owned` at once.

## ADR-175 — Accept every song above a score

**Context.** §3.3: "accept all above a chosen score".
**Decision.** A slider from 0.5 to 1 (0.8 by default) picks the score. The button accepts every waiting `review` or `not_found` item, in the screen's scope, whose best stored candidate scores at least that and wasn't rejected by a hard rule. Not-found items qualify only when their best candidate clears the bar, which can happen once thresholds are tuned down.
**Consequences.** Scores below 0.5 can't be bulk-accepted.

## ADR-176 — Search again replaces the candidates and never accepts

**Context.** The queue offers "search again" in the user's words. The matcher would auto-accept a strong result.
**Decision.** The query is trimmed, cleaned like Find music's and runs through the matcher's search: its lane, the rate budget and `match_cache` (ADR-161). Results are scored against the import item, with channel trust, and replace its candidates. The item becomes `review` when a candidate clears the review threshold and `not_found` otherwise; it never becomes `auto` on its own. A search that returns nothing keeps the old candidates and says so.
**Consequences.** A search not cached in the last 30 days costs one request from the hourly budget, and the screen says so.

## ADR-180 — Spotify's Web API as checked on 2026-12-17 (3.4)

**Context.** Rule 9 and §3.4: record the exact endpoints and fields, checked against the current Personal-tier reference; ISRC may be missing. developer.spotify.com was read on 2026-12-17: the authorization guides (Authorization Code with PKCE, refreshing tokens, redirect URIs, scopes), the reference pages below, the rate-limits page, the quota-modes page and the changelog. The page on the Client ID's format answered 404; nothing else failed.
**Decision.**
- Sign-in: `https://accounts.spotify.com/authorize` with `client_id`, `response_type=code`, `redirect_uri`, `state`, `scope`, `code_challenge_method=S256`, `code_challenge` (SHA-256 of a 64-byte random verifier, base64url; the docs allow 43 to 128 characters). Then `POST https://accounts.spotify.com/api/token`, form body: `grant_type=authorization_code`, `code`, `redirect_uri`, `client_id`, `code_verifier`; no secret and no `Authorization` header. The answer: `access_token`, `token_type`, `scope`, `expires_in` (3600), `refresh_token`. Refresh: `grant_type=refresh_token`, `refresh_token`, `client_id`; the answer may carry a new `refresh_token`, and then the old one stops working, so a new one is stored at once.
- `GET /v1/me`: `id`, `display_name`.
- `GET /v1/me/playlists?limit=50&offset=N`: `items[]` with `id`, `name`, `owner.id`, `owner.display_name`, and `items.total` (`tracks.total` before the February 2026 change; both are read). `next` ends the paging.
- `GET /v1/playlists/{id}/items?limit=100&offset=N` (renamed from `/tracks` in February 2026): each entry's `item` (`track` before; both are read). A local file's entry has the same fields with a null `id` and is kept like any other. Spotify's own playlists answer 404 on this tier (ADR-186).
- `GET /v1/me/tracks?limit=50&offset=N`: `items[].track`; needs `user-library-read`.
- From a track: `name`, `artists[].name`, `album.name`, `duration_ms`, `type` (episodes are left out), `external_ids.isrc` (marked deprecated; its removal was reverted in March 2026; optional: read when present and valid, else null). IDs are checked as base62 before they go into a path.
- Every response is parsed with zod in main, leniently: unknown fields are ignored, a null or malformed entry is skipped and counted, never fatal. Lists stop at the import limits (1,000 playlists, 10,000 songs a list, 100,000 in a draft).
- The Personal tier (renamed from Development Mode in December 2026): personal, non-commercial; the owner needs Premium; up to five other users added in User Management. July 2026: 429 may come with `"reason": "QUOTA_EXCEEDED"`, quotas are per developer account.
**Consequences.** `tests/fixtures/spotify.ts` mirrors these shapes, including the renamed fields, a null entry, a local file, an episode and a song without ISRC. Spotify changes this API often: re-check before each release, and run `tests/net/spotify.net.test.ts` with a real Client ID (ADR-188).

## ADR-181 — The user's own Client ID: checked, kept in the secret store, never logged (3.4)

**Context.** §3.4 and the hard rules: no shipped client ID, no secret, PKCE; validate the pasted ID; tokens in `safeStorage`. Spotify's page on the ID's format was unreachable (ADR-180).
**Decision.**
- A Client ID is 32 lowercase hexadecimal digits, as the dashboard shows it; input is trimmed and lowercased first. The UI checks it for a quick answer; main checks again (`SPOTIFY_BAD_CLIENT_ID`). The IPC schema only bounds its length.
- It travels as the `spotify.signIn` IPC request (UI window only), never as a command argument, so it never appears in the command log, the palette's history or a deep link.
- One secret-store entry, `spotify`, holds JSON: the Client ID, the refresh token, the granted scopes and the account's ID and name. The access token stays in memory and is refreshed after a restart. On a system without a keyring the card says the values are only obfuscated (the store's `weak` flag), as for scrobbling (ADR-300).
- The Client ID, both tokens and the authorization code go through `redactValue` before any log line can hold them; the unit tests scan the log for each.
**Consequences.** If Spotify ever issues IDs in another format, the check refuses them: widen `CLIENT_ID` in `src/shared/spotify.ts`. Disconnect deletes the whole entry.

## ADR-182 — The sign-in callback: a one-shot listener on 127.0.0.1 (3.4)

**Context.** §3.4: bind `127.0.0.1` only, a random free port, path `/callback`, at most 5 minutes, one request with a matching `state`, then close. ADR-080 bans `node:http` outside `src/main/net` and expected this listener to need a narrow exemption. It lives in `src/main/net` instead, which the ban already exempts, so the lint rule is unchanged.
**Decision.**
- `src/main/net/loopback.ts`, `listenOnce`: Node's `http` server on `127.0.0.1` port 0. It accepts a request only when it is a `GET` to `/callback`, its `Host` header is exactly `127.0.0.1:<port>` (against DNS rebinding), and its `state` matches (constant-time). That request gets a short static page ("you can close this tab", escaped text, `default-src 'none'`, no cache, no referrer), the server closes, and the query goes to the caller. Anything else gets a plain 404 and the listener keeps waiting: a wrong `state` from another tab must not end a real sign-in.
- After 5 minutes, on cancel, or on a new sign-in, the server closes. The callback's `error` (`access_denied`) ends the sign-in with a notice.
- The dashboard needs `http://127.0.0.1:8000/callback` registered; with PKCE Spotify accepts any loopback port, so Nusic sends its own port.
**Consequences.** Unit tests cover a wrong state, a second request, a timeout, other paths and methods, and `Host` values of `localhost`, another name and a missing port. The E2E test does the real round trip.

## ADR-183 — Spotify playlists go through the import draft, one session each (3.4)

**Context.** 3.1 built drafts, sessions and matching for files (ADR-151). A Spotify playlist is the same thing: titles, artists, album, length, maybe an ISRC.
**Decision.**
- `spotify.read` (args: playlist IDs and whether to include Liked Songs) reads each chosen list and hands them to `imports.fromLists`, which makes the same draft a file would: the Import playlists page shows it, with its "search YouTube" choice, and `import.start` creates the sessions.
- The format is a new `spotify-api`, so a session says where it came from without a file name. Each session's `source_ref` is the playlist's URI, `spotify:playlist:<id>`, or `spotify:user:<id>:collection` for Liked Songs, for 3.6 to link later; the draft's source is the account's display name. Lists are read one after another, never in parallel.
- One draft holds at most 100,000 songs (ADR-150). Playlists that don't fit, Liked Songs included, are left out and named in a notice, to be read on their own afterwards.
- No migration: `source_kind` and `source_ref` were already free text.
**Consequences.** Everything after the draft (matching, review, ghosts, resume) is 3.1 to 3.3's code, unchanged. services.md lists caching as politeness; 3.4 keeps no response cache, since every read is a user's click and the playlist list is fetched once each time the card opens. 3.6's re-checks should use `snapshot_id` to skip unchanged lists.

## ADR-184 — Tokens: refresh early, reconnect on refusal, never loop (3.4)

**Context.** §3.4: refresh tokens can expire; on `invalid_grant`, prompt to reconnect; never loop. The net client's `NET_STATUS` error carries the status, not the body, so `invalid_grant` and `invalid_client` look the same: a 400 or 401 from the token endpoint.
**Decision.**
- The access token is refreshed a minute before it expires, one refresh at a time. Secret-store writes are queued in call order, so a Disconnect's delete always lands after a write already under way, and a sign-in canceled while writing puts back what was there.
- Any 400 or 401 from the token endpoint on refresh means the sign-in is gone: the tokens and scopes are deleted, the Client ID is kept, the card says Spotify ended the session and offers "Connect again", and a notice says so once. Nothing retries it; only the user's Connect does.
- A 401 from the API refreshes once and retries once; a second 401 is treated the same way. Either way the user gets one notice, not one per failed request.
- Network errors and 5xx leave the tokens alone and say Spotify can't be reached.
**Consequences.** A Client ID deleted from the dashboard (`invalid_client`) also lands on "Connect again"; connecting then fails at sign-in, where the user can paste a new ID after Disconnect. Checked live: a made-up Client ID's refresh answers 400 (ADR-188).

## ADR-185 — Off until connected, and said up front (3.4)

**Context.** §3.4 and services.md: off until connected; the developer account needs Premium, a handful of users, non-commercial; users without Premium use the file adapters.
**Decision.**
- The Spotify card on the Import playlists page starts with the disclosure, before any field: Premium, up to five added people, personal and non-commercial, and the account-data export (`Playlist1.json` with Choose a file) as the way without it. Then the four setup steps (the dashboard link opens in the browser; the redirect URI is shown to copy), then the Client ID field and what is sent where.
- Nothing contacts Spotify until Connect. No setting: the connection is the switch, and Disconnect forgets everything. Offline mode refuses to start a sign-in.
- A 403 from `/v1/me` after sign-in means the account isn't on the app's User Management list: the sign-in ends with a notice saying to add it.
**Consequences.** Users of an app the maintainer owns must be added in the dashboard by hand; that's Spotify's rule.

## ADR-186 — Spotify's own playlists and rate limits (3.4)

**Context.** §3.4: Spotify-owned playlists (editorial, algorithmic) can't be read on this tier; detect it and explain the workaround. Honor `Retry-After` on 429.
**Decision.**
- Up front: a playlist whose owner is `spotify` is shown in the picker, disabled, with the workaround ("copy its songs into a playlist of your own in Spotify, then import that"). It is never requested.
- On reading: a 403 or 404 for a playlist is the same refusal (some are owned by other Spotify accounts). The other lists are still read, and a notice names the ones that weren't, with the workaround.
- 429: the net client waits out a `Retry-After` of 30 s or less and retries (ADR-087). A longer one, from the API or the token endpoint, pauses every Spotify request until it has passed (60 s when the header is missing), and the user is told to try later; nothing retries in the background.
**Consequences.** Liked Songs and the user's own and followed playlists are readable; Discover Weekly, Release Radar and Spotify's editorial lists never are.

## ADR-187 — The Spotify card and its commands (3.4)

**Context.** Every action is a command; lists over 200 rows are virtualized; the card needs a way in from the palette.
**Decision.**
- `spotify.connect` (UI, palette: "Import from Spotify") opens the Import playlists page at the card and focuses the Client ID field. `spotify.cancelSignIn`, `spotify.disconnect` and `spotify.read` run in main; `spotify.read` is reached through `spotify.connect` (`REACHED_BY`).
- The picker lists up to 1,000 playlists with `@tanstack/react-virtual`, fixed 44 px rows. Liked Songs sits above it; without `user-library-read` it offers "Allow Liked Songs…", which signs in again with that scope added (§3.4: only when Liked Songs is imported). A reconnect after expiry asks only for the base scopes.
- Theming hooks: `spotify` (`off`, `waiting`, `connected`, `expired`), `spotify-premium`, `spotify-client-id`, `spotify-liked` (`on`, `off`), `spotify-playlists`, `spotify-playlist` (`idle`, `picked`, `unreadable`).
**Consequences.** The card replaces a separate onboarding screen for Spotify; 7.6's onboarding can link to `spotify.connect`.

## ADR-188 — Testing Spotify without Spotify (3.4)

**Context.** No real sites in CI and no invented credentials; contract tests run against recorded or fake answers; a `tests/net` test runs only with credentials.
**Decision.**
- `tests/fixtures/spotify.ts` answers every request the app makes, built from ADR-180's shapes, with a made-up Client ID, user and tokens. Unit tests feed it through the net client's transport; the service's listener is injected so the test plays the browser.
- E2E and `npm run shot -- imports --spotify off|waiting|connected` stub `shell.openExternal` and answer HTTPS on the net client's own `nusic-net` session with `protocol.handle`; the test then calls the real loopback listener with the code and state, as a browser would.
- `tests/net/spotify.net.test.ts`: without credentials, one call with a made-up Client ID (Spotify answers 400). With `NUSIC_TEST_SPOTIFY_CLIENT_ID`, the maintainer signs in for real in the browser and the test reads the account, playlists, one own playlist, an editorial playlist (must be refused) and Liked Songs, then refreshes once. It only reads.
**Consequences.** The fake can drift from the real API; the net test is the check, run by the maintainer.

## ADR-189 — When no browser opens, the sign-in link can be copied (3.4)

**Context.** Spotify's sign-in opens in the system browser through `openExternalSafe`. On a bare tiling session (Niri, Hyprland) with no URL handler nothing opens, and the card waited out its 5 minutes with no way forward. Both compositors are first-class platforms.
**Decision.** While a sign-in waits, the card has **Copy sign-in link** (`spotify.copySignInLink`, also in the palette). Main writes the authorize URL to the clipboard itself, as it does the debug report, so the link (with its `state`) never reaches a window. The command fails with a notice when no sign-in is waiting. The waiting text says to copy the link if no browser opened.
**Consequences.** The link holds the `state` and the PKCE challenge, not the verifier, so a clipboard reader can't finish the sign-in with it alone; the listener still takes one callback with a matching `state`. One unit test covers the copy, and the refusal before and after a sign-in.

## ADR-190 — The other sources: five cards, one draft (3.5)

**Context.** §3.5 lists five more sources. 3.1 to 3.4 already turn a file or an API's lists into a draft, then sessions, matching, review and ghosts.
**Decision.**
- Every source ends in the same import draft as a file (`imports.fromLists`, ADR-183), so matching, review, ghosts and resume are unchanged. Formats `deezer`, `lastfm` and `listenbrainz` join `spotify-api` as `API_FORMATS`: they never come from the parser, and a session of one shows no file name.
- Each session's `source_ref` says where its list lives, for 3.6: `deezer:playlist:<id>`, `lastfm:user:<name>:loved`, `listenbrainz:playlist:<mbid>`. No migration.
- YouTube Music playlists and albums need no matching: yt-dlp lists their songs. Their card opens the import sheet (2.5), which previews the entries and queues them, with "New playlist" to keep them together. A unit test replays a YouTube Music playlist through the fake yt-dlp; that scenario was written by hand from playlist.resolve, not captured, and album links (`browse/MPREb_…`, `OLAK5uy_…` lists) are untested: both need a real run with the pinned yt-dlp. Linking one is 3.6's job.
- Apple Music and iTunes: the library XML (ADR-195) or a single playlist's "Unicode text" export, which 3.1's CSV adapter already reads (UTF-16, tabs).
**Consequences.** The Import playlists page holds every source. A YouTube Music playlist becomes a normal playlist of downloaded files, not an import session, so it has no review queue; nothing in it needs one.

## ADR-191 — Deezer's public API as checked on 2026-12-17 (3.5)

**Context.** §3.5: a public playlist without auth; verify it is still open. developers.deezer.com's API pages asked for a Deezer login, so the docs could not be read; the API itself was checked live on 2026-12-17.
**Decision.**
- Open: `GET https://api.deezer.com/playlist/{id}` answers without a token: `title`, `creator.name`, `nb_tracks`, `public`. `GET /playlist/{id}/tracks?index=N&limit=1000` pages the songs as `{data[], total, next?}`; `limit=1000` returned a whole 100-song list in one page. Nusic sends nothing else: no token, no cookie (the net client omits them, though Deezer sets some).
- From a song: `type` (only `track` is kept, so episodes are left out and counted), `title`, `artist.name`, `album.title`, `duration` (seconds), `isrc` (kept when valid). `readable: false` (not playable in the server's country) is still a song and is kept.
- Errors come with HTTP 200 as `{"error": {"type", "message", "code"}}`: 800 "no data" (private or missing) says the playlist can't be read; 4 (quota) says to try later; anything else says Deezer can't be reached.
- Links: a playlist number, or `deezer.com/[lang/]playlist/<id>` over HTTP or HTTPS (only the number is used; the request always goes to `https://api.deezer.com`), with no credentials. Short links (`deezer.page.link`, `link.deezer.com`) are refused with a hint to open them and copy the full link: following them means a request Nusic doesn't otherwise need, to a host that isn't listed.
**Consequences.** If Deezer closes the API, reads fail as "can't be reached" and the card stays; `tests/net/sources.net.test.ts` reads an editorial playlist to notice. The page size and quota could not be read in the docs; Nusic sends one request a second (ADR-194).

## ADR-192 — Last.fm loved tracks with the Scrobbling page's connection (3.5)

**Context.** §3.5: the user's own API key. 4.9 already stores a Last.fm key, secret and session in the secret store (ADR-300, ADR-301). Rule 9: last.fm/api answered HTTP 402 to the web-fetch agent on 2026-12-17 and the Wayback Machine refused it, so the docs could not be re-read.
**Decision.**
- No second sign-in: the card uses the Scrobbling page's credentials through `scrobbles.credentials('lastfm')`; without them it offers "Connect Last.fm…", which opens that page. Connecting there turns scrobbling on, and the card says it can be switched off there. (Superseded by ADR-197: connecting no longer turns scrobbling on.)
- `user.getLovedTracks` with `user`, `limit=1000`, `page`, as a signed POST with the session key, like every other call of 4.9's client (pylast does the same). The key, session and signature travel in the body, never the URL. Paging follows `@attr.totalPages`, up to 10,000 songs; one song comes back as an object, not a list, and both are read. A track's `mbid` is kept when valid.
- Errors: Last.fm's refusal of the key or session says to reconnect on the Scrobbling page; rate limits say to try later.
**Consequences.** The method's shape is from Last.fm's API as last published and 4.9's client; the 1,000 page size is unverified. Both are checked by the opt-in net test with the maintainer's key and session.

## ADR-193 — ListenBrainz playlists as checked on 2026-12-17 (3.5)

**Context.** §3.5: JSPF playlists with the user's token. 4.9 stores the token and user name (ADR-300). listenbrainz.readthedocs.io (Playlists API, Core API rate limits) was read on 2026-12-17 and the API checked live.
**Decision.**
- `GET /1/user/{user}/playlists` (the token shows private ones too) and `/playlists/createdfor` (made for the user, such as weekly jams), `count=100` and `offset`, until `playlist_count`. Each entry is JSPF without songs; its MBID comes from `identifier`. Up to 1,000 are listed in one picker, the user's own first.
- `GET /1/playlist/{mbid}` returns JSPF, read by 3.1's JSPF adapter (`jspfList`): track `identifier` holds `https://musicbrainz.org/recording/<mbid>`, `duration` is in milliseconds. Up to 16 MiB a playlist.
- The token goes only in `Authorization: Token`. Live: a listing with a bad token answers 401 ("reconnect on the Scrobbling page"); a missing playlist answers 404 whatever the token, so a 404 while reading names the playlist as gone and the others are still read. Some requests without a browser's headers got an HTML "verifying your browser" page; that reads as "can't be reached".
- The docs give 30 requests per 10 s (`X-RateLimit-*`); the net client honors `Retry-After` (ADR-087).
**Consequences.** Lists made for the user change weekly; 3.6 can link them by MBID.

## ADR-194 — One read at a time, a second apart (3.5)

**Context.** services.md asks every service to be polite; Deezer had "caching" as its politeness.
**Decision.**
- `src/main/sources/service.ts` reads one source at a time (a second click says one is already being read) and spaces every request a second apart, across all three APIs and the ListenBrainz listing: requests wait their turn in one queue. A read requests at most 100 pages (`PAGES_MAX`), and a listing at most 1,000 playlists' worth, however many the server says are left. Once the draft is full (100,000 songs), the remaining ListenBrainz playlists are not fetched; the notice names them from the last listing.
- No response cache: every read is a click, and a cached list could hide an edit the user just made. The ListenBrainz listing runs once each time its card shows.
- Errors become one notice each; the ListenBrainz listing's show on its card instead.
**Consequences.** A 10,000-song Deezer playlist takes about 10 requests and 10 s; a Last.fm account with 10,000 loved songs the same.

## ADR-195 — Apple Music and iTunes library XML (3.5)

**Context.** §3.5: the library XML export, with zod checks and size caps and no new dependency. The export is a plist with Apple's DOCTYPE; 3.1's XML reader refuses any DOCTYPE (security.md, XXE and entity expansion).
**Decision.**
- The adapter runs in the parser utility. Only Apple's exact plist DOCTYPE (`-//Apple//DTD PLIST 1.0//EN` or the older `-//Apple Computer//…`, with Apple's DTD URL and no internal subset) is removed before parsing; anything else, such as an internal subset or a second DOCTYPE, still refuses the file. The plist becomes plain data (a `__proto__` key is dropped) and is checked with zod.
- One list per user playlist, in the file's order. The Library (Master), built-in lists (`Distinguished Kind`: Music, Movies, Podcasts…) and folders are skipped. With no user playlists, the Library itself is the list. Videos and podcast episodes are left out and counted.
- `Location` (`file://localhost/C:/…` on Windows, `file:///Users/…` on macOS) is read as a path, as M3U paths are: matched against the library, never opened.
- The 32 MiB file cap stays: about 15,000 to 20,000 songs of library XML. 3.1's 100,000-entry cap across a file's playlists still drops the playlists past it without naming them (ADR-150); a library with many large playlists can reach it. Follow-up: count and name them in the draft.
**Consequences.** Bigger libraries should export single playlists instead; the error says the file is too large. Apple Music on Windows (the new app) exports the same format: unverified, no sample.

## ADR-196 — The cards, their commands and their tests (3.5)

**Context.** Every action is a command; theming hooks are public; no real hosts in CI.
**Decision.**
- `import.fromSource` (UI; in the palette as "Import from another source", one entry per source) opens Import playlists at the card and focuses its first control. `import.deezer` (a link), `import.lastfmLoved` and `import.listenbrainz` (MBIDs) run in main; Deezer's and ListenBrainz's are reached through `import.fromSource`. The listing is the request `listenbrainz.playlists`.
- Each card says what it sends and to which host. The ListenBrainz picker is Spotify's (`Picker`, virtualized).
- Theming hooks: `source-*` (`source-youtube-music`, `source-apple`, `source-deezer`, `source-lastfm`, `source-listenbrainz`) with `data-state`, `source-deezer-link`, `listenbrainz-playlists`, `listenbrainz-playlist`.
- `tests/fixtures/sources.ts` fakes the three APIs from ADR-191 to ADR-193's shapes, with made-up songs, token and keys; unit tests route the net client's transport to it, and E2E and `npm run shot -- imports --sources` answer HTTPS on the `nusic-net` session. `tests/net/sources.net.test.ts` reads Deezer live, checks ListenBrainz's refusals, and with the maintainer's credentials lists and reads their ListenBrainz playlists and Last.fm loved tracks.
**Consequences.** The fakes can drift; the net test is the check, run by the maintainer.

## ADR-197 — Connecting a scrobbling account signs in; only the switch sends (3.5)

**Context.** ADR-300 (4.9) made connecting ListenBrainz or Last.fm turn scrobbling on. 3.5 reuses those connections to import loved tracks and playlists, and its cards send the user to the Scrobbling page to connect. Someone who connects only to import would then start sending every song they play to the service. CLAUDE.md: private by default, every external service opt-in.
**Decision.** Connecting stores the credentials and nothing more; `scrobble.listenbrainz` and `scrobble.lastfm` change only through their switch (shown on the card once connected, under its disclosure) or the settings. Disconnecting still turns the switch off. The Scrobbling page's intro and the import cards say so.
**Consequences.** One more click for someone connecting to scrobble. Imports from those services never start scrobbling. The scrobbler's unit tests check that a connection leaves the switch off.

## ADR-200 — A song removed from the library stays out of scans until the user brings it back (4.9)

**Context.** phase-4 §4.9: "Remove from library" changes the database only, so the file stays on disk, and the next scan or the watcher would add it straight back. The spec doesn't say what keeps it out, how the user lets it back in, or how that meets watch folders and portable libraries (5.4). Rule 7: the safer reading, here. The user said "not in my library", so nothing brings the song back unless the user acts.
**Decision.**
- **What is kept out.** `removed_files(root_id, rel_path, size, mtime_ms, at)` (migration 0023, data-model.md §Library). `LibraryRepo.removeTracks(…, { keepOut })` writes a row for each song "Remove from library" takes out, a missing one included: its drive may only be unplugged, and would bring it back when plugged in. Two removals write no row: the Doctor's "remove missing songs", whose files are gone for good, and a file sent to the trash.
- **Scans.** The scanner receives these paths as known files, so it doesn't read an unchanged one. `applyBatch` drops any record at such a path, even after the file changed (it records the new size and mtime). The watcher only queues scans, so it is covered too. The rows are keyed by path: a file the user renames or moves inside the folder is a new file and comes in.
- **What lets a song back in (on purpose):**
  - Undo: the `library_remove` entry deletes the rows of the songs it restores.
  - **Bring back N removed songs** on the folder's row in Library folders.
  - `library.addBackRemoved` in the palette (with no folder given: every folder in the library; a folder taken out of it keeps its rows). Both forget that folder's rows and rescan it; the songs return as new songs, with their history in Stats through the play snapshots.
  - A file Nusic files itself at that exact path: a download, a watch-folder import or a manifest rebuild. `library.index` clears the path first.
- **What doesn't let it back in:** the file changing, removing the folder and adding it again (a re-added folder keeps its ID and its rows), or a rescan. A song filed at such a path in another way (a tag-editor rename onto it) wins over the row: scans read it as usual.
- **Watch folders (5.4).** No effect on them. Their imports copy into the managed folder, and `fileInto` never overwrites, so a song imported again arrives under a free name and is on purpose. A watch folder is never a library folder (ADR-340), so its files are never "removed songs".
- **Portable library (5.4).** The rows live in the library's own database (`.nusic/library.sqlite`), with paths relative to its folder. They travel with it to any mount point, drive letter or OS.
**Consequences.**
- Bringing back works per folder, not per song. A per-song list (a view of `removed_files`) can come when asked for.
- A row for a file the user later deletes by hand stays. It matters only if a different file is later put at exactly that path by hand; that file stays out, and the folder's Bring back button counts it.

## ADR-201 — One removal path in the library; the deletion wording in menus, the palette and Stats (4.9)

**Context.** §4.9: "Remove from library" (database only) and "Delete file" (OS trash, a confirmation, an undo notice, optional "don't download again") everywhere songs are. 4.8 built removal and trash for the Doctor (ADR-295); ADR-307 deferred these actions until it landed.
**Decision.**
- **One path.** `src/main/library/removal.ts` holds removal, trash and their undo handlers, moved out of `src/main/doctor/service.ts`. The Doctor now calls it: missing songs only for its remove, and a kept copy for its trash. The notices and confirmations are shared; the Doctor's ones moved to the library's i18n keys.
- **Commands.** `track.removeFromLibrary` and `track.deleteFile` (main, track IDs). The UI commands `list.removeFromLibrary` and `list.deleteFile` run them on the focused list's selection, and the palette lists them when it opens over a list with a selection (ADR-324). There are no default keys: Delete already removes from Up Next and playlists, and a key that trashes files should be the user's own binding.
- **Menus.** Every song table's menu ends with **Remove from library** and **Delete file…**, after the "go to" entries, for the selection as a whole. On the Stats page, each top song still in the library gets a menu button (and right-click) with the same song menu. A song only in history has no menu.
- **Asking first.**
  - **Delete file…** always asks in a native dialog naming up to 12 files (ADR-415, security.md §7). Songs whose files are already missing aren't sent to the trash; when only such songs are chosen, a notice says to remove them from the library instead.
  - **Remove from library** asks natively, with the same list, when more than one song is chosen, because batch operations show what they will do. One song goes at once, with Undo on its notice. The Doctor's own preview stands in for its confirmation.
- **Limits.** One action takes at most 2,000 songs (`EDIT_MAX`, the cap on the undo payload); a larger selection is refused with a notice.
- **The queue.** Removed songs leave Up Next through `Player.dropTracks`, which had no caller since 1.1; a playing song finishes.
- **Only files inside the library.** Before a file goes to the trash, its real path (links resolved) must be inside its folder's real path, as for the media protocol and tag writes (security.md threat 3); otherwise it stays, and the notice counts it as not moved. Songs of a folder taken out of the library can be removed from it, but their files aren't trashed.
- **The trash isn't scanned.** The walk and the watcher skip `$RECYCLE.BIN` and `System Volume Information` as well as dot-folders, so a file trashed from a library on a Windows drive's root doesn't come back as a song (the Linux and macOS trash folders are dot-folders already).
**Consequences.** The Doctor's behavior is unchanged except one notice when a trash finds nothing (a race), and the trash's containment check. Its "removed N songs" notice keeps its old words; the "file stays where it is" one is for Remove from library. Undo of either kind is ADR-295's.

## ADR-202 — "Don't download again" is a checkbox in the native confirmation (4.9)

**Context.** §4.9 and data-model.md §Downloads: deleting a downloaded song offers "don't download again", pre-ticked when it came from a linked playlist. Its sources then go to `excluded_sources` and its playlist items become ghosts with reason `excluded`. The confirmation must be native.
**Decision.**
- The box is Electron's `showMessageBox` checkbox, so it stays in the native dialog. It is offered only when a chosen song has a row in `track_sources`. It is ticked when one of those songs is in a `linked` playlist: the spec's "came from" isn't recorded per song, and a song in a linked playlist is the one its next sync would download again, so ticking it there is the safer reading (rule 7). 3.6 makes linked playlists; until then none exist, and the unit test makes one by hand.
- When the box is ticked, the same transaction that removes the rows does two things:
  - each source of the deleted songs goes into `excluded_sources` (reason `deleted`);
  - their playlist items become `excluded` ghosts. Items of songs without a source are `removed` ghosts.

  The download duplicate guard already skips excluded sources (2.3), and 3.6's sync is to check them too.
- Undo (`trash`) puts the rows back, relinks `excluded` ghosts as well as `removed` ones, and deletes the exclusions of the songs it restored (reason `deleted` only; an exclusion from elsewhere stays).
- "Remove from library" doesn't offer the box (the spec gives it only to Delete file), and neither does the Doctor's trash, which keeps another copy of the song.
**Consequences.** No page lists excluded sources yet, so after the undo window the only way to download one again is through the database. 3.6 (linked playlists), which uses them most, should add one.

## ADR-203 — The removal part of 4.9 was built after 4.8 and 3.4 (closes ADR-307)

**Context.** ADR-307 left "Remove from library" and "Delete file" for after 4.8's removal core. Rule 2 works milestones in order; the maintainer allowed parallel work.
**Decision.** Built on the m3.4-spotify tip, which holds 4.8 and 4.9. Migration 0023 chains from 0022 with a later `when`, and adds only `removed_files`. The phase file lists no exit criteria for this part. The spec's wording stands in for them, each with a test:
- removal and trash with their confirmations, the box and undo (`removal.test.ts`, and the Doctor's tests through the shared path);
- remove, rescan, undo, and trash then undo with the playlist ghost; a selection through `list.removeFromLibrary` and the Bring back button (`tests/e2e/removal.spec.ts`).
**Consequences.** ADR-307 is closed. STATUS.md can mark 4.9 done.

## ADR-210 — A playlist's link lives in `playlists.link_json`; no `subscriptions` table (3.6)

**Context.** phase-3 §3.6 links an imported playlist to its source and follows a channel's or artist's uploads. data-model.md drew a `subscriptions` table beside `playlists.link_json`, which no code used. Two homes for one link can disagree, and a migration is a cost every later milestone carries.
**Decision.**
- The link is `playlists.link_json` (`LinkSchema` in `src/shared/linked.ts`): its source, whether it is on, whether it follows uploads, its interval in hours, auto-download, a follow's length filter, the last upstream list's keys (yt-dlp lists), the import items waiting to be downloaded, when it was checked and is next due, its last change and its last error.
- `kind` is `linked` while the link is on and `manual` when it is off, so the "don't download again" default (ADR-202) and the sidebar's icon follow it. Unlinking keeps the source, so the page can offer the link again.
- A playlist the import sheet makes from a YouTube Music, YouTube or SoundCloud link records `{ source }` when it is created. A Spotify playlist's source is its import session's `source_ref` (ADR-183).
- A followed channel is a linked playlist too: following makes one.
- No migration. `import_items.status` gains `removed` (an item whose entry left upstream); the column is text, so only the Drizzle enum changes, and `drizzle-kit generate` finds nothing to migrate.
**Consequences.** `subscriptions` is not created and data-model.md says so. Deleting a linked playlist deletes its link, and Undo brings both back. The manifest (5.4) exports linked playlists' songs as playlists but not their links, since another machine may not have the same Spotify sign-in.

## ADR-211 — What can be linked, and how it is read again (3.6)

**Context.** §3.6 names Spotify, YouTube Music and SoundCloud. 3.5 added Deezer, Last.fm loved tracks and ListenBrainz playlists, and 2.5 imports YouTube, Bandcamp and Internet Archive lists. Spotify's playlist `snapshot_id` would save re-reading an unchanged list. It is in the reference, but it is unverified on the Personal tier, and Nusic has no contract test for it.
**Decision.**
- Linkable: a Spotify import session (a playlist or Liked Songs, by `spotify:playlist:<id>` or `spotify:user:<id>:collection`), and a playlist, channel or artist page on YouTube Music, YouTube or SoundCloud (`linkSite`). Nothing else is offered. Deezer, ListenBrainz and Last.fm stay one-time imports until asked for; Bandcamp and the Internet Archive don't change often enough to need it.
- Spotify lists are read again with `spotify.readList`: the same paged reads as an import, through the net client, with nothing told. Liked Songs need `user-library-read` and the same account. A list longer than an import reads (10,000 songs, `ITEMS_MAX`) is refused, because the cut would read as its oldest songs removed.
- yt-dlp lists are read again with `downloads.listEntries`: one `-J` resolve under the source's rate budget, a Network Activity row, the same entry screening as a look-up. It is refused offline and for any site but the three. A list past 5,000 entries (`MAX_ENTRIES`, as a look-up keeps) is refused for the same reason.
- The whole list is read each time; no `snapshot_id`.
**Consequences.** A daily check of a 500-song Spotify playlist is 5 requests. When `snapshot_id` is verified it can skip unchanged lists.

## ADR-212 — How a re-check changes the playlist (3.6)

**Context.** §3.6: upstream changes are applied as a diff, upstream removals never delete files, the change is undoable, and an excluded source is not downloaded again. A playlist may also hold songs the user added by hand, or rows a sync can't tell apart.
**Decision.**
- **Keys.** A Spotify entry is known by its normalized title and artists (as matching reads it, ADR-151). A yt-dlp entry is known by `kind:id`. The last list is the session's live items (Spotify) or `link.keys` (yt-dlp).
- **Rows.** A row stands for an entry through its import item (`$.item` in its ghost, or its track's item), its ghost's `$.source`, or its track's `track_sources`. Removal ghosts keep both (`LibraryRepo.removeTracks`), so a song the user deleted still stands for its entry.
- **The plan** (`plan()` in `src/main/import/linked.ts`):
  - Each entry takes the first unused row with its key. Only an entry new since the last list is added when no row stands for it: an entry the user left out at import, or a row the user took out of the playlist, stays out.
  - Rows whose entries upstream dropped go, never more of a key than upstream dropped.
  - Every other row (added by hand, or unknown) stays right after the row it followed.
  - Counts: added, removed, and moved (kept entries outside their longest increasing run).
- **One edit.** The rows are deleted, moved and added inside `PlaylistRepo.sync`, one `playlist_edit` snapshot with Undo on its notice. No file is touched. A Spotify list's items follow too: kept ones are renumbered, added ones are inserted `pending` at their place (matching adds their rows, ADR-151), and dropped ones become `removed`.
- **Undo** puts the playlist back but keeps the new last list, so the next check applies only later upstream changes; the user's undo sticks.
- **The first look.** Linking a Spotify list applies what changed since its import. Linking a yt-dlp list only records its entries: songs the user left out at import stay out.
- **New yt-dlp entries** become the library's track when a `track_sources` row has their ID. Otherwise they become a ghost with `$.source`, filled when that source is downloaded (manifest.ts `filled`). An excluded source becomes an `excluded` ghost.
**Consequences.** A song upstream renamed reads as one removed and one added. Two rows with the same key, one added by hand, are told apart by order only. After an undone Spotify sync, a restored row of an item marked `removed` has no key; if upstream adds that song back, it shows twice.

## ADR-213 — Re-checks: while the app runs, jittered, one at a time, never offline (3.6)

**Context.** §3.6 and the brief: re-checks only while Nusic runs, on a jittered schedule (daily by default, at least 6 hours), through `src/main/net` or the yt-dlp runner, within each service's limits, in Network Activity, stopped by offline mode.
**Decision.**
- A one-minute timer (unref'd) starts after the UI is ready and stops at quit. Each tick first looks at what matched (ADR-215), then runs the most overdue check, one at a time.
- Intervals: every 6 or 12 hours, daily (the default) or weekly. `LinkSchema` refuses less than 6 hours and more than 168, so a hand-edited value can't go lower either.
- The next check is the interval ±10% after this one. Before it reads anything, a check moves the next one an hour on, so a check that breaks can't repeat every minute. A failed check is tried once more an hour later, then at the playlist's interval, and its error shows on the page. Changing the interval counts from the last check.
- Check now says why it can't run (offline, unlinked) in a notice.
- Offline: ticks do nothing and Check now is refused; a due check runs once offline mode is off.
- Every read is the Spotify client or a yt-dlp resolve under the rate budget (ADR-211), so each is a Network Activity row and counts against its site.
- Check now is `playlist.checkLink`; a notice says when nothing changed.
**Consequences.** A laptop asleep for a week checks each list once when it wakes, a minute apart. No check runs while the app is closed.

## ADR-214 — Following a channel's or artist's uploads (3.6)

**Context.** §3.6: following a YouTube channel's or SoundCloud artist's uploads is opt-in, with duration filters to skip non-music.
**Decision.**
- **Opt-in only.** `import.follow` from a channel's import card ("Follow new uploads"), or linking a playlist made from a channel's page. Nothing is followed otherwise.
- **The source.** A YouTube channel is read from its Videos tab (`/@name/videos`, `/channel/…/videos`), and a SoundCloud artist from `/<user>/tracks` (`uploadsOf`). Each check lists only the newest 50 (`-I :50`, as ytdlp-runner.md prescribes).
- **What joins.** Only uploads not seen before, oldest first, at the end. What the channel had when followed is "seen" (up to 5,000 keys); an upload that disappears leaves its song alone.
- **The length filter.** Songs of 1 to 15 minutes by default; also 2 to 8 minutes, or any length. An entry whose length yt-dlp doesn't list passes. A shortest length above the longest is refused.
- The playlist is named after the uploader. Following a channel already followed opens its playlist.
**Consequences.** A channel that posts more than 50 videos between checks loses the oldest of them. A shorter interval helps there.

## ADR-215 — Auto-download: off by default, quiet, and never an excluded source (3.6)

**Context.** §3.6 downloads what a linked playlist adds. A download nobody pressed must not open dialogs or views, must respect the first-run notice and "Other (experimental)" (ADR-133), and must never fetch a source the user excluded (ADR-202).
**Decision.**
- **Off by default.** It is one switch per playlist, "Download new songs by themselves".
- **Quiet.** Downloads are queued with `queueMatched(urls, quiet)`: no question, no navigation, no tool prompt. A quiet queue is refused while the legal notice hasn't been accepted, for any "other" site, and for a link that came from outside (which must be asked about).
- **Refused.** When the queue refuses (the notice, no download folder, a missing tool), the links wait in the link (`urls`) and its page shows why. They are queued with the next check that goes through.
- **yt-dlp lists and follows** queue the new entries' links after the sync.
- **Spotify lists.** Once its session has finished matching and searching, each added item is looked at. This happens with auto-download off too. An `auto` match of an excluded source turns its row into an `excluded` ghost; with auto-download on, the other `auto` matches are queued. Items waiting for review stay in the review queue as usual.
- **Exclusions.** An excluded source is never queued: its row becomes an `excluded` ghost. The duplicate guard still checks `excluded_sources` for anything queued another way.
**Consequences.** A Spotify addition that needs review is downloaded only when the user downloads the import.

## ADR-216 — Where a song came from: a dialog with three actions (3.6)

**Context.** §3.6: a provenance panel on a downloaded track with its source URL, originating import, match score, tool version and date, and Find better source, Re-download and Open source (through `openExternalSafe`). An in-place replacement of a file (a better source) would replace a library file (ADR-449's `writing` lane) and needs its own design.
**Decision.**
- **Opening it.** "Where it came from…" in a single song's menu, or `track.showSource` (without a track: the song playing) opens a dialog. It shows each `track_sources` row with its import session's name and the match's score. A song not downloaded says so.
- **Open source.** `track.openSource` opens the first source URL through `openExternalSafe` (https, http or mailto only), and says so when there is none it may open.
- **Find a better source** opens Find music with the song's artists and title (`find.open`).
- **Download again** (`track.downloadAgain`, a UI command) puts the source link in the import sheet, to be looked up. The duplicate guard then says the song is in the library, and the Downloads view's "Download anyway" fetches a second copy.
- A song downloaded from a link, or from a playlist link in the import sheet, has no originating import: the dialog says "Downloaded from a link".
- **Replacing a file in place is not built.** It is a maintainer choice, and it would go through `analysisQueue.writing` (ADR-449).
**Consequences.** "Download again" leaves the old file. An excluded source can be fetched again through it ("Download anyway"), which is the only way back for a single song. ADR-202's page listing excluded sources is not built.

## ADR-217 — 3.6 was built on the 4.9 tip (3.6)

**Context.** Rule 2 works milestones in order; the maintainer allowed parallel work. 3.6 builds on 3.1–3.5, the download jobs (2.3) and 4.9's removal path.
**Decision.**
- Built on 8e0a441 (3.4, 3.5 and 4.9's removal part) and rebased onto 2aefa9e (7.1).
- Migrations: none (ADR-210).
- The exit criterion "Linked-playlist diff and resync work against recorded fixtures; an excluded source is not re-downloaded" is `[auto]`:
  - `src/main/import/linked.test.ts`: the plan; a Spotify list's sync and undo with answers in the fake Web API's shapes; a YouTube Music list's sync with the fake yt-dlp's `linked` scenario (hand-written in yt-dlp's shape, with made-up songs; the exit criterion's "recorded" is read as ADR-165 reads it), where an excluded entry is never queued; a follow's filter; the schedule.
  - `src/main/downloads/service.test.ts`: the same scenario read through the real fake yt-dlp, with its Network Activity rows.
  - `tests/e2e/linked.spec.ts`: follow, check, stop, and the provenance dialog.
**Consequences.** Nothing in 3.6 is `[manual]`. A real channel or playlist can be read with the shot script's `--follow` only against the fake yt-dlp; reading a real one is a `[local]` check for the maintainer.

## ADR-220 — Main decides each join; the engine makes it and reports `advanced`

**Context.** §4.1 needs boundaries on the audio clock, so the engine must start the next track without a round trip through main. But the queue, shuffle, repeat and settings live in main (architecture.md §8).
**Decision.**
- Main computes the join for the current track and the one after it (`src/main/player/join.ts`, pure). It sends the join with `player.load` (`next`) and, whenever the queue or a join setting changes, with the new `player.next` event. The join has:
  - the next item;
  - `join`: `gapless`, `crossfade` or `cut`;
  - `fade`, in seconds;
  - the skip-silence offsets `outAt` and `inAt` (ADR-224).

  The engine ignores a `player.next` for a track it no longer plays.
- The rules apply in order:
  1. An **album run** is `gapless`. That means the same album and the next track number, or track 1 of the next disc. So crossfade is off inside an album (album-aware).
  2. With `playback.gapless` set to `always` and no crossfade, every join is `gapless`.
  3. Otherwise a crossfade above 0 gives `crossfade`, else `cut`.
- The engine joins by itself and reports `advanced` with the new track. Main then moves the queue to the step it announced, without reloading.
  - Both sides count the advance as a new `seq`. The engine's next reports (an error on the new track) are then current before `player.next` reaches it.
  - Main caches that step per queue state, so a reshuffle at a repeat-all wrap matches what the engine was told.
  - An `advanced` that doesn't match (a race with a queue edit) makes main load the queue's track instead, one `seq` further on, so reports about the wrong track are stale.
- A fade is clamped to half of each track. `outAt` ends the outgoing track early.

**Consequences.**
- The engine never needs the queue. `ended` stays the path when nothing is next.
- Under shuffle, a join is gapless only when shuffle happens to put an album's next track next. That matches "consecutive tracks of the same album in order".

## ADR-221 — The engine's worklet tap is a side branch on the mix

**Context.** The handoff captures 2048 frames of the element's output with their audio-clock frame (ADR-008). Tests need the same tap (testing.md §4).
**Decision.**
- `src/engine/tap.worklet.ts` is bundled with `?worker&url` and served from `nusic-app://`, because the CSP blocks `blob:` worklets.
- It sits on the mix as a side branch (mix → tap → gain 0 → destination). It adds no latency and nothing to the signal path.
- It serves several requests at once: frame captures (`{ start, data }`) and level onsets. The handoff and a test capture can overlap.
- The handoff:
  1. Estimates the element's position at the capture's first frame as `el.currentTime − (ctx.currentTime − start / rate)`, and searches ±20 ms around it.
  2. Starts the BufferDeck 0.1 s ahead, at frame `ceil((now + 0.1) × rate)`. Its offset is the matched offset plus the frames since the capture.
  3. Ramps both decks over 10 ms, and unloads the element when its ramp ends.
- There is no capture within 250 ms of a seek, while the element is seeking, or during a fade.

**Consequences.**
- On the noise fixture, the handoff offset equals the element's exactly (`gapless.spec.ts`).
- The seek test keeps its ScriptProcessor (ADR-045, amended).

## ADR-222 — Per-track loudness is a gain stage on each deck

**Context.** 4.2 is adding loudness normalization in parallel, as "a small GainNode hook". The §7 graph has one `normalization` gain after the mix. During a crossfade, though, two tracks with different loudness sound at once.
**Decision.**
- Every deck has `trackGain → fade` before the mix.
- `trackGain` is the per-track loudness stage. The transport's `level(deck, item)` sets it from the item's `gainDb`, 4.2's normalization (ADR-237, as amended). The handoff's buffer deck takes the same item's gain.
- `fade` belongs to the transport.
- `graph.normalization` stays a whole-mix pass-through, kept for a later whole-mix stage or for removal.

**Consequences.** architecture.md §7 shows the per-deck stages. Rebased onto 4.2, the gain arrives on `PlayItem` (ADR-237).

## ADR-223 — Fallbacks: a 0.3 s crossfade, and a handoff window capped at ±3 s

**Context.**
- ADR-008 says "fall back to a short crossfade" over the cap, or when no handoff succeeds. It gives no length.
- §7 widens the handoff window after a seek by the class bound, and skips Unbounded tracks.

**Decision.**
- A `gapless` join that cannot be exact becomes a **0.3 s** equal-power crossfade. It fades into the spare element, preloaded at the next track's start, and is logged as `fallback`.
- After a seek on an Approximate track, the window is ±(20 ms + max(0.5 s, 1% of the duration)), **capped at ±3 s**. A wider window would correlate 2048 frames against several million lags. A larger TOC error falls back to the crossfade.
- An Unbounded track is an MP3 without a Xing/VBRI header. It is recognised when its element duration (a bitrate guess) is off from the decoded buffer's by more than max(1 s, 2%).
  - After a seek on such a track, the handoff is skipped.
  - Before any seek, the element is exact, so the handoff runs.
- Buffers need the library's duration to be budgeted. A track without one falls back.
- Buffers are decoded only while playing, so a paused or restored queue holds none. A decode that is pruned (the user skipped) still finishes and allocates before it is dropped, so skipping quickly through a run can briefly exceed the cap. The 20-track test measures held buffers only.

**Consequences.** A cap of 0 MB turns buffers off, and every gapless join becomes the 0.3 s crossfade (tested).

## ADR-224 — Skip silence reads 4.2's offsets; 4.1 owns only the hook

**Context.**
- Skip silence "uses the analyzer's offsets at playback time only". The analyzer is 4.2, built in parallel.
- 4.2 defines the columns (ADR-232, and its schema comments), in milliseconds:
  - `silence_start_ms` is where sound starts, 0 when there is no leading silence;
  - `silence_end_ms` is where the trailing silence starts, and is null when sound runs to the end.
  - Both are null until the track is analyzed. A track silent throughout gets 0 and null.

**Decision.**
- `playback.skipSilence` is off by default. When on, main:
  - starts a track at `silence_start_ms` when it starts from the top;
  - ends it at `silence_end_ms` by joining early (`outAt`).
- It never applies inside a gapless run, which plays exactly as recorded.
- The offsets are null-safe: no row means no skip.
- The E2E injects offsets into `tracks` directly.

**Consequences.**
- Rebased onto 4.2, main reads the offsets from the columns through `playbackInfo()`, the one source. `player.analysis` no longer carries them (ADR-237, as amended).
- A fade-out quieter than −60 dBFS counts as silence (ADR-232), so skip silence cuts it.
- If 4.2 changes those semantics, `playbackInfo()` and `join.ts` follow.
- Files are never touched.

## ADR-225 — The Deck interface after 4.1 (amends §7, closes ADR-044)

**Context.** §7 gives `Deck` an async `load()` and an `output` node. ADR-044 left it to 4.1 to reconcile the two.
**Decision.**
- `load()` is not on the interface:
  - A MediaElementDeck loads URLs and is reused. The transport keeps two: the current one and a spare preloaded with the next track.
  - A BufferDeck is built around a buffer that is already decoded, so it has nothing to load. It is dropped with its track.
- Instead of `output`, each deck exposes `trackGain` and `fade` (ADR-222), plus `trackId`, `playing` and `approximate`.
- `play(when?)` returns a promise, because `HTMLMediaElement.play()` does.
- A BufferDeck reports the library's duration, as the element deck does (ADR-018), so the progress bar doesn't jump at the handoff. Its own timing uses the buffer's length.

**Consequences.**
- architecture.md §7 is amended.
- The transport (`src/engine/transport.ts`) owns decks, decoding, the handoff and joins. `main.ts` only wires it to IPC and MediaSession.

## ADR-226 — The 4.1 settings

**Context.** §4.1 names "setting: always attempt" for gapless, and makes the memory cap "a setting". The spec says nothing about scopes or limits.
**Decision.**
- `playback.gapless`: `album` (default) or `always`, profile scope. `always` joins every track gaplessly when the crossfade is 0. Outside albums, a crossfade still wins.
- `playback.skipSilence`: boolean, off by default, profile scope.
- `playback.bufferCapMb`: 0–4096, default 300, **app** scope, because memory belongs to the machine and not the listener. 0 turns buffers off.
- The crossfade setting's maximum comes from `CROSSFADE_MAX_SECONDS` (12) in `src/shared/player.ts`, which the IPC schema shares.

**Consequences.** To confirm with the maintainer: `always` is narrower than "every boundary is buffer to buffer", because a crossfade wins outside albums.

## ADR-227 — A pause, a seek or a new track during a fade ends the fade at once

**Context.** During a crossfade or a handoff ramp, two decks sound. The spec doesn't say what a pause or a seek means then.
**Decision.**
- Any transport command settles the fade first: the outgoing deck stops and the current one goes to full level.
- Then the command applies to the current deck, and the next track is prepared again.
- A queued next buffer is unqueued on a pause or a seek, and queued again from the new position when playing.
- Play while playing does nothing. An OS Play can arrive while playing, and a BufferDeck would otherwise restart where it began.
- A BufferDeck resumes and seeks on a whole frame 30 ms plus the device's base latency ahead. A start on a frame already rendered would begin late, and the join queued on its end would overlap by that much (the 2 ms click spike S2 measured).
- A cut releases the outgoing deck after advancing, so its element stops.

**Consequences.**
- Pausing during a crossfade and then resuming plays only the incoming track.
- Resuming or seeking a BufferDeck takes up to about 50 ms longer to sound than the element would.
- Exactly one deck stays current, so the position reported to main and MediaSession is never ambiguous.

## ADR-228 — How 4.1's E2E measures joins, fades and click → audio

**Context.** The exit criteria ask for:
- measured gaps;
- a ±1-frame handoff;
- click → audio against testing.md §8;
- a memory cap held across 20 tracks;
- an equal-power fade.

The tests need fixtures and the engine's tap.
**Decision.**
- **Fixtures.**
  - `gen:fixtures` adds the gapless split in M4A, Vorbis and Opus, a 660 Hz tone, and 8 s of seeded noise, all generated.
  - A fixture resolver, in dev and e2e builds only, maps `nusic-media://track/N` to the N-th audio file of `NUSIC_FIXTURE_DIR`, in sorted order, for offline rendering.
- **Gaps.**
  - S2's least-squares phase fit across the seam is ported to `scripts/lib/seam.ts`. It has a self-test on synthetic gaps, overlaps and lost frames.
  - Offline, `renderGapless` renders two BufferDecks through the real graph in an `OfflineAudioContext` at 44.1 and 48 kHz.
  - Live, the tap records the seam.
- **Click → audio.** The test records three times:
  - the command's wall time in the UI;
  - the engine's wall and context time when `player.load` arrives;
  - the tap's first-onset frame.

  Render latency plus IPC, taken as the median of three runs, is compared with 150 ms. `outputLatency` is recorded separately.
- **Crossfade.** A Hann-windowed single-bin DFT tracks each tone's amplitude across the fade. out² + in², and each curve against cos and sin, must stay within 0.05.
- **Debug state.** In non-release builds only, it exposes the deck kind, the buffers held, peak bytes, how many element decks are playing, and logs of handoffs and joins.
- **Join timers.** A crossfade or fallback starts from a timer on the element's clock and may fire a render burst late. The fade is then that much shorter and never runs past the end, so the tests accept a logged fade a little under the setting: (1.4, 1.5] s and (0.25, 0.3] s.

**Consequences.** Measured on this machine:
- 0-frame gaps in all six formats at both rates (residual ≤ 0.045, the largest for AAC);
- 0-frame live joins;
- an exact handoff;
- click → audio of 1–23 ms (`outputLatency` 256 ms);
- a crossfade error of about 0.002;
- over 20 tracks with a 3 MB cap, never more than two buffers held.

## ADR-230 — The analyzer is one ffmpeg run from main, reading only its text

**Status.** Where ffmpeg starts is superseded by ADR-535: an analyzer utility process starts it, not main. The rest stands.

**Context.** §4.2 asks for one pass per track giving loudness, true peak, silence and waveform peaks. architecture.md lists a utility analyzer process, and untrusted bytes are never decoded in main. ffmpeg is the only approved tool that measures EBU R128.
**Decision.** Main runs the managed ffmpeg through the downloads runner (`runTool`, the one spawn path), like the TagWriter (ADR-120). One decode feeds `ebur128=peak=true:dualmono=true` (integrated loudness and true peak, printed in its summary), `silencedetect=n=-60dB:d=0.2`, and `astats` per 100 ms block printed by `ametadata` to stdout (the peaks). ffmpeg parses the file in its own process; main parses only ffmpeg's text, and since ffmpeg also logs every tag, only lines that can't come from a file: peaks from stdout, and stderr lines that start with the filter's own `[Parsed_<filter>_<n> @ …]` prefix (tag lines are indented), plus the summary lines after ebur128's prefixed `Summary:`. Every run follows security.md threat 5: the file's real path must be inside its root, its first 4 KB must match the format its extension names (a playlist posing as MP3 is refused before ffmpeg is resolved; `src/shared/audio-magic.ts`, now shared by the scanner, the tag writer and the analyzer), and ffmpeg gets `-nostdin -protocol_whitelist file,pipe`, the demuxer for that extension and `-map 0:a:0`, so cover art is never decoded.
**Consequences.** No utility process yet: a crash or hang kills only that ffmpeg (stall 5 min, total 3 × duration, at least 10 min). The summary's layout was checked against ffmpeg 9.1 only; an older ffmpeg that never closes a trailing silence run is handled and tested with canned lines. A file ffmpeg can't read gets `analysis_error` and is not retried until it changes.

## ADR-231 — Mono is measured as heard on two speakers; a silent track has no loudness

**Context.** EBU R128 measures a mono file one channel at a time, 3 dB quieter than it sounds when Chromium plays it on both speakers. ebur128 reports a fully gated (silent) track as −70 LUFS.
**Decision.** `dualmono=true`, so a mono file's loudness matches what is heard. A measurement at or below −70 LUFS is stored as null `lufs` and null `true_peak`: no measured gain, so the track's ReplayGain tags apply if it has any, else none.
**Consequences.** A mono file reads about 3 dB louder than a tool without dual-mono would say (its ReplayGain tags may differ by that much). Silence and peaks are still stored for silent tracks.

## ADR-232 — Silence: below −60 dBFS for 200 ms, at the ends only

**Context.** 4.1's skip-silence needs where sound starts and where it stops. The spec gives no threshold.
**Decision.** Silence is below −60 dBFS for at least 200 ms. `silence_start_ms` is the end of a run that starts within 50 ms of the beginning (else 0). `silence_end_ms` is the start of a run that reaches the end (else null), "the end" being the last block ffmpeg printed, since ffmpeg 9.1 closes that run at EOF and older builds leave it open. A track that is silent throughout gets 0 and null, so skipping silence never skips a whole track.
**Consequences.** A fade-out quieter than −60 dBFS is counted as silence and would be skipped by 4.1; the threshold is one constant if listening says otherwise.

## ADR-233 — The analysis queue: state in `tracks`, its own workers, newest first

**Context.** §4.2: the playing track and the queue first, then recently added, then the backlog; resumable; "hours" for a large library. architecture.md §9 puts long work in one scheduler with persisted jobs. ADR-124 said the analyzer takes every track whose `lufs` is empty.
**Decision.**
- State is `tracks.analyzed_mtime`, the `mtime_ms` the last run saw, and `analysis_error`. A track is pending while they differ, so a restart resumes and a changed file is analyzed again; no job rows for 20,000 tracks. A partial index `tracks_analysis_todo(added_at, id)` serves the backlog. `lufs` can't be the marker: silent tracks keep it null.
- Order: the playing track and Up Next (first 200), then all other present tracks by `added_at` newest first, so recent additions and downloads come before the backlog. Running analyses are never preempted; a new priority is taken by the next free worker.
- Its own pool in main, not the downloads scheduler, which is built around download jobs and the rate budget.
- A download joins the queue when indexed (closes ADR-124's open point). A tool error (`TOOL_*`) marks nothing; the queue waits for the tool manager to report a change, which it now does only when a tool's health changes, so a broken tool can't make the queue retry in a loop. A file that can't be opened (a drive or share offline) is marked for this session and tried again at the next launch. Other failures are stored and shown as failed in Diagnostics.
- Each result is one transaction: the loudness and silence columns and the waveform. `analyzed_mtime` gets the mtime the run started with, so a file that changed meanwhile stays pending and runs again.

**Consequences.** Missing tracks are skipped. A track that fails is retried only once its file changes; a retry command is left for 4.8 (Doctor). Diagnostics shows done, pending, failed, running and the state, refreshed every 2 s.

## ADR-234 — Background work: half the cores, lowest priority, paused on battery

**Context.** §4.2: workers default to half the cores, pause on battery, adjustable; analysis must not break playback's idle-CPU budget.
**Decision.**
- `analysis.workers` (0 = half of `os.availableParallelism()`, at least 1) and `analysis.pauseOnBattery` (default on). On battery (`powerMonitor.isOnBatteryPower()`), nothing new starts; running ones finish. `on-ac` resumes.
- `runTool` gains `background`: the child is set to the lowest CPU priority right after spawn (`os.setPriority`, Windows IDLE_PRIORITY_CLASS). On Linux nice is per thread; ffmpeg starts its decoding threads after probing, so they inherit it.
- Peaks go to stdout, which ffmpeg writes in large blocks. Logging them on stderr cost main one pipe read per 100 ms of audio: 12.7% of a core for 4 workers on 4-minute tracks, against 1.1% now.
- Measured (`perf-browse analysis`, 8-core desktop, other work running): the 20,000-track fixture in 357 s with 4 workers, 56 tracks/s, while a track played on repeat. CPU during, % of one core: main 3.4, engine 0.2, UI 0.2, GPU 0.03; after: main 0.04, engine 0.14 (in fact % of all 8 cores, ×8 for one: ADR-468). The fixture's tracks are a few seconds long, so main's share is mostly per-track overhead; eight 4-minute MP3s ran at 1.3 tracks/s.

**Consequences.** On a desktop that never reports battery, the pause never triggers. Whether Windows' idle priority class keeps ffmpeg out of playback's way is unverified (no Windows machine).

## ADR-235 — Waveform peaks, version 1

**Context.** The waveform (7.3) needs peaks; `waveforms(peaks BLOB, version)` exists with no format.
**Decision.** Version 1 is one byte per 100 ms block: the block's sample peak over all channels, linear, × 255, rounded. Blocks are 1/10 s of samples at the file's sample rate (`tracks.sample_rate`, 44.1 kHz when unknown) and are placed by their timestamp, so a wrong rate never shifts the time axis; a slot no block started in keeps the previous value.
**Consequences.** A 4-minute track takes 2.4 KB. Sample peak, not true peak: the drawing doesn't need oversampling. 7.3 may add a finer version; a new version number means the analyzer runs again.

## ADR-236 — Gain, peak protection and album loudness

**Context.** §4.2: off, track, album or auto (album when an album plays in order), target LUFS (default −14), peak protection when the gain is positive. data-model.md gives gain = target − measured, measured = −18 − `rg_track_gain` when only ReplayGain is known.
**Decision.**
- Measured loudness is the analyzer's `lufs`, else −18 − `rg_track_gain`; the peak is `true_peak`, else `rg_track_peak` in dB. Neither: gain 0.
- A positive gain is capped at −1 dBTP minus the peak and at +12 dB. With no known peak there is no boost; a cut is always applied, down to −80 dB at most.
- Album: the duration-weighted energy mean of the album's present tracks' measured loudness (an unknown duration counts as 3 minutes), and their highest peak (unknown if any track's is). The album's ReplayGain tags are used only when no track has a measurement.
- Auto is album gain when the queue was started from an album and shuffle is off, otherwise track gain.

**Consequences.** Album gain is computed when a track loads (one indexed query), so it follows the album as tracks are analyzed. An album played from a playlist or Songs uses track gain under auto. A track queued by hand while an album plays gets its own album's gain under auto; telling hand-queued tracks apart needs the player to say so, left for after 4.1's player changes. Album mode before any track is analyzed and without tags is unity gain.

## ADR-237 — The engine's gain: one message per load, no engine rewrite

**Context.** The graph already has a normalization `GainNode` after the mix (architecture.md, the engine graph). 4.1 is rewriting the engine in parallel, and its skip-silence needs the silence offsets.
**Decision.** A new main → engine event, `player.analysis { trackId, gainDb, silenceStartMs, silenceEndMs }`, is sent before each `player.load` and again for the current track when `playback.normalization` or `playback.targetLufs` changes. The engine's only change is one listener that ramps the normalization gain (`setTargetAtTime`, the engine's ramp). The gain is not changed when an analysis lands mid-track: the volume would jump.
**Consequences.** The first play of a track that isn't analyzed yet is at its ReplayGain gain or unity; the playing track is analyzed first, so the next play is normalized. With crossfade (4.1), both decks share the one gain stage, so the incoming track's gain applies at its load; 4.1 may move the gain per deck if that is audible. To flag to 4.1.
**Amended when 4.1 was rebased onto 4.2.** One shared gain stage is wrong under 4.1's crossfade: during a fade both tracks pass through it, so the outgoing track jumped to the incoming one's gain. Now:
- Each track's gain travels with the track. `PlayItem.gainDb` is in `player.load` and in each `Next` item, so a deck prepared for the next track, including a queued BufferDeck, has its gain before it sounds. The engine sets it on that deck's `trackGain` (ADR-222). `graph.normalization` stays at unity.
- `player.analysis` is gone. Main computes the gain in one place, `trackGainDb()` with the resolved mode and target, inside the `playback` dependency. The silence offsets come from the same columns through `playbackInfo()` (ADR-224).
- `player.next` also carries the playing track's `gainDb`. Main pins it at load, and at an `advanced` to what it told the engine, so an analysis landing mid-track still never moves the volume. A change to `playback.normalization` or `playback.targetLufs` re-reads it, and the engine ramps that deck. A gain change of the next track only updates the prepared decks; nothing is prepared again.
- In auto mode, a change of queue source or shuffle reaches the next track's gain at once, and the playing track's at its next load.
- Tested: `player.test.ts` (gains with load and next, pinning, a setting re-read) and `gapless.spec.ts` (a crossfade between tracks at −6 dB and +3 dB keeps each at its own level, and the fade's curves).

## ADR-238 — Normalization settings, and no settings page yet

**Context.** The spec names the modes and the target's default, not the mode's default.
**Decision.** `playback.normalization` (`off | track | album | auto`, default `auto`) and `playback.targetLufs` (−30 to −5, default −14) are profile settings; `analysis.workers` and `analysis.pauseOnBattery` are app settings. As with ADR-116, they have no page until 6.6; they are validated and can be set over IPC.
**Consequences.** Normalization is on for new users. To confirm in STATUS.md.

## ADR-240 — EQ follows the device; balance and mono follow the profile

**Context.** architecture.md §6 puts EQ in the `profile` scope ("Theme, layout, EQ, playback behavior"). The same table, and phase-4 §4.3, put the EQ preset in the `device` scope ("EQ preset and volume cap switch when the selected or default device changes"). Balance, mono and the chosen device have no scope in the spec.
**Decision.**
- `device.eqPreset` (device scope, `device_profiles.eq_preset_id`) is the EQ. It is the safer reading: an EQ made for one pair of headphones does harm on speakers. No profile-scope EQ setting exists.
- `output.balance` and `output.mono` are profile scope: they describe the listener and the room, not the device.
- `output.device` (the chosen device as `{ id, label }`, null for the system default) is app scope: device ids are per machine.
- The presets themselves are rows of `eq_presets` in the library database, shared by every device.
**Consequences.** architecture.md §6 now says "EQ preset" under `device` only. A profile switch (6.6) changes balance and mono, never the EQ. For the maintainer: confirm the scopes.

## ADR-241 — EQ presets: built-ins in the database, edits fork

**Context.** §4.3 asks for a 10-band graphic EQ "with presets" and a parametric mode. `eq_presets` (0000_core) has `name`, `kind`, `bands_json`, `preamp_db` and `builtin`.
**Decision.**
- Graphic: ten peaking filters at 31, 62, 125, 250, 500, 1k, 2k, 4k, 8k and 16 kHz, Q √2 (one octave), ±12 dB in 0.5 dB steps. Parametric: up to 32 peaking, low-shelf or high-shelf filters, 10 Hz–22 kHz, ±30 dB, Q 0.1–30. `EqEditSchema` refuses a graphic preset that isn't exactly the ten bands.
- Six built-ins (Flat, Bass boost, Bass cut, Treble boost, Vocal, Loudness) are written at startup by name, no migration: added when missing, their bands rewritten when the code changes them. A built-in's stored name is its i18n key, translated in the UI.
- An edit of a built-in preset, or a change of mode, makes a new preset of the user's ("Bass boost (custom)", "Custom") and selects it on the current device. An edit of the user's own preset of the same kind changes it in place.
- `eq.delete` removes only the user's presets. The foreign key's `ON DELETE SET NULL` turns the EQ off on every device that used it.
- Preamp: `min(stored preamp, auto-preamp)`, applied before the filters. Auto-preamp is −(largest positive gain) of the whole EQ's response (ADR-245).
**Consequences.** No rename and no undo for a preset delete (a preset is a setting, not a file). Each 0.5 dB step of a band drag is one `eq.edit` and one row update. Both are cheap to add later.

## ADR-242 — AutoEQ files are parsed in the UI

**Context.** AutoEQ's `ParametricEQ.txt` is Equalizer APO syntax (`Preamp: -6.4 dB`, `Filter 1: ON PK Fc 105 Hz Gain 5.5 dB Q 0.70`). A file the user picks is untrusted input. architecture.md says untrusted bytes are never decoded in main.
**Decision.**
- The Sound page's hidden `<input type="file">` reads the file in the sandboxed UI. `parseParametricEq` (src/shared/eq.ts) accepts at most 64 KiB, blank and `#` lines, `OFF` filters (skipped), `Preamp:` (clamped to −60..0 dB), and `PK`/`PEQ`, `LSC`/`LS`, `HSC`/`HS`. Anything else (low-pass, notch, all-pass, a peak without a Q, a value out of range) refuses the file and names the line.
- The UI dispatches `eq.import { name, filters, preampDb }`. Main validates it with zod like any command, stores a parametric preset named after the file (without ` ParametricEQ.txt`), and selects it.
- `eq.chooseFile` is a UI command (the palette's route to `eq.import`): it opens the Sound page and its file picker.
- Web Audio's shelves ignore Q (a fixed slope of S = 1, about Q 0.707). AutoEQ writes shelves at Q 0.7, so they match. A shelf with another Q is imported with Web Audio's slope, and its Q field is disabled.
**Consequences.** Main never reads the file. Filter types Web Audio can't do are refused, not approximated.

## ADR-243 — Output devices: choice by id then label, profiles by device

**Context.** §4.3: the engine lists outputs and switches with `setSinkId`; contexts are created with `new AudioContext({ sinkId })`; never a no-op `setSinkId('')` before a real id (ADR-011). Device ids are salted per profile and stable across restarts. On Linux (PipeWire, Chromium 156) the `default` entry is `{ label: 'Default', groupId: 'default' }`: it doesn't say which device it is. Windows lists `Default - <device>` with the device's groupId (not verified here).
**Decision.**
- The engine enumerates `audiooutput` devices at start and on `devicechange` and sends them (at most 64) to main with `output.devices`. Main resolves where to play (`resolveOutput`, src/shared/output.ts): the chosen device by id; else the one real device with its label; else the system default, with `missing` set while the chosen device is away.
- The device profile key is the device id. For the system default it is the one real device sharing the default's groupId (Windows), else `default` for the system default as a whole (`coarse`); the Sound page says so and asks the user to choose a device. When no profile has the id, the one profile with the same label is re-keyed to it (a reset profile), never `default`'s.
- Main rebinds the `device` settings scope whenever the key changes, so the EQ preset and volume cap follow the device.
- The engine window loads with `?sink=<id>` when a device is chosen, and creates its context with `new AudioContext({ sinkId })`. After that `output.apply` carries the sink. The engine switches one at a time, always to the latest sink, and only when `ctx.sinkId` (where the context really is) differs. It never sets one it already has. A chosen device that is missing at start leaves Chromium's context on `''`, its fallback, so the `''` main then sends causes no call. A failed switch leaves `ctx.sinkId` unchanged, so the next apply retries. Going back to the system default from a device is `setSinkId('')`, a real change.
- The label fallback never takes over the profile of a device that is still connected. Two connected devices with one label keep their own profiles. When the chosen id is gone and several devices have its label, the Sound page says it can't tell which one was chosen and plays on the system default.
**Consequences.** On Linux the default device is one profile for whatever PipeWire routes to; choosing a device gives it its own. `[local]`: on real hardware, switching back and forth (including default → device after a `setSinkId('')`) moves sound each time. `[manual]` on Windows: the default entry maps to its device, and switching moves playback.

## ADR-244 — Balance and mono

**Context.** §4.3 asks for "Balance and mono downmix" and says nothing more.
**Decision.**
- After the EQ: a mono stage (a `GainNode` with `channelCount` 1, `explicit`, so Web Audio's speaker rules average L and R), then a stereo stage (`channelCount` 2, `explicit`), which plays a mono file on both sides. A splitter, one gain per side, and a merger follow.
- Balance runs from −1 (left only) to 1 (right only). The near side stays at unity and the far side falls linearly: left `min(1, 1 − b)`, right `min(1, 1 + b)`. Centre leaves the level unchanged.
- Balance ramps with `setTargetAtTime` (20 ms), like the rest of the graph. Mono switches at once (it changes the channel count).
**Consequences.** Measured in `output.spec.ts` against an unprocessed render: a mono file plays at full level on both sides, mono puts half of a left-only signal on each side, and balance 0.5 halves the left.

## ADR-245 — Auto-preamp from the EQ's response, and a ceiling after the limiter

**Context.** The exit criterion: "A +12 dB EQ boost never clips at the output (auto-preamp plus limiter, measured)." §4.3 defines auto-preamp as −(largest positive band gain). Measured on full-scale noise with every graphic band at +12 dB, that formula plus the existing `DynamicsCompressorNode` limiter reached 1.14: graphic bands overlap, so the response peaks near +18.4 dB, not +12. The limiter isn't a brick wall, and it adds automatic makeup gain (about +0.57 dB at threshold −1 dB, ratio 20). The formula and the criterion disagree (rule 7).
**Decision.**
- Auto-preamp is −(largest positive gain of the EQ's response), computed with Web Audio's biquad formulas at 48 kHz (`responseDb` in src/shared/eq.ts), over 20 Hz–20 kHz in 1/48 octaves plus each filter's frequency. For one band it is exactly the spec's formula. Where bands overlap it is the safer reading: Bass boost gets −7.1 dB rather than −6, and every band at +12 gets −18.4 rather than −12.
- A `WaveShaperNode` after the limiter, before the destination: exactly linear up to 0.97, then a tanh knee that never reaches 0.99. A WaveShaper maps input beyond ±1 to the ends of its curve, so no sample can leave above 0.99. The analysers moved after it.
**Consequences.**
- Measured at the limiter's output (the ceiling bypassed), auto-preamp and limiter alone stay under full scale in these cases: each band alone at +12 dB on a full-scale sine; every band at +12 on full-scale noise; and a parametric preset (low shelf, wide peak, high shelf, each +12) on sines across the band. Without auto-preamp, the every-band case exceeds 1. The test can therefore fail on the preamp.
- One case still needs the ceiling. That parametric preset on full-scale white noise reaches 1.03 (+0.24 dB) at the limiter's output. Its response is never above 0 dB, but the filters' phase raises the noise's peaks, and the limiter isn't a brick wall. The ceiling holds that case under 0.99, as it does an EQ with no preamp at all.
- Below 0.97 the ceiling changes nothing, so the gapless and crossfade measurements are untouched (their suite passes). With no EQ, full-scale noise already reaches 0.977 because of the makeup gain, which predates 4.3 and is left alone. Level tests compare against an unprocessed render.
- For the maintainer: confirm the response-based auto-preamp. Also decide whether brief soft limiting of extreme material (full-scale noise through +12 dB shelves) is acceptable under "never clips", or whether the limiter itself should become a brick wall (a lookahead worklet).

## ADR-246 — Output devices in E2E: Chromium's fake devices

**Context.** The `[auto]` criterion needs labeled `audiooutput` entries in the engine; CI machines have no sound card.
**Decision.** `tests/e2e/output.spec.ts` launches with `--use-fake-device-for-media-stream`. Chromium then lists three labeled fake outputs and one fake microphone, which the engine sees unlabeled, and `getUserMedia` still fails with `NotAllowedError`. The output tests run the real permission handlers; only the devices are fake. EQ, balance and the ceiling are measured with an `OfflineAudioContext` through the engine's own `createGraph` (the debug hook `renderOutput`, compiled out of release builds).
**Consequences.** The tests prove listing, choosing, per-device profiles, the restart path and the EQ math, not that sound reaches a speaker. That stays `[local]` and `[manual]` (ADR-243).

## ADR-247 — A Sound page; what 4.3 leaves to 4.4

**Context.** The settings page is generated from `defineSetting`. A device list, presets and ten bands don't fit a generated row. security.md §8 lists "capped restore volume when the output device changes" under hearing protection, which phase-4 §4.4 owns.
**Decision.**
- `#/sound` (sidebar "Sound") holds the device picker, the device's volume cap, the EQ and balance/mono. Settings links `output.device` and `device.eqPreset` to it, as it does keyboard shortcuts.
- Every change is a command (`output.select`, `eq.select`, `eq.edit`, `eq.import`, `eq.delete`, `eq.chooseFile`) or a setting; the palette lists devices, presets, the mode switch and deletes.
- The capped restore volume on a device change is left to 4.4 with the rest of hearing protection. The per-device volume cap already switches with the device.
**Consequences.** 4.4 adds the restore cap where `output.ts` rebinds the device profile.

## ADR-250 — Playback speed on the element deck only

**Context.** §4.4: speed 0.5–2× with pitch preserved; it forces the MediaElementDeck and disables gapless while active. An `AudioBufferSourceNode`'s `playbackRate` changes the pitch.
**Decision.**
- `player.speed { rate }` takes one of 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2 (a palette entry each). It is a transport command: the engine sets `playbackRate` and `defaultPlaybackRate` on both elements, with `preservesPitch` on.
- A track on a BufferDeck at another speed reloads on an element at the same position (a short gap while it loads). While the speed isn't 1×, no run decodes or hands off, and a gapless join is the 0.3 s fallback crossfade (ADR-223). Back at 1×, the run decodes and hands off as usual.
- Join and loop timers and crossfade lengths are in media seconds, so they divide by the speed on the audio clock. Main extrapolates the position at the reported speed and sends it, in `player.output`, only to a new engine (a restart); otherwise the engine's own speed stands. Speed is not saved across launches: Nusic starts at 1×.
**Consequences.** The `[auto]` criterion is in `tests/e2e/gapless.spec.ts` (element at 1.5×, buffer again at 1×, position kept; pitch checked on a 440 Hz tone).

## ADR-251 — A–B loop in the transport

**Context.** §4.4 names an A–B loop and nothing more.
**Decision.** `player.abLoop` cycles: set A at the current position, set B (it goes back to A at once), clear. A and B swap if B comes first; a loop under 50 ms isn't set. While B is set, nothing joins: the spare element waits, no buffer is queued, and a timer seeks back to A at B, wherever the user seeks. A new track clears it. It lives in the engine (`DeckState.loop`) and isn't saved.
**Consequences.** On an element the seek back lands within a timer tick, not sample-exact; on a BufferDeck it restarts the buffer at A. Saving loops per track can come with 4.7 or later.

## ADR-252 — Sleep timer

**Context.** §4.4: end of track, or N minutes with a fade.
**Decision.**
- Main owns the timer (`player.sleep { minutes }` with 15, 30, 45, 60, 90 or 120; `player.sleepAfterTrack`; `player.sleepOff`). The queue snapshot carries it as `sleep: { at } | { endOfTrack } | null`, so the bar shows the time left.
- At `at − 15 s`, if playing, main sends `player.sleep { fade: 15 }`: the engine ramps the whole-mix gain stage after the mix (the Phase-1 `normalization` placeholder, renamed `sleep`; per-track loudness is on `trackGain`, ADR-222) to 0, then pauses and restores the gain. Any player command the engine runs during the fade (play, pause, seek, volume, mute, speed, A–B), or a queue move from main, calls it off: the user is awake.
- After this track: nothing is sent as `next`, and when the track ends the queue steps to the next track paused at 0. Either kind is a one-shot and isn't saved across launches.
**Consequences.** A preview joins after the sleep stage, so it never fades. Pausing at the end of a fade is the same pause a user makes; the session keeps the position.

## ADR-253 — Hearing protection: device change and break reminders

**Context.** security.md §8: "capped restore volume when the output device changes; optional maximum volume and listening-time reminders". ADR-247 left the first to 4.4.
**Decision.**
- `hearing.deviceChangeVolume` (profile, default 0.5): when playback moves to another device, the volume comes down to it if higher, with a notice. A move is a different resolved device (picked, unplugged, plugged back) or, on the system default, a change in the set of real devices, since PipeWire may have moved the default. At launch, only when the chosen device is away. The volume only ever goes down.
- The maximum volume is the existing per-device `device.volumeCap` (4.3).
- `hearing.breakMinutes` (profile, default 0 = off): main counts the time the engine reports playing; a pause of 10 minutes resets it. At the limit a notice suggests a break, and the count starts again. It is checked when the engine reports, so it can fire up to one track late.
**Consequences.** A user who plugs in headphones at a loud volume hears at most the set level. The reminder is opt-in.

## ADR-254 — Resume positions in a session file

**Context.** §4.4: resume position for tracks over 20 minutes. The schema has no column for it, and it's session state, not library data.
**Decision.** Main keeps `session/resume.json`: `[trackId, seconds][]`, at most 200, most recent last. A track over 20 minutes left after 10 s and before its last 30 s is remembered; when it is started again from the top (not by Previous's restart), it starts there and the entry is used up. A gapless join into it doesn't seek; a cut or a crossfade starts it there (`inAt`). No migration.
**Consequences.** A track removed from the library leaves an entry until 200 newer ones push it out. A database restore doesn't touch it.

## ADR-255 — Fallback playback: index, then transcode on first play

**Context.** §4.4: ALAC, WMA, APE, WavPack and AIFF play from an ffmpeg transcode into an app cache (lossless to FLAC, lossy to Opus); originals untouched; without ffmpeg, listed as unsupported with an explanation. Measured on Electron 45.7: Chromium fails ALAC, AIFF, WMA and WavPack in both the element and `decodeAudioData`.
**Decision.**
- `.wma .aif .aiff .aifc .ape .wv` move from `UNSUPPORTED_EXT` to `FALLBACK_EXT`: scanned like any track (music-metadata reads their tags; magic bytes are checked). ALAC is found by the scanner's codec (`ALAC`) in `.m4a`. `.mpc .dsf .dff .tta .ac3 .amr .mka .webm .weba .spx .mid .midi` stay unsupported. Issues recorded as `unsupported` for the fallback extensions before 4.4 are dropped at start so the scan reads them.
- `nusic-media://track/<id>` asks `src/main/player/fallback.ts`; for a fallback track it serves `userData/cache/fallback/<id>-<size>-<mtime>.{flac,opus}`, making it first. Both decks play it unchanged. WMA (lossy unless music-metadata names it lossless) becomes Opus 160 kb/s in Ogg; the rest FLAC. Tags are not copied: the library has them.
- The transcode is vetted like the analyzer's input (ADR-230): the real path inside its root, magic bytes for the extension, the demuxer forced, `-nostdin`, `-protocol_whitelist file,pipe`, `-map 0:a:0` (cover art is never decoded), the tool environment, a 60 s stall timer and a 30 min cap, through `runTool`. Concurrent requests for one file share one run; it writes `*.part` and renames. At most two transcodes run at once; waiting ones start newest first, so the track just chosen goes ahead of ones skipped past. One already running still finishes and is cached, so a new track can wait for two of those (abort a run no request waits for, if that proves slow). A transcode needs room for about the original's size above `downloads.diskFloorMb`, else the play fails with its own notice.
**Consequences.** The first play of a long file waits for its transcode (seconds for a typical track). Tag edits that change the file make a new cache key.

## ADR-256 — The fallback cache

**Context.** §4.4: LRU-capped at 2 GB by default.
**Decision.** `playback.fallbackCacheMb` (app, 256–65536, default 2048). Each serve touches the file's mtime. Before a transcode, the least recently touched files go until the cache plus the original's size fits; after it, until the cache fits, never the new one. `*.part` files left by a crash are swept at start, and the cache is trimmed then and whenever the cap is lowered.
**Consequences.** A file being served when it is evicted stays readable on POSIX; on Windows the delete fails and the next eviction retries. Transcodes in progress count toward the cap but are never evicted.

## ADR-257 — Without ffmpeg: listed, and said so on play

**Context.** §4.4: without ffmpeg, the track stays listed as unsupported with an explanation.
**Decision.** Main checks `tools.resolve('ffmpeg')` at start and whenever tools change, and sends `tools.changed` when the answer flips, so an open Folders view reloads its list. While it fails, Folders' "Couldn't import" list (`library.issues`, and each root's count) adds the fallback tracks with reason `needs_ffmpeg` ("Needs ffmpeg to play"), computed from `tracks`, not stored. The tracks stay in the library. Playing one fails, and the notice says ffmpeg is missing and where to install it, instead of the generic one.
**Consequences.** The list follows ffmpeg with no rescan. A transcode that fails for a damaged file gets its own notice.

## ADR-260 — What a play and a skip are

**Context.** §4.5 asks for an ADR defining "play" and "skip", and suggests: a play counts after 30 s or half the track; a skip is leaving before 30 s, after at least 2 s.
**Decision.**
- A *listen* runs from a track's load (or a gapless or crossfade join) to the next track's load, a restart of the same track, or quit. An engine restart that reloads the same track continues the listen.
- Its time is the wall-clock time the engine reported the track playing (`ListenClock` in `src/main/player/listens.ts`). Pauses, engine downtime and system sleep (`powerMonitor` suspend to resume) don't count; seeking neither adds nor removes time.
- **Play:** at least 30 s, or at least half the track's library duration.
- **Skip:** the user leaves for a different track (Next, Previous to another track, or starting another track from a list) after at least 2 s and before it counted as a play. A natural end, an error, quit, and Previous restarting the same track are not skips. Stop is the engine's pause and rewind, which main sees as a pause: the listen stays open, so choosing another song after Stop is a skip if it hadn't counted yet.
- Every listen of at least 2 s, and any play (half of a very short track), becomes a `plays` row: `completed` means it was a play, `skipped` a skip, `source 'local'`, a title/artists/album snapshot. `output_device` stays NULL until 4.3 knows devices.
- `play_count`, `skip_count` and `last_played_at` (the listen's start) change only for plays and skips, in the same transaction as the row.
**Consequences.** A listen is written when it ends, so a crash or a killed process loses the listen in progress. Counts move once per listen, not per second, so smart playlists and stats update when the next track starts. Imported history (3.7) and scrobbling (4.9) read the same table; 4.9 may want a stricter scrobble rule (Last.fm's 4 minutes) on top.

## ADR-261 — Smart-playlist rules and their compilation

**Context.** §4.5: field, operator and value; nested AND/OR; limit and sort; rules are JSON compiled to parameterized SQL. The spec doesn't list fields or operators.
**Decision.**
- Rules are `SmartRulesSchema` (`src/shared/smart.ts`): `{ match: 'all'|'any', rules, sort: { by, desc }, limit }`. Text fields title, artist, album, genre (contains, does not contain, is, is not, starts with); numbers year, duration (s), rating, plays, skips (is, is not, at least, at most); Loved (is yes/no); dates added and last played (in the last / not in the last N days, weeks or months).
- Field, operator and sort names are closed lists in zod, mapped to fixed SQL fragments in `src/main/library/smart.ts`. Every value is a bound parameter; LIKE patterns escape `\`, `%` and `_`. Nothing the user types reaches the SQL text. The injection test compiles hostile strings for every text field and operator and checks the SQL is byte-identical to a harmless value's.
- Text compares folded (`normalize`: NFKD, no diacritics, lowercase), through the stored `*_norm` columns or a `nusic_fold` SQL function. Artist and genre match any of a track's artists (not remixers) or genres.
- "Not in the last" includes never. Months are calendar months in UTC, ending on the same day or the shorter month's last (a month before 31 March is 28 February). Empty groups are ignored; an empty rule list matches every present track; every song contains and starts with empty text, even one without an artist. Missing files are never listed.
- A rating rule's value is 0–5 in the schema, so the editor and stored rules agree.
- Limits: 4 levels of nesting, 100 rules, a limit of at most 100 000 songs, text up to 500 characters. Ties sort by artist, album, disc, track.
- No absolute dates ("added after 2024-03-01") yet; the schema can take a new operator without a migration.
**Consequences.** A smart playlist is evaluated on every read, synchronously in main (on the database worker since ADR-465). Measured on 50 000 generated tracks: the five built-ins take 4–19 ms each; a text rule on artist and genre 130 ms. That's fine for opening a playlist; if it bites, cache each playlist's IDs until the next `library.changed`, or run the query off main.

## ADR-262 — The built-in smart playlists

**Context.** §4.5 names Recently Added, Most Played, Never Played, Rediscover (loved, not played in 6 months) and Heavy Rotation (last 30 days) without saying how they appear.
**Decision.** They are ordinary smart playlists, created once per library at startup (meta key `smart_builtins`) with names in the current language, and editable, renamable and deletable like any other. Definitions:
- Recently Added: added in the last 30 days, newest first.
- Most Played: played at least once, most plays first, 25 songs.
- Never Played: never played, by artist.
- Rediscover: Loved and not played in the last 6 months, least recently played first.
- Heavy Rotation: played in the last 30 days, sorted by plays in the last 30 days (from `plays`), 25 songs.
**Consequences.** Every library starts with five playlists in the sidebar; one deleted stays deleted. A language change doesn't rename them. E2E tests that count sidebar playlists account for them. "Recently added" in the sidebar's views (1.3) stays; the smart one can be edited.

## ADR-263 — Ratings and Loved

**Context.** §4.5 lists ratings (0–5) and Loved. keybindings.md binds Love to Ctrl+L; ADR-323 expected its command in 4.9.
**Decision.**
- `track.rate { trackIds?, rating 0–5 }` and `track.love { trackIds?, loved? }` are main commands; without IDs they act on the playing track, and `track.love` without `loved` toggles it. Rating 0 is stored as NULL ("unrated"). Ctrl+L runs `track.love` (`always`).
- A song's menu has Love/Unlove and a Rating submenu; songs lists gain a Rating column (shown) and a Loved column (hidden); the now-playing bar has a heart.
- Migration 0011 adds partial covering indexes `tracks_by_rating` and `tracks_by_loved` for the new sorts.
- Each change emits `library.changed { tracks }`, so open lists and smart playlists refresh.
**Consequences.** Love arrives in 4.5, not 4.9; ADR-323's note is superseded for it. Ratings are not written to file tags (POPM); that is the tag editor's or a later setting's call.

## ADR-264 — Smart playlists inside the playlist machinery

**Context.** 1.6's playlists have items, snapshots, undo and export; 3.1 added ghost rows. Smart playlists have no items.
**Decision.**
- `playlists.get` and the browse list evaluate the rules; the detail carries `kind` and `rules`. A smart playlist has no ghosts and no missing rows.
- Adding, removing and moving songs are refused (`PLAYLIST_SMART` for add); the sidebar refuses song drops on it, and neither "Add to playlist" (menu and palette) nor the import sheet's playlist choice offers it; a download job that names one adds to no playlist. Its list view is read-only.
- Duplicate keeps the rules; delete and its undo work as for any playlist; export writes the songs it matches at that moment. Rule edits, like renames, are not in the undo log.
- `playlist.saveSmart` creates or updates (only a smart playlist); `playlists.preview` counts what unsaved rules match.
**Consequences.** Linked playlists (3.6) are untouched. Turning a smart playlist into a manual one ("freeze") is not built; Duplicate plus export covers it for now.

## ADR-265 — The rule editor

**Context.** §4.5's rule builder; every action is a command.
**Decision.** A dialog (`smart-editor`) opened by `playlist.newSmart` (palette, the sidebar's sparkle button), or by "Edit rules…" in a smart playlist's menu and the palette's entry for the open smart playlist, as Rename's dialog is; saving is the command. One row per rule (field, condition, value, remove), groups nest inside a tinted box up to the depth limit, then limit, sort and order. Under them, a live count of matching songs (`playlists.preview`, debounced 200 ms, `aria-live`). An invalid value (out of range, not a number) disables Save. Saving runs `playlist.saveSmart`; a new playlist opens.
**Consequences.** The row's labels are for screen readers only, so a rule reads as a sentence. The dialog isn't a virtualized list: 100 rules is the ceiling.

## ADR-270 — Tag undo: the changed properties, in a snapshot file the entry names (4.6)

**Context.** data-model.md §Undo: a `tag_edit` holds the track IDs and a reference to a snapshot of the previous tags and pictures under `userData/undo/`; undo rewrites them atomically. The exit criterion asks that undo restore every value and picture exactly and leave frames Nusic never wrote untouched. `undo_log` has a `blob_ref` column; ADR-076 kept playlist snapshots in a table.
**Decision.**
- **What a write returns.** The tagger diffs TagLib's property map before and after it applies the patch, in memory, and returns the old values of every key that changed (`[]` for one that was added). When the patch replaces pictures it returns the old ones too. For an MP3 it returns the raw 128-byte ID3v1 block, if any. It also returns the new size and mtime (ADR-127's deferred items).
- **Undo** writes that snapshot back as a patch through the same `TagWriter`, then splices the saved ID3v1 bytes over the one TagLib leaves.
- **Where it lives.** One JSON Lines file per apply, `userData/undo/<uuid>.jsonl` (binary as base64), one line per file. The entry is pushed before the first write. Each file's line is appended and fsynced as soon as that file is written (before it replaces the old one since ADR-466), so a crash or quit mid-batch keeps the undo of every file changed before it, and a torn last line is skipped. If a line can't be saved, the apply stops before changing more files. An apply that changed nothing takes its entry back.
- The entry's payload is `{ snapshot, trackIds }`. `blob_ref` stays unused, so no migration.
- Snapshot files that no live entry names are deleted at launch, after each apply and after each undo, so pruning (30 days, 500 entries) takes them along.
- **Retry.** Undo pops its entry first, as every kind does. Files it can't put back now (busy, or their old name taken) go into a new entry, and the notice's Undo button tries them again.
- **Kinds.** `tag_edit` when any tags were written (with or without renames), `file_move` when the apply only renamed files. Both undo through the same code, newest file first.
- **One place undoes every kind.** `registerUndo` (`library/undo.ts`) pops the newest entry and hands it to its kind's handler; playlists keep their own. This was the ponytail note on the old handler.
- Undo goes to where the library has the file now, so a rename since the edit is followed.
**Consequences.** "Exactly" means TagLib's property values and the pictures, as the tests compare them; padding and text encodings may differ, as the criterion allows. An MP3 that had only an ID3v1 tag keeps the ID3v2 tag the edit added after undo, with the old values in it. Frames outside the property map are never touched by either write. An undo after another program changed the same fields puts back only the snapshot's keys. Tests: every format restores exactly, packets unchanged, an unknown ID3 frame and a FLAC APPLICATION block kept; an ID3v1 tag restored byte for byte; SIGKILL during a 13 MB write leaves the old file or the new one, byte for byte.

## ADR-271 — Writes to the user's files keep their ID3 versions; a lone number keeps its total

**Context.** ADR-009's preserve policy was deferred to 4.6 (ADR-127). The spec does not say what writing a track number alone does to its total.
**Decision.**
- `WriteOptions.preserve`, on for the editor and for undo: an existing ID3v2.3 or v2.4 tag keeps its version; an existing ID3v1 tag is kept and updated; a file without one gets none. A v2.2 tag or no tag gets `tags.id3v2Version`. Downloads keep `preserve: false` (the setting's version, no ID3v1, phase-2 §2.4).
- TagLib drops the total when only the number is set (and the reverse). The tagger fills in the half the patch leaves out from the file, so the other one stays as it was.
**Consequences.** A user's ID3v2.3 library stays v2.3. Editing only the total keeps the track number.

## ADR-272 — The tag editor: library values, the changed fields only, and who must confirm

**Context.** phase-4 §4.6 asks for single and bulk edits with a diff preview, "apply to whole album", and an explicit action for watched-root files that says which files change. The spec is silent on where the editor's values come from, on limits, and on covers.
**Decision.**
- **Values** come from the library index, which the scanner already read from the files. Main never parses untrusted bytes (architecture.md), and re-reading the files would need a new utility path. Only the fields that differ from those values are written; the rest of the file is untouched.
- Some shown values are the library's reading of the file (artists split on "feat." and "&" per ADR-034, an album artist taken from the artist). They are written only if the user changes them.
- **Bulk.** A field shows its value when every song shares it, else "Multiple values". Typing into it sets that field on every song. The tools (case fixer, tags from file names, auto-tag) change each song's own values. "Whole album" adds every song of the selected songs' albums. One edit takes up to 2,000 songs, and the preview is virtualized.
- **Preview.** Nothing is written until the preview lists every changed field and rename per file and Apply is pressed. Apply runs `tags.apply`, which the palette reaches through `list.editTags`. "Edit tags…" is in every song's menu.
- **Confirmation.** If any file is in a watched or portable folder, main asks in a native dialog (security.md §7). The dialog names up to 10 files, then "…and N more", because a native dialog can't scroll; the full list is in the preview. No means nothing is written. For managed folders, which Nusic files itself, the preview is the confirmation. To confirm with the maintainer.
- **Commands.** Opening the editor (`list.editTags`) and applying (`tags.apply`) are commands. The tools inside the editor (case fixer, tags from file names, whole album, rename) change the form, like typing, and are not. Auto-tag's lookup returns data, so it is an IPC request like `tags.load`, since a command's result is empty. A key bound to `tags.apply` with edits in its args would skip the preview; only the user's own keymap can do that.
- Covers are not edited in 4.6. The writer and undo support pictures; the editor sends none.
- Applies and undos run one at a time.
**Consequences.** Values the scanner could not read (an unreadable file) are not editable: those tracks are left out. WAV files can be renamed but not tagged, and the editor says so. A cover editor is a later addition.

## ADR-273 — After a write: rescan the file; renames file like downloads do; stale temp files go

**Context.** The library must show the new values after a write. Renames must follow naming.md and the filing code. ADR-127 deferred deleting stale `.nusic-tmp-*` files.
**Decision.**
- **Reindexing.** Each changed track's stored mtime is set to 0, so the next scan reads it again whatever the clock says, and its root is rescanned. This uses the same incremental scan as downloads and the watcher.
- **Renames.** "Rename files to match their tags" proposes the path that `previewPath` gives under the naming settings, keeping the file's extension; the preview shows it. A case-only change is not offered.
- Main accepts a rename only if every component is already sanitized, the extension is unchanged and the file is inside its root by realpath. It moves the file with `fileInto`: one folder at a time inside the root, never replacing a file (a taken name gets " (2)"). The row's `rel_path` is updated at once. Folders the move leaves empty are removed.
- **Undo of a rename** puts the file back under exactly its old path, not re-sanitized, so names filing would change (`:`, `?`, double spaces, NFD) survive. Folders are made one at a time and realpath-checked inside the root. The name is claimed with filing's no-overwrite claim; if it is taken, the file stays and the undo can be retried (ADR-270).
- A stale row still holding the path a file is moved to (its file is gone, since the name was free) becomes a missing track under `<path>#gone-<id>`, so it keeps its stats and playlist entries and the unique path index holds.
- **Temp files.** The scanner's walk deletes a `.nusic-tmp-*` regular file older than an hour and still never lists one (phase-1 §1.1). Only Nusic makes these names. The tagger and filing touch a temp copy as they make it, because Windows keeps the source's mtime on a copy, which would make a write in progress look stale.
- **Size and mtime.** The tagger returns them (ADR-127). The editor does not use them to skip its own watcher event: it reindexes by rescanning the root anyway, and the watcher's extra scan is incremental.
**Consequences.** A renamed track keeps its ID, play counts and playlist entries. The undo of a rename recreates the folders it removed.

## ADR-274 — Auto-tag: opt-in, MusicBrainz through the downloads' client, always a proposal

**Context.** phase-4 §4.6: auto-tag is opt-in, a MusicBrainz lookup with §2.4's release choice, always proposed as a diff. services.md: MusicBrainz at one request a second.
**Decision.**
- `tags.autoTag` (app scope, off by default) enables the editor's "Look up on MusicBrainz". When it is off, the button says why.
- Main uses `enrich()` from the downloads' MusicBrainz module, one instance shared with downloads so the two keep one pace. The song's album is the group, so one album's songs land on one release.
- The lookup uses the editor's current values, not the library's, so tags filled in from file names are looked up, and proposals are diffs against what the editor shows.
- A lookup takes up to 100 songs (about 100 s). Its answers fill the editor's values and show in the preview. Nothing is written until Apply. Covers are not fetched.
**Consequences.** Offline mode refuses the lookup. Larger selections look up their first 100 songs. A lookup runs to its end even if the editor is closed (at most about 100 s), holding the MusicBrainz pace that downloads share.

## ADR-275 — AcoustID through ffmpeg's chromaprint muxer, and unavailable without a key

**Context.** phase-4 §4.6 names fpcalc for fingerprints. The task forbids new tools or dependencies. services.md lets the AcoustID application key ship in constants, and the maintainer has not registered one yet.
**Decision.**
- `ACOUSTID_KEY` in `shared/constants.ts` is empty, so AcoustID is unavailable ("no-key").
- With a key, main asks ffmpeg once per binary (`-hide_banner -muxers`) whether it has the `chromaprint` muxer. If not, AcoustID is unavailable ("no-chromaprint"; "no-ffmpeg" when there is no ffmpeg). The editor shows the reason.
- **Fingerprinting.** Through the downloads runner, like analysis: the file is vetted first (realpath inside its root, magic bytes, threat 5). The arguments are `-nostdin`, `-protocol_whitelist file,pipe`, the forced demuxer, the first 120 s and `-f chromaprint -fp_format base64`.
- **Lookup.** `api.acoustid.org/v2/lookup` with `meta=recordings`, spaced 334 ms apart. A result below 0.8 is ignored. The best recording's title and artists go to MusicBrainz's `enrich()`, so the release still follows §2.4.
- AcoustID runs only for songs MusicBrainz could not match by their tags.
**Consequences.** **Blocker for the maintainer:** register an AcoustID application key. The system ffmpeg on the dev machine (Arch, n9.1) has no chromaprint, and which managed builds have it is unchecked, so the fingerprint path has not run end to end. phase-4 §4.6 and phase-2 §2.1 now name ffmpeg instead of fpcalc.

**Open for the maintainer (orchestrator note).** phase-2 §2.1 planned fpcalc as a managed tool ("later fpcalc"), but CLAUDE.md's stack table lists only yt-dlp, ffmpeg and Deno, so the two disagree; the safer reading adds nothing. Arch's ffmpeg has no `chromaprint` muxer, so on Arch, AcoustID needs fpcalc. Adding fpcalc to the tool manager is your call, along with registering the AcoustID key.

## ADR-280 — Lyrics live in the library database, one row per source (4.7)

**Context.** phase-4 §4.7 says fetched lyrics are "cached in the app cache". Lyrics also come from tags and `.lrc` files, the editor makes them, and search needs them in `lyrics_fts`. A cache folder can be cleared at any time, and LRCLIB should not be asked again for every song after that.
**Decision.**
- `track_lyrics(track_id, source, synced, lines_json, at)` holds one row per source: `user` (the editor), `tag`, `lrc` and `lrclib`. Lines are `{ms|null, text}`. An LRCLIB miss is a row with `[]`, so it is not asked again at once. Rows go with their track (`ON DELETE CASCADE`).
- What shows: the user's own first, then synced before unsynced, each in the spec's order (tag, `.lrc`, LRCLIB). `has_lyrics` and `has_synced_lyrics` say whether any stored source has lyrics and whether any is synced.
- Untrusted text is parsed with limits (`shared/lyrics.ts`): 1000 lines of at most 500 code points each, 256 K characters of `.lrc`, timestamps up to 999:59.99. Control characters are stripped and the text is shown only as React text.
**Consequences.** This departs from the "app cache" wording of phase-4 §4.7 and security.md §8, which are left as written until the maintainer decides: the library database is the cache, and it is small (a few KB per song). Clearing the cache does not drop lyrics. Nothing is written beside the user's files unless they enabled it (ADR-284), which is what security.md §8 protects. Confirm with the maintainer.

## ADR-281 — The scanner reads tag lyrics and the `.lrc` beside a song (4.7)

**Context.** Untrusted bytes are never decoded in main (ADR-150). Tags already pass through the scanner utility, and a sidecar can change without its song changing.
**Decision.**
- The scanner keeps music-metadata's lyrics: synced SYLT (millisecond timestamps, content type lyrics) before unsynced USLT, the format's equivalents likewise. Word-by-word SYLT is joined into lines at line breaks. At most 20 lyrics tags and 20,000 SYLT entries are read. An LRC text in an unsynced tag is read as LRC.
- During the walk, a file named like the song with an `.lrc` extension (any case) is that song's sidecar. The scanner reads at most 1 MiB of it, decodes it like playlist files (BOM, UTF-8, else Windows-1252) and parses it. A broken one is ignored, never an error. The folder watcher wakes for `.lrc` files as it does for audio files.
- `tracks.lrc_sig` keeps `<size>:<mtime_ms>` of the sidecar as last read. A song is read again when that changes, the sidecar appears or goes, or the song itself changes. Migration 0016 sets `lrc_sig = 'rescan'` on songs with `has_lyrics`, so the next scan fills their lyrics.
**Consequences.** Lyrics appear at the next scan, as tags do. A sidecar written by Nusic (ADR-284) records its own signature, so it is not read back.

## ADR-282 — Lyrics search: one row per track, a `lyrics:` filter and a Lyrics group (4.7)

**Context.** phase-4 §4.7 asks for lyrics in `lyrics_fts`, a `lyrics:` filter and a "Lyrics" group. data-model.md fixes the table's shape.
**Decision.** `lyrics_fts` has one row per track: rowid is the track ID and `text` holds the distinct lines of every stored source, rewritten whenever a song's lyrics change. `lyrics:` narrows songs like the other filters, by word prefix. The Lyrics group lists up to 12 songs whose lyrics hold the free-text words and `lyrics:` words, narrowed by the other filters, best first, each with the first line a word is on. There is no substring fallback for lyrics. A click plays the song.
**Consequences.** A free-text search finds songs by title, artist or album under Songs and by words under Lyrics; both groups can name the same song.

## ADR-283 — LRCLIB is opt-in, asked only for the song the lyrics panel shows (4.7)

**Context.** services.md lists LRCLIB as "asked in onboarding", and onboarding is 7.6. The API was checked against lrclib.net/docs.md on 2026-12-16 (rule 9). It asks for an identifying User-Agent, sequential requests 200–500 ms apart and `Retry-After` honoured, and allows about 90 requests a minute.
**Decision.**
- The setting `lyrics.online` (app scope) is off by default. Until onboarding asks, the lyrics panel shows a switch for it with what is sent: title, artist, album and length. Offline mode refuses as for every service.
- Only `GET /api/get` is used, with `track_name`, `artist_name` (the primary artist), `album_name` when known and `duration` in seconds when it is between 1 and 3600. Songs without an artist are not looked up. A record's synced lyrics win over its plain ones; an instrumental counts as none.
- A lookup happens only when the panel shows a song that has no synced lyrics and no lyrics of the user's. Requests go through the net client (purpose `lyrics`, visible in Network Activity), strictly one at a time and at least 500 ms after the last one ended, with one retry. A queued request is dropped unsent when its song is no longer the one shown. A 404 is stored as a miss and asked again after 30 days. Any other failure stores nothing, and the panel says LRCLIB couldn't be reached; that song is not asked again for 10 minutes, and a `Retry-After` longer than the client waits pauses every lookup, queued ones included, until it has passed.
- `tests/net/lrclib.net.test.ts` checks the contract with a public-domain hymn.
**Consequences.** Nothing is sent to LRCLIB unless the user turns it on and opens the panel. Bulk lookups for a whole library are left out: they would spend LRCLIB's rate for songs nobody looked at.
**Status.** Onboarding now asks about `lyrics.online` (ADR-512); the panel keeps its switch.

## ADR-284 — `.lrc` files beside songs: `lyrics.writeLrc`, never over the user's without asking (4.7)

**Context.** phase-4 §4.7 makes writing `.lrc` files next to the music "a separate setting, off by default for watched roots". security.md §8 lets Nusic write in a watched folder only if the user enabled that. Nusic never changes a file without an explicit user action.
**Decision.**
- `lyrics.writeLrc` (library scope): `never` (the default since ADR-462), `managed` (only in the Nusic folder; the default until then) or `all`.
- Lyrics found on LRCLIB go into `<song name>.lrc` beside the song where allowed, but only when no `.lrc` (any case) is there.
- The editor's Save is an explicit user action: where allowed, an existing sidecar goes to the OS trash and the new one takes its place (in that order since ADR-463). Elsewhere the lyrics are stored only in the library (`user` source).
- Names are compared without case, since on NTFS and APFS `song.lrc` is the file `Song.lrc` would replace. A sidecar whose stem differs from the song's only in case is never trashed or written over; it stops the write.
- The file is written through a `.nusic-tmp-` file in the same folder (the scanner skips and later removes such files), then renamed. Its signature goes to `lrc_sig`, and its lyrics to the `lrc` row, so a rescan does not read it back.
**Consequences.** By default, the watched folders get nothing, as the spec asks. Choosing `all` is the user's enabling that security.md §8 requires. Undo for a replaced `.lrc` is the OS trash, not Nusic's undo log.

## ADR-285 — The lyrics panel, the tap-to-sync editor and the lyrics commands (4.7)

**Context.** ADR-070 and ADR-329 left the bar's lyrics toggle disabled and `view.toggleLyrics` answering with a notice until 4.7. phase-4 §4.7 asks for a basic synced view now (styling in Phase 7) and a tap-to-sync editor.
**Decision.**
- The right panel shows Up Next or the lyrics, one at a time (`data-state` `queue` or `lyrics`). `view.toggleLyrics` and the bar's toggle open and close the lyrics; the notice and `player.lyricsLater` are gone.
- The panel shows the playing song's lyrics. Synced lines follow the deck's position (reported every 200 ms), the current one stays in view, and a click or Enter seeks to a line; the list is one tab stop, with ↑ and ↓ between lines. The panel fetches again after `lyrics.changed` and after a rescan changes tracks. Unsynced lyrics show as text. The source is named under the title.
- `lyrics.edit` (target `ui`) opens the editor for the playing song: the words first (pre-filled), then one tap per non-empty line while the song plays. Tap, or Space or Enter on the focused Tap button, records on press-down; the time is the deck's last position plus the time since it was reported. Undo tap, Start over and play/pause are there. "Save without times" stores plain lyrics.
- `lyrics.save` (target `main`, args `trackId` and the lyrics, validated by `LyricsSchema`, then cleaned in main as file lyrics are, since the renderer is not trusted) stores the `user` source and writes the sidecar per ADR-284. The palette reaches it through `lyrics.edit`.
**Consequences.** ADR-070's and ADR-329's follow-ups are done. Tap accuracy is limited by the engine's 200 ms reports smoothed with the clock; good enough to tap along, not for word timing. Word-level sync and the full-screen view belong to Phase 7.

## ADR-290 — The Library Doctor: a view, nine checks, every fix through a preview (4.8)

**Context.** phase-4 §4.8 asks for checks that each produce a list and a previewed, undoable batch fix. Own your files: nothing changes or goes without an explicit user action.
**Decision.**
- A **Library Doctor** view (`#/doctor`, in the sidebar) lists nine checks with counts: missing files, exact duplicates, likely duplicates, missing or small covers, split albums, suspicious bitrate, clipping, untagged songs, MP3s without a seek header. Opening it runs `doctor.check` (the prober pass, ADR-291). Each check's findings are a virtualized list (up to `FINDINGS_LISTED` = 2,000, the rest counted), each with a checkbox.
- `doctor.fix` (UI) opens a preview of exactly what the chosen findings' fix does. Its button dispatches one main command: `doctor.remove` (missing files: remove the songs from the library), `doctor.trash` (duplicate copies, transcodes, clipped files: to the OS trash after a native confirmation that lists the files), `tags.apply` (split albums, covers, untagged songs: the 4.6 editor, with its own native confirmation for watched folders and its `tag_edit` undo) or `doctor.remux` (seek headers, ADR-293). Each pushes an undo entry, offered on its notice and by Ctrl+Z.
- `doctor.ignore` sets the chosen findings aside (ADR-296); `doctor.unignore` lists them again. `doctor.measure` re-analyzes songs measured before 4.8 (ADR-292). `doctor.fix` and `doctor.ignore` need a new `doctor` key context (the view is open).
- A batch is capped at `FIX_MAX` (the editor's 500).
- **Off main:** the checks are whole-library reads (about 0.5 s for all nine over 50,000 synthetic tracks), so they run on a worker thread over a read-only connection, as architecture.md §3 says (`doctor-checks.js`, `src/main/doctor/worker.ts`; since ADR-465 the database reader, `db-reader.js`, `src/main/db/reader.ts`). The prober pass tells the view of its progress at most once a second; the view reloads at most every 0.5 s, on `doctor.changed` or `library.changed` (a tag fix shows as the rescan's change).
**Consequences.** Clipping and transcodes have no repair, only trash or set aside: re-encoding can't restore what is lost. The Doctor never runs a fix on its own, and reading never writes a file.

## ADR-291 — A prober utility reads audio hashes and MP3 seek headers when the Doctor opens

**Context.** data-model.md: `audio_hash` is "lazily computed, audio frames only"; nothing computed it yet. Reading files is untrusted parsing, which main must not do.
**Decision.**
- A new utility process, `prober` (`src/utility/prober.ts`, logic in `probe-core.ts`), takes batches of 100 tracks. It hashes the audio only, per data-model.md: an MP3's frames between its ID3v2 tag and any ID3v1 or APE trailer, a FLAC's frames past its metadata blocks, a WAV's `data` chunk, an MP4's `mdat` payloads, an Ogg stream's packets. For an MP3 it also reports the first frame's Xing, Info or VBRI header, or `none`; a header frame is left out of the hash, so adding one (ADR-293) keeps the file an exact duplicate of its source.
- Main stores `audio_hash`, `mp3_header` and `probed_mtime` (migration 0022) only where `mtime_ms` still matches; a file changed since is read again on the next pass. The pass runs on `doctor.check`, not during scans, so a library that never opens the Doctor pays nothing.
- Paths are realpath-checked to stay inside their root; replies are zod-checked; a prober that stalls for 2 minutes or exits is killed and the pass ends.
**Consequences.** The scanner's move detection is unchanged. The first Doctor visit on a large library reads every file once; the view shows the progress.

## ADR-292 — Clipping and the high band come from the analysis pass; the spectrogram on demand

**Context.** §4.8: "clipping", and "a file tagged high-bitrate whose spectrum cuts off low is likely a transcode (show an ffmpeg spectrogram)". 4.2's analyzer already decodes every song once with ffmpeg.
**Decision.**
- The analysis filter graph gains side branches (`asplit` into `anullsink`s). `astats@clip`, over the audio as 16-bit, counts full-scale samples; `clip_count` is that count when the peak is within 0.01 dB of full scale, else 0 (a hot master that peaks at −0.09 dB many times isn't clipping). Over a minute from the middle, `astats@full`, `astats@hf` (four cascaded 19.5 kHz high-passes) and `astats@mid` (10–15 kHz) give `hf_db` = high band − whole, floored at −120. It is null below 44.1 kHz, and null when 10–15 kHz is empty too (a pure tone, silence), where there is no cutoff to judge.
- **Clipping:** at least `CLIPS_PER_MINUTE` = 600 full-scale samples per minute on average. **Suspicious bitrate:** `hf_db` < −60 and the file is lossless or at least 256 kbps. 19.5 kHz is above what a 192 kbps MP3 keeps and below what a CD holds.
- The spectrogram is drawn only when asked (`doctor.spectrum`): ffmpeg `showspectrumpic`, linear frequency, 800×300, over the same minute, cached as `userData/doctor/spectrum/<id>-<mtime>.png` and served as `nusic-media://spectrum/<id>-<mtime>`. Main never decodes it.
- Songs analyzed before 4.8 have null measures. The view counts them and offers `doctor.measure`, which clears their `analyzed_mtime` so the analyzer runs again.
- No clip summary in ffmpeg's log (another version's format) stores `clip_count` as null, unmeasured, not as 0.
**Consequences.** No second decode. The thresholds are a first guess, tested on generated tones and noise; real libraries may need tuning (maintainer to confirm). A truly band-limited recording (an old master, lo-fi) is a false positive; Set aside covers it. So may be a real 256 kbps MP3 whose encoder's low-pass sits at 19.5 kHz: the maintainer may prefer 320 kbps as the bar. The analysis pass gained a full-track branch and twelve filters over a minute; 4.2's throughput should be measured again (`[local]`).

## ADR-293 — The seek-header fix splices in the remux's header frame; undo cuts it out by hash

**Context.** §4.8: the fix "is a lossless stream-copy remux that writes the header (`ffmpeg -c:a copy`), previewed and undoable". Replacing the file with the remux would send its tags through ffmpeg's ID3 writer (losing pictures, custom frames, ID3v1), and undo would need a full copy of each file.
**Decision.**
- ffmpeg stream-copies the MP3 into `userData/doctor/<uuid>.mp3` with `-write_xing 1` and no tags (`-map_metadata -1 -id3v2_version 0 -write_id3v1 0`), through the vetted tool spawn.
- The prober then splices. It checks that the original still has no header, that the remux has one, and that their audio hashes match (ADR-291). It inserts the remux's first frame (the Xing/Info frame) before the original's first audio frame; every other byte, tags included, is kept. The write is atomic: a sibling temp file, fsync, rename (retried on Windows), folder fsync.
- The `remux` undo entry keeps the SHA-256 of each inserted frame. It goes in with the first file and grows with each one (`UndoLog.amend`), so a quit mid-batch keeps the undo of every file already changed (as ADR-270). Undo cuts the frame out only when the file's audio still starts with exactly that frame; otherwise it reports the file as changed.
- Files outside the managed folder get the native confirmation first (security.md). ffmpeg runs in `userData/doctor`, the folder of its output, never in the library folder.
**Consequences.** Undo restores the original byte for byte (unit and E2E tests). The header is ffmpeg's: its LAME fields may not carry the original encoder's delay and padding.

## ADR-294 — The cover fix embeds the album's best stored cover; nothing is fetched

**Context.** §4.8: "missing or low-resolution art". The spec gives the Doctor no network.
**Decision.** An album is listed when it has no cover, its cover failed to decode, or its cover's shorter side is under `LOW_ART_PX` = 500. Its fix writes, through the 4.6 tag editor (`TagEdit.cover`, a stored cover's hash), the largest ready cover any of the album's tracks has into the tracks whose cover differs, only when that cover is larger than the album's. It replaces every picture those files hold (the editor's rule; the preview says so). An album with nothing better has no fix; the finding offers **Edit tags** to add one by hand.
**Consequences.** Undo is the editor's `tag_edit`. Better art from online sources stays with 1.2's cover sources and Phase 3.

## ADR-295 — Removed and trashed songs: undo puts the rows back, the files stay in the OS trash

**Context.** data-model.md lists `library_remove` (reinserts rows, un-ghosts playlist items) and `trash` (not automatic). Deletes go to the OS trash, and only after an explicit action.
**Decision.**
- `LibraryRepo.removeTracks` snapshots the tracks, what goes with them (artists, sources, lyrics, album overrides, albums and artists left empty) and what points at them (playlist items, plays, import items). A trashed duplicate's playlist items move to the kept copy; otherwise they become ghosts (`ghost_reason = 'removed'`, ADR-076). `restoreTracks` reinserts with the old IDs and relinks.
- **Missing files:** `doctor.remove` removes only songs whose file is missing; undo puts them back (`library_remove`).
- **Trash:** `doctor.trash` always asks natively, naming the files, then calls `shell.trashItem` per file and removes the rows of those that went. Undo (`trash`) puts the rows back; a file still gone comes back as a missing song, and the notice says to restore the files from the OS trash. Nusic never reaches into the trash.
- A copy marked to keep is never trashed in the same batch. The `trash` payload is the `library_remove` one: each track row already says where its file was (root and relative path).
**Consequences.** Play counts and playlists survive a trash and undo. A file restored from the OS trash after undo is whole again at the next scan. A quit partway through a trash batch leaves the files already moved in the OS trash with their songs still in the library; the next scan marks them missing, and nothing is lost.

## ADR-296 — Set aside: a table of check and key

**Context.** Some findings are deliberate (a lo-fi record, a small cover the user likes). Without a way to dismiss them, the lists never empty.
**Decision.** `doctor_ignored(check, key, at)`. Each finding has a key that survives rescans: the track ID, the audio hash, a hash of the sorted track IDs, or the album's identity key. Setting aside is undoable (`doctor_ignore`). The view counts what is set aside and offers **Show N set aside** (`doctor.unignore`), which clears the table.
**Consequences.** A likely-duplicate group whose members change (a third copy appears) gets a new key and is listed again. An exact-duplicate group (keyed by audio hash), an album (identity key) or a split album (folder and title) stays set aside however its songs change.

## ADR-297 — Which copy is kept, what is a likely duplicate, and what splits an album

**Context.** §4.8: exact duplicates by `audio_hash`, likely duplicates "by fingerprint, or fuzzy tags plus duration", and inconsistent album artists that split one album.
**Decision.**
- **Exact:** the same `audio_hash`. The proposed keeper is the most played, then the lowest ID.
- **Likely:** the same normalized title and set of normalized artists, lengths within 3 s (chained), and not all one audio hash. No fingerprint: none is stored, and Chromaprint is not an approved tool, so this is the spec's tag path. The proposed keeper is lossless first, then the highest bitrate, the most played, the lowest ID.
- **Split album:** one folder, one album title, more than one album artist. The choices are its album artists by song count, plus "Various Artists" when there are more than two.
- The user can pick another keeper or album artist in each finding.
**Consequences.** Likely duplicates miss retitled copies ("Song (Remastered)"); a fingerprint would catch them, if one is approved later.

## ADR-298 — Untagged means no artist; the fix reads the file name

**Context.** §4.8 lists "untagged files" without defining them.
**Decision.** A song with no artist is untagged (its title already falls back to the file name). The fix proposes title and artist from a file name shaped `[NN - ]Artist - Title`, through the tag editor; any other name has no fix and the finding offers **Edit tags**. A format the tag editor can't write (WAV, AAC) is listed with a note and no fix; the same rule keeps such files out of the cover and album-artist fixes.
**Consequences.** A song with an artist but no album isn't listed; Phase 3's matcher covers it.

## ADR-299 — Milestone 4.8 was built ahead of order

**Context.** Rule 2. 4.8 was assigned in parallel with 4.4, 5.3 and 6.3, which the maintainer allowed.
**Decision.** 4.8 needs only 1.2's covers, 4.2's analyzer and 4.6's editor and undo, all built. Migration 0022 (built as 0020, renumbered at merge to follow 4.9's 0021 with a later timestamp, so a database that has 0021 still gets it) chains from 0021 and adds only the Doctor's columns and table.
**Consequences.** For the maintainer: confirm the thresholds (ADR-292, ADR-294) and keeper rules (ADR-297), and sign off on the view's look (`[manual]`).

## ADR-300 — Scrobbling is off per service until the user connects it; credentials live in the secret store only (4.9)

**Context.** phase-4 §4.9: scrobbling is opt-in, to ListenBrainz with the user's token and to Last.fm with the user's own key and secret. services.md lists both as off, with the credentials in `safeStorage`. Onboarding (7.6) will ask about scrobbling; ADR-283 set the pattern for a service before then: a setting off by default, and a disclosure where the user turns it on.
**Decision.**
- Two settings, `scrobble.listenbrainz` and `scrobble.lastfm` (app scope, off by default). Their descriptions say what is sent and where. Connecting a service turns its setting on (superseded by ADR-197: connecting no longer does); turning it off pauses sending (listens are not queued while off); disconnecting turns it off.
- A Scrobbling page (`#/scrobbling`) shows each service with what it sends, to the named host, under the user's account, above its sign-in fields: to ListenBrainz the title, artists, album, length, track number, MusicBrainz recording ID and ISRC when present, the play time, and Nusic's name and version; to Last.fm the title, artists, album, album artist, length, track number, MusicBrainz recording ID when present and the play time. The settings' descriptions say the same. On Linux with the `basic_text` backend it warns that credentials would only be obfuscated (security.md §5).
- Credentials reach main through the `scrobble.signIn` IPC request (UI window only, zod-validated), never as command args, so no key binding, palette entry, CLI or deep link can carry them. Main checks them with the service first and stores them only then, as one secret per service (`scrobble.listenbrainz`: token and user name; `scrobble.lastfm`: key, secret, session and user name). They are never in settings, the database, events or logs; the UI sees only the user name.
- Every credential value main loads or receives is registered with the logger (`redactValue`), which removes it from every line in any shape. The logger also redacts `Token <uuid>`, `sk` and `api_sig`. `logger.test.ts` and the scrobbler's tests (which scan every log line they produce) check this.
- `scrobble.disconnect` deletes the secret and the scrobbles waiting for that service, and says how many were dropped. Nothing else asks for confirmation: no file or play changes. Canceling a Last.fm sign-in in progress (`scrobble.cancelSignIn`) only stops waiting: a session stored before, even a refused one, and its queue stay.
**Consequences.** Nothing is sent to either service until the user enters credentials on that page. Turning the setting on in Settings without connecting sends nothing. Onboarding can later offer the same page.

## ADR-301 — The two APIs as checked, and Last.fm's sign-in through the browser (4.9)

**Context.** Rule 9: check integrations against current references. ListenBrainz's documentation (core.html, json.html, api/index.html, api-usage.html) was read on 2026-12-17. last.fm's API pages all answered HTTP 402 to the fetch that day, so Last.fm follows its published API as known, checked live where possible.
**Decision.**
- ListenBrainz: `GET /1/validate-token` (200 with `valid` and `user_name`) checks a token; `POST /1/submit-listens` with `Authorization: Token <token>`, `listen_type` `single` for one listen and `import` for several, `listened_at` in seconds at playback start, and `track_metadata` with `artist_name`, `track_name`, `release_name` and `additional_info` (`media_player` and `submission_client` without a version, their versions in their own fields, `duration_ms`, `tracknumber`, `recording_mbid`, `isrc`; keys without data left out, as the docs ask). 401 means the token is refused.
- Last.fm: every call is a POST to `https://ws.audioscrobbler.com/2.0/` with a form body and `format=json`, signed with `api_sig` (every field but `format` and `callback`, sorted by name, name then value, then the secret; MD5 of the UTF-8, in hex). So the key, signature and session key never sit in a URL. Sign-in: `auth.getToken`, then the user's browser opens `https://www.last.fm/api/auth/?api_key=…&token=…` (through `openExternalSafe`; Nusic itself never contacts www.last.fm), then main asks `auth.getSession` every 3 s for up to 3 minutes until the user has allowed it. Errors come back as `{"error": n}`; checked live on 2026-12-17, a made-up key answers 403 with error 10, and ListenBrainz answers 401 to a made-up token.
- `tests/net/scrobble.net.test.ts` (opt-in) checks both refusals without credentials, and, with the maintainer's own credentials in the environment, a real token's user and a real key's signature. It never scrobbles.
**Consequences.** The Last.fm request token is in the URL handed to the browser; that is the documented desktop flow, and the token is useless without the user's approval and the secret. Confirm the Last.fm details against its documentation when it can be read, and run the net test with real credentials (maintainer).

## ADR-302 — The scrobble queue: written with the listen, deleted once taken (4.9)

**Context.** phase-4 §4.9: `scrobble_queue` for offline use; never lose or duplicate a scrobble across restarts. ADR-260 defines a listen and its time (`ListenClock`); ADR-260's consequences suggest a stricter scrobble rule on top.
**Decision.**
- The rule (`isScrobble`): the track's library length is over 30 s and the listen lasted at least half of it or 4 minutes. The listen's time is ADR-260's: time heard, so seeking ahead never makes a scrobble. An unknown length never scrobbles.
- When a listen is recorded, `createListening` calls the scrobbler inside the same transaction: for each service that is on and connected, a row with the scrobble's payload (fixed then: a later tag edit or removal doesn't change it) is inserted. The listen and its scrobbles are written together or not at all. A listen in progress at a crash is lost for both (ADR-260).
- A row is deleted only after the service answered 2xx, in one transaction. Each service has one sender at a time, so no row is ever in two requests at once. A row survives quit, crash, offline mode and outages, and is sent at the next start or when the network setting changes.
- The one window left is a crash between the service's answer and the delete: the row is sent again with the same `listened_at`. That cannot be closed without an idempotency key, which neither API has; Last.fm treats a repeat of the same track and timestamp as the same scrobble, and ListenBrainz's documentation does not say.
- Listens imported as history (3.7) are never scrobbled: they don't pass through `record`.
**Consequences.** `service.test.ts` covers three listens queued offline, a restart, one batch sent, a failed send kept across another restart and sent once, and nothing sent again after.

## ADR-303 — Sending: batches, pacing, backoff, refusals (4.9)

**Context.** services.md: batching and an offline queue for ListenBrainz, standard rules for Last.fm. ListenBrainz asks for at most one call a second and takes up to 1,000 listens a request; Last.fm takes 50 scrobbles a call.
**Decision.**
- Batches of up to 100 listens (ListenBrainz) and 50 (Last.fm), oldest first, at least 1 s apart per service, through the net client (purposes `listenbrainz` and `lastfm`, visible in Network Activity). The client already waits out short `Retry-After`s on 429.
- Outcomes: a 2xx removes the batch. A 401 or 403 (or a Last.fm credentials error, 4, 9, 10, 13, 14, 15, 26) marks the service refused: sending stops, the rows stay, one warning notice says to connect again. A 400, 413 or 422, or a Last.fm error outside those and 8, 11, 16 and 29, refuses the batch (the net client keeps no body for a non-2xx answer, so other statuses can't be told apart and are retried): its rows are sent again one at a time (`attempts`), and a single scrobble refused on its own is dropped and logged, since the service will never take it. Offline mode stops quietly. Anything else (no answer, 5xx, 429, Last.fm 8, 11, 16, 29) waits 30 s, doubling to 30 minutes, kept in memory: a restart tries at once.
- Last.fm's per-scrobble answer: code 5 (daily limit) holds that row for an hour; codes 1 to 4 (artist or track ignored, timestamp too old or new) are Last.fm's final word and the row goes. A 2xx body Nusic can't read counts as taken: sending again could count it twice.
- No "now playing" updates: only finished listens are sent (fewer requests; add one per track start if asked).
**Consequences.** One bad scrobble can't block the queue. A long outage costs one request per backoff step. A refused session keeps scrobbles until the user reconnects or disconnects.

## ADR-304 — What a scrobble carries (4.9)

**Context.** The library splits artist credits into rows (`track_artists`, roles primary, featured and remixer). Both services take one artist string.
**Decision.** The artist is the credits as tags write them: primary artists joined with " & ", then " feat. " and the featured artists joined with ", "; remixers are left out. The title, album, album artist, length (ms to ListenBrainz, s to Last.fm), track number, MusicBrainz recording ID and ISRC come from the library when present and well-formed; a song without a title or artist is not scrobbled. `ScrobbleSchema` validates the payload when it is queued and again when it is read back; an unreadable row is dropped and logged.
**Consequences.** The Stats page and the library show credits joined with ", "; scrobbles use the "&"/"feat." form both services parse into artists.

## ADR-305 — The scrobbling commands (4.9)

**Context.** Every action is a command with a palette route (ADR-328), but credentials must not travel as command args (ADR-300).
**Decision.** `scrobble.connect` (`ui`, one palette entry per service) opens the Scrobbling page with that service's first field focused. `scrobble.disconnect` (`main`, one entry per service) forgets it. Submitting the sign-in form is the `scrobble.signIn` request. The Scrobbling page is in the app menu, the palette's views and a button on the Stats page. No default keys.
`scrobble.cancelSignIn` (`main`, no args) is the Cancel button while Last.fm's sign-in waits.
**Consequences.** The orphan test passes without `REACHED_BY` entries: the commands take only an enum or nothing.

## ADR-306 — The Stats page: what is counted and how (4.9)

**Context.** phase-4 §4.9: a local-only dashboard of top tracks, artists and albums by period, listening time, streaks and an hour-of-day heatmap, imported history included and labelled. Lists over 200 rows must be virtualized.
**Decision.**
- Computed in main from `plays` only (`src/main/library/stats.ts`), on request; no service is asked. A play is a `completed` row (ADR-260). Listening time sums every listen's `ms_listened`, skips included. Periods are the last 7, 30 or 365 days, or all time; 30 days is shown first.
- Songs still in the library are grouped by ID and shown as the library has them now; history whose song is gone (or imported and never matched) is grouped by its snapshot (title and artists, ignoring ASCII case). Artists: a play counts for the song's first credited artist (not a remixer); for a gone song, the first name in its snapshot's credits (the part before the first ", ", so an artist whose name holds ", " is cut there); artist names are unique once normalized, so it joins the library artist of the same name. Albums: by library album, else by the snapshot's album and artists; no album name, no album row.
- Imported plays (`source` other than `local`) are included everywhere, counted in the total ("Includes N plays from imported history") and on each top row ("N imported").
- Streaks count local calendar days with a play, over all time: the longest run, and the run ending today or yesterday (a streak isn't broken before the day is over). The heatmap counts the period's plays by local weekday and hour, Monday first, in five levels drawn from tokens (`--accent` mixed into `--surface-2`), so themes restyle it.
- Each top list holds at most 100 rows (`TOP_MAX`), under the 200-row line, so it is not virtualized; it shows 10 with "Show all".
- Computed synchronously on main, per request (on the database worker since ADR-465): days and hours come from plays counted per quarter hour (every UTC offset is a whole number of quarter hours) and made local in JS, and the artist and album lists start from one row per song. Measured on 2026-12-17 with 100,000 plays over 20,000 songs: all time ≈ 450 ms, 30 days ≈ 85 ms. The page asks again 1 s after the library stops changing.
**Consequences.** Hours and days follow the computer's time zone now, not the one where the music was played. A play of a song whose tags changed counts under the new tags. If imported histories make all time too slow, aggregate per song once (a temporary table) or read from a second connection off main.

## ADR-307 — "Remove from library" and "Delete file" wait for 4.8's removal core (4.9)

**Context.** phase-4 §4.9 also asks for the deletion wording everywhere: "Remove from library" (database only) and "Delete file" (OS trash, confirmation, undo toast, optional "don't download again"). Neither action exists yet for tracks. Milestone 4.8 (Doctor), built at the same time, needs the same core for its batch fixes (missing files, duplicates), which must be previewed and undoable: `LibraryRepo.removeTrack` with ghosts (data-model.md), the `library_remove` and `trash` undo kinds, keeping a removed file from coming back on the next scan, and `excluded_sources`.
**Decision.** 4.9 does not build that core: two copies, built in parallel, would conflict when merged. Once 4.8's removal and trash land, the track context menu and palette get "Remove from library" and "Delete file…" with the spec's wording, the confirmation and undo notice, and the "don't download again" checkbox (pre-ticked for a linked-playlist track) writing `excluded_sources`.
**Consequences.** This part of §4.9 is open: STATUS.md should list it for after 4.8 merges. Stats keep working when tracks are removed: plays keep their snapshot.

## ADR-308 — Generated listening history for E2E and screenshots (4.9)

**Context.** The Stats page needs a play history to show, and no IPC writes plays (history import is 3.7).
**Decision.** `tests/fixtures/plays.ts` plans a deterministic history (400 days, evening-heavy hours, a Zipf-like spread over songs, skips, imported plays, songs gone from the library) and writes it through the running app's own `better-sqlite3` from `app.evaluate`, into its `library.sqlite`, as a second connection (WAL). `npm run shot -- stats --plays N` and `tests/e2e/stats.spec.ts` use it. No product code changes for tests.
**Consequences.** The seeding works only where E2E can evaluate in main (unpackaged and e2e flavors), which is where it runs.

## ADR-309 — Milestone 4.9 was built alongside 4.8

**Context.** Rule 2 works milestones in order; the maintainer allowed parallel milestones (STATUS.md).
**Decision.** 4.9 was built on c6b6e8e while 4.8 was being built, sharing nothing but ADR-307's boundary. Its migration is 0021. The phase file lists no exit criteria for 4.9, so the maintainer's rules for it stand in, each with a test: credentials only in the secret store and never logged (`logger.test.ts`, the log scan in `service.test.ts`); both services off until connected, with what is sent shown (`stats.spec.ts`); requests through `src/main/net` to the listed hosts, answers checked with zod (contract tests on fake servers); no scrobble lost or sent twice across restarts (`service.test.ts`); stats from local plays (`stats.test.ts`, `stats.spec.ts`).
**Consequences.** Merge 4.8 first if both are ready, then the deletion actions (ADR-307).

## ADR-310 — The mini player is a third sandboxed renderer with its own preload and engine port

**Context.** phase-5 §5.1 asks for a mini player window with three layouts, titled exactly `Nusic Mini`. architecture.md §1 gives the UI and the mini player "own preload" and shows the engine feeding both; the code so far loaded the UI's preload into a mini window and brokered one port, engine ↔ UI.
**Decision.**
- `src/preload/mini.ts` exposes only the channels whose `windows` include `mini`: `app.info`, `commands.dispatch`, `settings.getAll`, `player.snapshot`, `library.trackSummaries`, and the events `commands.run`, `settings.changed`, `player.changed` and, new for it, `library.changed`. It gets the same hardened `webPreferences`, the UI's CSP (security.md §2) and no permissions (ADR-011). The page is `src/mini/`, served at `nusic-app://nusic/mini/`, and reuses the UI's tokens, theme engine, player store, `Art` and buttons.
- Main brokers one `MessageChannelMain` pair per peer. The preload hands a port to its page as `{ type, peer }`; the engine keeps one port per peer and posts deck state to all of them. A (re)loaded engine gets ports for the UI and an open mini player; a (re)loaded peer gets its own.
- The window is frameless (the whole page drags, its buttons don't), sized per layout (strip 400×84, art 240×240, text 360×44), resizable, and refuses page title changes, so the title stays exact. A layout change resizes an open window. The art layout shows the cover alone and raises title and controls over a band of `--surface-float` on hover or focus, so text keeps the theme's contrast over any cover.
- It doesn't remember being open or where it was across restarts, and it has no seek bar, only a thin progress line; seeking stays in the main window.
**Consequences.** The mini player costs one renderer (about 40 MB; STATUS.md's memory note). A crashed mini renderer reloads like the UI. Remembering its position helps only on Windows, macOS and X11, since Wayland places windows itself; it can come later with window-state memory for the main window, which doesn't exist either.

## ADR-311 — A tray host is found over D-Bus, without a library; none means no close to tray

**Context.** platform-notes.md: "The tray needs a StatusNotifierItem host. Detect it over D-Bus; without one, disable close-to-tray." Electron has no API for it, and there is no D-Bus library in the stack.
**Decision.**
- `src/main/net/dbus.ts` speaks just enough of the D-Bus wire protocol on the session-bus socket (`DBUS_SESSION_BUS_ADDRESS`, `unix:path=` or `unix:abstract=`, else `$XDG_RUNTIME_DIR/bus`): `AUTH EXTERNAL` with the uid, `Hello`, then `Properties.Get(org.kde.StatusNotifierWatcher, IsStatusNotifierHostRegistered)` with the no-auto-start flag, so asking never starts a service. It lives in `src/main/net` because it opens a socket (the lint rule allows `node:net` only there). It is local IPC with no host, so it isn't in services.md or Network Activity, like Chromium's own MPRIS connection.
- No bus, no watcher (an error reply), a refused login, a malformed reply or 1 s of silence all read as **no host**: the safe answer, since it only keeps the window from hiding where nothing could bring it back.
- On Linux main asks at launch (the window waits for the answer only when it starts minimized), then every 60 s (a panel that starts after Nusic at login), and again when close to tray is turned on. A host that appears creates the tray. Windows and macOS always have a tray.
- Close to tray needs a host, a tray, and the setting. Without a host, turning the setting on, or launching with it on, shows `notice.tray.noHost`. Closing then quits.
- Test builds can simulate a host with `NUSIC_TEST_TRAY_HOST=1|0`; release builds ignore it.
**Consequences.** Measured on this machine (Hyprland 0.57.2, noctalia's tray): the probe answers `true` in about 3 ms; a missing name gives an error reply, read as no host. A host that disappears while Nusic runs (a panel crash) is noticed within a minute; until then a hidden window can still be raised by launching Nusic again. A watcher that registers hosts late, or a bus that only speaks big-endian, are handled; a TCP bus address isn't (no host).

## ADR-312 — Start minimized applies to every launch, and only a second launch raises the window

**Context.** phase-5 §5.1 lists start minimized as a setting without saying which launches it covers, and requires that "a second launch always raises the window". Until now every launch with no command-line action showed the window at the end of startup, which would undo start minimized.
**Decision.**
- Start minimized applies to every launch, not only at login: the window starts hidden with a tray host, or minimized without one (`showInactive` then `minimize`). Wayland has no minimized state, so there the window simply shows, unfocused. A hidden window still loads, so commands, playback and notices work.
- A launch's own arguments no longer show the window; it shows itself, unless it starts minimized. A second launch with no action (single-instance forwarding) always shows and focuses the window, hidden or not.
**Consequences.** Clicking Nusic in an app launcher while it runs hidden brings it back. A user who wants it minimized only at login turns on both settings; one who wants it visible at login but not later is not served (a `--hidden` flag on the login entry could do it).

## ADR-313 — Launch at login writes an autostart entry outside userData

**Context.** platform-notes.md: on Linux write `~/.config/autostart/nusic.desktop` pointing at the installed binary, or the `APPIMAGE` path, rewritten if it moves. security.md §9: "No filesystem writes outside library roots, `userData`, or a path the user chose."
**Decision.**
- Nusic writes there only when the user turns the setting on, and at each launch while it is on; this ADR reads that as the user choosing the path. `$XDG_CONFIG_HOME` is honored when absolute. The entry is written atomically (0644) when its content differs, and carries `X-Nusic-Managed=true`. Turning the setting off removes only a file with that mark; a user's own `nusic.desktop` is never changed or removed (turning the setting on then fails with a notice). A launch with the setting off touches nothing, so a dev, test or screenshot run with fresh settings never removes an installed Nusic's entry or Windows login item (they share `APP_ID`).
- `Exec` follows the desktop entry spec: each argument quoted, `"`, `` ` ``, `$` and `\` escaped, `%` doubled, then backslashes doubled again by the string rule. A path with a newline is refused.
- The command is the AppImage file (`APPIMAGE`), the portable exe on Windows (`PORTABLE_EXECUTABLE_FILE`, not the temporary unpacked copy), the binary, or, unpackaged, Electron with the app folder. Windows and macOS use `app.setLoginItemSettings` with the same command.
**Consequences.** Flagged for the maintainer as an exception to §9. The E2E that turns the setting on points `XDG_CONFIG_HOME` at a temp folder and runs on Linux only; the Windows login item isn't exercised in tests (it would write the real registry), so it is `[manual]`. An entry left by an uninstalled Nusic stays until the user removes it.

## ADR-314 — A `mini` origin for the mini player's commands; tray surfaces use `tray`

**Context.** architecture.md §5 lists the origins. The mini player dispatches commands through `commands.dispatch`, whose input lets a renderer name `palette`, `keybinding` or `menu`, all of which may run anything.
**Decision.**
- Main dispatches whatever the mini window sends with origin `mini`, whatever it claims. `mini` allows `playback.*`, `queue.next`, `queue.previous`, `player.*`, `window.show` and `mini.*`. A compromised mini renderer can't add folders, install tools or quit.
- The tray menu, the tray icon's click and the Windows thumbnail buttons use `tray`; global shortcuts use `keybinding`. The jump list and the Linux launcher actions run the CLI flags, so they arrive as `cli`.
- Two commands: `mini.toggle` and `mini.setLayout { layout }`. Both run from the palette (the layout once per choice), so the orphan test (ADR-328) covers them.
**Consequences.** architecture.md §5's origin table gains the `mini` row.

## ADR-315 — Tray and taskbar icons are drawn as pixels in main

**Context.** The tray and Windows' thumbnail buttons need images, and §5.1 wants symbolic tray icons for light and dark panels. The repo has no icon files until 7.6's branding, and main never decodes images (ADR-015).
**Decision.** `src/main/desktop/icons.ts` defines five glyphs (a note for the tray; play, pause, next, previous) as a few convex polygons and ellipses in a unit square, rasterized with 4×4 supersampling into premultiplied BGRA, Skia's N32 layout on every supported platform. `nativeImage.addRepresentation` takes them raw at 1× and 2× (checked on Electron 45.7: the pixels round-trip). Tray icons are black for a light panel and white for a dark one; the `tray.panel` setting picks, and `auto` follows `nativeTheme.shouldUseDarkColors`, redrawing when it changes. The tray mark is 22 px on Linux (hosts scale it) and 16 px on Windows.
**Consequences.** 7.6 can replace the glyphs with the app's icon set; if those are files, loading trusted bundled PNGs in main is outside ADR-015's untrusted-input rule. `auto` follows the system's dark mode, which can differ from a panel's own colors; the setting is the fix.

## ADR-316 — Global shortcuts: three keys, empty by default, never media keys

**Context.** §5.1: global shortcuts are opt-in; on Wayland they need the GlobalShortcuts portal, which not every compositor implements; they must not disable `HardwareMediaKeyHandling` (ADR-007). platform-notes.md asks to verify the Electron flag.
**Decision.**
- Three app settings, `keys.globalToggle`, `keys.globalNext` and `keys.globalPrevious`, each an Electron accelerator or empty (the default). Editing one re-registers all three. A key needs a modifier other than Shift alone, so it can't swallow typing; media and volume keys are refused, since they already reach Nusic through MPRIS and SMTC and grabbing them would answer twice. Nusic never passes any `--disable-features`.
- A key Electron refuses shows `notice.tray.globalKey`.
- No portal flag is set. Electron 45.7 contains a `GlobalShortcutsPortal` feature, but on Hyprland `register` reports success with or without it, so success says nothing about whether keys arrive, and Hyprland's portal wants binds in its own config anyway. docs/DESKTOP.md documents compositor binds to `nusic --toggle` or `playerctl` for Wayland, which §5.1 names as the path there.
**Consequences.** `[manual]`: a global key works on Windows and X11; on Wayland it may silently not fire. Remapping uses the Settings page's text fields, not the shortcut recorder; 6.6 can give them a recorder.

## ADR-317 — Windows taskbar: the track's progress, three thumbnail buttons, a jump list

**Context.** §5.1 asks for taskbar thumbnail buttons, taskbar progress and a jump list without saying what the progress shows.
**Decision.** Progress shows the playing track's position (paused state while paused, none with nothing loaded), updated each second while playing from main's extrapolated position and the library's duration. Thumbnail buttons are Previous, Play or Pause, and Next; none with nothing loaded. The jump list's tasks are Play/Pause, Next and Previous through `--toggle`, `--next` and `--prev`.
**Consequences.** Download progress doesn't reach the taskbar. All three are `[manual]` on Windows; nothing here runs on Linux.

## ADR-318 — Launcher actions only in the pacman and deb packages

**Context.** §5.1 asks for `.desktop` actions (Play/Pause, Next). electron-builder writes one desktop file per target; an action's `Exec` needs the binary's path.
**Decision.** pacman and deb get `Actions=PlayPause;Next;` with `Exec=/opt/Nusic/nusic --toggle` and `--next` (electron-builder's install path), named from en.json. The AppImage's desktop file has none: its path is only known at run time, and AppImage integrators differ in how they rewrite `Exec`. A unit test parses each action's `Exec` with the CLI parser.
**Consequences.** Verifying the actions in a real launcher is `[manual]` (packages are built only by the maintainer's `npm run package`).

## ADR-319 — Milestone 5.1 was built ahead of 3.2–4.9

**Context.** CLAUDE.md rule 2 works milestones in order. 5.1 was built on the stack tip (Phases 0–1, 2.1–2.7, 3.1, 4.1, 4.2, 4.6, 5.2, 6.1) while 3.2–4.9 are open; the maintainer allowed parallel milestones.
**Decision.** Nothing in 5.1 depends on the open milestones. Profiles in the tray (phase 6 §6.6) and track-change notifications (5.6) are left to their milestones.
**Consequences.** For the maintainer: confirm the reordering.

## ADR-320 — The keymap: notation, `when` and user changes in shared code (5.2)

**Context.** keybindings.md defines bindings as `{ key, command, args?, when }` with `&&`, `||`, `!` over six context keys, chords that time out after 800 ms, and conflict detection "within the same `when` scope". It does not fix a key notation, a chord length or how user changes are stored.
**Decision.** `src/shared/keymap.ts` holds the pure keymap, so main validates the `keys.bindings` setting with the code the UI runs. Keys are written one way: `ctrl+alt+shift+key`, lowercase; Meta (Cmd) counts as Ctrl; Shift is written only with letters and named keys (a shifted symbol is the character typed: `?`, not `shift+/`); a non-Latin layout falls back to the physical letter (`KeyK` → `k`). A chord is at most two strokes separated by a space (`g g`, `ctrl+g u`). `when` is parsed by a small recursive-descent parser; unknown keys or bad syntax are refused. The setting stores only the user's changes, not the whole keymap: a list of up to 500 `{ command, args?, key, when? }`, where an entry replaces the default keys of that command with those args and `key: null` unbinds it. Entries for unknown commands or with invalid args are dropped when the keymap resolves, and refused by the JSON editor.
**Consequences.** New defaults reach users who changed other keys. Two scopes overlap when some reachable context satisfies both (a truth table over the six keys, where `hasSelection` implies `listFocus`). A conflict is equal keys, or one chord a prefix of the other, in overlapping scopes for a different action. Later bindings win, so a user's key takes over a default it conflicts with; the editor warns first.

## ADR-321 — A user binding inherits its `when`

**Context.** A remap from the recorder gives only keys. keybindings.md gives the default contexts per action, and commands carry their own `when`.
**Decision.** A user entry without `when` takes the `when` of the action's first default binding, else the command's own `when`. The JSON editor accepts an explicit `when`.
**Consequences.** Remapping Space to F5 keeps `!textInput && !modalOpen`. A letter bound to a command whose `when` is `always` still never fires in a text field (the typing guard, ADR-322).

## ADR-322 — Who gets a key: controls, text fields, lists, then the keymap

**Context.** ADR-066 left open whether S, R, M and Space or a list's type-ahead win while a list has focus. Focused buttons need Space and Enter; React Aria lists own their navigation keys.
**Decision.** One window keydown listener in the bubble phase runs the keymap, so anything that handled a key first (`defaultPrevented`) keeps it; synthetic and IME-composing events are ignored. A focused control (button, link, check box, switch, radio, menu item, tab) keeps Space and Enter. A key that types text (Space or one character, with or without Shift) never fires in a text field, whatever the binding's `when`. A focused list keeps its navigation keys (arrows, Page Up/Down, Home/End, their Ctrl and Shift variants, Ctrl+A, Ctrl+Space, Enter, Escape, Shift+F10, Menu) and its type-ahead letters, unless a binding whose `when` requires `listFocus` takes them (Q, Shift+Q, Vim's j/k/G, `g g`, `d d`); every other bound key goes to the keymap. So in a list M, S and R are type-ahead, as ADR-066 read it, and Space plays. A pending chord's second key goes to the keymap. When a chord times out, a binding of the keys so far runs if there is one. Type-ahead ends at its 800 ms pause, and also at any other key (modifiers aside) or a click, so Space right after Enter or Escape plays and pauses instead of typing.
**Consequences.** A list's navigation keys are not remappable (they are the ARIA grid pattern); Vim mode maps j/k/gg/G onto list commands instead. Ctrl+↑/↓ is volume in lists too, as keybindings.md says; ADR-066's Ctrl+↑/↓ focus move is gone.

## ADR-323 — Default bindings for the commands that exist

**Context.** keybindings.md §2 lists Find music (Ctrl+Shift+F), Love (Ctrl+L) and Stage (F11), whose commands arrive in 2.6, 4.9 and 7.1. Toggle lyrics exists without a panel (ADR-070).
**Decision.** `DEFAULT_KEYMAP` binds every §2 and §3 row whose command exists; a unit test fails if a default names a missing command or two defaults conflict. Vim's `/` is the global `/`; its Enter is the list's own Enter. `Delete` and Vim's `d d` run `list.remove`, which each list maps to its own removal (Up Next, a playlist's tracks, the sidebar playlists).
**Consequences.** Find music, Love and Stage add their default rows with their commands; the resolved keymap and the palette pick them up with no other change.

## ADR-324 — The focused list as a registry, and `list.*` commands

**Context.** The interim keys (ADR-066, ADR-075) were handled inside each list. The keymap needs Q, Delete, Alt+↑/↓, F2 and Vim keys to act on whichever list has focus, through registered commands.
**Decision.** Each list registers its actions with `useListActions(element, { move, hasSelection, tracks?, remove?, shift?, rename? })`; `listAt(document.activeElement)` finds the nearest. Ten UI commands (`list.next`, `list.previous`, `list.first`, `list.last`, `list.addToQueue`, `list.playNext`, `list.remove`, `list.moveUp`, `list.moveDown`, `list.rename`) act on it and do nothing when no list has focus. `listFocus` and `hasSelection` come from the same registry. Vim's j/k move and select one row, like ↑/↓.
**Consequences.** A new list gets the keymap's list keys by registering; registration runs on every render, so a list that mounts after its empty state still registers. The `list.*` commands are bound to keys, and the palette lists them only when it was opened from a focused list (their `when`); they act on that list once the palette has closed and given focus back. They dispatch queue commands with origin `keybinding` whichever way they were run, since UI handlers don't see the origin.

## ADR-325 — The palette: what it offers and how it ranks

**Context.** phase-5 §5.2: fuzzy search over commands, tracks, albums, playlists and settings, reading the registry dynamically.
**Decision.** Each opening builds its entries from the registry as it is then: every command whose `when` holds where the palette was opened, once for each args choice it can offer without asking (ADR-328), plus views, settings (each jumps to `#/settings/<id>`), playlists, the current playlist's rename, duplicate, delete and export, "Add to playlist" for a selection, and cancel or retry for downloads. Titles match with the fuzzy matcher (ADR-326); a description matches only word for word, below title matches. Albums, artists and songs come from `library.search` (FTS5) and rank among the rest at a fixed score, songs in the search's order, so the renderer never scans the library. Choosing an entry closes the palette, gives focus back to where it was, then runs the command with origin `palette`. The results are a virtualized listbox in the combobox pattern; each command shows its current key.
**Consequences.** Commands other milestones add appear with their title and key and no palette change. Library results are as good as library search.

## ADR-326 — The fuzzy matcher

**Context.** The brief forbids a new dependency for fuzzy search.
**Decision.** `src/shared/fuzzy.ts`: case and accents are folded per code point; each word of the query must match on its own, in any order. A contiguous match scores above any scattered one, more at a word start (after a non-letter or at a lower-to-upper case change) and at the start of the text, less the further in. A scattered match takes the shortest window holding the letters in order, scored by word starts and runs, less gaps. Positions are code points, for highlighting.
**Consequences.** Fast enough for a few hundred entries per keystroke; it is not used on the library.

## ADR-327 — A generated Settings page before 6.6

**Context.** The palette must jump to a setting ("crossfade"), but the settings UI is milestone 6.6.
**Decision.** 5.2 adds a minimal Settings page generated from `defineSetting`: categories, a switch for booleans, choice buttons for enums, a number field (step from the schema's range), a text field saved on blur or Enter when valid, and a link from `keys.bindings` to Keyboard shortcuts. `#/settings/<id, dots as slashes>` scrolls to the setting, marks it `data-state="target"` and focuses its field. Ctrl+, opens the page.
**Consequences.** 6.6 replaces the page (search, reset, import, export, profiles) and keeps the route. Because this page is the first UI that can change any setting, `network.allowLocalSources` (security.md threat 9) becomes `hidden`, which means main-only, as `downloads.noticeAccepted` is (ADR-104). security.md §7 asks for local-source confirmations that themes can't fake, so a plain switch must not turn it on. A native confirmation that sets it from main comes with the privacy settings (5.7); until then it stays off unless set in the settings file.

## ADR-328 — Orphan commands, and commands the palette reaches another way

**Context.** phase-5 exit criterion: "Every user-facing action is a registered command with a palette entry; a test walks the registry and fails on orphans." Some commands need arguments the palette cannot invent (track IDs, a seek offset).
**Decision.** `src/main/commands/registry.test.ts` walks `commandList` and fails on a command with no title key, no handler in its target process (found by scanning `src/main`, `src/engine` and `src/renderer` for `onMainCommand('id'`, `case 'id':` and `onUiCommand('id'`), or no palette route. A palette route is one of:
- args the palette can offer: none needed, or one entry per choice of required enums (`paletteArgs`, which must not be empty);
- a default key binding with args (seek, volume), which the palette lists even when the user unbinds the key;
- an entry in `REACHED_BY` (`src/shared/palette.ts`).

A `REACHED_BY` entry is either a per-item palette entry (`palette: …`), or the commands that run it, each of which must itself run from the palette. For a per-item entry, the test checks that `Palette.tsx` dispatches the command by its ID. The per-item entries are: songs found (`queue.playContext`); the open playlist's rename, duplicate, delete and export; "Add to playlist" for a selection; and, for downloads, cancel, retry, play when finished (`playback.playTrack`) and move a queued one to the top (`downloads.move`). The palette also offers removing each library folder from the library (`library.removeFolder`; files stay on disk, as with the Library folders button). The `list.*` keys run queue and playlist edits on the selection.
**Consequences.** A new command with required free-form args fails the test until it has a route. Removing a per-item palette entry fails the test too. The palette's library folders come from `library.roots`, read each time it opens.

## ADR-329 — The lyrics key says lyrics are coming

**Context.** ADR-070 left `view.toggleLyrics` without a handler until 4.7. Ctrl+Shift+L and the palette now dispatch it, and the orphan test requires a handler.
**Decision.** Until 4.7, the UI answers `view.toggleLyrics` with an info notice (`notice.lyricsLater`).
**Consequences.** 4.7 replaces the handler with the panel toggle. Done in 4.7 (ADR-285).

## ADR-330 — A second launch sends its own argv as single-instance data

**Context.** phase-5 §5.3 runs the CLI through single-instance forwarding. The `argv` Electron 45.7 hands to the running instance's `second-instance` event comes from Chromium's command line, which moves every switch ahead of the values: `nusic --play blue` arrives as `[exe, '--play', '--allow-file-access-from-files', …, 'blue']` (seen on this machine). `--play`, `--add` and `--import` would lose their values, or take another argument's.
**Decision.** Every launch passes `{ argv: process.argv }` to `requestSingleInstanceLock`. The running instance reads it from the event's `additionalData` through a zod schema (1–256 strings, each at most 32 KiB) and parses that. Data that fails the schema falls back to the forwarded `argv`, where a `nusic://` URL is still found and still wins. A relative `--import` path is resolved against the `workingDirectory` the event gives.
**Consequences.** Values keep their flags. The data comes from a process of the same user, as argv always did, so it is checked the same way.

## ADR-331 — What a deep link or a command-line link may hold

**Context.** security.md threat 10 and the phase-5 exit criterion: a deep link with a hostile payload produces only the confirmation sheet. The sheet shows the link as text until the user presses Look up (ADR-131), and that text is what the user judges.
**Decision.**
- A deep link is exactly `nusic://import` (or `nusic:import`), optionally with a trailing `/`, at most one query parameter, `url`, and nothing else: no path below `import`, user, password, port or fragment, and no repeated or other parameter. It is checked with a strict zod object, and is at most 4,096 characters.
- `url`, and `--add <url>`, must be http(s), have no credentials and not be a live-stream host (`screenUrl`; its local-address check still waits for the look-up), and hold no whitespace, control, format (bidi overrides, zero-width), private-use, surrogate or line-separator character, nor U+FFFD from a broken percent-encoding.
- A link that fails any check does nothing at all, not even an empty sheet or a raised window, and is not logged. (Before, a second launch that ran no command always raised the window, so a refused link could pull Nusic out of the tray, and the focus could set off the clipboard check, as often as the browser allowed.)
- A command that needs the window, such as the import sheet or `import.chooseFile`'s draft, shows it first when it comes from outside the window (any origin but `palette`, `keybinding` and `menu`), also from the tray or minimized, after the rate limit. Before, the sheet could open in a hidden window. The window's own commands skip it: the window is already in front, and they behave as before.
**Consequences.** A web page can open the sheet with a link the user can read as it is, and nothing more; the dispatcher's rate limit (3 in 10 s) still applies. Unit tests cover the hostile fixtures, a list of refusals and a fast-check property; an E2E test sends every hostile fixture to a running Nusic and finds two waiting cards and no request, dialog or playback.

## ADR-332 — `--status` reads a status file and never starts Nusic

**Context.** phase-5 §5.3: "`--status` prints now-playing JSON for status bars and scripts." Single-instance forwarding is one-way: Electron 45.7's `second-instance` has no reply. The control socket that could answer is optional (ADR-337). A status bar runs the command every second or two, so it must not start Nusic.
**Decision.**
- The running Nusic writes `userData/status.json` (atomically): track ID, playing, title, artist, position, length, and when the position was read. It is written when any of these change or the position jumps by 2 s or more (a seek), not on every engine report. It is removed at launch and at quit, so a status from the last run is never read. No file paths.
- `--status` takes the single-instance lock. If it can't, Nusic runs: it reads the file, moves a playing position on by the time since, and prints one line, `{"running":true,"state":"playing"|"paused"|"stopped",…}`. If it can, nothing runs: it releases the lock at once, so a real launch meanwhile still starts, prints `{"running":false,"state":"stopped"}` and exits without starting. The running Nusic ignores a forwarded `--status` and does not raise its window. A `nusic://` URL in the same argv wins over `--status`.
**Consequences.** Answering costs one short process start: about 220 ms on the dev machine (Linux, unpackaged e2e build, five runs). On Windows Nusic is a GUI-subsystem program, so `--status` prints only when its output is captured (a pipe or a script), not in an interactive console; this is unverified on Windows. Title and artist are on disk while Nusic runs (after a crash, until the next launch), in userData, like the session files.

## ADR-333 — `--import <file>` names its file through `import.chooseFile`, from the cli origin only

**Context.** §5.3 lists `--import <file>`. `import.chooseFile` opens the open dialog; architecture.md's `cli` origin did not include it. The palette, menus and keybindings may dispatch any command, so a path argument a renderer could send would let a compromised renderer read any file into a draft (security.md threat 8).
**Decision.** `import.chooseFile` takes an optional `path`. Main command handlers now receive the origin that passed the allowlist; this handler reads `path` only when the origin is `cli` and refuses it (`CMD_FORBIDDEN`) from any other. The `cli` allowlist gains `import.chooseFile`. Every playlist file, chosen in the dialog or not, must be absolute, end in one of the dialog's extensions and be a regular file under the size cap. The draft opens in the Import playlists view as before; nothing is saved until the user imports it.
**Consequences.** One command keeps one palette entry. Handlers that don't care ignore the origin.

## ADR-334 — Dropped files and folders reach main as paths from the preload, and are confirmed natively

**Context.** §5.3: "Drag and drop anything: files, folders, URLs, M3U, CSV." Links dropped as text already open the import sheet (ADR-131). Renderers never receive a path they can open (architecture.md §1), and a path that comes from a renderer could have been made up.
**Decision.**
- The UI preload adds `window.nusic.dropFiles(files)`. It turns the dropped File objects into paths with `webUtils.getPathForFile` and sends them on a new `drop.files` channel (zod: 1–100 paths of at most 4,096 characters), so the page never holds a path. Files the page made itself have no path and send nothing.
- Main sorts the paths: folders, the folders of songs (any audio extension the scanner knows), and the first playlist file (the open dialog's extensions). Anything else, and a second playlist file, is left out and counted. Nested folders are added once, outermost.
- The channel is exposed to the page like any other, so a compromised page can send paths of its own. Before it looks at any path, main skips UNC paths (on Windows even a `stat` would connect to the named host) and paths with control or bidi characters (they could disguise what the dialog shows).
- Then it asks in a native dialog listing each folder and the file (home shown as `~`), Cancel by default. Only after Add are the folders added as watched library folders and the file read into a draft. A folder that overlaps a library folder is refused with the usual notice.
**Consequences.** A compromised renderer can at most make main `stat` a local path and ask about it; the user sees the path. Copying loose files into the managed folder (rather than watching their folder) belongs with 5.4's watch folders, which "offer new audio files for import".

## ADR-335 — The Windows installer registers `nusic://`; the app no longer does

**Context.** platform-notes.md: deep links need a scheme handler that only installed packages provide. On Linux electron-builder's `protocols` already adds `MimeType=x-scheme-handler/nusic;` and `executableArgs: ['--']` gives `Exec=… -- %U` (pacman, deb). On Windows the app called `app.setAsDefaultProtocolClient` at every packaged launch, which also registered the portable build's temporary path and was never removed on uninstall. electron-builder's NSIS target does not register protocols itself.
**Decision.** `electron-builder.config.mjs` builds an NSIS include from `constants.ts`: `customInstall` writes `Software\Classes\nusic` under `SHELL_CONTEXT` (the install's user, or the machine for an all-users install), with `URL Protocol`, the icon and `"<exe>" -- "%1"`; `customUnInstall` deletes the key. `afterPack` writes it to `release/<flavor>/protocol.nsh` for Windows builds, and `nsis.include` points there. The runtime call is gone. The portable build registers nothing.
**Consequences.** A unit test checks the include's text and the Linux settings. Whether the installer writes and removes the key, and a browser opens Nusic through it, is `[manual]` on Windows: packages are built only by the maintainer.

## ADR-336 — The clipboard check runs on focus, under its own origin

**Context.** §5.3: "Clipboard check (opt-in): only when the window gains focus; never polls; never logs contents; offers the URL, does not resolve it." Electron 45.7's `clipboard.readText` is asynchronous.
**Decision.** A setting `import.clipboard` (app scope, off). When the main window gains focus and it is on, main reads the clipboard once. If the text, trimmed, is one link that passes ADR-331's checks and the text differs from what the last focus saw, main dispatches `import.openSheet` with a new `clipboard` origin, allowed only that command. The link waits on its card and counts as from outside, so Look up asks natively first (ADR-131). The text is kept in memory only to compare, and never logged.
**Consequences.** A link still on the clipboard from before Nusic started is offered once, at the first focus of each launch.

## ADR-337 — No control socket yet

**Context.** §5.3 offers an optional fast path: a socket at `$XDG_RUNTIME_DIR/nusic/control.sock` (0600) or a named pipe, speaking JSON lines, limited to the `cli` origin's commands.
**Decision.** Not built. Single-instance forwarding carries every CLI command, and `--status` answers from the status file (ADR-332), so nothing needs it. It would be a new local listener open to every program of the user.
**Consequences.** Each CLI call starts a short-lived process (about 220 ms, ADR-332), fast enough for key binds and a status bar polling every second or two. Add the socket if a user needs lower latency, under the `cli` allowlist.

## ADR-338 — `library.play` plays what the library search finds

**Context.** §5.3's `--play <query>`; architecture.md's `cli` allowlist names `library.play`, which didn't exist.
**Decision.** `library.play { query }` (1–200 characters, trimmed) runs the library search (ADR-061: prefixes, then substrings; `artist:` and the other filters work) and plays its songs in the search's order, as a `search` context named after the query, like activating the first result. No match: an info notice, and nothing changes. The palette offers it as "Play the songs matching “…”" above the songs it finds, when there are two or more.
**Consequences.** `nusic --play "artist:Ann"` plays an artist; the queue's source shows the query.

## ADR-339 — Milestone 5.3 was built ahead of open earlier milestones

**Context.** CLAUDE.md rule 2 works milestones in order. 5.3 was built on the stack tip (Phases 0–1, 2.1–2.7, 3.1–3.3, 4.1–4.3, 4.5, 4.6, 5.1, 5.2, 6.1) while 3.4–4.9 and others are open; the maintainer allowed parallel milestones.
**Decision.** Nothing in 5.3 needs an open milestone. Copying dropped loose files into the managed folder is left to 5.4 (ADR-334); the control socket is deferred (ADR-337).
**Consequences.** For the maintainer: confirm the reordering.

## ADR-340 — Watch folders offer; only the folder's own rule imports

**Context.** §5.4: new audio in folders such as `~/Downloads` is "offered for import, or auto-imported by rules". Product principle: nothing is changed without an explicit user action.
**Decision.**
- Watch folders are a hidden app setting (`watch.folders`, at most 20: ID, real path, rule, added-at time), managed on Library folders and in the palette. A watch folder may not be, hold or sit inside a library folder: those songs are in the library already.
- Only the folder's top level is watched (chokidar, depth 0, a write must settle for 2 s). A song counts when its extension is one the scanner indexes and it arrived after the folder was added (the latest of its mtime, ctime and birth time: a copy or an unzipped file keeps its old mtime), so adding a folder never offers what was there. At most 1,000 songs wait at once; the page lists the first 200, and Import all and Dismiss all reach every one.
- By default a new song is an **offer**: listed under the folder with Import and Dismiss, and told in one notice per folder. The one rule is per folder: **Import new songs at once**. Turning it on imports what is waiting, since the user just asked for that.
- Imported and dismissed files are remembered per folder (`name␀size␀mtime`, at most 2,000, in `session/watch-handled.json`) and forgotten when the file leaves the folder. A file that changes is offered again. A song is remembered only once imported, dismissed, or found not to be audio (or a link out of the folder); an import that fails for a passing reason (a busy file, no room, the index) leaves it offered.
**Consequences.** Subfolders of a watch folder are not watched. Richer rules (by extension, by folder pattern) can extend the per-folder rule. Watching starts with the library at launch, and what arrived while the app was closed is offered then.

## ADR-341 — A watch-folder import copies, vets and files like a download

**Context.** §5.4 and security.md: magic bytes are checked before any tool touches a file; tags are parsed in utility processes, never in main.
**Decision.** Importing a song: its real path must be inside the watch folder and its first bytes must fit its extension (`vet`, as analysis and the fallback transcode do). It is copied, never moved, into its own folder under `userData/watch-staging` (an ID-like name), and the scanner utility reads its tags from there. The naming templates give its place in the managed folder (or the portable library's folder, ADR-342), and `fileInto` files it with the sanitizer, collision and containment rules downloads use; then it is indexed. Before the copy, the staging and library disks must keep the downloads floor (`downloads.diskFloorMb`) free after it; the copy is vetted again, so the scanner reads only checked bytes. Imports run one at a time. With no managed folder the offers stay and one notice says so; any other failure is told by file name.
**Consequences.** The original stays in the watch folder; the user deletes it when they like. ADR-334's dropped loose files could use the same import, but don't yet (ADR-349). `watch-staging` is cleared at launch.

## ADR-342 — A portable library is the profile's pointer, one folder, and a restart

**Context.** §5.4 portable mode: the database and covers in `<library>/.nusic/`, relative paths, one library from Linux and Windows. data-model.md already has `library_roots.mode = 'portable'` and relative paths.
**Decision.**
- The hidden app setting `library.portablePath` points at the library folder. Main reads it from `settings.json` before it opens a database: set, it opens `<folder>/.nusic/library.sqlite`, with backups in `.nusic/backups` and covers in `.nusic/covers`; empty, the profile's library as before. Settings, themes, keys and session stay in the profile: they belong to the computer, not the music.
- **Create a portable library…** (a folder of music; picking `.nusic` itself means its parent), **Open a portable library…** and **Use the library on this computer** each confirm natively, save the pointer and relaunch.
- A portable library has exactly one folder, its own, held as a `portable` root. At every open its path is set to where the folder is now; track paths are relative with `/`, so another mount point, drive letter or OS resolves the same rows, stats and all. Adding another folder is refused; so is removing that one.
- The portable root counts as managed: downloads and watch-folder imports file into it.
- When the folder can't be claimed (unplugged, locked, read-only and empty), a native dialog offers Try again, Use the library on this computer (which clears the pointer), or Quit. When its database can't be opened (a newer schema, damage), the lock is released and the dialog offers the profile's library (a relaunch) or Quit.
**Consequences.** Switching libraries costs a restart, which keeps one database per run. Playlists and stats of the profile's library stay there when a portable one is open. Up Next, the deck and resume points name tracks by ID, so each portable library keeps its own in `session/portable-<hash of its UUID>/`. Tag-edit undo snapshots stay in the profile and don't travel with the library.

## ADR-343 — On a network share, a rollback journal with exclusive locking

**Context.** §5.4: WAL needs shared memory a network filesystem can't give.
**Decision.** A portable library on a network share (Linux: a network filesystem in `/proc/self/mounts`, as the 1.1 watcher decides; Windows: a UNC path; macOS: never, best-effort) opens with `locking_mode=EXCLUSIVE` and `journal_mode=DELETE`, the integrity probe included. A notice says saving is slower and one computer at a time can open it.
**Consequences.** A mapped network drive letter on Windows is not detected and runs WAL: the lock file (ADR-345) still keeps a second computer out.

## ADR-344 — A read-only library opens from a copy

**Context.** §5.4: a read-only folder, such as an NTFS volume Windows left hibernated, "opens read-only, with an explanation". SQLite can't open a WAL database read-only without its `-shm`, and the app writes to its database all the time (scans, plays, settings of the library).
**Decision.** Main tries to create a file in `.nusic`. If it can't, the library and its WAL are copied into `userData/portable-copy` and that copy opens; no lock is written and nothing is written to the drive. A notice explains, and how to fix it (turn off Fast Startup, or shut Windows down fully, and reconnect). A read-only folder with no library yet is refused.
**Consequences.** Changes made meanwhile live in the copy and are dropped at the next launch. Downloads and imports into the read-only folder fail, as they would anyway. Covers are read from the drive. This is a deviation from "opens read-only": the copy accepts edits, plays and ratings, and the notice says they won't be kept. Blocking every library write while read-only would touch most services; flagged for the maintainer.

## ADR-345 — The lock: host, PID, a heartbeat, and a prompt to take over

**Context.** §5.4: a lock file with host name, PID and heartbeat; a stale lock (no heartbeat for 2 minutes) taken over after a prompt.
**Decision.** `.nusic/lock.json` holds `{host, pid, heartbeat}`, written atomically at open and every 30 s. A lock is **stale** when its heartbeat is 2 minutes old or more, or when it names this computer and a PID that no longer runs; a damaged lock reads as stale from an unknown computer. A stale lock is taken over only after a native prompt naming the other computer (Cancel by default). A live lock is refused, naming that computer. Each heartbeat first checks the lock is still this run's: if another computer took it over (this one slept), a dialog says so and the app quits without writing again. The lock is removed at quit after the database is closed, and at once when the database can't be opened. The prompt says when the lock is damaged, or was left by this computer's own crashed run.
**Consequences.** The heartbeat trusts the other computer's clock; a skew of minutes makes a live lock look stale (then the prompt) or a dead one look live (then the 2 minutes). A computer that sleeps past 2 minutes with the library open can lose it.

## ADR-346 — Device sync: incremental, contained, never replacing others' files

**Context.** §5.4 device export: chosen playlists to a folder, optional transcode, ID3v2.3, relative M3U8, incremental; the brief adds containment tested with hostile names.
**Decision.**
- The device folder (`sync.destination`, chosen natively, never inside or around a library folder) and the playlists (`sync.playlists`, per library) are settings, as are the format (`original`, or MP3 at 320, 192 or 128 kbps) and ID3v2.3. Sync and export is a view of its own (`/sync`).
- Files are named by the naming templates through the sanitizer. Each folder is made one at a time, reusing one whose name differs only in case (FAT and phones), and its real path must stay inside the device folder: a link planted there stops the file. Each file is written to a temp name beside its place, flushed and renamed.
- `.nusic-sync.json` in the device folder records, per track, the file written and what it was written from (size, mtime, format, tag version). The next sync writes only what is new, changed or missing. A file or playlist Nusic didn't write is never replaced: the new one gets a ` (2)` name.
- One M3U8 per playlist at the top of the folder, its paths relative to it, listing the songs that made it.
**Consequences.** Songs removed from the chosen playlists stay on the device; nothing is deleted there. Cancel stops between files and keeps what was written.

## ADR-347 — Sync transcodes like the fallback, and copies what it can

**Context.** §5.4's optional transcode "through the shared ffmpeg runner with locked-down args in 4.4 style".
**Decision.** The source is vetted first (real path inside its library folder, first bytes). ffmpeg runs through `runTool` with `-nostdin`, `-protocol_whitelist file,pipe`, `-f <demuxer>` for the extension, `-map 0:a:0`, the cover stream-copied as an attached picture (`0:v:0?`; if the MP3 muxer refuses it, the song goes without), tags kept, and `-id3v2_version 3` or `4`. An MP3 at or below the chosen bitrate is copied as it is, or remuxed (`-c:a copy`) when ID3v2.3 is asked; other formats are encoded with LAME. With Original, only MP3s are touched, and only for ID3v2.3.
**Consequences.** Covers are never decoded on the way. An ffmpeg without LAME fails each transcoded file and the sync reports them.

## ADR-348 — The manifest lists sources, tags and playlists; a rebuild previews, then queues

**Context.** §5.4: a JSON file of every downloaded track's source URL, tags and playlist membership; a rebuild queues the downloads under the rate budget; no audio.
**Decision.**
- `nusic-manifest` version 1: tracks with a web source in `track_sources` (http or https URL, up to 10 sources), their tags (title, artists, album, album artist, track, disc, year, genres, duration, ISRC), and manual playlists in order, listing only those tracks. No path, no file name, no audio. It is checked against its own schema before it is written.
- Reading one is capped at 64 MiB and zod-checked whole; anything else is refused. It opens into a preview in Sync and export: how many songs, how many the library has (by source), which sites the rest come from. Nothing happens until Rebuild.
- Rebuild makes the playlists in one transaction: owned songs as tracks, the rest as `unmatched` ghost rows whose `ghost_json` carries their source. Then the missing songs are queued, one batch per site (the queue keeps a batch's links to its first link's site), through `queueMatched`: the download notice, the managed folder, the DNS screen and the rate budget all apply. Each finished download fills the ghost rows waiting for its source.
**Consequences.** No migration: the ghost's source lives in `ghost_json`. Songs that were local files are not in the manifest. Smart playlists are not exported. A rebuild queues each song with the site's own tags, as any download gets; the manifest's tags (with any edits) are not applied to it. Reading a manifest runs on main (at most 64 MiB, then up to 1,000,000 source lookups).

## ADR-349 — Milestone 5.4 was built ahead of open earlier milestones

**Context.** CLAUDE.md rule 2 works milestones in order. 5.4 was built on the stack tip (Phases 0–1, 2.1–2.7, 3.1–3.3, 4.1–4.7, 5.1–5.3, 6.1, 6.2) while 3.4–3.7, 4.8, 4.9 and others are open; the maintainer allowed parallel milestones.
**Decision.** Nothing in 5.4 needs an open milestone. Not built: copying dropped loose files into the managed folder (ADR-334 left it here; the watch-folder import could serve it), deleting from a device what left its playlists, watching subfolders of a watch folder, and saving changes made to a read-only portable library.
**Consequences.** For the maintainer: confirm the reordering; check a portable library on a Windows NTFS drive and on a network share (`[manual]`, untested here).

## ADR-350 — The LAN remote's listener lives in `src/main/net` (5.5)

**Context.** architecture.md puts the remote server in `src/main/remote/`, but the lint rule (security.md §4, ADR-080) lets only `src/main/net` (and the tool and download runners) import `node:http`.
**Decision.** The HTTP server is `src/main/net/remote-server.ts`: routing, the Host check, tokens on the wire, rate limits and size caps, with no knowledge of the library. `src/main/remote/service.ts` owns everything else (turning on and off, devices, party mode) and hands the server plain handlers. Tests that make HTTP requests sit in `src/main/net` too. The lint rule is unchanged.
**Consequences.** Everything that listens or talks to the network is still in one folder. architecture.md's tree says so.

## ADR-351 — The remote reads through endpoints; `library.search` leaves its allowlist (5.5)

**Context.** architecture.md §5 lists `library.search` for origin `remote`, but commands return no data: a search command could only drive the host's own UI.
**Decision.** Reads are endpoints that return only what the page shows: `GET /api/state` (now playing, the next 30 in Up Next, requests), `GET /api/search?q=` (50 tracks), `GET /api/art/<hash>/<64|256>` (WebP thumbnails) and `GET /api/events` (state as server-sent events). Each track is ID, title, artist, album, duration and an art hash: never a path or audio (an untagged song's title is its file name's stem, as in the app). Searches skip the album, artist and lyrics groups. Every change is `POST /api/command` through the dispatcher with origin `remote` (owners) or `guest`. The remote's list is `playback.*` and `queue.add/next/previous`; `library.search` is gone from it.
**Consequences.** A remote can never reach `queue.clear`, playlists, files, tools, its own pairing or the party's answers (tested). architecture.md §5 is updated.

## ADR-352 — Pairing tokens: in the fragment, hashed, kept in the secret store (5.5)

**Context.** security.md §6 asks for 128-bit tokens in the fragment, stored hashed, listed and revocable. data-model.md had a `remote_devices` table; the brief puts pairing secrets in the secret store.
**Decision.** A token is 16 random bytes, base64url (22 characters), shown once in the pairing link `http://<address>:<port>/#t=<token>` and its QR code. Only its SHA-256 is kept, with the device's ID, role, number, creation and last-seen times, as one JSON value `remote.devices` in the secret store. No `remote_devices` table: removing a device deletes its entry (no `revoked_at`), its token gets 401 at once, and its open streams end. Logs carry only the status and a known route name: never a header, a query or an unknown path.
**Consequences.** A database backup or a copied profile carries no pairing. Devices are named "Phone 1", "Guest 2" by role and number; renaming is left for later. At most 200 devices (`REMOTE_TOO_MANY` past that). The page keeps the token in memory only, as §6 says, so reloading it on the phone (or the browser discarding the tab) forgets the pairing: the page says to pair again, and the old entry stays listed until removed. For the maintainer: keeping it in `sessionStorage` would survive reloads, at the cost of the token resting in the phone's browser profile. data-model.md is updated.

## ADR-353 — A guest is named by its token, never by what it sends (5.5)

**Context.** `party.request` needs to know which guest asked (for the hourly limit and votes), and it must stay a registered command (palette orphan test).
**Decision.** `party.request {trackId, guest?}`: the server overwrites `guest` with the device's ID before dispatching as origin `guest`, and the handler refuses any other origin (`PARTY_GUESTS_ONLY`). Only `guest` may dispatch it, and `guest` may dispatch nothing else. The orphan test accepts a `remote: <origin>` route in `REACHED_BY` when that origin allows the command.
**Consequences.** One guest can't spend another's requests or vote twice under another name. The host answers with `party.approve`/`party.decline`, which the palette also lists per request, as it lists Remove per device.

## ADR-354 — It listens on one IPv4 address, checked in every Host header (5.5)

**Context.** security.md §6: bind to one user-chosen interface; check `Host` against the bound address and port.
**Decision.** The Remote page offers the machine's IPv4 addresses (loopback last; IPv6 left out, since phones scan a v4 link and link-local v6 needs a zone). The settings `remote.address` (null picks the first non-loopback) and `remote.port` (default 47620) decide where it listens, exclusively. A `Host` other than exactly `<address>:<port>` gets 421 before anything else, so `localhost`, another name or a rebound domain never reaches the API. If the chosen address is gone, it doesn't start.
**Consequences.** Changing networks means choosing again while it's off. Loopback is there for tests and a browser on the same computer.

## ADR-355 — Off at every launch, both questions native, the warning always shown (5.5)

**Context.** security.md §6 asks for off by default, auto-off, a banner, and a plain-HTTP warning in the enable dialog, "and warn when the OS reports a public network". platform-notes.md: explain the firewall prompt. §7: remote pairing prompts are immune to styling.
**Decision.** No setting keeps it on: it starts off at every launch, and `remote.enable` and `remote.pair` (which turns it on first) each ask with `dialog.showMessageBox`, Cancel the default. The enable question names the address, interface and port, says the traffic is plain HTTP that anyone on the network can read, says to use it only on a trusted home network and never on public Wi-Fi, explains the firewall prompt, and gives the auto-off time (`remote.autoOffHours`, 1–24, default 8). The pairing question repeats the plain-HTTP warning. Nusic doesn't ask the OS whether the network is public (that takes a PowerShell or NetworkManager call per platform); it warns every time instead. The auto-off compares the wall clock each minute, since timers stand still while the computer sleeps: a laptop that slept past the time stops within a minute of waking. A bar on every view shows the address and when it turns off, with Turn off. It also stops on quit.
**Consequences.** For the maintainer: confirm warning every time in place of detecting public networks. The firewall prompt itself is unverified on Windows.

## ADR-356 — The remote page: its own bundle, its strings from the server, state over fetch (5.5)

**Context.** §5.5: a small mobile page with its own bundle and CSP, sandboxed like the app's own pages.
**Decision.** `src/remote-web` is an electron-vite renderer entry with no React and no imports from the app (8 KB of script). Main reads the built HTML and the files it loads into memory when the remote turns on, and serves only those. Every response carries `default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' blob:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`, nosniff, no-referrer, no-store, same-origin CORP and COOP, and `X-Frame-Options: DENY`; no CORS headers, no cookies. The page reads the token from the fragment, drops it from the address bar and history, and sends it as `Authorization: Bearer`. Since `EventSource` can't send that header, it reads the event stream with `fetch`, and covers with `fetch` too, shown as `blob:` URLs. Its words come from `GET /api/strings` (the `remoteWeb` namespace) and its colors are Nightshift's, fixed in its own token file.
**Consequences.** The page follows the app's language but not its theme, and needs no library or theme code on the phone.

## ADR-357 — The remote's limits (5.5)

**Context.** security.md §6: rate limits and request-size caps per device.
**Decision.** Token buckets: each device gets 60 requests, then 2 a second; unauthenticated requests (the page, its strings, bad tokens) get 20 per address, then one every two seconds, so guessing tokens runs out at once. URLs over 2 KB get 414, headers over 8 KB are refused by Node, command bodies over 4 KB get 413, only JSON is taken (415), and search queries are 200 characters at most. 64 connections, 2 event streams per device and 32 in all, 10 s per request, a full state every 15 s on each stream; a stream holding more than 256 KB its client hasn't read is dropped. Refusals are logged 20 at once, then one every 10 s, since they come before any budget is charged.
**Consequences.** A search of 50 songs with new covers can use most of a device's burst; past it, covers show their placeholder until the budget refills.

## ADR-358 — Party mode: requests in memory, votes as repeat requests (5.5)

**Context.** §5.5: guests only request; the host approves or auto-approves; per-guest rate limits; optional voting.
**Decision.** Requests live in memory and go when the remote stops. Each guest may ask `remote.partyRequestsPerHour` times an hour (default 6). A request for a song already waiting is refused, unless voting (`remote.partyVoting`) is on and it's another guest's: then it counts as a vote, and requests are listed by votes. Without voting a guest sees only its own requests. Removing a guest removes its votes; a request others voted for stays, theirs now. A guest can search the whole library, as an owner can: that is what it chooses from. With `remote.partyAutoApprove` a request goes straight to the end of Up Next; otherwise the host gets a notice and answers on the Remote page or in the palette.
**Consequences.** No request survives a restart. Votes order the request list only, not Up Next.

## ADR-359 — The QR code is ours; the code shows in the app; 5.5 was built ahead of order

**Context.** A pairing link needs a QR code, and no QR library is approved. A native message box can't show an image. 5.5 was assigned while earlier milestones are open.
**Decision.** `src/shared/qr.ts` encodes byte mode at level M, versions 1–6 (106 bytes, more than the longest IPv4 link), checked module for module against libqrencode and decoded with zbar. The code shows in an app dialog, black on white in system colors so no theme can make it unreadable, after the native question that gates it; the warning that matters is in that question. The milestone uses only what is built (commands, settings, secret store, notices, player).
**Consequences.** For the maintainer: confirm the reordering, and the `[manual]` check with a real phone on a home network. A theme can restyle the pairing dialog but can't skip the native question before it.

## ADR-360 — Discord's application ID is empty until the maintainer creates the app

**Context.** §5.6 Rich Presence needs a public application ID (services.md: the maintainer creates it; public identifiers may ship in constants). None exists yet, and a borrowed ID would show another app's name.
**Decision.** `DISCORD_APP_ID = ''` in `constants.ts`. While it is empty, `discordAvailable()` is false: the switch is disabled with a note ("Not available in this build…", `data-ui="setting-unavailable"`), `integrationStates` reports Discord as unavailable and off whatever its setting says, and `presenceFor('')` returns null, so nothing ever opens the IPC socket (a test proves the same socket is used once an ID is set).
**Consequences.** For the maintainer: create a Discord application named Nusic at discord.com/developers (no secret, no OAuth; Rich Presence uses only its ID), put its ID in `DISCORD_APP_ID`, and tick the `[manual]` check that "Listening to Nusic" shows on a real profile.

## ADR-361 — Rich Presence over Discord's local IPC, title and artist only

**Context.** §5.6: off by default, track and artist only, never file names; no npm dependency.
**Decision.** `src/main/net/discord.ts` speaks the documented framing itself: an 8-byte header (opcode, length; u32 little-endian) and JSON. It tries `discord-ipc-0..9` under `XDG_RUNTIME_DIR`/`TMPDIR`/`/tmp` and the Flatpak and Snap subfolders (on POSIX only a socket owned by this user, since `/tmp` is shared), or `\\?\pipe\discord-ipc-0..9` on Windows; handshakes `{v:1, client_id}`, waits for READY, answers PING, and sends `SET_ACTIVITY` with `{pid, activity: {type: 2 (Listening), details: title, state: artist}}` and a nonce. Pause or stop sends the clear (`{pid}` only). It connects only when there is something to show, retries every 30 s while there is, and closes when switched off. Fields are clipped to 128 characters. A title equal to the file's name (an untagged track, `repo.ts` falls back to the stem; `titleIsFileName` in `db/summaries.ts`) is dropped, and so is the title of a track not found. Inbound frames are read through a zod schema. No album, cover, URL, buttons or timestamps.
**Consequences.** Tests run the client against a fake IPC server and check the bytes sent hold no folder or file-name part; a fast-check property checks the same of the activity for any path and tags. A test against a real database covers `titleIsFileName`. The pid and nonce are protocol fields, not user data. Discord is local IPC, so it never passes the network client and writes nothing to `net_log`; before the ID is set (or in 5.7), Network Activity should show its connections, since what it sends reaches Discord's servers through the Discord app.

## ADR-362 — One list of integrations for the privacy dashboard

**Context.** §5.7's dashboard shows each integration's state and what it sends.
**Decision.** `INTEGRATIONS` in `src/shared/integrations.ts`: id, name key, `sendsKey` (the setting's description, which is the disclosure the user read when turning it on) and the boolean setting. `integrationStates(get)` adds `available` and `on`. A test keeps the list equal to the visible `integrations` settings, each off by default.
**Consequences.** 5.7 adds "when it last connected" itself; nothing records it yet.

## ADR-363 — Track notifications go through the OS service, never through nativeImage

**Context.** §5.6 notifications with art. ADR-015 forbids decoding untrusted image bytes in main, and Electron's `Notification.icon` needs a `nativeImage` or a path that main's Electron decodes. Electron 45 exposes no do-not-disturb state.
**Decision.** Opt-in (`integrations.notifications`, off). One per new song while it plays, not when a Nusic window has focus, and none for a song that has already changed. The cover is the covers store's own thumbnail re-encoded as JPEG by the tasks window (`squareArt`), written to `userData/cache/notify/<hash>.jpg` (newest two kept) and only named by path. Linux: `org.freedesktop.Notifications.Notify` on the session bus through the in-house client, with `image-path`, `desktop-entry`, normal urgency (GNOME and KDE show no popup for low), the previous one replaced, the body escaped as markup. Windows: an Electron Notification with `toastXml` (`ToastGeneric`, `appLogoOverride` image, silent audio), every field XML-escaped and stripped of characters XML forbids. macOS: an Electron Notification without art. Do-not-disturb is the OS's: these services drop or hold notifications under DND and Focus Assist; only critical urgency breaks through, and Nusic never sends it.
**Consequences.** No click action on Linux (it would need a signal listener). Whether DND silences them is `[manual]` on GNOME/KDE/Niri (mako or swaync) and Windows Focus Assist.

## ADR-364 — The now-playing file

**Context.** §5.6: `now-playing.json` and `cover.jpg` in a folder the user chose, atomic, never outside it, no paths, no commands.
**Decision.** Opt-in (`integrations.nowPlayingFile`, off). The folder is chosen with a native dialog by `integrations.chooseNowPlayingFolder` and stored as its realpath in a hidden setting (`integrations.nowPlayingFolder`) that never reaches a renderer; a folder inside a library root is refused (its cover.jpg would become folder art). Turning the switch on without a folder opens the dialog; cancelling turns it off. The format is `NowPlayingFileSchema` (version 1: state, title, artist, album, duration and position in seconds, `updatedAt` epoch ms, `cover`), written on a song, play/pause or seek change, latest wins. Every write first checks the folder's realpath is unchanged, or stops and warns once (a folder swapped for a symlink is never followed). Files go through `writeFileAtomic`: a fresh temp file then a rename, which replaces a planted symlink instead of writing through it. `cover.jpg` (a 500–1400 px JPEG from the covers store) is rewritten only when the cover changes and removed when the song has none. Turning it off, and quitting, write `stopped`; a folder left for another keeps its last state. Content that fails the schema (a NaN position) is not written. An unwritable folder warns once. A tag edit or a cover arriving mid-song rewrites it.
**Consequences.** Overlays read a consistent file at any moment. Files of those two names in the chosen folder are replaced; the setting says so.

## ADR-365 — `writeFileAtomic` opens its temp file exclusively and retries the rename on Windows

**Context.** The now-playing folder is the first atomic-write target outside Nusic's own folders, so another program may plant files there.
**Decision.** The temp file is opened with `wx` (a pre-planted temp path fails instead of being written through) and replaced with `renameOver`, which retries Windows' transient `EPERM`/`EBUSY` (a reader holding the file) for up to 2 s.
**Consequences.** Every existing caller gets both; their temp names are random, so `wx` never fails in practice.

## ADR-366 — One D-Bus call helper

**Context.** 5.1's tray check asked the bus one question; notifications need a second method with a larger body.
**Decision.** `busCall` in `src/main/net/dbus.ts` authenticates, says Hello, sends one call and resolves with its reply or null (timeout, refusal, no bus). `Call` takes a pre-marshalled body; `encodeCall` sets `NO_AUTO_START` unless asked (Notify may start the notification daemon). `statusNotifierHost` uses it too.
**Consequences.** A `[local]` run sent Notify to an unowned name on a real session bus and got `ServiceUnknown` back (a malformed body gets the connection dropped), so the marshalling is accepted.

## ADR-367 — Milestone 5.6 was built ahead of open earlier milestones

**Context.** CLAUDE.md rule 2; the maintainer allowed parallel milestones.
**Decision.** Built from `04acfbb`. Nothing in 5.6 needs an open milestone. "When it last connected" is left to 5.7.
**Consequences.** For the maintainer: confirm the reordering.

## ADR-370 — Settings files: by scope, visible settings only, app scope never imported

**Context.** phase-5 §5.7 asks for settings and profile export and import; the brief forbids an import from changing `app`-scope settings (integrations, tool paths, network) unless the user picks a full restore. 6.6 defines the profile format (`.nusicprofile`, ADR-430).
**Decision.** A settings file is JSON (`nusic-settings`, version 1) with values by scope: app, profile (the profile in use) and library. There is one profile format, 6.6's: the Backups page's "Export the profile in use…" and "Import a profile…" run `profile.export` and `profile.import`; a settings file is never a profile. Device settings stay with the device. Hidden settings (tool paths, consent, the portable library path, `network.allowLocalSources`, folders) and secrets are never written. Reading one back: at most 1 MiB, then JSON, then a strict zod schema, then each value only if its setting exists, isn't hidden, is in the scope the file names and passes its own schema. Import applies profile values (to the profile in use) and library values through the settings store and counts the app values it left alone, saying so in its notice.
**Consequences.** A shared settings file can't move tool paths or turn integrations or local sources on. The 5.7 `profile` kind of settings file and `backup.exportProfile` were removed before release.

## ADR-371 — The backup archive: `.nusicbackup`, what it holds and what it leaves out

**Context.** §5.7 asks for a full app-data archive. Approved dependencies have no streaming zip writer; covers can be gigabytes; secrets must never be exported.
**Decision.** A zip (the stdlib writer from 2.1) with `backup.json` (format, version, date, app and schema versions), `settings.json` (ADR-370's file with all three scopes), `library.db` (SQLite's online backup, consistent while the app runs), every profile (at most `PROFILES_MAX`) as `profiles/<n>.json` holding its name and, in the settings store's format, its visible profile settings (the one in use from memory, the others from their files), and each user theme as a `.nusictheme` pack (at most 500). Profile entries are numbered, not named, because the zip reader takes printable ASCII entry names only (a 2.1 hardening, kept) and profile names may be any text `ProfileNameSchema` allows. Not in it: music files, covers (rebuilt from the files), the tools, logs, the session (Up Next names track IDs), secrets, and hidden settings. Written 0600, at most 2 GiB, built in memory (`ponytail:` comment: stream it if libraries past a few hundred MB appear). The notice says it holds listening history. Extension constant `BACKUP_EXT`.
**Consequences.** Restored libraries show covers again after a rescan. An archive made before profiles were in it restores its profile values into Default, as before. Scrobbling and Spotify need reconnecting after a restore on a new machine. A library database near 2 GiB cannot be archived; the zip writer has no zip64.

## ADR-372 — Restoring: check everything, ask natively, swap at the next start

**Context.** A restore replaces the database, settings and themes, all of which are open while Nusic runs; the archive is untrusted input (security.md threats 2, 6, 7).
**Decision.** "Restore from a backup" extracts into `userData/restore` with an allowlist of entry names (anything else is skipped; `..` and absolute paths refused by the zip reader) and entry and size limits; checks `backup.json` and `settings.json` against their schemas; opens the database in main with `trusted_schema = OFF` and `cell_size_check = ON`, runs `quick_check`, reads `meta` and refuses a newer schema or `min_app_version`, as a portable library is opened (ADR-342); reads each theme pack as a theme import would, leaving out any it would refuse; and reads each profile entry with the 1 MiB profile cap against its schema (a `ProfileNameSchema` name, unique case aside, the store's format no newer than this build's), then rewrites it as `profiles/<name>.json` with only `checkedValues(values, 'profile')`, leaving out any that fails. Then a native dialog says what will be replaced (settings including app ones, themes, and the library with its song and playlist counts) and defaults to Cancel. Yes writes a `ready` marker and restarts. At the next start, before settings, themes and the database open, the old database (with `-wal`, `-shm`), settings, profiles folder, themes and session move to `userData/restore-previous`, and the staged ones move in. App settings come from the backup except hidden ones, which stay this computer's; `profiles.active` is hidden, so it stays, and a profile it names that the backup lacks gives way to Default at launch (6.6's `launchProfile`). An archive without profile entries writes its profile values to Default.json, leaving other profiles as they are. A staged restore without the marker is deleted. If a step fails part-way, each step already taken is undone in reverse (the old database, settings, themes and session move back) and a notice says so. Exports and restores run one at a time.
**Consequences.** Nothing changes until the user says yes, and nothing half-restored is opened. The previous data is kept until the next restore, which replaces it; nothing else removes it.

## ADR-373 — No restore while a portable library is open

**Context.** A portable library's database belongs to its drive, not to this profile (5.4).
**Decision.** `backup.restoreArchive` refuses with a message while a portable library is open, and a staged restore is applied only by a start without one.
**Consequences.** Switch back to the library on this computer to restore. Backing up a portable library works and archives its database.

## ADR-374 — Playlists out as M3U8 or JSPF, one at a time or all

**Context.** §5.7 asks for playlist export as M3U8 and JSON. JSPF is the JSON playlist format the importer already reads (ADR-193).
**Decision.** `playlist.export` takes an optional `format` (`m3u8`, the default, or `jspf`); JSPF entries carry `location` (a plain path relative to the file, as in M3U8, not percent-encoded, because that is what the importer reads), title, creator, album and duration. `playlist.exportAll` writes every playlist into a chosen folder, one file each, never over an existing file (`name 2`, `name 3`). Import stays `import.chooseFile`, which reads both and matches against the library.
**Consequences.** A JSPF export reads back into Nusic; tools that expect `location` to be a URI may not resolve names with spaces, `#` or `%`. Smart playlists are exported as their current songs.

## ADR-375 — App updates: check and notify only, at most daily

**Context.** §5.7 names electron-updater for AppImage and NSIS; it is not an approved dependency (CLAUDE.md rule 8), and the brief forbids hand-rolling a downloader or installer.
**Decision.** Release builds that aren't pacman or deb packages (on Linux, an AppImage is `APPIMAGE` and `APPDIR` set and the executable inside `APPDIR`, since children inherit the variables) ask `api.github.com/repos/<owner>/nusic/releases/latest` through the net client (purpose `update-check`, in Network Activity) a minute after start and then at most once a day, a failed attempt included, never offline, and only while `updates.check` (app scope) is on; Check now on the About page asks once regardless of the switch. `updates.check` defaults to **off**: §5.7 says "check and notify by default", but security.md §9 says a feature that sends data off the device defaults off or is disclosed in onboarding, and onboarding (7.6) isn't built. The safer reading wins, as for search (ADR-160) and lyrics (ADR-283); the setting's description says GitHub sees the IP address and version. A strict `vX.Y.Z` tag newer than this version, not a draft, gives one notice per release with a button that opens the release page (built from the tag, opened by `openExternalSafe`). A 404 means no release yet. Package installs and development and E2E builds never ask; About says "Updates come from your package manager" for packages. State is `userData/updates.json`.
**Consequences.** Users download new versions themselves. The portable `.exe` and macOS are told too, since they can't self-update anyway. For the maintainer: turn `updates.check` on by default once 7.6's onboarding discloses it, or confirm it stays off.
**Status.** Partly superseded by ADR-521–523: AppImage and NSIS installs now download the update and offer Restart to update. Onboarding now asks about `updates.check` (ADR-512). It stays off by default; turning it on by default is still the maintainer's call (STATUS decision #12).

## ADR-376 — Auto-install waits for electron-updater's approval

**Context.** The spec wants auto-install as an opt-in. security.md threat 20 (update tampering) requires electron-updater's verification over HTTPS.
**Decision.** `createUpdates` takes an optional `install(tag)` that nothing fills, and no setting offers it. Whatever fills it must: be electron-updater (or another approved updater), download only over HTTPS from GitHub Releases, verify the update's signature (Windows: the publisher's Authenticode signature; AppImage: the release's checksums and signature) before running it, run only for AppImage and NSIS installs, only when the user turned auto-install on, and never in offline mode; its traffic is a child-process exchange and must be logged in Network Activity (security.md §3).
**Consequences.** For the maintainer: approve electron-updater (and code signing, which depends on the open-source decision) to finish §5.7's auto-install.
**Status.** Superseded by ADR-521–523 (ADR-522 replaces the signature requirement until builds are signed).

## ADR-377 — Privacy and Network Activity page; Discord and integration use in it

**Context.** §5.7: each integration's state, what it sends and when it last connected, plus the live `net_log`, including tool invocations. 5.6 left Discord's local connection and "last connected" out (ADR-367).
**Decision.** A Privacy and network page (`#/privacy`) lists `INTEGRATIONS` with their state, what each sends and when each last did something (kept in `userData/privacy.json`: Discord's last frame, the last notification, the last now-playing file write); the offline switch; the local-sources switch (ADR-378); each host and purpose summed from `net_log`; and the newest 200 rows, refreshed every 2 s. Every Discord frame but pongs is a `net_log` row (host `discord-ipc`, purpose `discord`, bytes sent). yt-dlp runs were already logged (ADR-109). Rows show the host and purpose, never URLs.
**Consequences.** Discord's presence updates add rows to the 5,000-row ring; they come at most every few seconds while playing. The integrations list is `INTEGRATIONS` (5.6) only: network services such as scrobbling, Spotify, lyrics, MusicBrainz, AcoustID, SponsorBlock and update checks show up by host and purpose with their last exchange, and are switched in their own settings, not on this page. This narrows §5.7's "each integration"; a per-service row with its switch and what it sends is left for 6.6's settings UI or 7.6's onboarding. Both tables are capped at 200 rows, so neither needs virtualizing.

## ADR-378 — Diagnostics' report and recent errors; local sources get their native question

**Context.** §5.7's diagnostics asks for recent errors and a redacted "Copy debug report". ADR-327 kept `network.allowLocalSources` hidden until a native confirmation could turn it on.
**Decision.** The logger keeps the newest 50 warning and error lines, already redacted; Diagnostics shows them. "Copy debug report" (`diagnostics.copyReport`) builds the text in main from the page's facts, tool versions and managed-install health and the recent lines, runs the downloads report's `redact` over it whole, and writes it to the clipboard; the renderer never holds it. `network.setLocalSources` turns local sources on only after a native dialog that explains the risk and defaults to Cancel; turning them off asks nothing. The setting stays hidden (not in settings files or backups).
**Consequences.** Closes ADR-327's open item for local sources.

## ADR-379 — Milestone 5.7 was built ahead of open earlier milestones

**Context.** CLAUDE.md rule 2; the maintainer allowed parallel milestones.
**Decision.** Built from `8e0a441`, rebased onto `2aefa9e`. Profile export stands in for 6.6's profiles (ADR-370).
**Consequences.** For the maintainer: confirm the reordering, approve or decline electron-updater (ADR-376).

## ADR-380 — Themes override tokens; tokens.css stays Nightshift

**Context.** phase-6 §6.1 asks for tokens in every category (color, typography, shape, space, depth, motion, art), built-in themes and live switching. Nightshift, the default, must not change.
**Decision.**
- `tokens.css` keeps every token's Nightshift value, and a theme is a set of overrides. Nightshift's theme file sets nothing.
- New tokens replace literals that had the same value, so no pixel changed:
  - states: `--success`, `--warning`, `--danger`;
  - interaction: `--focus-ring`, `--selection`, `--scrollbar-thumb`;
  - depth: `--hairline`, `--sheet-edge`, `--shadow-1`…`-3`, `--art-shadow`, and two translucency levels with a blur each: `--surface-float` (menus) with `--blur-1`, `--scrim` (dialogs) with `--blur-2`;
  - type: `--font-weight-regular`/`-medium`/`-strong`, `--tracking`, `--line-height`, `--numerals`.
- Nightshift's warning and danger stay the accent, as before.
- Tracking is one multiplier (`calc(-0.01em * var(--tracking))`), not named steps: the UI uses six different letter-spacings, and a multiplier keeps each while letting Terminal turn them all off.
- Checked: screenshots of eleven views and the import sheet, before and after, compared with ImageMagick. They match except for sub-level noise (a few pixels at most 1/255 apart); the same noise shows between two runs of the base build.
**Consequences.** A theme inherits Nightshift for anything it leaves out, so a light theme must set every color. The contrast test checks built-in themes; for user themes, the 6.2 editor's checker will. Literals used once (the About title's tracking, some line heights) stay literals.

## ADR-381 — Color math and the palette generator, without a color library

**Context.** Colors are OKLCH; §6.1 asks for a palette generator, and the exit criteria ask for contrast checks. Rule 8 rules out a new dependency.
**Decision.**
- **Conversion (`src/shared/theme/color.ts`).** OKLab to linear sRGB uses Björn Ottosson's matrices. A color is brought into gamut by bisecting chroma at the same lightness and hue. Contrast uses Chromium's behavior: out-of-gamut channels are clipped, and translucent colors are blended in gamma-encoded sRGB.
- **Contrast** is WCAG 2's ratio (not APCA), because the spec's 4.5:1 and AAA are WCAG 2 terms.
- **Accepted color syntax:** `oklch()` with optional alpha, `transparent`, `var(--token)`, and `color-mix(in oklch, …)` (premultiplied, shorter hue arc, an achromatic side takes the other's hue).
- **`ensureContrast`** walks lightness away from the backgrounds in steps of 0.005 until a ratio holds. 6.3's art accent will reuse it.
- **Generator (`palette.ts`).** Seed 1 is the accent, seed 2 tints the neutrals, seed 3 is a second accent for focus and selection.
  - Ramps: 11 stops with equal OKLab lightness steps from 0.97 to 0.2.
  - Tokens: surfaces at fixed lightness per scheme. Text, accent, the ink on the accent, and the state colors are each moved by `ensureContrast` to 4.6:1. State hues lean up to 15° toward the accent.
  - **Harmonize** moves seeds 2 and 3 to the nearest of 0, ±30, ±120, ±150 or 180° from seed 1.
  - **Randomize** picks a moderately saturated accent, near-grey neutrals with a related hue, and sometimes a second accent at a harmonic angle. It takes a random source, so tests can repeat it.
- `formatOklch` rounds to three decimals and lowers chroma if rounding would leave sRGB.
**Consequences.** A fast-check property (300 runs in CI, 20,000 run once here) shows every generated set passes AA and stays in gamut. The 6.2 editor drives the generator; nothing in 6.1 shows it in the UI.

## ADR-382 — The theme file, format 1

**Context.** §6.1 asks for versioned JSON with `extends`, light and dark variants and optional assets, validated with zod. security.md §7 says themes are data, never code.
**Decision.** `ThemeFileSchema` (`src/shared/theme/theme.ts`):
- **Fields:** `format` (1), `name`, `extends`, `tokens`, and `dark` and `light`, each with its own `extends` and `tokens`. `assets` takes `background` and `grain`: a bare file name ending in png, jpg, webp or svg. `css` may only be `"custom.css"`. Every object is strict, so an unknown key (a script, an event handler) fails the whole file.
- **Tokens:** only those in `THEME_TOKENS`. The layout sizes, row heights and `--density` are left out: they belong to 6.5's layout settings, and virtualized lists read row heights only when they mount, so a live switch would leave rows stale.
- **Values:**
  - allowed characters only: letters, digits, spaces, `. , % ( ) ' " + - * / _`;
  - functions only from an allowlist (`var`, `calc`, `clamp`, `min`, `max`, `oklch`, `color-mix`, `cubic-bezier`, `steps`, `blur`);
  - `var()` only names tokens;
  - balanced parentheses and quotes, at most 400 characters, at most 200 tokens;
  - color tokens must parse as OKLCH colors (ADR-381). Hex, `rgb()` and names are refused, since the spec defines colors in OKLCH.
- **Resolving:** parent first, then the file's tokens, then the variant's. A variant's `extends` beats the file's. A theme with no variants takes its parent's; with none anywhere it is dark, like the base. Unknown IDs and loops resolve to nothing, which shows Nightshift.
- **Applying:** values reach the page through `CSSStyleDeclaration.setProperty` in a constructable stylesheet, never as CSS text. Even a value that got past the schema could not end its declaration.
**Consequences.** Assets and `css` validate but are not applied: packs and their files arrive with 6.2's import (ADR-386). A user theme cannot set a layout token; 6.5 decides how layout presets travel.

## ADR-383 — The built-in themes, and Follow System

**Context.** §6.1 names Nightshift, Paper, Terminal, Vapor, Oxide and Follow System ("light/dark automatically, with optional time-of-day switching"). architecture.md §12 lists `resources/themes/`.
**Decision.**
- **Where they live:** the built-in themes are JSON in `src/shared/theme/builtin/`, bundled with the code and parsed by the schema when the module loads. They are not in `resources/themes/`, which the sandboxed UI can't read without a new protocol route. Their names are i18n keys (`theme.<id>`).
- **The themes:**
  - **Paper:** warm paper and ink, a vermilion accent, small radii, shadows drawn from the ink.
  - **Terminal:** JetBrains Mono everywhere, ANSI green, yellow, red and cyan on near-black, square corners, 1px boxes from `--sheet-edge`, `--hairline` and `--shadow-1`, no tracking or grain, short linear motion.
  - **Vapor:** violet surfaces, a hot-pink accent, a cyan focus ring, a glowing art shadow, frosted menus (`--surface-float` at 80% over a 16px blur) and a blurred dialog backdrop.
  - **Oxide:** black surfaces, near-white text, a rust accent and heavier weights; every pair passes 7:1.
- **Follow System** is a theme file whose light variant extends Paper and whose dark variant extends Nightshift. It follows `prefers-color-scheme`.
- **Time of day** is the `appearance.timeOfDay` setting (`{ on, light: "HH:MM", dark: "HH:MM" }`, off by default; the window may cross midnight). When on, it decides the variant of any theme that has both. It is checked every minute.
**Consequences.** The light and dark pair is fixed to Paper and Nightshift until user themes exist (6.2). Any user theme with two variants also follows the system or the clock.

## ADR-384 — Which pairs the contrast check covers, and Nightshift's muted text on hover

**Context.** The exit criteria ask the checker to flag body text below 4.5:1 and Oxide to pass AAA "on all token pairs". architecture.md §11 asks built-in themes for AA text. Nightshift must not change (ADR-380).
**Decision.**
- **Pairs (`CONTRAST_PAIRS`):**
  - `--text-0` and `--text-1` on all four surfaces;
  - `--text-2` and `--accent` (used as text) on surfaces 0–2;
  - `--accent-contrast` on `--accent`;
  - `--text-0`, `--text-1`, `--text-2` and `--accent` on `--selection` over surfaces 0 and 1 (a selected row keeps its text colors; the playing row is accent-colored and usually selected too);
  - `--text-0` and `--text-2` on `--surface-float` (menus) over surfaces 0 and 1;
  - as UI marks (WCAG 1.4.11): `--focus-ring`, `--danger`, `--warning` and `--success` on surfaces 0–2.
- Surface 3 carries only slider rails, switch tracks, the focused menu item and disabled controls, so muted text there would be disabled text, which WCAG exempts.
- **Minimums:** AA is 4.5:1 for text and 3:1 for marks. AAA is 7:1 for everything, so Oxide is held to more than WCAG asks. Oxide is also checked with every text token on every surface.
- **Nightshift's muted text is raised to AA.** At L 0.62, `--text-2` was 4.28:1 on surface 2 (hovered rows, menus, chips) and 3.5–3.9:1 on a selected row (the Up Next artist line, missing tracks). architecture.md §11 asks built-in themes for AA text, which outranks keeping Nightshift's pixels (ADR-380), so `--text-2` is now L 0.685, and every built-in theme passes with no exceptions. Muted text in Nightshift is slightly brighter than in 0.4. (Orchestrator review; the agent had recorded the gaps instead.)
- The selected-row pairs moved three themes: Paper's selection went from 12% to 10% of the accent, Terminal's `--text-2` from L 0.68 to 0.72, and Oxide's selection from 30% to 16% (its accent on a selected row was 5.65:1).
**Consequences.** For the maintainer: approve the `--text-2` change (L 0.685), or keep the gaps. Every other built-in theme passes AA on every pair, and Oxide passes AAA.

## ADR-385 — Switching: a setting, a command, a menu, and no reload

**Context.** §6.1: a theme switches live and is a setting. CLAUDE.md: every action is a command. The settings UI (6.6) and the palette (5.2) don't exist yet.
**Decision.**
- **The setting:** `appearance.theme` (profile scope) holds a theme ID, default `nightshift`. It is a string, not an enum, so 6.2's user themes fit; an ID that names no theme shows Nightshift.
- **The command:** `view.setTheme` (target main) sets it, and refuses an ID that names no theme.
- **The menu:** the app menu gets a **Theme** submenu of `menuitemradio` items that dispatch the command.
- **The renderer (`src/renderer/theme/engine.ts`):**
  - It adopts one constructable stylesheet after `tokens.css` and rewrites it when the theme, the variant or the system scheme changes. The sheet holds `color-scheme` and the theme's tokens.
  - `<html>` gets `data-theme` and `data-scheme`, which THEMING.md adds to the public API.
  - React's first render waits for the settings to load (one IPC round trip), so a saved light theme never paints Nightshift first.
- **The window:** its background color stays Nightshift's. It shows only before the first paint, which happens after the theme is applied, and briefly while resizing.
- `npm run shot -- … --theme <id> [--scheme light|dark]` switches through the command. The `NUSIC_THEME` variable the script used to pass was never read.
**Consequences.** The E2E suite proves a live switch (with a marker on `window` to show there was no reload), persistence across a restart, and Follow System under emulated light and dark and under the clock. It does not prove that the first paint is themed: React's first commit lands after the settings arrive even without the wait, so a test can't tell the two apart. The wait is kept for a main process slowed by startup work.

## ADR-386 — Where 6.2, 6.3 and 6.4 plug in

**Context.** 6.1 builds the engine. The editor and packs (6.2), dynamic color (6.3) and custom CSS and safe mode (6.4) are later milestones.
**Decision.**
- **6.2:**
  - `.nusictheme` import checks the zip against security.md §7's limits and parses `theme.json` with `ThemeFileSchema`.
  - Pack assets are served as images under a theme route. The engine sets them as tokens it builds itself (for example a grain image), never from theme text.
  - User themes join `BUILTIN_THEMES` in the map that `schemesOf` and `resolveTokens` already take, and `view.setTheme` then accepts their IDs.
  - The editor uses `generatePalette`, `harmonize`, `randomSeeds` and `checkContrast`.
- **6.3:** the album-art accent is one more token layer between the theme's sheet and the user's CSS, made with `ensureContrast`.
- **6.4:**
  - A theme's `custom.css` and the user's stylesheet become two more constructable sheets, adopted after the theme's sheet in `engine.ts`. Constructable sheets ignore `@import`.
  - Safe mode adopts neither and forces `DEFAULT_THEME`.
  - The hostile-theme and broken-CSS exit criteria are tested there. In 6.1 a theme has no selectors and every security prompt is a native dialog, so no theme can reach one.
**Consequences.** Four of the phase's `[auto]` criteria belong to those milestones and stay open: pack rejection (6.2), the hostile theme and safe mode (6.4), and profile import (6.6).

## ADR-387 — Visual snapshots: baselines recorded on Linux CI, skipped until then

**Context.** The exit criterion asks for visual snapshot tests of every built-in theme on the main views, with Linux CI as the reference renderer. Agents never push, so they can't run CI. This machine renders on Wayland with a GPU and has no Xvfb; CI renders under Xvfb in software, so baselines recorded here would not match there.
**Decision.**
- `tests/e2e/themes.spec.ts` compares Songs and Albums for each of the six themes (Follow System under an emulated light scheme) at 1280×800, with `toHaveScreenshot` and `maxDiffPixelRatio: 0.002`, on Linux only.
- While no baseline exists, the test skips unless Playwright runs with `--update-snapshots`. Once any exists, a missing one fails the test.
- A new `snapshots` input on the CI workflow's manual dispatch records the baselines on Ubuntu and uploads them as the `theme-snapshots` artifact, to be committed in `tests/e2e/themes.spec.ts-snapshots/`.
- Here, recording and then comparing passed, so the views render stably. Those local baselines were deleted, not committed.
- Amended (p567 review, finding 10): the views are now Songs, Albums, an album page, Settings and Stage (30 shots). Stage is shot still: `appearance.motion` none, `visualizer.stage` none, controls kept, a song with its own cover paused at 0:00. The test waits for every cover the library plan has, so no shot races the cover job, and parks the pointer before each shot (leaving Stage's full screen can hand the window the desktop's pointer). Recorded here and compared over five runs, alone and after the other theme tests; deleted again.
**Consequences.** The criterion stays unticked until the maintainer runs the workflow with `snapshots` and commits the PNGs. After that, a theme change that moves pixels fails CI until the baselines are recorded again the same way.

## ADR-388 — Milestone 6.1 was built ahead of 2.5–5.7

**Context.** CLAUDE.md rule 2 says milestones are worked in order and features may not be pulled forward. Milestone 6.1 was built on `m2.4-postprocess`, while 2.5 through 5.7 are still open.
**Decision.** The coordinating session assigned 6.1 out of order, branched from `m2.4-postprocess`. Nothing in 6.1 depends on 2.5–5.7. The parts that would (theme packs, the settings UI, profiles, the palette) stay in their own milestones (ADR-386). Until 5.2 and 6.6 exist, the app menu's Theme submenu is the way to pick a theme.
**Consequences.** For the maintainer: confirm the reordering. Later milestones that restyle UI must use the 6.1 tokens (Stylelint already bans raw colors). They also need to extend `CONTRAST_PAIRS` when they draw text on a new background.

## ADR-390 — User themes: a folder each under userData/themes

**Context.** phase-6 §6.2 has the editor save themes and import and export `.nusictheme` packs. 6.1 left a hook for user themes in the map `schemesOf` and `resolveTokens` take (ADR-386).
**Decision.**
- **Storage:** `userData/themes/<id>/theme.json`, plus the files a pack brought. The ID is the name made ASCII and lower-case with `-` between words (`Café Noir` → `cafe-noir`). A built-in theme's ID, one in use, a folder already in `themes/` (one that failed to load, say) or a Windows device name gets `-2`, `-3`, …. The ID never changes; renaming changes only `name`.
- **Loading:** main reads every folder at startup and checks each `theme.json` with `ThemeFileSchema`; a folder that fails is skipped and logged. Leftovers of an import cut short (`.import-*`) are removed.
- **Windows:** `themes.list` (UI and mini player) and the `themes.changed` event carry every user theme. The renderer checks them again with zod and puts them after the built-in ones. React's first render waits for them, as for the settings (ADR-385), so a saved user theme paints first.
- **Saving:** a theme opened from a built-in one is saved as a new theme that `extends` it; a user theme is saved over in place. There is no "save as copy": exporting and importing a theme makes one, assets included. A saved theme may name only asset files its folder already has, so a command can't point a theme at a file it doesn't hold.
- **Deleting** asks in a native dialog (security.md §7) and moves the folder to the OS trash (`shell.trashItem`; product principles). The default theme shows if it was the one showing.
- **Failures** (a folder that can't be written, a full disk) return `THEME_WRITE`. Import, export and delete say why in a notice, since the palette and menus don't show a command's result.
**Consequences.** Themes made in the editor extend built-in ones, so an exported theme looks the same everywhere. A pack that extends a user theme's ID resolves against whatever theme has that ID on the importing machine, or shows Nightshift.

## ADR-391 — `.nusictheme` packs: checked in main, flat, nothing executable

**Context.** security.md §7 sets the pack limits (20 MB, 60 MB expanded, 200 entries, images up to 8192 px a side) and the refusals (absolute paths, `..`, symlinks, file types outside `json css png jpg webp svg`). The phase exit criterion adds invalid schemas and "any JavaScript". Rule 8 rules out a zip library.
**Decision.**
- **Reader:** the tool manager's zip reader (ADR-091) already refuses unsafe paths, symlinks, special files, encryption, zip64 and declared sizes over a limit, and stops a body that inflates past its declared size. It gains `listZip`, so names are checked before anything is written, and `writeZip` for export. Both stay in `src/main/tools/zip.ts`.
- **A pack is flat.** Every entry must be `theme.json`, `custom.css`, or an image named the way `ThemeFileSchema` names assets (`[a-z0-9][a-z0-9_-]*.(png|jpg|webp|svg)`). A folder, or any other name or type (`.js`, `.html`, a second JSON file, `.PNG`), refuses the pack.
- **Checks after extracting into a staging folder:**
  - `theme.json` parses with `ThemeFileSchema`, and every file it names is there;
  - every PNG, JPEG and WebP starts with its type's signature (so a GIF, animated or not, can't pass as `bg.png`) and has a readable header, with both sides at most 8192 px;
  - every SVG is `<svg>` text with no `script`, `foreignObject`, `iframe`, `embed`, `object`, `handler` or `listener` element under any namespace prefix, no `on…=` handler (prefixed or not), no `…script:` URL, no XHTML namespace, no character reference (`&#`), DOCTYPE or entity;
  - `custom.css` has no `@import`, `…script:`, `expression(`, `-moz-binding`, `behavior:` or backslash.

  The checks read the text, so anything that could spell a banned word another way is refused with it: character references in SVG (`jav&#x61;script:`) and CSS escapes (`@\69mport`). A pack writes those characters as themselves.

  Files the theme doesn't name are dropped.
- **Image headers are read in main.** `imageSize` moved from the tasks window to `src/shared/`. It reads fixed header fields with bounds checks and decodes no pixels, the same kind of work as the zip reader main already runs on hostile archives. security.md threat 4 is about decoding, which stays in the tasks window. SVG has no pixel size to check; Chromium rasterizes it at the size drawn.
- **Reasons** map to `error.themePack.<reason>` (`size`, `archive`, `path`, `link`, `type`, `theme`, `script`, `image`), shown as a notice.
- **Export** writes the theme's own files. A built-in theme exports as its `theme.json`, a starting point for a pack.
**Consequences.** Each limit and refusal has a hostile fixture in `src/main/themes/pack.test.ts`, and the E2E suite imports a real pack and a hostile one. A pack zipped from a folder (`mytheme/theme.json`) is refused: its files must sit at the top. `custom.css` is kept for 6.4, which loads it as a constructable stylesheet.

## ADR-392 — Theme commands

**Context.** CLAUDE.md: every user action is a command. `view.setTheme` checked its ID against the built-in themes in shared code, which can't know the user's.
**Decision.**
- `theme.edit`, `theme.undo` and `theme.redo` run in the UI. A new `when` context, `themeEditor` (focus is in the editor), gives Ctrl+Z and Ctrl+Shift+Z to `theme.undo` and `theme.redo` there, and keeps `edit.undo` from reverting a library edit (a tag edit rewrites files) while the user means a theme edit. In the editor's text fields `textInput` holds, so neither fires and the field's own undo works. The editor also has buttons.
- `theme.save` (`{ id: ThemeId | null, file: ThemeFile }`) runs in main. The dispatcher checks the file with `ThemeFileSchema` again; main saves it and shows it. The palette doesn't offer it (`REACHED_BY`: `theme.edit`).
- `theme.import`, `theme.export` and `theme.delete` run in main through native open, save and confirm dialogs. Export and delete act on the theme showing unless given an ID. Import shows the new theme, with a notice.
- `view.setTheme` takes any ID `ThemeIdSchema` allows; main refuses one that names no theme.
**Consequences.** Only the palette, key bindings, menus and the tray may run theme commands (architecture.md §5); deep links, the CLI and the LAN remote can't.

## ADR-393 — The theme editor: a draft, previewed, checked on every change

**Context.** §6.2 asks for a live preview of the whole app while editing, a contrast checker that flags as you edit, and undo history. security.md §7: themes are data, and no CSS from the user may reach the page unchecked.
**Decision.**
- **Where:** a panel in the right-panel slot, 96 px wider than Up Next, so every view stays usable beside it. Opening one of the two closes the other.
- **Preview:** while the editor is open the engine shows the draft instead of the chosen theme (`setPreview`; the draft sits in the theme map under `#draft`, which no ID can be). `data-theme` keeps the chosen theme's ID. Closing keeps the draft for the next opening on the same theme.
- **Checking:** every change makes a candidate theme file and runs `ThemeFileSchema` on it; only one that passes becomes the draft. A refused value stays in its field with the reason, and the page keeps the last good value. The engine still applies values one at a time through the CSSOM (ADR-382). Swatches draw `var(--token)`, never the typed text.
- **Variants:** edits go into the variant showing. Opening a theme gives the draft an own, empty entry for each variant it shows, so an edit to the dark variant of a two-variant theme leaves the light one alone. A theme with both has a Dark/Light switch, which also previews that variant.
- **Values:** each token has a text field, its name in mono (the public API). Colors also get lightness, chroma, hue and opacity sliders over whatever the value resolves to, written back as `oklch()`. Generate (from the draft's accent, panel hue and focus ring), Harmonize and Randomize drive the 6.1 generator for the variant's colors.
- **Contrast:** `checkContrast` (ADR-384) runs after every change over tokens.css's values merged with the draft's. The failing pairs are listed with their ratios, and their tokens' rows are marked.
- **Undo:** up to 200 steps; edits of one field within a second are one step (a slider's drag, typing). Revert returns to the theme as opened, as one more undoable step.
- **When the theme showing changes** (another one picked, a new theme saved, this one deleted), the editor starts over on it, and unsaved changes are dropped with a notice. Saving marks the draft saved before main answers: main's `settings.changed` and the command's reply don't arrive in a fixed order (seen in E2E), and the change must not find unsaved edits to drop.
**Consequences.** Layout tokens stay out of the editor (ADR-382). Assets and `custom.css` can't be added in the editor; they come with packs. The mini player shows the saved theme while the editor is open; the draft lives in the main window, and sending it to the mini player would take a new IPC event for a window that is rarely open beside the editor. It shows the draft once saved.

## ADR-394 — The token inspector reads the page's own stylesheets

**Context.** §6.2: "click any element to see which tokens style it". Outside DevTools, Chromium has no API that lists the rules matching an element.
**Decision.**
- While Inspect is on, presses outside the editor are swallowed in the capture phase. The next click, or Enter or Space on the focused element, picks an element; a dashed box follows the pointer. Escape stops.
- The tokens are those named by `var()` in every rule that matches the element, in the document's and the adopted stylesheets (`Element.matches`, media queries honored, shorthands read from `cssText`). Inherited properties (color, fonts, letter spacing, line height, scrollbar color) of rules matching its ancestors add theirs, nearest ancestor first.
- Each token is a chip; pressing one opens its row's sliders.
**Consequences.** It is an approximation: specificity between rules of one element is ignored, pseudo-elements and inline styles are skipped, and a token named only by another token (`--warning: var(--accent)`) shows under its own name.

## ADR-395 — Pack images are applied; custom.css waits for 6.4

**Context.** The theme file has had `assets.background` and `assets.grain` since 6.1, to be served "as images under a theme route" (ADR-386).
**Decision.** `nusic-media://theme/<id>/background` and `…/grain` serve the user theme's named file, through the media handler's realpath containment check. The engine builds `--theme-background` and `--theme-grain` as `url("nusic-media://theme/<id>/<slot>")` from the theme's ID, never from theme text; they are not theme tokens. `body` draws the background over `--surface-0` (`cover`), and the grain layer uses the pack's texture instead of the built-in noise. The UI's CSP already allows `nusic-media:` images.
**Consequences.** A pack's background shows on the base layer, around the raised panels. `custom.css` is stored and exported but not loaded until 6.4.

## ADR-396 — Milestone 6.2 was built ahead of order

**Context.** Rule 2 works milestones in order. 6.2 was assigned on a branch from the stack tip (Phases 0–1, 2.1–2.7, 3.1, 3.2, 4.1–4.3, 4.5, 4.6, 5.1, 5.2, 6.1) while 3.3–3.7, 4.4, 4.7–4.9 and 5.3–5.7 are open.
**Decision.** Nothing in 6.2 depends on them. It uses 5.2's palette and 6.1's engine. The settings UI and profiles (6.6) don't exist yet, so the editor is reached from the app menu (**Theme editor…**), the palette and `theme.edit`.
**Consequences.** For the maintainer: confirm the reordering, and sign off on the editor's look (`[manual]`).

## ADR-400 — Cover palettes come from the tasks window, from the 64 px thumbnail

**Context.** §6.3: "the tasks window extracts a palette (k-means in OKLab on a downsampled image)". Images are never decoded in main or the UI (security.md threat 4, ADR-057).
**Decision.** Main reads the cover's `<hash>.64.webp` thumbnail (made in 1.2) and sends its bytes to the tasks window as `covers.swatches`. The page decodes it with `createImageBitmap`, draws it at most 64 px a side and runs k-means (k = 8, 10 rounds, seeded with the mean and then the pixel farthest from every center so far, so a small vivid patch gets its own cluster and the result is repeatable) in OKLab over its opaque pixels. It answers on `swatches.done` (tasks only) with at most 8 clusters as OKLCH plus their share of the image, every number bounded by zod in main. The request shares the tasks window's in-flight map, 30 s timeout and crash path with `art.square` (an answer counts only for the event it was asked on). Main keeps one promise per cover (256 at most); a cover with no thumbnail yet, or a window that didn't start, is asked again later, and a failure is remembered as no palette. The UI and mini player ask with `covers.palette { hash }`.
**Consequences.** A palette costs one 64 px decode per album per session. Covers whose thumbnails are not made yet get the theme's accent until they are: the page asks again after 30 s, on its next re-apply (at most a minute).

## ADR-401 — The art layer never makes a theme less readable

**Context.** §6.3 says to pick "the most vibrant color that passes contrast against the current surfaces, adjusting lightness when needed". The maintainer added: colors from album art must still meet AA, tested with fast-check over random palettes.
**Decision.** `artLayer` (`src/shared/theme/art.ts`) works on the full token set (tokens.css merged with the theme's). Candidates are clusters with at least 4 % of the cover and OKLCH chroma 0.04 or more; the one that ends up most chromatic wins. Its lightness starts where it reads against surfaces 0–2 (`ensureContrast`) and walks away from them in 0.02 steps until `checkContrast` finds no failing pair the theme doesn't already have, at AAA for a theme that passes AAA (Oxide) and AA otherwise. The text on it is dark or light ink, whichever reads better, pushed to the same ratio. When a selected row's muted text would fail, `--selection` mixes in 12 % or 8 % of the accent, then keeps the theme's own. For **Accent and surfaces**, surfaces 0–3 take the largest colorful cluster's hue at chroma 0.035 (0.018 on light themes, where a tint shows more), each at the lightness that keeps its WCAG luminance, so opaque text on them keeps its ratio; a weaker tint is tried, then none. A pair the theme already fails is excused only while the layer leaves both its colors alone. Whatever can't pass is left to the theme. fast-check runs 400 random (variant, palette, strength) cases over the built-in themes in CI, and 200 over a theme whose accent already fails a pair (20,000 once, locally); the layer's values also pass `ThemeFileSchema` and stay in sRGB.
**Consequences.** Some covers give a paler or darker accent than their color, and a grey cover gives none. The theme's recorded gaps (ADR-384) stay as they are, neither fixed nor made worse.

## ADR-402 — Album-art color is kept per theme and is off by default

**Context.** §6.3: "Per-theme strength: off, accent only, accent plus tinted surfaces." The spec is silent on the default.
**Decision.** `appearance.artColor` (profile scope) maps a theme ID to `off`, `accent` or `surfaces`; a theme with no entry is off. It is set from the app menu (**Album-art color**, which shows the theme showing's strength), the palette or `view.setArtColor`, which sets it for the theme showing. Off is the safer reading: the built-in themes, their snapshots (ADR-387) and the maintainer's sign-off stay as designed until a user turns it on.
**Consequences.** For the maintainer: confirm off by default, or name the themes it should be on for. The settings UI (6.6) will list it with the other appearance settings.

## ADR-403 — Dynamic color is a second sheet; the editor previews without it

**Context.** Album-art color and the desktop palette both change token values over the chosen theme, and the theme editor (ADR-393) previews a draft.
**Decision.** The engine adopts a second constructable sheet after the theme's. Its one `:root` rule holds the desktop palette's layer, then the art layer made over it, set one property at a time through the CSSOM (ADR-382). Both are computed in the page from validated data (swatches, flattened colors, settings), memoized on their inputs. While the editor previews a draft neither layer shows, so the editor shows exactly the theme being edited and its contrast check matches the page. A desktop palette that maps a background brings its own scheme (dark when the background's OKLCH lightness is under 0.6), shown in `data-scheme` and `color-scheme`. While the next cover's palette is on its way, the last one stays, so tracks of different albums don't flash the theme's accent between them. The mini player runs the same engine and shows the same layers.
**Consequences.** `data-scheme` now means the scheme showing, which can differ from the theme's variant while a desktop palette is synced (documented in THEMING.md).

## ADR-404 — Desktop palette sync: one chosen file, watched, mapped by key

**Context.** §6.3: watch a palette file (pywal, matugen, or any JSON/TOML through a mapping screen) and apply it live; "reading a user-chosen file is the only access involved". The `[local]` exit criterion asks for a change to apply in under a second. No TOML parser is in the approved stack.
**Decision.**
- **Choosing.** `theme.chooseDesktopPalette` opens main's file dialog (JSON and TOML). The path is a hidden `app` setting (`appearance.desktopPaletteFile`), so no renderer sees it; the UI gets the file's name, its colors and a problem code (`desktopPalette.changed`, `desktopPalette.get`). `theme.stopDesktopPalette` forgets it.
- **Watching.** chokidar (already approved) watches the one file, waits 40 ms for a write to settle, and re-reads it; renames over it (how pywal and editors write) count. Measured in E2E: about 90 ms from write to restyle.
- **Reading.** Only a regular file is opened, and at most 256 KB + 1 byte is read through that one handle; a larger file is refused. JSON, or TOML by extension through a small parser (tables, dotted and quoted keys, strings, inline tables, comments; arrays of tables are skipped; keys are set with `defineProperty`, so `__proto__` is just a key). Every string that parses as a color (hex or `oklch()`) becomes an entry keyed by its dotted path; at most 512, 8 levels deep. A file that can't be read or parsed keeps the last colors and reports `unreadable`, `format` or `size`, shown in the dialog and as a notice when chosen.
- **Mapping.** `appearance.desktopPaletteMap` names the keys for background, text and accent; any may be unmapped. Choosing a file keeps each role whose key the file has and guesses the others from the keys pywal, matugen v2 and v3, Alacritty and base16 use. The **Desktop palette…** dialog changes it.
- **Applying.** The palette generator (6.1) is seeded with the mapped accent and anchored to the mapped background (surface-0's lightness, clamped to the scheme's range; its hue and some chroma) and text, so the result passes AA whatever the file holds (fast-check over all built-in variants); a role left unmapped is anchored to the theme's color (text only while the scheme stays the theme's). The generator aims at AA, so over Oxide a synced palette is held to AA, not AAA. A palette whose scheme differs from the theme's also takes that scheme's lines, shadows and scrim (tokens.css's for dark, Paper's for light): a light theme draws them in its text color, which a dark palette makes light.
**Consequences.** The file's exact colors are a starting point: the generator adjusts them for contrast. Formats with other key names need the dialog once. The TOML parser is a subset; a palette that uses arrays of tables or multi-line strings for its colors isn't read.

## ADR-405 — Art colors transition through registered custom properties

**Context.** §6.3: "about 600 ms transition between tracks". Custom properties don't interpolate unless registered, and the maintainer asked that color transitions respect reduced motion.
**Decision.** While album-art color is on for the theme showing, the layer sheet also holds `@property` rules registering `--accent`, `--accent-contrast`, `--selection` and `--surface-0` to `--surface-3` as `<color>`, and a `:root` transition on them over the new `--dur-art` token (600 ms, a theme token) with `--ease-out`. Values change in place, so the registered colors animate from the last track's. Reduced motion uses the existing global rule that cuts every transition to 0.01 ms. The rules are only there while art color is on: a registered token computes to a resolved color, which tokens that other tokens mix (`color-mix(…, var(--accent) …)`) don't need when nothing animates.
**Consequences.** While art color is on, `getComputedStyle` reports those tokens as resolved colors rather than as written. Themes can slow or stop the transition with `--dur-art`.

## ADR-406 — Milestone 6.3 was built ahead of order

**Context.** Rule 2 works milestones in order. 6.3 was assigned on a branch from `bc1872b` while earlier milestones in Phases 3–5 are still open.
**Decision.** Nothing in 6.3 depends on them: it uses 1.2's thumbnails, the tasks window, 6.1's engine and generator, and 6.2's preview. The settings UI (6.6) doesn't exist yet, so both features are reached from the app menu, the palette and their commands.
**Consequences.** For the maintainer: confirm the reordering, and sign off on how album-art color and a synced palette look (`[manual]` with the themes).

## ADR-410 — The custom stylesheet: one chosen file, checked as text, sent as text

**Context.** §6.4 and security.md §7: a user stylesheet with live reload, adopted as a constructable stylesheet, no `@import`, no remote `url()`, the CSP unchanged, a size cap, and its path never in a renderer. 6.2 kept a pack's `custom.css` but didn't load it.
**Decision.**
- **Choosing.** `theme.chooseCustomCss` opens main's file dialog (`.css`). The path is a hidden `app` setting (`appearance.customCssFile`); `theme.stopCustomCss` forgets it. Windows get the file's name, its text and a problem code (`customCss.get`, `customCss.changed`).
- **Watching.** The desktop palette's watcher (ADR-404) moved to `themes/watched.ts` and serves both: chokidar, 40 ms settle, renames count. One regular-file handle, at most 256 KB + 1 byte read.
- **Checking** (`cssProblem`, shared): refused when over 256 KB (characters or UTF-8 bytes); any backslash (an escape can spell `@import` or `url(` past a text check); `@import`; `javascript:`, `expression(`, `-moz-binding`, `behavior:`; `image(`, `image-set(`, `src(` (they take bare URL strings); any `url(` that doesn't start with `nusic-media:` or `data:`. The raw text is checked, comments included, since stripping comments first would let a string holding `/*` hide a `url()`. Main checks on read; each window checks again at the IPC boundary (`CssTextSchema`). A refused or unreadable file keeps the last good text, with a notice.
- **Theme packs.** A pack's `custom.css` gets the same check at import and again when loaded, which also refuses remote `url()` (6.2 allowed it, relying on the CSP). It loads while its theme shows.
- **Defense in depth.** The CSP is untouched (`img-src 'self' nusic-media: data: blob:`, `font-src 'self'`), and `replaceSync` ignores `@import` anyway.
**Consequences.** Stylesheets that rely on escapes (`content: "\201C"`) must write the character itself. A pack imported under 6.2 with a remote `url()` loads without its CSS. Fonts can't come from a stylesheet; installed ones are named in `font-family`.

## ADR-411 — Four adopted sheets, user last

**Context.** The engine already adopts the theme's token sheet and the dynamic-color sheet (ADR-403).
**Decision.** Two more sheets follow them: the showing theme's `custom.css` (the draft's base while the editor previews), then the user stylesheet, so a user rule wins at equal specificity. Each changes with `replaceSync` only when its text changes. The UI and the mini player both run it, and both wait for the user stylesheet before their first render, as they wait for themes, so nothing flashes unstyled.
**Consequences.** A stylesheet can override anything in the page, including a theme's own CSS. That is why no prompt may live in the page (ADR-415).

## ADR-412 — Safe mode reads integrations and appearance as defaults; writes are kept

**Context.** §6.4 and security.md §7: safe mode loads the default theme, no custom CSS, no theme CSS; the brief adds integrations off and a clear way out. The spec doesn't list the integrations.
**Decision.** `SettingDef.offInSafeMode` marks the settings that read as their default in safe mode: `appearance.theme`, `appearance.artColor`, `appearance.desktopPaletteFile`, `appearance.customCssFile`, `tags.autoTag`, `lyrics.online`, `downloads.musicbrainz`, `downloads.sponsorblock`, `import.clipboard`, `import.search`, and the three global shortcuts. The store still saves a write and emits the value in effect. Theme CSS isn't sent to windows. `theme.chooseCustomCss` is refused in safe mode (`SAFE_MODE`); `theme.stopCustomCss` works, so a broken stylesheet can be dropped from safe mode. A bar (`data-ui="safe-mode"`) at the top of the content says so; **Restart normally** (`app.leaveSafeMode`) relaunches with the same arguments minus `--safe-mode`. User-started work (downloads, imports) still runs: the user asked for it.
Commands that read a setting to change it use the stored value (`SettingsStore.stored`), so a change made in safe mode doesn't drop what safe mode hides; `theme.chooseDesktopPalette` is refused like `theme.chooseCustomCss`. In safe mode the stylesheet's name is still sent (no text), so the menu offers **Stop using …**. A unit test holds every flagged setting's default to off or empty.
**Consequences.** For the maintainer: confirm the list. Integrations added later (5.6, 4.9 scrobbling) should set `offInSafeMode` with an off default.

## ADR-413 — "Repeated crashes" is three unfinished launches in a row

**Context.** §6.4: safe mode is "offered after repeated crashes". A crash before main can report it leaves no trace but the next launch.
**Decision.** `launches.json` in the data folder holds `{ "unfinished": n }`. A launch adds one before anything else; it is reset to 0 once the UI has been ready for 10 s or at a clean quit, unless a fatal error was logged. At 3, a native warning offers **Start in safe mode** (the default) or **Start normally**. A file that isn't ours counts as 0. E2E answers through `NUSIC_TEST_SAFE_OFFER`, read only outside release builds. `--smoke-test` isn't counted: it exits as soon as it is up. A restart (into safe mode or out) runs what started this install (the AppImage or portable .exe, as autostart does) with the same arguments, minus any deep link.
**Consequences.** A crash more than 10 s after start doesn't count: safe mode targets what breaks startup. Killing the app three times while it starts also triggers the offer, which is harmless.

## ADR-414 — Shift at startup is a question, and on Linux it is pressed, not held

**Context.** §6.4: "holding Shift at startup". Electron has no API to read modifier state. Chromium reports keys only once a window has focus: a key held before then isn't reported (Wayland gives the client pressed keys on focus but Chromium doesn't turn them into events), and Linux doesn't repeat modifiers, so a held Shift sends nothing. Windows repeats a held Shift, so its key-down events arrive once the window has focus.
**Decision.** From the main window's creation until 3 s after its first load, a Shift key-down on its own (no Ctrl, Alt or Meta, so not a shortcut) asks natively "Restart in safe mode?" with Cancel as the default; yes relaunches with `--safe-mode`. On Linux the user presses Shift as the window appears. `--safe-mode` and the crash offer cover every platform.
**Consequences.** Holding Shift from launch is unverified on Windows and macOS (`[manual]`). A user who presses Shift in the first seconds for another reason gets a question they can cancel.

## ADR-415 — Every security prompt is native

**Context.** security.md §7 allows native `dialog.showMessageBox` or a closed shadow root with `all: initial`. A shadow root isolates its contents from the page's selectors, but its host is in the document: an ancestor's `display: none`, `opacity`, `filter`, `transform` or `clip-path`, or an overlay above it, still applies, and the user stylesheet may style any element.
**Decision.** Only native dialogs. Inventory at 6.4, all already native: tool download consent; the one-time download notice; looking up and downloading a link from outside the app; an unknown site ("Other (experimental)"); files dropped on the window; tag writes to watched folders; deleting a playlist or a theme; the safe-mode offer and Shift question. Added since: removing several songs from the library, and moving song files to the trash (4.9, ADR-201). Not present: cookies (not offered, ADR-147), local sources (a hidden setting with no UI, ADR-327) and remote pairing (5.5 isn't built); each must be native when it lands. The hostile theme and stylesheet fixture (`tests/fixtures/hostile.ts`: hidden dialogs, transparent and recolored text and tokens, `display: none`, a full-window overlay with reassuring text, fake `::before` content) is live in `tests/e2e/custom-css.spec.ts` while every prompt is triggered; each is asked natively with its own words and a Cancel button that Escape answers; all but the tool download (asked for by name, 2.1) default to Cancel. The crash offer is native but is answered by `NUSIC_TEST_SAFE_OFFER` in E2E, since it comes before a test can stub dialogs.
**Consequences.** In-page confirmations (the tag preview, the import sheet) are previews, not consent; the native question follows them.
**Inventory since (ADR-545, ADR-546).** Native: turning on local sources (`network.setLocalSources`), restoring a backup, turning on the LAN remote, and a portable library's stale lock (at startup, before any window). In the page but unthemed while they show (ADR-545): the remote pairing code, which a native dialog can't show, and onboarding's privacy step. The hostile-theme test covers all of them.

## ADR-416 — The selectors table is tested in both directions

**Context.** §6.4: `data-ui` and `data-state` are a public API. About 60 selectors from phases 2–4 weren't documented.
**Decision.** `src/renderer/theme/selectors.test.ts` reads the first column of THEMING.md's Selectors table and the UI and mini player sources (`data-ui="…"`, `ui="…"` forwarded by controls and views, tile `kind="…-tile"`, `dataset.ui = '…'`, and `` ui={`prefix-${…}`} `` as `prefix-*`). It fails when the UI sets an undocumented name or a documented name disappears. The missing ones are documented.
**Consequences.** A static check: a name built another way isn't seen, and `data-state` values aren't checked. Renames still need a changelog entry.

## ADR-417 — Milestone 6.4 was built ahead of order

**Context.** Rule 2. 6.4 was assigned on a branch from `76884bd` while earlier milestones are open.
**Decision.** It uses 6.1–6.3 and existing commands and prompts only. The settings UI (6.6) doesn't exist, so the stylesheet is reached from the app menu, the palette and its commands.
**Consequences.** For the maintainer: confirm the reordering. Remote pairing (5.5) and integrations (5.6) must follow ADR-412 and ADR-415 when built.

## ADR-420 — Safe mode shows the default layout too

**Context.** The 6.5 brief: safe mode must reset layout to defaults, or say why not. ADR-412 flagged appearance and integrations; a broken layout (a hidden sidebar, a 200% scale, no title bar on a desktop that needs one) can lock a user out as well as a broken stylesheet.
**Decision.** The settings of the layout and window categories (title bar, backdrop, scale, sidebar, panels, bar, density, list and grid options) and the 6.5 type, icon and motion settings are `offInSafeMode`, including `window.titlebar`, which ADR-412 left alone: safe mode makes the window with the custom title bar, solid backdrop and 100% scale. Not flagged: what a view edits in place (`layout.trackColumns` with the sort, `layout.albumArtSize`, `layout.showRemainingTime`), since sorting or resizing must still work in safe mode and can't lock anyone out, and the pins (`layout.pinnedPlaylists`, library scope), which only add links. As in ADR-412, writes are kept and the saved layout returns on a normal restart; a layout control used in safe mode changes the saved layout, not the one showing. The store test exempts these settings by name from "off or empty" and asserts each is flagged. In safe mode the panel's place isn't remembered, so a session there doesn't overwrite other views' places.
**Consequences.** For the maintainer: confirm the title bar is included. A layout setting added later must be flagged, or the test fails.

## ADR-421 — Panels: right, under or floating, remembered per view

**Context.** §6.5: panels (queue, lyrics, info) right, bottom or floating, resizable, remembered per view. The right-panel slot (`useUi.panel`) is shared by Up Next, lyrics and the theme editor.
**Decision.** `layout.panels` maps a view key (the route's first segment: `songs`, `albums`, `playlist`, …; at most 64) to `{panel, position, width, height}`. Opening, closing, moving or resizing a panel saves the current view's entry; entering a view with an entry restores it, and a view without one keeps what was showing. Positions: `right` (a column), `bottom` (a row under the content, spanning content and panel columns) and `floating` (over the content's bottom-right corner, `shadow-2`). The edge toward the content is a `role="separator"` (`data-ui="panel-resizer"`): drag, or arrows ±16 px and Home/End, within 240–720 px wide and 160–640 px high. **Panel position** (`view.setPanelPosition`) is in the panel's header and the palette; with no panel open it opens Up Next. The theme editor always docks right and isn't remembered. There is no "info" panel: nothing in the app owns track info yet; it slots in as a third `PANEL_KINDS` entry.
**Consequences.** Remembering is per route kind, not per playlist. A narrow window with a wide right panel squeezes the content; the floating place is the escape.

## ADR-422 — Album-grouped Songs and row art come from main

**Context.** §6.5: track list row density, zebra striping, per-row art and an album-grouped mode. The list is virtualized (ADR-010) and Songs must stay within its 50k budget.
**Decision.** `layout.groupByAlbum` applies to Songs sorted by artist, album, track or year (`ALBUM_SORTS`), where an album's tracks are contiguous. `library.list` then returns `starts` (the indexes where an album begins) from the same covering scan, plucking one number per track, `album_id × 2³² + id`, because a two-column or `lag()` read was 1.5–3× slower (budget test: ≤ 16 ms at 50k for every grouped sort). The heading band (`data-ui="track-group"`) is `aria-hidden`: the row's album cell already says it, and the grid's row count and indexes are unchanged. Row art is `coalesce(track cover, album cover)` over ready covers, joined in the row query. Density scales the row, group and tile heights through `--density`; the virtualizer reads row heights once, so the app remounts on a density change.
**Consequences.** The packing holds while album ids < 2²¹ and track ids < 2³² (marked `ponytail:`). Grouping by title or date-added order isn't offered: albums aren't contiguous there.

## ADR-423 — Bar presets, bar position and the sidebar are CSS over root attributes

**Context.** §6.5: now-playing presets (classic, centered, minimal, art-forward), top or bottom; a sidebar whose items reorder, hide, pin playlists and collapse to icons.
**Decision.** The app root carries `data-bar-preset`, `data-bar-position`, `data-sidebar` and `data-panel-position`; each preset and place is a CSS rule set (grid areas, bar height, art size, which controls show). Minimal hides shuffle, repeat, speed, A-B, sleep and love; the commands stay in the palette and keys. A top bar sits right of the sidebar, under the title bar. Sidebar order is `layout.sidebarItems`, a list of `{id, hidden}` that unknown or missing ids can't break (missing links come back at the end). Hide, move and customize are in each link's context menu; Alt+↑/↓ moves the focused link (`list.moveUp/Down`, as for queues); Settings has a checkbox and up/down buttons per link. Pins are at most 20 (pinning drops the pins of deleted playlists first, and refuses an unknown one), under the links, and stay when collapsed; the collapsed search field opens over the content on focus. All of these are commands (`view.toggleSidebar`, `view.toggleSidebarItem`, `view.moveSidebarItem`, `playlist.pin`, `playlist.unpin`, `view.setBarPreset`, `view.setBarPosition`, `view.setDensity`).
**Consequences.** Themes can restyle each preset through the same attributes (THEMING.md). Drag-reordering the sidebar isn't built; the keyboard and the menu cover it.

## ADR-424 — Fonts: a typed name is data; the scale is zoom

**Context.** §6.5: bundled pairings or any installed font, `queryLocalFonts()` behind the UI's `local-fonts` check (ADR-011) with a free-text fallback; base size, UI scale, tabular numerals. A font name from the user must never reach CSS unescaped.
**Decision.** `appearance.fontPairing` picks a stack (theme's, bundled, sans, serif, mono, system); `appearance.fontUi` and `appearance.fontDisplay` put one family before it. A family must match `FontNameSchema` (≤ 100 letters, marks, digits, spaces and `._'&+-`), checked in the settings registry (main refuses anything else) and again before use; the engine writes it as a CSS string (`"…"`, with `\` and `"` escaped) into a custom property through CSSOM `setProperty`, so a name can't end the declaration (fast-check test). The field suggests installed families from `queryLocalFonts()` (cached once, filtered by the same schema; empty on refusal) and takes any typed name. `appearance.fontSize` (11–20 px) scales every `--font-size-*` token; `appearance.tabularNumerals` off sets `--numerals: normal`; on, the theme's `--numerals` stands. `window.uiScale` (75–200 %) is Chromium zoom on the UI window; zoom applies to every window of the origin, so the mini player's content size is scaled with it.
**Consequences.** No permission is widened. A family the system lacks falls through to the stack. Zoom also scales the mini player, which the setting's description says.

## ADR-425 — Window chrome: chosen at launch, shown honestly

**Context.** §6.5: custom, native or no title bar; Windows 11 Mica/Acrylic (`backgroundMaterial`), macOS vibrancy, Linux transparency where the compositor supports it, else in-app blur. A change that needs a re-create must say so.
**Decision.** `window.titlebar` (custom, native, none) and `window.backdrop` (solid, artBlur, mica, acrylic, vibrancy, transparent) are app scope. Main works out what this system draws (`backdropsHere`): Mica and Acrylic on Windows build ≥ 22621, vibrancy on macOS, a transparent window on Linux under Wayland (not with `--ozone-platform=x11`); X11 isn't offered transparency because Electron can't tell whether a compositor runs. Anything else falls back to the blurred album art. The window gets only `frame`, `backgroundColor`, `backgroundMaterial`, `vibrancy`/`visualEffectState` and `transparent` from these (`windowChrome`); `webPreferences` stay `hardenedPreferences`. Frame and system materials are fixed at creation, so a change shows **This shows after Nusic restarts** with **Restart now** (`app.restart`, the same relaunch as leaving safe mode, keeping `--safe-mode` if set); the in-page backdrops (solid, artBlur) switch at once. `app.info` reports the chrome the window was made with, so the page never claims a state it isn't in. Under a system material the page base becomes translucent while raised surfaces stay opaque.
**Consequences.** Unverified here: Mica/Acrylic on Windows 11, vibrancy on macOS and translucency on a compositor without blur (a [manual] look check). Re-creating the window live was rejected: it reloads the renderer and loses its state.

## ADR-426 — Motion and icon weight

**Context.** §6.5: motion full, reduced or none, defaulting to the OS; Phosphor weight thin to duotone.
**Decision.** `appearance.motion` is `auto` (follows `prefers-reduced-motion`), `full`, `reduced` or `none`; the engine sets `html[data-motion]` to the value in effect, and CSS replaces the old media query with it: reduced keeps quick color and opacity fades (`transition-property` is limited to them) and drops movement, loops and smooth scrolling; none stops every transition and animation. `appearance.iconWeight` sets Phosphor's `IconContext` for the UI and the mini player.
**Consequences.** Code that animates from script must read `motion()` (lyrics scrolling does).

## ADR-427 — Milestone 6.5 was built ahead of order

**Context.** Rule 2. 6.5 was assigned on a branch from `f3d6b2b` while earlier milestones are open; the maintainer allowed parallel milestones.
**Decision.** It builds on 6.1–6.4 and the settings registry; layout state is settings, with no migration. The generated settings page gains a Window category and editors for the sidebar links and fonts; 6.6 may restyle them.
**Consequences.** For the maintainer: confirm the reordering.

## ADR-430 — Profiles: one exchange format in `src/shared`, holding profile settings only

**Context.** §6.6: profiles bundle every `profile`-scope setting; importing a profile (or a theme) never changes `app`-scope settings. Profile files are data, checked and size-capped like theme packs. Milestone 5.7 (backups) may export "the profile-scope settings" and should use the same format.
**Decision.**
- **Stored:** each profile is `userData/profiles/<name>.json` in the settings store's own format (`{ schemaVersion, values }`), as architecture.md §6 had it; `Default.json` is the one every install had, so nothing migrates.
- **Exchanged:** a `.nusicprofile` (`PROFILE_EXT`) is JSON checked by `ProfileFileSchema` (`src/shared/profile.ts`): `{ kind: "nusic-profile", format: 1, name, settings }`. A file over 1 MiB (`PROFILE_FILE_MAX`) is refused before it is parsed, and it is read through one handle, never past the cap (`readCapped`). Another `kind` or `format`, a name that isn't a profile name, or `settings` that isn't an object refuses the file.
- **What a profile may hold** is `profileSettings()` (`src/shared/settings.ts`): the entries that name a `profile`-scope setting and pass that setting's schema. Every other entry (app, library and device settings, hidden ones, unknown IDs, values that fail) is dropped, so a file can't change them. No `profile`-scope setting is `hidden` (main-only), and a test holds that.
- **What an imported file may set** is `importedProfileSettings()`, narrower still, since the file may come from someone else:
  - **Key bindings** keep arguments only for commands that run in the UI or the engine (seek by 30 s, open a view, open the import sheet, which only shows a link). A binding to a main command keeps only an argument-less one, and a binding to an unknown command goes. Otherwise a file could bind Space to `downloads.start` with its own link, or to `tools.clearPath`, and one key press would fetch or change an app-scope setting with no question asked. An argument-less binding does what the palette entry does when the user picks it.
  - **Hearing protections** (`hearing.*`, security.md §8) stay at their defaults, so a file can't lift the volume cap on a new device or the listening reminder.
- **Import doesn't switch.** The new profile is listed and a notice says so; the user picks it. Which profile is in use is an app-scope setting (`profiles.active`), so an import changes no app-scope setting at all.
- **For 5.7:** backups should write profile settings as `ProfileFile` and read them back through `ProfileFileSchema` and `profileSettings()` (their own backups) or `importedProfileSettings()` (a file from elsewhere), not a format of their own.
**Consequences.** A file from a newer format is refused rather than half-read. A value a newer Nusic widened is dropped back to its default instead of refusing the whole profile. Someone's own exported key bindings with arguments to main commands don't survive an import, nor do their hearing settings. Exporting a profile that isn't in use reads its file through the store, which moves an unreadable one aside (inside userData) and exports empty settings.

## ADR-431 — Profile names, switching and the commands

**Context.** §6.6: profiles are named ("Work", "Party", "Night") and switchable from the palette or the tray. A name becomes a file name, on every OS.
**Decision.**
- **Names:** `ProfileNameSchema`: 1–40 characters, well-formed (no lone surrogate), that the path sanitizer (naming.md §2) leaves as they are, so no separator, device name, leading dot or trailing space; unique ignoring case (Windows and macOS file names do). An import whose name is taken gets ` 2`, ` 3`, …, shortened by whole code points to fit. `Default` always exists, shows translated, and can't be deleted. At most 100 profiles are listed.
- **In use:** `profiles.active`, a hidden `app` setting; at launch the saved one if its file is there, else Default. Switching rebinds the store's `profile` scope to that file, and every profile setting is announced as for a library or device rebind, so windows, the engine and the player follow at once.
- **Commands** (main unless noted): `profile.switch {name}`; `profile.new` (UI) asks a name, then `profile.create {name}` saves the profile in use under it and switches to it; `profile.delete {name?}` asks natively (ADR-415), switches to Default first if needed, moves the file to the OS trash and drops its schedule entries; `profile.import` and `profile.export {name?}` use main's own dialogs; import adds the profile with a notice and leaves the one in use (ADR-430). Deep links, the CLI and the remote can't run them (architecture.md §5).
- **Where:** the Settings page's profile bar, a palette entry per profile, and a Profile submenu in the tray once there are two or more. Windows learn the list through `profiles.get` and `profiles.changed` (UI only).
**Consequences.** No rename: delete and save as new cover it. A file put in `profiles/` by hand shows up as a profile at the next list; one whose name isn't valid is ignored.

## ADR-432 — The schedule: times of day, on this machine

**Context.** §6.6: "with an optional schedule"; the spec says nothing more.
**Decision.** `profiles.schedule` (app scope, at most 24 entries) is a list of `{ at: "HH:MM", profile }`. The entry in effect is the latest at or before now, else yesterday's last. Main checks every 30 s and switches only when the entry in effect changes, so a switch by hand holds until the next time; it also applies at launch and when the schedule is edited. A profile that no longer exists is skipped. A scheduled switch shows a notice. It is app scope because a profile that switched profiles would fight the schedule, and a profile import must not bring one.
**Consequences.** No weekdays; each time applies every day. A launch inside a scheduled span switches to that span's profile even if another was chosen by hand before quitting.

## ADR-433 — EQ isn't in a profile; balance and mono are

**Context.** §6.6 lists "EQ" among what a profile bundles. ADR-240 made the EQ preset per device, as the safer reading (an EQ made for headphones harms speakers).
**Decision.** ADR-240 stands: profiles carry `output.balance` and `output.mono`, the playback, layout, appearance and keyboard settings, and nothing of `device` scope. Switching a profile never changes the EQ.
**Consequences.** For the maintainer: confirm, or a profile-scope EQ override would be needed.

## ADR-434 — The Settings page: search, changed from default, and import and export as profiles

**Context.** §6.6 and ADR-327: the page is generated from `defineSetting`; it adds search, "changed from default" with a reset on every setting, and import and export. 6.5 and 5.6 added rows of their own there.
**Decision.**
- The page keeps its route and its generated rows, custom rows included. Above them: the profile bar (`data-ui="profiles"`) and a search field (`settings-search`, sticky). The search keeps settings whose label, description or category contains every word typed, case and accents aside (the palette's `contains`); empty categories hide, and `settings-empty` says when nothing matches. A jump from the palette clears the search.
- **Changed from default** compares the value in effect with the default as JSON; a changed setting shows `setting-changed` with **Reset**, which calls `settings.reset`. In safe mode, a setting that safe mode resets shows as unchanged.
- **Import and export** are the profile's: settings that aren't in a profile aren't exported. `app` settings hold this machine's paths, integrations and network options; `library` settings travel with the library; `device` settings belong to the device. Backups (5.7) cover the rest.
- **The schedule** has its own row editor (a time field, a profile, a remove button).
**Consequences.** Searching matches words, not scattered letters. A value equal to its default but saved shows as unchanged.

## ADR-435 — Safe mode with profiles; a rebind waits for writes

**Context.** Safe mode (6.4, ADR-412, ADR-420) reads some settings as their defaults and keeps what is saved. Profiles switch the stored values under it. `SettingsStore.rebind` swapped the backend outside the write queue, so a write begun before a switch could be saved into the new profile.
**Decision.** Safe mode reads flagged settings as their defaults whichever profile is in use; switching profiles in safe mode works and still shows the defaults. Creating or exporting a profile copies what is saved (`SettingsStore.snapshot`), never the defaults showing, so no saved profile changes. `rebind` now runs in the store's write queue.
**Consequences.** Unit and E2E tests switch profiles in safe mode and compare every profile file before and after.

## ADR-436 — Milestone 6.6 was built ahead of order

**Context.** Rule 2. 6.6 was assigned on a branch from `8e0a441` (rebased onto `2aefa9e`, which adds 7.1) while earlier milestones are open; the maintainer allowed parallel milestones.
**Decision.** It builds on 6.1–6.5 and the settings registry, with no migration and no new dependency.
**Consequences.** For the maintainer: confirm the reordering.

## ADR-440 — Stage view is an overlay in the main window, the rest of the app inert beneath it (7.1)

**Context.** Phase-7 §7.1: "A full-window now-playing view (F11 or double-click the art)". keybindings.md binds F11 and defines a `stage` context. A route would unmount the view the user came from; a second window would need its own preload and theme engine (the mini player's).
**Decision.**
- Stage is a component of the UI window (`src/renderer/app/Stage.tsx`), drawn over the app grid while `useUi().stage` is set (z-index 5: over the app, under notices, dialogs and the palette, so Ctrl+K works in it). The shell's grid areas sit in one `display: contents` wrapper that is `inert` meanwhile, so focus, clicks and screen readers stay in Stage, and the view below keeps its scroll. Focus moves to Stage on opening and back where it was on leaving (read before the app goes inert). Stage has its own polite live region for track changes (`stage-announcer`), since the bar's is inert under it.
- Commands: `view.toggleStage` (F11, always) and `view.closeStage` (`when: stage`, so the palette offers it only there; Escape, ADR-441). A double-click on the bar's art opens it, on Stage's art leaves it; a close button sits top right.
- "Full-window" is taken literally: Stage fills the window and does not make it fullscreen. On tiling compositors fullscreen belongs to the compositor, and the window keeps its size and place.
- Stage reads the playing song's lyrics through `lyrics.get`, as the lyrics panel does, so with `lyrics.online` on, LRCLIB is asked for the song Stage shows as for the panel's (ADR-283's "the song the panel shows" now includes Stage). Synced lyrics sit beside the art, plain lyrics in a quiet column, and with none the art centers. A click on a line plays from it, as in the panel; from the keyboard the playing line is the one tab stop, the arrows move between lines (the list follows the focused line meanwhile) and Enter plays from one.
- The transport and seek bar are the now-playing bar's (`Controls`, carrying the same `now-playing-*` selectors). The up-next peek shows the first of the manual queue, else of the context.
**Consequences.** One renderer draws both, so the theme, dynamic color (6.3) and the user's stylesheet apply to Stage unchanged. For the maintainer: confirm F11 should not also make the window fullscreen (a setting could add it).

## ADR-441 — Escape leaves Stage view (7.1)

**Context.** keybindings.md binds F11 to Stage and says nothing about leaving it but F11 again. Escape is what people press to leave a full-window view.
**Decision.** A default binding: Escape → `view.closeStage` when `stage && !modalOpen`, so Escape in the palette or a dialog over Stage closes that first. keybindings.md §2 has the row. The `stage` context key is true while `[data-ui="stage"]` is in the document. A key held on `view.toggleStage` runs it once: its repeats would flash the whole window on and off (security.md §8).
**Consequences.** Remappable like every binding. Other toggles still repeat while held (panels, the queue); none covers the window, but a general "toggles ignore repeats" rule may be worth deciding in 5.2.

## ADR-442 — Enhanced LRC word times are kept as optional `words` on each line (7.1)

**Context.** §7.1: lyrics "word-level when enhanced LRC exists". 4.7 read enhanced LRC (`<mm:ss.xx>` before each word) but dropped the times. Lyrics live in `track_lyrics.lines_json` as `Lyrics['lines']` (ADR-280).
**Decision.** A synced line may carry `words: [{ ms, text }]`, the words with their spaces, which together make the line's text. `parseLrc` reads them: text before the first word time is sung as the line starts, a line repeated under several time tags keeps its words' timing from its own start, and `[offset:]` applies to the whole file wherever its tag is (as in 4.7). `timedLyrics` cleans words as line text is cleaned but keeps their spaces: a timed word of only spaces (an end-of-word time) joins the word before it, empty words go, times never go back or before the line's start (so words light up in order), and all of a line's words go when together they are longer than a line may be (500 code points). `toLrc` writes them back, so an `.lrc` written from enhanced lyrics stays enhanced. The schema refuses words in unsynced lyrics and caps them per line. No migration: the JSON column takes the optional field, and its readers validate it with the same schema.
**Consequences.** Lyrics already in a library gain word times only when their `.lrc` or tags are read again; 4.7 stored them without. SYLT (tag) lyrics stay line by line. The tap-to-sync editor still times lines only.

## ADR-443 — Stage's background is the cover blurred and drifting, on the compositor (7.1)

**Context.** §7.1 offers "blurred art with slow drift, or a WebGL gradient mesh from the art palette". Untrusted image bytes are never decoded in main (security.md); covers reach the UI only as the tasks window's WebP thumbnails over `nusic-media://`.
**Decision.**
- The 64 px thumbnail as an `<img>` 140% of the window under `filter: blur(var(--stage-blur)) saturate(1.4)`, with a 40 s alternating transform (scale, translate, a few degrees of rotation) as its only animation, so the compositor runs it.
- A cover change never cuts (security.md §8): the new cover, or the glow for a song without one, fades in over the last for `--dur-art`, and the layer under it goes only once that fade has ended and the new cover has loaded. A change meanwhile waits for it and for at least 600 ms after the last, so however fast songs are skipped the backdrop changes under 2 Hz and only by crossfades; while a song's details load, the last cover stays. Under reduced motion there is no fade, and the 600 ms hold still applies.
- `--stage-scrim` (the base surface at 80%) lies over the art; it follows the theme, so light themes get a light veil. Measured with `color.ts` over the worst covers (white and black) in every built-in theme, `--text-1` keeps at least 5.6:1 and `--text-0` 9.3:1; `--text-2` drops to 3.6:1, so Stage sets `--text-2` to `--text-1` for its own text and the bar's controls in it. Lyric lines that aren't playing are `--text-0` at 0.55 opacity: at least 3.3:1, above AA's 3:1 for their size (24 px and up, bold). At 58% the art showed more but `--text-0` fell to 4.0:1 over a white cover.
- No cover: a glow of the accent on the base surface. No WebGL mesh: blurred art gives the same effect with no shader, no canvas and no image beyond the thumbnails the UI already shows.
- Reduced motion: no drift, in Stage's own media query. global.css shortens every animation to 0.01 ms, which would make an infinite drift jump every frame.
- New themeable tokens: `--stage-blur`, `--stage-scrim`, `--dur-drift`, `--dur-lyrics`, `--font-size-lyrics` (THEMING.md).
**Consequences.** The art shows through faintly; a theme that wants more of it can lower `--stage-scrim`, at its own contrast's cost. The renderer decodes only the 64 px and 1024 px thumbnails. A mesh could come with 7.2's WebGL work if the maintainer wants one.

## ADR-444 — What Stage leaves to 6.5, 7.2, 7.3 and 7.4 (7.1)

**Context.** Stage meets milestones that aren't built: the motion setting ("full, reduced, none; default follows the OS") is 6.5's; visualizers "behind the Stage view" are 7.2's; the waveform seekbar 7.3's; now-playing skins 7.4's.
**Decision.** No code for them; the seams are where they land.
- **6.5 (motion):** Stage follows the OS's `prefers-reduced-motion` through CSS only (global.css and Stage's media query). 6.5's setting should apply reduced motion app-wide, for example by an attribute on the root that those rules also match.
- **7.2 (visualizers):** a visualizer goes inside `stage-backdrop`, over the art layers and under the scrim. Stage subscribes to no analysis frames (architecture.md: no subscriber, no frames). The `[local]` "Stage view with a visualizer sustains 60 fps at 1440p" criterion stays 7.2's; Stage without one is measured in ADR-445.
- **7.3 (waveform):** Stage shows the bar's seek bar (`Controls`), so a waveform seekbar there appears in Stage too.
- **7.4 (skins):** a skin replaces what `stage-art` holds.
**Consequences.** Until 6.5, people who want a still background without changing the OS setting can turn the drift off with a custom stylesheet (`[data-ui='stage-backdrop'] img { animation: none }`).

## ADR-445 — Stage stays smooth: compositor-only motion, measured at 240 Hz (7.1)

**Context.** "It must stay smooth while playing." A first build transitioned the lyric lines' color and each word's color: with lyrics changing fast, 335 of 1,913 frames were dropped at 240 Hz and main-thread work per frame reached 17 ms at p99.
**Decision.**
- Everything that moves is a transform or opacity: the drift, the lyrics list (moved by a `translateY` transition, never by scrolling), the lines' emphasis (opacity and scale; every line is `--text-0`). Sung words switch opacity at once, with no transition.
- The lyrics clock sets state only when a line or word changes: on each deck report (200 ms) and by a timer to the next line or word, never per frame. Lines are memoized, so only lines whose state changed render.
- Measured on the final code with `npx tsx scripts/perf-browse.ts stage <userData> <WxH>` on the 2,000-track generated library. The machine: a 240 Hz display, an AMD GPU, other agents running, load average 5–9. Each run is 10 s, Stage closed then open, in two scenarios:
  - **lyrics:** one 2 s song on repeat, with synced lyrics changing line every 0.3 s and word every 20 ms, far faster than real lyrics;
  - **covers:** the library in order, a new cover every 2 s.
  1440×900 lyrics was run twice (A and B).

| Size | Run | Frames (median fps) | Late (> 1.5 × median) | Main-thread work p50 / p99 / max | CPU renderer / GPU process |
|---|---|---|---|---|---|
| 1440×900 | lyrics A, closed → open | 2,388 (238) → 918 (60) | 9 → 1 | 0.4 / 2.4 / 18 → 0.7 / 6.4 / 17 ms | 1.0 / 0.3 → 1.9 / 1.7 % |
| 1440×900 | lyrics B, closed → open | 2,385 (238) → 1,887 (238) | 7 → 180 | 0.4 / 2.8 / 12 → 1.3 / 6.2 / 24 ms | 1.0 / 0.4 → 2.9 / 3.4 % |
| 1440×900 | covers, closed → open | 2,383 → 2,380 (238) | 9 → 9 | 0.3 / 1.2 / 36 → 0.3 / 1.9 / 35 ms | 0.8 / 0.2 → 0.9 / 0.2 % |
| 2560×1440 | lyrics, closed → open | 2,396 → 2,364 (238) | 5 → 21 | 0.3 / 2.1 / 10 → 0.6 / 4.5 / 30 ms | 0.9 / 0.3 → 2.8 / 1.3 % |
| 2560×1440 | covers, closed → open | 2,362 → 2,374 (238) | 15 → 13 | 0.3 / 3.6 / 33 → 0.4 / 5.2 / 35 ms | 1.2 / 0.3 → 1.2 / 0.4 % |

**Consequences.**
- **Covers (the drift and the crossfades):** Stage holds the display's 240 Hz with as many late frames as with it closed (track changes), at 1440p too, and adds about 0.1% of a core.
- **Synthetic lyrics:** main-thread work stays under 6.5 ms at p99, but frame delivery was uneven at 1440×900. Run A went to a steady 60 Hz; run B had 9.5% of its intervals at exactly 16.7 ms.
  - Main-thread work that short, and intervals at exactly a 60 Hz cadence, point at the compositor or at GPU raster of the repainted words rather than at the page.
  - Real lyrics change a word a few times a second, not 50.
- The `[local]` measurement on an idle dev machine, with a visualizer, is 7.2's (ADR-444); it should also run real-paced lyrics.
- Not measured on Windows or on a 60 Hz display.

## ADR-446 — Stage's idle mode: `stage.idleSeconds`, chrome and pointer only (7.1)

**Context.** §7.1: "Idle mode hides the chrome after N seconds."
**Decision.** The setting `stage.idleSeconds` (profile scope, 0–60, default 3; 0 never hides). After that long without a pointer move, press, wheel or key, `stage` is `data-state="idle"`: the close button and the transport fade out and stop taking clicks, and the pointer is hidden. The art, the lyrics and the up-next peek stay: they are the view, not its chrome. The chrome stays while the pointer is on it or a key moved focus into it (`:focus-visible`), so a keyboard user never tabs into invisible buttons.
**Consequences.** Any key wakes it, including the transport's own keys.

## ADR-447 — Milestone 7.1 was built ahead of order

**Context.** Rule 2. 7.1 was assigned on a branch from `f3d6b2b` while milestones in Phases 2–6 are still open; the maintainer allowed parallel milestones.
**Decision.** It uses only what is built: covers (1.2), now playing (1.5), lyrics (4.7), tokens (6.1), the palette and keymap (5.2). What it would take from unbuilt milestones is left as seams (ADR-444).
**Consequences.** For the maintainer: confirm the reordering, and sign off on how Stage looks (`[manual]`).

## ADR-448 — No default application menu (7.1)

**Context.** Nusic never set an application menu, so Electron installed its default one. Its accelerators work in every build and never pass through the keymap: Ctrl+R and Ctrl+Shift+R reload the UI, Ctrl+Shift+I opens developer tools, F11 toggles full screen (so pressing Stage view's F11 did both), Ctrl+plus, minus and 0 zoom past 6.5's interface scale, and Ctrl+W closes the window. With 6.5's system title bar it also showed a File, Edit, View menu bar on Windows and Linux. E2E can't see any of this: Playwright sends keys to the page, not through the menu.
**Decision.** At startup, `Menu.setApplicationMenu(null)` on Windows and Linux. macOS keeps only the app menu and the Edit menu (roles), since text fields there need its Copy, Paste and Select All; no reload, developer tools or zoom.
**Consequences.** Every shortcut is a command in the keymap, remappable, as CLAUDE.md asks. The security E2E checks the menu. Developer tools in dev builds open from the e2e and dev flavors' own means (`--inspect`, Playwright), not a key.

# Decisions

Short ADRs: context → decision → consequences. Add new ones at the bottom. When a decision changes a spec file, update that file in the same commit.

## ADR-449 — Loudness analysis lets go of files Nusic is about to write

**Context.** Windows CI failed "undo takes the seek header out" with "1 MP3 changed since". The Doctor's remux makes the file change, the rescan queues it for loudness analysis (4.2), and ffmpeg opens it. On Windows a file another process holds open without delete sharing can't be renamed over, moved or sent to the trash; `renameOver` retries for 2 s, and a decode can take longer. Users would hit this too: Undo right after a fix, or a tag edit or trash while the first analysis backlog runs.
**Decision.** The analysis queue gains `writing(fn)`: it cancels running analyses, waits until their ffmpeg has exited, starts nothing while `fn` runs, then carries on. Canceled tracks stay pending and run again. Main wraps the three writers of library files with it: the tag writer, the Doctor's splice (remux and its undo) and the trash.
**Consequences.** A write can cost up to two in-flight analyses (they restart). Other programs that hold a file (an overlay, an antivirus scan) are still covered only by `renameOver`'s retry. A new writer of library files should go through `writing` too.

## ADR-450 — Imported history: one row per import, plays labelled, no song counts, never scrobbled (3.7)

**Context.** phase-3 §3.7: imported plays go into `plays` with their `source`, feed stats and Rewind, are labelled as imported, and can be removed as a batch. data-model.md had the `source` values but nothing that groups an import's plays. ADR-260 moves a song's play and skip counts only for local listens; ADR-302 says imported listens are never scrobbled.
**Decision.**
- Migration 0024: `history_imports(id, source, name, created_at, finished_at, skipped, plays, matched, first_at, last_at)` and `plays.history_id` (indexed, ON DELETE CASCADE; drizzle-kit leaves ON DELETE out of an added column, so the SQL adds it by hand). A local listen has none. The counts and the first and last play are kept on the import when it is saved, so listing imports never counts plays (that took ~100 ms at 500,000). `matched` is recounted after each pass that looks for songs (ADR-453).
- Imported plays change no song's `play_count`, `skip_count` or `last_played_at`: "Most played" and play-count rules stay what was played in Nusic. The Stats page counts them (ADR-306 already labels them), and so does the smart-playlist rule "plays in the last …", which reads `plays`.
- Nothing imported goes through the listening recorder, so no scrobble is ever queued for it.
- An import is saved 5,000 plays a transaction, with main answering between them, under a `history_imports` row whose `finished_at` stays NULL until the last chunk. Removing one marks it unfinished first, then deletes in chunks. A save that fails removes what it wrote. A launch removes every unfinished import, so a quit or crash part-way leaves nothing behind.
**Consequences.** Play counts don't include imported history; if the maintainer wants them to, the import would add to the counts and the removal take them off again. One import can add 500,000 plays, past ADR-306's noted ceiling for the Stats page (~450 ms at 100,000 plays, all time): `[local]` measure the Stats page with 500,000 imported plays (ADR-465: 2.2 s all time, off main); if it is slow, its upgrade path (daily totals kept as plays are written) applies.

## ADR-451 — The history files, and how they are found (3.7)

**Context.** §3.7: Spotify's extended streaming history from the account data, Last.fm scrobbles and ListenBrainz listens; check field names against a real export. No real export was available. Spotify's "Understanding your data" page (read 2026-12-17) lists the extended history's fields in prose, not their keys, and says the export's own "Read Me First" file has them. ListenBrainz's API docs (core.html, read 2026-12-17) say: "Do not scrape or paginate through the user's entire history using the listens endpoint", and point to an export. Its export code (`listenbrainz/background/export.py`) writes a zip with `listens/<year>/<month>.jsonl`, one listen a line, `listened_at` as float seconds. No zip library is approved (ADR-153).
**Decision.**
- Spotify's extended history (`Streaming_History_Audio_*.json`): a JSON array with `ts` (when the stream ended, UTC), `ms_played`, `master_metadata_track_name`, `master_metadata_album_artist_name`, `master_metadata_album_album_name`, `reason_end` and `skipped`. A play starts at `ts` minus `ms_played`. It counts as a play at 30 s, or when `reason_end` is `trackdone`; otherwise it is a skip when `skipped` is true or `reason_end` is `fwdbtn`.
- Spotify's basic history in the account data (`StreamingHistory_music_*.json`, older `StreamingHistory*.json`): `endTime` ("YYYY-MM-DD HH:mm", UTC), `artistName`, `trackName`, `msPlayed`.
- ListenBrainz: the user's export, or a JSON array of listens. Its API is not used for history: the service asks apps not to page through a whole history.
- Rows without a track name (podcasts, audiobooks, videos), listens under 2 s (ADR-260), times before 1970 or later than tomorrow (milliseconds where seconds belong), and rows that don't read are left out and counted. Every value is tag text (NFC, no controls, 1,000 code points).
- The picker takes files or folders: Windows and Linux show a folder picker, macOS either, so the button says "Choose export folder…". Folders are searched four levels deep. Links inside them aren't followed. Only `.json` and `.jsonl` files are read, at most 1,000; Stop works while searching. Each file is read by the parser utility (ADR-150: one process a file, 32 MiB, 30 s), and main checks its answer with zod. The first row's keys say the format, so an export's other files (`Playlist1.json`, `user.json`, `feedback.jsonl`) are passed over. The user unzips the export, as for playlists (ADR-153).
- Caps: 300,000 plays a file, 500,000 an import (the newest are kept and the rest counted). A file over 32 MiB gets its own warning: old single-file exports can be that large.
**Consequences.** `[manual]`: import the maintainer's own Spotify extended history, basic history and ListenBrainz export once, and confirm the field names. Fetching newer ListenBrainz listens with `min_ts` after an export ("incremental updates", which its docs allow) is a follow-up.

## ADR-452 — A play already in the history is left out (3.7)

**Context.** The same listen can arrive twice: a song played in Nusic and scrobbled, then imported back from Last.fm; Spotify's basic history repeating its extended one, to the minute; Spotify scrobbling to Last.fm; the same file chosen or imported twice.
**Decision.** An imported play is left out when a play of the same title (ASCII case ignored), or of the same library song, started within 60 s of it, unless that play came in with the same import. The song catches a scrobble whose title Last.fm corrected. Within one import, only exact repeats are left out (the same start and title, from a file chosen twice). Spotify's extended history is saved before its basic one, each as its own import, so the basic one's minute-rounded plays meet the extended ones. An import that adds nothing isn't kept, and the notice says every play is already in the history. Last.fm reads start after the account's newest imported scrobble (ADR-454).
**Consequences.** Two real plays of one song less than a minute apart in different sources count once: a song under a minute on repeat. The count left out is shown with the import ("already in your history").

## ADR-453 — Matching imported plays, now and later, and a listen's length (3.7)

**Context.** §3.7: match by known source IDs first, then normalized artist and title; unmatched plays keep a snapshot and attach automatically when the song is added later.
**Decision.**
- 3.1's library check (`matchLocal`, ADR-152 with 3.2's normalization): ISRC, then MusicBrainz recording ID, then the normalized title and a shared artist. It runs once for each distinct song in an import, not once per play. Spotify's track URIs are not matched: the library keeps no Spotify IDs. The known IDs are the MBIDs and ISRCs that Last.fm and ListenBrainz give.
- An imported play's snapshot keeps the title, artists and album, and the MBID and ISRC when known. When the library has changed and stayed quiet for 2 s, unmatched imported plays are checked against the songs added since (by track ID). At each launch they are checked against the whole library. They are read 5,000 at a time through the track index, with main answering between pages (2 ms a page at 500,000 plays, measured).
- A scrobble or a listen says how long the song is, not how long it played: it counts as a play as long as the song. The length is ListenBrainz's `duration_ms` (or `duration`), else the library song's, filled in when a play attaches later; it is 0 when neither is known.
**Consequences.** Listening time counts Last.fm and ListenBrainz plays as whole plays. A song that was missing and comes back keeps its old ID, so the plays waiting for it attach at the next launch (marked `ponytail:` in the code).

## ADR-454 — Last.fm's scrobbles through 4.9's client, at 3.5's pace (3.7)

**Context.** services.md lists history import for Last.fm. Last.fm's own API pages answered HTTP 402 on 2026-12-17; lastfm-docs.github.io (a community copy) gives `user.getRecentTracks` with `limit` (up to 1,000 there), `page`, `from`, `to` and `extended`. Last.fm has long answered at most 200 a page.
**Decision.**
- `user.getRecentTracks`, as a signed POST with the Scrobbling page's session like every call of 4.9's client, so a private profile reads too.
- `limit` 200 and `page`. `to` is the moment the read started, so scrobbles made while reading don't shift the pages. After an account's first import, `from` is the last play of its newest import; another account starts from the beginning.
- A read changes nothing, so a page that answers with a server error, or comes back empty before the last page, is asked for again, up to three times, at the same pace. The net client retries POSTs only on 429, as POSTs elsewhere write.
- The song playing now (no `date`) is skipped.
- Requests go through 3.5's sources (`paced`): one read at a time across every source, a second apart. A read is at most 2,500 pages.
- The page shows progress, and Stop cancels the read. Nothing is saved unless every page was read.
- Errors are the loved-tracks read's (ADR-192).
**Consequences.** 100,000 scrobbles take about 500 requests, eight to nine minutes. A stopped or failed read starts over next time. Removing an older Last.fm import while a newer one stays leaves its range unread until the newer is removed too. `tests/net/sources.net.test.ts` reads the maintainer's last day of scrobbles (opt-in), which checks that the method is accepted as a signed POST and the answer reads; `[local]` run it with the maintainer's account.

## ADR-455 — Undo, and removing an import (3.7)

**Context.** The milestone asks that an import be undoable as one batch, and §3.7 that imported plays can be removed as a batch. Product principles: batch operations preview and can be undone.
**Decision.** Each import adds a `history_import` undo entry. Its notice has Undo, and Ctrl+Z removes the import's plays. Later, the Stats page lists the imports, each with Remove. Remove asks natively first (Cancel is the default; the detail says how many plays leave the stats and that the history can be imported again). A removal is final.
**Consequences.** Undoing a removal would mean copying up to 500,000 plays into the undo log. Instead the history can be imported again from the same files or account. Undo itself (Ctrl+Z right after an import) asks nothing and has no redo, as for other undo entries. Both depart from "batch operations… can be undone" for the maintainer to confirm. If removals should be undoable, the safer design is a removed flag that the stats skip.

## ADR-456 — History import's commands, page and hooks (3.7)

**Context.** Every action is a command reachable from the palette (ADR-328); every structural element has `data-ui`.
**Decision.**
- Commands:
  - `history.chooseFiles` (main; opens the picker, so it needs the window);
  - `history.lastfm`;
  - `history.cancel`;
  - `history.remove` (`id`; reached through `history.show`);
  - `history.show` (UI: the Stats page, scrolled to the section, its heading focused).
- The section "Imported listening history" is at the end of the Stats page. It says where each file comes from and what the Last.fm import sends, to which host.
- The request `history.list` and the event `history.changed` carry the imports and the import under way. The Stats page reloads when an import ends.
- Theming hooks: `history`, `history-files`, `history-lastfm`, `history-progress` (`data-state` step), `history-cancel`, `history-imports`, `history-import` (`data-state` source), `history-remove`. The Stats page lists the newest 200 imports, below the virtualization threshold.
**Consequences.** No default keys. `history.cancel` shows in the palette even when nothing is being imported (it then does nothing): no `when` context says an import is under way.

## ADR-457 — Milestone 3.7 was built ahead of order

**Context.** Rule 2. 3.7 was built on `2aefa9e`, which has 3.1 to 3.5 and 4.9 (then rebased onto `47687b6`, with 6.6), while 3.6 and other milestones were still being built; the maintainer allowed parallel milestones.
**Decision.** It uses only what is built: 3.1's parser utility and library check, 3.5's paced reads, 4.9's Last.fm client and Stats page. Migration 0024 stands alone.
**Consequences.** For the maintainer: confirm the reordering, and the `[manual]` check of real exports (ADR-451).

## ADR-460 — A database from elsewhere runs no schema code

**Context.** 5.7's review: a restored backup's database is checked with `trusted_schema = OFF`, but Nusic then opened it, and a portable library's database from another computer (5.4), with SQLite's default `ON`. A crafted file could carry triggers or views that run on Nusic's own reads and writes.
**Decision.** Every open of the library database sets `trusted_schema = OFF`, so schema code can't call side-effecting functions or virtual tables. Nusic's migrations create no triggers or views, so a backup whose database holds any is refused at the restore check.
**Consequences.** A future migration that adds a trigger or view must allow its own names in the restore check, and keep to innocuous functions.

## ADR-461 — Secret writes go one at a time

**Context.** 5.5's review: `SecretStore.set` and `delete` read the whole encrypted file, change one value and write it back, with nothing ordering two calls. The remote saves its paired devices on every stop, Spotify saves a refreshed token, and scrobbling saves sessions; two at once would each drop the other's value (a user signed out, or a phone unpaired).
**Decision.** The store runs its changes in a queue (`serial`), as the settings store does. Reads stay concurrent.
**Consequences.** A unit test saves several secrets at once and gets all of them back; without the queue it fails.

## ADR-462 — `lyrics.writeLrc` is off by default (supersedes ADR-284's default)

**Context.** Phase 4's review: ADR-284 made `managed` the default, so Nusic wrote `.lrc` files into the managed folder unasked. security.md §8 says sidecar files are written next to user files "only if the user enabled that"; phase-4 §4.7 says only "off by default for watched roots". The managed folder holds the user's files too. CLAUDE.md rule 7: take the safer reading.
**Decision.** `lyrics.writeLrc` defaults to `never`. `managed` and `all` are the user's enabling; the rest of ADR-284 stands. phase-4 §4.7 now says "off by default".
**Consequences.** Found and made lyrics live in the library database until the user chooses a folder kind. A library that never changed the setting writes no more `.lrc` files after the update; files already written stay. For the maintainer: confirm.

## ADR-463 — Saving an `.lrc`: the new file first, the old one trashed last, a failure said

**Context.** Phase 4's review: the editor's Save moved the existing `.lrc` to the trash before it wrote the new one. When the write then failed, the song had no `.lrc` at all, and the notice still said the lyrics were saved.
**Decision.** The new lyrics go into a `.nusic-tmp-` file beside the song and are fsynced; only then does the old sidecar go to the OS trash, and the temp file is renamed into its place. A failure before the trash leaves the old file where it was; a failure after it leaves the old file in the trash. Either way the temp file is removed and the notice is an error that says which (`error.lyrics.file`, `error.lyrics.fileTrashed`), never "saved"; `lyrics.save` returns that error. The lyrics stay in the library database whatever happens to the file. Once renamed, the save stands: a folder that can't be synced is logged, not reported as a failure.
**Consequences.** The window between trash and rename is one same-folder rename of a file just written. Tests: the new lyrics are on disk when the trash is called; a refused trash keeps the old file and says so; a rename that fails after the trash says the old file is in the trash.

## ADR-464 — Tools without a job run in `userData/toolhome/tmp`, never in a library folder

**Context.** Phase 4's review: loudness analysis, ffprobe's chapter reads and AcoustID's fingerprints ran ffmpeg with the song's own folder as its working directory, against security.md §3 (`cwd` is the job's staging directory). A tool's working directory is where a relative path it writes would land, and on Windows a process's working directory can't be removed or renamed while it runs, so a whole music folder stayed locked. Device sync ran in the system temp folder.
**Decision.** `toolScratch(userData)` (`src/main/tools/env.ts`) makes and returns `userData/toolhome/tmp`, the folder 2.1's version checks already used. Every tool run without a job folder takes it as both `cwd` and `TMPDIR`: analysis, chapters, AcoustID (muxer check and fingerprint), device sync's transcodes and version checks. Downloads keep their staging folder; the Doctor's remux and spectrogram keep `userData/doctor`, and the fallback transcode its cache folder. security.md §3 says so.
**Consequences.** A unit test runs analysis, chapters and AcoustID through a recording `runTool` and checks each `cwd` is under userData, exists, and isn't the music folder; it fails on the old code. Every grep of `runTool(` and `spawn(` now names a folder under userData or a job's staging.

## ADR-465 — Stats and smart playlists read on the database worker

**Context.** Phase 4's review: testing.md §8 allows any single query on main 16 ms at 50k tracks, and architecture.md §3 sends a query that can't meet that to a read-only connection in a worker. The Stats page ran on main (ADR-306: all time ≈ 450 ms at 100k plays), and 3.7 lets imported history reach 500k plays. A smart playlist's rules ran on main on every read (ADR-261: a text rule ≈ 130 ms), and `playlists.list` ran every smart playlist's rules for its count, as did choosing a fresh playlist name.
**Decision.**
- The Doctor's checks worker becomes the database reader (`src/main/db/reader.ts`, bundled as `db-reader.js`): one worker thread, one read-only connection with `trusted_schema = OFF` (ADR-460). `createReads(db)` lists what it answers: the Doctor's summary and findings, `stats`, `playlists`, `playlist`, `exportRows`, `smart` (rules → track IDs) and `smartTracks` (a playlist's). Each read is told "now" by main. `readsOffThread` sends main's calls to it; tests run the same reads on their own connection (`readsHere`).
- On main: `stats.get`, `playlists.list`, `playlists.get`, `playlists.preview`, a smart playlist's `library.list`, playlist export and device sync's playlists all await the reader. Browse lists a playlist's items only; a smart playlist's songs come from the reader. A manual playlist's songs and details stay a quick read on main, so they never queue behind a long read. A fresh name reads names alone. Main keeps every write and the cheap reads (a playlist's kind or name).
- Measured on 2026-12-18, 50k generated tracks, load average about 1.5 on 8 cores (a unit-level timing over the built worker): all-time stats at 100k plays 431 ms on main before, at 500k plays 2,247 ms; the last 30 days 85 ms and 334 ms; a smart rule matching artist or genre text 109–120 ms. After, main's longest event-loop stall during each read is 1.1–2.0 ms (the 1 ms timer's own granularity), while the worker takes the same time as main did.
**Consequences.** Main never waits on these queries, so playback, the UI and IPC stay responsive; the Stats page itself still waits ≈ 2.3 s for all time at 500k plays (ADR-306's per-song aggregate is the next step if that bites). Reads queue on the one worker, so a long one delays the next (a `ponytail:` note says so). The worker sees main's writes once committed (WAL); every write still goes through main. Tests: every read on a read-only connection equals main's; a smart playlist listed, opened, previewed and exported never runs its rules on main's connection (fails on the old code).

## ADR-466 — Undo is saved before the file changes (tag edits and the seek-header fix)

**Context.** Phase 4's review: the tag editor appended a file's undo line only after the tagger's answer (ADR-270), and the Doctor pushed a remux's undo only after the prober's (ADR-293). A crash, kill or quit between the rename that replaces the file and main saving the line left the file changed with no way back, and its old tags lost.
**Decision.**
- **Tags.** `WriteOptions.commit`: a write may be staged. The tagger writes and fsyncs the new file beside the old one, posts `{ id, staged: before }`, and waits; main saves the undo line (append + fsync) and answers `{ id, commit: true }`; only then does the tagger rename it into place. `commit: false` (the line couldn't be saved) leaves the old file, removes the new one, and the batch stops. The message loop lives in `taggerPort` (tag-core.ts), shared by the utility and the tests' in-process tagger. Writes with no `commit` (downloads, undo itself) behave as before.
- An apply keeps its entry if any line was saved, even when no answer came or the answer was a failure: that file may have changed (the library reads it again), and an undo of an unchanged file writes back the values it has.
- A rename's line is appended after the rename (filing picks the final name, " (2)" included) and supersedes the file's first line: undo takes each file's last line.
- **Remux.** The prober gains a dry run (`SpliceFile.dry`): every check, no write, and the sha of the frame it would insert. The Doctor saves the undo with that sha, then splices. The entry keeps the file whatever the answer: undo cuts only a frame with that sha, so a file never spliced is left alone (its undo notice counts it as not put back).
**Consequences.** A crash at any moment of a tag write or a seek-header fix leaves an undo for every file it may have changed (tests kill the tagger and the prober right after the rename, before the answer; both fail on the old code). Each tag write costs one more message round trip and the remux one more probe of the remuxed file. The gap left (a `ponytail:` note in editor.ts): a crash between a rename and its line loses the way back to the old name, never the file or its tags.

## ADR-467 — `plays.output_device` is the device's name as the listen ended

**Context.** Phase 4's review: ADR-260 left `plays.output_device` NULL "until 4.3 knows devices", and 4.3 never filled it.
**Decision.** A local listen records the output device main resolved for the engine (ADR-243), by the label the Sound page shows ("USB DAC", or the system default's name), as the listen is written, that is when it ends. NULL when no device has been named yet (the engine hadn't listed devices). Not the device id: Chromium salts it per profile, so it means nothing outside this one. Imported plays have none.
**Consequences.** A listen that moved between devices counts for the last one. Nothing reads the column yet; per-device stats could. Labels are local and never leave the device (scrobbles don't carry them).

## ADR-468 — CPU is measured in one core's terms; background analysis breaks the idle-CPU budget

**Context.** Phase 4's review asked for the `[local]` analysis criterion to be measured again (phase-4 §4.2: the 20,000-track fixture analyzed in the background "without breaking the idle-CPU budget for playback"; testing.md §8: < 2% of one core). ADR-234 recorded main at 3.4%. On this 8-core machine, main busy-looping reads 13% in `app.getAppMetrics()` and 103% in `process.cpuUsage()`: Electron's `percentCPUUsage` is divided by the core count. Every CPU figure `perf-browse` printed was a share of all cores.
**Decision.**
- `perf-browse` reports % of one core: one helper (`cpuOf`) scales Electron's figure by the core count, replacing three copies.
- Measured again on 2026-12-19 after ADR-462 to 467 (8 cores, load average 14–23 from other work): 19,606 tracks in 749 s (26 a second, 4 workers), a track playing on repeat. During, % of one core: main 17.0, engine 2.8, UI 4.0, GPU 0.9. After: main 1.2, engine 2.3, UI 3.0. Again once the machine had quietened (load average 1.9 at the start, 6–9 at the end): 45 tracks a second; during, main 22.5, engine 2.5, UI 3.6; after, main 1.0, engine 1.9, UI 2.7. An earlier run at load 4–6 read main 3.42 in the old unit, which is 27% of one core. Main's cost is about 5 ms of CPU a track. **Fail.**
- Where main's time goes, from a V8 profile of main over 30 s (795 tracks): two thirds is `child_process.spawn`, which forks main to start each ffmpeg (≈ 10 ms a track under that load, mostly system time, and it grows with main's memory). The rest is spread thin: the queue's next pick ≈ 0.5 ms, the environment and the tool check ≈ 0.4 ms, line parsing and the result's write. Cheap fixes on main would recover a third at most, so none was made.
- **Not fixed here.** The fix is to start ffmpeg from a small process, not main: architecture.md §1 already puts audio analysis in utility processes. An analysis utility would run `analyzeFile` and post each `Analysis`, which main checks with zod and writes, so main's cost per track becomes one message. It changes where a declared child process starts (security.md §3), so it is the maintainer's to schedule.
**Consequences.** The `[local]` criterion stays open, failing. The fixture's tracks are a few seconds long, so the per-track cost dominates. Real 4-minute tracks run at about 1.3 a second, so they would add ≈ 0.7% of one core to main. Every CPU figure recorded with `perf-browse` before this ADR is its one-core value divided by the measuring machine's core count, so ×8 here: ADR-234, the Stage, visualizer, waveform and skin figures (ADR-470 onward), and STATUS.md's. They need measuring again. The idle-playback figures above (engine 1.9–2.3, UI 2.7–3.0, with the waveform seek bar showing) are at or over < 2% per process. They were measured on a busy machine, so they need an idle one before that counts as a failure.

## ADR-469 — Background analysis measured again after the fix: main under 2% of one core

**Context.** ADR-468 failed phase-4 §4.2's `[local]` criterion: analyzing the 20,000-track fixture in the background must not break testing.md §8's idle-CPU budget (< 2% of one core). Main read 17–22.5%. ADR-535 moved ffmpeg's starts to a utility process and ADR-536 paces them. Measured again on 2026-12-19, built from `84beacf`.
**Decision.**
- `perf-browse analysis <copy of the scanned 20k profile> 1500`: Tones (180 s) playing on repeat, 4 workers, a 25-minute sample of the 20,000-track queue. Load average 0.7–2.0.
- Result: 7,492 tracks in 1,505 s (5.0 a second, the pace's cap), none failed. Mean CPU during the run, % of one core:

| main | analyzer utility | engine | UI | audio service | GPU |
|---|---|---|---|---|---|
| 0.86 | 1.09 | 1.46 | 0.80 | 0.27 | 0.23 |

- For comparison, unpaced through the utility (ADR-536): main 7.6, utility 13.4 at 66 tracks a second. ADR-468, before both: main 17–22.5.
- The full fixture at this pace takes about 67 minutes. A full run was cut off at 20 minutes by the script's own timeout, at the same rate; the figures above are the sample's means.
**Consequences.**
- **Per process,** every process stays under 2% of one core while the 20,000-track fixture is analyzed in the background: **pass**.
- **Summed** (ADR-537's safer reading), Nusic's processes take 4.7%, against 3.1–3.5% for idle playback alone, so the criterion fails on that reading as idle playback already does. Which reading applies is the maintainer's choice (ADR-537).
- ffmpeg's own decoding, at the lowest priority, is not counted: it is the work itself.

## ADR-470 — Built-in visualizers: seven kinds, behind Stage and in the bar (7.2)

**Context.** §7.2 asks for bars, mirrored, radial, oscilloscope, Lissajous, a spectrogram and particles, in theme colors, behind Stage view or small in the now-playing bar, stopping when hidden. 7.1 left Stage a seam for them (ADR-444). Milestones in Phases 2–6 are still open; the maintainer allowed parallel milestones (rule 2).
**Decision.**
- `src/renderer/viz`: `feed.ts` subscribes to the engine's frames (ADR-471), `analysis.ts` turns them into bars, levels and columns, `renderers.ts` draws each kind, `Visualizer.tsx` mounts a canvas (`data-ui="visualizer"`, `data-kind`, `data-state` = `webgl2` or `canvas2d`).
- In Stage it sits over the art and under the scrim, so the lyrics and chrome stay readable; bars take the lower 55% of the view, the rest fill it. In the bar it is `now-playing-viz`, after the song's details, hidden when none is chosen.
- Colors are tokens: `--viz-low` (`--accent`), `--viz-high` (`--text-1`), `--viz-peak` (`--text-0`), read off the canvas every 500 ms so dynamic color (6.3) and theme changes follow.
- It draws on the display's frames only while it can be seen: not while `document.hidden`, not while an IntersectionObserver says the canvas is off screen, not in the bar while Stage covers it, and not once a renderer reports it has settled (silence). A new engine frame wakes it.
- `view.nextVisualizer` cycles `visualizer.stage`; `V` in Stage view (keybindings.md).
- Built on `47687b6`, ahead of order; it uses only what is built (the engine's analysers, tokens, Stage, the keymap).
**Consequences.** For the maintainer: confirm the reordering, and sign off on how they look (with Stage, `[manual]`).

## ADR-471 — Visualizer frames: subscribe on the port, with the sample rate

**Context.** architecture.md §7 fixes the frame shape `{ t, freq, timeL, timeR }` at ≤ 60 Hz while a visualizer is subscribed, but not how one subscribes. Log-frequency bars need the context's sample rate to place a bin, and a 48 kHz and a 44.1 kHz device differ by 9%.
**Decision.**
- A peer sends `{ type: 'viz.subscribe' }` or `{ type: 'viz.unsubscribe' }` on its engine port (zod `ToEngineSchema`). A new port from the same peer (a reload) drops its subscription.
- While any peer is subscribed the engine posts every 17 ms `{ type: 'viz', t, rate, freq, timeL, timeR }`: `freq` is the existing analyser's 1,024 byte bins, `timeL`/`timeR` each channel's latest 1,024 samples (the level analysers hold 2,048). The UI checks each with `VizMessageSchema`.
- Paused and silent, it stops posting after one silent frame; the interval runs on but costs a `getByteFrequencyData` and nothing else.
- The renderer draws one frame behind and interpolates between the last two frames to the display's rate.
**Consequences.** architecture.md §7 gains `rate` and the subscription. The mini player can subscribe the same way when it gets a visualizer.

## ADR-472 — Photosensitivity: every visualizer's light changes slower than 3 Hz, tested on its output

**Context.** security.md §8: "nothing flashes faster than 3 Hz"; the exit criterion: "No visualizer … changes luminance faster than 3 Hz (frame-difference test on recorded output)". Bars that follow a strobing kick drum, or a scope following noise, light and darken large areas at the music's rate. WCAG 2.3.1 counts a flash as a pair of opposing changes of at least 0.1 relative luminance where the darker side is under 0.8; more than three a second fails. The criterion names no area; WCAG's flash is about an area, not a pixel.
**Decision.**
- **The area:** the guarantee is for any ninth of a visualizer's canvas, anywhere on it. In Stage that is about WCAG's flash area at a desk; in the bar the whole canvas is far smaller.
- **Bars, mirrored, radial:** each group of four bars has its mean held on a two-pole envelope (two stages, τ = 0.15 s each); a bar shows that mean plus 0.45 of its own departure from it. The area a group lights moves only as fast as the envelope; the detail inside it stays lively.
- **Particles** spawn from the same guarded level and fade in over 0.4 s and out over their last 40%.
- **Oscilloscope, Lissajous:** a trace never puts more than three canvas lengths of line on screen (a longer one, such as noise, is drawn fainter in proportion), which bounds any area's change below 0.1; traces also fade like phosphor (τ = 0.14 s).
- **Spectrogram:** each row's bands sit on the same two-pole envelope, so every pixel the history scrolls past changes below 3 Hz too, and a strobe makes no moving stripes (the safer reading of the criterion, per pixel; a reviewer's finding).
- **The test:** non-release builds expose `window.nusicVizDebug` (absent from release builds; `fuses:check` scans for it). It drives the visualizers with synthetic frames (`gated` on/off, `alternate` lows/highs, `random`, `tone`, `music`) and records the canvas, composited over `--surface-0`, sampled by nearest neighbour (no averaging in gamma-encoded sRGB) as linear luminance on a 6×6 grid; each 2×2 window, 25 in all, is one area. `visualizers.spec.ts` runs every kind, in Stage and in the bar, under a 10 Hz and a 4 Hz gate, a 6 Hz alternation and 10 Hz noise, 2 s each, and asserts at most 3 WCAG flashes a second per area. Unit tests check the bars' guard analytically (3.5–20 Hz, 16–96 bars) and the spectrogram's envelope (4–20 Hz, under 0.1).
- Checked that the test bites: with the envelope at 5 ms, the depth at 1 and the release at 10 ms, bars, mirrored, radial and the bar's visualizer fail, in up to all 25 areas. The scopes pass even without the phosphor (their ink bound does it).
**Consequences.**
- Visualizers are calmer than the music's transients by design. A new visualizer must pass the same E2E. A beat effect (7.5) should reuse `Analysis.level`.
- Not covered: light and high-contrast themes (the test runs the default dark theme), and a GPU-less CI runs only the Canvas2D spectrogram (the test records which ran).

## ADR-473 — Visualizer settings: off by default, reduced motion turns them off

**Context.** §7.2 asks for a frame-rate cap ("default: display rate up to 144"); the exit criterion says reduced motion disables visualizers; security.md §8 asks for "a calm-visuals option".
**Decision.**
- `visualizer.stage` and `visualizer.bar` (profile scope, appearance): `none` or a kind, default `none`. Safe mode resets them, like the other look settings (ADR-420).
- `visualizer.maxFps` (app scope: it is about the machine, not the taste): 15–144, default 144, so the display's rate up to 144. A due time paces the frames (`pace()` in analysis.ts): one per interval on average on any display, every frame on a display at or under the cap, and a frame up to 1 ms early is on time. Unit-tested on 60–240 Hz displays.
- `appearance.motion` `reduced` or `none`, or `auto` with `prefers-reduced-motion`, unmounts every visualizer, which unsubscribes from the engine. That, with `none` as the default, is the calm-visuals option; no separate setting. This is a reading of security.md §8: flagged for the maintainer.
- No battery pause: §7.2 doesn't ask for one. The engine posts nothing without a subscriber or while paused and silent, and the UI draws nothing hidden.
**Consequences.** A first run shows no visualizer until the user picks one (Settings, or `V` in Stage). The maintainer may prefer a visualizer on by default in Stage, or a separate calm-visuals switch.

## ADR-474 — WebGL2 only for the spectrogram, Canvas2D otherwise and as its fallback

**Context.** §7.2: "Canvas2D and WebGL2"; the exit criterion: fall back to Canvas2D when WebGL2 is unavailable. Bars, scopes and particles are a few hundred primitives a frame: Canvas2D draws them in about 1 ms at 1440p (ADR-476). The spectrogram repaints a 512-row history.
**Decision.** The spectrogram uses WebGL2: an R8 ring texture of 512 rows, one row uploaded per engine frame, and a shader that maps rows to colors and slides the newest row in between engine frames, at the display's rate. If `getContext('webgl2')` returns null, the shaders fail to link, or the context is lost, the component remounts with a fresh canvas and the Canvas2D spectrogram (a row drawn with `putImageData`, the image shifted down). Every other kind is Canvas2D.
**Consequences.** One shader to maintain. The E2E checks no WebGL2 (patched `getContext`) and a lost context (`WEBGL_lose_context`). The Canvas2D spectrogram moves a row per engine frame (60 Hz), not at the display's rate; a fallback, so left so.

## ADR-475 — Milkdrop through Butterchurn is not built: it is not an approved dependency

_Superseded by ADR-477–479: the maintainer approved the packages (ADR-520)._

**Context.** §7.2 asks for Milkdrop presets through Butterchurn in a `nusic-viz://` frame with its own CSP (`'unsafe-eval'`), no preload and no IPC, with a preset browser, favorites, auto-cycle and beat-triggered transitions. CLAUDE.md rule 8: ask before adding any runtime dependency outside the stack table. Butterchurn and its preset packs are not in the table.
**Decision.** Stop that line. Nothing of the frame is built: no `nusic-viz` protocol handler, no frame page, no CSP change; the UI's existing `frame-src nusic-viz:` stays as it is. No user-supplied visualizer code runs anywhere.
**Consequences.** Blocker for the maintainer: approve `butterchurn` (and a preset pack, whose license must be checked), then build the frame to security.md's rules. Exit criterion 1 (the frame's origin, no `window.nusic`, no network) stays open.

## ADR-476 — Stage with a visualizer holds the display's 240 Hz at 1440p (7.1, 7.2)

**Context.** The `[local]` criterion: "Stage view with a visualizer sustains at least 60 fps at 1440p"; ADR-445 asked for real-paced lyrics too.
**Decision.** `npx tsx scripts/perf-browse.ts stage-viz <userData> 2560x1440 <kinds>`: the generated 180 s seek fixture (changing tones) on repeat, with synced lyrics at a singer's pace (a line every 3 s, a word every 300 ms), Stage open, 10 s per kind after 1.5 s to settle, `visualizer.maxFps` 144. The machine: 240 Hz display, AMD GPU, other agents running (load average 3–6). The final code:

| Visualizer | Backend | Display fps (median) | Visualizer draws / s | Late frames / 10 s | Work p50 / p99 / max | CPU renderer / GPU process |
|---|---|---|---|---|---|---|
| none | — | 238 | 0 | 0 | 0.4 / 1.7 / 4.5 ms | 1.0 / 0.3 % |
| bars | canvas2d | 238 | 144 | 2 | 0.5 / 1.6 / 22.8 ms | 2.0 / 1.9 % |
| mirrored | canvas2d | 238 | 144 | 5 | 0.5 / 2.1 / 35.4 ms | 2.1 / 2.1 % |
| radial | canvas2d | 238 | 144 | 1 | 0.4 / 1.5 / 29.7 ms | 1.7 / 1.8 % |
| oscilloscope | canvas2d | 238 | 144 | 8 | 0.9 / 2.7 / 23.5 ms | 2.8 / 2.9 % |
| lissajous | canvas2d | 238 | 144 | 4 | 0.9 / 2.6 / 29.3 ms | 3.0 / 2.9 % |
| spectrogram | webgl2 | 238 | 144 | 3 | 0.5 / 1.8 / 27.3 ms | 2.2 / 2.1 % |
| particles | canvas2d | 238 | 144 | 1 | 0.4 / 1.3 / 18.1 ms | 1.6 / 1.6 % |

Three earlier runs, before the pacing fix (120 draws a second), at load average 4–8, gave the same picture: 1–17 late frames, p99 work 1.7–4.9 ms. One of them, at load 8, had Lissajous and the spectrogram at 100 draws a second with about 200 late frames each.
**Consequences.**
- Met with room: the UI keeps 238 fps and every visualizer draws 144 a second (the cap), with under 3 ms of work at p99. A visualizer costs about 1–2% of a core in the renderer and 1.5–2.5% in the GPU process.
- Each visualizer had one or two frames of 18–35 ms per 10 s, which Stage without one doesn't; the cause is not investigated.
- Not measured on Windows, on a 60 Hz display or on an idle machine.

## ADR-477 — Milkdrop runs in a `nusic-viz://` frame that gets audio levels and nothing else (7.2)

**Context.** §7.2 and security.md (§1 threat 15, §2): Butterchurn compiles each preset's equations with `new Function`, so it runs only in a `nusic-viz://` iframe with its own CSP (`'unsafe-eval'` there and nowhere else), no preload, no IPC, and no network. The maintainer approved `butterchurn` and `butterchurn-presets` (ADR-520), which unblocks ADR-475. The exit criterion: the frame has a different origin from the UI, no access to `window.nusic`, and cannot make network requests.
**Decision.**
- **The scheme.** `nusic-viz://viz/` serves the frame's page and the files it loads, found by the remote page's allowlist (`loadPage`, now given the page's name): its `index.html`, its scripts and their relative imports, its stylesheet. Nothing else in the build folder, and no path is resolved, so there is no traversal. GET only. Each response has the frame's CSP and `nosniff`.
- **Its CSP** is security.md's, plus `form-action 'none'` and `frame-ancestors` set to `allowedOrigins()` (the app, and the Vite origin in dev): only the UI may embed it. security.md's table now says so. A unit test pins every other page's policy whole, so the frame changed none of them, and finds `'unsafe-eval'` in no other, dev builds included.
- **The iframe** (`data-ui="visualizer"`, `data-kind="milkdrop"`) has `sandbox="allow-scripts allow-same-origin"` (its own origin kept, no popups, no top navigation, no forms), `tabIndex=-1` and `pointer-events: none`, so it never takes focus or keys from the keymap. Subframes get no preload (`nodeIntegrationInSubFrames: false`).
- **Messages.** UI → frame, once per frame it should draw: `{ type: 'levels', timeL, timeR, preset, cycle }`: each channel's latest 1,024 samples from the engine's frames (ADR-471; Butterchurn takes time-domain data and makes its own spectrum, so the spectrum isn't sent), and which bundled preset to show and how long to hold it. Nothing about the song or the user, no ports, no functions. Frame → UI: `{ type: 'ready' | 'failed' }` only. Each side takes a message only from the other's window (`event.source`) at the other's origin (the frame reads its parent's from `location.ancestorOrigins`, which `frame-ancestors` restricts), and parses it with a strict zod schema (`src/shared/viz-frame.ts`).
- **Drawing.** The frame draws on a display frame after each message, and never without one. The UI keeps its own loop (ADR-470): the frame-rate cap, stopping when hidden, off screen or covered by Stage, and holding still once no engine frame has come for 250 ms (paused). So all of that applies to Milkdrop unchanged.
- **Fallback.** If the frame says `failed` (no WebGL2, no half-float targets for the limiter, a lost context, an error while drawing) or hasn't said `ready` within 5 s, Canvas2D bars take its place.
- **Not built:** a guard on subframe navigation in main. The UI's own `frame-src nusic-viz:` already refuses the frame's attempt to leave (the E2E tries it, and passes with or without such a guard).
**Consequences.**
- `milkdrop.spec.ts` proves the exit criterion on a frame like the visualizer's, held by the test so it runs without WebGL2: its origin is `nusic-viz://viz`; `window.nusic` is absent and the parent's is out of reach; fetch, `import()`, beacons, sockets, event streams, WebRTC (ADR-531), scripts, styles, images, frames, forms, popups and leaving the page reach nothing (a local HTTP server hears no request, `shell.openExternal` is never called). Relaxing `connect-src` makes it fail. It also checks both sides refuse malformed, foreign and misaddressed messages, that the frame stops drawing when the UI is hidden, and the fallback after a lost context.
- In `npm run dev` the frame comes from the last `electron-vite build`; with none, Milkdrop falls back to bars.
- `nusic-app://` still serves `viz/index.html` under the app's origin with the asset CSP, where presets can't compile: harmless, so left.
- For the maintainer: the frame is told which preset to show (an index and a cycle time) besides the audio; the brief said "nothing else", read here as nothing about the user or the app. Confirm.

## ADR-478 — Milkdrop's light changes slower than 3 Hz: every pixel through a two-pole limiter

**Context.** security.md §8: nothing flashes faster than 3 Hz; the exit criterion's frame-difference test (ADR-472). Presets are other people's code and many strobe on the beat. Surveyed under a 10 Hz gate (the flash test's worst signal), in Stage, 2 s each after a 2.8 s settle, with no limiter: **30 of the 100 bundled presets flash more than 3 times a second** in some ninth of the view, up to 16; preset 1 does 11. Curating a list would leave 70 presets judged on one test signal, and none of them is guaranteed against real music.
**Decision.**
- Nothing Butterchurn draws reaches the screen directly. It draws into a hidden canvas (at most 1920×1080 pixels); the frame uploads that as a texture each frame and runs each pixel, in linear light, through two one-pole low-pass stages of τ = 0.2 s each, held in half-float textures at the source's size (ping-ponged, both stages updated in one pass with two outputs), then scales the result to the visible canvas and writes sRGB. Scaling is linear, so it keeps the guarantee, and the state stays at most 1080p (about 66 MB) whatever the display. The spectrogram's guard (ADR-472), applied to the whole image.
- The filter is linear, so any area's light follows the same envelope as its pixels: the guarantee holds for every area, whatever the preset. A unit test runs it on full black-to-white square waves from 1 to 30 Hz at 30, 60, 144 and 240 fps, and on irregular strobes: never more than 3 flashes a second (0.17 s is the least τ that holds; 0.2 leaves margin). A step after a gap (paused, hidden) counts as at most a 30 fps frame, so resuming can't jump.
- A resize reads the old state scaled, so it doesn't flash either; the first frames fade in from black.
- The same survey through the limiter: all 100 presets at most 1 flash a second in any area.
- The E2E flash test records Milkdrop inside its frame (`nusicVizFrameDebug`, non-release builds; `fuses:check` scans for it), in Stage and in the bar, under the same four signals; where WebGL2 is missing it records the bars that stand in. The frame steps 120 frames on its own 60 fps clock (Butterchurn's `elapsedTime` and the limiter's dt), generating the signal at each step, so the series is 2 s at 60 fps however slowly the machine draws (software WebGL2 on CI manages about 5).
**Consequences.**
- Milkdrop looks softer than elsewhere: motion leaves trails of about 0.4 s and beat flashes become swells. For the maintainer's `[manual]` look sign-off.
- The test bites: the survey above used the E2E's own recorder, and preset 1, the one the E2E draws, does 11 flashes a second without the limiter.
- A GPU without half-float render targets gets the bars.

## ADR-479 — Milkdrop presets: the main pack, chosen by number, stepped with ] and [

**Context.** §7.2 lists a preset browser, favorites, auto-cycle and beat-triggered transitions. Settings must be `defineSetting`s and actions commands.
**Decision.**
- The frame bundles `butterchurn-presets`' main pack: 100 presets, in the pack's order (about 650 KB of the frame's 1 MB script).
- `visualizer.milkdropPreset` (profile): 1–100, default 1, a number field in Settings. A unit test pins the pack's size to `MILKDROP_PRESETS`.
- `visualizer.milkdropCycle` (profile): seconds before the frame blends into the next preset on its own, 0–600, default 0 (hold). The frame counts drawing time, so a paused song doesn't advance it, and restarts the count when either setting changes.
- `view.nextPreset` and `view.previousPreset` (main) step the setting, wrapping; `]` and `[` in Stage (keybindings.md). `V` cycles visualizer kinds as before, Milkdrop now last before none.
- Presets blend over 2.5 s; a preset that throws while loading leaves the last one showing.
- **Not built:** a browser with preset names, favorites, and beat-triggered transitions; this milestone's brief asked for a picker or next/previous. The names are fixed data in the pack, so a build step could hand them to the UI without asking the frame. Left for the maintainer to ask for.
**Consequences.** Users pick presets by number or by stepping in Stage. The `[`/`]` keys work in Stage whatever the visualizer, changing only the setting.

## ADR-480 — The waveform seek bar: stored peaks over IPC, drawn under the slider (7.3)

**Context.** §7.3: "Precomputed peaks from the analysis pass, played and unplayed coloring, hover time, smooth scrubbing, and chapter markers." 4.2 already stores peaks (`waveforms`, `PEAKS_VERSION` 1: one byte per 100 ms). The renderer has no file access. A song not yet analyzed must show the plain bar. The bar's keyboard and screen-reader seeking must not change. Stage shows the bar's `Controls` (ADR-444).
**Decision.**
- **Data.** The UI request `waveform.get` (`trackId`) returns `{ peaks, chapters }` at once: the stored v1 peaks as bytes, or `null` until the song is analyzed (or after a version change), and its chapters if they have been read (ADR-481). When analysis saves the playing song, or its chapters have been read, main sends `waveform.changed`. A small store follows the playing song, drops the old song's data at once and asks again on that event. Nothing is asked for while `layout.waveform` is off.
- **Drawing.** One SVG path of bars, 2 px wide every 3 px, on whole pixels. Each bar is the loudest 100 ms block it covers against the song's loudest, with a floor so silence still shows as a line. The path is built again only for a new song or a new width (ResizeObserver), never for playback.
- **Played and unplayed.** Two copies of the bars. The played copy sits in a clipping layer moved left by the unplayed width, its contents moved right by the same, so only transforms change while playing (`will-change: transform`). The edge moves a whole bar at a time, so between bars a position update changes nothing on the page. Hovering or focusing the bar turns the played bars to `--accent`, as the plain bar does.
- **Chapters.** A one-bar gap where each chapter after the first starts. The time under the pointer gains the chapter's title ("1:03 · Chorus"), cut with an ellipsis past the bar's width. The plain bar shows neither.
- **Height.** While the setting is on, the seek area is `--waveform-height` tall whether or not the peaks are in, so the transport above it never moves when they arrive or when the song changes.
- **The slider.** The same React Aria slider lies on top, with its track and fill hidden and its thumb a 2 px line the bar's height. Its step, value text, label and keys are untouched (ADR-484).
- **Motion.** The waveform grows out of the line (opacity and `scaleY`, `--dur-med`) when its peaks arrive. Reduced motion skips it through global.css's rule.
- **Theming.** Tokens `--waveform-played`, `--waveform-unplayed` (colors, in `THEME_TOKENS`) and `--waveform-height` (layout: 28 px; the centered and minimal presets 20 px, art-forward 36 px, Stage 40 px). Hooks `now-playing-waveform`, `now-playing-waveform-played`; `now-playing-seek` gains `data-state` `plain` or `waveform`.
**Consequences.** Peaks show only once a song is analyzed: with analysis off, or on battery while `analysis.pauseOnBattery` holds it, the plain bar stays. A bar narrower than a song's blocks shows each bar's loudest block, so short spikes are never lost; a song shorter than the bar repeats blocks across bars. Hidden chapters: two chapters less than one bar apart share one gap.

## ADR-481 — Chapters are read with ffprobe when the bar asks, and kept in memory (7.3)

**Context.** Chapter markers "where the file or its source provided chapters". Storing chapters would need a migration and a rescan of every file.
**Decision.** `waveform.get` reads a file's chapters with the managed ffprobe (`-show_chapters -of json`) the first time a song is asked for in a session. It answers with the peaks at once and the chapters it already has; when a read finds chapters, main sends `waveform.changed` and the bar asks again. The read waits for the tool manager's first look for its tools (at launch the restored song is asked for before that). The file is vetted first (real path inside its root, magic bytes; threat 5), the demuxer is forced, and the run goes through `runTool` with a 30 s cap and 1 MB of output at most. The JSON is checked with zod. Chapters outside the song, or sharing a start, are dropped; at most 500 are kept, and titles are tag text (no control characters, trimmed, at most 200 code points). Results are cached per track and file version (mtime) for the 50 most recent songs. A file ffprobe fails on shows no chapters and is not read again until it changes; with no ffprobe (a `TOOL_*` error) nothing is cached, so the next time the song is asked for, it is read. No migration.
**Consequences.** One short ffprobe run per song per session; the waveform never waits for it. Chapters are not in the database, so they cannot be searched or shown elsewhere without reading them again. Tested on MP3 (ID3v2 CHAP), M4A and Opus files ffmpeg wrote; FLAC and WAV chapters are whatever ffprobe reports (usually none).

## ADR-482 — ffprobe has no `-nostdin` (7.3)

**Context.** security.md threat 5 said every ffmpeg and ffprobe call passes `-nostdin`. This is Nusic's first ffprobe run of its own. ffprobe (checked on n9.1) rejects `-nostdin`: it is an ffmpeg-only option.
**Decision.** ffprobe runs through `runTool`, which spawns every tool with stdin closed (`'ignore'`). That guarantees what `-nostdin` exists for: no interactive input. Every other part of the rule stays: the vetted file, `-protocol_whitelist file,pipe`, the forced demuxer. security.md now says so.
**Consequences.** No rule is weakened, but a security rule's wording changed: for the maintainer to confirm. `runner.test.ts` checks that a tool's first read of stdin is its end.

## ADR-483 — A video's chapters are embedded when it isn't split (7.3)

**Context.** "Chapter markers where … its source provided chapters." yt-dlp knows a video's chapters but writes them into the file only when asked. 2.5's `downloads.splitChapters` cuts a video into one file per chapter instead.
**Decision.** When a download isn't split by chapters, yt-dlp gets `--embed-chapters` (in the pinned 2026.12.12 `--help` and `YTDLP_FLAGS`); a Find music preview clip (`--download-sections`) doesn't. The tagger's write keeps them in MP3, M4A and Opus (`tag-core.test.ts`).
**Consequences.** Downloads made before this have no chapters; downloading again adds them. Split downloads have none, since each chapter is its own song. With SponsorBlock removing segments, yt-dlp's chapter postprocessor shifts the chapters to match (not tested here).

## ADR-484 — Scrubbing keeps the slider's 1 s step (7.3)

**Context.** "Smooth scrubbing", and "keep the bar's keyboard and screen-reader seek behavior exactly as it is". React Aria's slider moves by its `step` for arrow keys, so a finer step would change the keys.
**Decision.** The step stays 1 s. A drag shows the played part, the time and the chapter under the pointer as it moves, with no repaint; the song seeks once, on release, as before (`waveform.spec.ts`).
**Consequences.** A drag snaps to whole seconds: about 3 px on a 3-minute song in the classic bar, one bar of the waveform. Finer scrubbing would need its own pointer handling beside the slider; not built.

## ADR-485 — `layout.waveform` (7.3)

**Context.** Every option is a `defineSetting`. Some people prefer a plain line.
**Decision.** `layout.waveform` (boolean, default on, profile scope, Appearance): "Waveform seek bar". Off, the bar is the plain one, without chapter marks or titles, and the UI asks main for nothing (no ffprobe runs).
**Consequences.** Peaks are still computed by analysis, which has its own settings.

## ADR-486 — Drawing the waveform: about 1 ms of main-thread work a second (7.3)

**Context.** "Drawing the waveform must not add measurable main-thread work on the hot path." Measured with `scripts/perf-browse.ts waveform <scratch userData> 5`: the generated 90 s song playing, 10 s with `layout.waveform` off then on, five times in turn, in the bar and in Stage, at 1440×900 on the 240 Hz dev display. Frame work is rAF to after paint; `busy` is the UI renderer's whole task time from Chromium's counters (CDP `Performance.getMetrics`), which also counts the 5 Hz position updates between frames and the meter's own loop. The machine was loaded (load average 5 to 7 on 8 cores), and other agents' work disturbed the first rounds of each, off and on alike.
**Decision.**
- A first build moved the played layer on every position update. In Stage, `busy` rose in every round (median 45 → 65 ms/s, dropped frames 3 → 6), and a trace showed `Layerize` and style work doing it. The played edge now moves a whole bar at a time (about every 0.5 s for this song in the classic bar; a 4-minute song's bar every 1.3 s), and between bars nothing on the page changes.
- Medians of five rounds (off → on), after that change:

| | Frame work p50 / p95 / p99 (ms) | Busy (ms/s) | Style + layout (ms/s) | Dropped frames of ~2,390 | UI CPU % |
|---|---|---|---|---|---|
| Bar | 0.4/0.5/1.0 → 0.4/0.6/1.1 | 41.1 → 42.9 | 0.3 → 0.5 | 1 → 2 | 0.8 → 0.8 |
| Stage | 0.4/0.6/1.8 → 0.4/0.5/1.6 | 41.6 → 41.8 | 0.6 → 0.7 | 1 → 1 | 0.8 → 0.8 |

- A Chromium trace of the UI's main thread (5 s each, without the meter's loop) agrees: with the waveform on, about 1 ms more a second, mostly `Layerize` for its two composited layers and React drawing the bar again.
**Consequences.** The cost is about 1 ms a second, 0.1% of one core, and frame times are unchanged; strictly, that is measurable, but it is within run-to-run noise on this machine. For the maintainer to accept. Not measured: Windows, a 60 Hz display, an idle machine. Re-run with the command above after `npx electron-vite build`.

## ADR-487 — Milestone 7.3 was built ahead of order

**Context.** Rule 2. 7.3 was built on `2643be2` (main with 3.6, 5.7 and 3.7) while 5.5 and 7.2 were being built; the maintainer allowed parallel milestones.
**Decision.** It uses only what is built: 4.2's analysis and stored peaks, 7.1's Stage `Controls`, 6.5's motion attribute and bar presets, 2.5's download arguments. No migration.
**Consequences.** For the maintainer: confirm the reordering, the reworded threat-5 rule (ADR-482), the default-on setting (ADR-485) and the waveform's small cost (ADR-486).

## ADR-490 — Now-playing skins: what each is, where it shows, how one is chosen (7.4)

**Context.** Phase-7 §7.4: "Vinyl (the record spins; the tonearm shows progress), Cassette (moving reels, tape counter), CD, Minimal. CSS and Canvas only, theme-aware." ADR-444: a skin replaces what `stage-art` holds. The now-playing bar shows the same cover small. The spec says nothing about what Minimal is, what the tape counter counts, or how a skin is chosen.
**Decision.**

- **Choosing:** the setting `appearance.skin` (profile scope, back to its default in safe mode): `cover` (the default, the cover as 7.1 shows it), `vinyl`, `cassette`, `cd` or `minimal`. The command `view.setSkin` sets it; the palette lists one entry per skin ("Now-playing skin: vinyl record"), and Settings shows it under Appearance.
- **Where:** one `Skin` component in `stage-art` (with the 1024 px thumbnail) and in the bar's `now-playing-art` (256 px). Each skin is square, like the cover it replaces, and sized in container units, so the same skin fits Stage and the 40–96 px bar. Under 120 px the tonearm and the counter go and the record's label grows. The mini player (5.1) keeps its own layouts.
- **The cover** comes from the cover pipeline through `Art` (`nusic-media://art/<hash>/<size>`), never a path; without one, `Art`'s placeholder takes its place.
- **Vinyl:** a black record with grooves and a still sheen, the cover as its label, turning at 33⅓ rpm. The tonearm's angle is the song's progress: at the edge when it starts, by the label (23° on) when it ends, and off the record (−6°) when nothing is loaded.
- **Cassette:** the shell in `--surface-3`, the cover as its label, and two reels turning in its window. The tape on each reel has the area of the song still to come (left) or played (right), so its radius follows a square root. Under it in Stage, the tape counter shows the seconds played (modulo 1,000): a deck's counter counts reel turns, which mean nothing to a listener.
- **CD:** the cover printed on the disc, turning; a silver rim, the clear hub and the hole stay still under a sheen tinted with the accent.
- **Minimal:** the cover in a circle ringed by the song's progress in the accent. Nothing turns: it is the calm one.
- **Theme-aware:** every color is a token. Shells, rims, the arm and the hub use the theme's surfaces, text and accent. Three new themeable tokens: `--skin-vinyl` (the record and the tape: near-black in every built-in theme, since records are), `--skin-shine` (the light on them) and `--dur-spin` (one turn of the record). Stage's art and the large-art bar's drop their square shadow when a skin draws its own.
  **Consequences.** People who don't choose a skin see 7.1's Stage and the bar unchanged. The counter's colors are not in `CONTRAST_PAIRS`: palettes generated by the theme editor and album-art color don't set skin tokens, and the counter repeats the elapsed time beside it, so it is hidden from screen readers like the rest of the skin. For the maintainer: confirm Minimal and the counter's seconds, and sign off on the skins (`[manual]`).

## ADR-491 — Skins move only while a song plays and the window shows; nothing flashes faster than 3 Hz (7.4)

**Context.** "CSS and Canvas only." Security.md §8: nothing flashes faster than 3 Hz, and reduced motion is honored everywhere. A turning record must not cost CPU while nothing plays, nor while the window is hidden, minimized or covered.
**Decision.**

- **CSS, no canvas.** What turns is a CSS animation of `transform` on its own layer, which the compositor runs without the page. Progress (the tonearm, the tape, the counter, the ring) is one custom property, `--progress`, set on each deck report (5 a second); no script runs per frame. A canvas would need a script drawing every frame.
- **When:** the skin is `data-state="playing"` only while the deck plays and `document.visibilityState` is `visible`; otherwise its animations are paused, and a paused animation asks for no frames. Minimized, hidden in the tray, or covered where the system tells Chromium (Windows, macOS), the page is hidden. Under Stage view the bar's skin is covered and `inert`, so it waits too. Linux reports no occlusion: a window covered there keeps turning (Wayland compositors usually stop frame callbacks to hidden surfaces, which stops drawing anyway).
- **Reduced motion** (the setting or the system's wish, through `data-motion`) removes the animations. The arm, the tape, the counter and the ring still show progress, as the seek bar does, without transitions.
- **Photosensitivity:** light never moves: the sheens stay where they are, as a lamp's reflection would. Only the cover (the record's label, the CD's face) and the cassette's hubs turn: the record once in 1.8 s, the CD once in 3 s, the hubs once in 2.5 s (six teeth: 2.4 Hz where they pass). `--dur-spin` can only slow them (a `max()` floor). Turning keeps a disc's mean luminance, and any region the size of WCAG 2.3.1's flash area averages the cover's detail. A cover of fine radial stripes can still change single pixels faster than 3 Hz; the rule is about areas, as WCAG defines a flash.
- **Tested** (`tests/e2e/skins.spec.ts`): the animations run only while playing and visible (and the bar's not under Stage), stop with reduced motion and when paused (no animation runs anywhere in the window); each turn takes at least its floor (1.8 s, 2.5 s, 3 s) even with `--dur-spin: 0.1s`; and a frame-difference test steps each turning skin through 2 s at 30 fps on ffmpeg's test pattern (bars from dark blue to yellow), captures the screen and counts flashes (opposing changes of 0.1 in relative luminance) in the whole skin and each quarter: none found, against a limit of 3 a second. The quarters are coarse for the record (its label is about a tenth of each), so for it the floor is the real guard.
- **Measured** (`npx tsx scripts/perf-browse.ts skins <userData>`, 10 s each, 240 Hz display, load average 3–5, CPU % of one core):

| Skin     | Playing, bar: renderer / GPU | Playing, Stage: renderer / GPU | Paused: renderer / GPU |
| -------- | ---------------------------- | ------------------------------ | ---------------------- |
| cover    | 0.2 / 0.1                    | 1.1 / 3.1                      | 0.1 / 0                |
| vinyl    | 1.0 / 1.8                    | 1.3 / 2.7                      | 0 / 0                  |
| cassette | 1.0 / 2.0                    | 1.2 / 2.4                      | 0 / 0                  |
| cd       | 0.9 / 2.0                    | 1.0 / 2.7                      | 0 / 0                  |
| minimal  | 0.2 / 0.1                    | 0.8 / 1.8                      | 0 / 0                  |

**Consequences.** A turning skin in the bar costs about 3% of a core at 240 Hz while a song plays (less at 60 Hz), and nothing once paused or hidden. A cover in a skin changes with the song at once, as 7.1's large art does; Stage's backdrop still crossfades (ADR-443). Not measured on Windows or a 60 Hz display.

## ADR-492 — Webamp's `.wsz` skins wait for the maintainer's approval of the dependency (7.4)

_Superseded by ADR-494–499: the maintainer approved the package (ADR-520). Main checks the zip without unpacking it, and Webamp decodes the skin in its own frame, not the tasks window._

**Context.** §7.4's stretch goal: classic Winamp `.wsz` skins through Webamp (MIT), with "an ADR on driving it from Nusic's engine before building". Webamp is not in the approved stack (rule 8). It is a whole player: its own audio, playlist and equalizer. A `.wsz` file is a zip of bitmaps and text: untrusted bytes, which Nusic decodes only in the tasks window (architecture.md).
**Decision.** Not built, and no dependency added. If the maintainer approves it, the plan to check against Webamp's then-current API:

- Webamp runs in its own sandboxed frame with no preload and no IPC (as Butterchurn's `nusic-viz://`, security.md §2), never in the UI's origin.
- The engine stays the only audio. The frame gets the deck's state and the track's summary by `postMessage` and answers with transport commands, which the UI runs as `runCommand`s, so the dispatcher's origin rules still apply. Whether Webamp accepts an outside source of playback state, or needs a shim for its media layer, is the first thing to check.
- A `.wsz` is unpacked by main's zip reader under its limits (ADR-091), its images decoded in the tasks window, and the result handed to the frame.
- The dependency gets its one-line justification here, and its license goes into the third-party notices (0.5).
  **Consequences.** For the maintainer: approve or decline Webamp. Until then, Nusic's own four skins are what §7.4 delivers.

## ADR-493 — Milestone 7.4 was built ahead of order

**Context.** Rule 2. 7.4 was assigned on a branch from `99b49d1` while milestones in Phases 2–6 are open, alongside 7.2 and 7.3; the maintainer allowed parallel milestones.
**Decision.** It uses only what is built: covers (1.2), the bar (1.5), Stage (7.1), tokens and motion (6.1, 6.5), the palette (5.2) and the settings page (6.6). Its changes to Stage and the bar are one component each, in its own files, so 7.2's and 7.3's can merge beside them.
**Consequences.** For the maintainer: confirm the reordering.

## ADR-494 — Webamp is a skin over Nusic's transport: it never plays audio (7.4)

**Context.** §7.4's stretch goal asks for "an ADR on driving it from Nusic's engine before building"; ADR-492 left the check for when the dependency was approved (ADR-520, `webamp` 2.3.1). The engine owns all audio (architecture.md §1). Webamp is a whole player: by default its `Media` class builds an `AudioContext` with an `<audio>` element, an EQ and an analyser. Read in 2.3.1's bundle (rule 9):

- `new Webamp({ __customMediaClass })` takes any class with the `IMedia` shape (`play`, `pause`, `stop`, `seekToPercentComplete`, `setVolume`, `setBalance`, `setPreamp`, `setEqBand`, `enableEq`, `disableEq`, `loadFromUrl`, `timeElapsed`, `duration`, `getAnalyser`, `on`, `dispose`). It is the only place Webamp touches audio.
- Its Redux store's `mediaMiddleware` turns actions into media calls (`PLAY` → `play()`, `SEEK_TO_PERCENT_COMPLETE` → `seekToPercentComplete`, `SET_VOLUME` → `setVolume`, `PLAY_TRACK`/`BUFFER_TRACK` → `loadFromUrl` of that playlist entry), and media events into actions (`timeupdate` → `UPDATE_TIME_ELAPSED`, `fileLoaded` → `SET_MEDIA`, `playing` → `IS_PLAYING`, `ended` → next track). `__customMiddlewares` run after it, before the reducer, and `__initialState` seeds the store.
- Next and previous are not media calls: the `nextN` thunk picks a neighbour in Webamp's own playlist and plays it, or dispatches `IS_STOPPED` when there is none.
- The main window's title comes from the playlist's current entry, so the playlist must hold the song.

So it can be driven without playing anything.
**Decision.**

- **The media class** (`src/skin/media.ts`, in the frame) plays nothing and makes no `AudioContext`. Its transport methods post an intent to the UI (`play`, `pause`, `stop`, `seek` to seconds, `volume` 0–1, `next`); balance, preamp and EQ do nothing; `getAnalyser()` returns an analyser on a never-started `OfflineAudioContext`, which no output device sees. The UI runs each intent as the matching command (`playback.play`, `playback.pause`, `playback.stop`, `player.seek`, `player.volume`, `queue.next`, `queue.previous`) with origin `menu`, so the dispatcher's rules apply. The frame can name no other command.
- **State comes only from Nusic.** The UI posts the deck and the current track (title, artist, album, duration; position; playing; volume) on every deck report and track change. The frame applies it by dispatching Webamp's own actions (`IS_PLAYING`, `PAUSE`, `STOP`, `SET_VOLUME`, `UPDATE_TIME_ELAPSED` through a `timeupdate`) under an "applying" flag that keeps the media class from echoing them back.
- **A custom middleware lets a user's click change only what is Webamp's own to show.** Outside "applying", it passes the time-mode toggle, the marquee's steps, focus and scrub feedback, the volume drag (so the slider follows the pointer; it also sends the intent, and incoming volume waits until the drag ends), seek, and the skin loading. Everything else is dropped before the reducer: play, pause and stop wait for Nusic's answer instead of showing a guess; shuffle, repeat, balance, EQ and playlist windows, double size, window shade, moving or closing windows, the visualizer, loading files or another skin.
- **Next and previous.** Webamp's playlist is always the current song and a hidden "next" entry. Next finds that entry; the middleware drops the `PLAY_TRACK`/`BUFFER_TRACK` and the media class, asked to load it, says `next`. Previous finds nothing before the first entry, so Webamp dispatches `IS_STOPPED`, which the middleware drops and turns into `previous`. With nothing loaded the playlist is empty and both do nothing; Nusic's bar starts playback.
- **Only the main window shows** (`windowLayout` with `main` only): Webamp's playlist and EQ duplicate Nusic's queue and equalizer, and their state would be Webamp's, not Nusic's.

**Consequences.**

- The skin's shuffle, repeat, EQ and playlist buttons and its balance slider are inert, and shuffle and repeat stay unlit whatever Nusic's modes are: lighting them would let Webamp's `nextN` pick a random neighbour, which breaks the next/previous mapping. Its kbps and kHz readouts are hidden (Nusic doesn't send a bitrate). For the maintainer: confirm, or ask for shuffle and repeat to toggle Nusic's modes while unlit.
- The mapping leans on 2.3.1's internals (`__customMediaClass`, `__customMiddlewares`, `__initialState`, action names), which are typed but marked private. The version is pinned; `classic-skin.spec.ts` drives each control through a generated skin and fails if an upgrade changes them.

## ADR-495 — The classic-skin frame: its own origin, page and policy, Milkdrop's pattern (7.4)

**Context.** A `.wsz` is an untrusted zip. Webamp unpacks it, decodes its bitmaps and turns its text files into styles. §7.4 and security.md §2 want all of that out of the UI's reach: no preload, no `window.nusic`, a strict CSP, no network, and messages checked on both sides. The Milkdrop frame (ADR-477) already does this for presets. Its policy has `'unsafe-eval'`, which Webamp shouldn't get unless it needs it.

**Decision.**

- **A second host on the same scheme.** The frame is `nusic-viz://skin`, which makes it its own origin and its own site, so site isolation gives it its own renderer process. Milkdrop's handler (`viz-protocol.ts`) serves it by host. Each host gets:
  - its page, through `loadPage`'s allowlist (built from `src/skin/index.html`);
  - its own policy function (`skinCsp` beside `vizCsp`).

  The skin host also serves `/skins/<sha256>.wsz` from `userData/skins`, by ID only. Nothing else is served.
- **Its policy** is `default-src 'none'; script-src 'self'; style-src 'self'; img-src data: blob:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors <UI>`. It differs from Milkdrop's in three places:
  - **No `'unsafe-eval'`.** 2.3.1's bundle compiles strings in two places only. One is a `setImmediate` polyfill's `new Function` for a string argument, which Webamp never passes. The other is a `Function("return this")` fallback, reached only without `globalThis`. The E2E shows `new Function` throws in the frame while Webamp runs.
  - **`img-src data: blob:`, without `'self'`.** Webamp turns the skin's bitmaps into data and object URLs, and its cursors into data URIs.
  - **`connect-src 'self'`**, so Webamp can fetch its skin. Its origin serves nothing the frame shouldn't read. `nusic-viz` gains `supportFetchAPI` for that fetch, and Milkdrop's `connect-src 'none'` still forbids any fetch there.
- **Webamp's `<style>` tags** are refused by `style-src 'self'`; there is no `'unsafe-inline'` and no nonce. Instead, the frame copies each tag's text into a constructed stylesheet (`adoptedStyleSheets`), in order, whenever the tags change. CSP doesn't govern those sheets, and they can't `@import`. That text includes data from the skin: the data URIs Webamp makes for its sprites and cursors, and the skin's region and colour values. A hostile skin could therefore at most restyle its own frame, and its `url()`s can only load `data:` and `blob:`.
- **The iframe** has `sandbox="allow-scripts allow-same-origin"`, `referrerPolicy="no-referrer"` and `tabIndex=-1`. The sandbox allows no forms, popups, top navigation or downloads. Same-origin is needed for the frame's own fetch, and the frame is another origin than the UI's anyway.
- **Messages** (`src/shared/skin-frame.ts`): both sides check `source`, origin and a strict zod schema. The UI sends the deck and the song (ADR-494). The frame can say `ready`, `failed` or one of seven transport intents. The UI acts on intents only where the skin is interactive (ADR-499).
- **What Webamp would do on its own is closed off:**
  - its open dialogs click a detached file input, and `click()` on a file input does nothing in the frame;
  - drops are cancelled in the capture phase;
  - its menus don't open: right-click is cancelled, and the menu button takes no pointer;
  - the wheel is cancelled, because Webamp adds the raw wheel delta to the volume, a jump of 50 points or more per notch, louder when scrolling down (security.md §8, hearing);
  - its × button (and its menu's Exit) would stop playback on the way out, so the middleware cancels the close.

  A skin comes only through main's import (ADR-496).
- **Its window stays put.** Before Webamp renders, the main window is placed at the frame's corner with absolute positions. That makes Webamp skip centring it by `#stage`'s laid-out size, which is 0 while the frame isn't shown and pushed the window off-centre in E2E. The middleware also drops window dragging and the "keep the windows on screen" step Webamp runs on every resize.
- **Dev builds** serve the frame from the last build, as for Milkdrop (ADR-477).

**Consequences.**

- ADR-531's WebRTC block and proxy to nowhere apply to this frame as to every window.
- `classic-skin.spec.ts` proves that the frame:
  - has another origin and another OS process;
  - has no `window.nusic` and no eval;
  - has no way out: fetch, beacon, socket, events, script, style, image, frame, form, popup, WebRTC and navigation all fail. A recording server and a UDP socket must hear nothing.

  It shares that probe with `milkdrop.spec.ts` (`network-probe.ts`).
- The UI's `frame-src nusic-viz:` already covers the new host.

## ADR-496 — Importing a classic skin: read once, checked, copied, one at a time (7.4)

**Context.** §7.4: "Cap the skin file size. Copy an imported skin into userData and never read it from its original path again."

**Decision.**

- **Reading.** `skin.import` (main) opens the file dialog on `.wsz` files. Imports run one at a time. Main reads the chosen file once, through one handle. It must be a regular file of at most 16 MiB, and the read stops one byte past the cap in case the file grew.
- **Checking.** Main hashes the bytes (SHA-256) and writes them to a staged file in `userData/skins`. The theme packs' zip reader (`listZip`) checks the staged copy, not the original:
  - at most 500 entries, 64 MiB unpacked and 16 MiB per file;
  - no links, special files, encrypted entries or unsafe names;
  - a `main.bmp` somewhere, in any folder and any case.

  Main never unpacks the skin or decodes its bitmaps.
- **Keeping.** The staged copy becomes `<sha256>.wsz`. Once the setting names it, every other file in the folder is removed: one skin at a time, and never a setting naming a file already gone.
- **The setting.** `appearance.classicSkin` (an app-scope `defineSetting`: a 64-hex ID, or null) names the skin. After an import:
  - the setting names the new skin;
  - `appearance.skin` switches to `classic`;
  - a notice names the file: its base name, control characters removed, at most 100 characters, never a path.

  A refusal is a warning notice with the reason (`error.skin.size`, `archive`, `notSkin` or `write`).
- **In Settings,** the setting shows as its status and an "Import skin…" button, never as an editable ID. An ID with no file, such as one from a restored backup's settings, shows the cover.

**Consequences.**

- Re-importing the same file changes nothing.
- A gallery of several skins would need a picker and a removal command. §7.4 asks for neither, so neither is built.
- Backups (5.7) don't include `userData/skins` yet. After a restore, the Classic skin shows the cover until the skin is imported again.

## ADR-497 — No Winamp base skin ships; Webamp's copy is stripped at build time (7.4)

**Context.** §7.4: "ship Webamp's default look only if its license allows; otherwise none." Webamp's bundle embeds Winamp's base skin, Nullsoft's bitmaps and cursors, as about 370 base64 images in its stylesheet and code. Webamp's MIT licence covers Webamp's code. The base skin's art is Nullsoft's, and no licence for it ships with the package.

**Decision.** Take the safer reading and ship none. A Vite transform (`scripts/webamp-base.ts`) rewrites Webamp's module as it is bundled:

- each base-skin `url(data:image/png…)` becomes `none`;
- each cursor's `url(data:image/x-win-bitmap…)` is removed, so the fallback cursor applies;
- the two PNGs Webamp's code loads by default become a 1×1 transparent PNG.

A unit test runs the transform over both installed bundles and finds no base64 image left. Every sprite of the main window now comes from the user's skin. A sprite the skin lacks is blank, where Winamp would fall back to its base skin. With no skin imported, Classic shows the cover.

**Consequences.**

- For the maintainer: if Webamp's base skin turns out to be redistributable, remove the plugin, and Classic can show it without an import.
- Nusic's third-party notices list `webamp` (MIT), but with a generic MIT text: the package ships no LICENSE file, so Webamp's copyright line is missing. They also don't list the packages Webamp bundles into its single file (React, Redux, JSZip, a BMP decoder and others), because the licence plugin can't see inside it. Both need hand-kept notices before a release; this is recorded as a release blocker for the maintainer (STATUS.md).

## ADR-498 — The classic skin's motion: no visualizer, still under reduced motion, nothing flashes (7.4)

**Context.** §7.4: respect reduced motion and the flash rule, and keep Webamp's visualizer off unless it passes 7.2's flash test. Webamp's main window moves in three ways:

- the visualizer;
- the title marquee, which steps every 220 ms;
- the paused time's blink, a 2 s cycle (0.5 Hz).

A skin can also have animated cursors, which run while hovered.

**Decision.**

- **The visualizer is off.** It starts as "none" (`visualizerStyle` 2), the middleware drops the click that cycles it, and its analyser hears nothing (ADR-494). Turning it on would need the engine's frames and 7.2's flash test, and neither is built.
- **Still.** The UI sends `still` when motion isn't full (`motion()`), when the page is hidden, or when Stage view covers the bar's skin. The frame then:
  - marks its root `data-still`, which stops every CSS animation in Webamp (the blink and any animated cursors);
  - has the middleware drop the marquee's steps.
- **The flash check.** `classic-skin.spec.ts` samples the playing skin in Stage view from the screen for three seconds. No region (the whole skin or any quarter) may flash more than 3 times a second, by `skins.spec.ts`'s measure. The spec also checks that under reduced motion the marquee stops and no animation runs.

**Consequences.** The flash check runs on the generated skin. A real skin's bitmaps differ, but its motion is the same scroll and blink. `[manual]` for the maintainer: look at two or three real skins in Stage view, including one with animated cursors.

## ADR-499 — The classic skin is a control in Stage view and a picture in the bar (7.4)

**Context.** The main window is 275 × 116 skin pixels. The bar's art box is a small square, where Webamp's buttons would be a few pixels wide. In Stage view the skin is about 400 pixels wide. A click in an iframe also moves focus into it, out of reach of Nusic's keymap.

**Decision.**

- **Size and shape.** The skin fills the art box's width at its own aspect ratio, centred in the square, and scales with square pixels (`image-rendering: pixelated`).
- **Where it works.** In Stage view it is interactive (`data-interactive`): its buttons and sliders run Nusic's commands (ADR-494). In the bar it is only a picture: the iframe takes no pointer events, and the UI ignores its intents in any case.
- **Focus.** When a click in the skin moves focus into the frame, the UI takes focus back, so Space, Escape and every other binding keep working. Webamp's own hotkeys stay off, which is its default.
- **No focus stealing.** Webamp refocuses its window whenever the window's contents change while nothing in the frame has focus, which would happen at every marquee step. So in the frame, `focus()` works only while the frame already has focus.

**Consequences.** Webamp's own tooltips (Play, Close, …) are English and outside i18n; its English marquee messages (the seek and volume readouts while dragging) are dropped, so the marquee always shows the song. Nothing in the skin is reachable by keyboard or screen reader. Each of its actions is already a Nusic command, with a binding and a button in Stage view. The skin is therefore decorative there: `aria-hidden` on its box, and a `title` on the frame.

## ADR-500 — The motion pass: one motion per interaction, every duration and easing a token (7.5)

**Context.** Phase-7 §7.5: view transitions, a queue reorder animation, micro-interactions, skeletons and toast choreography; "every duration and easing is a token" and reduced motion is honored everywhere. 0.4 set the motion tokens (`--dur-fast` 120 ms, `--dur-med` 220 ms, `--ease-out`) and ADR-426 the `data-motion` modes. A few files still had raw `1.2s`, `ease-in-out` and `linear`.
**Decision.**

- One deliberate motion per interaction, 120–240 ms (`--dur-fast`, `--dur-med`, `--ease-out`), transform and opacity only.
- Four new tokens, so nothing is hardcoded: `--dur-pulse` (1.2 s, a looping busy indicator), `--ease-in-out`, `--ease-linear` and `--dur-beat` (333 ms, the beat glow's glide). They are themeable and documented in THEMING.md.
- Stylelint (`declaration-property-value-disallowed-list` on `transition*` and `animation*`) rejects a literal time, a keyword easing, `cubic-bezier()` and `steps()`. Two places are exempt, each with a reason in a comment: the `0.01ms` "at once" of the reduced and none modes in global.css, and the three `max()` safety floors on the skins' spin (ADR-491).
- Script-driven motion lives in `ui/motion.ts` and reads the same tokens from the computed root style (`tokenMs`).

**Consequences.** A theme that changes `--dur-med` changes every 7.5 motion with it. A new raw duration fails `npm run check`.

## ADR-501 — The album morph is a view transition; toasts are CSS keyframes and slides (7.5)

**Context.** §7.5 asks for "View Transitions for album grid → album page (shared element morph)" and "toast choreography". Electron 45 (Chrome 156) has document view transitions and element-scoped ones (`Element.startViewTransition`). A document transition freezes input to the whole window for as long as it runs.
**Decision.**

- **Album morph:** opening an album from the grid (click or Enter) gives the tile's cover `view-transition-name: morph` and runs `document.startViewTransition`. The route changes inside it (`flushSync`), and the transition waits up to 300 ms for the album page's hero art (decoded) to take the name. Without it in time, the old and new views simply cross-fade. Durations and easing come from global.css: `--dur-med`, `--ease-out`. Artist and genre tiles open their pages at once, with no transition: the spec names the album page, and their pages have no single image to grow into.
- **Toasts** are not view transitions. A document transition per toast would freeze the window's input, and a probe of a scoped transition on the notices region showed no visible animation in Electron 45. Instead, a notice rises in (`notice-in`: 8 px and opacity, `--dur-med`). One that goes stays in place, inert and `aria-hidden`, while it fades off to the side (`notice-out`, `--dur-fast`), then leaves. The rest slide from where they stood: the same FLIP slide as the queue (ADR-502), measured with `offsetTop` so a running slide doesn't skew it.
- Both run only when `motion()` is `full`. In a hidden window the morph is skipped and the route changes at once.

**Consequences.** Input is frozen for at most about 520 ms while the morph runs: 220 ms, plus up to 300 ms waiting for the page and its cover's decode, which is raced against the same deadline. A token the browser rejects for an animation (a theme's `--ease-out` of `cubic-bezier(1.5, 0, 0, 1)`, a negative `--dur-med`; both pass the theme schema) falls back to `ease-out` and no duration in the slides, and CSS ignores it, so it never throws (tested). For the maintainer: confirm that artist and genre tiles open without a transition.

## ADR-502 — Queue rows slide by the virtualizer's own positions (7.5)

**Context.** §7.5: "queue reorder animation"; "no layout thrash in virtualized lists". Up next is virtualized (ADR-010). Measuring rows (`getBoundingClientRect`) on every change would force layout, and a CSS `transform` transition would fight the virtualizer, which places each row with `transform`.
**Decision.** After a render, `QueueList` maps each row's key to the start offset the virtualizer gave it. When the user moved, removed or shifted rows within the last second, every row whose start changed gets a WAAPI animation from `translateY(old − new)` to none, with `composite: 'add'` so it adds to the virtualizer's own transform, over `--dur-med` and `--ease-out`. Nothing is measured. A slide already running on the row gives way. Changes from elsewhere (the song advancing, another window) don't slide.
**Consequences.** Only rows in the rendered window slide; one that comes from off-screen simply appears. Nothing in 7.5 runs per row in Songs; the 50,000-row scroll measurement is under ADR-509.

## ADR-503 — Skeletons: still blocks after a short wait, none per row (7.5)

**Context.** §7.5: "skeleton loading states". Most views load within a frame or two; a skeleton that flashes for 30 ms is worse than nothing.
**Decision.** `Skeleton` (`data-ui="skeleton"`, `data-state` `page`, `rows` or `tiles`, `role="status"` labelled "Loading") stands in while a view's data is undefined: rows for song lists, tiles at the grid's own size for Albums, Artists and Genres, and a hero with rows for album, artist and playlist pages. It fades in only after `--dur-med`, so a fast load never shows it, and it has no shimmer (a looping sweep adds motion for no information). Virtualized tables get no per-row placeholders: their rows arrive within frames, and an animation per row would cost the scroll budget.
**Consequences.** On a slow disk or a 50,000-song library the first open shows the shape of the page instead of an empty sheet.

## ADR-504 — The beat glow (7.5)

**Context.** §7.5: "Beat-reactive accents (opt-in, subtle): accent glow pulses with low-frequency energy from the engine's analyser frames." The maintainer's brief adds: a `defineSetting`, off by default; it subscribes only while on and visible; it never changes faster than 3 Hz (security.md §8).
**Decision.**

- **Setting:** `appearance.beatGlow` (boolean, profile scope, default off, off in safe mode), "Glow with the beat".
- **What:** a soft radial halo of `--accent` (60% mixed with transparent) behind the play button, in the bar and in Stage's controls (`data-ui="beat-glow"`). Script sets only its `opacity`.
- **Level:** the mean of the spectrum's bins under 150 Hz (`lowEnergy`), averaged over every frame since the last update (`BeatMeter`), shaped by `x^1.6`.
- **Rate:** `paced` takes a new level at most once every 333 ms. Every write goes through it, the fade to nothing included. The opacity then glides there over `--dur-beat` with `--ease-linear` on the compositor. So the light turns around at most 3 times a second, whatever the music or the theme's `--dur-beat`.
- **Frames:** it subscribes to 7.2's engine frames (ADR-471) only while it is on, a song plays, it intersects the viewport, the document is visible, and it is not covered: under Stage, the bar's is covered, and Stage's rests while its idle chrome is faded out. Otherwise the engine sends it nothing. Reduced motion or none removes it.

**Consequences.** It costs one style write per 333 ms while it shows. A theme can recolor it through `--accent` and change its glide, but cannot make it turn faster: with `--dur-beat: 0ms` the levels step, still at most 3 times a second (tested). `--dur-beat` is longer than the 120–240 ms of the other motions because it is a glide between readings, not an answer to an interaction.

## ADR-505 — Micro-interactions: a few percent of scale, instant under reduced motion (7.5)

**Context.** §7.5: "hover and press micro-interactions". The design already lifts a tile's art on hover and scales a pressed `Button` to 0.97.
**Decision.** A pressed tile's art dips (scale 0.98), unless the press is on its play button. A tile's play button grows on hover (1.06) and gives on press (0.94). A pressed sidebar item scales to 0.98, and a pressed close or remove button (notices, queue) to 0.88. All of these use `--dur-fast` and `--ease-out`, on `scale` or `transform` only. Under reduced motion they change at once, not animated, as the `Button` press already does (ADR-426 keeps only color and opacity transitions there).
**Consequences.** Nothing new moves on its own; every one answers a pointer.

## ADR-506 — The flash test covers the beat glow at a finer step, and is shown to bite (7.5)

**Context.** The brief: "Extend 7.2's frame-difference flash test to cover it, and prove the test fails without your rate limit." 7.2's test (ADR-472) counts WCAG flashes: opposing changes of 0.1 in relative luminance. Measured on screen, the glow swings at most about 0.016 in its busiest area. That is far too faint ever to be a WCAG flash, so a test at 0.1 passes even with no rate limit at all.
**Decision.**

- `maxFlashesPerSecond` takes a `step` (default 0.1).
- The glow's test captures the glow's box from the window (`webContents.capturePage`, as fast as it returns, about 100–200 samples a second) for 2 s under each of 7.2's worst-case signals (gated 10 and 4 Hz, alternate 6 Hz, random 10 Hz), in the bar and in Stage. It takes luminance in linear light over 25 overlapping areas, as 7.2's `record` does, and counts turns of 0.004 or more: about a quarter of the glow's swing. As in 7.2's test, a flash is a pair of opposing turns, and at most 3 flashes a second may be found in any area. It runs with the default glide and again with `--dur-beat: 0ms`, a theme's worst case, where only the pace holds the rate. The pace itself allows at most 3 turns a second (about 1 flash), which the unit test (`beat.test.ts`) holds to at most 1 flash a second.
- **Proof:** `nusicVizDebug.beatUnpaced(true)` (non-release builds only) removes only the pace: a new level every frame, the theme's glide kept. Under `--dur-beat: 0ms` the same measure then finds more than 3 flashes a second, and the test asserts that it does. With the default 333 ms glide and no pace, the glide alone smooths the glow below the step, which is why the worst-case theme is the one that proves the pace.

**Consequences.** The glow's rule is stricter than WCAG: no visible turn faster than 3 Hz, not just no flash. The 7.2 visualizers' test is unchanged (still 0.1).

## ADR-507 — Reduced motion in the 7.5 motions (7.5)

**Context.** ADR-426: under `reduced`, nothing slides or loops and colors switch at once. Under `none`, nothing animates. CSS animations and transitions follow global.css. Script-made motion (view transitions, WAAPI) does not.
**Decision.** Every scripted 7.5 motion checks `motion() === 'full'` first: the morph, the queue and notice slides, a notice's way out and the beat glow (which is removed). Under `reduced` or `none` the change happens at once. CSS keyframes (`notice-in`, the skeleton's fade) fall under the global rules.
**Consequences.** Tested in `tests/e2e/motion.spec.ts` (no transition, no slide, no way out under reduced) and `visualizers.spec.ts` (the glow goes and unsubscribes).

## ADR-508 — `npm run shot -- --motion` holds a transition part-way (7.5)

**Context.** The brief: look at the motion in screenshots, adding an option to catch a transition mid-way.
**Decision.** `--motion album|queue|notice|glow|skeleton [--at 0–1]` starts that motion, waits for its animations (a view transition's pseudo-elements, or the `slide` animations), pauses every running one at `at` of its length, and takes the shot. `skeleton` holds back the `library.album` handler for 4 s by replacing it in `ipcMain._invokeHandlers`, an Electron internal, as does the e2e skeleton test. That is test tooling only, and it is checked against Electron 45.
**Consequences.** If Electron renames that map, the skeleton shot and test fail loudly; the app does not use it.

## ADR-509 — Milestone 7.5 was built ahead of order

**Context.** Rule 2. 7.5 was assigned on a branch from `72626ca` (through 7.4) while milestones in Phases 2–6 are open; the maintainer allowed parallel milestones.
**Decision.** It uses only what is built: the tokens and motion modes (0.4, ADR-426), the browse views (1.3), Up next (1.4), notices, the engine's visualizer frames (7.2) and Stage (7.1). It avoids the Phase 4 main-process files another agent was changing.
**Consequences.** For the maintainer: confirm the reordering.

**Measured** (testing.md §8, `perf-browse.ts scroll`, Songs at 50,001 rows, frame work in ms, p50 / p99 and frames over 16.7 ms). The machine was shared with other agents (load average 5–13) and never idle, so the 7.5 build was run against the base build (`72626ca`), alternately, on the same profile:

| Mode         | 7.5, load 5–9    | base, load 9–11  | 7.5, load 10–13  |
| ------------ | ---------------- | ---------------- | ---------------- |
| slow 16 px   | 5.5 / 12.3 (2)   | 6.8 / 18.5 (23)  | 6.6 / 16.2 (8)   |
| sweep 800 px | 10.5 / 19.9 (30) | 11.4 / 24.4 (88) | 11.6 / 30.6 (121) |
| fling 30k    | 3.8 / 10.7 (0)   | 4.5 / 15.5 (2)   | 5.5 / 12.1 (0)   |
| fling 60k    | 4.5 / 11.1 (1)   | 6.3 / 17.9 (3)   | 6.2 / 17.1 (3)   |
| fling 120k   | 5.4 / 14.7 (3)   | 7.3 / 17.9 (4)   | 6.9 / 20.9 (8)   |
| jumps        | 13.1 / 26.9 (43) | 14.2 / 35.7 (80) | 14.1 / 28.1 (76) |
| wheel        | 1.6 / 15.1 (7)   | 1.3 / 14.3 (9)   | 1.6 / 13.2 (2)   |

No regression: nothing 7.5 adds runs per row or per frame while Songs scrolls, and its numbers are those of the base under the same load. Neither meets the budget on a loaded machine; the idle figures in STATUS (wheel, fling and slow scroll under 6.9 ms at p99) still need a rerun on an idle machine.

## ADR-510 — Onboarding covers the window and reuses what owns each step (7.6)

**Context.** Phase-7 §7.6 lists the steps: welcome with the tagline, folders, tool consent and install, privacy choices, a theme with live preview (desktop palette included), the legal notice, done. Answers must be settings and commands, with no new store, and every step must be reachable by keyboard and named.
**Decision.**
- One `role="dialog"` section over the window, the same way Stage view covers it (Onboarding.tsx). The app beneath is `inert`. Dialogs it opens (the desktop palette dialog, native file and consent dialogs) open over it.
- Each step reuses the part that owns it: Library folders' list and buttons (`FolderSetup`), Download tools' cards and consent (`ToolSetup`, ADR-093), the settings' switches, `view.setTheme` and `theme.desktopPalette`. No step has logic of its own.
- Each step moves focus to its `h1`, which also names the dialog. The step list is an `ol` with `aria-current="step"` and "Step n of 7" for screen readers. A keyboard user tabs to Continue. Skip setup, or Escape, ends the guide at any step but the last, asking the download notice first if its step is still ahead (ADR-513). Closed, focus moves to the view's first control.
- Its card's rise uses `--dur-med`, which reduced motion collapses (ADR-426).
**Consequences.** `onboarding.spec.ts` completes it with Tab, Space, the arrow keys and Enter only. On every step it checks the aria snapshot for a button, switch, radio or other control without a name. Not covered by the test: a screen reader's actual reading (the `[manual]` criterion). "Empty states with personality" were not reworked here; the library, queue and Rewind empty states are as built.

## ADR-511 — Onboarding runs once on a new profile; the step is a setting (7.6)

**Context.** A quit midway should resume. An existing user (settings already present) must not be sent through it.
**Decision.**
- `onboarding.step` (app scope) holds `welcome` … `ready`, or `done` when closed. Its default is `done`, so a profile without the value never sees it by accident.
- At startup, once every service a setting change reaches exists, main decides once (main/onboarding.ts): a profile with no stored app or profile settings and no library root gets `welcome`; any other gets `done`. The answer is saved either way, so it is never decided again.
- `onboarding.open` (palette, and "Run setup again" on the Settings page) sets `welcome`. Skip sets `done`. Back and Continue set the neighbouring step.
**Consequences.** Upgrading users never see it unless they ask. A profile copied from elsewhere with settings in it counts as existing. The E2E launcher writes `done` into a new test profile unless a test opts in (ADR-519).

## ADR-512 — The privacy step: seven switches, each off until answered (7.6)

**Context.** CLAUDE.md: private by default. security.md §9 checklist: a feature that sends data off the device defaults off or is disclosed in onboarding. The step must show what each sends and to which host. STATUS decisions #5 (SponsorBlock asked in onboarding) and #12 (update check on by default, or off until onboarding discloses it).
**Decision.**
- The step shows MusicBrainz (`downloads.musicbrainz`), LRCLIB (`lyrics.online`), SponsorBlock (`downloads.sponsorblock`), searching YouTube for imported songs (`import.search`, which ADR-160 kept off until onboarding), ListenBrainz and Last.fm scrobbling, and the update check (`updates.check`). Each is the setting's own switch with its own description, which already names the host and what is sent. That keeps one text in Settings and in onboarding.
- Every default stays **off**. Onboarding asks; it doesn't decide for the user. For decision #12 this means the update check stays off until the user turns it on here or in Settings. Turning it on by default is still the maintainer's call (ADR-375).
- The scrobbling switches send nothing until an account is connected on the Scrobbling page (ADR-300). Their descriptions say so.
**Consequences.** `import.search` is asked here even though the brief named five services. It is the one other default-off sender that waited for onboarding. AcoustID, Spotify, Discord and the LAN remote are left out: each already asks when the user turns it on.

## ADR-513 — One download notice, asked by onboarding or the first download (7.6)

**Context.** CLAUDE.md requires a one-time notice at first run. ADR-104 shows it in a native dialog at the first download and sets `downloads.noticeAccepted` (hidden, main only). security.md §7: consent prompts must be immune to styling.
**Decision.**
- The legal step explains, lists the sources that offer free downloads (Internet Archive; Bandcamp's free and name-your-price tracks; SoundCloud tracks with downloads on), and its main button runs `downloads.notice`. That command shows the same native dialog through the same `agreed()` the first download uses.
- Accepting sets the setting, so no download asks again, and running the command again asks nothing (from the palette it shows the notice again, to read). Skip setup before the legal step asks the notice too, so a first run never ends without it; declining it leaves it to the first download, which asks again.
**Consequences.** There is one notice text and one flag, and themes can't touch the prompt. The E2E test stubs the dialog and checks it was asked once across onboarding and a second `downloads.notice`.

## ADR-514 — Rewind's numbers (7.6)

**Context.** Rewind: top artists, hours listened, discoveries and late-night favorites, from local plays and imported history (3.7). Reads run on the read-only worker (ADR-465).
**Decision.**
- A year is a local calendar year. The default is the newest year with plays; the view offers the others.
- Plays and time are counted as the Stats page counts them (ADR-306): completed plays, imported ones included and labelled.
- Top artists use Stats' artist ranking for the year (the library's artist, or a gone song's snapshot).
- Discoveries are artists with a play in the year and none before it, compared without regard to case. They are ranked by plays, and the count is shown.
- Late night is a play that starts from 23:00 to 03:59 local time. Its top songs are ranked by plays.
- `rewind.get` and the export read through `reads.rewind` on the worker. Stats' SQL is shared through `topTracksSql` and `topArtistsSql`, and Stats gained `range(from, to)`.
**Consequences.** Imported history makes discoveries honest: an artist scrobbled years ago isn't new. A history with a bad date outside 1970–9999 names no year. Not chosen: a rolling 12 months, which wouldn't match "your 2026".

## ADR-515 — Rewind's PNGs are drawn in the tasks window and written new (7.6)

**Context.** Exportable as PNGs rendered locally, in a sandboxed renderer, never `nativeImage` decoding in main, saved where the user picks, with no network.
**Decision.**
- `rewind.export` (palette, and Save as images… on Rewind) asks for a folder in main's dialog. It then reads the year on the worker and sends the numbers and names, never an image, to the tasks window (`rewind.render`).
- The tasks window draws four 1080 × 1920 cards on `OffscreenCanvas` and answers `rewind.done`. The router accepts exactly four byte arrays, each a PNG by signature and at most 8 MiB. Main never decodes them.
- Main writes them as `Nusic Rewind 2026 – 1 Time listening.png` and so on (the `rewind.file` string with the card's title), with the `wx` flag. If any name of the set exists, the set takes the first free ` (n)`, so nothing is ever overwritten.
- The cards use the brand's look (Nightshift's charcoal and amber, Fraunces and Instrument Sans, the icon's glyph), whatever the theme, because they are shared out of the app. The faces load from the bundle, which needs `font-src 'self'` in the tasks window's CSP (security.md's table updated).
**Consequences.** A crash or a 30 s timeout in the tasks window gives an error notice and writes nothing. In the app, the cards are themed HTML (`data-ui="rewind-card"`). Their entrance uses `--dur-med`, so reduced motion stills it.

## ADR-516 — Every icon file comes from one SVG, drawn by Electron (7.6)

**Context.** The brief: an app icon set (Linux icons including symbolic ones, Windows `.ico` sizes, tray icons for light and dark panels), generated from one source SVG by a script, with no new dependency.
**Decision.**
- The source is resources/brand/nusic.svg: a warm charcoal tile with an amber glow, and an amber "n" with a dot (`<g id="mark">`, fills only).
- `npm run icons` (`electron scripts/icons.ts`, run through Node's type stripping) draws it in a hidden window with Chromium's own SVG renderer and canvas. It writes:
  - `resources/build/icons/{16…512}x….png` for Linux;
  - `icon.png` at 1024 px, from which electron-builder makes macOS's `.icns`;
  - `icon.ico` with 16, 20, 24, 32, 40, 48 and 64 px as 32-bit BMP entries and 256 px as PNG, which is what NSIS and the Windows shell read;
  - `symbolic/nusic-symbolic.svg`, the glyph alone in GNOME's `#2e3436`, which deb and pacman install to `hicolor/symbolic/apps` through fpm arguments.
- The generated files are committed. `scripts/icons.test.ts` fails if the SVG changed without a rerun (its SHA-256 is recorded) and checks every size and the ICO's structure. The script is deterministic (checked by running it twice).
**Consequences.** No format needed a new dependency. AppImages carry only the hicolor sizes; their desktop integration takes no symbolic icon. Unverified: the `.ico` in Explorer and the taskbar, and the `.icns` (no Windows or macOS here), and the fpm entry in a built package (packaging isn't run by agents).

## ADR-517 — The tray draws the icon's glyph from generated alpha masks (7.6)

**Context.** The tray used a drawn eighth note (ADR-315). Main never decodes an image (ADR-015), and ESLint bans `nativeImage.createFromPath` and the like in main.
**Decision.** `npm run icons` also writes src/main/desktop/tray-mark.ts: the glyph's alpha at 16, 22, 32 and 44 px, as base64. `rasterize('mark', …)` inks it black for a light panel and white for a dark one, premultiplied BGRA as before. That is 22 px and 44 px on Linux, 16 px and 32 px on Windows, as before. The note glyph is gone.
**Consequences.** The tray matches the app icon on both panel colors. A size other than those four throws, which shell.test.ts checks.

## ADR-518 — Third-party notices: the existing generator covers the new libraries (7.6)

**Context.** About must list licenses generated at build time, including electron-updater, butterchurn, butterchurn-presets and webamp.
**Decision.** Keep scripts/licenses.ts (0.5). It records every bundled module's package plus the production dependency closure, read from node_modules, which `npm ci` installs exactly as the lockfile says. After `electron-vite build`, third-party.json lists electron-updater (production closure), butterchurn and butterchurn-presets (bundled into the viz frame): 58 packages. about.spec.ts now checks those three.
**Consequences.** webamp is listed once the skins branch bundles it. It is in package.json but not imported on this branch, and the generator lists what ships, not what is installed. No change to the generator is needed. (Since the skins branch was stacked below 7.6, webamp is listed and about.spec.ts checks it too. The packages Webamp bundles inside its own build are not seen by the generator: ADR-497's release blocker.)

## ADR-519 — E2E profiles start past onboarding unless a test asks (7.6)

**Context.** Every E2E test launches a new profile, which would now open at the welcome step and cover the app.
**Decision.** `launch()` writes `{"onboarding.step": "done"}` into a new profile's settings.json, and leaves an existing file alone. `launch({ onboarding: true })` skips this. `npm run shot -- --onboarding` shoots every step; `--rewind-cards` saves the exported PNGs to `.artifacts/shots/rewind-cards/`.
**Consequences.** Older tests are unchanged. A test that seeds its own settings.json is treated as an existing profile, as the app would treat it.

## ADR-520 — Three dependencies the maintainer approved

**Context.** Rule 8: any runtime dependency outside the approved stack needs the maintainer's yes and a one-line justification. Three were asked for: STATUS decisions #11 (ADR-375), #13 (ADR-475) and #14 (ADR-492). The maintainer answered yes to each on 2026-12-18.
**Decision.** Pinned exactly, with lifecycle scripts off (ADR-022):
- `electron-updater` 6.8.11 (MIT), in main: *installs Nusic's own updates from GitHub Releases, checking each download's SHA-512 against the release's manifest; nothing else in the stack does that.*
- `butterchurn` 2.6.7 and `butterchurn-presets` 2.4.7 (MIT), bundled into the `nusic-viz://` page only: *the maintained WebGL port of Milkdrop and its preset pack; presets compile equations at runtime, so they run only in that frame under its own CSP (phase-7 §7.2).*
- `webamp` 2.3.1 (MIT), bundled for classic skins: *the maintained reimplementation of Winamp 2's skin rendering; it reads `.wsz` files, so it runs where an untrusted skin can't reach Nusic's IPC.*

The three renderer packages are devDependencies, since electron-vite bundles them, as with React. `electron-updater` is a dependency, externalized for main.
**Consequences.** The update check stays off until onboarding discloses it (decision #12, ADR-375): approving the package doesn't turn checking on. `butterchurn-presets` pulls in `babel-runtime` 6 and core-js 2, which are deprecated; they stay inside the viz frame's bundle. CLAUDE.md's stack table lists all three.

## ADR-521 — App update downloads go through the net client (5.7)

**Context.** §5.7 names electron-updater for AppImage and NSIS installs (approved, ADR-520). Rule 11 and security.md §4 want every request in `src/main/net`: allowlisted hosts, Network Activity, offline mode. electron-updater 6.8.11's GitHub provider asks `github.com/<repo>/releases.atom`, `/releases/latest` and `latest.yml` itself, and downloads with its own executor on its own Electron session, past all three.
**Decision.**
- Nusic's own check (ADR-375) still finds the release, through the net client. For an AppImage or NSIS install with `updates.check` on, it then reads that release's `latest.yml` (Windows) or `latest-linux.yml` (`-arm64` and so on, as electron-builder names them) from `github.com/<repo>/releases/download/<tag>/`, through the net client (purpose `update-check`), with electron-updater's own reader (`parseUpdateInfo`, js-yaml's safe schema), then a strict zod schema (ADR-522).
- electron-updater's `AppImageUpdater` or `NsisUpdater` is built directly, never the `autoUpdater` singleton (which would pick the deb or pacman updater from `package-type`). It gets a custom provider that returns that metadata and never fetches anything, and its internal `httpExecutor` is replaced by an object with one method, `download`, which streams through the net client (purpose `update-download`, capped at the metadata's size) and then checks the SHA-512. Differential downloads and web installers are off, so electron-updater calls nothing else; anything else would find no method and fail closed. None of its headers is sent, so its `x-user-staging-id` never leaves.
- Its app adapter is Nusic's: the download waits in `userData/nusic-updater/pending` (security.md §9), not the OS cache. electron-updater also writes a random staging ID to `userData/.updaterId`, which is never sent.
- electron-updater loads (dynamic `import()`) only when an update is to be downloaded.
- The metadata is kept in `updates.json` (`pending`), so after a restart electron-updater finds the download again (it hashes it) without fetching anything.
- No new host: `api.github.com`, `github.com` and the asset host `release-assets.githubusercontent.com` (ADR-090) were listed. The GitHub service gains the purpose `update-download`, labeled in Network Activity.
- `updates.check` stays off by default (ADR-375, decision #12). With it off, nothing downloads; Check now asks and tells, with the release-page link.
- E2E: in non-release builds, `NUSIC_TEST_UPDATE=1` makes a pretend AppImage install whose GitHub and download are scripted in main (`dev-fixtures.ts`).
**Consequences.**
- Two internals of the pinned 6.8.11 are relied on: the `httpExecutor` field and `out/providers/Provider.js`. The unit tests run electron-updater's own code against a scripted transport, so a version that changes either fails them.
- A download shows as two Network Activity rows: github.com's redirect, then the asset host.
- `ponytail:` the last NSIS installer stays in `userData/nusic-updater` until the next update replaces it. electron-builder's NSIS installer also keeps a copy of itself in `%LOCALAPPDATA%\nusic-updater`; that is the installer's doing, not Nusic's.

## ADR-522 — What the update check proves: SHA-512 over HTTPS, no signature (5.7)

**Context.** The SHA-512 in the release's `latest*.yml` must be checked before install. Windows builds are unsigned (STATUS decision #6), and AppImages carry no signature. ADR-376 asked for a signature check.
**Decision.**
- Nothing installs unless the downloaded file's SHA-512 equals the metadata's, its size is no more than the metadata's, and the metadata's version is the release tag's. Otherwise the file is deleted and a notice links the release page.
- The metadata may name files only by plain names (no paths, no URLs) and must give each a SHA-512 and a size. Fields Nusic doesn't use are dropped before electron-updater sees them: web-installer packages, `isAdminRightsRequired` (so it never asks for `elevate.exe` up front), staged rollouts and minimum OS versions. *Corrected by ADR-542:* dropping that field wasn't enough, since electron-updater also ran `elevate.exe` when the installer failed to start with EACCES or UNKNOWN, and opened it with `shell.openPath` on ENOENT; both fallbacks are now refused.
- Never older: Nusic's semver check, and electron-updater's own with `allowDowngrade` off.
- **What this proves.** The file is the one the release's metadata describes, and both came over HTTPS, with Chromium's certificate checks, from github.com and its asset host. That catches corruption, truncation, and a tampered mirror or proxy.
- **What it doesn't.** Whoever can publish to the repository's releases (a stolen maintainer account or token, a compromised CI job) can replace an installer and its metadata together, and Nusic will install it. On Windows no Authenticode check runs: electron-updater checks only when `app-update.yml` names a publisher, which unsigned builds don't. SmartScreen doesn't see the file either, since a file Nusic writes has no Mark of the Web. AppImages have no signature that Nusic checks.
- This replaces ADR-376's signature requirement, as the brief for this slice asks (verify the SHA-512 and record what unsigned builds mean); the maintainer should confirm it in STATUS.md. Once builds are signed (#6), electron-builder writes `publisherName` into `app-update.yml` and electron-updater checks Authenticode before install, with no change here.
**Consequences.** An update is as trustworthy as the account that publishes releases. For the maintainer: two-factor authentication and narrow release tokens matter; signing stays decision #6.

## ADR-523 — Updates install only on the user's action (5.7)

**Context.** §5.7: auto-install is opt-in. The maintainer: installing waits for an explicit action; nothing installs at quit unless a setting the user turned on says so, off by default.
**Decision.**
- A downloaded, checked update shows a notice and About's Restart to update (`app.installUpdate`, also in the palette). Only that command installs. It calls electron-updater's `install` (silent), then Nusic quits.
- **AppImage.** electron-updater deletes the old file, moves the new one in (under the new version's name when the old name had a version), and runs it once with `APPIMAGE_EXIT_AFTER_INSTALL`, which makes electron-builder's AppRun exit at once. Nusic's `app.relaunch` then starts the new file after this process exits. Starting it at once, as electron-updater's own restart does, would race the single-instance lock.
- **NSIS.** The installer runs silently (`--updated /S --force-run`) and starts Nusic when it is done.
- `updates.installOnQuit` (app scope, off): electron-updater's quit handler goes through Nusic's adapter, which decides at quit, not at download. A quit installs only what Restart to update would: the setting and `updates.check` are on, the download is the newer release and still wanted (a pre-release after the opt-in was turned off is not), and no later download is under way or failed. electron-updater empties its folder before a new download without forgetting the old file, so without that last condition a quit could delete the AppImage and have nothing to move in.
- A download needs the disk-space floor (`downloads.diskFloorMb`, security.md §8) free in `userData` beyond the release's files. A passing net failure (timeout, connection, rate limit, offline) is tried again at the next hourly tick without a notice.
- The portable build and macOS keep the release-page link. pacman and deb never check.
**Consequences.**
- electron-updater starts processes from main: on Linux `mv` and the new AppImage, on Windows the installer, by absolute path except `mv`, and nothing else (its `elevate.exe` and `shell.openPath` fallbacks are refused, ADR-542). This is a named exception to security.md §3 and to two §9 checklist items. On Linux, Nusic sets `PATH` to `/usr/bin:/bin` for the synchronous install call and restores it, so only the system's `mv` is found. The AppImage it replaces is the file the user runs, outside `userData`.
- If the move fails after the delete (a copy across filesystems that runs out of space), the old AppImage is gone and the new one is still in `userData/nusic-updater/pending`. Nusic says the install failed. An unwritable folder fails before anything is deleted.
- Windows installs are unverified on a real machine: a `[manual]` check.
- Restart to update waits until the NSIS installer has started; if it can't start, Nusic stays open and says the install failed (ADR-542).

## ADR-524 — Pre-releases only on opt-in (5.7)

**Context.** The maintainer: pre-releases only if the user opts in. GitHub's `releases/latest` leaves pre-releases and drafts out.
**Decision.** `updates.prerelease` (app scope, off). Off: `releases/latest`, and any tag with a pre-release part is ignored, a saved one too. On: the newest 20 releases, drafts skipped, the highest by semver precedence (semver.org §11). Tags are `vX.Y.Z` with an optional `-id(.id)*` of up to five alphanumeric parts, no build metadata. For GitHub, electron-builder always names the metadata `latest*.yml`, so a pre-release's metadata has the usual names.
**Consequences.** Turning the setting off never goes back to an older stable version: the user stays on the pre-release until a newer release.

## ADR-525 — Release builds write update metadata; nothing is published unless asked (5.7)

**Context.** electron-updater needs `app-update.yml` in the app's resources and `latest*.yml` beside each installer. electron-builder writes them only when `publish` is set, and once it is set it publishes by itself on CI, on a git tag, or from an npm script named `release`.
**Decision.**
- `publish: { provider: 'github', owner: APP_OWNER, repo: APP_SLUG }` for the release flavor; the e2e flavor keeps `null`.
- electron-builder then writes `resources/app-update.yml` (with `updaterCacheDirName: nusic-updater`), `latest.yml` for NSIS (the portable build gets none) and `latest-linux.yml` for the AppImage. That file may also list the pacman and deb files, which Nusic never installs.
- `scripts/package.mjs` passes `--publish never` unless the caller gives `--publish`. CI already passes it.
- Checked with electron-builder 26's own schema validation (`validateConfiguration`, run once locally on both flavors) and a unit test over the config. No package was built.
**Consequences.** For the maintainer: a release uploads each installer with its `latest*.yml` to the GitHub release tagged `v<version>`, by hand or with `npm run package -- --publish always` and a token. Unverified until the first packaged build: the generated files themselves.

## ADR-526 — Offline mode stops a transfer under way (5.7)

**Context.** security.md §4: offline mode stops all egress. The net client checked offline mode only before each attempt, so a 100 MB download started before the switch went on carried on.
**Decision.** The net client checks before each chunk it reads. Once offline mode is on, it aborts the exchange (the transport aborts the request) and answers `NET_OFFLINE`. This applies to every caller, tool downloads included.
**Consequences.** The caller deletes the partial file, as on any failure; electron-updater deletes its temporary file. An update download that offline mode stopped isn't a failure: the next check after offline mode is off tries again, with no notice.

## ADR-530 — Stage with Milkdrop holds the display's 240 Hz at 1440p (7.2)

**Context.** The `[local]` criterion: "Stage view with a visualizer sustains at least 60 fps at 1440p", measured at the display's native rate (ADR-476 did the built-in kinds). Milkdrop adds a second renderer process (the frame is another site, so out of process), Butterchurn at up to 1920×1080 and the limiter at full size.
**Decision.** `npx tsx scripts/perf-browse.ts stage-viz <userData> 2560x1440 bars,milkdrop`, as ADR-476 (synced lyrics, 10 s per kind, `visualizer.maxFps` 144); perf-browse now also counts the frame's own draws. Same machine (240 Hz, AMD GPU, 8 cores).

**Amended (p567 review, 2026-12-19).** The first figures here were measured before perf-browse's CPU unit was fixed (ADR-468), so they were shares of all eight cores (the frame's 5.9% was 47% of one core). Measured again on `b486a46` with the current script, twice, when the machine was quietest (load average 1.1–1.5 throughout); CPU in % of one core, the two runs as `first, second`:

| Visualizer | Backend | Display fps (median) | UI posts / s | Frame draws / s | Late frames / 10 s | Work p50 / p99 / max | CPU UI renderer | CPU frame | CPU GPU process | CPU main |
|---|---|---|---|---|---|---|---|---|---|---|
| none | — | 238 | 0 | 0 | 1, 1 | 0.3–0.4 / 1.2–1.4 / 12.7–18.9 ms | 6.6, 7.0 | — | 1.6, 1.6 | 0.2, 0.3 |
| bars | canvas2d | 238 | 144 | — | 1, 2 | 0.3–0.4 / 1.3–1.4 / 26.1–39.4 ms | 13.5, 13.6 | — | 13.0, 13.0 | 2.8, 2.8 |
| milkdrop | webgl2 | 238 | 144 | 144 | 4, 3 | 0.3–0.4 / 1.4–2.0 / 32.6–44.8 ms | 11.7, 10.6 | 47.4, 46.5 | 24.9, 22.9 | 6.2, 5.7 |

The engine was 1.5–2.8% throughout. The first run's frame-draw and post figures were 143.9 and 143.7 a second.

**Consequences.** Met with room on frames: the UI keeps 238 fps and Milkdrop draws 144 a second (the cap). It costs about **47% of one core** in the frame's process, about 23% in the GPU process and 6% in main (the UI's posts), against bars' 13% (UI) and 13% (GPU). The figures before the amendment understated it eightfold. No CPU budget in testing.md covers a visualizer that is showing, so nothing fails; the maintainer may want `visualizer.maxFps` lower by default for Milkdrop. Not measured: Windows, a 60 Hz display, the GPU's own load (the GPU process's CPU is not it), and presets other than 1.

## ADR-531 — Windows get no UDP and a proxy that refuses, because CSP does not cover WebRTC (7.2)

**Context.** The 7.2 phase review found the Milkdrop frame could still reach the network: `RTCPeerConnection` sends STUN over UDP and TURN over TCP to any host, and no CSP directive stops it (`webrtc 'block'` is ignored by Electron 45; tested). Deleting the constructor doesn't help, since a fresh `about:blank` child gives it back. The UI, mini player, engine and tasks windows have the same gap. `setWebRTCIPHandlingPolicy('disable_non_proxied_udp')` alone still lets TURN over TCP out.
**Decision.** Every webContents gets `disable_non_proxied_udp` when created (guards.ts). `session.defaultSession`, which only the windows use (the net client and updates use their own partition, rule 11), gets the proxy `http://127.0.0.1:1` with `<-loopback>`, because Chromium otherwise skips the proxy for loopback. Port 1 refuses, so ICE reaches nothing. The app's schemes never go through the proxy. In `npm run dev` the Vite host is exempt.
**Consequences.**
- `milkdrop.spec.ts` also tries STUN (a local UDP socket) and TURN over TCP (the local HTTP server), from the frame and from an `about:blank` child it makes: neither hears anything. Each half alone fails it (tested: the proxy alone lets UDP out, the policy alone TCP).
- It covers every window, in files outside 7.2's (guards.ts, index.ts). Not chosen: running Butterchurn in a Worker, which has no `RTCPeerConnection`; it needs shims for Butterchurn's images and 2D canvas, and leaves the other windows open.
- A window that needs the network goes through main (rule 11), never through a proxy exception.

## ADR-535 — The analyzer is a utility process; main never forks for a track (supersedes ADR-230)

**Context.** ADR-468: during background analysis of the 20,000-track fixture, main used 17–22.5% of one core against testing.md §8's < 2%. Two thirds of that was `child_process.spawn` forking main for each ffmpeg. architecture.md §1 already lists an analyzer utility process; ADR-230 ran the tools from main instead.
**Decision.**
- A `utilityProcess` (`src/utility/analyzer.ts`, its core in `analyze-core.ts`) runs `analyzeFile` and `readChapters` unchanged, so ffmpeg and ffprobe start from it.
- Main (`src/main/analysis/analyzer.ts`) resolves the tool with the tool manager, so its integrity and ownership checks stay in main and run for every job. It sends `{ exe, path, root, durationMs, sampleRate }` and checks every answer with zod before the queue writes it in one transaction. Main stays the only database writer.
- The same functions run, so what ADR-230 and later ADRs guaranteed is unchanged:
  - the threat-5 vet (real path inside the root, then magic bytes) before any tool sees the file, now done in the utility;
  - `-nostdin`, `-protocol_whitelist file,pipe`, the forced demuxer and `-map 0:a:0`;
  - `toolScratch` as `cwd` and `TMPDIR` (ADR-464);
  - `background: true`, the lowest CPU priority (ADR-234);
  - the stall and total timeouts, and the tree kill on cancel (the runner).

  The lint rule is untouched: the utility imports the downloads runner, never `child_process`.
- **ADR-449's hold.** A cancel is a message. The utility aborts the job, the runner kills the tree, and the answer goes back only once the tool has exited. Main's promise settles on that answer, so `writing()` still waits for ffmpeg to let go of the file.
- **If the utility dies** (architecture.md §10: restart with backoff, requeue the batch):
  - It reports each tool's process ID when the tool starts. When the utility exits, main kills those trees (`killPid`, `src/main/tools/kill.ts`, which on Windows waits for `taskkill` to finish) and only then settles the jobs, so an orphaned ffmpeg can't hold a file during a hold.
  - What was in flight answers `CANCELED` and the queue runs it again. The next start waits 0.5 s, doubling with each crash in a row. Until a job is answered, jobs go one at a time, so a file that crashes the utility ends up alone in flight.
  - A file is suspected only when it was alone in flight and its tool had started; its second such crash marks it failed (`ANALYSIS_FAILED`). A chapter read and the analysis of one song count as one file. A utility that dies before any tool starts is broken, not the file, so no file is blamed for it. Any answer clears its file's suspicion and the crash count.
  - Five crashes in a row with no answer between: the utility is broken for the session. Jobs answer `TOOL_ANALYZER_CRASHED`, and the queue waits as it does for a missing ffmpeg (Diagnostics shows analysis paused for the tool) until Nusic restarts.
  - A chapter read cut short by a crash is asked for again the next time the song is shown.
- **A utility that stops answering.** Each job has a watchdog: its tool's own limit (ADR-230's total time for ffmpeg, 30 s for ffprobe) plus a minute. Past it, main ends the utility, which counts as a crash. Any message that fails the zod check also ends it, so no job waits forever and `writing()` is never stuck.
- **Results.** Peaks are capped at 48 hours of 100 ms blocks, more than the runner's 64 MB output cap lets ffmpeg print, so no result `analyzeFile` can produce is refused.
- **Lifetime.** One process serves every worker. It starts on demand, closes after 60 s idle, and is killed with its tools at quit. Its log lines go to main only (not also to its own stderr), at most 4,000 characters each, and are redacted again (`relayLog`); its warnings and errors join Diagnostics' recent problems.
- **Priority.** The utility lowers its own priority at start, like the tools it starts: reading their output can wait for idle time.
- **Missing tool.** Main finds a tool missing before it sends anything. A hostile file with ffmpeg missing now waits for the tool instead of being marked unsupported; it is refused when the tool arrives.
**Consequences.**
- Main's cost per track is the queue's pick, the tool check, two messages and the write: about 1 ms (ADR-536).
- ffprobe's chapter reads for the seek bar also run at the lowest priority, so on a loaded machine the chapter marks can arrive later.
- `[auto]`: `analyzer.test.ts` covers:
  - results through the utility code with the real ffmpeg;
  - a hostile file starting no tool;
  - a cancel answering only after ffmpeg exited;
  - malformed answers, and a message that is not an answer ending the utility;
  - a dead utility's tools killed before the job settles;
  - a file failed only after crashing twice alone;
  - no file blamed for a utility that can't start, and the give-up after five;
  - one job at a time after a crash;
  - the watchdog;
  - the idle close.

  `waveform.test.ts` covers the chapter retry. The analysis and waveform E2E tests run through the real process.
- Unverified on Windows: that a utility process may start ffmpeg there; `killPid` (`taskkill /T /F`) for a dead utility's tools; and the utility's lowered priority (IDLE_PRIORITY_CLASS, inherited by its children there).

## ADR-536 — Analysis starts at most five tracks a second

**Context.** With ADR-535, the 20,000-track fixture ran at 66 tracks a second (4 workers; load average 0.9–4.9). During the run, in % of one core: main 7.6, the analyzer utility 13.4, engine 2.3, UI 3.3. A V8 profile of main put its share at about 1 ms a track, spread thin:
- the queue's next pick (SQLite);
- `resolveTrack` preparing its statement for every call;
- `os.availableParallelism()` read for every pick;
- the system binary's ownership walk (`checkSystemBinary`, run for every resolve by design);
- zod, the messages and the save transaction.

The fixture's songs are a few seconds long; a real 4-minute song takes seconds of decoding, so only short files reach these rates.
**Decision.**
- The queue starts one track at a time, at least `ANALYSIS_GAP_MS` (200 ms) apart, up to the worker count in flight (`gapMs`, `src/main/analysis/service.ts`). The playing track and Up Next still go first.
- `resolveTrack` prepares its statement once; the default worker count reads the core count once.
- Measured over 90 s at each gap (Tones playing on repeat), in % of one core:

| Gap | Tracks/s | main | analyzer | engine | UI | Load average |
|---|---|---|---|---|---|---|
| none | 66 | 7.6 | 13.4 | 2.3 | 3.3 | 0.9–4.9 |
| 100 ms | 9.9 | 1.7 | 2.4 | 1.6 | 1.0 | 1.3–3 |
| 200 ms | 5 | 1.2 | 1.3 | 1.6 | 1.0 | 2.1–2.7 |

  Main idles at about 0.75% in this setup, which includes `perf-browse`'s own polling.
**Consequences.**
- A library of short files takes longer to analyze: the 20,000-track fixture takes about 67 minutes instead of 5.
- Real songs never reach the cap: 4-minute MP3s ran at about 1.3 a second (ADR-468).
- For the maintainer: confirm the trade of time for CPU.

## ADR-537 — Idle playback: nothing renders for a hidden page; summed over processes, the budget still fails

**Context.** testing.md §8: idle CPU while playing, no visualizer, < 2% of one core. ADR-468 read engine 1.9–2.3% and UI 2.7–3.0% on a busy machine, with a short clip restarting and a rAF meter running in the UI. Measured again here with Tones, a 180 s song, on repeat (ADR-538), the waveform seek bar showing.

What each process does every second while a song plays and nothing animates (per-thread CPU from `/proc`, and a trace over a plain DevTools connection):
- **Engine.** The audio render thread takes 11.5–12.5 ms a second. It runs the graph: the decks, the always-on limiter (security.md §8), the ceiling, three analysers and the tap. Output and media threads add about 2 ms each, the page's own thread 1–2 ms (position reports every 200 ms, a report to main every 5 s). Chromium's audio service adds about 3 ms.
- **UI, shown.** The main thread takes 5.5–6.5 ms a second. Over 10 s, 66 port messages cost 26 ms, about 0.4 ms each (zod, then React rendering the seek bar), and 23 frames cost 20 ms.
- **UI, wasted.**
  - Each deck report was parsed as a preview message too. That parse fails, and zod's failure path builds an error object.
  - While the page was hidden, every position report still rendered the seek bar.
  - A window started in the tray (`window.startMinimized`) was never shown, yet Electron reports its page as visible and paints it (`paintWhenInitiallyHidden` defaults to true). Without anyone seeing it, it kept rendering, compositing and using the GPU process.

No CSS animation, timer or rAF loop runs while nothing moves.
**Decision.**
- The UI parses each engine message with the schema of its `type` only.
- While `document.hidden`, a deck report that moves only the position is held; the latest held one is applied when the page shows. Any other change (track, play state, volume, loop…) goes through at once (`onlyPositionMoved`, `src/renderer/stores/player.ts`).
- A UI window started in the tray is made with `paintWhenInitiallyHidden: false`, so its page is hidden until shown.
- **Not changed.**
  - The engine graph: the limiter is a security rule, the tap makes gapless joins, and the analysers feed visualizers and tests. Connecting them on demand would save about 1 ms a second of the audio thread and change their first frames.
  - The 200 ms position reports: a seek bar that moves less often looks different.
  - The session anchor: no measurable cost.
- **Measured** without DevTools (`perf-browse idle`'s untraced runs; medians of 6 × 10 s, % of one core):

| | engine | UI | audio service | main | GPU | Sum | Load average |
|---|---|---|---|---|---|---|---|
| Shown, before | 1.70 | 0.70 | 0.35 | 0.30 | 0.20 | 3.25 | 8.2 |
| Shown, after | 1.80 | 0.90 | 0.40 | 0.25 | 0.20 | 3.55 | 4.9 |
| In the tray, before | 1.70 | 0.60 | 0.35 | 0.25 | 0.30 | 3.20 | 4.5 |
| In the tray, after | 1.70 | 0.15 | 0.30 | 0.15 | 0.00 | 2.30 | 2.8–4.3 |

  The shown rows differ by less than their spread: single rounds of the UI ranged from 0.6 to 1.3.
- **Measured again** with the committed `perf-browse idle <userData> 4`, at load average 1.8–3.6. Medians of 4 × 10 s, % of one core:

| | engine | UI | audio service | main | GPU | Sum |
|---|---|---|---|---|---|---|
| Playing, through Playwright | 1.69 | 0.8 | 0.4 | 0.3 | 0.3 | 3.5 |
| Paused, through Playwright | 1.3 | 0 | 0.4 | 0 | 0 | 1.7 |
| Shown, no DevTools | 1.5 | 0.9 | 0.3 | 0.2 | 0.2 | 3.1 |
| In the tray, no DevTools | 1.6 | 0.1 | 0.3 | 0.1 | 0 | 2.1 |

  Through Playwright, the UI's main thread took 5.0 ms a second while playing (script 2.6, style 0.2, layout 0.3); before these changes it took 4.5 (ADR-538's first run).
**Consequences.**
- **Per process,** idle playback meets < 2% of one core. The engine is the highest, at 1.7–1.8.
- **Summed over Nusic's processes,** it does not: 3.3–3.6 shown, 2.3 in the tray. The engine and Chromium's audio service, about 2.1 of that, run whatever the UI does.
- testing.md §8 doesn't say which reading applies. Rule 7's safer reading is the sum, so the criterion stays **failing**; this is a choice for the maintainer.
- **Paused,** the engine still takes 1.3% of one core: the audio context keeps rendering silence through the graph. That is outside this budget and unchanged here. Suspending the context while paused would save it, but a resume could then delay the first sound (testing.md §8, click → audio). For the maintainer.
- Opening Nusic from the tray now paints the page when it shows, not before. The window's background color matches the theme's surface, so there is no white flash, but the first frame can come a moment later. `[manual]`: start in the tray, open it, check it appears at once.
- `[auto]`: `player.test.ts` (the hold and the type dispatch).

## ADR-538 — How idle playback is measured: a real song, and no DevTools for the tray

**Context.** Two flaws in how `perf-browse` measured playback CPU:
- **The song.** It played the first fixture clip, a few seconds long, on repeat. Every restart loaded, decoded and announced a track, which is not idle playback.
- **The tray.** A window sent to the tray (`hide()`) measured *more* than a shown one. The cause is Playwright: it turns on DevTools focus emulation (`Emulation.setFocusEmulationEnabled`), which keeps the page visible and compositing at the display's rate while hidden. In the trace the cc scheduler ran at 240 Hz with nothing to draw, about 4% of one core across the renderer and GPU processes. A bare Electron window shows the same under Playwright and is quiet without it.
**Decision.**
- `perf-browse` adds "Tones", the generated 180 s seek fixture (changing tones), for `analysis`, `stage-viz` and `idle`, played on repeat. `stage` and `skins` still play from the library they are given, as they did (the 20,000-track fixture's clips are a few seconds long).
- New mode `perf-browse idle <userData> [rounds]`. Each reading is per process, % of one core, the median of `rounds` × 10 s:
  - Through Playwright: Tones playing, then paused. Each reading adds the UI's main-thread time (Chromium's TaskDuration, Script, RecalcStyle and Layout, in ms per second).
  - Then, on Linux, with no DevTools attached: the dev build is started with `--play Tones`, once shown and once in the tray (`window.startMinimized` in the scratch profile). Start-up gets 35 s to settle, then each process's CPU is read from `/proc`.
- `analysis <userData> [s]` can stop after `s` seconds, and prints what is still pending.
**Consequences.**
- Figures taken through Playwright for a hidden window, or for one on another workspace, overstate it; ADR-537's tray figures come from the untraced runs.
- The untraced runs need Linux. Elsewhere, measure the tray by hand with the OS's process monitor.
- Untraced figures still depend on the machine's load, so each is recorded with its load average.

## ADR-539 — Stage, visualizers, skins and the waveform, measured again in one core's terms

**Context.** ADR-468 found every CPU figure `perf-browse` printed before it to be a share of all 8 cores, 8× too low: ADR-476 (visualizers), ADR-486 (waveform), ADR-491 (skins) and Stage's. Measured again on 2026-12-19 with the corrected tool, at a quieter hour than ADR-468. The machine: 8 cores, 240 Hz display, AMD GPU, other agents' work still running (load average given per run). Built from this branch, before the Milkdrop and Webamp work.

How to read the figures:
- `stage`, `stage-viz` and `waveform` measure frames with a rAF loop that runs at the display's 240 Hz, and that loop is in their CPU figures: 4–9% of the UI. Their "closed", "none" and "off" rows are the baseline to compare against. `skins` runs no loop.
- CPU is % of one core; frame work is p50 / p99 / max in ms; a late frame is one over 1.5 times the median interval.
- `stage` and `skins` play the 20,000-track fixture, whose clips last a few seconds. Stage's lyrics run and the skins repeat one clip, so it restarts every few seconds; Stage's covers run plays through the library. Their figures include those restarts and track changes. `stage-viz` and `waveform` play songs of 180 s and 90 s.
**Decision.** Record these figures and change nothing here. No budget is loosened.

- **Stage** (`stage <20k analyzed profile> 1440x900`, load average 1.8–2.6). The lyrics run is the stress case: a word every 20 ms. The covers run changes cover every 2 s.

| | fps | Late / 10 s | Work p50 / p99 | UI | GPU | main | engine |
|---|---|---|---|---|---|---|---|
| Lyrics, Stage closed | 238 | 13 | 0.4 / 4.3 | 9.1 | 2.2 | 1.3 | 2.1 |
| Lyrics, Stage open | 238 | 21 | 0.7 / 7.2 | 28.3 | 19.4 | 5.4 | 2.2 |
| Covers, Stage closed | 238 | 8 | 0.3 / 1.3 | 7.4 | 2.6 | 2.9 | 2.3 |
| Covers, Stage open | 238 | 10 | 0.6 / 2.1 | 17.4 | 20.8 | 5.1 | 2.2 |

- **Visualizers in Stage** (`stage-viz <userData> 2560x1440 <all seven>`, `visualizer.maxFps` 144, load average 2.5–3.4). The display held 238 fps with each kind, so ADR-476's `[local]` criterion (≥ 60 fps at 1440p) still holds:

| Kind | Backend | Draws / s | Late / 10 s | Work p50 / p99 / max | UI | GPU | engine |
|---|---|---|---|---|---|---|---|
| none | — | 0 | 82 | 0.4 / 11.8 / 58 | 9.6 | 2.5 | 1.7 |
| bars | canvas2d | 132 | 156 | 0.8 / 11.7 / 53 | 19.2 | 18.7 | 3.1 |
| mirrored | canvas2d | 142 | 50 | 0.5 / 6.2 / 34 | 18.0 | 18.4 | 3.0 |
| radial | canvas2d | 144 | 1 | 0.3 / 1.3 / 17 | 14.0 | 14.1 | 2.4 |
| oscilloscope | canvas2d | 144 | 13 | 0.7 / 2.1 / 24 | 19.2 | 19.3 | 2.5 |
| lissajous | canvas2d | 144 | 3 | 0.7 / 1.7 / 20 | 19.9 | 19.4 | 2.4 |
| spectrogram | webgl2 | 144 | 3 | 0.3 / 1.3 / 23 | 13.4 | 12.6 | 2.3 |
| particles | canvas2d | 144 | 1 | 0.3 / 1.3 / 20 | 13.1 | 12.7 | 2.3 |

  "none" and "bars" were measured first and had the most late frames. "none" draws nothing, so its late frames come from something else: the machine's load, or Stage still settling.
- **Skins** (`skins <20k analyzed profile>`, load average 3.4–4.2), UI / GPU, each reading 10 s starting 1 s after the change (the cover's first second of loading is in the bar figures):

| Skin | Playing, bar | Playing, Stage | Paused |
|---|---|---|---|
| cover | 3.8 / 0.7 | 7.8 / 14.6 | 0.9 / 0.2 |
| vinyl | 9.2 / 14.1 | 13.1 / 22.8 | 0.1 / 0 |
| cassette | 10.1 / 15.2 | 12.4 / 22.4 | 0 / 0.1 |
| cd | 9.5 / 17.4 | 10.7 / 23.3 | 0.2 / 0.3 |
| minimal | 4.0 / 1.6 | 10.0 / 20.9 | 0.3 / 0.4 |

- **Waveform seek bar** (`waveform <userData> 5`, load average 2.9–4.2), medians of five rounds, off → on:

| | Work p50 / p95 / p99 | Busy (ms/s) | Style + layout (ms/s) | Late of ~2,390 | UI |
|---|---|---|---|---|---|
| Bar | 0.3/0.4/1.0 → 0.2/0.4/1.0 | 30.9 → 30.0 | 0.4 → 0.5 | 1 → 1 | 5.0 → 4.9 |
| Stage | 0.3/0.6/1.5 → 0.3/0.6/1.4 | 44.3 → 44.7 | 1.2 → 1.5 | 1 → 1 | 7.1 → 7.1 |

**Consequences.**
- ADR-476's frame-rate criterion holds. Its CPU column, and ADR-491's table, are replaced by the figures here.
- The waveform still adds no measurable cost (ADR-486).
- A turning skin (vinyl, cassette, CD) playing in the bar costs about 9–10% of one core in the UI and 14–17% in the GPU process, at 240 Hz. That is about 25% together, where ADR-491 recorded "about 3%". There is no budget for it, but it is a large share for a small picture, so it is flagged for the maintainer; a lower frame rate for the turning would cut it. A display at 60 Hz would cost less: not measured.
- A visualizer in Stage costs 13–20% of one core in the UI and as much again in the GPU process at 144 draws a second, a 240 Hz display and 1440p.
- Not measured: Windows, a 60 Hz display, an idle machine.

## ADR-540 — Settings files and backups set profile values as a profile import does

**Context.** The Phase 6 review found `backup.importSettings` wrote a settings file's profile values with only `checkedValues` (known, visible, in scope, valid). A shared settings file could therefore bind a key to `downloads.start` with its own link or to `tools.clearPath`, and set hearing protections, which security.md §7 and ADR-430 forbid for a file from elsewhere. ADR-372 calls the backup archive untrusted too, and its profile entries (and, for an archive without them, its settings file's profile values) took the same path.
**Decision.**
- A settings file's profile values go through `importedProfileSettings()` after `checkedValues`: key bindings keep arguments only for UI and engine commands, and `hearing.*` values are left out, so the profile in use keeps its own.
- The safer reading for restores: each profile entry of an archive, and the profile values an archive without entries writes to Default, are read the same way.
**Consequences.** A user's own backup loses key bindings that pass arguments to main commands and its hearing settings, as a profile export and import already did (ADR-430). Library values and an archive's app values are unchanged: the first never reaches main commands or hearing, and the second is replaced only after the native restore question (ADR-372).

## ADR-541 — Safe mode turns off every integration, scrobbler and the update check

**Context.** ADR-412 asked integrations built later to set `offInSafeMode`. The Phase 5 review found Discord, track notifications, the now-playing file and both scrobblers without it, so main's "integrations off" log line in safe mode wasn't true. Of the network services onboarding asks about (ADR-512), MusicBrainz, LRCLIB, SponsorBlock and `import.search` had it; the update check didn't.
**Decision.**
- `integrations.discord`, `integrations.notifications`, `integrations.nowPlayingFile`, `scrobble.listenbrainz`, `scrobble.lastfm` and `updates.check` read as off in safe mode. As ADR-412 says, the stored values are kept and come back with a normal start.
- `tools.autoUpdate` too (phase review): in safe mode a newer yt-dlp is not fetched in the background. The daily tool check still runs and only notifies, as with the switch off.
- Not flagged: `network.offline` (off would be less safe), `updates.prerelease` and `updates.installOnQuit` (nothing happens without the check), and the LAN remote, which is off at every launch and asks natively before it starts.
- A store test holds every boolean of the integrations and scrobbling categories, every dashboard integration and network service (ADR-544), every onboarding privacy switch and `tools.autoUpdate` to `offInSafeMode`, so the next one added fails it until flagged.
**Consequences.** In safe mode no scrobble is sent, Discord isn't told and no update is looked for. Songs played in safe mode aren't queued for scrobbling, as with the switch off; ones queued before wait for a normal start. Spotify and AcoustID have no switch of their own: Spotify sends only on a user's import, and AcoustID runs under `tags.autoTag`, already flagged.

## ADR-542 — The update install runs the installer and nothing else

**Context.** The Phase 5 review read electron-updater 6.8.11's `NsisUpdater.doInstall`: when the installer fails to start, it runs `elevate.exe` from the app's resources on EACCES or UNKNOWN, and calls `shell.openPath(installer)` on ENOENT. ADR-522 said dropping `isAdminRightsRequired` kept `elevate.exe` from running, which missed the first fallback; the second opens a file outside library roots (security.md §2) by whatever the OS associates with it. ADR-523 and security.md §3 allow the installer by absolute path only.
**Decision.**
- The updater instance's `spawnLog`, through which electron-updater starts every process except the AppImage's `mv` and new file (`execFileSync`), is replaced as `httpExecutor` is (ADR-521). It runs only the downloaded installer (`installerPath`); anything else is refused. Any failure, a refusal included, is rethrown with the code `NUSIC_INSTALL_FAILED`, which matches neither fallback, so electron-updater only logs it through its error event.
- `Installer.install()` is now asynchronous and waits for the installer's start. Restart to update quits only once it has started; otherwise Nusic stays open and says the install failed (`error.updates.installFailed`). An install at quit can't wait, so its failure is only logged.
- Unit tests run electron-updater's own NSIS install on a file that can't start (EACCES on Linux, as on Windows' UNKNOWN or EFTYPE) and on a missing one (ENOENT), with a planted `elevate.exe` in `process.resourcesPath` and a stub `shell.openPath`: neither runs, and `install()` answers false. Without the wrapper both fail.
**Consequences.** One more internal of the pinned 6.8.11 is relied on (`spawnLog`, `installerPath`); the tests fail if a version renames them. Nusic's NSIS build is per-user (`perMachine: false`), so its installer starts without elevation. An install the user put in a folder that needs admin rights can't update itself: Nusic says the install failed and the release page still has the installer. Nusic never elevates. Corrects ADR-522 and narrows ADR-523's exception.

## ADR-543 — A classic skin whose copy is missing is cleared at startup

**Context.** The Phase 5 review found backups leave classic skins out (`userData/skins`), so a restored `appearance.classicSkin` can name a skin that isn't on this computer. The frame then serves nothing and the classic skin shows the cover, with Settings naming a skin that doesn't exist. Two fixes were offered: clear the setting when its file is missing, or archive the skins and re-run the import checks on restore.
**Decision.** The lazy one. Each start, once main has wired its commands (well after a staged restore is swapped in), `appearance.classicSkin` is set to none when `userData/skins/<id>.wsz` isn't there (`hasSkin`). That covers a restore and a copy removed by hand. Skins stay out of the archive.
**Consequences.** After a restore on a new computer, the user imports the `.wsz` again; `appearance.skin` stays `classic`, which shows the cover until then, as it did before any import. Archiving skins would add a second untrusted-zip path inside the restore for a file the user still has; it can come later if users ask. The backups E2E restores an archive naming a skin that isn't there and finds the setting cleared.

## ADR-544 — The privacy dashboard lists every network service a switch, account or page turns on

**Context.** §5.7 asks the privacy dashboard for each integration's on/off state, what it sends and when it last connected. ADR-377 listed only Discord, notifications and the now-playing file and left network services for 6.6 or 7.6; neither added them (Phase 5 review).
**Decision.**
- An "Online services" section after Integrations lists MusicBrainz, LRCLIB, SponsorBlock, `import.search`, ListenBrainz, Last.fm, Spotify, Deezer, AcoustID, the update check and the LAN remote (`NETWORK_SERVICES`, src/shared/integrations.ts; `serviceText` is in main, so E2E specs that import the shared file don't load the settings registry). Not rows: downloads and link look-ups through yt-dlp, tool downloads and checks from GitHub and gyan.dev, and remote thumbnails. Each follows a user's action in the import sheet or Download tools, has no switch of its own, and is in Network Activity and the hosts table below. Each row has the integrations' shape: name, what it sends, on or off, when last used, and a Settings button.
- **Words.** A service with a switch is named and described by that setting's own label and description, the strings Settings and onboarding's privacy step show; a unit test holds every onboarding choice to it. AcoustID is the tag editor's auto-tag switch (`tags.autoTag`), whose description names AcoustID. Spotify, Deezer and the LAN remote have no switch: their pages' texts (`spotify.sends`, `sources.deezer.sends`, `remote.intro`), and the button opens Import or Remote.
- **On.** The setting; for Spotify, connected; for the remote, running; Deezer, which reads a playlist only when one is pasted, is always off.
- **Last used.** The newest `net_log` row of its purposes: `musicbrainz` and `cover-art`, `lyrics`, `listenbrainz`, `lastfm`, `spotify`, `deezer`, `acoustid`. SponsorBlock's are yt-dlp rows with `sponsor.ajay.app`. A YouTube search now logs `yt-dlp-search`, not `yt-dlp`, so a pasted link or a clip preview doesn't count; Find music's searches do, as they send the query to YouTube the same way. The rate budget's replay at launch (ADR-111) reads both purposes. The update check shares its purpose and host with tool version checks, so it shows the later of `updates.json`'s last try (answered or not) and the last `update-download` row. The remote shows its devices' newest `lastSeenAt` (it serves, it doesn't request).
**Consequences.** `privacy.get` now reads the remote's and the updater's state, both kept in memory. backups.spec.ts checks all eleven rows, a row's last request and its switch. The rows carry no `data-ui` yet: the selectors test needs a THEMING.md row for `privacy-online` first, and another branch owns that file.

## ADR-545 — Prompts drawn in the page show with no theme or stylesheet

**Context.** security.md §7 lists remote pairing and consent screens among the prompts no theme may hide or disguise. The Phase 5–7 reviews found two drawn in the page, so themeable: the remote pairing code (a QR code, which a native dialog can't show) and onboarding's privacy step, which "Run setup again" reaches at any time. ADR-415 rejected a closed shadow root for prompts: its host stays in the document, so an ancestor's `display: none`, `opacity`, `filter` or an overlay still applies.
**Decision.**
- While either shows, the theme engine applies none of what a theme or the user brings: the default theme's tokens, no dynamic color, no theme pack images, no theme CSS and no user stylesheet (`useUnthemed`, src/renderer/theme/engine.ts). It is applied in a layout effect, so the first frame that shows the prompt is already plain; when the prompt goes, the theme comes back. The user's own type settings (font, size, density), which are checked settings rather than CSS, stay.
- The pairing dialog is unthemed while a code shows; onboarding only on its privacy step, not the steps around it (the theme step previews themes).
- security.md §7 names this as a third way, beside native dialogs and the shadow root.
- `custom-css.spec.ts`'s hostile theme and stylesheet are live while a pairing code and the privacy step show: each is visible, the default theme's tokens are in force, the stylesheet's overlay is gone, the plain-HTTP warning has a color that shows, and the theme is back after. With `useUnthemed` disabled the test fails.
**Consequences.** The window flips to the default look while a pairing code or the privacy step shows. A shadow root was not chosen: it guards against selectors, not ancestors and overlays. The remote's bar on every view (security.md §6) is a status, not a prompt, and stays themeable.

## ADR-546 — The last untested prompts: local sources, restore, a stale portable lock

**Context.** The Phase 5 review found three native prompts the hostile-theme test didn't trigger: turning on local sources, restoring a backup, and taking over a portable library's stale lock. The last is asked with `showMessageBoxSync` at startup, before any window and before a test can stub dialogs. It also found `drop.files`, `privacy.get` and `updates.get` without router tests.
**Decision.**
- The hostile-theme test now asks for local sources and cancels (the setting stays off), exports an archive and asks to restore it, and starts with a portable library whose lock another computer left an hour ago.
- For that start, test builds read `NUSIC_TEST_STARTUP_ANSWERS` (button indices, in order, then each question's Cancel), which replaces `dialog.showMessageBoxSync` and keeps each question in `globalThis.startupAsked`. Release builds never read it, as `NUSIC_TEST_SAFE_OFFER` (ADR-413). The test checks the stale-lock question is native with Cancel as its default, that Cancel leaves the other computer's lock as it was, and that the hostile stylesheet is live once the window opens.
- Router tests: the three channels answer only the UI's main frame on an allowed origin; `privacy.get` and `updates.get` take nothing; `drop.files` takes 1 to 100 paths of at most 4,096 characters and drops other keys.
**Consequences.** Every prompt in ADR-415's inventory is triggered under the hostile theme and stylesheet.

## ADR-547 — Requests the UI may make either read or say why they change state

**Context.** CLAUDE.md: every user action is a command. The Phase 5 review asked for the converse: nothing the UI window can ask main to do should change state outside the command registry, unless there is a reason.
**Decision.** A unit test (router.test.ts) lists every request open to the `ui` window in one of two lists. Reads, including those that fill a derived cache (a waveform, a cover's palette, a spectrogram) or ask a service for the page's view of it (Spotify's and ListenBrainz's playlists, the tag editor's lookup). Writes, each with its reason: `commands.dispatch` (how commands run), `settings.set` and `settings.reset` (every option is a `defineSetting`; the store checks each value and refuses hidden ones), `drop.files` (only the preload can turn dropped files into paths; main asks natively first), `scrobble.signIn` and `spotify.signIn` (they carry a token or Client ID for the secret store, and a command's arguments can be saved in a key binding). A request in neither list, or listed but not open to the UI, fails the test.
**Consequences.** Adding a UI request means deciding which it is, in review. The test can't see what a handler does: a request filed as a read that writes would pass. The mini player's requests are reads, but for `commands.dispatch`.

## ADR-548 — A theme pack's SVG may refer to nothing outside itself

**Context.** The Phase 6 review couldn't find a test that an SVG in a theme pack can't load a remote `<image>` or `<use>`. The pack check refused script in SVG (ADR-391's text checks), not references. Chromium draws an SVG used as a CSS image in its secure static mode, which loads no external resource, and the UI's CSP allows images only from the app and `nusic-media:`; neither was tested for packs.
**Decision.** The safer reading: the pack check also refuses an SVG with an `href` or `src` attribute (any prefix, non-ASCII ones too, `<?xml-stylesheet?>` included) whose value isn't a `#fragment`, a CSS `url()` that isn't a fragment, `image()` or `image-set()`, `@import`, or any backslash (a CSS escape could spell any of those in a `<style>`). So `http:`, `https:`, `//`, `data:`, `file:` and relative references all go; `url(#g)` and `<use href="#a">` stay. Refusals are `script`, whose message now names SVG references. Unit tests cover eleven ways to refer out and an editor's SVG with fragment references that must pass. The check runs wherever packs are read: import and a backup's restore.
The script check's element prefixes now take non-ASCII names too (`<ñ:script>`), which ADR-391's ASCII-only pattern missed.
**Consequences.** A pack whose SVG embeds a bitmap as `data:` is refused; the bitmap can ship as its own PNG. Themes imported before this aren't re-checked; their SVGs are still drawn only as images. THEMING.md's pack rules should say so (another branch owns that file).

## ADR-550 — Floors under the drift and the pulse, as under the turn (p567 review)

**Context.** The Phase 6 and 7 reviews found that a theme could set `--dur-drift` (Stage's full-window backdrop drift) or `--dur-pulse` (the import sheet's pulse, an unknown progress's sweep) to 1 ms. With `--stage-blur: 0` and a clear `--stage-scrim`, a pack could swing a sharp cover across the window about ten times a second (security.md §8). ADR-491 had put a floor only under `--dur-spin`.
**Decision.** The same floor, in the rule that uses the token: `max(var(--dur-drift), 20s)` and `max(var(--dur-pulse), 0.6s)`, each with a Stylelint exemption comment, as Skin.module.css does. A theme can slow them, never speed them past the floor: a 20 s sweep is half the default 40 s; 0.6 s is half the default pulse. THEMING.md says so.
**Consequences.** `stage.spec.ts` checks the drift's real length with `--dur-drift: 1ms`; `motion.spec.ts` sets every `--dur-*` token to 1 ms, plays every looping rule in the window's stylesheets on a probe, and requires 600 ms of each (20 s of the drift), and that the four loops (drift, pulse, sweep, spin) are found. A rule that sets only `animation-duration` (the skins' parts, named elsewhere) counts as a loop unless it sets a finite count (view transitions' pseudo-elements aside: the browser runs those once a navigation). A new looping animation in the window's stylesheets without a floor fails it.

## ADR-551 — Nothing in a theme pack moves (security.md §8 binds packs) (p567 review)

**Context.** A pack's `custom.css` passed the user stylesheet's check (`cssProblem`), which limits imports, URLs, escapes and script but not motion: a pack could declare any `@keyframes`, or run the app's own keyframes at 1 ms. No ADR said whether §8 ("nothing flashes faster than 3 Hz") binds pack CSS. The safer reading: it binds everything a pack brings, since the user didn't write it and may not read it. That also covers a pack's pictures: an animated PNG or WebP, or an SVG with SMIL or CSS animation, as the background covers the window as surely as keyframes.
**Decision.**
- `themeCssProblem` (css.ts) is `cssProblem` plus `motion`: the text says `animation` or `keyframes` anywhere (vendor prefixes and comments included), or a `url()` holds a `data:` image (it could be an animated GIF, APNG, WebP or SVG, whatever its type says, since Chromium sniffs). Checking text, not parsed CSS, follows ADR-410: what can't be hidden from a regex can't be hidden. A comment that says "animation" is refused too: the price of a check that spelling can't get past (`cssProblem` already refuses escapes).
- `moves()` (`src/main/themes/still.ts`) also refuses an animated PNG (`acTL` before the image data), an animated WebP (`ANIM`, `ANMF`, or VP8X's animation flag) and an SVG with `<animate…>`, `<set>`, `animation`, `keyframes` or an embedded `data:` image, read as its stylesheets read it: comments and CDATA markers dropped (they split a word), character references decoded, and any backslash (a CSS escape, `anim\61tion`) refused outright. JPEG can't move.
- Where: `importPack` runs `moves` on every file after `readPack` and refuses with `error.themePack.motion`; `loadCss` uses `themeCssProblem` whenever a theme's stylesheet is read (so a pack already imported, or restored from a backup, loses its stylesheet if it moves); the IPC boundary (`UserThemesSchema`) takes theme CSS through `ThemeCssSchema`.
- Your own stylesheet keeps `cssProblem` only: what it does is your choice.
**Consequences.**
- The check belongs in `readPack` (pack.ts), so a backup's packs (which go through `readPack` alone, `backup/archive.ts`) get it too; pack.ts was another branch's during this fix, so `importPack` runs it for now (a `ponytail:` comment marks it). Until it moves, a restored pack's animated image would show. **For the orchestrator:** after merging, call `moves` in `readPack` and drop it from `importPack`.
- Packs that inlined a `data:` texture must ship it as a file (`assets.grain`), which is what assets are for.
- What this bounds is animation. A stylesheet can still react to what the app changes, and that is as fast as the app changes it: `--progress` on the skins is posted every 200 ms (at most 2.5 flashes a second, whatever `sin()` makes of it), but a pack could paint the whole window from fast-changing state, such as word-synced lyrics' current word, at the rate the words come. A text check can't close that without refusing most of CSS; it is recorded for the maintainer (STATUS.md), and §8's measured tests cover the built-in themes only.
- Unit tests: `css.test.ts` (what passes and what is refused, and that `cssProblem` passes the same text) and `still.test.ts` (each image format, and `importPack` refusing a strobing stylesheet and an APNG, keeping nothing).

## ADR-552 — Stage's art and visualizer change at most every 600 ms, from any source (p567 review)

**Context.** The Phase 7 review: Stage's 1024 px art swapped at once on every track change, and through the placeholder while the next song's details loaded (cover, placeholder, cover). The backdrop had a 600 ms hold (ADR-443); the art in front had none. Held keys repeat (the keymap guards only `view.toggleStage`), so a held Ctrl+Right or Ctrl+Left, or V (`view.nextVisualizer`, which swaps the full-window visualizer, Milkdrop's opaque canvas included), changed the window at the key-repeat rate; media keys and the remote can burst too.
**Decision.** Rate-limit the picture, not the keys, so every source is covered: `useHeld(value, SWAP_HOLD_MS)` (ui/motion.ts) shows a new value at most once every 600 ms, the backdrop's hold (now the same constant), and keeps what shows while the value is `undefined` (loading). Stage's art and skin take the held cover; each visualizer (Stage and bar) takes the held kind. The settings and the queue still change at once; only what is drawn waits, and catches up within 600 ms of the last change. The keymap's repeat guard is unchanged: skipping fast is still allowed, and the bar's small art is not a flash area.
**Consequences.** At most 1.7 swaps a second, so under 1 flash a second (a flash is two opposing changes). A visualizer chosen in Settings may appear up to 600 ms late if another changed just before. `stage.spec.ts` skips 40 times about every 45 ms and presses V six times 250 ms apart, logging every change to the art and the visualizer's kind: each change after the first comes at least 600 ms after the one before, at least two happen, and the art never shows the placeholder. With the hold at 0 it fails (tested).

## ADR-553 — The classic skin's flash test runs on a fixed clock (p567 review)

**Context.** The Phase 7 review: `classic-skin.spec.ts` sampled the playing skin from the screen for 3 s and passed with more than 10 captures, about 3 a second: below Nyquist for Webamp's 4.5 Hz marquee or any flash over 3 Hz, so a flashing skin could pass.
**Decision.** Step it, as `skins.spec.ts` steps CSS animations and Milkdrop's frame steps its own clock (ADR-478). In non-release builds the skin frame wraps `setInterval` before Webamp starts; `nusicSkinFrameDebug.fix()` stops intervals, CSS animations and the UI's messages from following the wall clock, and `step(ms)` runs each interval that falls due, moves each animation on, and advances the song's time while it plays. The test steps 90 times at 30 fps, capturing after each step and two frames, and counts flashes in the skin and each quarter as before (≤ 3 a second). It also requires the marquee to have stepped exactly 13 times (3 s of 220 ms), proving Webamp ran on the clock, and then adds a patch over the skin that turns black and white every 100 ms on the same clock: the same measure must find more than 3 flashes a second, so a too-fast animation fails it.
**Consequences.** The series is 30 fps whatever the machine's capture rate (CI included); a skin's motion between frames finer than 33 ms isn't seen, as in `skins.spec.ts`. A Webamp update that drives motion by `setTimeout` or `requestAnimationFrame` instead of `setInterval` would escape the clock: the 13-step check fails first if the marquee moves to one. The hook stays out of release builds (`fuses:check`).

## ADR-554 — The contrast check covers Stage's scrim over the worst covers, and the waveform (p567 review)

**Context.** The Phase 6 review: `CONTRAST_PAIRS` (ADR-384) predates Phase 7, so a theme could make Stage unreadable (a thin `--stage-scrim`, or text that only works on its panels) or the waveform's played part invisible, and the editor would say all is well. ADR-443 measured Stage's text over white and black covers once, by hand.
**Decision.**
- New pairs: `--text-0`, `--text-1` and `--accent` (the bar's lit buttons, which Stage shows) on `--stage-scrim` over white and over black (text, 4.5:1); `--waveform-played` as a UI mark (3:1) on surfaces 0–2; and `--waveform-played` and `--focus-ring` (marks) on the scrim over white and black. A pair's `over` may now be `white` or `black` (`Under`), Stage's worst covers, which no theme sets; the editor shows them by those names.
- Text and marks passed in every built-in theme as they were; the accent did not (Paper's 3.29:1 over black, Vapor's 4.02:1 over white, Oxide's 6.54:1 against AAA over white). Those three thicken their own scrim, the thinnest that passes: Paper 94%, Vapor and Oxide 85% (80% in tokens.css). Paper's Stage backdrop is all but flat; changing its accent instead would have changed the whole theme. The palette generator (editor's Generate, the desktop palette) now spells out `--stage-scrim` and `--waveform-played` as tokens.css has them and holds primary and secondary text, the accent and the focus ring against the scrim over both covers too, so what it makes still passes every pair.
- `tokens.test.ts` pins the threshold: `--text-1` at 3.89:1 on `--surface-3` is flagged with `min: 4.5`, at 4.62:1 it is not; and a 40% scrim fails text, accent, waveform and focus over white, none over black.
**Consequences.** A user theme that thins the scrim now shows contrast failures in the editor, as the cost ADR-443 named. Stage's muted text is `--text-1` there (ADR-443), so `--text-2` needs no Stage pair.

## ADR-555 — Nusic is MIT-licensed (decision #3)

**Context.** STATUS decision #3 left the repository unlicensed. The maintainer asked for a license that lets anyone use Nusic, or build their own app from it, for free, with credit.
**Decision.** The MIT License (`LICENSE`, `"license": "MIT"` in package.json and the lockfile's root entry). Copyright holder: the maintainer's GitHub handle, guy5116. MIT is the shortest common license that grants use, modification and redistribution and requires only that the copyright and license notice travel with copies.
**Consequences.** MIT also allows commercial use and closed-source forks; a license that forbids those would not be open source. The deb and pacman packages now carry `MIT` in their metadata. Third-party packages keep their own licenses, listed on the About page; the Milkdrop preset question (decision #15) is unchanged.

## ADR-556 — No Milkdrop preset has clear terms, so none ship and Milkdrop isn't offered (decision #15)

**Context.** STATUS decision #15, answered 2026-12-19: keep the presets that have clear licenses and credit them. Nusic shipped `butterchurn-presets`' main pack, 100 community presets (ADR-479). The package's MIT licence is its packager's (Jordan Berg); the presets are their authors' work.
**Decision.**
- **The rule.** A preset ships only if its author or rights holder gave it an explicit licence or public-domain dedication, or it is part of a release whose licence plainly covers the preset files. Free downloads, forum posts and a curator's or packager's licence claim for other people's work don't count; when in doubt, it is left out. `docs/milkdrop-presets.md` has the evidence for all 100.
- **The outcome: none qualify.** MilkDrop 2.25c's BSD release holds no presets (its installer copies them from a local Winamp install). MilkDrop 1.04b's source zip bundles 436, two of them in the pack, but its licence names only Nullsoft's source code, and its docs credit the presets to their own authors. projectM's preset repositories say the presets have no licence and only "assume" public domain; Debian's blanket LGPL line is a packager's. No author's licence was found.
- **What ships.** `src/viz/presets.ts` imports nothing, so no preset, nor `butterchurn-presets` or its babel-runtime and core-js, is in the build (the frame's script drops from about 1 MB to 330 KB). `MILKDROP_PRESETS` is 0.
- **How Milkdrop degrades.** `OFFERED_VISUALIZERS` drops `milkdrop`, and both visualizer settings take their schema from it: Settings lists every other kind with a note saying why Milkdrop is missing (`settings.milkdropUnavailable`), a profile that stored `milkdrop` reads the default (none), and setting it is refused. `V` cycles past it. The preset and cycle settings are `unlisted` (a new flag: Settings and the palette skip them; they stay sent to renderers and backed up, so a profile keeps them), and a stored preset past the last reads as 1. `]` and `[` do nothing, and neither the palette nor Keyboard shortcuts offers them (`when: '!always'`; Shortcuts now leaves out any command whose `when` can never hold).
- **Kept for later:** the `nusic-viz://` frame, butterchurn, the limiter and their tests. The frame's isolation E2E still runs; the two E2E tests that need a preset to draw skip, and a new one checks the degraded state.
**Consequences.**
- For the maintainer: Milkdrop is gone from the product until a preset with clear terms is found, for example by asking its authors (Flexi, martin and others are reachable) or by writing presets for Nusic. `docs/milkdrop-presets.md` says how to add one and credit it.
- ADR-478's photosensitivity survey and ADR-479's 1–100 range now describe a pack that doesn't ship; the limiter still guards any preset added later.
- `butterchurn-presets` stays a devDependency only so a cleared preset's converted JSON can be imported; nothing from it is bundled. Dropping it changes the lockfile, which several branches touch, so it is left to the maintainer.

## ADR-557 — Hand-kept notices for what's inside Webamp's and butterchurn's built files (ADR-497)

**Context.** ADR-497's release blocker: the third-party notices give `webamp` a generic MIT text, because its npm package ships no licence file, and they miss what Webamp bundles into its one file, which no module id reveals. butterchurn's built file is the same.
**Decision.**
- `scripts/licenses-inside.json`, keyed by `name@version`, keeps what a package's own files can't tell: Webamp's licence from its repository at the `v2.3.1` tag ("Copyright (c) [2015] [Jordan Eldredge]", verbatim), and everything inside Webamp's and butterchurn's files, each with its licence and licence text:
  - **Packages**, with licence files from their npm tarballs at the exact version. Webamp holds 34 at pnpm paths (React, ReactDOM, Redux, JSZip, music-metadata, lodash and others; react-is at two versions); 2 more inside JSZip's own prebuilt file, pako 1.0.5 and setimmediate 1.0.5 (the versions JSZip 3.10.1's lockfile pins; that file also holds lie 3.3.0 and immediate 3.0.6, the same versions as the copies at pnpm paths, so their notices are already there); and its 2 workspace packages, ani-cursor 0.0.5 (MIT) and winamp-eqf 1.0.0 (ISC), at the versions its tag holds, which ship no licence file. butterchurn holds `ecma-proposal-math-extensions` (MIT, no licence file).
  - **Adapted code** (`adaptedFrom`): Webamp's own source says it took its FFT from WACUP's vis_classic (MIT, and Nullsoft's BSD notice in that file), its EQ spline from cubic-spline (MIT) and its fullscreen wrapper from react-fullscreen (MIT); its `setImmediate` fork is covered by setimmediate's notice. butterchurn's FFT is MilkDrop's `fft.cpp`, table for table, so it carries MilkDrop 2.25c's BSD notice (Copyright 2005-2013 Nullsoft, Inc.), which asks binary redistributions to reproduce it.
- `collectNotices` uses the kept text when a package has no licence file, and appends each inside entry's notice under a `--- name version: license ---` line (with the source it was adapted from). About still lists one row per shipped package; Webamp's row reads Webamp's licence and then 41 more.
- Tests read the installed files: the packages at pnpm paths in Webamp's source map must all be kept at their versions; the packages named without a version (its workspace packages, and the requires in JSZip's browserify map) must be the other kept packages; and every "Taken from" or "Adapted from" URL in its sources must be a kept `adaptedFrom`. butterchurn's webpack module comments must name its kept packages. An upgrade of either finds no kept entry and fails until its notices are kept again. `about.spec.ts` opens both notices.
**Consequences.**
- butterchurn's own notice was right but not whole: its MIT text (Jordan Berg) now comes with `ecma-proposal-math-extensions` and Nullsoft's notice. Its embedded photograph is ADR-558.
- The test finds adapted code only by a `// Taken from https:…` or `// Adapted from https:…` comment, and nested packages only by name. Code adapted without such a comment goes unseen (Webamp's `setImmediate` fork says "A Fork of the NPM module", and is covered by setimmediate's notice); the MilkDrop entry is from reading butterchurn's code.
- The licence texts were fetched by hand; nothing in the build goes to the network.

## ADR-558 — butterchurn's one photograph is left out of the build

**Context.** Checking butterchurn's notice (ADR-557) found that its built file embeds a 128×128 JPEG, the `clouds2` texture some presets sample. Its EXIF says a Canon camera took it on 2002-01-19; it is one of the textures MilkDrop shipped (projectM's texture pack keeps it with them), and nothing says who owns it or under what terms. butterchurn's MIT licence is Jordan Berg's, as with the presets (ADR-556).
**Decision.** Take the safer reading, as ADR-497 did for Webamp's base skin: a Vite transform (`scripts/butterchurn-texture.ts`) replaces every inline JPEG in butterchurn's module with the 1×1 GIF butterchurn already uses for its empty sampler. A unit test runs it over both installed builds and finds the one JPEG gone and no large inline image left.
**Consequences.** No preset ships, so nothing samples it today. A preset added later that samples `clouds2` gets a blank texture (WebGL may log an error for the size mismatch; it draws on).

## ADR-560 — Settings › Performance: every setting that makes Nusic lighter, in one place (decision #17)

**Context.** Answering decision #17 (the idle-CPU budget), the maintainer asked: "Can you add options so users can turn off specific features to lower performance for them". The registry gives each setting one `category`, and the Settings page draws one section per category, so the switches that save CPU, GPU, memory, disk or battery were spread over Window, Playback, Appearance and Library, each described by what it does rather than what it costs.
**Decision.**
- `SettingDef.performanceKey`: the i18n key of what turning the setting off (or down) saves, with the measured figure where there is one. The Settings page adds a **Performance** section, last, listing every non-hidden setting that has one, in registry order, each with its own control and that description in place of its usual one. It is the same setting, not a copy: one stored value; either control changes it, and both show "Changed from default" and Reset. In its own section it keeps its own description.
- Its rows carry `data-performance` instead of `data-setting`, so the palette's jump, themes (`setting`, THEMING.md) and tests still find one row per setting. The section is `settings-performance`. Search matches the label, the performance description or the word "Performance". The palette's **Go to Performance** (`settings/performance`) scrolls to it.
- Only a cost someone measured, or can see, gets a key. Defaults are unchanged: nothing a user has today turns off by itself. Four switches are new (ADR-561–564); the rest existed.

| Cost | Setting (default) | Off or down saves | Proof that it stops the cost |
|---|---|---|---|
| Stage and bar visualizers | `visualizer.stage`, `visualizer.bar` (none) | Bars: UI ≈ 13%, GPU ≈ 13% at 240 Hz; Milkdrop: frame ≈ 47% of a core, GPU ≈ 23% at 1440p (ADR-530, 539) | `visualizers.spec`: no rAF and no engine frames without one |
| Their frame rate | `visualizer.maxFps` (144) | Fewer draws; Milkdrop is posted one message per draw, so it follows | `visualizers.spec`: the cap limits draws |
| Stage's drifting background | `stage.drift` (on), new | ≈ 12% GPU and 10% of a core while Stage shows (ADR-561) | `stage.spec`: no animation on the layer |
| Turning skins | `appearance.skin` (cover) | ≈ 25% of a core at 240 Hz while playing (ADR-539) | `skins.spec`: turns only while playing and shown; the cover has no animation |
| Beat glow | `appearance.beatGlow` (off) | its engine frames | `visualizers.spec`: listens only while on |
| Everything that loops | `appearance.motion` (auto) | all of the above at once | `visualizers.spec`, `skins.spec`, `stage.spec`, `motion.spec` |
| Waveform seek bar | `layout.waveform` (on) | the peaks read and the chapter read (ffprobe) per song; too small to measure (ADR-539) | `waveform.test.ts` (new): no `waveform.get` while off |
| Blur and materials | `window.backdrop` (solid) | solid is already the lightest | `layout.spec` |
| Background analysis | `analysis.background` (on), new; `analysis.workers` (half the cores); `analysis.pauseOnBattery` (on) | no ffmpeg for the backlog (ADR-562) | `service.test.ts` |
| Folder watching | `library.watch` (watch), new | at 20,000 songs, ≈ 65 MB while starting, 10 MB after (ADR-563) | `watch.test.ts` |
| Gapless pre-decoding | `playback.bufferCapMb` (300) | 0 decodes nothing ahead | `gapless.spec`: no buffers at 0 |
| The engine while paused | `playback.keepEngineAwake` (on), new | ≈ 1.6% of a core while paused (ADR-564) | `engine.spec`: the context suspends |

- **Not in the section:**
  - Album-art color (`appearance.artColor`): off by default and chosen per theme from the sidebar's theme menu, so its row would have no control here; its cost is one 64 px thumbnail decode per song change and a 0.6 s color transition.
  - A theme's own blur (`--blur-1`, `--blur-2`: Vapor's popovers and dialogs): it costs only while one is open, and tokens are the theme's to set.
  - The paused engine's position reports and the 5 s report to main: they run only while playing (ADR-537).
  - The transcode cache (`playback.fallbackCacheMb`, 2 GB at most): it fills only with songs Chromium can't decode, and a smaller one trades disk for transcoding them again; it stays under Playback.
**Consequences.**
- Fifteen rows at the bottom of a long page; the palette entry and the search are the quick ways there. Registry order mixes visual and background costs; a new setting joins by adding a key.
- `keys.test.ts` checks every `performanceKey` exists; `layout.spec` pins the section's list, that a change in it shows in the setting's own section, and the palette route.
- Decision #17 is not answered by this: the budget's reading stays the maintainer's. These switches let a user trade features for cost.

## ADR-561 — Stage's drifting background has its own switch

**Context.** Stage's blurred art drifts on a 20 s+ CSS loop (phase-7 §7.1). Only reduced motion stopped it, which also stops every other animation.
**Decision.** `stage.drift` (profile scope, on). Off, the backdrop carries `data-drift="off"` and its layers keep only their fade-in: the blur stays, nothing loops. Reduced motion still stops it as before.
**Consequences.** With nothing else moving, Stage composites no frames for the backdrop. Measured with `perf-browse stage` (the 20,000-track library, 1440×900 on a 240 Hz display, % of one core, two runs each, load average 3–6; UI is the UI renderer):

| Stage open | Drift | UI | GPU | main |
|---|---|---|---|---|
| One song, fast synced lyrics | on | 25.5, 28.4 | 17.9, 19.7 | 5.3, 5.9 |
| | off | 19.7, 17.0 | 12.1, 7.3 | 3.9, 2.7 |
| The cover changing every 2 s | on | 16.2, 20.8 | 20.3, 25.1 | 6.5, 6.2 |
| | off | 12.6, 12.7 | 7.6, 7.1 | 2.0, 2.2 |

  So off saves about 12 points of GPU and 10 of CPU (UI and main together: 10.9 with lyrics, 10.1 with covers) while Stage shows. `stage.spec` checks that no animation runs on the layer while it is off, and that it drifts again when on.

## ADR-562 — Background analysis can be turned off; what plays is still analyzed

**Context.** Phase-4 §4.2's analysis works through the whole library at the lowest priority, with half the cores by default (ADR-233, 536); on a large library that is hours of ffmpeg. The spec offers a worker count and a battery pause, not an off switch.
**Decision.** `analysis.background` (app scope, on). Off, the queue takes only the first two of its priority list (the playing track and the next) and never reads the backlog, so with nothing new playing no ffmpeg starts. Normalization, skip-silence and the waveform keep working for what plays. Diagnostics shows the new state `upNext` ("Only songs about to play") while there is a backlog it isn't working on.
**Consequences.** Doctor's checks and smart playlists that use loudness see only what was analyzed. Turning it back on resumes the backlog at once. `service.test.ts` covers: nothing to play starts nothing; only two of Up Next run; on again, the backlog runs.

## ADR-563 — How library folders notice changes: watch, every 15 minutes, or only at start and on Rescan

**Context.** Phase-1 §1.1 watches each root with chokidar and falls back to a 15-minute rescan on network mounts or when the watch limit is hit. A watch on every folder and file costs memory (ADR-051: chokidar's first walk is the transient excess at 20,000 tracks) and the system's watch slots.
**Decision.** `library.watch` (app scope): `watch` (the default, as before), `rescan` (no watches: the periodic rescan every root already falls back to, reason `setting`), or `manual` (no watches and no timer: the scan at start and Rescan find changes). A change re-watches every root at once and rescans them, so nothing changed meanwhile goes unseen. The 30 s check for an unplugged drive stays in every mode. The library folders page says which applies to each folder; Diagnostics lists the 15-minute ones (reason `setting`) and counts no watched folders in `manual`.
**Consequences.** In `manual`, a song added while Nusic runs appears only after Rescan or a restart; downloads and imports index their own files as before. Measured with `perf-browse memory` on the 20,000-track library (PSS in MB, all processes, playing; analysis of the backlog off in both, so only the playing songs were analyzed; two runs each):

| `library.watch` | Settled (~10 s): total, main | Steady (60 s): total, main |
|---|---|---|
| `watch` | 478, 207; 476, 201 | 355, 122; 328, 114 |
| `rescan` | 410, 139; 423, 140 | 307, 105; 372, 109 |

  Main holds about 65 MB less while starting and about 10 MB less after (the rest of each total moves with the UI's garbage collection). With `rescan`, the settled reading is under testing.md §8's 450 MB, which the default misses (ADR-051). `watch.test.ts` covers both modes, that no watcher is made in them, and switching live.

## ADR-564 — With "Keep audio ready while paused" off, the engine sleeps

**Context.** The engine's audio context runs from launch to quit; paused, the audio thread still renders silence through the graph (ADR-537: engine 1.3%, audio service 0.4% of a core, paused). The limiter and ceiling must stay in the path (security.md §8), so the graph can't be cut down; it can be stopped.
**Decision.** `playback.keepEngineAwake` (app scope, on). Off, once neither the transport nor the preview deck has sounded for 5 s, the engine calls `ctx.suspend()`. Every play already resumes the context first (`Transport.play`, the preview's `load`), so nothing else changes; turning the setting back on resumes a context it put to sleep. A context the platform started suspended is left as it was.
- **Measured** with `perf-browse idle <userData> 4` (Tones paused, % of one core, medians of 4 × 10 s, load average 3–6; the first round still holds 3 s awake):

| Paused | engine | audio service | main | UI | GPU | Sum |
|---|---|---|---|---|---|---|
| Kept ready (default) | 1.39 | 0.3 | 0.1 | 0 | 0 | 1.8 |
| Asleep | 0.1 | 0 | 0.2 | 0.1 | 0.1 | 0.5 |

**Consequences.** The first Play after a sleep waits for `ctx.resume()`. On this machine (PipeWire) that added nothing measurable: from the play command to sound on the mix took 10–35 ms awake and 8–23 ms asleep (five each, load average 12–14). Other systems may take longer to reopen their audio stream, which would count against testing.md §8's click-to-audio budget; that is why it is opt-in. The 5 s grace keeps pause-and-play quick. `engine.spec` checks the default stays running past the grace, the context suspends when off, Play wakes it and sounds, and turning it back on wakes it. Unverified on Windows (WASAPI) and macOS.

## ADR-570 — A database from elsewhere is checked row by row before Nusic uses it (S3-1, S3-2, S3-4, ST2-2)

**Context.** The security audit (S3-1, S3-2) and ST2-2: a restored `.nusicbackup` or a portable library's `library.sqlite` can come from anyone, and its rows reach file names, `rm`, fetches and the UI. A job ID of `../../Music` made a download's start delete that folder; a cover hash of `../x` let `prune()` delete, and thumbnails write, outside the covers folder; a job URL of a LAN address was fetched without the import screen; a rating of 6 blanked the window on every launch. ADR-372 checked only the schema version.
**Decision.**
- `foreignProblem` (`src/main/db/foreign.ts`) first refuses any trigger or view (Nusic's schema has none: a trigger runs SQL on Nusic's own writes, a view in a table's place hides its rows), then reads every row of every table once, in SQL, against what Nusic writes. The rules come from the Drizzle schema: a column's storage class, booleans as 0 or 1, enums (playlist kind, cover state…, plus job and import-session status, typed only in TypeScript), timestamps within ±8.64e15 ms, `*_json` columns valid JSON (`genres_json` an array). On top, by column name in any table: ratings 0–5; counts, sizes, durations and attempts ≥ 0 (data-model.md). And formats: job IDs are ULIDs and job URLs plain http(s) without credentials; cover hashes are SHA-256; `rel_path` passes `RelPathSchema`, and on Windows no backslash segment is `..` (elsewhere a backslash is part of a file's name, so the scanner's schema stays as it was); a root path is absolute. The songs, albums and artists inside trash and removal undo entries get their table's checks too, since Undo puts them back. A portable library's only folder is its own (ADR-342). Integer columns accept reals: Node stores some timestamps (mtimes) with fractions. Columns an older file doesn't have yet are skipped; migrations fill them.
- Where: `checkDatabase` (backup restore, before the user is asked; `BACKUP_INVALID`) and `openDatabase({ foreign: true })` for a portable library (`DB_FOREIGN`, `error.db.foreign`), which asks about triggers and views before its migrations write anything and checks the rows after them. The profile's own database is not checked: Nusic is its only writer.
- Use sites keep their own guard, since a check is only as good as its rules: a download's staging folder must be inside staging, and its URL goes through the queue's own `screenUrl` when the job runs (no DNS lookup there: one failing before the network is up would fail the job for good, and the look-up already screened it); every cover file comes from `coverFile`, which returns null for anything but a hash; track paths were already checked by realpath where they are read (`vet`, trash, prober, tagger, lyrics, device sync).
- S3-4 rides along: the four cover readers (palettes, the Doctor's stored cover, now-playing art, notifications) read the open library's covers folder, a portable one's `.nusic/covers`, not the profile's.
**Consequences.** ponytail: the check costs about 170 ms at 20 000 tracks and 40 000 plays (measured), on each portable open and each restore; a per-table cursor in a worker if libraries grow past that. A refused file says only that it has entries Nusic didn't write; the log names the table. Tool paths are not in the database (hidden settings, never restored), so they need no rule. A root path is only checked to be absolute: a backup made elsewhere names folders this computer may not have, so `/` as a watched folder passes; the user restores their own backups. Tests: `foreign.test.ts` (a library Nusic wrote passes; 22 hostile rows each refused; an older schema passes), `archive.test.ts`, `database.test.ts`, `covers.test.ts`, `foreign-job.test.ts`, and `portable.spec.ts` (a portable library's art reaches the palette).

## ADR-571 — A restore stages only what fits its budget and the disk's floor (S3-3)

**Context.** S3-3: each theme pack in a backup may expand to 60 MB (PACK_LIMITS) and a backup holds up to 500, so a ~2 MB archive could write ~30 GB into `restore/` before the user was asked anything.
**Decision.** Before writing, `stageRestore` sums the sizes the archive's entries declare (`zipBytes`) and refuses unless they fit `min(BACKUP_ARCHIVE_MAX, free space − downloads.diskFloorMb)`; each pack's declared size is added to the same total before it is read. Past the free space the refusal is `BACKUP_NO_SPACE` ("Free some space"), past 2 GiB `BACKUP_TOO_LARGE`. Declared sizes are what extraction enforces (`extractZip` stops at an entry's declared size), so they bound what is written.
**Consequences.** All of this happens before the confirm prompt. A backup that would fit only by eating into the floor is refused, as downloads are. Test: four 60 MB packs in a sub-MB archive are refused with less than 100 MB written, and with nothing written when the floor is above the free space.

## ADR-572 — A restore cut short and run again keeps the library it replaced (ST1-5)

**Context.** ST1-5: `applyRestore` emptied `restore-previous/` at its start. If it was cut short after swapping the database in (a crash, a power cut), the next start ran it again, and that emptied `restore-previous/`, deleting the only copy of the library the user had before the restore.
**Decision.** The first run writes an `applying` marker into `restore/` listing what it stages, before it moves anything aside. A run that finds the marker is a rerun: it keeps `restore-previous/`, sets nothing aside that is already there, and moves in only what is still staged. The marker goes with `restore/` when the restore finishes.
**Consequences.** A rerun finishes the swap and the user's old library stays in `restore-previous/`. Test: `restore-rerun.test.ts` stops a restore after the database swap and runs it again; the pre-restore library is still in `restore-previous/` (it fails without the marker).

## ADR-573 — A locked or unreadable database is not a corrupt one (ST1-1)

**Context.** ST1-1: `openDatabase` treated any failed integrity check as corruption and moved the file aside, so a database merely locked (another Nusic on the same portable library over a network share, ADR-343) or in a folder Nusic couldn't write was set aside and a new, empty library opened. A failed rename then ended startup without a word.
**Decision.** `health()` says `corrupt` only when the check completed and found damage, or SQLite said `SQLITE_CORRUPT`/`SQLITE_NOTADB`; `SQLITE_BUSY`/`SQLITE_LOCKED` is `busy` (`DB_LOCKED`, `error.db.locked`: close Nusic there or wait, nothing changed); anything else is `unavailable` (`DB_OPEN_FAILED`). The move aside, the copy and the open are inside the same `try`, so a failure there is an error the startup dialog shows, not a silent exit.
**Consequences.** A real corruption is handled as before. Tests: a held exclusive lock gives `DB_LOCKED` and the file is untouched; a corrupt file in a read-only folder gives `DB_OPEN_FAILED` and stays as it was.

## ADR-574 — Under exclusive locking, the reader runs on main's connection (ST1-4)

**Context.** ST1-4: a portable library on a network share opens with `locking_mode=EXCLUSIVE` (ADR-343), so the reader worker's second connection (ADR-465) could never open the file: sidebar playlists, smart playlists, Stats, the Doctor, Rewind and export all failed.
**Decision.** `readsFor` returns the in-thread readers (`readsHere`, the same queries on main's connection) when the database is opened exclusively, and the worker otherwise.
**Consequences.** On a network share those reads block main for as long as they take, as they did before ADR-465; a network share is already the slow case. Test: with an exclusive lock held, a second connection fails and `readsFor(...).playlists()` still answers.

## ADR-575 — A prober run that stops short saves only what it answered (S3-5)

**Context.** S3-5: when the prober stalled or crashed, `probe()` still stamped `probed_mtime` on every file in the batch, so the unanswered ones were never hashed or checked for a seek header until they changed.
**Decision.** The prober answers in order, so the first file without an answer is the one it was on. The files before it are saved; that one is saved without a hash, so a file that hangs or crashes the prober isn't read again on every pass; the next batch, in a fresh process, starts after it. A run that answered nothing ends the pass: the rest wait for the next one.
**Consequences.** A file that kills the prober costs one process per pass, not a lost batch. A prober that can't start at all marks one file per pass. Test: a prober that dies after three answers; the fourth file is saved without a hash and the rest are hashed by a second process.

## ADR-576 — Superscript digits and zero name Windows devices too

**Context.** Windows reserves `COM¹`–`COM³` and `LPT¹`–`LPT³` (it reads the Latin-1 superscripts as digits), and newer versions list `COM0` and `LPT0`. The sanitizer and the playlist export's file name covered `COM1`–`COM9` and `LPT1`–`LPT9` only, so a title of `COM¹` filed a file Windows can't open.
**Decision.** Both add the superscripts and 0 (naming.md §2 step 4). `COM⁴` and higher are not devices and stay as they are.
**Consequences.** Names already filed are not renamed; a scan reads them as before. Tests in `sanitize.test.ts` and `m3u.test.ts`.

## ADR-580 — electron-updater's semver is overridden; the build tools' advisories stay accepted (audit SC-1, SC-2)

**Context.** The audit's `npm audit` found electron-updater 6.8.11 pinning `semver ~7.7.3`, so the app shipped semver 7.7.4 with a ReDoS in range parsing (GHSA-rfgr-cjwv-66j6, fixed in 7.8.6). The input is the update feed, the maintainer's GitHub Releases. The rest are build-time only, as in ADR-028: `tar` ≤ 8.0.1 (high) under `app-builder-lib` (`^7.5.7`) and `node-gyp` 12 (`^7.5.4`, required by `@electron/rebuild`'s `^12.2.0`); `glob`, `minimatch`, `rimraf`, `temp`, `@electron/asar` under electron-builder; `esbuild` under drizzle-kit's `@esbuild-kit` loader.
**Decision.**
- `"overrides": { "electron-updater": { "semver": "^7.8.6" } }` in package.json. The lockfile was updated with `npm install --package-lock-only`: electron-updater now uses the root semver 7.8.6, whose stale `dev` flag was dropped so a production install keeps it. `npm audit --omit=dev` reports 0.
- `npm audit fix --package-lock-only` (no `--force`) changes nothing: every fixed `tar` is 8.x, outside both parents' ranges, and node-gyp 13 (which takes `tar ^8`) is outside `@electron/rebuild`'s. Overriding `tar` to 8 would put a major its parents don't accept under the native rebuild and packaging, so it is not done. The others need electron-builder or drizzle-kit majors (the "fixes" npm offers are downgrades).
- Accepted, dev-only: `tar` extracts Electron's headers (from electronjs.org, checksummed by @electron/get) and packs our own build output; `glob`/`minimatch` match our own globs; `esbuild`'s issue needs its dev server, which `drizzle-kit generate` never starts. None of them ships in the app.
**Consequences.** The override must go when electron-updater widens its semver range; check it at each electron-updater bump. The shared `node_modules` still holds the nested 7.7.4 until the next `npm ci`; packaged builds from CI use the lockfile. Revisit `tar` when electron-builder and @electron/rebuild move to tar 8.

## ADR-581 — A failed write or a throwing handler is a Result, never the end of the app (audit ST1-2, ST1-3, S2-3, S2-4)

**Context.** Main treats an uncaught exception or unhandled rejection as fatal (architecture.md §10: dialog, quit). Several functions typed to return a `Result` rejected instead when the disk was full or a folder read-only, and their callers fire and forget: `settings.set`/`reset` (the downloads' DISK_FULL branch runs `void settings.set('downloads.paused', true)`), `SecretStore.set`/`delete` (the remote's save chain, Spotify's and Last.fm's sign-in), the tool manager's hourly `void checkUpdates(false)` through `saveUpdates`, and every command a handler of which threw, dispatched as `void dispatch(…)` from the tray, global shortcuts, the CLI and the remote. Worse, the logger called its sinks unguarded: one full disk made every `log.*` throw out of the code that logged (catch blocks included), and the fatal handler logs first, so it threw inside itself and Node exited with code 7, with no dialog and no clean quit. A failed log rotation closed the file and never reopened it (EBADF for the rest of the session), and a closed stderr pipe raised EPIPE as an uncaught exception.
**Decision.** Fix each at the function every caller goes through:
- The logger never throws: each sink is called in its own try (a failing one loses the line, the rest still get it), formatting is guarded, and `process.stderr` has an `'error'` listener that turns the stderr sink off. The file sink reopens its file on the next line after any failed rotation, and retries the rotation after another `maxBytes`.
- `SettingsStore.set`/`reset` catch a failed save inside the write queue and return `SETTING_SAVE_FAILED`; the value in effect stays as it was and no change is announced. The downloads' disk-full branch logs when its pause wasn't saved (settings.json is often on the same disk): the queue then goes on failing jobs one by one, but the app stays up.
- `SecretStore.set`/`delete` return `SECRETS_WRITE_FAILED` (`delete` now returns a Result too); the queue they share never holds a rejection, so one failure doesn't stop later writes.
- `dispatch` catches a handler that throws or rejects, logs it and returns `INTERNAL`, as the IPC router already did.
- The tool manager's `saveUpdates` logs a failed write and goes on with what it found.
**Consequences.** Every caller that already handled the Result is unchanged. A failed setting or secret write is now silent where the caller ignores the Result (as most `void` callers do); the log has it. Disconnecting Spotify or a scrobbler checks its delete: when the sign-in stayed on disk it says so (`notice.secrets.notForgotten`) instead of "disconnected". The audit's probes are regression tests (log-file, logger, recovery, settings store, dispatcher, secrets, remote service, tool manager); each fails on the old code.

## ADR-582 — A secrets file that can't be read is kept and never written over (audit S2-2)

**Context.** `SecretStore.readAll` returned `{}` whenever the file failed to decrypt or parse, a case its own log line expected ("keyring changed?"): a locked Secret Service, another password store picked from the environment that launch. The next write (connecting ListenBrainz, pairing a phone, the remote saving its devices as it stops, Spotify rotating its refresh token) then wrote a file with that one value, and every other sign-in was gone for good, even once the keyring worked again. The key-rotation rewrite also ran from `get`, outside the write queue, and could race a `set`.
**Decision.**
- The store remembers whether the file was there but unreadable at its last read (`unreadable`): a decrypt or parse failure, or a read error other than ENOENT. While it is, `set` and `delete` return `SECRETS_UNREADABLE` and write nothing. Each write reads the file first, so once the keyring is back (or after a restart) writes go through again on their own.
- Spotify, Scrobbling and Remote say so on their screens (`secretsUnreadable` in each status, `error.secrets.unreadable`), and Diagnostics shows it with a button, `secrets.setAside`: after a native confirmation, the file is renamed to `secrets.bin.unreadable-<ms>` beside it (kept, never deleted) and new sign-ins can be saved. The debug report adds "(saved file unreadable)".
- The key-rotation rewrite is queued with the other writes and re-reads the file, so it never writes a stale copy.
- A write decides on its own read's answer, not on the shared flag: a `get` that read the file fine meanwhile (a flaky keyring) can't let a write whose read failed go ahead (`secrets.test.ts`, found in review).
**Consequences.** On a launch where the keyring is locked, connecting a service fails with a message rather than silently erasing the others. A file that will never decrypt again (a new keyring) needs the user to press "Set aside" once; the old file stays for them to recover by hand. The decision to refuse rather than move the file aside automatically follows the audit brief: an automatic move would hide a transient lock as a loss.

## ADR-583 — Nusic refuses to start with `--no-sandbox` (audit S2-1)

**Context.** electron-builder 26.18.1's generated AppRun (`generateAppRunScript`, used for every AppImage) runs `unshare -Ur true` and, when that fails (Ubuntu 23.10+ with its AppArmor userns restriction, `linux-hardened`, minimal containers), execs the app with `--no-sandbox`. Measured here on Electron 45 with `app.enableSandbox()`: a `--no-sandbox` launch still gives renderers seccomp-bpf (`Seccomp: 2`) but runs them in the browser's own user and PID namespaces, with no namespace sandbox, and the GPU process with no sandbox at all; a normal launch gives renderers their own namespaces. `enableSandbox()` also removes the switch from what `app.commandLine.hasSwitch` reports afterwards, so nothing in Nusic noticed, and Diagnostics never said so. platform-notes.md assumed such systems simply can't run the AppImage.
**Decision.**
- Main reads `hasSwitch('no-sandbox')` before `enableSandbox()`. When it is set, on any platform, Nusic takes no single-instance lock, opens no library and creates no window: after `ready` it shows a native error box and exits with code 1. On Linux the text names the cause (systems that restrict unprivileged user namespaces) and the fixes platform-notes.md allows: the deb or pacman package, or an AppArmor profile for the AppImage. Elsewhere it says to start without `--no-sandbox`. It never suggests passing the switch.
- AppRun is not overridden. electron-builder has no option for it; the only route is undocumented (an `AppRun` file in the app folder that `copyDir` happens to copy over the generated one), would also land in the deb and pacman trees, can't be checked here without building an AppImage, and would only trade this message for Chromium's own abort ("The SUID sandbox helper binary was found, but is not configured correctly"), since an AppImage's `chrome-sandbox` can't be setuid.
- Test builds print error boxes to stderr when `NUSIC_TEST_STARTUP_ANSWERS` is set; `argv.spec.ts` launches with `--no-sandbox` and checks the message, exit code 1 and that no library was created. CI lifts the userns restriction and Playwright launches with `chromiumSandbox: true`, so no test or `npm run dev` launch passes the switch.
**Consequences.** On hosts that restrict user namespaces the AppImage now stops with an explanation instead of running half-sandboxed; those users need the deb or pacman package or an AppArmor profile. Running as root (which Chromium refuses without `--no-sandbox`) is no longer possible. `ELECTRON_DISABLE_SANDBOX` (checked: Electron turns it into the same switch before main runs) is refused the same way. Other weakening switches (`--disable-gpu-sandbox`, `--disable-namespace-sandbox`, `--disable-seccomp-filter-sandbox`) are not refused: nothing adds them for the user. Not verified: the GTK error box itself (seen only through the test override), and an AppImage on a restricted host.

## ADR-584 — Engine crashes back off, skip the suspect track and stop after five; commands wait for the new engine (audit S1-1)

**Context.** `watchEngine` recreated a crashed engine at once, every time. The player reloaded the same track after a second crash (paused), so a file that crashes the engine as it loads (a damaged or hostile file, a decoder bug) looped: crash, new window, load, crash, as fast as Chromium can start a renderer. Separately (audit S1-1), main kept the dead engine marked "ready" while its replacement loaded: `did-start-navigation` fires inside `loadURL`, before `track()` attached its listener. A command sent in that gap went to a page that hadn't loaded: dispatch said ok, and a pause pressed during recovery was lost (playback then resumed).
**Decision.**
- `watchEngine` counts crashes in a row (each within 60 s of the last). The first is replaced at once, as before. From the second, each new engine waits 1, 2, then 4 s. The fifth in a row makes none: the notice says the engine keeps stopping and to restart Nusic. The second crash's notice is shown once per run of crashes, not at each.
- From the second crash in a row, the player doesn't load the track the engine had loaded again: it steps to the next track in the queue, paused. A track the user chose during the recovery is loaded as usual.
- `track()` clears a window's readiness as it starts tracking it, and the crash handler clears the engine's; during the backoff, while no engine window exists, engine commands queue in `pending` (as for a loading window) instead of failing, and run after the new engine has its output and track. After the fifth crash the queue is dropped and engine commands fail with `ENGINE_UNAVAILABLE`.
**Consequences.** A file that crashes the engine at load costs two crashes and is then skipped; a whole queue of them costs at most five crashes over about 7 s before Nusic stops trying. Engine-level crashes that aren't about a file (a GPU or audio driver) end the same way, and need a restart. The skipped track stays in the library and the queue's history; nothing marks it, so playing it by hand tries again. Tests: `recovery.test.ts` (waits of 1, 2, 4 s and the cap, with fake timers), `player.test.ts` (each crash in a row skips on, paused) and `persistence.spec.ts` (the audit's probe: a mute sent while the replacement loads is applied, which fails with both readiness fixes removed; and five crashes in a row: a mute sent during the 1 s backoff reaches the next engine, and one sent after the fifth fails with `ENGINE_UNAVAILABLE`).

## ADR-585 — A Windows session end quits through before-quit

**Context.** Asked: with close-to-tray on, does a Windows shut down, restart or sign-out get blocked, or lose state? Electron answers `WM_QUERYENDSESSION` with "yes" unless a `query-session-end` listener prevents it; Nusic has none, and close-to-tray only intercepts a window's `close`, which Windows doesn't send at session end. So nothing is blocked. But Electron's documentation says `before-quit` and `will-quit` are not emitted when Windows ends the session, and the process may be ended as soon as `WM_ENDSESSION` (Electron's `session-end`) returns. So the listen in progress was never recorded (listens are written at `before-quit`), and the latest deck position, the portable library's lock and the status file were left as they were.
**Decision.** The UI window's `session-end` calls `app.quit()`. That runs `before-quit` synchronously inside the event: the current listen goes into the database (synchronous SQLite) and the deck save starts. The rest of the quit (the 2 s session flush, `will-quit`: database close, the lock) runs only if Windows waits for it.
**Consequences.** At worst the deck position is the one saved at the last engine report (every few seconds while playing), and a portable library's lock is left to its stale-lock rule (ADR-345). An update waiting for install-on-quit is not installed on a session-end quit, as Windows may end the process in the middle of the installer; it installs at the next quit. Not tested: there is no Windows machine here, and CI can't end a session. A `[manual]` check for the maintainer: on Windows with close-to-tray on and a song playing, sign out; sign in, open Nusic: the song played counts in Stats and the queue and position are back.

## ADR-586 — A link the system can't open is a notice, not a fatal error (audit S1-2)

**Context.** `openExternalSafe` discarded `shell.openExternal`'s promise. On Windows (`ShellExecuteW` failing, say with no default browser) and macOS it rejects, and main treats an unhandled rejection as fatal: clicking About's repository link, a download's source or a sign-in page could quit Nusic mid-song. Linux only forks the opener and resolves (the audit's probe).
**Decision.** `openExternalSafe` catches the rejection, logs it with the link's origin only, and calls a hook main sets to show a warning notice (`notice.openLinkFailed`). Every caller goes through this one function.
**Consequences.** The rejection path is unit-tested with a mocked `shell`; the real Windows and macOS failure was not reproduced here.

## ADR-590 — Gapless buffers are budgeted from what decodes, and a file larger than its length allows isn't decoded (ST2-1)

**Context.** The run budget (ADR-008) trusted the library's duration and assumed stereo. `decodeAudioData` decodes every frame to the end whatever the header says, so an MP3 whose Xing header is stale (a mix joined after its first part) or crafted decoded 60× over its budget, and a 5.1 FLAC was held at 2.3× the cap for its whole track: only the next track was checked after decoding. A decode large enough to run the engine out of memory kills it; main recreates it and resumes, it decodes the same file again, and a second crash within 60 s leaves playback paused (architecture.md §10).
**Decision.**
- Each decode records the real size, channels × frames × 4 bytes, and every budget uses it from then on. After decoding the current track, and again after the next, a run that no longer fits the cap drops that buffer; the element plays on and the join falls back (ADR-223). A seek doesn't decode the same file again.
- The file's audio bytes are held against its stated length: at most 48 kB a second (384 kbit/s) for MP3; 128 kB a second (1 Mbit/s) for AAC and Ogg; 6.1 MB a second (8 × 32-bit × 192 kHz) for FLAC, WAV, M4A (ALAC) and an unknown type; plus 256 kB. An MP3's ID3v2 tag (its cover art) isn't counted. `Content-Length` is checked first, with 16 MB more for a tag, so a grossly oversized file isn't even read. A file over is never decoded, for the session.
- The ids being decoded (from before the body is read) sit in the origin's `localStorage` (`engine.decoding`). The browser process keeps it when the renderer dies, so the recreated engine reads it at start, clears it, and plays those tracks on the element only: one crash, not two, and no paused queue. It holds integer ids only and is read through `Number.isInteger`; the UI shares the origin, and the most it could do with the key is turn gapless off for chosen tracks.
**Consequences.** This is a size check, not a parser: a crafted MP3 at the 8 kbit/s floor whose size fits its stated length still decodes to 48 × its budget plus 256 s (a 2 s header with 352 kB of frames: about 135 MB), and a long one can run the engine out of memory once; the crash guard stops a second. Free-format MP3 over 384 kbit/s, Ogg FLAC (`.oga`), Vorbis over 1 Mbit/s and short Ogg or AAC files with large embedded art are refused, and lose gapless only. Multichannel files are still budgeted as stereo before decoding, so a 5.1 file over the cap is decoded once (691 MB for 10 minutes) and then dropped: budgeting channels first needs `channels` on `PlayItem` from `tracks.channels`, main's side, left for a follow-up. A quit in the middle of a decode leaves that track on the element for the next launch's first engine.

## ADR-591 — The handoff tries twice per seek and takes only a unique match (ST2-3)

**Context.** After a seek on a long VBR MP3 or Vorbis file, a Xing TOC error wider than the ±3 s window never heals (ADR-018), and the handoff re-ran its 0.6 G multiply-add correlation every ~1.2 s until 2 s before the end: about 75% of the engine's main thread. On looped music a repeated bar inside the window matched at ≥ 0.9 when the true position was outside it, and the buffer started a bar or more away.
**Decision.**
- `locate` also returns `second`, the best peak more than 50 ms from the match. A match counts only at peak ≥ 0.9 and `second` more than 0.02 below it. Within the ±20 ms window nothing is 50 ms away, so an unseeked handoff is as before.
- A capture under −60 dBFS RMS isn't correlated: the handoff waits for sound.
- After a seek (or a load that starts past 0), each miss on audible audio counts on the element deck (`misses`), reset by every seek and load; at two the handoff stops, the element plays on, and the join falls back to the crossfade (ADR-223). The next seek tries again. Before any seek a miss is a tap glitch (testing.md §4) and the handoff retries as before, at ±20 ms a few milliseconds each.
**Consequences.** After a seek, a long approximate file costs at most two wide correlations (about 1.8 s of main-thread work) per seek; CBR MP3, whose post-seek error can pass ±20 ms, stops retrying too. Music that repeats within the window plays on the element and joins with the fallback crossfade instead of a jump. A loop longer than the window with exactly one copy inside it can still match that copy: nothing in 2048 frames tells them apart.

## ADR-592 — Error boundaries at the root and around the routed view (ST2-2)

**Context.** React 19 unmounts the whole root on an uncaught render error. One throw in any view blanked the window until the database was fixed, and since the renderer stayed alive, main's crash reload (architecture.md §10) never ran.
**Decision.** `ErrorBoundary` (src/renderer/ui) in two places: around the whole app, offering Reload, and around the routed view in the content sheet, offering Try again and clearing itself when the route changes. Both log to the console and show `data-ui="crash"` with `data-state` `app` or `view`, in tokens and i18n strings. The whole-window state can drag the window, as the title bar it replaced could. Non-release builds have `#/gallery/crash`, a view that throws, for tests and screenshots.
**Consequences.** The sidebar, now-playing bar, right panel, Stage and dialogs sit outside the view boundary, so a throw there takes the root's Reload; in a frameless window that page has no window controls, only Reload (and it drags). Boundaries of their own for those, and for the mini player, are a follow-up: each needs a fallback that keeps its grid area. Render errors reach the console only: the UI has no log channel to main.

## ADR-593 — Stored numbers are clamped or blanked when drawn (ST2-2)

**Context.** A restored backup or portable library can hold any integer (ADR-372), and `TrackRowSchema` doesn't bound `rating`. `'☆'.repeat(5 - 6)` threw during render; `Intl.DateTimeFormat.format` throws for a time past ±8.64e15 ms.
**Decision.** `src/renderer/ui/format.ts`: `stars()` and `starCount()` clamp a rating to 0–5 whole stars; `formatDate()` blanks a time a Date can't hold. The track table, the provenance dialog, linked playlists, history, import sessions and Privacy draw through them. Row checks at restore and open (the m-fix-files branch) reject such rows first; this is the second line.
**Consequences.** A bad rating shows as 0 or 5 stars and a bad time as blank, rather than as an error state.

## ADR-594 — A device that goes away while in use is switched away from (ST2 item 6)

**Context.** `actualSink()` treated the context as already on the system default whenever the device it was made on wasn't listed, and no switch had been made (ADR-243). That is right for a device missing at start, which Chromium falls back from by itself. But when the device in use was unplugged later, the same test held, so main's `''` caused no `setSinkId` and the context stayed on a device that was gone.
**Decision.** `Sinks` (src/engine/sink.ts) remembers whether the start device was missing from the first listing; only then does it count as fallen back. A device that disappears later is still where the context is, so the switch to `''` is made: a real change, never a no-op (ADR-011).
**Consequences.** `[local]`: on real hardware, unplugging the chosen output device mid-song moves the sound to the system default. Untested on Windows.

## ADR-595 — The remote page retries failed covers, which have a budget of their own (ST2-5)

**Context.** The remote page cached each cover fetch, failures included, for the session, and covers took from the device's command budget (60, then 2/s). Opening the page (up to 31 covers) and one search (up to 50) spent the burst: the rest stayed blank, and a command pressed then got "slow down".
**Decision.** `coverCache` (src/remote-web/covers.ts) keeps successes and 404s and forgets any other failure, so the next render asks again. `/api/art/` takes from its own per-device bucket, 120 then 10/s; commands, state and search keep theirs.
**Consequences.** A paired device can fetch up to 10 covers a second beyond its other requests; covers are small WebP thumbnails from the cache, behind the same token. Blob URLs are still never revoked during a session.
