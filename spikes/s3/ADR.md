> Draft from the spike. The accepted text is ADR-018 in docs/DECISIONS.md, which supersedes this file.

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
   - **Approximate:** VBR MP3 with a Xing header, bounded by its TOC at about 1% of the duration. Also Ogg Vorbis, measured up to 0.5 s and dependent on history.
   - **Unbounded:** MP3 without a Xing/VBRI header. Neither `duration` nor the position after a seek can be trusted.
3. **Library duration wins.** The scanner parses with `duration: true`. The deck's `duration`, the progress bar and MediaSession `setPositionState` use the library's `duration_ms` whenever it is known, never the element's estimate.
4. **Precise positions for Approximate and Unbounded tracks come from decoded audio.** Once a track is on a BufferDeck (ADR-008), seeks and position come from the buffer, which is sample-exact. Until then, the position is approximate within the class bound. Nusic does not try to correct Chromium's estimate: the error depends on FFmpeg internals and on seek history.
5. **Phase 1 tests the classes** (spec changes below), with a frequency-coded 180 s seek fixture instead of the 10 s identical clicks.

**Consequences.**
- No handler change is required. Two nits do not affect Chromium, which never sends these ranges:
  - An invalid range (`bytes=500-100`) or an unknown unit should be ignored and answered 200 (RFC 9110 §14.2), but the handler sends 416.
  - The range unit is case-insensitive, but the handler treats `Bytes=` as invalid (416).
