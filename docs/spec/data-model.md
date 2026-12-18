# Data model

SQLite with `journal_mode=WAL` and `foreign_keys=ON`. Drizzle owns ordinary tables and migrations; FTS5 virtual tables and triggers are raw SQL inside migrations.

Conventions:

- `id` is `INTEGER PRIMARY KEY` unless noted. Jobs and sessions use ULID text IDs.
- Timestamps are integer epoch milliseconds, UTC.
- Paths are stored relative to their root with `/` separators.
- `_json` columns hold zod-validated JSON.

## Core library

```
meta(key PK, value)
  -- schema_version, min_app_version, library_uuid, smart_builtins (the built-in smart
  -- playlists were made, ADR-262), plus `library`-scope settings

library_roots(id, path, mode 'managed'|'watched'|'portable', added_at,
              removed_at)                -- soft removal keeps its tracks' stats (ADR-030)

artists(id, name, name_norm UNIQUE, sort_key, mb_artist_id)

albums(id, title, title_norm, album_artist_id → artists, year, is_compilation,
       mb_release_id, mb_release_group_id, cover_hash, disc_total,
       rg_album_gain, rg_album_peak, identity_key UNIQUE, added_at,
       sort_key)                        -- title without a leading article (ADR-060)

tracks(id, root_id → library_roots, rel_path, size, mtime_ms,
       audio_hash,                      -- lazily computed, audio frames only
       probed_mtime, mp3_header,        -- the Doctor's prober: mtime_ms it read; an MP3's seek header (ADR-291)
       duration_ms, container, codec, bitrate, sample_rate, channels,
       title, sort_key, album_id → albums, track_no, track_total, disc_no,
       year, genres_json, explicit, isrc, mb_recording_id,
       rg_track_gain, rg_track_peak, lufs, true_peak,
       silence_start_ms, silence_end_ms, enc_delay, enc_padding,
       analyzed_mtime, analysis_error,  -- the analyzer's run: mtime_ms it saw, and why it failed (ADR-233)
       clip_count, hf_db,               -- full-scale hits; energy above 19.5 kHz against the whole (ADR-292)
       cover_hash, art_sig,             -- art_sig: where scan pass 2 found the cover (ADR-055)
       has_lyrics, has_synced_lyrics,   -- any stored lyrics, any synced ones (ADR-280)
       lrc_sig,                         -- "<size>:<mtime_ms>" of the .lrc beside it, as last read (ADR-281)
       rating, loved, play_count, skip_count, last_played_at,  -- rating 1–5, NULL when unrated (ADR-263)
       added_at, missing_since, scan_error,
       artist_sort, album_sort,         -- denormalized sort keys of the primary artist and album
       dir GENERATED VIRTUAL,           -- rel_path's folder, ending in '/' (ADR-060)
       UNIQUE(root_id, rel_path))
       -- one partial covering index per Songs sort (tracks_by_title, _artist, _album, _year,
       -- _genre, _duration, _added, _plays, _rating, _loved) and tracks_by_dir, all WHERE
       -- missing_since IS NULL;
       -- tracks_analysis_todo(added_at, id) WHERE analyzed_mtime IS NOT mtime_ms (ADR-233)

scan_issues(id, root_id → library_roots ON DELETE CASCADE, rel_path, size, mtime_ms,
            reason, at, UNIQUE(root_id, rel_path))
            -- files that never became tracks: the "Couldn't import" list (ADR-033)

removed_files(root_id → library_roots ON DELETE CASCADE, rel_path, size, mtime_ms, at,
              PRIMARY KEY(root_id, rel_path))
            -- songs "Remove from library" took out (files left in place): scans leave them out until the
            -- user brings them back, or Nusic files something at that path on purpose (ADR-200)

track_artists(track_id → tracks ON DELETE CASCADE, artist_id → artists,
              role 'primary'|'featured'|'remixer', position,
              PRIMARY KEY(track_id, artist_id, role))

track_sources(track_id → tracks ON DELETE CASCADE, kind, source_id, url,
              import_item_id, match_score, tool_version, downloaded_at,
              UNIQUE(kind, source_id))

covers(hash PK, mime, width, height, bytes,      -- original image stored by content hash on disk;
       state 'pending'|'ready'|'failed')         -- thumbnails 64/256/1024 px (WebP) made by the tasks window
                                                 -- (ADR-056); failed covers show the placeholder
track_lyrics(track_id → tracks ON DELETE CASCADE, source 'user'|'tag'|'lrc'|'lrclib',
             synced, lines_json, at, PRIMARY KEY(track_id, source))
             -- one row per source; lines_json [{ms|null, text, words?: [{ms, text}]}], '[]' for an LRCLIB miss (ADR-280, ADR-442)

waveforms(track_id PK → tracks ON DELETE CASCADE, peaks BLOB, version)
          -- version 1: one byte per 100 ms, the block's sample peak, linear × 255 (ADR-235)
```

