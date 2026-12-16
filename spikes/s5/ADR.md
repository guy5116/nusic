> Draft from the spike. The accepted text is ADR-009 in docs/DECISIONS.md, which supersedes this file.

## ADR-009 — Tag writer

**Context.** Nusic writes tags after a download (phase-2 §2.4) and in the metadata editor (phase-4 §4.6), on MP3, M4A, Opus, Ogg Vorbis and FLAC. A write must keep the cover and every frame Nusic doesn't understand, leave the audio untouched, and be atomic. Because writing means parsing untrusted bytes, it can't run in main (security.md §1 #4). Spike S5 (`spikes/s5/`; method and full tables in its README) tested `taglib-wasm` 2.7.2 (TagLib 2.3.2 compiled to WebAssembly) and `node-taglib-sharp` 6.0.3 (a TypeScript port of TagLib#). Each was run on Node 26 and on Electron 45's Node 24.23, and results were read back with music-metadata 13.6 and ffprobe. Findings:
- **Both candidates** wrote the title, two artists, album, album artist, track 3/12, disc 1/2, year, two genres, `NUSIC_SOURCE`, and a byte-identical front cover (a 463 KB JPEG and a PNG). Both kept data that ffmpeg, metaflac and byte splices had planted earlier: TXXX, PRIV, an experimental `XNUS` ID3 frame, an iTunes freeform atom, a FLAC APPLICATION block and a custom Vorbis comment. Audio packets and decoded PCM stayed bit-identical (ffmpeg MD5), and every file decoded cleanly. That includes M4A with `moov` before `mdat`, fragmented M4A, and an ID3v2.3 input. Results were the same under Electron.
- **node-taglib-sharp** has these problems:
  - It joins MP4 multi-values into one `"A; B"` string, even though its own docs say otherwise.
  - When forced from ID3v2.4 to v2.3 it drops the year: TDRC is not converted.
  - It takes 17–62 ms per small file, where taglib-wasm takes 4–11 ms (atomic write included).
  - It pulls in `uuid@8`, which has a moderate `npm audit` advisory, and `os-locale`, which it never calls but whose code spawns `locale` and `wmic`.
  - It is LGPL, has 17 open issues, and its last release before April 2026 was in December 2024.
- **taglib-wasm**:
  - The wrapper is MIT; TagLib inside the `.wasm` is LGPL-2.1-or-later or MPL-1.1.
  - It has no native code and no install scripts, and its release carries an npm provenance attestation.
  - It is 3.7 MB installed with its one dependency.
  - It is very active: 2.7.2 shipped on 2026-12-12, 1.0 came in March 2026 and 2.0 in August, and it has 0 open issues.
  - It needs Node ≥ 24.23, which is exactly what Electron 45 ships.
- **Atomic writes are required whichever library is used.** Killing the writer during an in-place rewrite of a 9.6 MB MP3 corrupted the audio in 22–23 of 25 trials (taglib-wasm; Node and Electron). With a temp copy plus rename, all 25 files stayed intact for every candidate; the only debris was the temp file.
- **Fallback (ffmpeg or yt-dlp embedding), rejected:** an ffmpeg remux drops unknown ID3 frames, freeform atoms and FLAC APPLICATION blocks. It can't put a cover in Ogg or Opus, writes multiple artists as one string, rewrites the whole file, and offers nothing to the editor.

**Decision.** Proposed, pending the maintainer's approval of the dependency: `taglib-wasm`, pinned to an exact version, implements `TagWriter`. One-line justification: *the only maintained JavaScript tag writer that round-trips all five formats, unknown frames included, with no native build.*
- **Process.** It runs in a `tagger` utility process, never in main. The process starts on demand and closes after 60 s idle; init costs about 45 ms. Main resolves each track's path, then sends the path and the new values. The tagger returns the new size and mtime.
- **Atomic write.**
  1. Resolve symlinks.
  2. Refuse a file the user can't write.
  3. Copy the file to `.nusic-tmp-<uuid>-<name>` in the same folder with `COPYFILE_FICLONE`: a reflink on btrfs, XFS or APFS, a plain copy elsewhere. The file mode is kept.
  4. Edit the copy in place through taglib-wasm's path (WASI) mode.
  5. fsync the copy, rename it over the original, then fsync the folder (POSIX).

  On Windows, a rename that fails with EPERM or EBUSY is retried for up to 2 s.

  If a path is outside taglib-wasm's WASI preopens (Windows UNC paths, or drives mounted after the tagger started; read from the loader source, not tested on Windows), the tagger uses buffer mode for files up to 128 MB and refuses larger ones. Buffer mode means read, edit in memory, write the temp file, fsync, rename. The cap exists because buffer mode peaked at about 8× the file size in RAM (1.2–1.3 GB for a 144 MB FLAC), against a nearly flat footprint in path mode.
- **ID3.**
  - On files the user already has, an existing ID3v2 tag keeps its version. Forcing v2.3 drops v2.4-only frames, and forcing v2.4 can break an older device that only reads v2.3.
  - Files Nusic creates (downloads) and files with no ID3v2 tag get the version in the `tags.id3v2Version` setting (library scope; default **2.4**). v2.4 gives UTF-8, real multi-value frames and full dates. Choose 2.3 only for legacy hardware.
  - Nusic never adds ID3v1 and updates an ID3v1 tag that already exists.
- **Representation.** The tagger writes these values in each format's native way:

  | Field | MP3, ID3v2.4 | MP3, ID3v2.3 | MP4 | Vorbis comments (FLAC, Ogg, Opus) |
  |---|---|---|---|---|
  | Artists, genres | null-separated values in one frame, UTF-8 | null-separated values, UTF-16 (what TagLib writes) | one `data` atom per value | one field per value |
  | Track, disc | `TRCK`/`TPOS` `n/N` | `TRCK`/`TPOS` `n/N` | `trkn`/`disk` | `TRACKNUMBER`+`TRACKTOTAL`, `DISCNUMBER`+`DISCTOTAL` |
  | Year | `TDRC` | `TYER` | `©day` | `DATE` |
  | Front cover | `APIC` type 3 | `APIC` type 3 | `covr` | `PICTURE` block (FLAC), `METADATA_BLOCK_PICTURE` (Ogg, Opus) |
  | Custom field | `TXXX:NAME` | `TXXX:NAME` | `----:com.apple.iTunes:NAME` | `NAME` |
- **Undo.** Nusic only ever changes property-map keys and pictures. Before a write, the tagger snapshots those two things; undo writes the snapshot back. In the spike probe, every value and picture came back exactly, frames Nusic never touched were untouched, and the audio was unchanged. The file bytes were not identical: padding changed, and text encodings changed (Latin-1 frames came back as UTF-16 in v2.3, and an empty APIC description changed encoding). Restoring raw ID3v2 frames instead fails on v2.3 tags: TagLib models frames as v2.4 in memory, so a raw TDRC is dropped from a v2.3 save.

**Consequences.**
- **Dependency.** One more runtime dependency, about 3.7 MB, of which 1.5 MB is `.wasm`.
  - `scripts/licenses.ts` must also ship taglib-wasm's `legal/COPYING.LGPL`. The script picks up only top-level license files, and the package's `license` field says only MIT.
  - Shipping the unmodified npm file satisfies LGPL relinking, and TagLib's MPL-1.1 option also applies.
  - Upstream moves fast, so pin it exactly. The round-trip suite is the contract test (CLAUDE.md rule 9); read the changelog on every bump. Electron can't drop below Node 24.23.
  - Loading the `.wasm` from inside `app.asar` was not tested. A packaged E2E check is needed when the tagger lands.
- **Rename side effects.** Replacing the file gives it a new inode:
  - Hard links split, and extended attributes, ACLs and NTFS alternate data streams are lost.
  - The mtime changes. Main updates `size` and `mtime_ms` itself and ignores the watcher event caused by its own write.
- **Leftover temp files.** A crash can leave a `.nusic-tmp-*` file (seen after SIGKILL). The scanner skips these and deletes any older than one hour.
- **Format limits:**
  - MP4 `covr` has no picture type or description.
  - Apple's apps reportedly show only the first of several `©ART` atoms (not checked here).
  - ffmpeg/ffprobe show only the first value of an ID3v2.4 multi-value frame.
  - ID3v2.3 can't hold v2.4-only frames such as TMOO, TDRL, TSST and TIPL.
  - Ogg and Opus store the cover as base64, which adds 33%. A bigger comment header renumbers every audio page, so the page bytes change while the packets don't.
  - A tag that outgrows its padding rewrites the whole file: 6–31 ms for files of 3–27 MB (atomic, reflink).
- **Reader issues found along the way (scanner, 1.1).** music-metadata splits ID3v2.3 `TPE1` on `/`, so "AC/DC" becomes two artists. It also leaves `artists` undefined when a v2.4 tag has a single value.

### Spec changes

1. **CLAUDE.md**, Tech stack, row "Tags" (on approval): `music-metadata (read); taglib-wasm (write, ADR-009) behind a TagWriter interface`
2. **architecture.md §1**, diagram: the utilityProcess box reads `scanner, analyzer, tagger`. Add this process-table row after "Utility: analyzer":
   `| Utility: tagger | Reads and writes tags with taglib-wasm behind TagWriter (ADR-009). Started on demand, closed after 60 s idle. | Medium (no Electron APIs) |`
3. **architecture.md**, source tree:
   `│  │  ├─ tags/                # TagWriter interface + the client that drives the tagger utility (ADR-009)`
   `│  ├─ utility/                # scanner.ts, analyzer.ts, tagger.ts`
4. **security.md §1**, row 4, Controls: begin with "Tags parsed and written in utility processes;" (in place of "Tags parsed in a utility process;").
5. **security.md §8**, Data: replace "Tag writes are atomic (temp → fsync → rename)." with:
   "Tag writes run in the tagger utility and are atomic. The tagger resolves symlinks, refuses files the user can't write, copies the file to a `.nusic-tmp-<uuid>-<name>` sibling (a reflink where the filesystem supports it), edits the copy, fsyncs it, renames it over the original and fsyncs the folder. On Windows, a target that is busy is retried for up to 2 s, then the error is reported."
6. **phase-2-downloads.md §2.4**, step 6: replace with:
   "**Write tags** through `TagWriter` (taglib-wasm, ADR-009): title, artists, album, album artist, track and disc numbers with totals, year, genres, front cover, and a `NUSIC_SOURCE` custom field with the source URL (a setting can turn the source field off). Multiple artists and genres are stored as separate values, each format in its native way. MP3 gets an ID3v2 tag in the version set by `tags.id3v2Version` (default 2.4) and no ID3v1."
   Exit criteria: replace "Tag round-trips pass on every supported output format (ADR-009)." with:
   "`[auto]` Tag round-trips pass on MP3, M4A, Opus, Ogg Vorbis and FLAC: every written value and the cover read back through music-metadata, a frame Nusic doesn't write survives, and the MD5 of the audio packets is unchanged (ADR-009)."
7. **phase-4-listening-library-tools.md §4.6**, second bullet: replace with:
   "Writes go through `TagWriter` (ADR-009). They are atomic, preserve frames Nusic doesn't understand, and keep an existing ID3v2 tag's version. Each write goes into the undo log with a snapshot of the previous tags."
   Exit criteria: replace "undo restores the previous tags byte-for-byte" with:
   "undo restores every previous tag value and picture exactly, leaves frames Nusic never wrote untouched, and leaves the audio packets unchanged (padding and text encodings may differ)".
8. **data-model.md**, Undo table, `tag_edit` payload: replace with:
   "track IDs + reference to a snapshot of the previous tag values (property map and pictures) saved under `userData/undo/`".
9. **data-model.md**, Core library rules, `audio_hash`: append:
   "For Ogg, hash packets, not pages: a longer comment header renumbers every page. For MP4, hash the `mdat` payload: a tag write can move it."
   Artists rule: append:
   "For ID3v2.3, split the raw `TPE1` text, not music-metadata's `artists`. music-metadata splits on `/`, which breaks names like AC/DC."
10. **testing.md §5**, Audio set row: after "with tags and embedded art", add:
    "; data Nusic never writes, for preservation tests (TXXX, PRIV, an experimental ID3 frame, an iTunes freeform atom, a FLAC APPLICATION block, a custom Vorbis comment); an M4A with `moov` before `mdat`; an ID3v2.3 MP3".
11. **platform-notes.md**, Windows: add a bullet:
    "**Tag writes:** replacing a file that another program holds open fails; the tagger retries for 2 s, then reports it. UNC paths and drives mounted after the tagger started are outside taglib-wasm's WASI preopens; those writes use buffer mode, up to 128 MB."