- **ADR-008's handoff window does not hold after a seek.** The ±20 ms window around `el.currentTime` misses CBR MP3 (+23 ms), Vorbis (up to 0.5 s) and VBR MP3 (up to 1.4 s, or tens of seconds without Xing). After a seek on those tracks, the search must cover the class bound, or the handoff must be skipped until the next track. At the handoff, the shown position jumps to the true one. Also, the first MP3 frame after a seek decodes to silence (bit reservoir), so capture should not start right at a seek.
- **Features that rely on position inherit the error until the handoff:** synced lyrics (4.7), A–B loops, resume and MPRIS position. Downloads default to MP3 V0 (STATUS decision #4), which is VBR with Xing, so they fall in the Approximate class. Flagged for the maintainer.
- **Doctor (4.8) gains a check:** "MP3 without a seek header", fixed by an explicit, previewed lossless remux.
- **A Chromium update can change MP3 and Vorbis seeking.** The Phase 1 test pins the classes and will notice.
- **The 10 s identical-click fixtures cannot show errors of 0.5 s or more** (they alias), and they are too short to expose TOC error. They are replaced.

### Spec changes

**docs/spec/architecture.md §3, `nusic-media` handler.** Replace items 2 and 3 with:

> 2. Implement HTTP Range by hand. Parse a single `bytes=` range and open `fs.createReadStream(path, { start, end })`. Return 206 with `Content-Range`, `Accept-Ranges: bytes`, `Content-Length` and the right `Content-Type`. An unsatisfiable range gets 416 with `Content-Range: bytes */<size>`. A multi-range request gets 200 with the full body. HEAD gets the same headers and no body.
>
>    Chromium's media loader only sends open-ended `bytes=N-` requests: one at load, one for the file's tail, and one per seek outside its buffer. It aborts the previous request each time, so a cancelled response body must close its file stream.
>
>    Never serve media through `net.fetch('file://…')`. With a `Range` header it answers 200 without `Content-Range` and returns only the slice (ADR-018).
> 3. CORS: if the request `Origin` is in `allowedOrigins()`, echo it in `Access-Control-Allow-Origin`, send `Vary: Origin`, and expose `Content-Range`, `Content-Length` and `Accept-Ranges`. The engine sets `crossOrigin = 'anonymous'` on media elements. Without both halves, a `MediaElementAudioSourceNode` outputs zeros and Chromium logs "MediaElementAudioSource outputs zeroes due to CORS access restrictions" (ADR-018).

**docs/spec/architecture.md §7, after the MediaElementDeck / BufferDeck bullets.** Add:

> **Seek accuracy and duration (ADR-018).** On the MediaElementDeck, `currentTime` reports the requested time after a seek. The audio may be elsewhere, by an amount that stays until the next seek:
>
> | Class | Formats | Error after a seek |
> |---|---|---|
> | Exact | WAV, FLAC, M4A/AAC, Opus | ≤ 0.2 ms (rarely a 2.7 ms slip under load) |
> | Frame | CBR MP3 | ≤ encoder delay + 1 frame (≤ 26 ms) |
> | Approximate | VBR MP3 with a Xing/LAME header; Ogg Vorbis | MP3: the Xing TOC's quantization on a jump into unread audio, up to about 1% of the duration. Vorbis: up to 0.5 s, dependent on seek history |
> | Unbounded | MP3 without a Xing/VBRI header | The element's `duration` is a bitrate guess (5.6× too long measured), and seeks are off by tens of seconds |
>
> - The deck's `duration` is the library's `duration_ms` whenever it is known, never the element's estimate. The progress bar and MediaSession `setPositionState` use it.
> - A BufferDeck is sample-exact. Once a track is on one, its position comes from the buffer.
> - The element → buffer handoff assumes `el.currentTime` is within ±20 ms only for Exact tracks, or before any seek. After a seek on any other class, search within the class bound or skip the handoff for that track.

**docs/spec/phase-1-library-playback.md §1.1, Pass 1 bullet.** Replace with:

> - Pass 1 reads tags and technical info only (`skipCovers`, `duration: true`), so the library becomes browsable fast. `duration: true` makes music-metadata count frames for MP3 without a Xing/VBRI header and read the last page of Ogg/Opus; Nusic never stores a bitrate estimate (ADR-018).

**docs/spec/phase-1-library-playback.md §1.4.** Add a bullet:

> - The deck reports the library's `duration_ms`, not the element's. Seek positions on VBR MP3 and Vorbis are approximate (ADR-018) and are not presented as exact.

**docs/spec/phase-1-library-playback.md, Exit criteria.** Replace "`[auto]` Seek lands within the per-format accuracy set by spike S3." with:

> - [ ] `[auto]` Seek accuracy on the MediaElementDeck (ADR-018). Use the seek fixtures (testing.md §5), with a fresh element per target and targets 0.5, 10.25, 30.75, 95.1 s and the duration − 1.2 s. Measure `currentTime` minus the audible position against the WAV reference:
>   - ≤ 10 ms for WAV, FLAC, M4A and Opus
>   - ≤ 35 ms for CBR MP3
>   - ≤ 1% of the duration for VBR MP3 with a Xing header
>   - ≤ 1 s for Ogg Vorbis
>   - VBR MP3 without a Xing header: the deck's `duration` equals the library's within 50 ms, and seeking to every target plays without error

**docs/spec/testing.md §4.** Add a bullet:

> - Seek accuracy is measured as in spike S3 (`spikes/s3/`):
>   - A tap after the deck (the engine's AudioWorklet tap) records samples with their audio-clock frame and the element's `currentTime`.
>   - Each burst onset is identified by its frequency and mapped onto element time.
>   - The result is compared with the WAV reference measured the same way, which cancels the pipeline's constant latency.
>   - Each target is measured over at least two bursts. If they disagree by more than 1 ms, the target is retried once, because tap timing glitches under load.

**docs/spec/testing.md §5, Fixtures table.** Add a row:

> | Seek set | `npm run gen:fixtures` | 180 s at 48 kHz. At every whole second k a 60 ms tone burst of 400 + 40·(k mod 90) Hz starts with a sharp onset, so each second is identifiable. Under it, a noise bed above 8 kHz is silent for the first 12 s, then changes level every 15 s so VBR bitrates vary. Encoded as WAV (reference), CBR MP3, VBR MP3 with and without a Xing header, M4A, Opus, Ogg Vorbis and FLAC (generator: `spikes/s3/gen.ts`). It replaces the 10 s identical clicks, which alias errors of 0.5 s or more and hide TOC error |

**docs/spec/phase-4-listening-library-tools.md §4.8.** Add a check:

> - MP3s without a Xing/VBRI header: their seeking and duration are unreliable in playback (ADR-018). The fix is a lossless stream-copy remux that writes the header (`ffmpeg -c:a copy`), previewed and undoable like every batch fix.

**docs/STATUS.md, Decisions for the maintainer.** Add to row 4 (default download format):

> MP3 V0 is VBR. On the element deck its seek position can be off by up to about 1% of the duration until the track is on a BufferDeck (ADR-018). CBR 320, Opus and M4A seek exactly.