Rules:

- **Album identity.** `identity_key` = normalized album artist (or `various artists` when `is_compilation`, or the primary track artist when no album artist tag exists) + normalized album title + `mb_release_group_id` when known. Users can split or merge albums; overrides are stored in `album_overrides(track_id, album_id)` and win over the computed key.
- **Artists.** Split `feat.`, `ft.`, `&`, `,` and `;` in artist tags into `track_artists` rows, honoring a small exceptions list for names that contain those characters (maintained in `src/main/library/artist-exceptions.ts`). The first artist is `primary`. For ID3v2.3, split the raw `TPE1` text, not music-metadata's `artists`. music-metadata splits on `/`, which breaks names like AC/DC.
- **`audio_hash`** covers audio frames only (skip ID3v2, ID3v1, APE and Vorbis comment blocks), so a tag edit does not change it. It is used for exact-duplicate detection and to recognize moved files. For Ogg, hash packets, not pages: a longer comment header renumbers every page. For MP4, hash the `mdat` payload: a tag write can move it.
- **Loudness.** If ReplayGain tags exist, store them. The analyzer fills `lufs` and `true_peak` for every track, since silence and peaks are needed anyway; `lufs` stays null for a silent track. Playback gain = target LUFS − measured LUFS, where measured = −18 − `rg_track_gain` when only ReplayGain is known. A positive gain is capped so the true peak stays at or below −1 dBTP, and at +12 dB; with no known peak there is no boost. Album gain uses the album's loudness: the duration-weighted energy mean of its tracks' measured loudness, and the loudest peak; the album's ReplayGain tags only when no track has a measurement (ADR-236).
- **Silence.** `silence_start_ms` is where sound starts (0 when the track starts with sound), `silence_end_ms` where the trailing silence starts (null when sound runs to the end). Silence is below −60 dBFS for at least 200 ms. A track that is silent throughout gets 0 and null (ADR-232).
- **Missing files** get `missing_since`; rows are removed only when the user confirms.

## Search

```
tracks_fts      FTS5(title, artists, album, genres, content='' , tokenize='unicode61 remove_diacritics 2', prefix='2 3 4')
tracks_tri      FTS5(title, artists, album, tokenize='trigram remove_diacritics 1')   -- ADR-061
names_fts       FTS5(kind UNINDEXED, ref_id UNINDEXED, name, tokenize='unicode61 remove_diacritics 2', prefix='2 3 4')
lyrics_fts      FTS5(track_id UNINDEXED, text, tokenize='unicode61 remove_diacritics 2')    -- Phase 4.7
```

Kept in sync by repository code in the same transaction as the base-table write. `names_fts` indexes artist and album names for grouped results. `lyrics_fts` has one row per track (rowid = track ID) holding the distinct lines of all its stored lyrics (ADR-280, ADR-282).

## Playlists

```
playlists(id, name, kind 'manual'|'smart'|'linked', rules_json, link_json, created_at, updated_at,
          position REAL)          -- sidebar order (ADR-075)

playlist_items(id, playlist_id → playlists ON DELETE CASCADE,
               track_id → tracks ON DELETE SET NULL,
               ghost_json,              -- title/artists/album/duration for unmatched or removed tracks
               ghost_reason 'unmatched'|'removed'|'excluded'|NULL,
               position REAL)

playlist_snapshots(id, playlist_id → playlists ON DELETE CASCADE, items_json, reason, at)
```

