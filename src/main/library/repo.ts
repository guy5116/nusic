// Library writes for the scanner (data-model.md): tracks, artists, albums, track_artists,
// the "Couldn't import" list and the FTS indexes, each batch in one transaction. Main is the
// only writer (architecture.md §1).
import type Database from 'better-sqlite3';
import type { CoverRecord, ScanJob, ScanRecord, Tags } from '../../shared/scanner-protocol';
import { LyricsStore } from '../lyrics/store';
import { albumIdentity, normalize, sortKey, splitArtists } from './text';
import { LINK_TABLES, OWNED_TABLES, type Removed, type Row } from './undo';

export interface BatchCounts {
  added: number;
  updated: number;
  moved: number;
  failed: number;
}

const VARIOUS = 'Various Artists';
const json = (xs: readonly string[]): string => JSON.stringify(xs);
const baseName = (rel: string): string => rel.slice(rel.lastIndexOf('/') + 1);
/** A file's name without its extension: an untagged song's title. */
export const fileStem = (rel: string): string =>
  baseName(rel).replace(/\.[^.]+$/, '') || baseName(rel);

function prepare(db: Database.Database) {
  const p = (sql: string): Database.Statement => db.prepare(sql);
  return {
    knownTracks: p('SELECT rel_path, size, mtime_ms, lrc_sig FROM tracks WHERE root_id = ?'),
    knownIssues: p('SELECT rel_path, size, mtime_ms FROM scan_issues WHERE root_id = ?'),
    // A removed file stays out (ADR-200); a changed one is read again only to be left out again.
    // A song at that path again (a rename onto it) wins over the old row.
    knownRemoved: p(`SELECT rel_path, size, mtime_ms FROM removed_files f WHERE root_id = @root
      AND NOT EXISTS (SELECT 1 FROM tracks t WHERE t.root_id = @root AND t.rel_path = f.rel_path)`),
    stillRemoved: p(`UPDATE removed_files SET size = @size, mtime_ms = @mtime
      WHERE root_id = @root AND rel_path = @rel AND NOT EXISTS (SELECT 1 FROM tracks t
        WHERE t.root_id = @root AND t.rel_path = @rel)`),
    knownArt: p('SELECT rel_path, art_sig FROM tracks WHERE root_id = ? AND scan_error IS NULL'),
    // A cover whose bytes never got stored leaves art_sig NULL, so the next scan tries again.
    setCover: p(`UPDATE tracks SET cover_hash = (SELECT hash FROM covers WHERE hash = @hash),
      art_sig = CASE WHEN @hash IS NULL OR EXISTS (SELECT 1 FROM covers WHERE hash = @hash)
        THEN @art END
      WHERE root_id = @root AND rel_path = @rel RETURNING album_id`),
    // An album shows the cover of its first track that has one.
    albumCover: p(`UPDATE albums SET cover_hash = (SELECT t.cover_hash FROM tracks t
      WHERE t.album_id = albums.id AND t.cover_hash IS NOT NULL
      ORDER BY t.disc_no IS NULL, t.disc_no, t.track_no IS NULL, t.track_no, t.id LIMIT 1)
      WHERE id = ?`),
    staleAlbumCovers: p(`UPDATE albums SET cover_hash = (SELECT t.cover_hash FROM tracks t
      WHERE t.album_id = albums.id AND t.cover_hash IS NOT NULL
      ORDER BY t.disc_no IS NULL, t.disc_no, t.track_no IS NULL, t.track_no, t.id LIMIT 1)
      WHERE cover_hash IS NOT NULL AND NOT EXISTS (SELECT 1 FROM tracks t
      WHERE t.album_id = albums.id AND t.cover_hash = albums.cover_hash)`),
    markMissing: p(`UPDATE tracks SET missing_since = @now WHERE root_id = @root
      AND missing_since IS NULL AND rel_path IN (SELECT value FROM json_each(@list))`),
    unmarkPresent: p(`UPDATE tracks SET missing_since = NULL WHERE root_id = @root
      AND missing_since IS NOT NULL AND rel_path NOT IN (SELECT value FROM json_each(@list))`),
    dropIssues: p(`DELETE FROM scan_issues WHERE root_id = @root
      AND rel_path IN (SELECT value FROM json_each(@list))`),
    markRootMissing: p(
      'UPDATE tracks SET missing_since = ? WHERE root_id = ? AND missing_since IS NULL',
    ),
    dropRootIssues: p('DELETE FROM scan_issues WHERE root_id = ?'),
    byPath: p('SELECT id FROM tracks WHERE root_id = ? AND rel_path = ?'),
    moveCandidates: p(`SELECT id, rel_path FROM tracks WHERE missing_since IS NOT NULL
      AND size = @size AND duration_ms = @duration ORDER BY id`),
    insertTrack: p(`INSERT INTO tracks (root_id, rel_path, size, mtime_ms, duration_ms,
      container, codec, bitrate, sample_rate, channels, title, sort_key, album_id, track_no,
      track_total, disc_no, year, genres_json, isrc, mb_recording_id, rg_track_gain,
      rg_track_peak, lrc_sig, artist_sort, album_sort, added_at)
      VALUES (@root, @rel, @size, @mtime, @duration, @container, @codec, @bitrate, @sampleRate,
      @channels, @title, @sortKey, @albumId, @trackNo, @trackTotal, @discNo, @year, @genres,
      @isrc, @mbRecordingId, @rgTrackGain, @rgTrackPeak, @lrcSig, @artistSort, @albumSort,
      @now)`),
    updateTrack: p(`UPDATE tracks SET root_id = @root, rel_path = @rel, size = @size,
      mtime_ms = @mtime, duration_ms = @duration, container = @container, codec = @codec,
      bitrate = @bitrate, sample_rate = @sampleRate, channels = @channels, title = @title,
      sort_key = @sortKey, album_id = @albumId, track_no = @trackNo, track_total = @trackTotal,
      disc_no = @discNo, year = @year, genres_json = @genres, isrc = @isrc,
      mb_recording_id = @mbRecordingId, rg_track_gain = @rgTrackGain,
      rg_track_peak = @rgTrackPeak, lrc_sig = @lrcSig, artist_sort = @artistSort,
      album_sort = @albumSort,
      missing_since = NULL, scan_error = NULL, art_sig = NULL WHERE id = @id`),
    trackError: p(`UPDATE tracks SET size = ?, mtime_ms = ?, scan_error = ?, lrc_sig = ?,
      missing_since = NULL WHERE id = ?`),
    override: p('SELECT album_id FROM album_overrides WHERE track_id = ?'),
    insertArtist: p(`INSERT INTO artists (name, name_norm, sort_key) VALUES (?, ?, ?)
      ON CONFLICT(name_norm) DO NOTHING`),
    artistId: p('SELECT id, sort_key FROM artists WHERE name_norm = ?'),
    insertAlbum: p(`INSERT INTO albums (title, title_norm, album_artist_id, year, is_compilation,
      mb_release_id, mb_release_group_id, disc_total, rg_album_gain, rg_album_peak,
      identity_key, sort_key, added_at)
      VALUES (@title, @titleNorm, @artistId, @year, @compilation, @mbReleaseId,
      @mbReleaseGroupId, @discTotal, @rgAlbumGain, @rgAlbumPeak, @key, @sortKey, @now)
      ON CONFLICT(identity_key) DO NOTHING`),
    albumId: p('SELECT id FROM albums WHERE identity_key = ?'),
    albumSort: p('SELECT sort_key FROM albums WHERE id = ?'),
    names: p('INSERT INTO names_fts (kind, ref_id, name) VALUES (?, ?, ?)'),
    clearCredits: p('DELETE FROM track_artists WHERE track_id = ?'),
    credit: p(`INSERT OR IGNORE INTO track_artists (track_id, artist_id, role, position)
      VALUES (?, ?, ?, ?)`),
    ftsDelete: p('DELETE FROM tracks_fts WHERE rowid = ?'),
    ftsInsert: p(
      'INSERT INTO tracks_fts (rowid, title, artists, album, genres) VALUES (?, ?, ?, ?, ?)',
    ),
    triDelete: p('DELETE FROM tracks_tri WHERE rowid = ?'),
    triInsert: p('INSERT INTO tracks_tri (rowid, title, artists, album) VALUES (?, ?, ?, ?)'),
    upsertIssue: p(`INSERT INTO scan_issues (root_id, rel_path, size, mtime_ms, reason, at)
      VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(root_id, rel_path) DO UPDATE SET
      size = excluded.size, mtime_ms = excluded.mtime_ms, reason = excluded.reason,
      at = excluded.at`),
    dropIssue: p('DELETE FROM scan_issues WHERE root_id = ? AND rel_path = ?'),
    orphanAlbumNames: p(`DELETE FROM names_fts WHERE kind = 'album' AND ref_id IN (
      SELECT id FROM albums a WHERE NOT EXISTS (SELECT 1 FROM tracks WHERE album_id = a.id)
      AND NOT EXISTS (SELECT 1 FROM album_overrides WHERE album_id = a.id))`),
    orphanAlbums: p(`DELETE FROM albums WHERE
      NOT EXISTS (SELECT 1 FROM tracks WHERE album_id = albums.id)
      AND NOT EXISTS (SELECT 1 FROM album_overrides WHERE album_id = albums.id)`),
    orphanArtistNames: p(`DELETE FROM names_fts WHERE kind = 'artist' AND ref_id IN (
      SELECT id FROM artists r WHERE NOT EXISTS (SELECT 1 FROM track_artists WHERE artist_id = r.id)
      AND NOT EXISTS (SELECT 1 FROM albums WHERE album_artist_id = r.id))`),
    orphanArtists: p(`DELETE FROM artists WHERE
      NOT EXISTS (SELECT 1 FROM track_artists WHERE artist_id = artists.id)
      AND NOT EXISTS (SELECT 1 FROM albums WHERE album_artist_id = artists.id)`),
  };
}

