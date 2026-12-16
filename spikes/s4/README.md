# Spike S4: yt-dlp candidate search and binary flavor

Decides ADR-012 (final text in [ADR.md](ADR.md)). The run was `[local]` on 2026-12-15 on the dev machine: CachyOS, Linux 7.3.8, x86_64, 8 cores.

## Questions

1. Which fields come back per entry from YouTube Music search (`…/search?q=…#songs`, `--flat-playlist -J`) without a request per candidate? How does that compare with `ytsearchN:` on plain YouTube?
2. How long does each invocation take with the one-file build compared with the unpacked build?
3. Does YouTube extraction need Deno (or another JS runtime), and which flag selects it?

## Binaries

Both are official release assets. Each was checked against the checksum file published with its release and stored under `out/bin/` (gitignored).

| Asset | Version | SHA-256 | Check |
|---|---|---|---|
| `yt-dlp_linux` (one-file) | 2026.12.12 (published 2026-12-13) | `57fb976d662123be366065e364f0f4a8924007c2988c7b1ca3b309201333cc7a` | `sha256sum -c --ignore-missing SHA2-256SUMS`: OK |
| `yt-dlp_linux.zip` (unpacked) | 2026.12.12 | `37490532c844b62736f0625b355ef7af7f9006ffc7a7fcb51a4a0edd07294367` | same: OK |
| `unpacked/yt-dlp_linux` (executable inside the zip) | 2026.12.12 | `1af3328e06e46679c4fce14606ac3c3869cdff51372d94be6872ca3449ecc1b5` | (extracted) |
| `SHA2-256SUMS` | 2026.12.12 | `5c7f6f4e4a3be743b9e3bbf13f46a281e8441b8d921a4c4a55d639c0849b4949` (GitHub asset digest) | |
| `deno-x86_64-unknown-linux-gnu.zip` | v2.9.9 (published 2026-12-09) | `96d071a7efe3104f3aab665ea4cfd7be8268a9b0e1ecdb4648b0108da91dd909` | `sha256sum -c …zip.sha256sum`: OK |
| `deno` (inside the zip) | 2.9.9 (v8 15.8.62.23) | `db2a5857522380eb5181819a52be76d0d2dec03145873e0da95a322bf9ebd730` | (extracted) |

Windows assets, hashes taken from the same `SHA2-256SUMS` and not downloaded: `yt-dlp.exe` `4ecf269cf8d492df9a1e5c8b52658a2b531bb18cb7739045229707fa3d8c76b6` (23.7 MB) and `yt-dlp_win.zip` `838224680e56894d2873fad6441c29a6f52641d96f7ecfd03dd3c799be53a9d7` (24.0 MB).

I did not verify the GPG signature (`SHA2-256SUMS.sig`). The public key is not a release asset, and signature checking is outside S4's scope (phase-2 §2.1).

With `-v`, yt-dlp reports the one-file build as `linux_exe` and the unpacked build as `linux_dir`. Both bundle Python 3.14.11 and `yt_dlp_ejs-0.9.0`. The pyenv `yt-dlp` 2026.12.06 on `PATH` served only two purposes: a startup timing comparison, and reading its source.

## Method

The scripts sit next to this file. Their outputs go to `out/` (gitignored).

- `env.sh` provides `ytenv`, which runs a command with `env -i` and an app-owned `HOME`, `XDG_CONFIG_HOME`, `XDG_CACHE_HOME` and `TMPDIR` under `out/toolhome/`, plus `PATH=/usr/bin:/bin`, `LANG=C.UTF-8`, `DENO_DIR` and `DENO_NO_UPDATE_CHECK=1` (ytdlp-runner.md §2). Every call also passes `COMMON` (`--ignore-config --no-plugin-dirs --cache-dir out/toolhome/ytcache --socket-timeout 30`). `COMMON` depends on word splitting, so the scripts are bash.
- `search.sh <flavor> <name> [args] -- <targets…>` runs `ytenv <bin> $COMMON [args] --flat-playlist -I :10 -J -- <targets…>`, saves stdout and stderr, and appends the wall time to `out/search/timings.tsv`.
- `coverage.py out/search` builds the field-coverage table and the per-query summary below.
- `bench_startup.py 7 onefile=… unpacked=… pyenv=…` times `--version` 7 times per flavor, cold and warm. Before each cold run it evicts the build's files from the page cache with `posix_fadvise(DONTNEED)`, which needs no root.
- `killtest.sh` starts the one-file build blocked on stdin, sends `SIGKILL` to its process group, and checks `TMPDIR` afterwards.

