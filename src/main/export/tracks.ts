// A library track as device sync and the manifest read it: where its file is, and its tags in
// filing's shape (naming.md §1).
import { join } from 'node:path';
import type Database from 'better-sqlite3';
import { z } from 'zod';
import type { TrackInfo } from '../../shared/naming';

export interface LibraryTrack {
  id: number;
  /** The file, and the library folder it must stay inside. */
  path: string;
  root: string;
  size: number;
  mtimeMs: number;
  /** Bits per second, when the scanner read it. */
  bitrate: number | null;
  durationMs: number | null;
  isrc: string | null;
  info: TrackInfo;
}

const names = z.array(z.string());
const list = (json: string | null): string[] => {
  try {
    const r = names.safeParse(JSON.parse(json ?? '[]'));
    return r.success ? r.data.filter((s) => s !== '') : [];
  } catch {
    return [];
  }
};

interface Row {
  id: number;
  root: string;
  rel: string;
  size: number;
  mtimeMs: number;
  bitrate: number | null;
  durationMs: number | null;
  isrc: string | null;
  title: string;
  artists: string;
  album: string | null;
  albumArtist: string | null;
  trackNo: number | null;
  trackTotal: number | null;
  discNo: number | null;
  discTotal: number | null;
  year: number | null;
  genres: string;
}

/** The present, playable tracks among `ids`, in the order asked; the rest are left out. */
export function libraryTracks(sqlite: Database.Database, ids: readonly number[]): LibraryTrack[] {
  const rows = sqlite
    .prepare(
      `SELECT t.id, r.path AS root, t.rel_path AS rel, t.size, t.mtime_ms AS mtimeMs, t.bitrate,
         t.duration_ms AS durationMs, t.isrc, t.title,
         (SELECT json_group_array(a.name ORDER BY ta.role = 'featured', ta.position)
          FROM track_artists ta JOIN artists a ON a.id = ta.artist_id
          WHERE ta.track_id = t.id AND ta.role != 'remixer') AS artists,
         al.title AS album, aa.name AS albumArtist, t.track_no AS trackNo,
         t.track_total AS trackTotal, t.disc_no AS discNo, al.disc_total AS discTotal, t.year,
         t.genres_json AS genres
       FROM json_each(?) j JOIN tracks t ON t.id = j.value
         JOIN library_roots r ON r.id = t.root_id AND r.removed_at IS NULL
         LEFT JOIN albums al ON al.id = t.album_id
         LEFT JOIN artists aa ON aa.id = al.album_artist_id
       WHERE t.missing_since IS NULL AND t.scan_error IS NULL
       ORDER BY j.key`,
    )
    .all(JSON.stringify(ids)) as Row[];
  return rows.map((r) => ({
    id: r.id,
    path: join(r.root, ...r.rel.split('/')),
    root: r.root,
    size: r.size,
    mtimeMs: r.mtimeMs,
    bitrate: r.bitrate,
    durationMs: r.durationMs,
    isrc: r.isrc,
    info: {
      title: r.title,
      artists: list(r.artists),
      album: r.album,
      albumArtists: r.albumArtist ? [r.albumArtist] : [],
      track: r.trackNo,
      trackTotal: r.trackTotal,
      disc: r.discNo,
      discTotal: r.discTotal,
      year: r.year,
      genres: list(r.genres),
    },
  }));
}