interface Ref {
  id: number;
  sortKey: string;
}
/** Artists resolved within one batch, by normalized name. */
type ArtistCache = Map<string, Ref>;

export class LibraryRepo {
  private readonly s: ReturnType<typeof prepare>;
  private readonly lyrics: LyricsStore;

  constructor(private readonly db: Database.Database) {
    this.s = prepare(db);
    this.lyrics = new LyricsStore(db);
  }

  /**
   * Every file main already knows under a root (tracks, "Couldn't import" entries and files whose
   * songs were removed, ADR-200); a track also carries the signature of the .lrc it was read with
   * (ADR-281).
   */
  known(rootId: number): ScanJob['known'] {
    type Row = { rel_path: string; size: number; mtime_ms: number };
    return [
      ...(this.s.knownTracks.all(rootId) as (Row & { lrc_sig: string | null })[]).map(
        (r): ScanJob['known'][number] => [r.rel_path, r.size, r.mtime_ms, r.lrc_sig],
      ),
      ...(
        [...this.s.knownIssues.all(rootId), ...this.s.knownRemoved.all({ root: rootId })] as Row[]
      ).map((r): ScanJob['known'][number] => [r.rel_path, r.size, r.mtime_ms]),
    ];
  }

  /** Pass-2 state of a root's tracks that may get a cover (not those that failed to parse). */
  art(rootId: number): [string, string | null][] {
    return (this.s.knownArt.all(rootId) as { rel_path: string; art_sig: string | null }[]).map(
      (r) => [r.rel_path, r.art_sig],
    );
  }

