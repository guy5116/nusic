# Spike S3 — `nusic-media://` Range + CORS + Web Audio, and seek accuracy

Decides ADR-018 (draft text in [ADR.md](ADR.md)). Electron 45.7.0 (Chromium 156.0.8078.129), CachyOS,
Hyprland/Wayland, PipeWire, 2026-12-15.

## How to rerun

```sh
npm run gen:fixtures          # repo fixtures (the clicks-* files are copied from there)
npx tsx spikes/s3/gen.ts      # spike fixtures → spikes/s3/out/fixtures/ (~70 MB, gitignored)
npx tsx spikes/s3/run.ts      # ~25 min → spikes/s3/out/results.json, app log in out/app.log
npx tsx spikes/s3/run.ts --only 'long-(cbr|vbr-xing)|long\.ogg' --sweep 1.37:177.37:2 --rec 1.3
npx tsx spikes/s3/report.ts [out/results….json]   # the tables below
npx tsx spikes/s3/toc.ts spikes/s3/out/fixtures/long-vbr-xing.mp3 10.25 30.75   # TOC model
```

`run.ts` copies the current `out/` build to `spikes/s3/out/app/` (so a concurrent rebuild cannot
change it mid-run) and, if it is a release-flavor build, patches only the flavor constant and the
fixture resolver in main. The `nusic-media` handler, CSP, windows and engine bundle are the built
ones. It launches with the Chromium sandbox on, like the E2E tests.

## Method

**Fixtures** (`gen.ts`).
- `long.*` — 180 s, 48 kHz stereo, generated sample by sample in TypeScript. At every whole second
  k (1…179) a 60 ms tone burst starts with a sharp onset; its frequency `400 + 40·(k mod 90)` Hz
  identifies k, so errors of many seconds are measurable without aliasing. Under it a high-passed
  noise bed (energy mostly above 8 kHz) whose level changes every 15 s and which is silent for the
  first 12 s, so VBR bitrates vary the way music does (quiet intro, then busy). Encoded with ffmpeg
  n9.1: CBR MP3 128k, VBR MP3 `-q:a 2` with and without the Xing/LAME header, AAC 128k in M4A,
  Opus (libopus default), FLAC, Ogg Vorbis q4, and the WAV master as the reference.
- `clicks*` — the repo's 10 s fixtures from `scripts/gen-fixtures.ts` (10 ms 1 kHz beep at every
  whole second, 44.1 kHz) plus a WAV made with the same filter graph as their reference. All beeps
  are identical, so on these files an error is only known modulo 1 s.

**Measurement** (`page.js`, injected into the real engine window).
- Same path as the engine: `new Audio()` with `crossOrigin = 'anonymous'`, `src =
  nusic-media://track/N`, `MediaElementAudioSourceNode` in an `AudioContext` at 48 kHz. The signal
  goes through two 5 kHz low-pass biquads (removes the noise bed) into a `ScriptProcessorNode`
  (1024 frames) that records the samples and, per block, `playbackTime` and the element's
  `currentTime`. (An AudioWorklet module must be a `'self'` file under the engine CSP; injected
  code cannot provide one, so the spike uses the deprecated ScriptProcessor.)
- For each target T: pause, set `currentTime = T`, wait for `seeked`, play, record 2.4 s, pause.
  Each file is measured twice: **sequential** (one element; targets in the order listed, i.e.
  forward and backward seeks) and **fresh** (a new element per target).
- Analysis (`run.ts`): the element clock is `currentTime − playbackTime`, taken as the median
  over the steady part of the recording. Its p10–p90 spread is ≤ 3 ms, and the median removes
  that jitter. Each burst onset (the first sample above 0.15 after ≥ 0.3 s below it, ignoring
  the first 120 ms after the seek) is mapped to the element time at which it reached Web Audio.
  The burst is identified (Goertzel over 90 candidate frequencies), and
  `D = element time at onset − true onset time`. The WAV reference gives the pipeline's constant
  `D_ref`. **err = D − D_ref** is how far `currentTime` is ahead of what is audible (positive:
  the display runs early; the audio is late). `currentTime` after `seeked` always equals T, so
  the audio actually starts at T − err.