I checked every flag against `--help` of 2026.12.12 (`out/help-2026.12.12.txt`). The following are present: `--ignore-config`, `--no-plugin-dirs`, `--js-runtimes`, `--no-js-runtimes`, `--remote-components`, `--cache-dir`, `--socket-timeout`, `--flat-playlist`, `-I/--playlist-items`, `-J`, `--extractor-args`, `--print` and `--sleep-requests`. **`--playlist-end` is absent.** The README lists it under "Redundant options" with the replacement `-I :NUMBER`, so the current spec's search command would fail the runner's `--help` contract test. I took the extractor argument `youtubetab:skip=webpage` from the README at the tag (§ "youtubetab") and confirmed it in the extractor source.

Exact search commands, all run through `search.sh`:

```sh
# q1: YTM song search, one-file, no JS runtime
search.sh onefile q1-ytm -v -- 'https://music.youtube.com/search?q=Queen%20Bohemian%20Rhapsody#songs'
# q1: plain YouTube search, same query
search.sh unpacked q1-yts -v -- 'ytsearch10:Queen Bohemian Rhapsody'
# q2–q7: both searches in one process, Deno enabled (q7 adds --extractor-args youtubetab:skip=webpage)
search.sh unpacked qN -v --js-runtimes deno:$DENO -- "ytsearch10:$q" "https://music.youtube.com/search?q=$(urlencode "$q")#songs"
# latency: 3 runs per flavor, alternated, identical command
search.sh {onefile,unpacked} lat-… --js-runtimes deno:$DENO --extractor-args youtubetab:skip=webpage -- 'ytsearch10:Daft Punk Get Lucky'
# art-track hint probe
search.sh unpacked q8-arttrack --extractor-args youtubetab:skip=webpage -- 'ytsearch10:Daft Punk Get Lucky "provided to youtube by"'
```

The queries are in `queries.tsv`. q2 has a "feat.", q3 a non-Latin title, q4 is classical, q5 and q6 have diacritics.

Deno check: a full `-J` resolve of one art track, `https://music.youtube.com/watch?v=Lt8AfIeJOxw`, once without `--js-runtimes` and once with `--js-runtimes deno:$DENO`. `-J` simulates, so no media was fetched.

### Traffic

The run made 15 search invocations containing 21 searches, about 33 HTTP requests, plus 2 single-video resolves of about 9 requests. Invocations were spaced 5–8 s apart. I used no cookies, no login and no proxy, and downloaded no audio. There were no bot checks, 429s or warnings.

## Results

### 1. Field coverage of flat entries

The table counts non-null values per field. The YTM column is q1–q7 with `#songs`. The `ytsearch` column is q1–q8 with `ytsearch10:`; q8 is the hinted query. Fields starting with `__` are left out.

| field | ytm#songs (n=70) | ytsearch (n=80) |
|---|---|---|
| `_type` (`url`) | 70/70 | 80/80 |
| `id` | 70/70 | 80/80 |
| `ie_key` (`Youtube`) | 70/70 | 80/80 |
| `title` | 70/70 | 80/80 |
| `url` | 70/70 | 80/80 |
| `channel` | 0/70 | 80/80 |
| `duration` (int s) | 0/70 | 80/80 |
| `thumbnails` (`i.ytimg.com`, 16:9) | 0/70 | 80/80 |
| `uploader` | 0/70 | 80/80 |
| `view_count` | 0/70 | 80/80 |
| `channel_id` | 0/70 | 78/80 |
| `channel_url` | 0/70 | 78/80 |
| `description` (snippet, about 120 chars, ends `\xa0...`) | 0/70 | 71/80 |
| `uploader_id` | 0/70 | 51/80 |
| `uploader_url` | 0/70 | 51/80 |
| `channel_is_verified` (present only when true) | 0/70 | 31/80 |
| `album`, `artist(s)`, `track`, `release_year`, result type | never | never |

