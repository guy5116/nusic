// Read side of the library for the browse views (phase-1 §1.3). Lists come back as ordered
// track IDs and rows are fetched by ID for what is on screen (ADR-060). Every query here stays
// under the 16 ms budget at 50,000 tracks (architecture.md §1): the Songs sorts are covering
// index scans (migration 0004), the rest touch one album, artist or folder.
import { basename } from 'node:path';
import type Database from 'better-sqlite3';
import type {
  AlbumDetail,
  AlbumRow,
  ArtistDetail,
  ArtistRow,
  ColumnId,
  FolderRoot,
  ListSource,
  Sort,
  TrackRow,
} from '../../shared/library';
import { TOP_TRACKS } from '../../shared/library';
import { smartTracks } from './smart';
import { sortKey } from './text';

const ALBUM_ORDER = 'album_sort, album_id, disc_no, track_no, id';
/** Each matches a `tracks_by_*` index column for column, so the scan needs no sort. */
const ORDER: Record<ColumnId, string> = {
  title: 'sort_key, id',
  artist: `artist_sort, ${ALBUM_ORDER}`,
  album: ALBUM_ORDER,
  track: ALBUM_ORDER,
  year: `year, ${ALBUM_ORDER}`,
  genre: 'genres_json, id',
  duration: 'duration_ms, id',
  plays: 'play_count, id',
  // Unrated is NULL, which sorts like 0 (migration 0011).
  rating: 'rating, id',
  loved: 'loved, id',
  added: 'added_at, id',
};
/** 2^32: songsByAlbum's album ID sits above the track ID. */
const PACK = 4_294_967_296;
const descending = (order: string): string =>
  order
    .split(', ')
    .map((c) => `${c} DESC`)
    .join(', ');

/** Credited artists (not remixers), in credit order. */
export const CREDITS = `coalesce((SELECT group_concat(a.name, ', ' ORDER BY ta.position)
  FROM track_artists ta JOIN artists a ON a.id = ta.artist_id
  WHERE ta.track_id = t.id AND ta.role != 'remixer'), '')`;

const ROWS = `SELECT t.id, t.title, ${CREDITS} AS artist,
  (SELECT ta.artist_id FROM track_artists ta WHERE ta.track_id = t.id AND ta.position = 0
    AND ta.role != 'remixer') AS artistId,
  coalesce(al.title, '') AS album, t.album_id AS albumId, t.year, t.genres_json AS genres,
  t.track_no AS trackNo, t.disc_no AS discNo, t.duration_ms AS durationMs, t.play_count AS plays,
  coalesce(t.rating, 0) AS rating, t.loved, t.added_at AS addedAt, coalesce(tc.hash, ac.hash) AS art
FROM tracks t LEFT JOIN albums al ON al.id = t.album_id
  LEFT JOIN covers tc ON tc.hash = t.cover_hash AND tc.state = 'ready'
  LEFT JOIN covers ac ON ac.hash = al.cover_hash AND ac.state = 'ready'
WHERE t.id IN (SELECT value FROM json_each(?))`;

// 1.2 connects covers here: `c.hash` from `covers c ON c.hash = a.cover_hash AND c.state = 'ready'`.
export const ALBUM_COLUMNS = `a.id, a.title, r.name AS artist, a.album_artist_id AS artistId,
  a.year, c.hash AS art`;
/** `art` is the album's cover once its thumbnails are ready (ADR-058). */
export const ALBUM_FROM = `albums a LEFT JOIN artists r ON r.id = a.album_artist_id
  LEFT JOIN covers c ON c.hash = a.cover_hash AND c.state = 'ready'`;
export const ALBUM_PRESENT = `EXISTS (SELECT 1 FROM tracks t WHERE t.album_id = a.id
  AND t.missing_since IS NULL)`;
/** Credited, not as a remixer, on a track that is present. */
const CREDITED = `SELECT ta.track_id FROM track_artists ta WHERE ta.artist_id = ?
  AND ta.role != 'remixer'`;

export function parseGenres(json: string): string[] {
  try {
    const v: unknown = JSON.parse(json);
    return Array.isArray(v) ? v.filter((g): g is string => typeof g === 'string') : [];
  } catch {
    return [];
  }
}

const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

export class Browse {
  private readonly cache = new Map<string, Database.Statement>();

  constructor(private readonly db: Database.Database) {}

  protected st(sql: string): Database.Statement {
    let s = this.cache.get(sql);
    if (!s) {
      s = this.db.prepare(sql);
      this.cache.set(sql, s);
    }
    return s;
  }

  protected ids(sql: string, ...params: unknown[]): number[] {
    return this.st(sql)
      .pluck()
      .all(...params) as number[];
  }

