// Display metadata for the now-playing bar, Up Next and MediaSession: title, artists, album and
// cover by track ID.
import type Database from 'better-sqlite3';
import { t } from '../../shared/i18n';
import type { TrackSummary } from '../../shared/player';
import { fileStem } from '../library/repo';
import type { Playback } from '../player/join';

// The track's own cover wins over its album's; either only once its thumbnails exist.
const SQL = `
SELECT t.id, t.title, NULLIF(t.duration_ms, 0) AS durationMs, t.album_id AS albumId,
  coalesce(al.title, '') AS album, coalesce(tc.hash, ac.hash) AS art,
  (SELECT json_group_array(json_object('id', a.id, 'name', a.name) ORDER BY ta.position)
     FROM track_artists ta JOIN artists a ON a.id = ta.artist_id
     WHERE ta.track_id = t.id AND ta.role IN ('primary', 'featured')) AS artists
FROM tracks t
  LEFT JOIN albums al ON al.id = t.album_id
  LEFT JOIN covers tc ON tc.hash = t.cover_hash AND tc.state = 'ready'
  LEFT JOIN covers ac ON ac.hash = al.cover_hash AND ac.state = 'ready'
WHERE t.id IN (SELECT value FROM json_each(?))`;

// Chromium seeks MP3 by estimate and Vorbis with history-dependent error (ADR-018). CBR MP3 is
// close to exact, but the library does not store the codec profile yet (ADR-046).
const APPROXIMATE_SEEK = /Layer 3|Vorbis/;

/**
 * What the engine needs from the library; an unknown track gets no duration, exact seeks, no
 * metadata, no album position and no silence offsets. The normalization gain also depends on
 * settings and the queue, so main adds it (`trackGainDb`).
 */
export function playbackInfo(sqlite: Database.Database, id: number): Omit<Playback, 'gainDb'> {
  const row = sqlite
    .prepare(
      `SELECT NULLIF(duration_ms, 0) AS durationMs, codec, album_id AS albumId, disc_no AS disc,
         track_no AS track, silence_start_ms AS startMs, silence_end_ms AS endMs
       FROM tracks WHERE id = ?`,
    )
    .get(id) as
    | {
        durationMs: number | null;
        codec: string | null;
        albumId: number | null;
        disc: number | null;
        track: number | null;
        startMs: number | null;
        endMs: number | null;
      }
    | undefined;
  const s = trackSummaries(sqlite, [id])[0];
  return {
    durationMs: row?.durationMs ?? null,
    approximateSeek: APPROXIMATE_SEEK.test(row?.codec ?? ''),
    meta: s ? { title: s.title, artist: s.artist, album: s.album, art: s.art } : null,
    album:
      row?.albumId != null && row.track != null
        ? { id: row.albumId, disc: row.disc ?? 1, track: row.track }
        : null,
    // 4.2's analyzer fills these (ADR-224, ADR-232): where sound starts, and where the trailing
    // silence starts (null: sound to the end). Unanalyzed tracks have none.
    silence: row?.startMs != null ? { startMs: row.startMs, endMs: row.endMs } : null,
  };
}

type Row = Omit<TrackSummary, 'artist' | 'artists'> & { artists: string };

/** Unknown IDs are left out; callers show a placeholder for them. */
export function trackSummaries(sqlite: Database.Database, ids: readonly number[]): TrackSummary[] {
  if (ids.length === 0) return [];
  const rows = sqlite.prepare(SQL).all(JSON.stringify(ids)) as Row[];
  return rows.map(({ artists, ...r }) => {
    const list = JSON.parse(artists) as TrackSummary['artists'];
    return {
      ...r,
      artist: list.map((a) => a.name).join(t('player.artistSeparator')),
      artists: list,
    };
  });
}

/**
 * Whether the track's title is its file name, which the scanner stores for a track without a
 * title tag (repo.ts). An unknown track counts as one. Discord never gets such a title (ADR-361).
 */
export function titleIsFileName(sqlite: Database.Database, id: number): boolean {
  const row = sqlite.prepare('SELECT title, rel_path AS rel FROM tracks WHERE id = ?').get(id) as
    { title: string; rel: string } | undefined;
  return row === undefined || row.title === fileStem(row.rel);
}