- **YTM `#songs` returns only id and title.** In yt-dlp's source (`_music_reponsive_list_entry` in `yt_dlp/extractor/youtube/_tab.py`), only the first text run of the first column of each `musicResponsiveListItemRenderer` is read. The artist, album and duration columns in the same response are thrown away. The result type is known only because the `#songs` filter implies it.
- **The two searches return different IDs.** Only 2 of 70 YTM song IDs appear in the plain top 10 for the same query. YTM's top song was in the plain top 10 for none of the 7 queries.
- **Plain search returns some art tracks, but few.** Each art track's `description` starts with `Provided to YouTube by <label> <title> · <artist> · … <album> ℗ <year>…` and is truncated. Plain search returned such tracks in 4 of 7 queries (q1: 1, q4: 3, q5: 1, q7: 1; q2, q3, q6: 0). None came from a `- Topic` channel: art tracks now show under the artist's official channel (`Queen Official`, `Radiohead`, `Yo-Yo Ma`, `Sigur Rós`).
- **The hint `"provided to youtube by"` worked on the one query tried (q8).** It returned 9 of 10 art tracks. The top two (`4D7u5KF7SP8`, `Rgrt_8mXrK8`) were exactly YTM's top two songs for q2, but now with durations (370, 249) and artists in the snippet. Five came from generic `Release - Topic` or `Pop Mania - Topic` channels (tributes and covers), where the channel is not the artist.
- **Verified is not the same as official.** `channel_is_verified` is also true for lyric, karaoke and radio channels (`7clouds`, `LETRAS4K`, `Sing King`, `KEXP`, `NPR Music`).
- **Search durations are within 1 s of the resolved ones.** They are parsed from the displayed length: `Lt8AfIeJOxw` shows 388 in search and 387 when resolved.
- **Ranking is unstable past the top four.** Positions 5–10 changed order between identical runs; the set of IDs did not.
- **Each search costs 1–2 requests.** A search makes 2 requests (client-config page plus search API). With `youtubetab:skip=webpage` it makes 1 (q7, q8, latency runs), and the results are the same.

Per query, first 5 entries (`id | title | duration | channel | verified | views`):

<details><summary>raw summary (from <code>coverage.py</code>)</summary>