  /** The tracks of a list, in display order. */
  list(source: ListSource): number[] {
    switch (source.kind) {
      case 'all':
        return this.songs(source.sort);
      case 'album':
        return this.albumTracks(source.id);
      case 'artist':
        return this.ids(
          `SELECT id FROM tracks WHERE missing_since IS NULL AND id IN (${CREDITED})
           ORDER BY ${ALBUM_ORDER}`,
          source.id,
        );
      case 'genre':
        return this.ids(
          `SELECT id FROM tracks WHERE missing_since IS NULL
           AND genres_json IN (SELECT value FROM json_each(?)) ORDER BY artist_sort, ${ALBUM_ORDER}`,
          JSON.stringify(
            this.genreCombos()
              .filter((c) => c.genres.includes(source.name))
              .map((c) => c.json),
          ),
        );
      case 'folder': {
        const { rootId, dir } = source;
        // Everything under `dir`: its own files first, then each subfolder (index order).
        return dir === ''
          ? this.ids(
              `SELECT id FROM tracks WHERE root_id = ? AND missing_since IS NULL
               ORDER BY dir, rel_path`,
              rootId,
            )
          : this.ids(
              `SELECT id FROM tracks WHERE root_id = ? AND missing_since IS NULL
               AND dir >= ? AND dir < ? ORDER BY dir, rel_path`,
              rootId,
              dir,
              `${dir.slice(0, -1)}0`, // '0' follows '/': the end of everything under dir
            );
      }
      case 'playlist':
        // Played as a context: tracks that are gone or missing are left out, as elsewhere.
        return (
          smartTracks(this.db, source.id, Date.now()) ??
          this.ids(
            `SELECT i.track_id FROM playlist_items i JOIN tracks t ON t.id = i.track_id
           WHERE i.playlist_id = ? AND t.missing_since IS NULL ORDER BY i.position, i.id`,
            source.id,
          )
        );
    }
  }

  /**
   * The Songs list by an album sort (ADR-422), with the rows where each album's run starts. The
   * sort's index holds `album_id`, so this is `songs`' covering scan, one plucked number per
   * track: rows as arrays took three times as long, a second scan or lag() more than the budget.
   */
  songsByAlbum(sort: Sort): { ids: number[]; starts: number[] } {
    const order = sort.desc ? descending(ORDER[sort.by]) : ORDER[sort.by];
    // ponytail: album and track ID packed in one double, exact while albums < 2^21 and tracks
    // < 2^32 (a personal library is far below both); two columns if that ever binds.
    const packed = this.ids(
      `SELECT coalesce(album_id, 0) * ${String(PACK)} + id
       FROM tracks WHERE missing_since IS NULL ORDER BY ${order}`,
    );
    const ids: number[] = [];
    const starts: number[] = [];
    let last = -1;
    for (const v of packed) {
      const album = Math.floor(v / PACK);
      if (album !== last) starts.push(ids.length);
      last = album;
      ids.push(v - album * PACK);
    }
    return { ids, starts };
  }

  private songs(sort: Sort): number[] {
    const order = ORDER[sort.by];
    return this.ids(
      `SELECT id FROM tracks WHERE missing_since IS NULL ORDER BY ${sort.desc ? descending(order) : order}`,
    );
  }

  private albumTracks(albumId: number): number[] {
    return this.ids(
      `SELECT id FROM tracks WHERE album_id = ? AND missing_since IS NULL
       ORDER BY disc_no, track_no, sort_key, id`,
      albumId,
    );
  }

  /** Display rows for these tracks; unknown IDs are left out. */
  rows(ids: readonly number[]): TrackRow[] {
    if (ids.length === 0) return [];
    const rows = this.st(ROWS).all(JSON.stringify(ids)) as (Omit<TrackRow, 'genre' | 'loved'> & {
      genres: string;
      loved: number;
    })[];
    return rows.map(({ genres, loved, ...r }) => ({
      ...r,
      loved: loved === 1,
      genre: parseGenres(genres).join(', '),
    }));
  }

  /**
   * Type-ahead (ADR-066): the first of `ids`, in their order, whose sort key for `by` starts with
   * `text`. One range scan of that column's sort index, then one pass over the list.
   */
  find(ids: readonly number[], by: 'title' | 'artist' | 'album', text: string): number | null {
    const prefix = sortKey(text);
    if (prefix === '') return null;
    const col = { title: 'sort_key', artist: 'artist_sort', album: 'album_sort' }[by];
    const hits = new Set(
      this.ids(
        `SELECT id FROM tracks WHERE missing_since IS NULL AND ${col} >= ? AND ${col} < ?`,
        prefix,
        `${prefix}\u{10FFFF}`,
      ),
    );
    return ids.find((id) => hits.has(id)) ?? null;
  }

