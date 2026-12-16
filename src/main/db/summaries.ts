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

/** Unknown IDs are left out; callers show a placeholder for them. */
export function trackSummaries(sqlite: Database.Database, ids: readonly number[]): TrackSummary[] {
  if (ids.length === 0) return [];
  return sqlite.prepare(SQL).all(JSON.stringify(ids)) as TrackSummary[];
}
