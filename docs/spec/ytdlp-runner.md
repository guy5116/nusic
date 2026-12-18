# yt-dlp runner

Check every flag against the pinned binary's `--help`. A contract test parses that output and fails if a flag used here is missing.

## 1. Invocations

```ts
const common = [ '--ignore-config', '--no-plugin-dirs', '--js-runtimes', `deno:${tools.deno}`,
  '--cache-dir', paths.ytdlpCache, '--socket-timeout', '30' ];
```

**Resolve** (preview cards, playlist expansion, live and duration checks):

```ts
[ ...common, '--flat-playlist', '-J', '--', url ]
```

**Candidate search** (matcher and Find music; ADR-012). Plain YouTube search: one process, one request, no JS runtime needed.

```ts
// query: from matching.md §3 or typed in Find music; NFC, control characters removed, at most 200 characters
// common, with '--no-js-runtimes' in place of the Deno runtime (search needs none; ADR-140)
[ ...common, '--extractor-args', 'youtubetab:skip=webpage',
  '--flat-playlist', '-J', '--', `ytsearch10:${query}` ]
```

Find music passes two targets in one process, `ytsearch10:${q} "provided to youtube by"` and `ytsearch10:${q}`, and gets one JSON line per target. Each line's `id` is its query, which tells the two apart; the process costs two requests (ADR-140).

**Preview clip:** as download, plus `--download-sections '*30-45'` (`'*0-15'` for a video shorter than 45 s), into the preview cache. The clip keeps its own codec (no `-x`/`--audio-format`) and writes no thumbnail (ADR-143).

**Download** (one track per process; playlists are expanded at resolve into child jobs):

```ts
const args = [
  '--ignore-config',                         // never load user or system configs
  '--no-plugin-dirs',                        // never load plugins
  '--no-playlist',
  '--js-runtimes', `deno:${tools.deno}`,     // YouTube challenge solving
  '--ffmpeg-location', tools.ffmpegDir,
  '--cache-dir', paths.ytdlpCache,
  '--paths', stagingDir, '--paths', `temp:${stagingTmp}`,

  // Nusic owns final names (ADR-004). Every file type gets an ID-based template.
  '--output', '%(id)s.%(ext)s',
  '--output', 'thumbnail:%(id)s.%(ext)s',
  '--output', 'chapter:%(id)s.%(section_number)03d.%(ext)s',

  '--format', 'bestaudio/best',
  '--extract-audio',
  ...(opts.format === 'mp3'                                        // omitted = keep the original codec
    ? ['--audio-format', 'mp3', '--audio-quality', opts.mp3Quality] : []), // '0' V0, '2' V2, '320K' (ADR-121)
  '--write-thumbnail', '--convert-thumbnails', 'jpg',
  ...(opts.sponsorblock ? ['--sponsorblock-remove', 'music_offtopic'] : ['--no-sponsorblock']),
  ...(opts.splitChapters ? ['--split-chapters'] : opts.section ? [] : ['--embed-chapters']), // whole: chapters stay in the file (ADR-483)

  '--match-filters', '!is_live & live_status!=?is_upcoming',      // belt and braces; `?` lets items with no live status pass (ADR-101)
  '--max-filesize', opts.maxFilesize,
  '--no-overwrites', '--no-mtime',
  '--socket-timeout', '30', '--retries', '5', '--fragment-retries', '5',
  '--sleep-requests', '1',

  '--newline', '--progress', '--progress-delta', '0.5',           // --print implies --quiet; --progress keeps progress
  '--progress-template', 'download:NUSIC_PROGRESS %(progress)j',
  '--progress-template', 'postprocess:NUSIC_PP %(progress)j',
  '--print', 'after_move:NUSIC_DONE %(.{id,title,track,artist,artists,album,album_artist,album_artists,track_number,disc_number,genre,genres,release_year,release_date,duration,channel,channel_id,uploader,webpage_url,filepath})j', // ADR-124
  '--no-quiet',                                                   // undoes --print's --quiet: size-cap and filter skips get printed (ADR-146)
  '--', url,                                                      // already validated: new URL(), http(s), screened
];
spawn(tools.ytdlp, args, { shell: false, windowsHide: true, cwd: stagingDir, env: toolEnv(), detached: isPosix });
```

Notes:

- Pacing between jobs belongs to the scheduler's rate budget (phase-2-downloads.md §2.3), so `--sleep-interval` is not used here.
- `%(…)j` output is ASCII-safe JSON by default, so sentinel lines survive any console encoding.
- Remote components stay disabled (yt-dlp's default). Official binaries include the challenge-solver scripts; with a system yt-dlp, Diagnostics checks for the "no supported JavaScript runtime" and "challenge solving failed" warnings.
- If the user chose a system Node instead of Deno, pass `--no-js-runtimes --js-runtimes node:<path>`.
- With `--split-chapters`, yt-dlp may keep the unsplit file; the pipeline deletes it. Chapter titles come from the resolve JSON, not from file names.
- Parse stdout and stderr line by line. Sentinel prefixes (`NUSIC_PROGRESS`, `NUSIC_PP`, `NUSIC_DONE`) are unambiguous; every other line goes to the job log, redacted. With `--no-quiet`, all three and yt-dlp's own `[download]` lines arrive on stdout, warnings and errors on stderr; nothing may rely on an order between the two pipes (ADR-101, ADR-146).
- Do not use the YouTube Music search URL (`…/search?q=…#songs`) for candidates: yt-dlp's flat entries for it carry only `id` and `title` (ADR-012). `music.youtube.com` links are still resolved and downloaded as usual.
- `youtubetab:skip=webpage` skips the client-config page, so a search costs one request. If searches start failing, drop it before anything else.
- Don't use `--playlist-end`: it is a deprecated alias that is missing from `--help`. Where a limit is needed, use `-I :N`. `ytsearch10:` already caps results. A followed channel's re-check reads only its newest 50 uploads with `-I :50` (ADR-214).
- yt-dlp starts Deno only to solve challenges and ignores a `deno:<path>` that doesn't exist, so `common` is safe to use before Deno is installed.
- Contract test (`test:net`): one search returns entries with `id`, `title`, `duration` and `channel`, and the hinted query returns at least one entry whose `description` starts with `Provided to YouTube by`.

## 2. Environment

`toolEnv()` builds the environment from scratch; it does not inherit the user's.

| Variable | Value | Why |
|---|---|---|
| `HOME`, `USERPROFILE`, `XDG_CONFIG_HOME`, `XDG_CACHE_HOME`, `APPDATA`, `LOCALAPPDATA` | Directories under `userData/toolhome/` | User configs and plugins never load |
| `PATH` | Managed tool directories plus a minimal system path | Predictable binary lookup |
| `TMPDIR`, `TEMP`, `TMP` | The job's staging temp directory | Cleanup is contained |
| `DENO_DIR` | `userData/tools/deno-cache` | Deno cache stays in app data |
| `DENO_NO_UPDATE_CHECK` | `1` | No background update check |
| `LANG` | `C.UTF-8` | Stable text handling |
| `PYTHONDONTWRITEBYTECODE` | `1` | A verified tool tree never changes under itself (ADR-029, ADR-085) |
| `PYTHONNOUSERSITE` | `1` | A system yt-dlp never loads code from the user site-packages under `HOME` (ADR-085) |
| `SystemRoot` (Windows only) | The system's own value | Windows processes cannot start sockets or the crypto provider without it (ADR-085) |
| Proxy variables | Only if the user configured a proxy in settings | |

No secrets are ever placed in the environment.

## 3. Stages and timeouts

| Stage | Detected by | Timeout |
|---|---|---|
| Resolve | Process running | 60 s total |
| Download | `NUSIC_PROGRESS` lines | No progress for 120 s |
| Post-processing | `NUSIC_PP` lines (`started`, `finished`, with the post-processor's name), except `ThumbnailsConvertor`, which runs before the download (ADR-126) | max(180 s, 1.5 × media duration) per post-processor, `ThumbnailsConvertor` included |
| Whole job | — | 4 × media duration + 10 minutes |

On timeout or cancel, kill the whole process tree, wipe the staging directory, and retry with backoff if attempts remain.

## 4. Cookies

- Off by default. A job uses `--cookies-from-browser` only when the user enabled it for that job after a warning that the account can be rate-limited or flagged, with a suggestion to use a secondary account.
- Because the environment is scrubbed, pass the profile explicitly: `--cookies-from-browser <browser>[+<keyring>]:<absolute profile path>`, resolved by main from the real home directory. On Linux also pass through `DBUS_SESSION_BUS_ADDRESS` and `XDG_RUNTIME_DIR` for that job only, so the keyring can be reached.
- Nusic never stores, copies or logs cookies.

## 5. PO tokens

YouTube is gradually requiring a proof-of-origin token for some clients, and yt-dlp cannot generate it itself; by default it uses clients that don't need one. Nusic disables plugin loading, which is how token providers are normally installed. If downloads start failing for this reason, map it to `PO_TOKEN`, point the user to "Update yt-dlp", and open an ADR on shipping a token provider as a managed tool. Do not enable plugin directories as a quick fix.

## 6. Error mapping

Heuristic patterns; keep them in one module with tests built from captured output samples.

| Output pattern | Code | Message | Fix action |
|---|---|---|---|
| "Sign in to confirm you're not a bot" | `YT_BOT_CHECK` | YouTube is rate-limiting this network | Pause the source, auto-retry later; optional cookies with warning |
| "This content isn't available, try again later" / HTTP 429 | `RATE_LIMITED` | Too many requests for now | Pause the source bucket and back off |
| "No supported JavaScript runtime" / "challenge solving failed" / "Signature solving failed" | `JS_RUNTIME` | YouTube's challenge solver failed | Check Deno in Diagnostics; update yt-dlp |
| PO token required | `PO_TOKEN` | YouTube asked for a token this version can't provide | Update yt-dlp |
| "HTTP Error 403" | `HTTP_403` | The site refused the download | Update yt-dlp (try nightly) |
| "Requested format is not available" | `NO_FORMAT` | No audio stream available | Update yt-dlp; open source |
| "Video unavailable" / "Private video" | `UNAVAILABLE` | This item isn't available | Skip |
| "not available in your country" | `GEO_BLOCKED` | Blocked in your region | Skip |
| "Sign in to confirm your age" | `AGE_GATE` | Age-restricted | Optional cookies with warning |
| Members-only / premium-only | `MEMBERS_ONLY` | Needs a membership | Skip |
| Live or upcoming | `LIVE` | Live streams can't be downloaded | Skip |
| "File is larger than max-filesize" | `TOO_LARGE` | Bigger than your size limit | Raise the limit and retry |
| DNS or connection failure | `OFFLINE` | No connection | Retry when online |
| ffmpeg or ffprobe not found | `FFMPEG_MISSING` | ffmpeg isn't installed | Install via Tools |
| `ENOSPC` | `DISK_FULL` | Out of disk space | Pause the queue; open Storage settings |
| Stage timeout | `TIMEOUT` | The download stalled | Retry |

As built (phase-2 §2.7, ADR-145 to ADR-149):

- The patterns live in `src/main/downloads/errors.ts`; the fixes per code in `fixesFor` (`src/shared/downloads.ts`). Each row has a fake yt-dlp scenario of captured or transcribed output (`tests/fixtures/fake-tools/scenarios/`, the header says which) and a test in `runner.test.ts`.
- An `ERROR:` line decides the code, except that a warning naming its cause wins over the error it caused: a `JS_RUNTIME` or `PO_TOKEN` warning before "Requested format is not available" or a 403.
- A fix is a button that runs a command (`downloads.retry`, `tools.update`, `nav.go` to Download tools, Diagnostics or Library folders) or something main does by itself: "Pause the source" requeues the job and the row says when it resumes; "Skip" leaves the job out of "Retry all failed", and Retry stays available. "Open Storage settings" opens Library folders until the settings UI exists (6.6). "Retry when online" is a Retry, after main has tried the job three times in all by itself (ADR-112).
- Not built: cookies for `YT_BOT_CHECK` and `AGE_GATE` (ADR-147), "try nightly" (the yt-dlp channel setting does that), and "open source" (every failed row already links its source).
- "Details" shows the job's redacted log as text; "Copy debug report" puts a redacted report on the clipboard (ADR-148).

## 7. Binaries

- Nusic manages the official **unpacked** builds (ADR-012): `yt-dlp_linux.zip`, `yt-dlp_linux_aarch64.zip`, `yt-dlp_win.zip`, `yt-dlp_win_arm64.zip` and `yt-dlp_macos.zip`. They bundle Python, the tagging libraries and yt-dlp-ejs.
- Install:
  - Verify the zip against the same release's `SHA2-256SUMS`.
  - Extract it into `userData/tools/yt-dlp/<version>/`. Refuse absolute paths, `..` segments and symlink entries, and keep the executable bit.
  - Write a manifest of every extracted file: relative path, size and SHA-256.
  - Run the executable at the archive root: `yt-dlp_linux`, `yt-dlp_linux_aarch64`, `yt-dlp.exe` (Windows x64), `yt-dlp_arm64.exe` (Windows Arm) and `yt-dlp_macos`, read from each archive's central directory in the 2026.12.12 release (ADR-092).
- Before the first spawn in each app session, verify the whole tree against the manifest, off the main thread: every listed file matches, and no unlisted file exists. On a mismatch, refuse to run and offer a reinstall. Diagnostics' "verify" runs the same check (security.md §3, ADR-029).
- Not used:
  - The one-file executables (`yt-dlp_linux`, `yt-dlp.exe`, …). They extract about 85 MiB into `TMPDIR` on every start, start about 200 ms slower, and leave the extracted files behind when their process tree is killed.
  - `yt-dlp` (zipimport), which needs a system Python.
- Never run `yt-dlp -U`. The unpacked builds don't self-update, and the tool manager owns updates.
- Size: about 96 MB per Linux version on disk. Two versions are kept for rollback.