  /** Every album with a present track, by title. */
  albums(): AlbumRow[] {
    return this.st(
      `SELECT ${ALBUM_COLUMNS} FROM ${ALBUM_FROM} WHERE ${ALBUM_PRESENT} ORDER BY a.sort_key, a.id`,
    ).all() as AlbumRow[];
  }

  album(id: number): AlbumDetail | null {
    const row = this.st(`SELECT ${ALBUM_COLUMNS} FROM ${ALBUM_FROM} WHERE a.id = ?`).get(id) as
      AlbumRow | undefined;
    if (!row) return null;
    const trackIds = this.albumTracks(id);
    if (trackIds.length === 0) return null;
    const facts = this.st(
      `SELECT genres_json AS g, sum(coalesce(duration_ms, 0)) AS ms FROM tracks
       WHERE album_id = ? AND missing_since IS NULL GROUP BY genres_json`,
    ).all(id) as { g: string; ms: number }[];
    const genres = [...new Set(facts.flatMap((f) => parseGenres(f.g)))].sort(byText);
    const durationMs = facts.reduce((n, f) => n + f.ms, 0);
    return { ...row, durationMs, genres, trackIds };
  }

  /** Artists credited on a present track (album artists alone, like Various Artists, are not). */
  artists(): ArtistRow[] {
    return this.st(
      `SELECT r.id, r.name FROM artists r WHERE EXISTS (SELECT 1 FROM track_artists ta
         JOIN tracks t ON t.id = ta.track_id WHERE ta.artist_id = r.id AND ta.role != 'remixer'
         AND t.missing_since IS NULL)
       ORDER BY r.sort_key, r.id`,
    ).all() as ArtistRow[];
  }

  artist(id: number): ArtistDetail | null {
    const row = this.st('SELECT id, name FROM artists WHERE id = ?').get(id) as
      ArtistRow | undefined;
    if (!row) return null;
    const trackCount = this.st(
      `SELECT count(*) FROM tracks WHERE missing_since IS NULL AND id IN (${CREDITED})`,
    )
      .pluck()
      .get(id) as number;
    const albums = this.st(
      `SELECT ${ALBUM_COLUMNS} FROM ${ALBUM_FROM}
       WHERE (a.album_artist_id = ? OR a.id IN (SELECT album_id FROM tracks
         WHERE missing_since IS NULL AND id IN (${CREDITED}))) AND ${ALBUM_PRESENT}
       ORDER BY a.year IS NULL, a.year DESC, a.sort_key, a.id`,
    ).all(id, id) as AlbumRow[];
    if (trackCount === 0 && albums.length === 0) return null;
    const top = this.ids(
      `SELECT id FROM tracks WHERE missing_since IS NULL AND play_count > 0 AND id IN (${CREDITED})
       ORDER BY play_count DESC, last_played_at DESC, ${ALBUM_ORDER} LIMIT ${String(TOP_TRACKS)}`,
      id,
    );
    return { ...row, albums, top, trackCount };
  }

  /** Each distinct genre list with its track count (few rows: one per combination). */
  private genreCombos(): { json: string; genres: string[]; count: number }[] {
    const rows = this.st(
      `SELECT genres_json AS json, count(*) AS count FROM tracks WHERE missing_since IS NULL
       GROUP BY genres_json`,
    ).all() as { json: string; count: number }[];
    return rows.map((r) => ({ ...r, genres: parseGenres(r.json) }));
  }

  genres(): { name: string; count: number }[] {
    const counts = new Map<string, number>();
    for (const c of this.genreCombos())
      for (const g of new Set(c.genres)) counts.set(g, (counts.get(g) ?? 0) + c.count);
    return [...counts]
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => byText(a.name.toLowerCase(), b.name.toLowerCase()));
  }

  /** Active library folders with every folder that holds tracks. */
  folders(): FolderRoot[] {
    const roots = this.st(
      'SELECT id, path FROM library_roots WHERE removed_at IS NULL ORDER BY id',
    ).all() as { id: number; path: string }[];
    const dirs = this.st(
      `SELECT root_id AS rootId, dir, count(*) AS count FROM tracks WHERE missing_since IS NULL
       GROUP BY root_id, dir`,
    ).all() as { rootId: number; dir: string; count: number }[];
    return roots.map((r) => ({
      id: r.id,
      name: basename(r.path) || r.path,
      dirs: dirs.filter((d) => d.rootId === r.id).map(({ dir, count }) => ({ dir, count })),
    }));
  }
}
