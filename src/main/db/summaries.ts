// Display metadata for the now-playing bar and Up Next: title, artists, album by track ID.
import type Database from 'better-sqlite3';
import type { TrackSummary } from '../../shared/player';

const SQL = `
SELECT t.id, t.title, NULLIF(t.duration_ms, 0) AS durationMs, coalesce(al.title, '') AS album,
  coalesce((SELECT group_concat(a.name, ', ' ORDER BY ta.position)
            FROM track_artists ta JOIN artists a ON a.id = ta.artist_id
            WHERE ta.track_id = t.id AND ta.role IN ('primary', 'featured')), '') AS artist
FROM tracks t LEFT JOIN albums al ON al.id = t.album_id
WHERE t.id IN (SELECT value FROM json_each(?))`;

// Chromium seeks MP3 by estimate and Vorbis with history-dependent error (ADR-018). CBR MP3 is
// close to exact, but the library does not store the codec profile yet (ADR-046).
const APPROXIMATE_SEEK = /Layer 3|Vorbis/;

/** What the deck needs from the library; an unknown track gets no duration and exact seeks. */
export function playbackInfo(
  sqlite: Database.Database,
  id: number,
): { durationMs: number | null; approximateSeek: boolean } {
  const row = sqlite
    .prepare('SELECT NULLIF(duration_ms, 0) AS durationMs, codec FROM tracks WHERE id = ?')
    .get(id) as { durationMs: number | null; codec: string | null } | undefined;
  return {
    durationMs: row?.durationMs ?? null,
    approximateSeek: APPROXIMATE_SEEK.test(row?.codec ?? ''),
  };
}

/** Unknown IDs are left out; callers show a placeholder for them. */
export function trackSummaries(sqlite: Database.Database, ids: readonly number[]): TrackSummary[] {
  if (ids.length === 0) return [];
  return sqlite.prepare(SQL).all(JSON.stringify(ids)) as TrackSummary[];
}
