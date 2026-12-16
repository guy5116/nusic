# Spike S2 — Gapless playback

Decides ADR-008 (see `ADR.md`). Measured on Electron 45.7.0 / Chrome 156.0.8078.129, CachyOS (Linux 7.3), Hyprland, PipeWire 1.6.12 through its Pulse server at 48 kHz. Windows was not measured.

## Method

- **Harness** (`main.cjs`, `page/`): a standalone Electron app with a hidden, sandboxed, context-isolated window (`backgroundThrottling: false`, `autoplayPolicy: 'no-user-gesture-required'`, like the engine window). The page gets the engine's CSP (scheme renamed) and loads audio from `s2-media://`, a privileged stream scheme with hand-rolled Range and CORS like `nusic-media://`. It uses a temporary userData folder and never touches `out/` or `src/`.
- **Graph**: sources → mix gain → the engine's limiter (`DynamicsCompressor`, −1 dB, ratio 20) → recorder tap (AudioWorklet, loaded from `'self'`) → gain 0 → destination. Output is muted after the tap, so the spike is silent but uses the real device path.
- **Fixtures**: `tests/fixtures/generated/audio` (gapless-1/2 as WAV, FLAC and MP3 V2 with Xing; clicks-*), plus `gen.sh`, which writes these into `out/`: the same 441 Hz split as M4A (AAC 128k, ffmpeg edit list), Opus, Ogg Vorbis and 320k CBR MP3 (Info tag); two no-metadata variants, MP3 without Xing/LAME (`-write_xing 0`) and M4A without an edit list (`-use_editlist 0`); and 5-minute pink-noise + chord beds as MP3 V0, MP3 320, FLAC 16/44.1, FLAC 24/96, AAC 256k and Opus 160k.
- **Measuring the join** (`page/analysis.mjs`, self-check: `node spikes/s2/page/analysis.mjs`). Least-squares fit of the 441 Hz sine (a·sin + b·cos) on a window before the seam and a window after it. The phase difference gives the shift modulo one period. The span where neither fit explains the signal (|residual| > 10% of amplitude) settles the whole number of periods and tells silence (gap) from overlap. Also reported: the largest residual near the seam and the largest sample step relative to the sine's steepest slope (1.0 = clean; a click is ≫ 1). The self-check covers gap 0/37/1105, 20 lost samples and a 300-sample overlap at 44.1 and 48 kHz.
- **Where the signal starts** in a decoded file: the same phase fit plus a coarse onset gives `lead` (frames before reference sample 0) and `trail` (frames after the last reference sample).
- **Click → audio**: `performance.now()` and `ctx.getOutputTimestamp()` at the call, then the recorder reports the first frame above 1e-4. *render* = that frame's context time minus `ctx.currentTime` at the call. Its floor is the limiter's 6 ms (288-frame) pre-delay, and it cannot resolve below one render burst. *audible* = when the frame reaches the device, via `getOutputTimestamp`. That includes `outputLatency` and is Chromium's estimate, not a loopback recording.
- **Approaches**
  - **(a1)** Element plays gapless-1. gapless-2 is decoded and started at `ctx.currentTime + (el.duration − el.currentTime)`, polled from 0.5 s before the end.
  - **(a2)** Same-track handoff. The element plays; at 1.5 s the decoded buffer of the same file starts at T with an offset taken from `el.currentTime`, and the element is hard-cut at T. Misalignment is measured on the beep grid (clicks fixtures) and by cross-correlating noise.
  - **(a2 + xcorr)** As (a2), but the element's true position comes from normalized cross-correlation of 2048 captured output frames against the decoded buffer (±100 ms search).
  - **(b)** Both decoded with `decodeAudioData`, `s1.start(t0)`, `s2.start(t0 + b1.duration)`. Rendered offline at 44.1 and 48 kHz and captured live.
  - **(c)** A minimal MP3 demuxer (frame sync plus Xing/LAME tag) → WebCodecs `AudioDecoder` → transferable `postMessage` → a streaming AudioWorklet. Runs in a 44.1 kHz context because the worklet does not resample.
- **Memory**: renderer RSS (`app.getAppMetrics`) while holding 1–3 decoded 5-minute tracks.

## Rerun

