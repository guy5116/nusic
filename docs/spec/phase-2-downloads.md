# Phase 2 — Download engine

**Goal:** paste a link or search by name, and get correctly tagged files in the right folder, reliably and safely.

Read with: ytdlp-runner.md, naming.md, services.md, security.md (§3 child processes, §4 network).

## 2.1 Tool manager

- Manages yt-dlp, ffmpeg + ffprobe and Deno (later perhaps fpcalc: AcoustID fingerprints use ffmpeg's `chromaprint` muxer where the ffmpeg has it, and adding fpcalc is the maintainer's call, ADR-275). For each: discover (app-managed directory → user-configured path → `PATH`), check version, install, update, verify, roll back.
- **Sources:** yt-dlp and Deno from their GitHub releases. ffmpeg from the distro package on Linux (recommended there); on Windows prefer the yt-dlp project's FFmpeg-Builds, which carry fixes yt-dlp relies on, with gyan.dev release builds as the alternative. Use versioned release URLs, not rolling "latest" links that disappear.
- **Verification:** published SHA-256 checksums for everything; yt-dlp's signed checksum file where the release provides one, against a public key pinned in the repo (adding an OpenPGP library needs approval; without it, checksum only, and say so in Diagnostics).
- **Layout:** `userData/tools/<name>/<version>/` with an atomically switched `current` pointer. Keep the previous version for rollback.
- **Integrity:** app-managed binaries are hash-pinned; the unpacked yt-dlp tree by a per-file manifest verified before each session's first spawn (ADR-029). System binaries follow the ownership rule in security.md §3 and are never hash-pinned, since system updates change them.
- yt-dlp channel: stable by default, nightly optional. Daily update check that notifies; auto-update is opt-in. Every YouTube-related error offers "Update yt-dlp".
- **Consent:** first run explains each tool (purpose, size, source, license) and installs only on confirmation. Deno is the largest download; say so.
- Diagnostics shows each tool's path, version, origin (managed or system) and health.

## 2.2 Vertical slice: one URL to a playable file

Build the thinnest end-to-end path first: one YouTube URL → resolve → download → MP3 in the managed folder with title and artist → indexed → playable. No queue UI, no options. This proves the runner, staging, filing and indexing before the rest is layered on.

## 2.3 Job system and rate budget

- Persisted state machine: `queued → resolving → downloading → postprocessing → tagging → filing → indexing → done`. Terminal states: `failed`, `canceled`, `skipped_duplicate`, `needs_review`.
- Survives restarts: queued jobs resume; jobs caught mid-flight restart with a fresh staging directory.
- Each job has its own staging directory `userData/staging/<jobId>/`. Nothing touches the library until the filing step's atomic move.
- **Rate budget.** Concurrency alone is not enough: YouTube limits signed-out sessions to roughly 300 videos an hour, and yt-dlp's own guidance is 5–10 seconds between downloads.
  - A token bucket per source. YouTube and YouTube Music share one: default 240 requests per hour, counting searches, resolves and downloads.
  - Job starts against one source are spaced 5–10 s apart with jitter. Concurrency defaults to 2 (maximum 4) and applies after spacing.
  - The Downloads view shows an honest ETA ("about 50 minutes for 200 tracks") and explains the pacing.
  - On a bot check or HTTP 429: pause that source's bucket, back off exponentially with jitter, resume automatically.
- Global pause; per-job cancel and retry; "retry all failed".
- **Guards before download:**
  - Duplicate: a known `(kind, source_id)` → skip. In `excluded_sources` → skip with reason. A fuzzy match (normalized artist and title, duration within 3 s) → ask, with "remember my choice".
  - Live or upcoming items are rejected at resolve with a clear message.
  - Duration over 4 hours or estimated size over the cap needs confirmation.
  - Disk-space preflight against the floor.
- Downloads view: active (stage, progress, speed, ETA), queued (drag to reprioritize), history (filter failed, open source, log excerpt).

## 2.4 Post-processing pipeline

Nusic owns everything after yt-dlp exits.

1. Read the `NUSIC_DONE` JSON and enumerate the staging directory. With chapter splitting, discard the unsplit original and pair each chapter file with its title from the resolve data.
2. **Metadata.** Prefer structured fields (`track`, `artists`, `album`, `release_year`; present for YouTube Music songs). Otherwise parse the title with a rules engine: `Artist - Title`; strip bracketed noise such as "(Official Video)", "[Lyrics]", "(Audio)", "HD", "4K", "MV"; pull featured artists from brackets; map "<name> - Topic" channels to the artist.
3. **MusicBrainz enrichment** (if the user enabled it): recording search by artist, title and duration; accept only when one result clearly leads (similarity ≥ 0.9 and duration within 3 s). **Release choice:** keep the source's album if it gave one; otherwise prefer an official *Album* release over singles and compilations, earliest first. When importing a whole album URL, lock every track to the same release.
4. **Cover art:** Cover Art Archive `front-1200` when a release is matched; otherwise the downloaded thumbnail, center-cropped to a square by the tasks window (minimum 500 px, maximum 1400 px).
5. Queue loudness analysis.
6. **Write tags** through `TagWriter` (ADR-009: taglib-wasm in the tagger utility, ADR-127): title, artists, album, album artist, track and disc numbers with totals, year, genres, front cover, and a `NUSIC_SOURCE` custom field with the source URL (a setting can turn the source field off). Multiple artists and genres are stored as separate values, each format in its native way. MP3 gets an ID3v2 tag in the version set by `tags.id3v2Version` (default 2.4) and no ID3v1.
7. **File** it with the naming template (naming.md), index it, clean staging.

