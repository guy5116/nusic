# Spike S5: tag writing (ADR-009)

**Question.** Which library should implement `TagWriter`? Candidates were `node-taglib-sharp`, `taglib-wasm`, and a fallback of letting yt-dlp/ffmpeg embed tags for downloads only. The spike also settles the default ID3 version, how to make writes atomic, and the known format limits.

**Answer.** Use **taglib-wasm**, in WASI path mode, on a temp copy that is then renamed over the original. Keep an existing ID3v2 tag's version; new tags get ID3v2.4. The proposed ADR text is in [ADR.md](ADR.md).

Measured on 2026-12-15 on Linux 7.3 (CachyOS), btrfs (zstd), an i7-9700K, Node 26.14.0, and Electron 45.7.0's Node 24.23.0 run with `ELECTRON_RUN_AS_NODE`. Tools: ffmpeg n9.1, metaflac 1.5.0, music-metadata 13.6.0.

## Rerun

```sh
cd spikes/s5
npm install --ignore-scripts          # candidates + music-metadata, isolated from the app
node seed.mjs                         # out/seeded/: fixture copies with planted "unknown" data, covers, 4-min files
node run.mjs                          # matrix on Node → out/results-node-*.json + Markdown on stdout
node ../../scripts/electron-node.mjs run.mjs     # same on Electron's Node
node extras.mjs                       # side checks 1–5 below
node undo.mjs                         # undo snapshot probe
```

`S5_ITER` sets the number of timing iterations (default 10) and `S5_TRIALS` the number of kill trials (default 25). Everything is written under `out/`, which is gitignored. The run reads `tests/fixtures/generated/audio/` (run `npm run gen:fixtures` first) and never modifies it.

## Files

| File | What it is |
|---|---|
| `seed.mjs` | Copies `sine-cbr.mp3`, `sine.m4a`, `sine.flac`, `sine.ogg` and `sine.opus` and plants data Nusic never writes. It uses tools other than the candidates: ffmpeg, metaflac, and hand-made byte splices. **MP3:** `TXXX:NUSIC_TEST`, `PRIV` (owner `nusic.test`), an experimental frame `XNUS`, and in the v2.4 seed `TMOO`, a frame that exists only in v2.4. **M4A:** a `----:com.apple.iTunes:NUSIC_TEST` freeform atom, spliced in with `stco` patched for a faststart copy. **FLAC:** a `NUSIC_TEST` comment and an `APPLICATION` block `NUSI`. **Ogg/Opus:** a `NUSIC_TEST` comment. It also writes an ID3v2.3 seed, a faststart M4A, a 1200 px JPEG cover (463 KB) and the fixture PNG, plus 4-minute pink-noise files at real bitrates. |
| `writers.mjs` | The candidate writers: `taglib-wasm` in path (WASI) mode, `taglib-wasm (buffer)` (in memory; does its own temp, fsync and rename), and `node-taglib-sharp`. Includes the ID3 version policy `'preserve'`. |
| `run.mjs` | `atomicWrite()` in its proposed production shape, the round-trip checks, timing, big files, and fault injection. |
| `extras.mjs` | Fragmented MP4, Ogg page renumbering, memory use, the ffmpeg fallback, and music-metadata reader quirks. |
| `undo.mjs` | Snapshot, edit, restore, then compare. |

## Method

For each candidate, case and cover (JPEG and PNG):

1. Copy the seeded file.
2. Write the Nusic tag set through `atomicWrite`. The tag set:
   - title `Round Trip — ü 日本 ✓`
   - artists `["Artist One", "Artist Two"]`
   - album and album artist
   - track 3/12, disc 1/2, year 2021
   - genres `["Electronic", "Ambient"]`
   - the cover as a front cover
   - `NUSIC_SOURCE` set to a URL
3. Run the checks:
   - **music-metadata:** every value. Artists and genres must come back as arrays. The cover must have identical bytes, the right MIME type and type "Cover (front)" (MP4 has no picture type). `NUSIC_SOURCE` must be present.
   - **Planted data survives:** `NUSIC_TEST`; `PRIV`; `XNUS`, found by a raw ID3 frame walk because music-metadata skips unknown frames; `TMOO`; and the FLAC `APPLICATION` block, found with `metaflac --list`.
   - **Audio:** `ffmpeg -c copy -f md5` of the packets and `ffmpeg -f md5` of the decoded PCM must equal the seeded file's. `ffmpeg -f null` must print no decode errors.
   - **ffprobe:** reads the title, album and track.