```
### q1-ytm ytm#songs: Queen Bohemian Rhapsody - songs
- BSTsnWoslP4 | Bohemian Rhapsody | dur=None | ch=None
- 6eCIQSHY8UI | We Will Rock You | dur=None | ch=None
- 5CLpG1uspBQ | I Want to Break Free (Single Remix) | dur=None | ch=None
- tIPLKLbmOX4 | Bohemian Rhapsody | dur=None | ch=None
- Ss9lUcYBatk | Bohemian Rhapsody | dur=None | ch=None
### q1-yts ytsearch: Queen Bohemian Rhapsody            art tracks 1/10
- fJ9rUzIMcZQ | Queen – Bohemian Rhapsody (Official Video Remastered) | 360 | Queen Official | True | 2125540463
- vbvyNnw8Qjg | Queen - Bohemian Rhapsody (Live Aid 1985) | 165 | Live Aid and Queen Official | None | 322631265
- 0TF3hFevWE8 | Bohemian Rhapsody | 355 | Queen Official | True | 36825        <- art track
- axAtWjn3MfI | Queen - Bohemian Rhapsody (with lyrics) | 355 | ecsl | None | 57924203
- PadKCVBIN94 | Queen - Bohemian Rhapsody 1981 Live Video Full HD | 316 | NEA ZIXNH | None | 71197944
### q2 ytsearch: Daft Punk Get Lucky feat. Pharrell Williams     art tracks 0/10, overlap with YTM 0/10
- CCHdMIEGaaM | Daft Punk - Get Lucky (Official Video) feat. Pharrell Williams and Nile Rodgers | 248 | convar HUN | None
- 5NV6Rdv1a3I | Daft Punk - Get Lucky (Official Audio) ft. Pharrell Williams, Nile Rodgers | 249 | Daft Punk | True
- DvE7O3bLQgE | Daft Punk - Get Lucky (Feat. Pharrell Williams) | 369 | EXPO STORY | None
- 5glDAaCaazc | Daft Punk - Get Lucky (Lyrics) ft. Pharrell Williams, Nile Rodgers | 246 | 7clouds | True
- TnQsZPk93FA | Wee Come Too Far // Daft Punk - Get Lucky ft Pharrell Williams, Nile Rodgers | 238 | LETRAS4K | True
### q2 ytm#songs
- 4D7u5KF7SP8 | Get Lucky (feat. Pharrell Williams and Nile Rodgers)
- Rgrt_8mXrK8 | Get Lucky (Radio Edit - feat. Pharrell Williams and Nile Rodgers)
- khnokW3Mw24 | Instant Crush (feat. Julian Casablancas)
- gL0JwRcbRTg | Get Lucky (Originally Performed by Daft Punk feat. Pharrell Williams) (Karaoke Version) (feat. Pharrell Williams)
- bkGzaOVtSVE | Get Lucky (Karaoke Instrumental Club Edit Originally Performed By Daft Punk feat. Pharrell Williams) (feat. Pharrell Williams)
### q3 ytsearch: 米津玄師 Lemon                               art tracks 0/10, overlap 0/10
- SX_ViT4Ra7k | 米津玄師  Kenshi Yonezu  - Lemon | 275 | Kenshi Yonezu  米津玄師 | True
- Kl5G4bAwpOg | Lemon - 米津玄師｜歌詞あり | 260 | J -KARAOKE | None
- Hn0IiJlBV8Y | Kenshi Yonezu - Lemon  (Live)   Music Video 10億回記念 🍋  Celebrating 1 Billion Views | 284 | Kenshi Yonezu  米津玄師 | True
- pvc2MIM2zpY | Lemon/ Kenshi Yonezu  - lyrics [Kanji, Romaji, ENG] | 260 | Hollow of Japan | None
- if3sdCLhS1A | Lemon(檸檬) - 米津玄師 2023 TOUR 空想【中日字幕】 | 282 | 米津玄師 | None
### q3 ytm#songs
- 3NNhrqHZqlI | Lemon
- NMA_isZYsYQ | KICK BACK
- zOkIe3RcTCs | LADY
- 5r365k5-lA8 | クランベリーとパンケーキ - Cranberry & Pancake
- YB2vrOXoYtI | 砂の惑星 ( + 初音ミク ) - Sunanowakusei (+ Hatsune Miku)
### q4 ytsearch: Bach Cello Suite No. 1 Prelude Yo-Yo Ma     art tracks 3/10, overlap 1/10
- 1prweT95Mo0 | Yo-Yo Ma - Bach: Cello Suite No. 1 in G Major, Prélude (Official Video) | 196 | Yo-Yo Ma | True
- PCicM6i59_I | Bach Cello Suite No.1 - Prelude (Yo-Yo Ma) | 166 | Radu Rîcă | None
- rGgG-0lOJjk | Yo-Yo Ma Bach Cello Suite No.1 in G Major | 1099 | Thanyaphong Na nakorn | None
- Rx_IibJH4rA | Yo-Yo Ma - Nature at Play: J.S. Bach's Cello Suite No. 1 (Live from the Great Smoky Mountains) | 912 | Yo-Yo Ma | True
- -4WUHJRhvrM | Unaccompanied Cello Suite No. 1 in G Major, BWV 1007: I. Prélude | 152 | Yo-Yo Ma | True   <- art track
### q4 ytm#songs
- WDe5PzVNSr8 | BACH: Cello Suite No. 1 Prelude (60 Minutes Loop)
- QqN-bPtWxU4 | Unaccompanied Cello Suite No. 1 in G major, BWV 1007: I. Prélude
- zTdhqW8iEzE | Prélude from Unaccompanied Cello Suite No. 1 in G Major, BWV 1007 (Excerpt)
- udWzGOcAy2g | Cello Suite No. 1 in G Major, BWV 1007: I. Prélude
- IC1mWcl3B4Q | J.S. Bach: Cello Suite No. 1 in G Major, BWV 1007: I. Prelude
### q5 ytsearch: Sigur Rós Hoppípolla                         art tracks 1/10, overlap 0/10
- JAYb8ZyjzD0 | Sigur Rós - Hoppípolla  [Official Music Video - 4K] | 268 | Sigur Rós | True
- nlVA_e6WQhw | Sigur Rós - Hoppípolla & Með blóðnasir  (Live In Ásbyrgi) [Remastered Heima Extra] | 432 | Sigur Rós | True
- nf2VhqaBIys | Sigur Rós - Hoppípolla (HQ) | 270 | Rafitamusic | None
- UW_vTsQ9fHs | Sigur Rós - Hoppípolla | 269 | FurryPotter | None
- PFofOcuNNBk | Sigur Rós - Hoppípolla | David Attenborough’s 100 Years on Planet Earth | 258 | BBC Music and 2 more | None
### q5 ytm#songs
- 559un6zgVq4 | Hoppípolla
- L2eURgrgtiY | Hoppípolla
- UrBuvJoHnVs | Stormur
- HdJ2k1ybog0 | Var
- 7D3rNTwYJqU | Með Blóðnasir
### q6 ytsearch: Khruangbin Maria También                     art tracks 0/10, overlap 0/10
- fcaWN3ZJnhs | Khruangbin - Maria También (Live on KEXP) | 195 | KEXP | True
- 7hlGqj3ImQI | Khruangbin - Maria También (Official Video) | 195 | Night Time Stories | None
- 9cN1XCpfWD4 | Khruangbin - Maria También | 192 | Disclose Beauty Ж | None
- -zZfgwq5YvQ | Khruangbin - Maria También (Live at The Current) | 191 | The Current | True
- vWLJeqLPfSU | Khruangbin: NPR Music Tiny Desk Concert | 693 | NPR Music | True
### q6 ytm#songs
- H_kvg5fV6mw | Maria También
- I1HiXxH3JuA | Nasri
- vBGhD2ZhAK8 | Mary Always
- 7uWGxXQHHyk | Doris
- fTcsSXAvNRQ | Four of Five
### q7 ytsearch: Radiohead Paranoid Android                   art tracks 1/10, overlap 1/10
- fHiGbolFFGw | Radiohead - Paranoid Android | 393 | Radiohead | True
- Lt8AfIeJOxw | Paranoid Android | 388 | Radiohead | True     <- art track, also YTM #2
- NzPtr_n-m8A | Radiohead - Paranoid Android | Later... with Jools Holland (1997) | 377 | BBC Music | True
- rF8khJ7P4Wg | Radiohead - Paranoid Android | 387 | Newfound Recordings | None
- 0lv7pCotRIo | Radiohead - Paranoid Android [HQ] (Lyrics) | 385 | MrCorrectness | None
### q7 ytm#songs
- DExBeFCx3mQ | Paranoid Android
- Lt8AfIeJOxw | Paranoid Android
- XX4EpkR-Sp4 | Climbing Up the Walls
- wX7VwVqFnFw | Melatonin
- 2w6kHS_IRrE | 2 + 2 = 5
### q8 ytsearch: Daft Punk Get Lucky "provided to youtube by"   art tracks 9/10
- 4D7u5KF7SP8 | Get Lucky (feat. Pharrell Williams and Nile Rodgers) | 370 | Daft Punk | True
- Rgrt_8mXrK8 | Get Lucky (Radio Edit - feat. Pharrell Williams and Nile Rodgers) | 249 | Daft Punk | True
- -E0cRZkPviY | Get Lucky | 223 | Release - Topic | None
- NTlvDy5lgtA | Daft Punk - Get Lucky | 242 | Release - Topic | None
- 2ibYb80uos0 | Get Lucky | 149 | Release - Topic | None
```
</details>