Format options: **MP3 V0** (default) or **Original** (best available stream, no re-encode). The UI explains that converting YouTube's Opus or AAC to MP3 loses a little quality and costs space, and offers V2 and 320 kbps as alternatives. A source that is already MP3 is copied, not re-encoded. Encodes keep their gapless metadata: MP3 output keeps ffmpeg's Xing/LAME header (never `-write_xing 0`), and M4A keeps its edit list. Chromium trims encoder delay from these, and Nusic does not (ADR-008).

## 2.5 Import UX

- Global Import (Ctrl+I): paste one or many URLs, or drop URLs or text on the window. Each URL is screened (security.md §4) and then resolved into a preview card: title, uploader, duration, thumbnail (through `nusic-media://thumb/…`), item count. Playlists show checkable entries with "already in library" badges.
- URLs that arrive by deep link, clipboard or drop are shown first; resolving waits for the user's confirmation.
- Per-import options with defaults in settings: format, destination root, naming template with live preview, split by chapters, MusicBrainz enrichment, add to a playlist.
- **SponsorBlock trimming** of non-music sections is asked about once in onboarding (it contacts a third-party API with a hash prefix of the video ID). Default off until answered.
- Sources at launch: YouTube, YouTube Music (songs, albums, playlists), SoundCloud, Bandcamp, Internet Archive. Other URLs fall under "Other (experimental)" with a per-URL confirmation.

## 2.6 Find music

A search box inside Nusic for people who don't have a link.

- Type a song, artist or album → candidates from YouTube search through the same candidate fetcher the matcher uses (ADR-012). One yt-dlp process runs the art-track-hinted and the plain query; art tracks are listed first, de-duplicated by ID.
- Each result shows title, artist (art-track artists or channel), duration, thumbnail (cropped square), an "in library" badge, a 15-second preview on the preview deck, and Download. Search results carry no album; it appears once a result is resolved.
- Counts against the rate budget. Results are cached like matcher queries.

## 2.7 Error UX and diagnostics

- Map tool output to error codes with a human message and a fix button (ytdlp-runner.md §6). The raw log sits behind "Details".
- "Copy debug report" produces a redacted bundle: versions, the job's sanitized arguments, the last 200 log lines.

## Exit criteria

- [ ] `[auto]` With the fake yt-dlp (replays captured output), a job walks every state; cancel mid-download leaves nothing in the library or staging; a restart resumes the queue.
- [ ] `[auto]` Hostile metadata fixtures (titles with `../`, `CON`, `<script>`, 300 characters, RTL overrides) file safely and render as text. Chapter and thumbnail files in staging have ID-based names.
- [ ] `[auto]` URL screening rejects `--exec=…`, `-o/etc/x`, `file:///`, `javascript:`, and private-address hosts, all before any spawn.
- [ ] `[auto]` A deep-link URL causes no spawn and no network call until confirmed.
- [ ] `[auto]` The runner's argument list is validated against the pinned binary's `--help` (contract test).
- [ ] `[auto]` Stage timeouts: a silent post-processing step shorter than its allowance is not killed; a stalled download is.
- [ ] `[auto]` Rate budget: 500 queued YouTube jobs never exceed the configured hourly rate in a simulated clock test.
- [ ] `[auto]` Tool manager installs, verifies, switches and rolls back; a tampered managed binary is refused, and so is a changed, missing or added file inside the managed yt-dlp tree; a changed system binary is accepted.
- [ ] `[auto]` Tag round-trips pass on MP3, M4A, Opus, Ogg Vorbis and FLAC: every written value and the cover read back through music-metadata, a frame Nusic doesn't write survives, and the MD5 of the audio packets is unchanged (ADR-009).
- [ ] `[local]` On Windows, the managed unpacked yt-dlp build starts and runs a search; its `--version` startup time is recorded in STATUS.md (ADR-012).
- [ ] `[local]` `npm run test:net`: a YouTube Music album URL yields `Album Artist/Album/01 - Title.mp3` files with correct tags and square art; Find music returns sensible results for five queries.
- [ ] `[manual]` The first-run consent and tool install flow reads clearly.
