# Phase 4 — Listening experience and library tools

**Goal:** playback quality and library management on par with the best desktop players, with a nicer face.

Read with: architecture.md §7, data-model.md, security.md §8, ADR-008 and ADR-009.

## 4.1 Engine v2: gapless and crossfade

- Implement ADR-008: element first, background `decodeAudioData` of the current and next track, cross-correlation-aligned element → buffer handoff mid-track, then buffer → buffer boundaries scheduled on the audio clock. Decoded buffers respect the memory cap (current + next only); over the cap, fall back to a short crossfade. After a seek, the handoff's search window covers the format's seek-error class, and MP3s without a Xing/VBRI header skip the handoff (architecture.md §7, ADR-018).
- A **gapless run** is consecutive tracks of the same album in order (setting: always attempt).
- Do not trim encoder delay or padding: `decodeAudioData` already does it for MP3 (Xing/LAME), MP4 (edit list), Opus and Vorbis (ADR-008).
- **Crossfade** 0–12 s, equal-power. Album-aware: off between consecutive tracks of one album.
- **Skip silence** at track boundaries uses the analyzer's offsets at playback time only; files are untouched.
- OS media controls keep working during buffer playback (ADR-007).

## 4.2 Loudness and analysis pipeline

- One ffmpeg pass per track produces everything: EBU R128 integrated loudness and true peak, leading and trailing silence, and waveform peaks. Never three separate decodes.
- Scheduling: the playing track and the queue first, then recently added, then the backlog. Worker count defaults to half the cores, pauses on battery, and is adjustable. Progress shows in Diagnostics. A large library takes hours; that is expected and resumable.
- Every ffmpeg call follows security.md threat 5.
- **Normalization:** off, track, album, or auto (album when an album plays in order). Target LUFS is a setting (default −14). Gain formula in data-model.md. Peak protection prevents clipping when gain is positive.

## 4.3 EQ and output

- 10-band graphic EQ (31 Hz–16 kHz) with presets; a parametric mode; AutoEQ `ParametricEQ.txt` import.
- Auto-preamp = −(largest positive band gain). The safety limiter stays on.
- Output device picker. The engine lists `audiooutput` devices (the `speaker-selection` check from ADR-011 gives labels) and switches with `setSinkId`. It creates contexts with `new AudioContext({ sinkId })` and never issues a no-op `setSinkId('')` before a real id: on Chromium 156 that sequence reported the new id but played silence. Device profiles key on the device id, which is stable per profile, and fall back to the label.
- Per-device profiles (`device_profiles`): EQ preset and volume cap switch when the selected or default device changes. Device identity on Linux can be coarse; if two devices can't be told apart, fall back to manual switching and say so.
- Balance and mono downmix.

## 4.4 Extras and unsupported formats

- Sleep timer (end of track, or N minutes with a fade), A–B loop, resume position for tracks over 20 minutes.
- Playback speed 0.5–2× with pitch preservation. This forces the MediaElementDeck and disables gapless while active.
- Hearing protection from security.md §8.
- **Fallback playback** for formats Chromium can't decode (ALAC, WMA, APE, WavPack, AIFF): transcode with ffmpeg on first play into an app cache (lossless sources → FLAC, lossy → Opus), LRU-capped at 2 GB by default. Originals are untouched. Needs ffmpeg installed; otherwise the track stays listed as unsupported with an explanation.

## 4.5 Smart playlists, ratings, history

- Rule builder: field, operator, value; nested AND/OR; limit and sort; live updating. Rules are JSON compiled to **parameterized** SQL.
- Built-ins: Recently Added, Most Played, Never Played, Rediscover (loved, not played in 6 months), Heavy Rotation (last 30 days).
- Ratings (0–5), Loved, play and skip counts, full history. Write an ADR defining "play" and "skip" precisely (suggested: a play counts after 30 s or half the track; a skip is leaving before 30 s after at least 2 s).

## 4.6 Metadata editor and auto-tag

- Single and bulk edits with a diff preview, "apply to whole album", case fixer, tags from filename, filename from tags.
- Writes go through `TagWriter` (ADR-009). They are atomic, preserve frames Nusic doesn't understand, and keep an existing ID3v2 tag's version. Each write goes into the undo log with a snapshot of the previous tags.
- Editing tags on watched-root files is an explicit action and says which files will change.
- **Auto-tag** (opt-in): MusicBrainz lookup; AcoustID fingerprints for unknown files through ffmpeg's `chromaprint` muxer when the ffmpeg in use has it; fpcalc for an ffmpeg without it (Arch's, for one) waits on the maintainer (ADR-275). Always proposed as a diff. Release choice follows the rule in phase-2-downloads.md §2.4.