  /**
   * Scan pass 2: each track's cover and where it came from; its album's cover follows. A hash
   * main did not store (rejected or never sent) becomes "no cover". Returns rows written.
   */
  applyCovers(rootId: number, records: readonly CoverRecord[]): number {
    if (records.length === 0) return 0;
    return this.db.transaction(() => {
      const albums = new Set<number>();
      let changes = 0;
      for (const r of records) {
        const row = this.s.setCover.get({ root: rootId, rel: r.rel, art: r.art, hash: r.hash }) as
          { album_id: number | null } | undefined;
        if (!row) continue;
        changes++;
        if (row.album_id !== null) albums.add(row.album_id);
      }
      for (const id of albums) changes += this.s.albumCover.run(id).changes;
      return changes;
    })();
  }

  /** After the walk: vanished files go missing (stats kept), files seen again come back. */
  applyWalk(rootId: number, vanished: readonly string[], now: number): number {
    const params = { root: rootId, list: json(vanished), now };
    return this.db.transaction(() => {
      const missing = this.s.markMissing.run(params).changes;
      this.s.unmarkPresent.run({ root: rootId, list: params.list });
      this.s.dropIssues.run({ root: rootId, list: params.list });
      return missing;
    })();
  }

  /** A removed root keeps its tracks as missing, so play counts survive (phase-1 §1.1). */
  retireRoot(rootId: number, now: number): void {
    this.db.transaction(() => {
      this.s.markRootMissing.run(now, rootId);
      this.s.dropRootIssues.run(rootId);
    })();
  }