- Items have their own `id`, so the same track can appear twice and each occurrence is addressable.
- `position` is fractional. When neighbors are closer than 1e-6, rebalance the whole playlist to integers in one transaction.
- A smart playlist (`kind 'smart'`) has no items. `rules_json` holds its rules (`SmartRulesSchema` in `src/shared/smart.ts`), compiled to parameterized SQL and evaluated on every read (ADR-261, ADR-264).
- Tracks are deleted only through `LibraryRepo.removeTracks()` (called by `src/main/library/removal.ts`, ADR-201), which first copies display metadata into `ghost_json` (reason `removed`, or `excluded` with "don't download again") on every playlist item that points at the track. Playlists never silently shrink. The ghost also keeps the track's first source (`source: { kind, id }`) and its import item in that playlist (`item`), so a linked playlist's re-check still knows the row (ADR-212).
- A linked playlist (`kind 'linked'`, phase-3 §3.6) keeps its link in `link_json` (`LinkSchema` in `src/shared/linked.ts`, ADR-210): `source`, `on`, `follow`, `hours`, `auto`, `minS`/`maxS`, `keys` (the last yt-dlp list), `pending` (import items to look at once matched), `urls` (links a refused download left), `checkedAt`, `nextAt`, `last` (the last change) and `error`. Unlinked, the playlist is `manual` again and keeps `{ source, on: false, … }`. A playlist the import sheet made from a YouTube Music, YouTube or SoundCloud link holds `{ "source": <link> }` from the start. A ghost a re-check adds holds `source: { kind, id }`, filled when that source is downloaded.

## Listening data

```
plays(id, track_id → tracks ON DELETE SET NULL, track_snapshot_json,
      started_at, ms_listened, completed, skipped, output_device,
      source 'local'|'import:spotify'|'import:lastfm'|'import:listenbrainz',
      history_id → history_imports ON DELETE CASCADE)           -- NULL for a local listen

history_imports(id, source 'spotify'|'lastfm'|'listenbrainz', name, created_at,
                finished_at,        -- NULL while being saved or removed (ADR-450)
                skipped,            -- plays left out: already in the history, too short, not music
                plays, matched,     -- kept so listing never counts plays; matched recounted
                first_at, last_at)  -- its first and last play (Last.fm's next read starts there)

scrobble_queue(id, service 'listenbrainz'|'lastfm', payload_json, attempts, next_attempt_at, created_at)
```