## 4.7 Lyrics

- Sources in order: embedded (USLT/SYLT or the format's equivalent), sidecar `.lrc`, LRCLIB (opt-in).
- Fetched lyrics are cached in the app cache. Writing `.lrc` files next to the music is a separate setting, off by default for watched roots. (Built: kept in the library database's `track_lyrics`; the `lyrics.writeLrc` setting writes `.lrc` files in the managed folder only by default, ADR-280, ADR-284.)
- Basic synced view now; styling comes in Phase 7.
- **Tap-to-sync editor** for creating `.lrc` files by tapping along.
- **Lyrics search:** index lyrics in `lyrics_fts`; a `lyrics:` filter and a "Lyrics" group in search results.

## 4.8 Library Doctor

Each check produces a list and a previewed, undoable batch fix:

- Missing files; exact duplicates (`audio_hash`); likely duplicates (fingerprint, or fuzzy tags plus duration)
- Missing or low-resolution art
- Inconsistent album artists that split one album
- Suspicious bitrate: a file tagged high-bitrate whose spectrum cuts off low is likely a transcode (show an ffmpeg spectrogram)
- Clipping; untagged files
- MP3s without a Xing/VBRI header: their seeking and duration are unreliable in playback (ADR-018). The fix is a lossless stream-copy remux that writes the header (`ffmpeg -c:a copy`), previewed and undoable like every batch fix.

## 4.9 Stats and scrobbling

- Local-only dashboard: top tracks, artists and albums by period, listening time, streaks, an hour-of-day heatmap. Imported history is included and labeled.
- Scrobbling (opt-in) to ListenBrainz (token) and Last.fm (the user's own key and secret), with `scrobble_queue` for offline use. Standard rules: tracks over 30 s; scrobble at half the track or 4 minutes.
- Deletion wording everywhere: "Remove from library" (database only) versus "Delete file" (OS trash, confirmation, undo toast, optional "don't download again").

## Exit criteria

- [ ] `[auto]` A generated continuous sine split across two files plays through a gapless boundary with a measured gap under 5 ms for WAV, FLAC, MP3 (Xing/LAME), M4A (edit list), Ogg Vorbis and Opus, rendered through an `OfflineAudioContext` at 44.1 and 48 kHz (phase fit on both sides of the seam; testing.md §4).
- [ ] `[auto]` In the e2e flavor, the element → buffer handoff on a noise fixture lands within ±1 frame of the element's position, measured on the worklet tap.
- [ ] `[auto]` A play command at the start of a gapless run never waits on `decodeAudioData`: click → audio matches the element deck's budget (testing.md §8).
- [ ] `[auto]` A +12 dB EQ boost never clips at the output (auto-preamp plus limiter, measured).
- [ ] `[auto]` Decoded-buffer memory stays under the cap across a 20-track album run.
- [ ] `[auto]` One analysis pass yields loudness, silence offsets and peaks; a hostile playlist-as-audio fixture is rejected before ffmpeg runs.
- [ ] `[auto]` Smart playlists update when play counts change; rule compilation is parameterized (injection fixture).
- [ ] `[auto]` A forced kill during a tag write never corrupts the file (fault injection); undo restores every previous tag value and picture exactly, leaves frames Nusic never wrote untouched, and leaves the audio packets unchanged (padding and text encodings may differ).
- [ ] `[auto]` Speed ≠ 1× switches to the element deck and back without losing position.
- [ ] `[auto]` In the engine, `enumerateDevices()` returns labeled `audiooutput` entries and no labeled `audioinput`, and `getUserMedia({ audio: true })` rejects with `NotAllowedError`.
- [ ] `[local]` Analysis of the 20,000-track fixture runs in the background without breaking the idle-CPU budget for playback; throughput recorded.
- [ ] `[manual]` Listening check: no audible gap on a real gapless album; crossfade and normalization sound right; device switching applies the right EQ.
- [ ] `[manual]` Windows: the output picker lists devices by name and switching moves playback.