  applyBatch(rootId: number, records: readonly ScanRecord[], now: number): BatchCounts {
    const counts: BatchCounts = { added: 0, updated: 0, moved: 0, failed: 0 };
    const artistIds: ArtistCache = new Map();
    this.db.transaction(() => {
      for (const r of records) {
        const kept = { size: r.size, mtime: r.mtimeMs, root: rootId, rel: r.rel };
        if (this.s.stillRemoved.run(kept).changes > 0) continue;
        const existing = this.s.byPath.get(rootId, r.rel) as { id: number } | undefined;
        if (!r.tags) {
          counts.failed++;
          if (existing)
            this.s.trackError.run(
              r.size,
              r.mtimeMs,
              r.error ?? 'corrupt',
              r.lrc?.sig ?? null,
              existing.id,
            );
          else this.s.upsertIssue.run(rootId, r.rel, r.size, r.mtimeMs, r.error ?? 'corrupt', now);
          continue;
        }
        this.s.dropIssue.run(rootId, r.rel);
        const moved = existing ? undefined : this.moveCandidate(r);
        const id = existing?.id ?? moved;
        this.writeTrack(rootId, r, r.tags, id, now, artistIds);
        if (existing) counts.updated++;
        else if (moved !== undefined) counts.moved++;
        else counts.added++;
      }
    })();
    return counts;
  }

  /** Drops albums and artists nothing points at any more, with their search entries. */
  pruneOrphans(): void {
    this.db.transaction(() => {
      this.s.staleAlbumCovers.run(); // a track moved to another album took its cover along
      this.s.orphanAlbumNames.run();
      this.s.orphanAlbums.run();
      this.s.orphanArtistNames.run();
      this.s.orphanArtists.run();
    })();
  }

  /**
   * A vanished file and a new one with the same size and duration are the same track
   * (phase-1 §1.1). `audio_hash` joins the check once 4.8 computes it for new files.
   */
  private moveCandidate(r: ScanRecord): number | undefined {
    const duration = r.tags?.durationMs;
    if (duration === null || duration === undefined) return undefined;
    const rows = this.s.moveCandidates.all({ size: r.size, duration }) as {
      id: number;
      rel_path: string;
    }[];
    const name = baseName(r.rel);
    return (rows.find((c) => baseName(c.rel_path) === name) ?? rows[0])?.id;
  }

  private artist(name: string, sortName: string | null, ids: ArtistCache): Ref {
    const norm = normalize(name);
    const cached = ids.get(norm);
    if (cached !== undefined) return cached;
    const inserted = this.s.insertArtist.run(name, norm, sortKey(name, sortName)).changes > 0;
    const row = this.s.artistId.get(norm) as { id: number; sort_key: string };
    if (inserted) this.s.names.run('artist', row.id, name);
    const ref = { id: row.id, sortKey: row.sort_key };
    ids.set(norm, ref);
    return ref;
  }

  private album(t: Tags, primary: string | undefined, now: number, ids: ArtistCache): Ref | null {
    const title = t.album?.trim();
    if (!title) return null;
    const albumArtist = t.albumArtist?.trim() || (t.compilation ? VARIOUS : (primary ?? ''));
    const key = albumIdentity(
      t.compilation ? 'various artists' : albumArtist,
      title,
      t.mbReleaseGroupId,
    );
    const artistId = albumArtist ? this.artist(albumArtist, null, ids).id : null;
    const sort = sortKey(title);
    const inserted =
      this.s.insertAlbum.run({
        title,
        titleNorm: normalize(title),
        artistId,
        year: t.year,
        compilation: t.compilation ? 1 : 0,
        mbReleaseId: t.mbReleaseId,
        mbReleaseGroupId: t.mbReleaseGroupId,
        discTotal: t.discTotal,
        rgAlbumGain: t.rgAlbumGain,
        rgAlbumPeak: t.rgAlbumPeak,
        key,
        sortKey: sort,
        now,
      }).changes > 0;
    const id = (this.s.albumId.get(key) as { id: number }).id;
    if (inserted) this.s.names.run('album', id, title);
    // An existing album keeps the sort key of the title it was created with.
    return { id, sortKey: inserted ? sort : this.albumSortKey(id) };
  }