Timing is the median of 10 runs. **First write** starts from a fresh seeded copy and adds the 463 KB cover, which outgrows the padding. **Rewrite** retitles the already-tagged file. "lib" is the library's own open, set and save; the remainder is reflink copy, fsync, rename and folder fsync. The 4-minute files are timed three ways: atomic with a reflink, atomic with a forced full data copy (what ext4 or NTFS would pay), and in place.

**Fault injection.** A child process rewrites a 9.6 MB MP3 in a loop, alternating the 463 KB JPEG and a 2 KB PNG so that every write resizes the tag. The parent sends SIGKILL after a random 20–420 ms and then checks the file: packet MD5 equal to the original, decodes cleanly, and parses with an expected title. 25 trials per candidate and mode.

## Package facts (npm and GitHub, 2026-12-15)

| | taglib-wasm | node-taglib-sharp |
|---|---|---|
| Version tested | 2.7.2 (TagLib 2.3.2 inside) | 6.0.3 |
| Last release | 2026-12-12 (2.7.0, 2.7.1 and 2.7.2 in the same week; 1.0.0 in 2026-03, 2.0.0 in 2026-08; 109 versions) | 2026-04-12 (6.0.2 and 6.0.3 the same day; before that 6.0.1 in 2024-12; 27 versions) |
| Open issues | 0 (40 stars, single maintainer) | 17 (52 stars, single maintainer) |
| License | MIT wrapper. The `.wasm` contains TagLib, LGPL-2.1-or-later or MPL-1.1 (`NOTICE`, `legal/COPYING.LGPL`). | LGPL-2.1-or-later |
| Installed size with dependencies | 3.7 MB (2 × ~0.75 MB `.wasm`, plus `@msgpack/msgpack`) | 6.1 MB (`iconv-lite`, `os-locale`→`lcid`→`invert-kv`, `uuid@8`) |
| Native code or install scripts | None; pure JavaScript and WebAssembly (`@msgpack/msgpack` declares only `prepare`, which npm doesn't run for registry installs) | None; pure JavaScript |
| Module format | ESM only; needs Node ≥ 24.23.0 (Electron 45.7 ships exactly 24.23.0) | CommonJS, Node ≥ 12 |
| Supply chain | Registry signature verified; SLSA provenance attestation | Signature verified; no attestation. `npm audit --omit=dev`: moderate GHSA-w5hq-g745-h8pq through `uuid@8`. `os-locale` is a declared dependency that is never imported (only a TODO comment refers to it), yet its code spawns `locale` or `wmic`. |
| Load / init | 45–52 ms (`TagLib.initialize()`, once per process) | 42–48 ms (import) |

## Results

### Round trip (Node 26; Electron 45 identical)

Each cell shows checks passed / checks run, summed over the JPEG and PNG cover runs.

| Case | taglib-wasm (buffer) | taglib-wasm (path) | node-taglib-sharp |
|---|---|---|---|
| MP3 (v2.4 file) → v2.4 | 38/38 ✓ | 38/38 ✓ | 38/38 ✓ |
| MP3 (v2.4 file) → forced v2.3 | 36/38 ✗ TMOO dropped¹ | 36/38 ✗ TMOO dropped¹ | 34/38 ✗ **year lost**, TMOO dropped¹ |
| MP3 (v2.3 file) → preserve (stays v2.3) | 36/36 ✓ | 36/36 ✓ | 36/36 ✓ |
| M4A (`moov` after `mdat`) | 30/30 ✓ | 30/30 ✓ | 26/30 ✗ **artists, genres joined into one string** |
| M4A (faststart: `moov` first, so `stco` must be patched) | 30/30 ✓ | 30/30 ✓ | 26/30 ✗ artists, genres joined |
| FLAC | 34/34 ✓ | 34/34 ✓ | 34/34 ✓ |
| Ogg Vorbis | 32/32 ✓ | 32/32 ✓ | 32/32 ✓ |
| Opus | 32/32 ✓ | 32/32 ✓ | 32/32 ✓ |

¹ Expected. ID3v2.3 has no TMOO (or TDRL, TSST, TIPL, …), so every TagLib-based writer drops these frames on a downgrade. That loss is why the policy keeps the existing version.

The node-taglib-sharp failures:
- `AppleTag.setQuickTimeStrings` joins values with `"; "` into a single `data` atom, although its doc comment promises one atom per value.
- With `Id3v2Settings.forceDefaultVersion = true`, a TDRC frame is not converted to TYER. It is simply dropped. The conversion exists only in the `tag.version` setter.

Both libraries kept every planted item in every other case: TXXX, PRIV, the `XNUS` frame, the freeform atom, the APPLICATION block and the Vorbis comment. Audio packets and decoded PCM were bit-identical in every case. Fragmented MP4 also round-trips with both libraries (extras #1).

### What lands on disk (JPEG run)

| Format | taglib-wasm | node-taglib-sharp | What ffprobe shows |
|---|---|---|---|
| MP3 ID3v2.4 | one `TPE1`, UTF-8, `Artist One␀Artist Two`; `TDRC`; `TRCK 3/12`, `TPOS 1/2` | same | `Artist One` (ffmpeg reads only the first v2.4 value) |
| MP3 ID3v2.3 | one `TPE1`, UTF-16, null-separated; `TYER` | one `TPE1`, UTF-16, `Artist One/Artist Two` | taglib-wasm file: `Artist One`; node-taglib-sharp file: `Artist One/Artist Two` |
| M4A | two `©ART` data atoms; `trkn`, `disk`; `----:com.apple.iTunes:NUSIC_SOURCE` | one `©ART` = `Artist One; Artist Two` | `Artist One;Artist Two` |
| FLAC, Ogg, Opus | `ARTIST=` twice; `TRACKNUMBER`+`TRACKTOTAL`, `DISCNUMBER`+`DISCTOTAL`; `NUSIC_SOURCE=` | same | `Artist One;Artist Two` |

Neither library added an ID3v1 or APE tag. For node-taglib-sharp, that required setting `MpegAudioFileSettings.defaultTagTypes = Id3v2`; its default also creates ID3v1. Both libraries left 1024 bytes of ID3 padding. The 463 KB cover grows Ogg/Opus files by 623 KB, because `METADATA_BLOCK_PICTURE` is base64.

### Write time, small fixtures (median ms; Node 26 / Electron 45)

Atomic total, including reflink copy, fsync, rename and folder fsync. In the path-mode columns, "lib" (in parentheses) is the library's own open, set and save; buffer mode has no separate figure.

| Case | taglib-wasm path: first write (lib) | path: rewrite (lib) | taglib-wasm buffer: first / rewrite | node-taglib-sharp: first (lib) | node-taglib-sharp: rewrite (lib) |
|---|---|---|---|---|---|
| MP3 v2.4 | 3.9 (1.6) | 4.6 (2.1) | 4.4 / 4.8 | 30.2 (27.8) | 30.3 (27.8) |
| MP3 v2.3 preserve | 3.9 (1.6) | 4.2 (1.9) | 4.8 / 5.3 | 31.1 (28.3) | 30.3 (27.7) |
| M4A | 6.6 (4.3) | 7.4 (4.9) | 5.0 / 5.9 | 32.2 (28.2) | 32.9 (30.2) |
| M4A faststart | 6.1 (3.7) | 7.1 (4.7) | 5.0 / 5.3 | 33.5 (31.1) | 33.2 (30.7) |
| FLAC | 3.7 (1.4) | 4.4 (1.9) | 3.5 / 3.9 | 20.9 (17.9) | 20.4 (17.9) |
| Ogg Vorbis | 6.3 (3.2) | 10.7 (7.5) | 6.4 / 8.4 | 44.6 (40.8) | 49.4 (45.8) |
| Opus | 6.6 (3.4) | 10.3 (7.2) | 6.4 / 8.5 | 55.1 (50.6) | 62.1 (57.4) |

Electron 45 (same machine): taglib-wasm path mode 3.3–10.0 ms, buffer mode 3.7–9.2 ms, node-taglib-sharp 20.7–56.1 ms. Same ordering and the same results. Full tables: `out/report-electron.md`.

### Write time, 4-minute files (median ms, first write with the 463 KB cover; Node 26)

| Format | Size | taglib-wasm path: atomic (reflink) | path: atomic (full copy) | path: in place | taglib-wasm buffer: atomic | node-taglib-sharp: atomic (reflink) | node-taglib-sharp: full copy | node-taglib-sharp: in place |
|---|---|---|---|---|---|---|---|---|
| MP3 320k | 9.6 MB | 12 | 18 | 6 | 29 | 51 | 50 | 50 |
| M4A 256k | 7.7 MB | 8 | 15 | 5 | 30 | 31 | 40 | 29 |
| FLAC | 27.1 MB | 31 | 36 | 14 | 61 | 66 | 51 | 51 |
| Ogg q6 | 4.2 MB | 26 | 28 | 20 | 27 | 51 | 49 | 48 |
| Opus 160k | 3.3 MB | 20 | 22 | 15 | 22 | 48 | 51 | 45 |

All of these files passed every check except node-taglib-sharp on M4A (artists and genres joined, as above).

**Memory** (extras #3, a 144 MB 10-minute 24-bit/96 kHz FLAC). Path mode: 71 ms, RSS 88 → 96 MB peak. Buffer mode: 328 ms, RSS 88 → **1244 MB** peak, about 8.6× the file size. This is why path mode is the default and buffer mode is only the capped fallback for paths outside the WASI preopens.

### Fault injection (SIGKILL mid-write, 25 trials, Node 26)

| Candidate | Mode | Intact | Corrupt | Temp files left |
|---|---|---|---|---|
| taglib-wasm (path) | atomic | 25 | 0 | 25 |
| taglib-wasm (path) | in place | 2 | **23** (audio packets changed) | — |
| taglib-wasm (buffer) | atomic | 25 | 0 | 12 |
| taglib-wasm (buffer) | in place (`writeFile` over the original) | 25 | 0² | — |
| node-taglib-sharp | atomic | 25 | 0 | 25 |
| node-taglib-sharp | in place | 24 | 1 | — |

Electron 45: taglib-wasm path in place corrupted 22 of 25 and atomic kept 25 of 25; node-taglib-sharp in place kept 25 of 25 and atomic 25 of 25; buffer mode kept 25 of 25 both ways.

² Not safe by construction. The truncate-and-write window is short compared with the time spent in WebAssembly. node-taglib-sharp corrupts rarely in place because it keeps the bigger padding after the first write, so later writes overwrite the tag where it is instead of shifting the audio. TagLib 2.3, by contrast, shrinks the file again, so every alternation shifts 9.6 MB. Either way, only temp file + rename is safe whatever the library or file. A crash leaves `.nusic-tmp-*` files behind, which need a cleanup rule.

### Side checks (`extras.mjs`)

1. **Fragmented MP4** (`frag_keyframe+empty_moov`): both libraries write tags and the cover, and the audio packets are unchanged. node-taglib-sharp joins the artists again.
2. **Ogg page renumbering.** After the 463 KB cover goes in, the first audio page's sequence number moves from 2 to 78 (Vorbis) or 2 to 77 (Opus). Every audio page's bytes change (sequence number and CRC); the packets stay identical. An `audio_hash` over raw page bytes would therefore change on a tag edit. Hash packets instead.
3. **Memory**, as above.
4. **ffmpeg as the tagger** (the fallback; `-c copy` with a new cover, title and `artist=A;B`):
   - MP3 keeps TXXX and PRIV but **drops `XNUS`**.
   - M4A **drops the freeform atom**.
   - FLAC **drops the APPLICATION block**.
   - Ogg and Opus **fail**: `Unsupported codec id in stream 1`, meaning ffmpeg can't mux cover art into Ogg.
   - Artists end up as one string, and the cover's picture type is "Other" unless an option sets it.
   - Every write is a full remux.
5. **music-metadata reader quirks.** These matter to the scanner in 1.1, not to the writer:
   - An ID3v2.3 `TPE1` of `AC/DC` reads as `artist: "AC", artists: ["AC","DC"]`.
   - The same value in v2.4 reads as `artist: "AC/DC"` with `artists` undefined.
   - So the scanner should split raw v2.3 `TPE1` text itself, and fall back to `[artist]` when `artists` is missing.

Under Electron, every side check gave the same result. The 4-minute files: taglib-wasm path atomic took 6–23 ms with a reflink and 13–31 ms with a full copy; node-taglib-sharp took 35–64 ms. In the memory check, buffer mode peaked at 1301 MB and path mode at 152 MB, starting from 144–147 MB.

### Undo probe (`undo.mjs`, taglib-wasm)

The probe snapshots the property map and pictures, makes an edit (title, two artists, `NUSIC_SOURCE`, a new PNG cover), restores the snapshot, and compares.

| File | ID3 version | Values | Pictures | Raw ID3 frames | Audio | File bytes |
|---|---|---|---|---|---|---|
| MP3 v2.4 | 2.4 → 2.4 | same | same | APIC text-encoding byte differs | same | differ (padding +1004) |
| MP3 v2.3 | 2.3 → 2.3 | same | same | TIT2, TPE1 re-encoded Latin-1 → UTF-16 | same | differ |
| M4A, FLAC, Ogg, Opus | — | same | same | — | same | differ (padding only) |

So undo restores values exactly but not bytes. Restoring raw ID3 frames instead fails on v2.3 files: TagLib models every frame as v2.4 in memory, so the snapshot holds `TDRC`, and a raw write of it into a v2.3 save is dropped (the probe lost the year and genre that way).

## Decisions this spike supports

**ID3 version.**
- **What each candidate writes.** taglib-wasm defaults to v2.4 on every save, which upgrades v2.3 files. node-taglib-sharp keeps the tag's version and uses v2.3 for new tags (`Id3v2Settings.defaultVersion = 3`).
- **v2.4 trade-off.** v2.4 gives UTF-8, real multi-value frames and full dates. The cost: ffmpeg/ffprobe, older Windows Media Player builds and some car or portable players show only the first value, or ignore v2.4 entirely.
- **v2.3 trade-off.** Forcing v2.3 drops frames that exist only in v2.4 (measured), so it breaks "preserve frames Nusic doesn't understand". Multiple values in v2.3 are non-standard either way: TagLib writes null separators; TagLib# and Mp3tag use `/` or other separators.
- **Policy.**
  - Never change an existing tag's version.
  - Use v2.4 for new tags and downloads, with a library-scope `tags.id3v2Version` setting for people with legacy hardware.
  - Never add ID3v1; update one that exists.

**Atomic write** (`run.mjs` `atomicWrite`, the proposed shape):
1. `realpath`, so a symlink is never replaced by a file.
2. Check `access(W_OK)`, because rename would bypass a read-only file's mode.
3. Copy to `.nusic-tmp-<uuid>-<name>` in the same folder with `COPYFILE_FICLONE | COPYFILE_EXCL`. That is a reflink on btrfs, XFS or APFS and a copy elsewhere. The mode is kept (verified). The original extension stays on the end.
4. Edit the temp file.
5. fsync it, `rename` over the original, and fsync the folder (POSIX).

Not tested here; these need handling in the app:
- On Windows, rename over a file another process holds open fails with EPERM/EBUSY; retry briefly.
- The new inode splits hard links and drops xattrs, ACLs and NTFS alternate data streams.
- The mtime changes, so main should record its own write.

**Path mode vs buffer mode.**
- Path mode (WASI) is faster and its memory stays flat.
- taglib-wasm preopens only `/` on POSIX, and on Windows only the drive letters present at init (`getPreopens()` in `dist/runtime/unified-loader/module-loading.js`; not tested on Windows). So UNC paths and drives mounted later need the buffer fallback (capped), or an upstream `preopens` option.

**Known format limits.** These are listed in the ADR's Consequences. In short:
- MP4 `covr` has no picture type, and Apple's apps reportedly show only the first `©ART`.
- ffprobe shows only the first value of an ID3v2.4 multi-value frame.
- ID3v2.3 can't hold frames that exist only in v2.4.
- Ogg/Opus covers grow by a third (base64), and a bigger comment header renumbers every audio page.
- When a tag outgrows its padding, the whole file is rewritten.

**Electron.** Both candidates load and behave identically on Electron 45's Node 24.23.0, which meets taglib-wasm's `engines` floor exactly. The app's utility process runs that same Node. Not tested: loading `taglib-wasi.wasm` from inside `app.asar`. taglib-wasm reads it with `fs.promises.readFile` at a path derived from `import.meta.url`, which Electron's asar fs patch should serve. Cover this with a packaged E2E check when the tagger lands.
