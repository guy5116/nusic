> Draft from the spike. The accepted text is ADR-008 in docs/DECISIONS.md, which supersedes this file.

## ADR-008 — Gapless strategy

**Context.** A gapless boundary needs both tracks on BufferDecks scheduled on the audio clock (architecture.md §7). The question was how the first track of a run gets onto a BufferDeck without a slow start, and whether Nusic must trim encoder delay and padding itself.

Spike S2 measured three approaches on Electron 45.7.0 (Chrome 156) on Linux, using PipeWire's Pulse server at 48 kHz, under the engine's CSP:
- (a) start on the element, then hand off to a decoded buffer
- (b) decode the whole file first
- (c) WebCodecs `AudioDecoder` plus a streaming AudioWorklet

The joins were measured on rendered and captured samples, by fitting the phase of a 441 Hz sine split at sample 132300 on both sides of the seam (`spikes/s2/README.md`). Findings:
- **Chromium already trims.** `decodeAudioData` trims priming and padding from MP3 (Xing/Info + LAME tag, VBR and CBR), AAC in MP4 (edit list), Ogg Vorbis and Opus (pre-skip). Every file decoded to exactly 132300 frames, with the signal at frame 0, in 44.1 kHz and 48 kHz contexts. FLAC and WAV are exact too.
- **Without metadata nothing is trimmed, by anyone.** An MP3 with no Xing/LAME tag decodes with lead 1105 and trail 227 (a 30.2 ms gap). An M4A with no edit list decodes with lead 1024 (23.2 ms). WebCodecs `AudioDecoder` never trims: lead 1105 and trail 227 even with a LAME tag present.
- **(b) is gapless but slow to start.** Buffer to buffer with `next.start(prevStart + prev.duration)` gave **0 samples** gap for all seven metadata-bearing formats, at both rates, offline and live, with no click. Resampling each file separately leaves no seam. But a click must wait for the whole file to decode: 0.70–1.29 s per 5-minute track (270–430× realtime), so 1.0–1.6 s until audible. That fails the ≤ 700 ms target and grows with track length.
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
- **Device latency dominates "audible" start time on Linux.** PipeWire's Pulse server reports 230–260 ms output latency for every `latencyHint` (`interactive` saves about 40 ms over `playback`). No approach can beat that floor, so click → audio budgets are measured to the first frame rendered by the graph, with `outputLatency` recorded separately (testing.md §8).
- **Seeking.** A seek on a BufferDeck restarts the source at the new offset. A seek on the element before the handoff simply delays the handoff. Speed ≠ 1× still forces the element and disables gapless.

Evidence: `spikes/s2/README.md`; `spikes/s2/page/analysis.mjs` is the seam-measurement method for the 4.1 tests.

### Spec changes

**architecture.md §7 Audio engine.** Replace the **BufferDeck** bullet with:

> - **BufferDeck:** `fetch` + `decodeAudioData` → `AudioBufferSourceNode`. Sample-accurate start. `decodeAudioData` resamples to the context rate and already trims encoder delay and padding from MP3 (Xing/LAME), MP4 (edit list), Opus and Vorbis (ADR-008). Costs memory at the context rate: seconds × rate × channels × 4 bytes (23.0 MB per stereo minute at 48 kHz; a 5-minute track is 115 MB).

Replace the first two bullets under "Rules that follow from this" with:

