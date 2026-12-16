# yt-dlp runner

Check every flag against the pinned binary's `--help`. A contract test parses that output and fails if a flag used here is missing.

## 1. Invocations

**Resolve** (preview cards, playlist expansion, live and duration checks):

```ts
[ '--ignore-config', '--no-plugin-dirs', '--js-runtimes', `deno:${tools.deno}`,
  '--cache-dir', paths.ytdlpCache, '--socket-timeout', '30',
  '--flat-playlist', '-J', '--', url ]
```

**Candidate search** (matcher and Find music; exact form set by ADR-012):

```ts
// YouTube Music song results; fall back to `ytsearch5:<query>`
[ ...common, '--flat-playlist', '--playlist-end', '5', '-J', '--',
  `https://music.youtube.com/search?q=${encodeURIComponent(query)}#songs` ]
```

**Preview clip:** as download, plus `--download-sections '*30-45'`, into the preview cache.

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
  '--extract-audio', '--audio-quality', opts.mp3Quality,          // '0' = V0
  ...(opts.format === 'mp3' ? ['--audio-format', 'mp3'] : []),    // omitted = keep the original codec
  '--write-thumbnail', '--convert-thumbnails', 'jpg',
  ...(opts.sponsorblock ? ['--sponsorblock-remove', 'music_offtopic'] : ['--no-sponsorblock']),
  ...(opts.splitChapters ? ['--split-chapters'] : []),

  '--match-filters', '!is_live & live_status!=is_upcoming',       // belt and braces; resolve already rejects these
  '--max-filesize', opts.maxFilesize,
  '--no-overwrites', '--no-mtime',
  '--socket-timeout', '30', '--retries', '5', '--fragment-retries', '5',
  '--sleep-requests', '1',

  '--newline', '--progress', '--progress-delta', '0.5',           // --print implies --quiet; --progress keeps progress
  '--progress-template', 'download:NUSIC_PROGRESS %(progress)j',
  '--progress-template', 'postprocess:NUSIC_PP %(progress)j',
  '--print', 'after_move:NUSIC_DONE %(.{id,title,track,artist,artists,album,release_year,duration,channel,channel_id,uploader,webpage_url,filepath})j',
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
- Parse stdout and stderr line by line. Sentinel prefixes (`NUSIC_PROGRESS`, `NUSIC_PP`, `NUSIC_DONE`) are unambiguous; every other line goes to the job log, redacted.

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
| Proxy variables | Only if the user configured a proxy in settings | |

No secrets are ever placed in the environment.

## 3. Stages and timeouts

| Stage | Detected by | Timeout |
|---|---|---|
| Resolve | Process running | 60 s total |
| Download | `NUSIC_PROGRESS` lines | No progress for 120 s |
| Post-processing | `NUSIC_PP` lines (`started`, `finished`, with the post-processor's name) | max(180 s, 1.5 × media duration) per post-processor |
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

## 7. Binaries

- Use the official self-contained yt-dlp builds (they include the Python runtime and tagging libraries). Confirm current release asset names when implementing the tool manager.
- The one-file build unpacks itself on every start, which adds latency to each search. Spike S4 measures it against the unpacked build; ADR-012 records which one Nusic manages.
