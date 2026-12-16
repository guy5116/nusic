> Draft from the spike. The accepted text is ADR-012 in docs/DECISIONS.md, which supersedes this file.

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

### Spec changes

**ytdlp-runner.md §1 Invocations.** Replace the **Resolve** and **Candidate search** blocks with:

> ```ts
> const common = [ '--ignore-config', '--no-plugin-dirs', '--js-runtimes', `deno:${tools.deno}`,
>   '--cache-dir', paths.ytdlpCache, '--socket-timeout', '30' ];
> ```
>
> **Resolve** (preview cards, playlist expansion, live and duration checks):
>
> ```ts
> [ ...common, '--flat-playlist', '-J', '--', url ]
> ```
>
> **Candidate search** (matcher and Find music; ADR-012). Plain YouTube search: one process, one request, no JS runtime needed.
>
> ```ts
> // query: from matching.md §3 or typed in Find music; NFC, control characters removed, at most 200 characters
> [ ...common, '--extractor-args', 'youtubetab:skip=webpage',
>   '--flat-playlist', '-J', '--', `ytsearch10:${query}` ]
> ```
>
> Find music passes two targets in one process, `ytsearch10:${q} "provided to youtube by"` and `ytsearch10:${q}`, and gets one JSON line per target.

Add to the **Notes** list:

> - Do not use the YouTube Music search URL (`…/search?q=…#songs`) for candidates: yt-dlp's flat entries for it carry only `id` and `title` (ADR-012). `music.youtube.com` links are still resolved and downloaded as usual.
> - `youtubetab:skip=webpage` skips the client-config page, so a search costs one request. If searches start failing, drop it before anything else.
> - Don't use `--playlist-end`: it is a deprecated alias that is missing from `--help`. Where a limit is needed, use `-I :N`. `ytsearch10:` already caps results.
> - yt-dlp starts Deno only to solve challenges and ignores a `deno:<path>` that doesn't exist, so `common` is safe to use before Deno is installed.
> - Contract test (`test:net`): one search returns entries with `id`, `title`, `duration` and `channel`, and the hinted query returns at least one entry whose `description` starts with `Provided to YouTube by`.

**ytdlp-runner.md §7 Binaries.** Replace the section body with:

> - Nusic manages the official **unpacked** builds (ADR-012): `yt-dlp_linux.zip`, `yt-dlp_linux_aarch64.zip`, `yt-dlp_win.zip`, `yt-dlp_win_arm64.zip` and `yt-dlp_macos.zip`. They bundle Python, the tagging libraries and yt-dlp-ejs.
> - Install:
>   - Verify the zip against the same release's `SHA2-256SUMS`.
>   - Extract it into `userData/tools/yt-dlp/<version>/`. Refuse absolute paths, `..` segments and symlink entries, and keep the executable bit.
>   - Write a SHA-256 manifest of the extracted files. Diagnostics' "verify" re-checks it.
>   - Run the executable at the archive root: `yt-dlp_linux` on Linux. Confirm the other names when implementing.
> - Not used:
>   - The one-file executables (`yt-dlp_linux`, `yt-dlp.exe`, …). They extract about 85 MiB into `TMPDIR` on every start, start about 200 ms slower, and leave the extracted files behind when their process tree is killed.
>   - `yt-dlp` (zipimport), which needs a system Python.
> - Never run `yt-dlp -U`. The unpacked builds don't self-update, and the tool manager owns updates.
> - Size: about 96 MB per Linux version on disk. Two versions are kept for rollback.

**matching.md §1 Flow per item, step 3.** Replace with:

> 3. **Query** (§3) and fetch candidates with one yt-dlp YouTube search per query (ytdlp-runner.md §1, ADR-012). Cache results by normalized query for 30 days in `match_cache`.

**matching.md §2 Normalization.** Add after rule 4:

> 5. A candidate whose description starts with `Provided to YouTube by` is an **art track** (a YouTube Music song). Its snippet reads `Provided to YouTube by <label> <title> · <artist> · <artist> … <album> ℗ …` and is truncated.
>    - Its artists are the ` · `-separated segments after the title. Compare the last one by prefix, because it runs into the album name.
>    - Its channel name (for example `Release - Topic`) is not an artist.

**matching.md §3 Queries.** Replace the Q1 row and add a sentence under the table:

> | Q1 | `{primary artist} {title} "provided to youtube by"` | Always |
>
> Q1's quoted phrase steers results toward art tracks (ADR-012); Q0, Q2 and Q3 are plain searches. `golden:eval` compares Q1 with and without the phrase.

**matching.md §4 Scoring.** Replace these rows:

> | Artist | 0.25 | Best similarity between any source artist and the candidate's artists (art tracks, §2) or its cleaned channel name |
> | Duration | 0.25 | Δ ≤ 2 s → 1.0; ≤ 5 s → 0.85; ≤ 10 s → 0.5; ≤ 20 s → 0.15. Search durations are whole seconds from the displayed length (±1 s) |
> | Source type | 0.10 | Art track (§2) 1.0; verified channel whose cleaned name matches a source artist 0.7; other 0.3 |
> | Album | 0.05 | Similarity of album names. Search results carry no album, so this is usually left out |

**services.md §1.** In the "yt-dlp → YouTube, YouTube Music" row, change **Used for** to:

> Downloads, resolving links, candidate search (YouTube web search, one request each; ADR-012)

**phase-2-downloads.md §2.6 Find music.** Replace the first two bullets with:

> - Type a song, artist or album → candidates from YouTube search through the same candidate fetcher the matcher uses (ADR-012). One yt-dlp process runs the art-track-hinted and the plain query; art tracks are listed first, de-duplicated by ID.
> - Each result shows title, artist (art-track artists or channel), duration, thumbnail (cropped square), an "in library" badge, a 15-second preview on the preview deck, and Download. Search results carry no album; it appears once a result is resolved.