> - A gapless boundary needs **both** tracks on BufferDecks, scheduled on the audio clock (`next.start(prevStart + prevDuration)`).
> - **Getting the first track of a run onto a BufferDeck (ADR-008).** Playback always starts on the MediaElementDeck. If the track starts a gapless run and current + next fit the cap, the engine decodes the current track, then the next, in the background. When the current buffer is ready, it hands off from element to buffer mid-track:
>   - Capture 2048 frames of the element deck's output through an AudioWorklet tap that reports `currentFrame`.
>   - Locate them in the decoded buffer by normalized cross-correlation (±20 ms around the `el.currentTime` estimate; accept a peak ≥ 0.9, otherwise retry on a later window).
>   - Start the BufferDeck at a scheduled time T at the matched offset, and ramp element out and buffer in over 10 ms at T.
>
>   The element clock alone is 1–3 ms off, which is not good enough. If no handoff succeeds by 2 s before the end, the boundary uses the crossfade fallback.
> - Decoded buffers: at most the current and the next track, budgeted before decoding as duration × context rate × channels × 4 bytes and capped (default 300 MB, a setting). A buffer is released when its track ends. Over the cap, skip the handoff and fall back to a short crossfade.
> - Nusic does not trim encoder delay or padding itself. Files without gapless metadata (MP3 without a Xing/LAME tag, MP4 without an edit list) play with their codec priming (23–30 ms).
> - AudioWorklet modules are bundled files served from `nusic-app://`; the engine CSP (`script-src 'self'`) blocks `blob:` worklets.

**phase-4-listening-library-tools.md §4.1.** Replace the first bullet with:

> - Implement ADR-008: element first, background `decodeAudioData` of the current and next track, cross-correlation-aligned element → buffer handoff mid-track, then buffer → buffer boundaries scheduled on the audio clock. Decoded buffers respect the memory cap (current + next only); over the cap, fall back to a short crossfade.

Replace the bullet "Trim encoder delay and padding from LAME/iTunSMPB information only if spike S2 showed Chromium does not already do it." with:

> - Do not trim encoder delay or padding: `decodeAudioData` already does it for MP3 (Xing/LAME), MP4 (edit list), Opus and Vorbis (ADR-008).

Replace the first exit criterion with, and add after it:

> - [ ] `[auto]` A generated continuous sine split across two files plays through a gapless boundary with a measured gap under 5 ms for WAV, FLAC, MP3 (Xing/LAME), M4A (edit list), Ogg Vorbis and Opus, rendered through an `OfflineAudioContext` at 44.1 and 48 kHz (phase fit on both sides of the seam; testing.md §4).
> - [ ] `[auto]` In the e2e flavor, the element → buffer handoff on a noise fixture lands within ±1 frame of the element's position, measured on the worklet tap.
> - [ ] `[auto]` A play command at the start of a gapless run never waits on `decodeAudioData`: click → audio matches the element deck's budget.

**testing.md §4 Audio tests without a sound card.** Replace the third bullet with:

> - "No audible gap" is asserted as: a continuous sine split across two files shows, at the seam, a shift under 5 ms and no residual above 10% of the amplitude. Both are found by least-squares fitting the sine's phase on each side of the seam (method: `spikes/s2/page/analysis.mjs`).

**testing.md §8 Performance budgets.** Replace the last three rows with:

> | Decoded gapless buffers | Current + next track only; ≤ 300 MB by default (a setting; ADR-008) |
> | Click → audio, element deck | < 150 ms from the command to the first frame rendered by the graph (worklet tap). Record `ctx.outputLatency` separately: device latency is outside Nusic's control (PipeWire's Pulse server reports 230–260 ms) |
> | Click → audio at the start of a gapless run | Same as the element deck; the click never waits for a decode (ADR-008) |

**phase-2-downloads.md §2.4 Post-processing pipeline.** Append to the "Format options" paragraph:

> Encodes keep their gapless metadata: MP3 output keeps ffmpeg's Xing/LAME header (never `-write_xing 0`), and M4A keeps its edit list. Chromium trims encoder delay from these, and Nusic does not (ADR-008).

**phase-8-lab.md.** Replace the "Streaming decode engine" row's description with:

> WebCodecs + AudioWorklet: true streaming gapless with constant memory, which removes the decoded-buffer cap for long tracks. ADR-008 did not choose it. It needs Nusic's own demuxers (MP4, Ogg, FLAC), its own delay and padding trim (`AudioDecoder` trims nothing), an in-worklet resampler and seeking per format.