A local `plays` row is one listen of at least 2 s, or a play of a shorter track; `completed` means it counted as a play, `skipped` that it was a skip. `play_count`, `skip_count` and `last_played_at` (the play's `started_at`) change only for plays and skips (ADR-260). `output_device` is the name of the output device it played on as it ended, NULL when none was named; imported plays have none (ADR-467).

`track_snapshot_json` (title, artists, album) keeps stats meaningful after a track is removed, and lets imported history attach to a track that arrives later. An imported play's snapshot also keeps the MusicBrainz recording ID and ISRC its service gave, for that later match.

An imported play (3.7) belongs to one `history_imports` row, so the import is undone or removed whole. It changes no track's `play_count`, `skip_count` or `last_played_at`, and is never scrobbled (ADR-302, ADR-450). An import is saved in chunks with `finished_at` NULL; a launch removes any import still unfinished, so a quit part-way leaves nothing.

A `scrobble_queue` row is one listen for one service, written in the transaction that records the play; `payload_json` (`ScrobbleSchema` in `src/shared/scrobble.ts`) is fixed then. It is deleted once the service has taken it. `attempts` counts the times the service refused it as part of a batch (it is then sent alone), and `next_attempt_at` holds it back, for Last.fm's daily limit (ADR-302, ADR-303).

## Downloads and imports

```
download_jobs(id TEXT PK, parent_id, url, source_kind, status, stage, progress,
              speed_bps, eta_s, attempts, next_attempt_at, error_code, error_key, error_detail,
              options_json, result_track_ids_json, created_at, updated_at,
              position REAL, title, artist, log_tail)              -- ADR-110

import_sessions(id TEXT PK, source_kind, source_ref, name,
                status 'matching'|'searching'|'done'|'canceled', created_at,
                playlist_id → playlists ON DELETE SET NULL,
                search BOOL)                                       -- ADR-151, ADR-160
  -- Spotify sessions (ADR-183): source_kind 'spotify-api'; source_ref spotify:playlist:<id>,
  -- or spotify:user:<id>:collection for Liked Songs
  -- Other sources (ADR-190): 'deezer' with deezer:playlist:<id>; 'lastfm' with
  -- lastfm:user:<name>:loved; 'listenbrainz' with listenbrainz:playlist:<mbid>; 'itunes' (a
  -- library XML file) has no source_ref, like the other files

import_items(id, session_id → import_sessions ON DELETE CASCADE, position, raw_json,
             norm_title, norm_artists, album, duration_ms, isrc,
             status 'pending'|'search'|'owned'|'auto'|'review'|'not_found'|'skipped'|'done'
                    |'removed',
             chosen_candidate_id, track_id)                     -- 'search': waits for YouTube
  -- 'removed': a linked playlist's re-check found the entry gone upstream (ADR-212)

match_candidates(id, import_item_id → import_items ON DELETE CASCADE, url, title, channel,
                 album, duration_ms, result_type, score, explain_json)
  -- indexed by item and by url (a finished download finds its items, ADR-164)

match_cache(query_norm PK, results_json, fetched_at)           -- 30-day TTL; Find music too (ADR-161)
channel_trust(channel_id PK, name, accepted, rejected, updated_at)

excluded_sources(kind, source_id, reason, at, PRIMARY KEY(kind, source_id))
  -- "don't download this again": checked by the duplicate guard and by linked-playlist sync

```

There is no `subscriptions` table: a link or a followed channel is the playlist's `link_json` (ADR-210).

An import session fills one local playlist, an item per entry at the entry's position. An entry the library lacks is a ghost row (`ghost_reason 'unmatched'`) whose `ghost_json` also holds `item`, the import item's ID (ADR-151).

When the user deletes a downloaded track and ticks "don't download again" (pre-ticked when the track came from a linked playlist), its sources move to `excluded_sources` and matching playlist items become ghosts with reason `excluded`.

## Devices, remote, housekeeping

```
eq_presets(id, name, kind 'graphic'|'parametric', bands_json, preamp_db, builtin)
device_profiles(device_key PK, label, eq_preset_id → eq_presets, volume_cap, last_seen_at)
net_log(id, at, host, purpose, bytes_out, bytes_in, status)     -- ring buffer, newest 5,000 rows
undo_log(id, kind, payload_json, blob_ref, created_at, expires_at)
album_overrides(track_id PK → tracks ON DELETE CASCADE, album_id → albums)
doctor_ignored(check, key, at, PRIMARY KEY(check, key))  -- findings set aside (ADR-296)
```

The LAN remote's paired devices are not a table: they live in the secret store as `remote.devices`, each with only its token's SHA-256, and a removed device is deleted (ADR-352).

## Undo

| Kind | Payload | Undo does |
|---|---|---|
| `tag_edit` | track IDs + the name of a snapshot (JSON Lines, one line per file, saved before the new file replaces the old and again after a rename, the last line per file winning; ADR-466) of the previous tag values (changed properties, replaced pictures, an MP3's ID3v1 block) and paths, saved under `userData/undo/` (ADR-270) | Rewrites the old tags atomically and moves renamed files back |
| `file_move` | track IDs + the name of a snapshot holding the old and new relative paths (ADR-270) | Moves files back |
| `playlist_edit` | snapshot ID | Restores the snapshot |
| `playlist_delete` | the playlist row and its items (ADR-076) | Reinserts the playlist, with its old ID when free |
| `review` | the new status and, per import item, its old status, the chosen candidate and the channels credited and debited (ADR-174) | Puts back items still as the decision left them, and reverses their channel trust |
| `library_remove` | full row JSON: the tracks, their owned rows, albums and artists they took with them, and the playlist items, plays and import items that pointed at them (ADR-295) | Reinserts rows, un-ghosts playlist items, relinks the rest, and lets the files back into scans (ADR-200) |
| `trash` | the `library_remove` payload, whose track rows say where each file was (ADR-295) | Puts the rows back as missing songs and drops the songs' `excluded_sources` with reason `deleted` (ADR-202); the files stay in the OS trash, and the notice says to restore them from there |
| `doctor_ignore` | the (check, key) pairs set aside (ADR-296) | Shows them again |
| `remux` | per track, the SHA-256 of the seek-header frame the Doctor inserted, saved before the splice (ADR-293, ADR-466) | Cuts that frame out again when the file still starts with it |
| `history_import` | the `history_imports` ID (ADR-455) | Removes the import's plays |

Entries persist across restarts and expire after 30 days or 500 entries, whichever comes first.

## Backups and versions

- Daily copy through the SQLite backup API; keep seven.
- On open, compare `meta.schema_version` and `meta.min_app_version` with the running app. A newer schema than the app understands is refused with a clear message, never opened and never downgraded. This matters for portable libraries shared between installs.