- Method noise: the WAV references seeked to every target give |err| ≤ 0.2 ms at both 48 and
  44.1 kHz (the latter resampled to 48 kHz). Rare outliers come from the tap and are listed
  under Sweeps.

**Protocol checks.** `session.webRequest` listeners in main log every `nusic-media` request (method,
`Range`) and response (status, `Content-Range`, `Content-Length`). `fetch()` from
the engine origin probes HEAD, ranges and 416. `net.fetch('file://…')` with a `Range` is tried in
main. A second element without `crossOrigin` checks what Web Audio receives.

## Results

Raw data: `out/results-main.json` (main run), `out/results-sweep{1,2,3}.json` (rerun to regenerate; `run.ts` writes `out/results*.json`). The tables below come from
`npx tsx spikes/s3/report.ts`. Two full runs gave the same numbers to 0.1 ms, except for one
FLAC row (2.6 ms once, 0.0 ms the other time). In every case, `currentTime` right after `seeked`
equalled the requested time (max difference 0.001 ms). So the landing error is just −err.

### Protocol

- **What Chromium requests** (main's `session.webRequest`, every request of the sequential pass):
  - Only `GET` with an open-ended `Range: bytes=N-`. No HEAD, no closed ranges, no multi-range.
  - Small files (the 10 s fixtures, ≤ 160 KB; `long-cbr.mp3`, 2.9 MB) are fetched with one
    request.
  - Larger files get `bytes=0-`, then one jump near the end (FFmpeg reads the tail: the MP4
    `moov`, the last Ogg page, trailing MP3/FLAC tags), then one request per seek outside the
    buffered data. Each one aborts the previous request (`net::ERR_ABORTED`).
  - Per file: WAV 34.6 MB → 7 requests; FLAC 13 MB → 4; M4A 2.8 MB → 4; Ogg/Opus → 3;
    VBR MP3 4.5 MB → 2–3.
  - All answered 206 with a correct `Content-Range`.
  - After about 300 requests, half of them aborted, main held **0** descriptors on fixture
    files. Cancelled bodies close their streams.
- **`fetch` from the engine origin** (CORS mode, `clicks-cbr.mp3`, 160958 bytes):

| Request | Status | Content-Range | Body |
|---|---|---|---|
| GET | 200 | — | 160958 |
| HEAD | 200 (Content-Length 160958) | — | none |
| HEAD, `bytes=0-99` | 206 | `bytes 0-99/160958` | none |
| `bytes=0-99` | 206 | `bytes 0-99/160958` | 100 |
| `bytes=-500` | 206 | `bytes 160458-160957/160958` | 500 |
| `bytes=0-321916` | 206 | `bytes 0-160957/160958` | 160958 |
| `bytes=160958-` | 416 | `bytes */160958` | 0 |
| `bytes=500-100` | 416 | `bytes */160958` | 0 |
| `bytes=0-1,5-6` | 200 | — | 160958 |
| unknown ID | 404 | — | 0 |

  The page could read `Content-Range`, `Content-Length` and `Accept-Ranges`, which proves the
  allowed origin was echoed and those headers exposed. A CORS failure would have rejected the
  `fetch`. `webRequest` does not show `Origin` or `Access-Control-Allow-Origin` (Chromium
  hides them without `extraHeaders`), so the request log has nulls there.
- **`net.fetch('file://…')`** on `clicks-cbr.mp3`:
  - `bytes=100-199` → **200, no `Content-Range`, no `Content-Length`**, the right 100 bytes.
  - `bytes=-500` → 200 and the last 500 bytes.
  - `bytes=999999-` → throws `net::ERR_REQUEST_RANGE_NOT_SATISFIABLE`.

  It slices but never says so, which a media element would read as a complete resource.
- **CORS and Web Audio** (`long.wav`, 400 ms around a burst):
  - Without `crossOrigin`, the analyser peak is **0** and the console logs "MediaElementAudioSource
    outputs zeroes due to CORS access restrictions for nusic-media://track/15".
  - With `crossOrigin = 'anonymous'`, the peak is **0.400**, the burst amplitude.
- **Nits in `parseRange`.** Chromium never sends these, so they are not worth a change now:
  - `bytes=500-100` and `items=0-1` get 416, but RFC 9110 §14.1.1/§14.2 says to ignore an
    invalid range or an unknown unit and answer 200.
  - `Bytes=0-` gets 416, but range units are case-insensitive.

  No handler bug found.

### Duration

| File | True | `audio.duration` | music-metadata 13.6 `parseFile` (default) | with `duration: true` |
|---|---|---|---|---|
| long.flac / .m4a / -cbr.mp3 / -vbr-xing.mp3 (and .wav for `audio.duration`) | 180 | 180.000 | 180.000–180.032 | same |
| long.opus | 180 | 180.006 | — | 180.000 |
| long.ogg | 180 | 180.003 | — | 180.000 |
| long-vbr-noxing.mp3 | 180 | **1003.729** | — | 180.024 (8 ms) |
| clicks-vbr-noxing.mp3 | 10 | **9.309**, grows to 9.69 near the end | — | 10.031 |

After a near-end seek, `duration` also grows on Vorbis (to 180.51) and VBR+Xing (to 180.29),
because the timestamps run past the end by the seek error.

### Seek accuracy

`err` is `currentTime` minus the audible position, in ms, while playing after the seek. It is
positive when the display runs ahead. Within a segment, every burst gives the same value within
0.02 ms, so the error is constant until the next seek. The one exception is the first burst
after an MP3 seek, which can be muted by the bit reservoir; the median drops it.

**Main run** (9 targets per long file, 5 per clicks file; "sequential" = one element seeking
forward and backward in the order listed, "fresh" = a new element per target):

| File | `duration` | Sequential: max / mean abs(err), ms | Fresh: max / mean abs(err), ms |
|---|---|---|---|
| clicks.wav | 10.000 | 0.2 / 0.0 | 0.1 / 0.1 |
| long.wav | 180.000 | 0.1 / 0.0 | 0.1 / 0.0 |
| clicks-cbr.mp3 | 10.000 | 25.1 / 9.7 | 25.0 / 11.7 |
| clicks-vbr-noxing.mp3 | 9.309 | 461.1 / 155.1 | 461.0 / 192.2 |
| clicks-vbr-xing.mp3 | 10.000 | 25.1 / 19.1 | 25.0 / 20.4 |
| clicks.flac | 10.000 | 0.1 / 0.0 | 0.2 / 0.1 |
| clicks.m4a | 10.000 | 0.2 / 0.1 | 0.2 / 0.1 |
| clicks.opus | 10.007 | 8.5 / 3.2 | 2.0 / 2.0 |
| long-cbr.mp3 | 180.000 | 23.1 / 9.9 | 23.1 / 10.9 |
| long-vbr-noxing.mp3 | 1003.729 | 44423.0 / 16776.6 | 44423.0 / 18540.1 |
| long-vbr-xing.mp3 | 180.000 | 1368.3 / 337.3 | 1368.3 / 372.3 |
| long.flac | 180.000 | 0.1 / 0.0 | 2.6 / 0.3 |
| long.m4a | 180.000 | 0.1 / 0.0 | 0.1 / 0.0 |
| long.ogg | 180.003 | 490.6 / 37.1 | 490.6 / 40.8 |
| long.opus | 180.006 | 6.4 / 0.6 | 0.1 / 0.0 |

Per target, err in ms (sequential / fresh):

- **clicks.wav** — 0: -0.0; 5.75: 0.0 / -0.1; 0.5: 0.0 / -0.0; 2.25: -0.0 / -0.1; 8.6: -0.1 / -0.1; 8.8: -0.2 / -0.1
- **long.wav** — 0: 0.1; 10.25: 0.0 / 0.0; 0.5: 0.1 / 0.1; 30.75: 0.0 / -0.0; 150.33: -0.0 / -0.0; 61.5: -0.0 / -0.0; 175.8: -0.0 / -0.0; 95.1: 0.1 / 0.0; 120.6: -0.0 / -0.0; 178.8: -0.0 / -0.0
- **clicks-cbr.mp3** — 0: 0.2; 5.75: -1.1 / -1.1; 0.5: 25.1 / 25.0; 2.25: 25.1 / 25.0; 8.6: -1.2 / -1.2; 8.8: -1.2 / -1.1
- **clicks-vbr-noxing.mp3** — 0: 25.1; 5.75: -285.4 / -285.3; 0.5: 133.2 / 133.2; 2.25: -23.8 / -23.8; 8.6: no beep / no beep; 8.11: 461.1 / 461.0
- **clicks-vbr-xing.mp3** — 0: -0.1; 5.75: 21.9 / 21.8; 0.5: 25.1 / 25.0; 2.25: 25.0 / 25.0; 8.6: 21.8 / -16.9; 8.8: 21.8 / 1.0
- **clicks.flac** — 0: 0.0; 5.75: -0.0 / -0.1; 0.5: -0.0 / -0.1; 2.25: 0.0 / -0.1; 8.6: -0.1 / -0.2; 8.8: -0.0 / -0.0
- **clicks.m4a** — 0: -0.1; 5.75: -0.1 / -0.0; 0.5: -0.1 / -0.1; 2.25: -0.1 / 0.0; 8.6: -0.1 / -0.2; 8.8: -0.2 / -0.0
- **clicks.opus** — 0: -8.5; 5.75: -2.0 / -2.0; 0.5: -2.0 / -2.0; 2.25: -2.0 / -2.0; 8.6: -2.0 / -2.0; 8.81: -2.0 / -2.0
- **long-cbr.mp3** — 0: 0.1; 10.25: 23.0 / 23.0; 0.5: 23.1 / 23.1; 30.75: 23.0 / 23.0; 150.33: -1.0 / -1.0; 61.5: 23.0 / 23.0; 175.8: -1.0 / -1.0; 95.1: -0.9 / -0.9; 120.6: -1.0 / -1.0; 178.8: -1.0 / -1.0
- **long-vbr-noxing.mp3** — 0: 23.1; 10.25: 289.1 / 289.0; 0.5: -28.9 / -28.9; 30.75: 15845.0 / 15845.0; 150.33: 24233.0 / 24233.0; 61.5: 41651.0 / 41651.0; 175.8: 44423.0 / 44423.0; 95.1: -20125.0 / -20125.0; 120.6: 623.0 / 623.0; 1002.53: no beep / no beep
- **long-vbr-xing.mp3** — 0: 0.1; 10.25: 1368.3 / 1368.3; 0.5: 23.1 / 23.1; 30.75: 435.1 / 435.1; 150.33: -149.1 / -149.1; 61.5: -88.8 / -88.8; 175.8: 334.3 / 334.3; 95.1: 155.5 / 155.5; 120.6: 182.9 / 182.9; 178.8: 334.3 / 358.8
- **long.flac** — 0: 0.1; 10.25: 0.0 / 0.0; 0.5: 0.1 / 0.1; 30.75: -0.0 / -0.0; 150.33: -0.0 / -0.0; 61.5: -0.0 / 2.6; 175.8: -0.0 / -0.0; 95.1: 0.0 / 0.0; 120.6: -0.0 / -0.0; 178.8: 0.0 / -0.0
- **long.m4a** — 0: 0.1; 10.25: 0.0 / 0.0; 0.5: 0.1 / 0.1; 30.75: -0.0 / -0.0; 150.33: -0.0 / -0.0; 61.5: -0.0 / -0.0; 175.8: -0.0 / -0.0; 95.1: 0.0 / 0.0; 120.6: -0.0 / -0.0; 178.8: -0.0 / -0.0
- **long.ogg** — 0: 0.1; 10.25: -2.6 / -2.6; 0.5: 0.1 / 0.1; 30.75: -21.3 / -21.3; 150.33: -21.4 / -21.4; 61.5: -21.4 / -21.4; 175.8: -21.4 / -21.4; 95.1: -21.3 / -21.3; 120.6: -21.3 / -21.3; 178.8: 490.6 / 490.6
- **long.opus** — 0: -6.4; 10.25: 0.0 / 0.0; 0.5: 0.1 / 0.1; 30.75: -0.0 / -0.0; 150.33: -0.0 / -0.0; 61.5: -0.0 / -0.0; 175.8: -0.0 / -0.0; 95.1: 0.0 / 0.0; 120.6: 0.0 / -0.0; 178.81: -0.0 / -0.0

Notes:
- `clicks.opus` shows −2.0 ms where `long.opus` shows 0. Its reference is a 44.1 kHz WAV that
  Chromium resamples to 48 kHz, while Opus is decoded at 48 kHz natively. The difference is the
  resampler's latency, not a seek error. From 0, Opus is −6.4 ms (`long.opus`), which is the
  312-sample pre-skip.
- `long-vbr-noxing.mp3` at 1002.53 (`duration` − 1.2) ended immediately, past the real end.
  `clicks-vbr-noxing.mp3` at 8.6 landed after the last burst.
- `long.flac` fresh 61.5 = 2.6 ms occurred once (0.0 in the other run). That segment's
  ScriptProcessor blocks arrived irregularly, so it counts as tap jitter.
- CBR MP3 errors take exactly two values: +23.0 ms (+25.1 ms at 44.1 kHz), the 1105-sample
  encoder delay; or −1.0 ms, the delay minus one 1152-sample frame. FFmpeg's CBR seek labels a
  frame by its index and does not re-apply the delay, so the label is sometimes one frame off.

**Model check** (`toc.ts`: Xing TOC entry → byte → frame → true time, plus encoder delay):

MP3 TOC model (toc.ts) vs measured, sequential pass, ms:

- **clicks-vbr-xing.mp3** (5 targets): measured − model ∈ [26.1, 64.7]; measured ∈ [21.8, 25.1]
- **long-vbr-xing.mp3** (9 targets): measured − model ∈ [-0.5, 24.0]; measured ∈ [-149.1, 1368.3]

On `long-vbr-xing.mp3`, measured minus model is +24.0 ms (exactly one frame) for the seven
interior TOC entries, and within 0.5 ms for entries 0 and 99. On the 10 s file the model does not
apply. Chromium had already read the whole file, and FFmpeg seeks with the frame index it built
while reading, so the error is just the delay (+22…25 ms) or −17…+1 ms on a fresh element.

**Sweeps** (`--sweep 1.37:177.37:2 --rec 1.3`: one element, play 1.3 s, then seek 2 s further,
so every target lies just past data the demuxer has already read):

| File | Targets | err, ms |
|---|---|---|
| long-vbr-xing.mp3 | 89 | **+23.0 at every target** (the encoder delay only, no TOC error) |
| long-cbr.mp3 | 89 | +23.0 (45 targets) or −1.0 (43 targets); one tap glitch at 93.37 (+9.7) |
| long.ogg | 89 | **+356 at first, then stepping down by 21.3 ms (1024 samples) to +64** by 147 s. Two runs were identical |
| long.opus, long.m4a | 50 (to 99.37) | 0.0 (Opus −6.4 from 0) |
| long.flac | 50 | 0.0 until 37.37, then **+2.7 for the rest** (+5.3 once) |
| long.wav | 89 | 0.0; one tap glitch at 91.37 (+20.6), which did not reproduce on rerun |

What the sweeps add:
- **VBR+Xing error depends on history.** While reading, FFmpeg indexes every frame it
  demuxes, and a later seek uses the nearest indexed frame before the TOC. A seek into audio
  already read in one stretch from the start is off only by the delay (+23 ms). The first seek
  into unread audio pays the TOC error (main run: up to +1.37 s). Audio read after that jump
  keeps the jump's error: in the sequential pass, 178.8 gave +334, the same as the earlier jump
  to 175.8, while a fresh element gave +359.
- **Vorbis depends on history too, and it is not frame-accurate.** The same run of short forward
  seeks gives a deterministic +356 ms that shrinks one block at a time. Far jumps give −21.3 ms,
  and a seek near the end gives +491 ms. Opus, in the same Ogg container, is exact, so the cause
  is in Chromium's Vorbis path, not the demuxer.
- **Render-quantum slips.** On FLAC (sweep) and CBR MP3 (rerun at 85–97 s: +23 → +25.7, −1 →
  +1.7), the element's clock moved 128 frames (2.67 ms) ahead of its audio once and stayed there
  for the rest of the element's life. Three slips in about 1,000 segments, all while other agents
  were loading the machine. This is a property of the element → Web Audio bridge, not of seeking.
  Tests need slack for it, or a fresh element per target.
- **Tap glitches.** A ScriptProcessor block that arrives late shifts the tap's timeline. This
  happened twice, at WAV 91.37 and CBR 93.37, and neither reproduced. The product engine's
  AudioWorklet tap with a frame counter (ADR-008) avoids this. A test should still measure each
  target over at least two bursts and retry once if they disagree.