  private albumSortKey(id: number): string {
    return (this.s.albumSort.get(id) as { sort_key: string } | undefined)?.sort_key ?? '';
  }

  private writeTrack(
    rootId: number,
    r: ScanRecord,
    t: Tags,
    id: number | undefined,
    now: number,
    ids: ArtistCache,
  ): void {
    const credits = (t.artists.length > 1 ? t.artists : [t.artist ?? '']).flatMap(splitArtists);
    const primary = credits[0]?.name;
    const override =
      id === undefined ? undefined : (this.s.override.get(id) as { album_id: number } | undefined);
    const album = override
      ? { id: override.album_id, sortKey: this.albumSortKey(override.album_id) }
      : this.album(t, primary, now, ids);
    const all = [
      ...credits,
      ...t.remixers.flatMap(splitArtists).map((c) => ({ ...c, role: 'remixer' as const })),
    ];
    // The artist sort tag names the whole credit, so it only applies to a lone artist.
    const soleSort = credits.length === 1 ? t.artistSort : null;
    const refs = all.map((c, position) =>
      this.artist(c.name, position === 0 ? soleSort : null, ids),
    );
    const title = t.title?.trim() || fileStem(r.rel);
    const row = {
      root: rootId,
      rel: r.rel,
      size: r.size,
      mtime: r.mtimeMs,
      duration: t.durationMs,
      container: t.container,
      codec: t.codec,
      bitrate: t.bitrate,
      sampleRate: t.sampleRate,
      channels: t.channels,
      title,
      sortKey: sortKey(title, t.titleSort),
      albumId: album?.id ?? null,
      trackNo: t.trackNo,
      trackTotal: t.trackTotal,
      discNo: t.discNo,
      year: t.year,
      genres: json(t.genres),
      isrc: t.isrc,
      mbRecordingId: t.mbRecordingId,
      rgTrackGain: t.rgTrackGain,
      rgTrackPeak: t.rgTrackPeak,
      lrcSig: r.lrc?.sig ?? null,
      artistSort: credits.length > 0 ? (refs[0]?.sortKey ?? '') : '',
      albumSort: album?.sortKey ?? '',
    };
    let trackId: number;
    if (id === undefined) {
      trackId = Number(this.s.insertTrack.run({ ...row, now }).lastInsertRowid);
    } else {
      trackId = id;
      this.s.updateTrack.run({ ...row, id });
      this.s.clearCredits.run(id);
      this.s.ftsDelete.run(id);
      this.s.triDelete.run(id);
    }
    all.forEach((c, position) => {
      this.s.credit.run(trackId, refs[position]?.id, c.role, position);
    });
    const artistText = credits.map((c) => c.name).join(', ');
    const albumText = t.album?.trim() ?? '';
    this.s.ftsInsert.run(trackId, title, artistText, albumText, t.genres.join(', '));
    this.s.triInsert.run(trackId, title, artistText, albumText);
    // The file's own lyrics (ADR-281); a new track without any has nothing to clear.
    const lrc = r.lrc?.lyrics ?? null;
    if (id !== undefined || t.lyrics || lrc)
      this.lyrics.set(trackId, { tag: t.lyrics ?? 'drop', lrc: lrc ?? 'drop' }, now);
  }