```sh
spikes/s2/gen.sh                                  # extra fixtures → spikes/s2/out (needs ffmpeg with libmp3lame, libopus, libvorbis)
node spikes/s2/page/analysis.mjs                  # analysis self-check
node_modules/.bin/electron spikes/s2/main.cjs     # all steps, ~2.5 min, silent → out/results.json
node spikes/s2/summarize.mjs                      # the tables below
# one or more steps: --only=env,decode,join,latency,live,align,hints,webcodecs,memory → out/results-<steps>.json
```

`npm run gen:fixtures` must have run first.

## Results

Two full runs plus partial reruns gave the same numbers, except for run-to-run spread where noted.

### Environment

- Device 48 kHz. With `latencyHint: 'playback'`: baseLatency 21.3 ms, outputLatency 215–264 ms.
- `AudioDecoder.isConfigSupported`: mp3, aac (`mp4a.40.2`), opus, flac and vorbis are all `true`.
- Under the engine CSP, an AudioWorklet module from `'self'` loads. A `blob:` worklet is **blocked** (`script-src 'self'` violation).
- `crossOriginIsolated` is false and `SharedArrayBuffer` is unavailable.

### Does `decodeAudioData` trim encoder delay and padding? Yes, whenever the file carries the metadata

Frames decoded from gapless-1 (gapless-2 is identical). Expected is 132300 at 44.1 kHz and 144000 at 48 kHz (decodeAudioData resamples to the context rate).

| file | ctx rate | frames | lead | trail |
|---|---|---|---|---|
| .wav / .flac | 44100 | 132300 | 0 | 0 |
| .mp3 (VBR, Xing + LAME tag) | 44100 | 132300 | 0 | 0 |
| .cbr.mp3 (Info + LAME tag) | 44100 | 132300 | 0 | 0 |
| **.noxing.mp3** (no Xing/LAME) | 44100 | 133632 | **1105** | **227** |
| .m4a (AAC, edit list) | 44100 | 132300 | 0 | 0 |
| **.noelst.m4a** (no edit list) | 44100 | 133324 | **1024** | 0 |
| .ogg (Vorbis) | 44100 | 132300 | 0 | 0 |
| .opus (pre-skip) | 44100 | 132300 | −0.1 | 0.1 |
| all of the above | 48000 | 144000 | 0 (Opus ±0.11) | 0 |
| .noxing.mp3 / .noelst.m4a | 48000 | 145449 / 145114 | 1202.7 / 1114.6 | 246.3 / −0.6 |

For reference, the ffmpeg CLI decodes all of these to exactly 132300 frames (Opus: 144000 at 48 kHz). ffprobe reports the MP3 `start_time` as 0.025057 s = 1105 samples. The MP3's LAME tag says delay 576 and padding 756, so 116 × 1152 − 576 − 756 = 132300.

- **WebCodecs does not trim.** `AudioDecoder` fed the MP3 frames (Info frame skipped) outputs 133632 frames: lead 1105, trail 227. Trimming `delay + 529` at the start and keeping `frames × 1152 − delay − padding` gives 132300.
- **Not verified:** M4A carrying only an `iTunSMPB` atom and no edit list (no tool here writes the iTunes freeform atom), and the transient peak memory inside `decodeAudioData`.

### (b) Decode first: the join

**Offline**, gapless-1 → gapless-2 via `start(t0 + b1.duration)`:

| format | gap @44.1k | gap @48k | max residual / A | step ratio |
|---|---|---|---|---|
| wav, flac | 0 | 0 | 0.0003 / 0.0025 | 1.00 / 1.08 |
| mp3 (Xing), cbr.mp3 | 0 | 0 | ≤ 0.0085 | ≤ 1.22 |
| m4a (edit list) | 0 | 0 | 0.0446 | 1.16 |
| ogg, opus | 0 | 0 | ≤ 0.0195 | ≤ 1.17 |
| **noxing.mp3** | **1332 samples = 30.2 ms** | **1449 = 30.2 ms** | 0.84 | 1.18 |
| **noelst.m4a** | **1024 = 23.2 ms** | **1114 = 23.2 ms** | 0.73 | 1.1–1.58 |

If Nusic trims the no-metadata files itself using the true values, they also join at 0. Re-trimming the already-trimmed formats changes nothing.