Art-track description snippets as returned (truncated by YouTube):

```
0TF3hFevWE8  Provided to YouTube by Columbia Bohemian Rhapsody · Queen Greatest Hits - We Will Rock You Edition ℗ 2007 Queen ...
Lt8AfIeJOxw  Provided to YouTube by Beggars Group Digital Ltd. Paranoid Android · Radiohead Paranoid Android ℗ 1997 XL Recordings Ltd ...
noW9fM9vgJs  Provided to YouTube by Columbia Cello Suite No. 1 in G Major, BWV 1007: I. Prélude · Yo-Yo Ma · Johann Sebastian Bach Cello ...
4D7u5KF7SP8  Provided to YouTube by Columbia Get Lucky (feat. Pharrell Williams and Nile Rodgers) · Daft Punk · Pharrell Williams · Nile ...
```

The label and the title are separated only by a space. The title is known from `title`, though, so the ` · ` segments after it can be split out. The last segment runs into the album name and is often cut off.

### 2. Latency

`--version`, 7 runs each, in ms. "Cold" means the build's files were evicted from the page cache before each run.

| Build | Cold median | Warm median | Warm runs |
|---|---|---|---|
| one-file `yt-dlp_linux` | 560 | **544** | 534 544 557 570 540 533 569 |
| unpacked `yt-dlp_linux.zip` | 406 | **334** | 329 328 351 363 334 328 345 |
| pyenv 2026.12.06 (comparison; its Python was not evicted) | 221 | 220 | |

One identical search (`ytsearch10:Daft Punk Get Lucky`, `skip=webpage`), 3 runs per flavor, alternated, warm:

| Build | Median | Runs |
|---|---|---|
| one-file | **1143 ms** | 1143, 1101, 1145 |
| unpacked | **943 ms** | 994, 888, 943 |

- The one-file build is about 200 ms slower per invocation, which matches the startup gap. Eviction barely changes its cold time because it extracts fresh on every start.
- On every start the one-file build extracts **85 MiB (147 files)** into `TMPDIR/_MEI*` and deletes them on a clean exit. `killtest.sh` showed that **`SIGKILL` of its process group leaves the 85 MiB directory behind**, and the runner kills trees on cancel and timeout. The unpacked build writes nothing.
- On disk: 41 MB for the one-file build against 96 MB (148 files) for the unpacked tree. The zip holds no symlinks and no absolute or `..` paths, and it stores executable bits.
- Windows, from the README at the tag (§ "Release files"), not measured: `yt-dlp.exe` is a "Windows (Win10+) standalone x64 binary (recommended for **Windows**)" and `yt-dlp_win.zip` is an "Unpackaged Windows (Win10+) x64 executable (no auto-update)". Both count as "PyInstaller-bundled executables" (README § Licensing: GPLv3+ as a combined work). The ARM64 and x86 pairs follow the same pattern. Every unpacked build is marked "no auto-update". `yt-dlp` (zipimport) "needs Python", so it is not self-contained. Windows startup cost still needs a `[local]` run on the maintainer's machine.

### 3. JS runtime (Deno)

- **Selecting it.** The flag is `--js-runtimes RUNTIME[:PATH]`, repeatable. `--help` says: "Supported runtimes are (in order of priority, from highest to lowest): deno, node, quickjs, bun. Only "deno" is enabled by default." `--no-js-runtimes` clears the list, including the default. `--remote-components` "is currently not needed if you are using an official executable" because both builds bundle `yt_dlp_ejs` 0.9.0. Under the scrubbed `PATH`, Deno is found only through the explicit `deno:<path>`.
- **Search needs no runtime.** q1 ran with `JS runtimes: none` and produced no warning. With `--js-runtimes deno:<wrapper>`, a logging wrapper recorded no Deno invocation: Deno is started lazily, only to solve challenges. A non-existent `deno:<path>` is tolerated (`JS runtimes: none`, no error), so the shared argument list is safe before Deno is installed.
- **Resolving a video without a runtime still works today but is deprecated.** yt-dlp prints `WARNING: [youtube] No supported JavaScript runtime could be found … YouTube extraction without a JS runtime has been deprecated, and some formats may be missing`. It uses only the `visionos` client: 3 requests (webpage, player API, m3u8), 1.4 s, 41 formats, audio `139/140/249/250/251`.
- **With Deno 2.9.9** yt-dlp adds the `tv_samsung` client and downloads the player JS, which is then cached. Deno solves the challenges using the bundled solver ("source: python package"). It makes 6 requests and takes 3.1 s on a cold cache, returning 42 formats with the same audio formats. yt-dlp runs Deno as `deno run --ext=js --no-code-cache --no-prompt --no-remote --no-lock --node-modules-dir=none --no-config --no-npm --cached-only -`, with no `--allow-*` flags, so all permissions are denied. The `youtube-ejs:jitless=true` extractor argument exists if JIT-less execution is ever wanted.
- **A full resolve carries all the music fields** (`track`, `artist`, `artists`, `album`, `release_year`, `duration`, `live_status`, `availability`). It costs 3–6 requests and 1.4–3.1 s per candidate, against a shared budget of 240/hour. That is too much to spend on every search candidate.

## Conclusions

See [ADR.md](ADR.md) for the decision and the exact spec wording. In short:

- Candidates come from plain `ytsearch10:` flat search, one request with `youtubetab:skip=webpage`, and need no Deno.
- The matcher's first query carries the art-track hint.
- Art tracks are recognised by the `Provided to YouTube by` description.
- The YTM `#songs` URL is dropped for candidates.
- Nusic manages the unpacked builds.
- Deno stays required for resolve and download.

## Not done

- No Windows measurements. No GPG verification of `SHA2-256SUMS`.
- The art-track hint was tried on one query only. `golden:eval` in milestone 3.2 has to confirm it.
- I did not try an ISRC query (matching.md Q0) or YTM album and playlist URLs. Those still go through the resolve path and are unchanged.