  /**
   * Removes songs from the library, the only way tracks are deleted (data-model.md §Playlists).
   * A playlist item of one moves to the copy `keep` names, or becomes a ghost (`removed`) that
   * shows what it was. With `keepOut`, a file still there stays out of later scans (ADR-200); with
   * `exclude`, a downloaded song's sources are not downloaded again and its items are `excluded`
   * ghosts (data-model.md §Downloads). Returns everything `restoreTracks` needs to put them back.
   */
  removeTracks(
    ids: readonly number[],
    o: {
      keep?: ReadonlyMap<number, number>;
      keepOut?: boolean;
      exclude?: boolean;
      at?: number;
    } = {},
  ): Removed {
    const db = this.db;
    const keep = o.keep ?? new Map<number, number>();
    const at = o.at ?? Date.now();
    const list = JSON.stringify(ids);
    const IN = '(SELECT value FROM json_each(@list))';
    const rows = (sql: string, extra: object = {}): Row[] =>
      db.prepare(sql).all({ list, ...extra }) as Row[];
    return db.transaction((): Removed => {
      const removed: Removed = {
        tracks: rows(`SELECT * FROM tracks WHERE id IN ${IN}`),
        owned: OWNED_TABLES.flatMap((t) =>
          rows(`SELECT * FROM ${t} WHERE track_id IN ${IN}`).map((r): Removed['owned'][number] => [
            t,
            r,
          ]),
        ),
        albums: rows(`SELECT * FROM albums WHERE id IN (SELECT album_id FROM tracks
          WHERE id IN ${IN} UNION SELECT album_id FROM album_overrides WHERE track_id IN ${IN})`),
        artists: rows(`SELECT * FROM artists WHERE id IN (SELECT artist_id FROM track_artists
          WHERE track_id IN ${IN} UNION SELECT a.album_artist_id FROM albums a JOIN tracks t
          ON t.album_id = a.id WHERE t.id IN ${IN})`),
        links: LINK_TABLES.flatMap((t) =>
          (
            rows(`SELECT id, track_id FROM ${t} WHERE track_id IN ${IN}`) as {
              id: number;
              track_id: number;
            }[]
          ).map((r): Removed['links'][number] => {
            const to = t === 'playlist_items' ? keep.get(r.track_id) : undefined;
            return [t, r.id, r.track_id, to ?? null];
          }),
        ),
      };
      const move = db.prepare('UPDATE playlist_items SET track_id = ? WHERE id = ?');
      for (const [t, item, , to] of removed.links)
        if (t === 'playlist_items' && to) move.run(to, item);
      const exclude = o.exclude ? 1 : 0;
      db.prepare(
        `UPDATE playlist_items SET ghost_reason = CASE WHEN @exclude AND EXISTS (SELECT 1
          FROM track_sources s WHERE s.track_id = playlist_items.track_id) THEN 'excluded'
          ELSE 'removed' END, ghost_json = (
        SELECT json_object('title', t.title, 'artists', json((SELECT json_group_array(a.name
          ORDER BY ta.position) FROM track_artists ta JOIN artists a ON a.id = ta.artist_id
          WHERE ta.track_id = t.id AND ta.role = 'primary')),
        'album', (SELECT title FROM albums WHERE id = t.album_id), 'durationMs', t.duration_ms,
        -- What a linked playlist's re-check knows the row by (ADR-215): its source, its import.
        'source', json((SELECT json_object('kind', s.kind, 'id', s.source_id) FROM track_sources s
          WHERE s.track_id = t.id ORDER BY s.rowid LIMIT 1)),
        'item', (SELECT i.id FROM import_items i JOIN import_sessions ss ON ss.id = i.session_id
          WHERE ss.playlist_id = playlist_items.playlist_id AND i.track_id = t.id
          ORDER BY i.position LIMIT 1))
        FROM tracks t WHERE t.id = playlist_items.track_id) WHERE track_id IN ${IN}`,
      ).run({ list, exclude });
      if (o.exclude)
        db.prepare(
          `INSERT OR IGNORE INTO excluded_sources (kind, source_id, reason, at)
          SELECT kind, source_id, 'deleted', @at FROM track_sources WHERE track_id IN ${IN}`,
        ).run({ list, at });
      if (o.keepOut)
        db.prepare(
          `INSERT OR REPLACE INTO removed_files (root_id, rel_path, size, mtime_ms, at)
          SELECT root_id, rel_path, size, mtime_ms, @at FROM tracks WHERE id IN ${IN}`,
        ).run({ list, at });
      for (const sql of [
        `DELETE FROM tracks_fts WHERE rowid IN ${IN}`,
        `DELETE FROM tracks_tri WHERE rowid IN ${IN}`,
        `DELETE FROM lyrics_fts WHERE rowid IN ${IN}`,
        `DELETE FROM tracks WHERE id IN ${IN}`,
      ])
        db.prepare(sql).run({ list });
      this.pruneOrphans();
      return removed;
    })();
  }