- **Resampling is clean.** decodeAudioData resamples each file to 48 kHz separately, and that leaves no measurable seam: residual 0.25% of amplitude and no step.
- **The AAC residual is not a gap.** Its 4.5% is a few samples of codec edge error: no shift and no step.

**Live** (48 kHz device), buffer → buffer: flac, mp3 and m4a all joined with a gap of 0 samples (step ratio 1.08 / 1.22 / 1.16).

### (a) Element first

| variant | result |
|---|---|
| (a1) element → next track's buffer at the boundary, naive clock mapping | −97.5 samples (**2.0 ms overlap**), step ratio 1.9 (a click), in 6/6 runs (flac and mp3) |
| (a2) same-track handoff mid-track, naive (`el.currentTime`) | 0.9–3.3 ms off (−43 … −160 frames over all runs; the buffer runs ahead) |
| (a2) same-track handoff, aligned by cross-correlation | **0 frames** in 3/3 runs, correlation 1.000; step took 118–165 ms (mostly waiting for the 2048-frame capture) |

The cross-correlation result shows something useful: the element's output through `MediaElementAudioSourceNode` and the `decodeAudioData` buffer resampled to the same rate are sample-identical (correlation 1.000). A sample-exact handoff only needs the element's position, and the naive mapping cannot provide it.

### (c) WebCodecs + AudioWorklet (MP3 prototype)

| | result |
|---|---|
| join, self-trim from LAME tag | **0 samples**, step 1.18 |
| join, no trim | 1332 samples (30.2 ms) |
| click → audio, 5-min MP3 V0 / 320 | render 6–29 ms; audible 279–304 ms |

The prototype runs under the engine CSP. A real deck would also need:
- demuxers for MP4, Ogg and FLAC
- the trim logic for every container
- a resampler in the worklet whenever the file rate ≠ the context rate (this prototype used a 44.1 kHz context)
- seeking per format
- backpressure

Without `SharedArrayBuffer`, PCM moves by transferable `postMessage`.

### Click → audio (median of 3, 5-minute files unless noted)

| approach | file | render ms | audible ms | decode ms (× realtime) |
|---|---|---|---|---|
| (a) element | any of the 6 formats | 6 (first ever: 49) | 287–296 | — |
| (b) decode first | MP3 V0 | 902 | 1185 | 892 (336×) |
| (b) | MP3 320 | 966 | 1256 | 963 (312×) |
| (b) | FLAC 16/44.1 | 817 | 1103 | 730 (411×) |
| (b) | FLAC 24/96 (107 MB) | 1286 | 1570 | 1111 (270×) |
| (b) | AAC 256k | 923 | 1207 | 903 (332×) |
| (b) | Opus 160k | 710 | 993 | 695 (432×) |
| (b) | 3-second FLAC | 6 | 287 | 7 |
| (c) WebCodecs | MP3 V0 / 320 | 6 | 289 / 290 | — |

The cost of decode-first grows with track length, at about 0.7–1.1 s per 5 minutes on this CPU, and fails the ≤ 700 ms target for ordinary tracks. Element and WebCodecs start within one render burst.

On this machine, the "audible" floor of about 245–290 ms is the output latency PipeWire's Pulse server reports, whatever the hint:

| latencyHint | baseLatency | outputLatency | element audible |
|---|---|---|---|
| playback | 21.3 | 263 | 284–286 |
| balanced | 10 | 238 | 250–253 |
| interactive | 10.7 | 229 | 244 |
| 0.05 | 50.7 | 350 | 353–391 |

### Memory

Decoded PCM is float32: frames × channels × 4 bytes, at the **context** rate. decodeAudioData resamples, so a 96 kHz file costs the same as a 44.1 kHz file once decoded at 48 kHz.

| | per minute (stereo) | 5-minute track | 300 MB holds |
|---|---|---|---|
| 44.1 kHz context | 21.2 MB (20.2 MiB) | 105.8 MB | 14.2 min |
| 48 kHz context | 23.0 MB (22.0 MiB) | 115.2 MB | 13.0 min |

Measured renderer RSS while holding decoded 5-minute tracks at 48 kHz:

| buffers held | run 1 | run 2 |
|---|---|---|
| 1 | +110 MB | +84 MB |
| 2 | +225 MB | +200 MB |
| 3 | +345 MB | +320 MB |

That is about the PCM size per track. RSS returns to baseline after the references are dropped and GC runs.
