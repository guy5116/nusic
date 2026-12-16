# Testing, fixtures and budgets

## 1. Exit-criteria labels

Every exit criterion in a phase file starts with one label.

| Label | Meaning | Who ticks it |
|---|---|---|
| `[auto]` | Proven by a test that runs in CI | Claude, when the test exists and passes in CI |
| `[local]` | Needs the dev machine: a display, real network, audio hardware or a large fixture | Claude, after running it and recording the result in STATUS.md |
| `[manual]` | Needs a human's eyes, ears or accounts | The maintainer only |

- A milestone is **code-complete** when its `[auto]` and `[local]` criteria pass. It is **done** when the maintainer has ticked its `[manual]` criteria.
- List pending `[manual]` items under "Awaiting maintainer" in STATUS.md with exact steps to check each one.
- A criterion marked **gate** blocks the next phase until ticked. Otherwise work may continue while manual checks are pending.

## 2. Layers

| Layer | Tool | Covers |
|---|---|---|
| Unit | Vitest | Pure logic: queue model, matcher, sanitizer, rule compiler, error mapping, rate budget |
| Property | fast-check | Sanitizer, template renderer, position rebalancing, queue invariants |
| Component | React Testing Library | Views and controls with mocked IPC |
| Integration | Vitest + real SQLite + fake tools | Repositories, scanner, job state machine, pipeline |
| E2E | Playwright `_electron` on the e2e flavor | Launch, security guards, playback path, import flows |
| Smoke | `npm run smoke` | The release flavor starts and prints `NUSIC_READY` |
| Network | `npm run test:net` | Real sites; opt-in, never in default CI |

## 3. Build flavors

- **release:** full fuse hardening. Playwright cannot attach to it (the inspect fuse is off), so it only gets the smoke test.
- **e2e:** identical except `EnableNodeCliInspectArguments` is on. Never published. E2E tests run against this flavor and against the unpackaged dev build.

## 4. Audio tests without a sound card

- Render DSP paths (EQ, limiter, normalization, crossfade curves, gapless scheduling) through an `OfflineAudioContext` and assert on the samples.
- For the live engine, an analyser or worklet tap reports levels and timing to the test.
- "No audible gap" is asserted as: a continuous sine split across two files shows, at the seam, a shift under 5 ms and no residual above 10% of the amplitude. Both are found by least-squares fitting the sine's phase on each side of the seam (method: `spikes/s2/page/analysis.mjs`).
- Seek accuracy is measured as in spike S3 (`spikes/s3/`):
  - A tap after the deck (the engine's AudioWorklet tap) records samples with their audio-clock frame and the element's `currentTime`.
  - Each burst onset is identified by its frequency and mapped onto element time.
  - The result is compared with the WAV reference measured the same way, which cancels the pipeline's constant latency.
  - Each target is measured over at least two bursts. If they disagree by more than 1 ms, the target is retried once, because tap timing glitches under load.
- Listening quality itself is `[manual]`.

## 5. Fixtures

All generated; nothing copyrighted is committed.

| Fixture | Made by | Contents |
|---|---|---|
| Audio set | `npm run gen:fixtures` | Short sine and noise clips in MP3 (CBR, VBR with and without a Xing header), M4A, Opus, Ogg Vorbis, FLAC, WAV, with tags and embedded art; a sine split across two files for gapless tests. Added with 2.4 for the tag-writer tests: data Nusic never writes, for preservation tests (TXXX, PRIV, an experimental ID3 frame, an iTunes freeform atom, a FLAC APPLICATION block, a custom Vorbis comment), an M4A with `moov` before `mdat`, and an ID3v2.3 MP3 |
| Seek set | `npm run gen:fixtures` | 180 s at 48 kHz. At every whole second k a 60 ms tone burst of 400 + 40·(k mod 90) Hz starts with a sharp onset, so each second is identifiable. Under it, a noise bed above 8 kHz is silent for the first 12 s, then changes level every 15 s so VBR bitrates vary. Encoded as WAV (reference), CBR MP3, VBR MP3 with and without a Xing header, M4A, Opus, Ogg Vorbis and FLAC (generator: `spikes/s3/gen.ts`). It replaces the 10 s identical clicks, which alias errors of 0.5 s or more and hide TOC error |
| Library | `npm run gen:library -- --tracks N` | N tiny tagged files with realistic variety: multi-disc albums, compilations, featured artists, non-Latin titles (CJK, Cyrillic, Arabic), missing tags, duplicate titles. CI uses 2,000; local perf runs use 20,000 and 50,000 |
| Hostile inputs | `npm run gen:fixtures` | Titles and tags with path traversal, reserved names, HTML, 300+ characters, RTL overrides; oversized and corrupt cover images; a playlist file disguised as audio; a zip-slip theme pack; a theme that tries to hide a security prompt; injection URLs; malicious deep links; M3U files pointing outside the library; a playlist file per import format, with formula cells, XML entities and Latin-1 and UTF-16 text |
| Fake tools | `tests/fixtures/fake-tools/` | Scripts that replay captured yt-dlp and ffmpeg output for each success and error path |
| Matcher golden set | §6 | Recorded candidates and human labels |

## 6. Matcher golden set

1. `npm run golden:record -- <playlist.csv>` fetches and stores candidates for each item (`[local]`, uses the network and the rate budget).
2. The script writes draft labels with `"labeledBy": "draft"`. Claude may improve drafts but may not mark them human.
3. The maintainer reviews each item in a small labeling screen (or edits the JSON) and sets `"labeledBy": "human"` with the correct candidate or "none".
4. `npm run golden:eval` runs fully offline and reports auto-accept precision and coverage. Only human-labeled items count.

The set needs at least 150 human-labeled items and must include the traps from matching.md §7. Re-record only on purpose; recorded data is committed (titles, channel names, durations and IDs only).

## 7. Looking at the UI

`npm run shot -- <view> [--theme <name>] [--size 1440x900]` launches the app with the generated library, opens the view, and writes PNGs to `.artifacts/shots/`. Read the images before claiming a UI task is finished, and mention what you checked in STATUS.md.

## 8. Performance budgets

Reference machine: a 6–8-core desktop CPU with an SSD. Record measurements in STATUS.md.

| Metric | Budget |
|---|---|
| Cold start → interactive, 20,000 tracks | ≤ 1.5 s |
| Library search, 50,000 tracks | ≤ 50 ms |
| Any single query on main | ≤ 16 ms at 50,000 tracks |
| Scrolling a 50,000-row list | No dropped frames at 60 Hz and at 144 Hz: at 60 Hz no frame's work above 16.7 ms, at 144 Hz none above 6.9 ms. Work is main-thread time per frame (rAF to after paint) while the Songs view is scrolled by script: slow scroll, wheel, flings, keyboard and scrollbar drags (method: `spikes/s6/README.md`). Every mode counts against the budget; each is also reported on its own |
| Scan pass 1 (tags only, SSD) | ≥ 300 files/s; the 2,000-track CI fixture in ≤ 10 s including process start |
| Idle CPU while playing, no visualizer | < 2% of one core |
| Memory, all processes, 20,000-track library, element playback | < 450 MB |
| Decoded gapless buffers | Current + next track only; ≤ 300 MB by default (a setting; ADR-008) |
| Click → audio, element deck | < 150 ms from the command to the first frame rendered by the graph (worklet tap). Record `ctx.outputLatency` separately: device latency is outside Nusic's control (PipeWire's Pulse server reports 230–260 ms) |
| Click → audio at the start of a gapless run | Same as the element deck; the click never waits for a decode (ADR-008) |