  /**
   * Undo of `removeTracks`: the rows go back with their IDs, and links still cut (or still on the
   * kept copy) are made again. A song whose ID or path was taken since stays out; returns the IDs
   * put back. `present` says whether a song's file is there; one that isn't is marked missing.
   */
  restoreTracks(r: Removed, now: number, present: (row: Row) => boolean): number[] {
    const db = this.db;
    const columns = new Map<string, Set<string>>();
    const insert = (table: string, row: Row): boolean => {
      let cols = columns.get(table);
      if (!cols) {
        const info = db.prepare(`SELECT name FROM pragma_table_info(?)`).pluck().all(table);
        cols = new Set(info as string[]);
        columns.set(table, cols);
      }
      const keys = Object.keys(row).filter((k) => cols.has(k));
      const values = Object.fromEntries(keys.map((k) => [k, row[k]]));
      const sql = `INSERT OR IGNORE INTO ${table} (${keys.join(', ')})
        VALUES (${keys.map((k) => `@${k}`).join(', ')})`;
      return db.prepare(sql).run(values).changes > 0;
    };
    return db.transaction((): number[] => {
      for (const a of r.artists) if (insert('artists', a)) this.s.names.run('artist', a.id, a.name);
      for (const a of r.albums) if (insert('albums', a)) this.s.names.run('album', a.id, a.title);
      const back = new Set<number>();
      for (const t of r.tracks) {
        const row: Row = {
          ...t,
          // Its waveform wasn't kept, nor perhaps its cover: both are made again.
          analyzed_mtime: null,
          cover_hash: null,
          art_sig: null,
          missing_since: present(t) ? null : (t.missing_since ?? now),
        };
        if (insert('tracks', row)) back.add(Number(t.id));
      }
      for (const [table, row] of r.owned) if (back.has(Number(row.track_id))) insert(table, row);
      // Back on purpose: its file is scanned again, and its sources may be downloaded again.
      const unremove = db.prepare('DELETE FROM removed_files WHERE root_id = ? AND rel_path = ?');
      const unexclude = db.prepare(
        `DELETE FROM excluded_sources WHERE kind = ? AND source_id = ? AND reason = 'deleted'`,
      );
      for (const t of r.tracks) if (back.has(Number(t.id))) unremove.run(t.root_id, t.rel_path);
      for (const [table, row] of r.owned)
        if (table === 'track_sources' && back.has(Number(row.track_id)))
          unexclude.run(row.kind, row.source_id);
      const relink = {
        playlist_items: db.prepare(`UPDATE playlist_items SET track_id = @track,
          ghost_json = NULL, ghost_reason = NULL WHERE id = @id
          AND (track_id IS NULL AND ghost_reason IN ('removed', 'excluded') OR track_id IS @keep)`),
        plays: db.prepare('UPDATE plays SET track_id = @track WHERE id = @id AND track_id IS NULL'),
        import_items: db.prepare(
          'UPDATE import_items SET track_id = @track WHERE id = @id AND track_id IS NULL',
        ),
      };
      for (const [table, id, track, keep] of r.links)
        if (back.has(track))
          relink[table].run(table === 'playlist_items' ? { id, track, keep } : { id, track });
      for (const id of back) {
        const t = db
          .prepare(
            `SELECT t.title, t.genres_json AS genres, coalesce(a.title, '') AS album,
            (SELECT coalesce(group_concat(r.name, ', ' ORDER BY ta.position), '')
              FROM track_artists ta JOIN artists r ON r.id = ta.artist_id
              WHERE ta.track_id = t.id) AS artists
            FROM tracks t LEFT JOIN albums a ON a.id = t.album_id WHERE t.id = ?`,
          )
          .get(id) as { title: string; genres: string; album: string; artists: string };
        const genres = (JSON.parse(t.genres) as string[]).join(', ');
        this.s.ftsInsert.run(id, t.title, t.artists, t.album, genres);
        this.s.triInsert.run(id, t.title, t.artists, t.album);
        this.lyrics.reindex(id);
      }
      this.s.staleAlbumCovers.run();
      return [...back];
    })();
  }
}
